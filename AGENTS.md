# Agent Router: handoff / working notes

Read this first. It is the current state of the project and the rules for continuing it (written for Codex; any agent can use it).

## What this is
A **macOS desktop app (Electron)** that embeds an OpenAI-compatible gateway. Clients (Cursor, OpenAI SDK, curl) send `model: "auto"`. A **main model** (one model on an installed CLI, chosen by the user or automatically) reads each request and delegates it to the best-fit model among everything the installed **Claude Code** and **Codex CLI** offer. Results come back in OpenAI format. A small dashboard shows CLI status, lets you pick the main model, try prompts, and see every decision.

There is **no config file**. Settings live in SQLite (one JSON row) with built-in defaults; CLI install/login state and model catalogs are discovered at runtime. Decisions already made (do not re-ask): Electron, macOS first, tray-resident, TypeScript/Node >=22, Hono, zod, vitest, SQLite, React+Vite+Tailwind v4, **BoardUI** components, **Recharts** for charts (no Pro license), no model ids in code, read-only by default, one ready CLI is enough, four dashboard pages.

## Layout
```
packages/schema     shared zod schemas/types (Settings, BackendHealth, admin API shapes)
packages/core       the gateway as a library (startGateway); src/service.ts is the request lifecycle
apps/gateway        headless CLI: router start | doctor | keys
apps/dashboard      React renderer (src/pages/*, BoardUI in src/components/{base,application,foundations})
apps/desktop        Electron main (src/main.ts), preload, tray, electron-builder config
e2e/                Playwright tests that launch the real Electron app
docs/               architecture, routing, backends (verified CLI flags), security
```
Ports: API `127.0.0.1:8787/v1`, admin `:8788` (`/admin/api/*` + dashboard at `/`).

Key files: `packages/core/src/backends/health.ts` (`HealthMonitor`: install, login, model discovery), `config/manager.ts` (`ConfigManager`: Settings + health -> runtime config, main-model resolution), `routing/engine.ts` (delegation), `store/db.ts` (SQLite, `settings` table).

## Commands
```
npm install
npm run dev            # desktop app (rebuilds native module for Electron, builds dashboard)
npm run ci             # native:node -> lint -> typecheck -> test -> build -> Electron E2E -> native:node
npm test               # backend (vitest) + dashboard component tests
npm run demo           # headless demo on the fake backend
node apps/gateway/bin/router.mjs doctor [--verify]
```
**Native module gotcha:** `better-sqlite3` is compiled per runtime. Tests/CLI need `npm run native:node`; the Electron app and E2E need `npm run native:electron`. `NODE_MODULE_VERSION` errors mean the wrong one is active. `npm run ci` ends on the Node build.

## State (all green as of last run)
`npm run ci` covers the gateway, dashboard, and Electron: about 100 backend tests, 8 dashboard tests, 3 Electron E2E tests.

**Autonomous setup.** `HealthMonitor` probes each CLI (installed, logged in via `claude auth status` / `codex login status`, then model discovery: `claude` through a stream-json initialize control request, `codex` through `app-server` JSON-RPC). Health re-checks every 60 s, models are cached 10 minutes. A CLI is *ready* if installed and not known to be logged out; one ready CLI is enough. If none is ready, requests return 503 `no_backend_ready` and the Setup page shows install/login hints.

**Main model.** `Settings.mainModel` (`{backend,id}` or null). If the saved backend is ready it is used (custom ids allowed). Otherwise one is picked automatically (claude-code first, then codex; recommended model or first). The only virtual model is `auto`. `routing/engine.ts` `delegate()` sends the main model a planner prompt (candidates, previous model, mode, context, task) and expects `{"model":"<backend:id>"}`; invalid or failed replies keep the main model; with one eligible candidate there is no planner call. `Settings.allowedModels` (empty = all) limits candidates and `X-Route-*` overrides in `ConfigManager.rebuild`; the main model is always kept. `X-Session-Id` pinning still applies. Aliases are `backend:modelId`.

**Effort and speed.** `runtime/effort.ts` parses client hints (`reasoning_effort`, `reasoning.effort`, `speed`, `service_tier`, headers `X-Route-Effort` / `X-Route-Speed`). Effort reaches the executing CLI through `BackendRequest.effort`; speed is Codex-only (`service_tier="priority"` for fast, `"default"` otherwise, always explicit) and also adds a line to the planner prompt; Claude Code ignores it. Both are recorded in decision details.

