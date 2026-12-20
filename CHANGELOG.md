# Changelog

## [0.1.0] - 2026-12-20

Initial release.

### Added
- Single-admin console server for HeLa Runtime: bootstrap-token setup, scrypt password hashing, optional TOTP (single-use codes), hashed in-memory sessions, CSRF protection, per-IP login rate limiting with exponential backoff, security headers and CSP.
- Authenticated JSON/SSE proxy to the runtime admin API (`/api/admin/v1/*`) with `X-Admin-Token` injection, no cookie forwarding, unbuffered SSE streaming, and 502 mapping for an unreachable or rejected admin API.
- Swiss Archival web UI (`public/`): setup/login, Overview with cell cards and live polling, Catalog search/detail, Clients token presets/custom scopes/reveal-once credentials, Playground with destructive-call confirmation, Logs/Audit, Updates check/apply, Settings (password, TOTP, sign out); responsive layout, bundled Plus Jakarta Sans and JetBrains Mono fonts, no external requests.
- `HELA_CONSOLE_TRUST_PROXY=1` opt-in for using the first `X-Forwarded-For` hop in login rate limiting; `HELA_CONSOLE_COOKIE_SECURE=1` for forcing Secure cookies behind TLS.
- Dockerfile and test suite (`npm test`).
