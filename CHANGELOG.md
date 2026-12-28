# Changelog

## [0.2.0] - 2026-12-28

### Changed
- Redesigned UI on the hela.my.id tokens: numbered sidebar, sticky top bar, hash routing, Ctrl+K command palette, micro-animations (off under reduced motion), EN/ID interface labels.
- Overview updates in place (no 5 s redraw) with a call sparkline and cell start/restart. Playground builds a form from the tool's input schema and keeps a session history. Logs filter, pause and reconnect. Tokens can be rotated, and snippets cover generic MCP JSON, Claude Code and Codex.
- TOTP turns on only after a code is verified, with a locally generated QR code.

### Fixed
- The "read-only" preset now creates a read-only token (needs a runtime with `readOnly` support; older runtimes are refused).
- Custom scope checkboxes showed for every preset; dialog errors appeared behind the dialog; the audit and event lists asked for no limit.
- Login rate limiting used the client-controlled first `X-Forwarded-For` entry.
- Background polling no longer keeps a session alive forever. CI ran on a branch that does not exist.

### Added
- Optional admin username.
- `HELA_CONSOLE_MCP_URL`, `GET /healthz`.

## [0.1.0] - 2026-12-20

Initial release.

### Added
- Single-admin console server for HeLa Runtime: bootstrap-token setup, scrypt password hashing, optional TOTP (single-use codes), hashed in-memory sessions, CSRF protection, per-IP login rate limiting with exponential backoff, security headers and CSP.
- Authenticated JSON/SSE proxy to the runtime admin API (`/api/admin/v1/*`) with `X-Admin-Token` injection, no cookie forwarding, unbuffered SSE streaming, and 502 mapping for an unreachable or rejected admin API.
- Swiss Archival web UI (`public/`): setup/login, Overview with cell cards and live polling, Catalog search/detail, Clients token presets/custom scopes/reveal-once credentials, Playground with destructive-call confirmation, Logs/Audit, Updates check/apply, Settings (password, TOTP, sign out); responsive layout, bundled Plus Jakarta Sans and JetBrains Mono fonts, no external requests.
- `HELA_CONSOLE_TRUST_PROXY=1` opt-in for using the first `X-Forwarded-For` hop in login rate limiting; `HELA_CONSOLE_COOKIE_SECURE=1` for forcing Secure cookies behind TLS.
- Dockerfile and test suite (`npm test`).
