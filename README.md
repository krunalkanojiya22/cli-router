# Agent Router

**An OpenAI-compatible gateway for your local coding agents, packaged as a macOS desktop app.**

Point Cursor, Continue, the OpenAI SDK or `curl` at Agent Router and pick a *virtual model* such as `auto`, `fast` or `sonnet-5.5`. The router classifies each task, chooses a concrete model from your own configuration, runs it through **Claude Code** or **Codex CLI**, and returns the result in standard OpenAI format. A built-in dashboard lets you edit routing, try prompts, and see why every request went where it did.

```
 Cursor / Continue / OpenAI SDK / curl
                │   POST /v1/chat/completions   model: "auto"
                ▼
 ┌─────────────────────────────────────────────────────────────┐
 │ Agent Router (Electron app, tray-resident)                  │
 │                                                             │
 │  features → classifier → rules → (LLM fallback) → fallbacks │
 │                              │                              │
 │                    ┌─────────┴─────────┐                    │
 │                    ▼                   ▼                    │
 │             Claude Code CLI       Codex CLI                 │
 └─────────────────────────────────────────────────────────────┘
                │
                ▼   OpenAI-format response + x_router decision
```

macOS first (Electron). The same gateway also runs headless with `router start`.

## Contents

- [Features](#features)
- [Requirements](#requirements)
- [Quick start](#quick-start)
- [Using the gateway](#using-the-gateway)
- [How routing works](#how-routing-works)
- [Configuration](#configuration)
- [Dashboard](#dashboard)
- [Security model](#security-model)
- [Project layout](#project-layout)
- [Development](#development)
- [Troubleshooting](#troubleshooting)
- [Status and roadmap](#status-and-roadmap)

## Features

- **Drop-in OpenAI API.** `/v1/chat/completions` (streaming and non-streaming), a text subset of `/v1/responses`, and `/v1/models`. Existing SDKs and editors work by changing the base URL.
- **Task-aware routing.** Auto uses local heuristics and ordered rules, with an optional economy model for lighter jobs. Other virtual models can opt into a classifier model for low-confidence requests.
- **Two real backends.** Claude Code and Codex CLI, plus a built-in fake backend for demo mode and tests. Model ids live in `router.yaml`, never in code.
- **Safe fallback.** If a backend fails before any output has streamed, the router moves to the next model in the chain. In edit mode it only falls back before any tool has run.
- **Auto routing with persistent memory.** Choose one primary model, then send `model: "auto"` and reuse an `X-Session-Id` to keep context across model switches and restarts.
- **Read-only by default.** Edit mode needs both an explicit request and a key that is allowed to edit. Workdirs are checked against an allowlist using real paths.
- **Explainable.** Every decision stores its features, the rule that matched, the chosen model, fallbacks, timing and token usage, and is returned in the response as `x_router`.
- **Desktop app.** Tray-resident, onboarding wizard that discovers the models your installed CLIs offer, admin token in the OS keychain, hot-reloading config with diff and revert.
- **Operable.** Per-key rate limits, global and per-backend concurrency pools (429 when full), client abort kills the child process, Prometheus metrics, health and readiness endpoints.

## Requirements

- macOS (the desktop app). The headless gateway needs only Node.
- Node.js 22 or newer.
- For real backends, at least one of:
  - `claude` (Claude Code CLI), signed in
  - `codex` (Codex CLI), signed in
- No CLIs installed? **Demo mode** runs everything on the built-in fake backend.

## Quick start

```bash
git clone https://github.com/krunalkanojiya22/cli-router.git
cd cli-router
npm install
npm run dev
```

`npm run dev` rebuilds the native SQLite module for Electron, builds the dashboard and opens the app.

On first launch the onboarding wizard walks through four steps:

1. **Detect CLIs.** Finds `claude` and `codex` on your machine.
2. **Primary model.** Accept the CLI recommendation, select one model, or type a custom ID. When the CLI recommends a primary and describes a separate model as economical, Auto can set up both from that catalog.
3. **First API key.** The secret is shown once.
4. **Try it.** A ready-to-paste `curl` command.

Closing the window leaves the gateway running. Use the menu bar icon to reopen the dashboard or quit.

### Start hidden

```bash
npm run native:electron && npm run build
open -gj -a "$PWD/node_modules/electron/dist/Electron.app" --args \
  "$PWD/apps/desktop" --background "--user-data-dir=$HOME/Library/Application Support/Agent Router"
```

`--background` keeps the window hidden and hides the Dock icon. The tray stays available and the gateway keeps serving.

### Headless

```bash
npm run native:node
node apps/gateway/bin/router.mjs doctor [--verify]   # check CLIs and model ids
node apps/gateway/bin/router.mjs start               # run the gateway without Electron
node apps/gateway/bin/router.mjs keys create|list|revoke
npm run demo                                         # scripted demo on the fake backend
```

| Service | Address |
|---|---|
| OpenAI-compatible API | `http://127.0.0.1:8787/v1` |
| Admin API and dashboard | `http://127.0.0.1:8788` |

## Using the gateway

### curl

```bash
curl http://127.0.0.1:8787/v1/chat/completions \
  -H "Authorization: Bearer $ROUTER_API_KEY" -H "Content-Type: application/json" \
  -d '{"model":"auto","messages":[{"role":"user","content":"Fix the failing test in src/auth.ts"}]}'
```

### Python

```python
from openai import OpenAI

client = OpenAI(base_url="http://127.0.0.1:8787/v1", api_key="sk-router-…")
r = client.chat.completions.create(
    model="auto",
    messages=[{"role": "user", "content": "explain this repo"}],
)
print(r.choices[0].message.content, r.x_router)  # decision id, backend, model, reason, fallbacks
```

### JavaScript

```js
import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "http://127.0.0.1:8787/v1",
  apiKey: process.env.ROUTER_API_KEY,
});
```

### Cursor and Continue

Set the OpenAI base URL to `http://127.0.0.1:8787/v1`, use your router key as the API key, and use a virtual model name (`auto`, `fast`, `sonnet-5.5`) as the model. In Continue: provider `openai`, with `apiBase`, `apiKey` and `model`.

Tools defined by the client are ignored (the response carries `X-Router-Warning`). The agent CLI uses its own tools.

### Request headers

| Header | Purpose |
|---|---|
| `X-Workdir` | Directory the agent runs in. Must be inside an allowed root. |
| `X-Mode: edit` | Allow file edits. Requires a key with edit permission. |
| `X-Route-Backend`, `X-Route-Model` | Bypass the classifier. Subject to the config allowlist. A `provider/model` model name does the same. |
| `X-Session-Id` | UUID that keeps a conversation across turns, including model switches with `auto`. |

Responses include `X-Router-Backend`, `X-Router-Model`, `X-Router-Profile`, `X-Router-Decision-Id` and an `x_router` body field.

### Responses API and session resume

`POST /v1/responses` accepts a text string or an array of text messages in `input`, optional `instructions`, and `stream: true` for named SSE events. Use `response.output_text` in the OpenAI SDK. Response storage, `previous_response_id`, multimodal input and client tools are outside the supported subset.

```python
from uuid import uuid4

headers = {"X-Session-Id": str(uuid4())}
first = client.responses.create(model="auto", input="My project is called Juniper.", extra_headers=headers)
second = client.responses.create(model="auto", input="What did I call my project?", extra_headers=headers)
print(second.output_text)
```

Send the same UUID and API key on every turn, including the first. The header works on both completion endpoints, and a successful turn returns it as `x_router.session_id`. Later turns only need the new message. Each conversation stays bound to its virtual model, profile, workdir, and mode. Send edit mode again if the original turn used it. Concurrent turns on one session return `409 session_busy`.

With `auto`, the gateway saves text turns and tool activity summaries in SQLite. It reuses the CLI session when possible and sends a bounded handoff when switching models. Other virtual models resume the original CLI session. Router session history expires after the configured retention period of inactivity. Calls without the header remain ephemeral.

In **Models & backends → Auto routing**, choose a primary model and optionally an economy model for lightweight work. Auto evaluates your routing rules locally. **Decisions** shows the route taken and whether the router resumed a CLI session or sent a conversation handoff.

### Other endpoints

`GET /v1/models`, `/healthz`, `/readyz` and `/metrics` (Prometheus).

## How routing works

1. **Features.** Prompt length, code and file signals, number of files mentioned, edit intent and similar cues.
2. **Classification.** A heuristic classifier assigns a task type (`code-edit`, `debug`, `review`, `qa`, `explain`, `refactor`, `agentic-multifile`) and a complexity (`trivial`, `medium`, `hard`).
3. **Rules.** The first matching rule chooses the model and its fallback chain.
4. **Default selection.** If no rule matches, Auto can keep the last model for a follow-up, use the economy model for lightweight tasks, or use the primary model. An LLM classifier is optional for other virtual models.
5. **Execution.** The chosen backend runs under its concurrency pool. On failure before output, the router tries the fallbacks in order.

Full rule semantics: [docs/routing.md](docs/routing.md).

## Configuration

`router.yaml` is the source of truth. The desktop app keeps it at `~/Library/Application Support/Agent Router/router.yaml` (Settings and the tray menu have a "Reveal in Finder" action). The sample in the repository root runs entirely on the fake backend.

```yaml
server: { host: 127.0.0.1, port: 8787, adminPort: 8788 }
workdir: { default: ~/projects, allowedRoots: [~/projects] }
defaults: { mode: readonly, timeoutMs: 600000 }

backends:
  claude-code: { enabled: true, maxConcurrency: 3, command: claude }
  codex:       { enabled: true, maxConcurrency: 3, command: codex }

models:                       # ids are whatever your CLI accepts
  heavy-reasoner: { backend: claude-code, id: opus }
  fast-coder:     { backend: codex,       id: gpt-6.2-sol }

virtual_models:
  auto: { profile: balanced }

profiles:
  balanced:
    default: { route: fast-coder, fallbacks: [heavy-reasoner] }
    rules:
      - name: hard multi-file agentic
        when: { type: [agentic-multifile, refactor], complexity: [hard] }
        route: heavy-reasoner
```

- Edits on disk hot-reload atomically. An invalid file is rejected and the previous config stays active, with the error shown in the dashboard.
- Saves from the dashboard write back to the file with a diff and a revertable history entry. Comments in the YAML are preserved.
- Changes to `backends.*.command` or `extraArgs` apply after a restart.
- When `extraArgs` is omitted, the Claude adapter uses `--safe-mode` on releases that support it. Set `extraArgs: []` to load your normal hooks and `CLAUDE.md`.

More: [docs/backends.md](docs/backends.md) (verified CLI flags and quirks) and [docs/routing.md](docs/routing.md).

## Dashboard

| Page | What it does |
|---|---|
| Overview | Request volume, latency, backend mix and recent decisions. |
| Live requests | Requests in flight. Cancel kills the child process. |
| Decisions | Searchable history with an evidence drawer, CSV and JSON export, and cURL replay. |
| Routing rules | Drag to reorder, per-field validation, a test panel for draft changes, diff review and history. |
| Models & backends | Configure models, enable backends, and verify that an id really runs. |
| Playground | Run or simulate a prompt and see the routing decision. |
| API keys | Create, revoke and scope keys. Secrets are shown once. |
| Settings | Workdir allowlist, execution defaults, privacy and a raw YAML editor. |

The dashboard is built with [BoardUI](https://www.boardui.com) components, and charts use Recharts with BoardUI chart tokens. It follows the system light and dark theme. Decisions and Live requests are virtualized and keep headers visible while scrolling; use **Load more** in Decisions for older records.

## Security model

- **Read-only by default.** Edit mode requires `X-Mode: edit` (or a profile with `mode: edit`) and a key with edit permission.
- **Workdir allowlist.** Paths are resolved with `realpath`, so traversal and symlink escapes are rejected.
- **Process hygiene.** Backends run with argument arrays only (no shell), the prompt goes over stdin, and the environment is minimal. Abort and timeout send SIGTERM and then SIGKILL.
- **Keys.** API keys are stored as salted SHA-256 hashes and shown once. Each key has its own rate limit.
- **Admin separation.** The admin API uses its own token, kept in the OS keychain (Electron `safeStorage`) and injected into the renderer through a sandboxed preload. Everything binds to loopback.
- **Privacy.** Prompts and responses can be redacted from stored decisions, and decisions expire after the retention period.

Details: [docs/security.md](docs/security.md). Architecture: [docs/architecture.md](docs/architecture.md).

## Project layout

```
packages/schema     shared zod schemas and types
packages/core       the gateway as a library (startGateway); src/service.ts is the request lifecycle
apps/gateway        headless CLI: router start | doctor | keys
apps/dashboard      React + Vite + Tailwind v4 renderer, BoardUI components
apps/desktop        Electron main process, preload, tray, electron-builder config
e2e/                Playwright tests that launch the real Electron app
docs/               architecture, routing, backends, security
```

Stack: TypeScript, Node 22+, Hono, zod, SQLite (`better-sqlite3`), React, Vite, Tailwind v4, TanStack Query, React Router, Recharts, vitest, Playwright.

## Development

```bash
npm install
npm run dev            # desktop app with a fresh dashboard build
npm test               # backend (vitest) and dashboard component tests
npm run lint
npm run typecheck
npm run ci             # native:node → lint → typecheck → test → build → Electron E2E → native:node
npm run dist           # package a macOS .dmg/.zip (unsigned)
```

**Native module.** `better-sqlite3` is compiled per runtime. Tests and the headless CLI need `npm run native:node`; the desktop app and E2E need `npm run native:electron`. `npm run dev`, `test:e2e`, `dist` and `ci` handle this for you. A `NODE_MODULE_VERSION` error means the other build is active.

**Tests cover** routing and classification, config validation and hot reload, the OpenAI SDK contract, Responses API and session resume, adapter output parsing against recorded CLI fixtures, and the safety invariants (workdir traversal and symlinks, edit-mode gating, abort killing the child process). The Electron E2E test covers onboarding, key creation, a Playground run, history, keyboard navigation, theme persistence and background launch.

**UI rules.** Use BoardUI components (`npx boardui@latest add <name> --yes` from `apps/dashboard`), semantic colour tokens and `cx()`. See `apps/dashboard/AGENTS.md`. Contributor and agent notes live in [AGENTS.md](AGENTS.md).

## Troubleshooting

| Symptom | Fix |
|---|---|
| `NODE_MODULE_VERSION` mismatch | `npm run native:node` (tests and CLI) or `npm run native:electron` (app). |
| CLI "not found" in the app | The app adds Homebrew and `~/.local/bin` to `PATH`. Otherwise set `backends.<id>.command` to an absolute path. |
| 403 `workdir_outside_allowlist` | Add the folder in Settings → Workdir allowlist. |
| 400 `workdir_not_found` | The default workdir doesn't exist. Fix `workdir.default`. |
| 403 `edit_not_permitted` | Use a key with edit permission and send `X-Mode: edit`. |
| 429 `concurrency_limit_exceeded` | Raise `backends.<id>.maxConcurrency` or `queueTimeoutMs`. |
| 409 `session_busy` | Another turn for that `X-Session-Id` is still running. |
| Claude startup is slow or picks up your hooks | Omit `extraArgs` for safe mode, or set `extraArgs: []` to load your usual setup. See [docs/backends.md](docs/backends.md). |
| Port in use | Change `server.port` or `adminPort` in `router.yaml` and restart. |
| A model id behaves like a different model | Check it with the Verify button in Models & backends or `router doctor --verify`. |

## Status and roadmap

Working today: the gateway, routing engine, both CLI adapters, resumable sessions, the full dashboard, and the Electron app with tray and background launch.

Known gaps:

- Usage and cost are best effort. `usage_estimated` is true when the CLI doesn't report them.
- `npm run dist` builds are unsigned. Signing and notarization need Apple credentials, and the app has no icon yet.
- Backend `command` and `extraArgs` changes need a restart.
- The dashboard's main chunk is about 720 kB and could be split.
- The Claude model list in onboarding isn't sorted.
- No start-at-login option yet.
