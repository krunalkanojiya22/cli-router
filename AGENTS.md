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
`npm run ci` passes: 78 backend tests, 6 dashboard component tests, 1 Electron E2E (onboarding -> key -> playground -> decision in history, no page errors). **Nothing is committed yet** (branch `master`, only the initial commit).

Real `claude` (2.1.336) and `codex` (0.174.0) adapters smoke-tested with a one-word prompt; flags recorded in `docs/backends.md`. The dashboard has **not been inspected visually** (the Chrome extension timed out); only the Electron E2E exercised it. A visual pass (layout, dark mode, contrast, ~1000px width) is the most valuable next check.

## Rules for working here
- **UI:** use BoardUI. Install components with `npx boardui@latest add <name> --yes` (run from `apps/dashboard`); never hand-build lookalikes. Style with semantic tokens (`text-text-primary`, `bg-background-primary-default`, `border-border-button-default`, `text-body-regular`, ...), merge classes with `cx()` from `@/utils/cx`, no raw palette classes, no `dark:` colour overrides. Details: `apps/dashboard/AGENTS.md` and `.claude/skills/boardui/SKILL.md`. BoardUI's `Button`/`IconButton` use `disabled`, not `isDisabled`; React Aria form components use `isDisabled`.
- BoardUI source in `src/components/**` is vendored and excluded from lint; the dashboard tsconfig turns off `noUncheckedIndexedAccess` for it. Don't edit it casually.
- Never hardcode model ids in code; they live in `router.yaml`.
- Adapters: args arrays only, prompt over stdin, minimal env. Don't add a shell.
- Safety invariants have tests (workdir traversal/symlink, edit-mode gating, abort kills the child process). Keep them green.
- The sample `router.yaml` runs on the fake backend (demo mode). Desktop first-run copies it and sets the workdir to `<userData>/workspace`.

## Known gaps / next work (priority order)
1. Visual QA of every dashboard page in the Electron window (light/dark, ~1000px width).
2. `X-Session-Id` full resume (hook only today) and `POST /v1/responses` (v1.1).
3. Tables: add row virtualization (currently sticky header + cursor "Load more").
4. Codex tool-activity mapping (`command_execution`, `file_change`, ...) comes from documented types, not a recorded run: capture a real tool-using run as a fixture.
5. Spawned `claude` loads the user's hooks/CLAUDE.md (~50k tokens per call). Consider a sensible default `extraArgs` after checking `claude --help`.
6. Packaging: `npm run dist` is unsigned; signing/notarization needs Apple credentials. Add an app icon (tray uses a code-generated template image).
7. Changes to `backends.*.command` / `extraArgs` apply only after restart.
8. Dashboard bundle: main chunk ~720 kB; split vendor chunks.

## Gotchas learned
- `claude --model haiku` output reported a different model in the stream; verify ids with the dashboard's Verify button or `router doctor --verify`.
- Admin SSE uses `fetch` streaming (EventSource can't send the Authorization header).
- macOS GUI apps don't inherit the shell PATH; `main.ts` prepends Homebrew and `~/.local/bin`.
- A PreToolUse hook in the author's Claude Code environment asks for facts/rollback notes before destructive shell commands and file creation; it does not apply to Codex.