**Network access.** `Settings.server.lan` (off by default, applies at startup; `ROUTER_LAN=1` / `--lan` forces it) binds only the API port to `0.0.0.0`; the admin port always stays on loopback. `GET /admin/api/network` reports the live state and `pendingRestart`; Settings has the toggle and a Restart button (IPC `router:relaunch`). `server.host` is not patchable.

**Dashboard (4 pages).** Setup (`/`), Playground, Activity (Live + History tabs), Settings (General + API keys tabs). Legacy routes redirect.

**Admin API.** `GET /health`, `POST /health/refresh`, `GET /backends`, `GET/PUT /settings`, `POST /routing/simulate`, `/decisions`, `/keys`, `/requests/active`, `/events` (SSE), `/workdir/check`, `/playground/run`, `/overview`.

Launching the desktop app with `--background` keeps the window hidden (and hides the Dock icon on macOS); the tray stays resident and the gateway keeps serving. The E2E test covers this.

Real `claude` and `codex` were checked end to end: the main model was chosen automatically, 22 models were discovered, trivial prompts were delegated to a small model, and `router doctor --verify` answered on both CLIs. Flags are recorded in `docs/backends.md`. No committed visual baselines.

## Rules for working here
- **UI:** use BoardUI. Install components with `npx boardui@latest add <name> --yes` (run from `apps/dashboard`); never hand-build lookalikes. Style with semantic tokens (`text-text-primary`, `bg-background-primary-default`, `border-border-button-default`, `text-body-regular`, ...), merge classes with `cx()` from `@/utils/cx`, no raw palette classes, no `dark:` colour overrides. Details: `apps/dashboard/AGENTS.md` and `.claude/skills/boardui/SKILL.md`. BoardUI's `Button`/`IconButton` use `disabled`, not `isDisabled`; React Aria form components use `isDisabled`.
- BoardUI source in `src/components/**` is vendored and excluded from lint; the dashboard tsconfig turns off `noUncheckedIndexedAccess` for it. Don't edit it casually.
- Never hardcode model ids in code; they come from CLI discovery or the user's setting.
- Don't reintroduce a config file, rules, or per-model dashboard tables. Settings go through `SettingsSchema` and `/admin/api/settings`.
- Adapters: args arrays only, prompt over stdin, minimal env. Don't add a shell.
- Safety invariants have tests (workdir traversal/symlink, edit-mode gating, abort kills the child process). Keep them green.
- Desktop first run creates `<userData>/workspace` as the default workdir. Keep test and demo controls out of the desktop UI. Headless demos and tests use `FakeBackend` through the `backends` gateway option.
- Verify changes to model execution and routing with the installed Claude Code and Codex backends. Env overrides for tests and dev: `ROUTER_CLAUDE_COMMAND`, `ROUTER_CODEX_COMMAND`, `ROUTER_PORT`, `ROUTER_ADMIN_PORT`; headless: `ROUTER_DATA_DIR`, `ROUTER_ADMIN_TOKEN`, `ROUTER_WORKDIR`, `ROUTER_DASHBOARD_DIR`.

## Known gaps / next work (priority order)
1. Packaging: decided to ship **unsigned** builds on mac, Windows and Linux (`npm run dist:mac|win|linux`; do not set up signing or notarization). Only `dist:mac` has been built and launched; Win/Linux are configured but untested and should be built on their own OS or in CI. Desktop `package.json` keeps `@agent-router/core` and `schema` in devDependencies (esbuild bundles them) and `better-sqlite3` as the one runtime dependency. Add an app icon (tray uses a code-generated template image).
2. Dashboard bundle: main chunk ~717 kB and Settings chunk ~440 kB (Recharts via the Keys sparkline); split vendor chunks.
3. Changes to the CLI command paths (`ROUTER_*_COMMAND`) apply only after restart.
4. Optional: sort the Claude model list (aliases first, then IDs by family/version).
5. Optional: start-at-login option for the tray app.

## Gotchas learned
- `claude --model haiku` output reported a different model in the stream. Inspect actual model behavior in Activity or use `router doctor --verify`.
- When `extraArgs` is omitted, the Claude adapter uses `--safe-mode` on releases that advertise it in `--help`.
- Admin SSE uses `fetch` streaming (EventSource can't send the Authorization header).
- macOS GUI apps don't inherit the shell PATH; `main.ts` prepends Homebrew and `~/.local/bin`.
- Playwright E2E once failed with "Welcome to Agent Router" not found, then passed on rerun; likely files changing mid-run. Check traces if it recurs.
- A PreToolUse hook in the author's Claude Code environment asks for facts/rollback notes before destructive shell commands and file creation; it does not apply to Codex.
