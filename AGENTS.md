# Agent Router: handoff / working notes

Read this first. It is the current state of the project and the rules for continuing it (written for Codex; any agent can use it).

## What this is
A **macOS desktop app (Electron)** that embeds an OpenAI-compatible gateway. Clients (Cursor, OpenAI SDK, curl) pick a virtual model; the router classifies the task and runs **Claude Code** or **Codex CLI** with a concrete model from `router.yaml`, returning OpenAI-format results. A dashboard configures routing and shows every decision. Decisions already made (do not re-ask): Electron, macOS first, tray-resident, TypeScript/Node >=22, Hono, zod, vitest, SQLite, React+Vite+Tailwind v4, **BoardUI** components, **Recharts** for charts (no Pro license), model ids only in config, read-only by default.

## Layout
```
packages/schema     shared zod schemas/types
packages/core       the gateway as a library (startGateway); src/service.ts is the request lifecycle
apps/gateway        headless CLI: router start | doctor | keys
apps/dashboard      React renderer (src/pages/*, BoardUI in src/components/{base,application,foundations})
apps/desktop        Electron main (src/main.ts), preload, tray, electron-builder config
e2e/                Playwright test that launches the real Electron app
docs/               architecture, routing, backends (verified CLI flags), security
```
Ports: API `127.0.0.1:8787/v1`, admin `:8788` (`/admin/api/*` + dashboard at `/`).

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
`npm run ci` covers the gateway, dashboard, and Electron. Backend tests cover text Responses API compatibility, key-scoped CLI session resume, and Auto conversation handoffs across backends and restarts. The desktop test covers single-model onboarding, Auto settings, API key creation, a Playground run, virtualized Decisions and Live requests tables, keyboard navigation, and theme persistence at the minimum window size.

Onboarding discovers models from the installed CLIs (`GET /admin/api/backends/:id/models`, implemented in `packages/core/src/backends/modelCatalog.ts`: `claude` via a stream-json initialize control request, `codex` via `app-server` JSON-RPC over stdio, 10 s timeout). The dashboard shows them in a ComboBox that also accepts custom IDs, and falls back to manual entry if discovery fails. Tests use `test/fixtures/fake-model-catalog.mjs`; discovery was also run by hand against the real `claude` (14 models, ~0.9 s) and `codex` (8 models, ~0.2 s); CI does not run it.

Launching the desktop app with `--background` keeps the window hidden (and hides the Dock icon on macOS); the tray stays resident and the gateway keeps serving. The E2E test covers this.

Real `claude` (2.1.336) and `codex` (0.174.0) adapters were smoke-tested with a one-word prompt. Flags are recorded in `docs/backends.md`. All eight dashboard pages were visually checked in Electron in light and dark mode at 1000, 1180, and 1440 px. Demo onboarding was checked at 1000 px in both themes. The pass used screenshots and axe checks. There are no committed visual baselines.

## Rules for working here
- **UI:** use BoardUI. Install components with `npx boardui@latest add <name> --yes` (run from `apps/dashboard`); never hand-build lookalikes. Style with semantic tokens (`text-text-primary`, `bg-background-primary-default`, `border-border-button-default`, `text-body-regular`, ...), merge classes with `cx()` from `@/utils/cx`, no raw palette classes, no `dark:` colour overrides. Details: `apps/dashboard/AGENTS.md` and `.claude/skills/boardui/SKILL.md`. BoardUI's `Button`/`IconButton` use `disabled`, not `isDisabled`; React Aria form components use `isDisabled`.
- BoardUI source in `src/components/**` is vendored and excluded from lint; the dashboard tsconfig turns off `noUncheckedIndexedAccess` for it. Don't edit it casually.
- Never hardcode model ids in code; they live in `router.yaml`.
- Adapters: args arrays only, prompt over stdin, minimal env. Don't add a shell.
- Safety invariants have tests (workdir traversal/symlink, edit-mode gating, abort kills the child process). Keep them green.
- The repository's sample `router.yaml` supports headless demos. Desktop first-run creates an empty model configuration with Claude Code and Codex disabled until setup, and sets the workdir to `<userData>/workspace`. Keep test and demo controls out of the desktop UI.
- Verify changes to model execution and routing with the installed Claude Code and Codex backends. Set `ROUTER_E2E_CODEX_MODEL` to a model ID from the installed Codex catalog to run the Electron Chat flow against Codex.

## Known gaps / next work (priority order)
1. Packaging: `npm run dist` is unsigned; signing/notarization needs Apple credentials. Add an app icon (tray uses a code-generated template image).
2. Changes to `backends.*.command` / `extraArgs` apply only after restart.
3. Dashboard bundle: main chunk ~720 kB; split vendor chunks.
4. Optional: sort the Claude model list (aliases first, then IDs by family/version); discovery verified by hand, alias resolution is not.
5. Optional: start-at-login option for the tray app.
6. Remove the Models and Virtual models tables, including their add, edit, and delete controls, from the dashboard. Keep the primary model selector and Auto routing available.

## Gotchas learned
- `claude --model haiku` output reported a different model in the stream. Inspect actual model behavior in Decisions or use `router doctor --verify`.
- When `extraArgs` is omitted, the Claude adapter uses `--safe-mode` on releases that advertise it in `--help`. Set `extraArgs: []` to load the user's usual Claude customizations.
- Admin SSE uses `fetch` streaming (EventSource can't send the Authorization header).
- macOS GUI apps don't inherit the shell PATH; `main.ts` prepends Homebrew and `~/.local/bin`.
- Playwright E2E failed twice once with "Welcome to Agent Router" not found, then passed on rerun and in `npm run ci`; likely caused by files changing mid-run. Cause not confirmed, so check traces if it recurs.
- A PreToolUse hook in the author's Claude Code environment asks for facts/rollback notes before destructive shell commands and file creation; it does not apply to Codex.
