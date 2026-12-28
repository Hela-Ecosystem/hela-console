#!/usr/bin/env node
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { createConsoleServer } from "./server.js";

function main(): void {
  const { values } = parseArgs({
    options: {
      host: { type: "string" },
      port: { type: "string" },
      "state-dir": { type: "string" },
    },
  });
  const env = process.env;
  const host = values.host ?? (env.HELA_CONSOLE_HOST || "127.0.0.1");
  const portText = values.port ?? (env.HELA_CONSOLE_PORT || "8092");
  const port = Number(portText);
  if (!/^\d+$/.test(portText) || port > 65535) throw new Error(`Invalid port: ${portText}`);

  const runtimeStateDir = env.HELA_STATE_DIR;
  const stateDir = resolve(
    values["state-dir"] ??
      (env.HELA_CONSOLE_STATE_DIR ||
        (runtimeStateDir ? join(runtimeStateDir, "console") : join(homedir(), ".local/state/hela-console"))),
  );
  const tokenFile =
    env.HELA_ADMIN_TOKEN_FILE ||
    join(runtimeStateDir || join(homedir(), ".local/state/hela-runtime"), "admin.token");

  const mcpUrl = env.HELA_CONSOLE_MCP_URL || undefined;
  if (mcpUrl && !/^https?:$/.test(new URL(mcpUrl).protocol)) throw new Error("HELA_CONSOLE_MCP_URL must use http or https");

  const { server, close } = createConsoleServer({
    mcpUrl,
    stateDir,
    admin: { url: env.HELA_ADMIN_URL || "http://127.0.0.1:8091", token: env.HELA_ADMIN_TOKEN, tokenFile },
    cookieSecure: env.HELA_CONSOLE_COOKIE_SECURE === "1",
    trustProxy: env.HELA_CONSOLE_TRUST_PROXY === "1",
  });

  server.on("error", (error) => {
    process.stderr.write(`[hela-console] ${error.message}\n`);
    process.exit(1);
  });
  server.listen(port, host, () => {
    const shown = host.includes(":") ? `[${host}]` : host;
    const bound = server.address();
    const boundPort = typeof bound === "object" && bound ? bound.port : port;
    process.stderr.write(`[hela-console] listening on http://${shown}:${boundPort}\n`);
  });

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => void close().then(() => process.exit(0)));
  }
}

try {
  main();
} catch (error) {
  process.stderr.write(`[hela-console] ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}
