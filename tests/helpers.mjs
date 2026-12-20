import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConsoleServer } from "../dist/server.js";

export const PASSWORD = "correct horse battery";
export const ADMIN_TOKEN = "stub-admin-token";

const listen = (server) =>
  new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));

export async function startStub() {
  const stub = { sseClosed: 0 };
  const server = createServer((req, res) => {
    if (req.url === "/admin/v1/events") {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write('event: runtime\ndata: {"n":1}\n\n');
      res.on("close", () => stub.sseClosed++);
      return;
    }
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const status = req.url.startsWith("/admin/v1/invoke") ? 409 : 200;
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() }),
      );
    });
  });
  const port = await listen(server);
  stub.url = `http://127.0.0.1:${port}`;
  stub.close = () => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  };
  return stub;
}

export async function startConsole(t, overrides = {}) {
  const root = mkdtempSync(join(tmpdir(), "hela-console-test-"));
  const publicDir = join(root, "public");
  mkdirSync(join(publicDir, "fonts"), { recursive: true });
  writeFileSync(join(publicDir, "index.html"), "<!doctype html><title>stub</title>");
  writeFileSync(join(publicDir, "styles.css"), "body{}");
  writeFileSync(join(publicDir, "app.js"), "void 0;");
  writeFileSync(join(publicDir, "fonts", "a.woff2"), "font");
  const stub = await startStub();
  const stateDir = join(root, "state");
  const announced = [];
  const app = createConsoleServer({
    stateDir,
    publicDir,
    admin: { url: stub.url, token: ADMIN_TOKEN, tokenFile: join(root, "unused") },
    announce: (line) => announced.push(line),
    ...overrides,
  });
  const port = await listen(app.server);
  t.after(async () => {
    await app.close();
    await stub.close();
    rmSync(root, { recursive: true, force: true });
  });

  const context = { port, stateDir, stub, announced };
  context.bootstrapToken = () => announced[0]?.match(/token: (\S+)/)[1];
  context.call = (method, path, options) => call(port, method, path, options);
  context.setup = async (extra = {}) => {
    const response = await context.call("POST", "/api/auth/setup", {
      body: { bootstrapToken: context.bootstrapToken(), password: PASSWORD, ...extra },
    });
    return { ...response, session: sessionOf(response) };
  };
  return context;
}

export const sessionOf = (response) => ({
  cookie: response.headers["set-cookie"]?.[0].split(";")[0],
  csrf: response.json?.csrfToken,
});

/** Uses node:http so that dot segments reach the server unnormalised. */
export function call(port, method, path, { body, raw, session, headers = {} } = {}) {
  const payload = raw ?? (body === undefined ? undefined : JSON.stringify(body));
  const sent = { ...headers };
  if (payload !== undefined) {
    sent["content-type"] = "application/json";
    sent["content-length"] = Buffer.byteLength(payload);
  }
  if (session?.cookie) sent.cookie = session.cookie;
  if (session?.csrf) sent["x-csrf-token"] = session.csrf;
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, method, path, headers: sent, agent: false }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString();
        let json;
        try {
          json = JSON.parse(text);
        } catch {
          json = undefined;
        }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on("error", reject);
    req.end(payload);
  });
}
