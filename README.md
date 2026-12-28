# hela-console

Web console server for HeLa Runtime: single-admin login and a proxy to the runtime admin API. No runtime dependencies; Node 22+.

```sh
npm install && npm run build
npm start
npm test
```

## Configuration

| Flag | Environment | Default |
| --- | --- | --- |
| `--host` | `HELA_CONSOLE_HOST` | `127.0.0.1` |
| `--port` | `HELA_CONSOLE_PORT` | `8092` |
| `--state-dir` | `HELA_CONSOLE_STATE_DIR` | `$HELA_STATE_DIR/console`, else `~/.local/state/hela-console` |
| | `HELA_ADMIN_URL` | `http://127.0.0.1:8091` |
| | `HELA_ADMIN_TOKEN` | |
| | `HELA_ADMIN_TOKEN_FILE` | `$HELA_STATE_DIR/admin.token`, else `~/.local/state/hela-runtime/admin.token` |
| | `HELA_CONSOLE_MCP_URL` | shown in client snippets; else `<console origin>/mcp` |
| | `HELA_CONSOLE_COOKIE_SECURE=1` | `Secure` is otherwise set only for `x-forwarded-proto: https` |

## First run

Without a password, the server prints a bootstrap token to stderr and writes it to `<state-dir>/bootstrap.token`. Enter it on the setup screen to choose a password (12+ characters) and optionally enable TOTP. A username is optional; when set, login requires it. TOTP takes effect only after you enter a code from the authenticator.

Read-only tokens, cell start and accurate write badges need a HeLa Runtime newer than 1.6.3.

## Operational notes

- Sessions live in memory: a restart signs everyone out. Idle limit 8 h, absolute limit 24 h.
- Failed attempts are throttled per peer address (5 per minute, then 30 s, 2 min, 10 min). Behind a reverse proxy set `HELA_CONSOLE_TRUST_PROXY=1` so the last `X-Forwarded-For` hop (the one your proxy adds) is used; never enable it when the console is directly reachable.
- Each TOTP code is accepted once.
- To reset a lost password or TOTP device, stop the server, delete `<state-dir>/console-state.json`, and start it again.
- Terminate TLS in a reverse proxy before exposing the console beyond localhost.
