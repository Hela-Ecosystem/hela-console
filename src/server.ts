import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { fileURLToPath } from "node:url";
import { AdminClient, type AdminClientOptions } from "./admin-client.js";
import { Auth, MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, safeEqual, type Session } from "./auth.js";
import { applySecurityHeaders, HttpError, readBody, readJsonObject, sendJson } from "./http.js";
import { serveStatic } from "./static.js";

const SESSION_COOKIE = "hela_sid";
const COOKIE_MAX_AGE_SEC = 86400;
const ADMIN_PREFIX = "/api/admin/v1/";
const ADMIN_PATH = /^\/api\/admin\/v1\/[A-Za-z0-9_./:-]*$/;
const PROXY_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

export interface ConsoleOptions {
  stateDir: string;
  admin: AdminClientOptions;
  cookieSecure?: boolean;
  /** Public MCP endpoint shown in client snippets; the console itself does not serve /mcp. */
  mcpUrl?: string;
  /** Trust the last X-Forwarded-For hop for login rate limiting (set only behind a reverse proxy). */
  trustProxy?: boolean;
  publicDir?: string;
  announce?: (line: string) => void;
}

export interface ConsoleServer {
  server: Server;
  close: () => Promise<void>;
}

interface Context {
  req: IncomingMessage;
  res: ServerResponse;
  ip: string;
}

type Handler = (context: Context) => Promise<void> | void;

