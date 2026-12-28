import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { generateTotpSecret, matchTotp, otpauthUrl } from "./totp.js";

export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 1024;

// OWASP scrypt profile; hashes record their own parameters, so older ones keep verifying.
const SCRYPT = { N: 32768, r: 8, p: 3, keyLength: 64, saltLength: 16 };
const SCRYPT_MAXMEM = 64 * 1024 * 1024;
const IDLE_MS = 8 * 60 * 60 * 1000;
const ABSOLUTE_MS = 24 * 60 * 60 * 1000;
const ATTEMPT_WINDOW_MS = 60 * 1000;
const MAX_ATTEMPTS = 5;
const BLOCK_STEPS_MS = [30 * 1000, 2 * 60 * 1000, 10 * 60 * 1000];
const STRIKE_MEMORY_MS = 60 * 60 * 1000;
const SWEEP_MS = 60 * 1000;

interface ConsoleState {
  /** Optional; login asks for it only when set. */
  username?: string;
  passwordHash?: string;
  totpSecret?: string;
  totpEnabled: boolean;
  createdAt: string;
}

export interface Session {
  createdAt: number;
  lastSeenAt: number;
  idleExpiresAt: number;
  absoluteExpiresAt: number;
  csrfToken: string;
  closers: Set<() => void>;
}

export interface TotpEnrollment {
  secret: string;
  otpauthUrl: string;
}

interface Attempts {
  failures: number[];
  strikes: number;
  blockedUntil: number;
  lastFailureAt: number;
}

const sha256 = (value: string) => createHash("sha256").update(value).digest();

export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a), sha256(b));
}

function hashPassword(password: string): string {
  const { N, r, p, keyLength, saltLength } = SCRYPT;
  const salt = randomBytes(saltLength);
  const key = scryptSync(password, salt, keyLength, { N, r, p, maxmem: SCRYPT_MAXMEM });
  return ["scrypt", N, r, p, salt.toString("base64url"), key.toString("base64url")].join("$");
}

function verifyHash(password: string, stored: string): boolean {
  const [scheme, N, r, p, salt, key] = stored.split("$");
  if (scheme !== "scrypt" || !key) return false;
  const expected = Buffer.from(key, "base64url");
  const actual = scryptSync(password, Buffer.from(salt, "base64url"), expected.length, {
    N: Number(N),
    r: Number(r),
    p: Number(p),
    maxmem: SCRYPT_MAXMEM,
  });
  return timingSafeEqual(actual, expected);
}

function writePrivate(path: string, content: string): void {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, content, { mode: 0o600 });
  chmodSync(temporary, 0o600);
  renameSync(temporary, path);
}

export class RateLimiter {
  private readonly clients = new Map<string, Attempts>();

  retryAfterSec(ip: string, now = Date.now()): number {
    const blockedUntil = this.clients.get(ip)?.blockedUntil ?? 0;
    return blockedUntil > now ? Math.ceil((blockedUntil - now) / 1000) : 0;
  }

  fail(ip: string, now = Date.now()): void {
    const entry = this.clients.get(ip) ?? { failures: [], strikes: 0, blockedUntil: 0, lastFailureAt: now };
    if (now - entry.lastFailureAt > STRIKE_MEMORY_MS) entry.strikes = 0;
    entry.lastFailureAt = now;
    entry.failures = entry.failures.filter((at) => now - at < ATTEMPT_WINDOW_MS);
    entry.failures.push(now);
    if (entry.failures.length >= MAX_ATTEMPTS) {
      entry.blockedUntil = now + BLOCK_STEPS_MS[Math.min(entry.strikes, BLOCK_STEPS_MS.length - 1)];
      entry.strikes++;
      entry.failures = [];
    }
    this.clients.set(ip, entry);
  }

  succeed(ip: string): void {
    this.clients.delete(ip);
  }

  sweep(now = Date.now()): void {
    for (const [ip, entry] of this.clients) {
      if (entry.blockedUntil <= now && now - entry.lastFailureAt > STRIKE_MEMORY_MS) this.clients.delete(ip);
    }
  }
}

export class Auth {
  readonly limiter = new RateLimiter();
  private readonly statePath: string;
  private readonly bootstrapPath: string;
  private readonly sessions = new Map<string, Session>();
  private readonly sweeper: NodeJS.Timeout;
  private state: ConsoleState;
  private bootstrapToken?: string;
  private lastTotpStep = 0;
  /** An enrolled secret waits here until a code proves the authenticator has it. */
  private pendingTotpSecret?: string;

  constructor(stateDir: string, announce: (line: string) => void) {
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    chmodSync(stateDir, 0o700);
    this.statePath = join(stateDir, "console-state.json");
    this.bootstrapPath = join(stateDir, "bootstrap.token");
    this.state = this.load();
    if (this.passwordSet) {
      rmSync(this.bootstrapPath, { force: true });
    } else {
      this.bootstrapToken = randomBytes(24).toString("base64url");
      writePrivate(this.bootstrapPath, `${this.bootstrapToken}\n`);
      announce(`[hela-console] bootstrap token: ${this.bootstrapToken} (also in ${this.bootstrapPath})`);
    }
    this.sweeper = setInterval(() => this.sweep(), SWEEP_MS);
    this.sweeper.unref();
  }

