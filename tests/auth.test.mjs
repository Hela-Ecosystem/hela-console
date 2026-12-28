import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { base32Decode, base32Encode, currentStep, totpCode } from "../dist/totp.js";
import { PASSWORD, sessionOf, startConsole } from "./helpers.mjs";

test("TOTP matches the RFC 6238 SHA-1 vector", () => {
  const secret = base32Encode(Buffer.from("12345678901234567890"));
  assert.equal(base32Decode(secret).toString(), "12345678901234567890");
  assert.equal(totpCode(secret, currentStep(59_000)), "287082");
});

test("bootstrap setup", async (t) => {
  const app = await startConsole(t);
  const tokenPath = join(app.stateDir, "bootstrap.token");
  assert.equal(statSync(app.stateDir).mode & 0o777, 0o700);
  assert.equal(statSync(tokenPath).mode & 0o777, 0o600);
  assert.equal((await app.call("GET", "/api/auth/session")).json.bootstrapRequired, true);

  const early = await app.call("POST", "/api/auth/login", { body: { password: PASSWORD } });
  assert.equal(early.status, 403);
  assert.equal(early.json.setupRequired, true);

  const bad = await app.call("POST", "/api/auth/setup", { body: { bootstrapToken: "nope", password: PASSWORD } });
  assert.deepEqual([bad.status, bad.json], [403, { ok: false, error: "Invalid bootstrap token" }]);

  const short = await app.setup({ password: "short" });
  assert.deepEqual([short.status, short.json.error], [400, "Password must be at least 12 characters"]);

  const done = await app.setup();
  assert.equal(done.status, 200);
  assert.match(done.json.csrfToken, /^[0-9a-f]{64}$/);
  assert.match(done.headers["set-cookie"][0], /^hela_sid=[\w-]{43}; HttpOnly; SameSite=Strict; Path=\/; Max-Age=86400$/);
  assert.equal(existsSync(tokenPath), false);

  const statePath = join(app.stateDir, "console-state.json");
  assert.equal(statSync(statePath).mode & 0o777, 0o600);
  assert.ok(!readFileSync(statePath, "utf8").includes(PASSWORD));

  const again = await app.setup();
  assert.equal(again.status, 409);
  const status = await app.call("GET", "/api/auth/session", { session: done.session });
  assert.equal(status.json.authenticated, true);
  assert.equal(status.json.csrfToken, done.json.csrfToken);
});

test("login rotates the session and is rate limited", async (t) => {
  const app = await startConsole(t);
  const { session } = await app.setup();
  const login = await app.call("POST", "/api/auth/login", {
    body: { password: PASSWORD },
    session,
    headers: { "x-forwarded-proto": "https" },
  });
  assert.equal(login.status, 200);
  assert.match(login.headers["set-cookie"][0], /; Secure$/);
  assert.notEqual(sessionOf(login).cookie, session.cookie);
  assert.equal((await app.call("GET", "/api/admin/v1/status", { session })).status, 401);

  for (let attempt = 0; attempt < 5; attempt++) {
    const wrong = await app.call("POST", "/api/auth/login", { body: { password: "wrong password!" } });
    assert.equal(wrong.status, 401);
  }
  const blocked = await app.call("POST", "/api/auth/login", { body: { password: PASSWORD } });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.json.error, "Too many attempts");
  assert.equal(Number(blocked.headers["retry-after"]), blocked.json.retryAfterSec);

  const live = sessionOf(login);
  const mutation = await app.call("POST", "/api/admin/v1/tokens", { session: live, body: {} });
  assert.equal(mutation.status, 429);
  assert.equal((await app.call("GET", "/api/admin/v1/status", { session: live })).status, 200);
});

test("TOTP is required once enabled and codes are single use", async (t) => {
  const app = await startConsole(t);
  const setup = await app.setup({ enableTotp: true });
  const { secret, otpauthUrl } = setup.json.totp;
  const confirm = (code) => app.call("POST", "/api/settings/totp/confirm", { session: setup.session, body: { code } });
  assert.equal((await app.call("GET", "/api/auth/session")).json.totpEnabled, false, "not on before a code is proven");
  assert.equal((await app.call("POST", "/api/auth/login", { body: { password: PASSWORD } })).status, 200);
  assert.equal((await confirm("12345")).status, 400);
  assert.equal((await confirm(totpCode(secret, currentStep() - 1))).status, 200);
  assert.equal(otpauthUrl, `otpauth://totp/HeLa%20Console:admin?secret=${secret}&issuer=HeLa%20Console`);

  const attempt = (totp) => app.call("POST", "/api/auth/login", { body: { password: PASSWORD, totp } });
  const code = totpCode(secret, currentStep());
  const wrong = code === "000000" ? "000001" : "000000";
  for (const bad of [undefined, wrong]) {
    const response = await attempt(bad);
    assert.deepEqual([response.status, response.json.error], [401, "Invalid credentials"]);
  }
  assert.equal((await attempt(code)).status, 200);
  assert.equal((await attempt(code)).status, 401);
});

test("password change, TOTP settings and logout", async (t) => {
  const app = await startConsole(t);
  const { session } = await app.setup();
  const other = sessionOf(await app.call("POST", "/api/auth/login", { body: { password: PASSWORD } }));
  const change = (currentPassword, newPassword) =>
    app.call("POST", "/api/settings/password", { session, body: { currentPassword, newPassword } });

  assert.equal((await change("wrong password!", "another long secret")).status, 401);
  assert.equal((await change(PASSWORD, "short")).status, 400);
  assert.equal((await change(PASSWORD, "another long secret")).status, 200);
  assert.equal((await app.call("GET", "/api/admin/v1/status", { session: other })).status, 401);
  assert.equal((await app.call("GET", "/api/admin/v1/status", { session })).status, 200);

  const totp = (password, enable) => app.call("POST", "/api/settings/totp", { session, body: { password, enable } });
  assert.equal((await totp("wrong password!", true)).status, 401);
  assert.ok((await totp("another long secret", true)).json.totp.secret);
  assert.equal((await totp("another long secret", false)).json.totpEnabled, false);
  const orphan = await app.call("POST", "/api/settings/totp/confirm", { session, body: { code: "000000" } });
  assert.equal(orphan.status, 400, "disabling also drops the pending secret");

  const logout = await app.call("POST", "/api/auth/logout", { session });
  assert.equal(logout.status, 200);
  assert.match(logout.headers["set-cookie"][0], /^hela_sid=;.*Max-Age=0/);
  assert.equal((await app.call("GET", "/api/admin/v1/status", { session })).status, 401);
});

test("a username set at first run is required at login", async (t) => {
  const app = await startConsole(t);
  await app.setup({ username: "suadmin" });
  assert.equal((await app.call("GET", "/api/auth/session")).json.usernameRequired, true);
  const login = (username) => app.call("POST", "/api/auth/login", { body: { username, password: PASSWORD } });
  assert.equal((await login(undefined)).status, 401);
  assert.equal((await login("someone")).status, 401);
  assert.equal((await login("suadmin")).status, 200);
});