export function createConsoleServer(options: ConsoleOptions): ConsoleServer {
  const auth = new Auth(options.stateDir, options.announce ?? ((line) => process.stderr.write(`${line}\n`)));
  const admin = new AdminClient(options.admin);
  const publicDir = options.publicDir ?? fileURLToPath(new URL("../public/", import.meta.url));

  const sessionId = (req: IncomingMessage): string | undefined => {
    for (const part of (req.headers.cookie ?? "").split(";")) {
      const [name, ...value] = part.trim().split("=");
      if (name === SESSION_COOKIE) return value.join("=");
    }
    return undefined;
  };

  const cookie = (req: IncomingMessage, value: string, maxAge: number): string => {
    const secure = options.cookieSecure || req.headers["x-forwarded-proto"] === "https";
    return `${SESSION_COOKIE}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
  };

  const startSession = ({ req, res }: Context): Session => {
    const { sid, session } = auth.createSession(sessionId(req));
    res.setHeader("Set-Cookie", cookie(req, sid, COOKIE_MAX_AGE_SEC));
    return session;
  };

  const assertNotBlocked = (ip: string): void => {
    const retryAfterSec = auth.limiter.retryAfterSec(ip);
    if (retryAfterSec > 0) {
      throw new HttpError(429, "Too many attempts", { retryAfterSec }, { "Retry-After": String(retryAfterSec) });
    }
  };

  const rejectAttempt = (ip: string, status: number, message: string): never => {
    auth.limiter.fail(ip);
    throw new HttpError(status, message);
  };

  const requireSession = ({ req, ip }: Context): Session => {
    if (req.method !== "GET") assertNotBlocked(ip);
    const session = auth.getSession(sessionId(req), req.headers["x-background"] !== "1");
    if (!session) throw new HttpError(401, "Unauthorized");
    if (req.method !== "GET") {
      const header = req.headers["x-csrf-token"];
      if (typeof header !== "string" || !safeEqual(header, session.csrfToken)) {
        throw new HttpError(403, "Invalid CSRF token");
      }
    }
    return session;
  };

  const passwordField = (value: unknown): string =>
    typeof value === "string" && value.length <= MAX_PASSWORD_LENGTH ? value : "";

  const newPasswordField = (value: unknown): string => {
    if (typeof value !== "string" || value.length < MIN_PASSWORD_LENGTH) {
      throw new HttpError(400, `Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
    }
    if (value.length > MAX_PASSWORD_LENGTH) {
      throw new HttpError(400, `Password must be at most ${MAX_PASSWORD_LENGTH} characters`);
    }
    return value;
  };

  const booleanField = (value: unknown, name: string): boolean => {
    if (typeof value !== "boolean") throw new HttpError(400, `${name} must be a boolean`);
    return value;
  };

  const routes: Record<string, Record<string, Handler>> = {
    "/api/auth/session": {
      GET: ({ req, res }) => {
        const session = auth.getSession(sessionId(req));
        sendJson(res, 200, {
          ok: true,
          passwordSet: auth.passwordSet,
          authenticated: Boolean(session),
          bootstrapRequired: !auth.passwordSet,
          // totpEnabled is public so the login form can ask for the second factor.
          totpEnabled: auth.passwordSet ? auth.totpEnabled : undefined,
          usernameRequired: auth.usernameRequired,
          csrfToken: session?.csrfToken,
          mcpUrl: session ? options.mcpUrl : undefined,
        });
      },
    },
    "/api/auth/setup": {
      POST: async (context) => {
        const body = await readJsonObject(context.req);
        if (auth.passwordSet) throw new HttpError(409, "Already configured");
        assertNotBlocked(context.ip);
        if (typeof body.bootstrapToken !== "string" || !auth.checkBootstrapToken(body.bootstrapToken)) {
          rejectAttempt(context.ip, 403, "Invalid bootstrap token");
        }
        const password = newPasswordField(body.password);
        const enableTotp = body.enableTotp === undefined ? false : booleanField(body.enableTotp, "enableTotp");
        const username = typeof body.username === "string" ? body.username.trim() : "";
        if (username.length > 64) throw new HttpError(400, "Username must be at most 64 characters");
        const totp = auth.setup(password, enableTotp, username);
        auth.limiter.succeed(context.ip);
        const session = startSession(context);
        sendJson(context.res, 200, { ok: true, csrfToken: session.csrfToken, totpEnabled: auth.totpEnabled, totp });
      },
    },
    "/api/auth/login": {
      POST: async (context) => {
        const body = await readJsonObject(context.req);
        if (!auth.passwordSet) throw new HttpError(403, "Setup required", { setupRequired: true });
        assertNotBlocked(context.ip);
        const totp = typeof body.totp === "string" ? body.totp : "";
        if (!auth.verifyLogin(passwordField(body.password), totp, typeof body.username === "string" ? body.username.trim() : "")) {
          rejectAttempt(context.ip, 401, "Invalid credentials");
        }
        auth.limiter.succeed(context.ip);
        sendJson(context.res, 200, { ok: true, csrfToken: startSession(context).csrfToken });
      },
    },
    "/api/auth/logout": {
      POST: (context) => {
        requireSession(context);
        auth.destroySid(sessionId(context.req)!);
        sendJson(context.res, 200, { ok: true }, { "Set-Cookie": cookie(context.req, "", 0) });
      },
    },
    "/api/settings/password": {
      POST: async (context) => {
        requireSession(context);
        const body = await readJsonObject(context.req);
        const session = requireSession(context);
        if (!auth.verifyPassword(passwordField(body.currentPassword))) {
          rejectAttempt(context.ip, 401, "Invalid credentials");
        }
        auth.changePassword(newPasswordField(body.newPassword), session);
        sendJson(context.res, 200, { ok: true });
      },
    },
    "/api/settings/totp": {
      POST: async (context) => {
        requireSession(context);
        const body = await readJsonObject(context.req);
        requireSession(context);
        if (!auth.verifyPassword(passwordField(body.password))) {
          rejectAttempt(context.ip, 401, "Invalid credentials");
        }
        const totp = auth.setTotp(booleanField(body.enable, "enable"));
        sendJson(context.res, 200, { ok: true, totpEnabled: auth.totpEnabled, totp });
      },
    },
    "/api/settings/totp/confirm": {
      POST: async (context) => {
        requireSession(context);
        const body = await readJsonObject(context.req);
        requireSession(context);
        if (!auth.confirmTotp(typeof body.code === "string" ? body.code : "")) {
          rejectAttempt(context.ip, 400, "Invalid code");
        }
        sendJson(context.res, 200, { ok: true, totpEnabled: auth.totpEnabled });
      },
    },
    "/healthz": {
      GET: ({ res }) => sendJson(res, 200, { ok: true }),
    },
  };

  const proxyAdmin = async (context: Context, path: string, query: string): Promise<void> => {
    const { req, res } = context;
    if (!ADMIN_PATH.test(path) || path.includes("..")) throw new HttpError(404, "Not found");
    if (!PROXY_METHODS.includes(req.method ?? "")) throw new HttpError(405, "Method not allowed");
    requireSession(context);
    const body = await readBody(req);
    const session = requireSession(context);
    admin.proxy(req, res, `/admin/v1/${path.slice(ADMIN_PREFIX.length)}${query}`, body, session);
  };

  const handle = async (context: Context): Promise<void> => {
    const { req, res } = context;
    const url = req.url ?? "/";
    const queryStart = url.indexOf("?");
    const path = queryStart < 0 ? url : url.slice(0, queryStart);
    const query = queryStart < 0 ? "" : url.slice(queryStart);
    const method = req.method ?? "GET";

    if (path.startsWith(ADMIN_PREFIX)) return proxyAdmin(context, path, query);
    if (path === "/api" || path === "/healthz" || path.startsWith("/api/")) {
      if (!Object.hasOwn(routes, path)) throw new HttpError(404, "Not found");
      if (!Object.hasOwn(routes[path], method)) {
        throw new HttpError(405, "Method not allowed", {}, { Allow: Object.keys(routes[path]).join(", ") });
      }
      return routes[path][method](context);
    }
    if (method !== "GET" && method !== "HEAD") throw new HttpError(405, "Method not allowed", {}, { Allow: "GET, HEAD" });
    return serveStatic(res, publicDir, path, method === "HEAD");
  };

  const server = createServer((req, res) => {
    applySecurityHeaders(res);
    const forwarded = options.trustProxy && typeof req.headers["x-forwarded-for"] === "string"
      ? req.headers["x-forwarded-for"].split(",").at(-1)!.trim().slice(0, 64)
      : "";
    const context = { req, res, ip: forwarded || req.socket.remoteAddress || "unknown" };
    handle(context).catch((error: unknown) => {
      if (res.headersSent || res.destroyed) {
        res.destroy();
        return;
      }
      if (error instanceof HttpError) {
        sendJson(res, error.status, { ok: false, error: error.message, ...error.extra }, error.headers);
        return;
      }
      process.stderr.write(`[hela-console] request failed: ${error instanceof Error ? error.message : String(error)}\n`);
      sendJson(res, 500, { ok: false, error: "Internal server error" });
    });
  });

  const close = () =>
    new Promise<void>((resolve) => {
      auth.close();
      server.close(() => resolve());
      server.closeAllConnections();
    });

  return { server, close };
}
