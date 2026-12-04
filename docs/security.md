# Security

| Concern | Mechanism |
|---|---|
| Two credentials | Client API keys (`/v1/*`) and the admin token (`/admin/api/*`) are separate; a client key cannot call admin routes. |
| Keys at rest | sha256 + per-key salt, constant-time compare; shown once at creation; never logged. |
| Admin token (desktop) | Generated on first run, encrypted with the OS keychain via Electron `safeStorage`, injected into the renderer through a preload bridge. Never written to `localStorage`. If no keychain is available it lives for one launch only. (Web mode: kept in memory; optional `sessionStorage` opt-in.) |
| Workdir | `X-Workdir` / config default is `realpath`-resolved and must sit inside an allowed root (also realpath-resolved). `..`, symlink escapes, NUL bytes, relative paths and sibling-prefix tricks are rejected (tested). |
| Safe by default | Read-only: claude `--permission-mode plan` with edit/shell tools denied; codex `-s read-only`. Edit needs `X-Mode: edit` or a profile `mode: edit` **and** an edit-permitted key. |
| Process hygiene | Args arrays only, no shell; prompt via stdin; minimal env; SIGTERM → SIGKILL; client disconnect or admin cancel kills the process (tested with a real child). |
| Limits | Per-key rate limit, per-backend and global concurrency (429), request body size, per-request timeout. |
| Network | Binds `127.0.0.1` by default; loud warning on `0.0.0.0`. CORS on the admin API is restricted to configured origins (the desktop app is same-origin and needs none). |
| Electron | `contextIsolation`, `sandbox`, no `nodeIntegration`; navigation locked to the gateway origin; external links open in the system browser; single instance. |
| Privacy | Optional redaction of prompt/response bodies in stored decisions; retention (default 30 days). |
| Session ownership | `X-Session-Id` is a client label scoped to the authenticated API key. Only a backend-issued ID from that key's successful turn can resume a CLI session. The gateway rechecks the key's profile and edit permissions and the workdir allowlist on every turn. |

Session opt-in stores transcripts in the CLI's local session files. Router log redaction and retention apply to the router database and do not redact or delete CLI transcripts.

Known limits: the gateway is not a sandbox. In edit mode the agent can change files inside the workdir. Anyone holding an edit-permitted key can drive that. Keep the bind local, or put TLS in front.
