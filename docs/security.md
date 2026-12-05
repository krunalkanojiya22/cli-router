# Security

| Concern | Mechanism |
|---|---|
| Two credentials | Client API keys (`/v1/*`) and the admin token (`/admin/api/*`) are separate; a client key cannot call admin routes. |
| Keys at rest | sha256 + per-key salt, constant-time compare; shown once at creation; never logged. |
| Admin token (desktop) | Generated on first run, encrypted with the OS keychain via Electron `safeStorage`, injected into the renderer through a preload bridge. Never written to `localStorage`. If no keychain is available it lives for one launch only. (Web mode: kept in memory; optional `sessionStorage` opt-in.) |
| Workdir | `X-Workdir` / the default workdir setting is `realpath`-resolved and must sit inside an allowed root (also realpath-resolved). `..`, symlink escapes, NUL bytes, relative paths and sibling-prefix tricks are rejected (tested). |
| Safe by default | Read-only: claude `--permission-mode plan` with edit/shell tools denied; codex `-s read-only`. Edit needs `X-Mode: edit` (or the default mode set to edit in Settings) **and** an edit-permitted key. |
| Process hygiene | Args arrays only, no shell; prompt via stdin; minimal env; SIGTERM → SIGKILL; client disconnect or admin cancel kills the process (tested with a real child). |
| Limits | Per-key rate limit, per-backend and global concurrency (429), request body size, per-request timeout. |
| Network | Binds `127.0.0.1` by default. Optional LAN access (`server.lan`, off by default, applied at startup) opens only the API port on all interfaces, with a logged warning; the admin API and dashboard stay on loopback, and `host` cannot be changed through the admin API. There is no TLS. CORS on the admin API is restricted to known origins (the desktop app is same-origin and needs none). |
| Electron | `contextIsolation`, `sandbox`, no `nodeIntegration`; navigation locked to the gateway origin; external links open in the system browser; single instance. |
| Privacy | Optional redaction of prompt/response bodies in stored decisions; retention (default 30 days). |
| Session ownership | `X-Session-Id` is a client label scoped to the authenticated API key. Only a backend-issued ID from that key's successful turn can resume a CLI session. The gateway rechecks the key's edit permission and the workdir allowlist on every turn. |

`X-Session-Id` opts into CLI session files. It also stores successful text turns and tool activity summaries in the local SQLite database. The router can forward recent excerpts to the newly selected backend within the same conversation. The router removes this history when an inactive session expires under `logging.retentionDays` or its key is deleted. Prompt and response redaction apply to decision previews. CLI session files have their own storage and retention.

Known limits: the gateway is not a sandbox. In edit mode the agent can change files inside the workdir. Anyone holding an edit-permitted key can drive that. Keep the bind local, or put TLS in front.
