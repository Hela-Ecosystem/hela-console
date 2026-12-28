import assert from "node:assert/strict";
import { get } from "node:http";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { ADMIN_TOKEN, startConsole } from "./helpers.mjs";

const assertSecurityHeaders = (response) => {
  assert.equal(response.headers["x-content-type-options"], "nosniff");
  assert.equal(response.headers["x-frame-options"], "DENY");
  assert.equal(response.headers["referrer-policy"], "no-referrer");
  assert.match(response.headers["content-security-policy"], /default-src 'self'.*frame-ancestors 'none'/);
};

const until = async (condition) => {
  for (let i = 0; i < 100 && !condition(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(condition());
};

test("admin proxy enforces auth and CSRF and replaces client credentials", async (t) => {
  const app = await startConsole(t);
  assert.equal((await app.call("GET", "/api/admin/v1/status")).status, 401);
  const { session } = await app.setup();

  const read = await app.call("GET", "/api/admin/v1/catalog?q=a%20b&limit=5", {
    session,
    headers: { authorization: "Bearer client", "x-admin-token": "forged" },
  });
  assert.equal(read.status, 200);
  assert.equal(read.json.url, "/admin/v1/catalog?q=a%20b&limit=5");
  assert.equal(read.json.headers["x-admin-token"], ADMIN_TOKEN);
  for (const header of ["cookie", "authorization", "x-csrf-token"]) assert.equal(read.json.headers[header], undefined);
  assert.equal(read.headers["cache-control"], "no-store");

  for (const csrf of [undefined, "0".repeat(64)]) {
    const denied = await app.call("POST", "/api/admin/v1/tokens", { session: { ...session, csrf }, body: {} });
    assert.deepEqual([denied.status, denied.json.error], [403, "Invalid CSRF token"]);
  }
  const write = await app.call("POST", "/api/admin/v1/tokens", { session, body: { label: "x" } });
  assert.equal(write.json.body, '{"label":"x"}');
  assert.equal((await app.call("DELETE", "/api/admin/v1/tokens/abc", { session })).json.method, "DELETE");
  assert.equal((await app.call("POST", "/api/admin/v1/invoke", { session, body: {} })).status, 409);

  await app.stub.close();
  const down = await app.call("GET", "/api/admin/v1/status", { session });
  assert.deepEqual([down.status, down.json], [502, { ok: false, error: "Runtime admin API unavailable" }]);
});

test("SSE is streamed unbuffered and closed on logout", { timeout: 5000 }, async (t) => {
  const app = await startConsole(t);
  const { session } = await app.setup();
  const stream = await new Promise((resolve) =>
    get(
      { host: "127.0.0.1", port: app.port, path: "/api/admin/v1/events", headers: { cookie: session.cookie }, agent: false },
      resolve,
    ),
  );
  assert.equal(stream.headers["content-type"], "text/event-stream");
  stream.on("error", () => {});
  const first = await new Promise((resolve) => stream.once("data", resolve));
  assert.match(first.toString(), /data: \{"n":1\}/);
  const closed = new Promise((resolve) => stream.once("close", resolve));
  await app.call("POST", "/api/auth/logout", { session });
  await closed;
  await until(() => app.stub.sseClosed === 1);
});

test("static files, unknown routes, traversal, method and size limits", async (t) => {
  const app = await startConsole(t);
  const { session } = await app.setup();
  const types = {
    "/": "text/html; charset=utf-8",
    "/styles.css": "text/css; charset=utf-8",
    "/app.js": "text/javascript; charset=utf-8",
    "/fonts/a.woff2": "font/woff2",
  };
  for (const [path, type] of Object.entries(types)) {
    const response = await app.call("GET", path);
    assert.deepEqual([response.status, response.headers["content-type"]], [200, type]);
    assertSecurityHeaders(response);
  }

  const missing = [
    "/../state/console-state.json",
    "/fonts/../../state/console-state.json",
    "/fonts/..%2f..%2fstate%2fconsole-state.json",
    "/console-state.json",
    "/fonts/none.woff2",
    "/api/nope",
    "/api/auth/constructor",
    "/api/admin/v1/../status",
    "/api/admin/v1/%2e%2e/status",
  ];
  for (const path of missing) {
    const response = await app.call("GET", path, { session });
    assert.deepEqual([path, response.status, response.json?.ok], [path, 404, false]);
    assertSecurityHeaders(response);
  }

  const method = await app.call("GET", "/api/auth/login");
  assert.deepEqual([method.status, method.json.ok], [405, false]);
  assert.equal((await app.call("POST", "/", {})).status, 405);

  const invalid = await app.call("POST", "/api/auth/login", { raw: "{" });
  assert.equal(invalid.status, 400);

  const raw = "x".repeat(1024 * 1024 + 1);
  for (const [path, options] of [["/api/auth/login", { raw }], ["/api/admin/v1/invoke", { raw, session }]]) {
    const response = await app.call("POST", path, options);
    assert.deepEqual([response.status, response.json], [413, { ok: false, error: "Request body too large" }]);
    assertSecurityHeaders(response);
  }
});

test("rotating X-Forwarded-For entries does not escape the login limiter behind a proxy", async (t) => {
  const app = await startConsole(t, { trustProxy: true });
  await app.setup();
  const statuses = [];
  for (let i = 0; i < 7; i++) {
    const response = await app.call("POST", "/api/auth/login", {
      body: { password: "wrong password!" },
      headers: { "x-forwarded-for": `10.0.0.${i}, 192.0.2.9` },
    });
    statuses.push(response.status);
  }
  assert.deepEqual(statuses, [401, 401, 401, 401, 401, 429, 429]);
});

test("health probe, MCP URL only for signed-in users, and every UI module is served", async (t) => {
  const app = await startConsole(t, {
    mcpUrl: "https://mcp.example/mcp",
    publicDir: fileURLToPath(new URL("../public/", import.meta.url)),
  });
  assert.deepEqual((await app.call("GET", "/healthz")).json, { ok: true });
  assert.equal((await app.call("GET", "/api/auth/session")).json.mcpUrl, undefined);
  const { session } = await app.setup();
  assert.equal((await app.call("GET", "/api/auth/session", { session })).json.mcpUrl, "https://mcp.example/mcp");
  for (const path of ["/", "/styles.css", "/app.js", "/ui.js", "/views.js", "/qr.js"]) {
    assert.equal((await app.call("GET", path)).status, 200, path);
  }
});