  get passwordSet(): boolean {
    return Boolean(this.state.passwordHash);
  }

  get usernameRequired(): boolean {
    return Boolean(this.state.username);
  }

  get totpEnabled(): boolean {
    return this.state.totpEnabled;
  }

  close(): void {
    clearInterval(this.sweeper);
  }

  checkBootstrapToken(token: string): boolean {
    return this.bootstrapToken !== undefined && safeEqual(token, this.bootstrapToken);
  }

  setup(password: string, enableTotp: boolean, username = ""): TotpEnrollment | undefined {
    if (username) this.state.username = username;
    this.state.passwordHash = hashPassword(password);
    this.save();
    this.bootstrapToken = undefined;
    rmSync(this.bootstrapPath, { force: true });
    return enableTotp ? this.enrollTotp() : undefined;
  }

  verifyPassword(password: string): boolean {
    return this.state.passwordHash !== undefined && verifyHash(password, this.state.passwordHash);
  }

  /** Checks both factors; a TOTP time step is accepted only once. */
  verifyLogin(password: string, totp: string, username = ""): boolean {
    const userValid = !this.state.username || safeEqual(username, this.state.username);
    const passwordValid = this.verifyPassword(password) && userValid;
    if (!this.state.totpEnabled) return passwordValid;
    const step = this.state.totpSecret ? matchTotp(this.state.totpSecret, totp) : null;
    if (!passwordValid || step === null || step <= this.lastTotpStep) return false;
    this.lastTotpStep = step;
    return true;
  }

  changePassword(newPassword: string, keep: Session): void {
    this.state.passwordHash = hashPassword(newPassword);
    this.save();
    for (const [key, session] of this.sessions) {
      if (session !== keep) this.destroy(key);
    }
  }

  setTotp(enable: boolean): TotpEnrollment | undefined {
    if (enable) return this.enrollTotp();
    this.pendingTotpSecret = undefined;
    this.state.totpEnabled = false;
    delete this.state.totpSecret;
    this.save();
    return undefined;
  }

  confirmTotp(code: string): boolean {
    const step = this.pendingTotpSecret ? matchTotp(this.pendingTotpSecret, code) : null;
    if (step === null) return false;
    this.state.totpSecret = this.pendingTotpSecret;
    this.state.totpEnabled = true;
    this.pendingTotpSecret = undefined;
    this.lastTotpStep = step;
    this.save();
    return true;
  }

  createSession(previousSid?: string): { sid: string; session: Session } {
    if (previousSid) this.destroySid(previousSid);
    const sid = randomBytes(32).toString("base64url");
    const now = Date.now();
    const session: Session = {
      createdAt: now,
      lastSeenAt: now,
      idleExpiresAt: now + IDLE_MS,
      absoluteExpiresAt: now + ABSOLUTE_MS,
      csrfToken: randomBytes(32).toString("hex"),
      closers: new Set(),
    };
    this.sessions.set(this.keyOf(sid), session);
    return { sid, session };
  }

  /** `touch: false` reads the session without extending its idle limit (background polling). */
  getSession(sid: string | undefined, touch = true): Session | undefined {
    if (!sid) return undefined;
    const key = this.keyOf(sid);
    const session = this.sessions.get(key);
    if (!session) return undefined;
    const now = Date.now();
    if (this.expired(session, now)) {
      this.destroy(key);
      return undefined;
    }
    if (touch) {
      session.lastSeenAt = now;
      session.idleExpiresAt = now + IDLE_MS;
    }
    return session;
  }

  destroySid(sid: string): void {
    this.destroy(this.keyOf(sid));
  }

  private keyOf(sid: string): string {
    return sha256(sid).toString("hex");
  }

  private expired(session: Session, now: number): boolean {
    return now >= session.idleExpiresAt || now >= session.absoluteExpiresAt;
  }

  private destroy(key: string): void {
    const session = this.sessions.get(key);
    if (!session) return;
    this.sessions.delete(key);
    for (const close of session.closers) close();
  }

  private sweep(): void {
    const now = Date.now();
    for (const [key, session] of this.sessions) {
      if (this.expired(session, now)) this.destroy(key);
    }
    this.limiter.sweep(now);
  }

  private enrollTotp(): TotpEnrollment {
    const secret = generateTotpSecret();
    this.pendingTotpSecret = secret;
    return { secret, otpauthUrl: otpauthUrl(secret) };
  }

  private load(): ConsoleState {
    try {
      return JSON.parse(readFileSync(this.statePath, "utf8")) as ConsoleState;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return { totpEnabled: false, createdAt: new Date().toISOString() };
    }
  }

  private save(): void {
    writePrivate(this.statePath, `${JSON.stringify(this.state, null, 2)}\n`);
  }
}
