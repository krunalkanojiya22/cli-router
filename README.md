<div align="center">

# Agent Router

**One OpenAI-compatible endpoint for all your local coding agents.**

Use Claude Code and Codex CLI models through a single API. A main model reads each request and sends it to the best-fit model you already have, on your own logins.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Node](https://img.shields.io/badge/node-%3E%3D22-brightgreen)
![Platform](https://img.shields.io/badge/desktop-macOS%20first-lightgrey)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

</div>

<p align="center">
  <img src="docs/screenshots/setup.png" alt="Agent Router Setup page: CLI status, main model and the models the router may use" width="820">
</p>

Point Cursor, Continue, the OpenAI SDK or `curl` at Agent Router and use the model `auto`. The router checks that your **Claude Code** and **Codex CLI** installs are present and logged in. A **main model** that you choose (or that is picked for you) then reads each request and delegates it to the best-fit model your CLIs offer, so small questions go to fast cheap models and hard tasks go to strong ones. The answer comes back in standard OpenAI format, and a built-in Activity view shows why every request went where it did.

There is no config file to write. Setup is one dashboard page.

> **Not affiliated with Anthropic or OpenAI.** Agent Router drives the official `claude` and `codex` command-line tools that you install and log in to yourself. It does not store or proxy your credentials. You are responsible for following each provider's terms of use.

```
 Cursor / Continue / OpenAI SDK / curl
                │   POST /v1/chat/completions   model: "auto"
                ▼
 ┌─────────────────────────────────────────────────────────────┐
 │ Agent Router (Electron app, tray-resident)                  │
 │                                                             │
 │   CLI health ─► main model ─► chosen model ─► fallbacks     │
 │   (installed,    (reads the    (from everything             │
 │    logged in,     request)      the CLIs offer)             │
 │    models)                │                                 │
 │                    ┌──────┴────────┐                        │
 │                    ▼               ▼                        │
 │             Claude Code CLI    Codex CLI                    │
 └─────────────────────────────────────────────────────────────┘
                │
                ▼   OpenAI-format response + x_router decision
```

## Contents

- [Features](#features)
- [Screenshots](#screenshots)
- [Requirements](#requirements)
- [Quick start](#quick-start)
- [Using the gateway](#using-the-gateway)
- [How routing works](#how-routing-works)
- [Settings and data](#settings-and-data)
- [Dashboard](#dashboard)
- [Security model](#security-model)
- [Project layout](#project-layout)
- [Development](#development)
- [Troubleshooting](#troubleshooting)
- [Status and roadmap](#status-and-roadmap)
- [Contributing](#contributing)
- [License](#license)

## Features

**Routing**

- **Main-model delegation.** One model decides which model handles each request. Pick it on the Setup page or let the router choose.
- **Two backends.** Run requests through Claude Code or Codex. One ready CLI is enough.
- **Choose which models may be used.** Limit delegation to the models you tick. Fewer models mean a cheaper, faster routing call.
- **Automatic discovery.** Installed CLIs, login state and model catalogs are detected at runtime and re-checked every minute. No model ids are hardcoded.
- **Overrides.** Pin a backend or model per request with headers, or with a `provider/model` name.
- **Effort and speed.** Reasoning effort goes straight to the CLI that runs the task. A Codex-only `fast` setting uses the Fast tier, and `standard` is the default.
- **Safe fallback.** If a backend fails before any output has streamed, the router moves to the next model. In edit mode it only falls back before any tool has run.

**API**

- **Drop-in OpenAI API.** `/v1/chat/completions` (streaming and non-streaming), a text subset of `/v1/responses`, and `/v1/models`. Existing SDKs and editors work by changing the base URL.
- **Persistent conversations.** Reuse an `X-Session-Id` to keep context across model switches and restarts.
- **Use it from other computers.** Optionally open the API port to your local network. The admin dashboard always stays on your machine.

**Visibility**

- **Explainable.** Every decision stores the chosen model, the reason, fallbacks, timing, token usage and cost, and is returned in the response as `x_router`.
- **Live and history views.** See requests in flight (and cancel them), search past decisions, export CSV or JSON, replay as cURL.

**Safety and operations**

- **Read-only by default.** Edit mode needs both an explicit request and a key that is allowed to edit. Workdirs are checked against an allowlist using real paths.
- **Operable.** Per-key rate limits, concurrency pools (429 when full), client abort kills the child process, Prometheus metrics, health and readiness endpoints.
- **Desktop app.** Tray-resident, admin token in the OS keychain, dark and light themes. It can also run headless with `router start`.

## Screenshots

**Playground**: send a prompt and see which model the main model chose.

![Playground](docs/screenshots/playground.png)

**Activity**: every request, with the chosen model, latency, tokens, cost and status.

![Activity history](docs/screenshots/activity.png)

**Settings**: workdir allowlist, execution defaults, privacy and network access.

![Settings](docs/screenshots/settings.png)

**Dark mode** follows your system theme.

![Setup in dark mode](docs/screenshots/setup-dark.png)

## Requirements

- macOS for the desktop app (Windows and Linux builds are configured but untested). The headless gateway needs only Node.
- Node.js 22 or newer.
- At least one of these, installed and logged in:
  - `claude` (Claude Code CLI): `npm install -g @anthropic-ai/claude-code`, then `claude auth login`
  - `codex` (Codex CLI): `npm install -g @openai/codex`, then `codex login`

The Setup page shows what is missing and how to fix it.

## Quick start

```bash
git clone https://github.com/krunalkanojiya22/cli-router.git
cd cli-router
npm install
npm run dev
```

`npm run dev` rebuilds the native SQLite module for Electron, builds the dashboard and opens the app. Each dev launch starts with an empty database (no API keys, decisions or conversation memory). Packaged launches keep their persistent database.

On first launch the **Setup** page checks `claude` and `codex`, shows which are installed and logged in, and picks a main model for you. Change it any time. Then create an API key under **Settings → API keys** to connect a client.

Closing the window leaves the gateway running. Use the menu bar icon to reopen the dashboard or quit.

### Build an installable app

```bash
npm run dist:mac      # unsigned .dmg + .zip
npm run dist:win      # unsigned installer + .zip (build on Windows)
npm run dist:linux    # AppImage + .deb (build on Linux)
```

Output goes to `apps/desktop/release`. Builds are **unsigned**, so the first launch is blocked by the OS:

- **macOS:** right-click the app and choose Open, or run `xattr -dr com.apple.quarantine "/Applications/Agent Router.app"`.
- **Windows:** SmartScreen shows "unknown publisher". Choose More info → Run anyway.

Build each package on its own OS, because the SQLite native module is compiled per platform. Only the macOS build has been run so far.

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
node apps/gateway/bin/router.mjs doctor [--verify]         # check CLIs, login and models
node apps/gateway/bin/router.mjs start [--workdir <dir>]   # run the gateway without Electron
node apps/gateway/bin/router.mjs keys create|list|revoke
npm run demo                                               # scripted demo on the fake backend
```

Headless settings come from flags and environment variables; see [`.env.example`](.env.example).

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

Set the OpenAI base URL to `http://127.0.0.1:8787/v1`, use your router key as the API key, and use `auto` as the model. In Continue: provider `openai`, with `apiBase`, `apiKey` and `model`. The Setup page has copy buttons for the base URL and model.

Tools defined by the client are ignored (the response carries `X-Router-Warning`). The agent CLI uses its own tools.

### From another computer on your network

By default everything listens on `127.0.0.1`, so only this computer can reach it. To use the router from another PC on the same Wi-Fi, open **Settings → Network access**, switch on **Allow other devices on my network**, and restart the app. The page then lists the base URLs to use, such as `http://192.168.1.20:8787/v1`, together with an API key and the model `auto`. Headless: `router start --lan` or `ROUTER_LAN=1`.

Only the API port opens. The admin dashboard (`:8788`) stays on this computer. Traffic is not encrypted, so use trusted networks only, and create keys without edit permission for other devices. macOS may ask to allow incoming connections the first time.

### Request headers

| Header | Purpose |
|---|---|
| `X-Workdir` | Directory the agent runs in. Must be inside an allowed root. |
| `X-Mode: edit` | Allow file edits. Requires a key with edit permission. |
| `X-Route-Backend`, `X-Route-Model` | Skip delegation and run a specific discovered model. A `provider/model` model name does the same. |
| `X-Route-Effort` | Reasoning effort: `low`, `medium`, `high`, `xhigh`, `max` (`ultra` on Codex models that have it). Overrides `reasoning_effort` / `reasoning.effort` in the body. |
| `X-Route-Speed` | `fast` runs Codex models on their Fast tier. Default `standard`. Overrides `speed` / `service_tier` in the body. |
| `X-Session-Id` | UUID that keeps a conversation across turns, including model switches. |

**Effort and speed.** Effort is passed straight to the CLI that runs the task (`claude --effort`, or Codex `model_reasoning_effort`). Speed is a Codex-only setting: `fast` (or `service_tier: "priority"`) runs Codex models on their Fast tier, which is quicker but uses more of your allowance. Claude Code has no such setting and ignores it. The default is `standard`, and the router sets it explicitly so a Fast tier in your own Codex config never applies by accident. With `fast`, the main model is also told to prefer a Codex model that can do the task. Unrecognised values are ignored, and Activity shows both on the request.

Responses include `X-Router-Backend`, `X-Router-Model`, `X-Router-Decision-Id` and an `x_router` body field.

### Responses API and session resume

`POST /v1/responses` accepts a text string or an array of text messages in `input`, optional `instructions`, and `stream: true` for named SSE events. Use `response.output_text` in the OpenAI SDK. Response storage, `previous_response_id` and multimodal input are outside the supported subset. Client `tools`, `tool_choice`, `store`, `reasoning` and `service_tier` are accepted and ignored (tools set an `X-Router-Warning` header).

```python
from uuid import uuid4

headers = {"X-Session-Id": str(uuid4())}
first = client.responses.create(model="auto", input="My project is called Juniper.", extra_headers=headers)
second = client.responses.create(model="auto", input="What did I call my project?", extra_headers=headers)
print(second.output_text)
```

Send the same UUID and API key on every turn, including the first. The header works on both completion endpoints, and a successful turn returns it as `x_router.session_id`. Later turns only need the new message. Each conversation stays bound to its workdir and mode, so send edit mode again if the original turn used it. Concurrent turns on one session return `409 session_busy`.

The gateway saves text turns and tool activity summaries in SQLite. It reuses the CLI session when the same model handles the next turn, and sends a bounded handoff when the main model switches models. Router session history expires after the configured retention period of inactivity. Calls without the header remain ephemeral.

### Other endpoints

`GET /v1/models`, `/healthz`, `/readyz` and `/metrics` (Prometheus).

## How routing works

1. **Health.** The router checks each CLI: installed, logged in, and which models it offers. It re-checks every minute. A CLI that is installed and not known to be logged out is *ready*. One ready CLI is enough; with none ready, requests return `503 no_backend_ready`.
2. **Main model.** Your saved choice is used when its CLI is ready. Otherwise the router picks one automatically (Claude Code first, then Codex).
3. **Overrides.** `X-Route-Backend`, `X-Route-Model` or `provider/model` skip delegation. A pinned `X-Session-Id` conversation keeps its context.
4. **Delegation.** The main model gets the task, short conversation context, the mode and the list of eligible models, and replies with the one that should run it. If it fails or answers badly, the main model handles the task itself. With only one eligible model there is no extra call.
5. **Execution.** The chosen backend runs under its concurrency pool. On failure before output, the router tries a fallback on a different backend where possible.

Delegation adds one model call when several models are eligible. Cost shown in Activity includes both that call and the run, when the CLI reports it (Codex does not always report cost).

Details: [docs/routing.md](docs/routing.md).

## Settings and data

There is no `router.yaml`. The app stores its settings in SQLite inside the data folder (desktop: `~/Library/Application Support/Agent Router`; use **Reveal data folder** in Settings or the tray menu). Edit them in the dashboard:

| Where | Setting |
|---|---|
| Setup | Main model (or automatic), and which models the router may delegate to (default: all) |
| Settings → General | Workdir allowlist and default workdir, default mode (read-only or edit), request timeout, decision-log retention, prompt/response redaction |
| Settings → Network access | Let other devices on your network use the API (off by default; restart to apply) |
| Settings → API keys | Create, revoke and scope keys; per-key rate limit and edit permission |

Ports (`8787` API, `8788` admin) and CLI command paths can be overridden with `ROUTER_PORT`, `ROUTER_ADMIN_PORT`, `ROUTER_CLAUDE_COMMAND` and `ROUTER_CODEX_COMMAND`. `ROUTER_LAN=1` forces network access on for one run (useful with `npm run dev`, whose database is cleared on every launch). The Claude adapter uses `--safe-mode` on releases that support it.

More: [docs/backends.md](docs/backends.md) (verified CLI flags and quirks).

## Dashboard

| Page | What it does |
|---|---|
| Setup | CLI install and login status, main model picker, allowed models, and copy-ready client connection details. |
| Playground | Send a message and see the response and routing decision. |
| Activity | **Live**: requests in flight (cancel kills the child process). **History**: searchable decisions with cost, an evidence drawer, CSV and JSON export, and cURL replay. |
| Settings | Workdir allowlist, execution defaults, privacy, network access, and API keys (secrets are shown once). |

The dashboard is built with [BoardUI](https://www.boardui.com) components, and charts use Recharts. It follows the system light and dark theme.

## Security model

- **Read-only by default.** Edit mode requires `X-Mode: edit` and a key with edit permission.
- **Workdir allowlist.** Paths are resolved with `realpath`, so traversal and symlink escapes are rejected.
- **Process hygiene.** Backends run with argument arrays only (no shell), the prompt goes over stdin, and the environment is minimal. Abort and timeout send SIGTERM and then SIGKILL.
- **Keys.** API keys are stored as salted SHA-256 hashes and shown once. Each key has its own rate limit.
- **Admin separation.** The admin API uses its own token, kept in the OS keychain (Electron `safeStorage`) and injected into the renderer through a sandboxed preload. The admin port always binds to loopback.
- **Network.** Loopback only by default. Optional LAN access opens just the API port and has no TLS, so put TLS in front of it for anything beyond a trusted network.
- **Privacy.** Prompts and responses can be redacted from stored decisions, and decisions expire after the retention period.

The gateway is not a sandbox: in edit mode the agent can change files inside the workdir, and anyone holding an edit-permitted key can drive that. Details: [docs/security.md](docs/security.md). Architecture: [docs/architecture.md](docs/architecture.md).

To report a vulnerability, please do not open a public issue; see [CONTRIBUTING.md](CONTRIBUTING.md#ways-to-help).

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
```

**Native module.** `better-sqlite3` is compiled per runtime. Tests and the headless CLI need `npm run native:node`; the desktop app and E2E need `npm run native:electron`. `npm run dev`, `test:e2e`, `dist` and `ci` handle this for you. A `NODE_MODULE_VERSION` error means the other build is active.

**Tests cover** CLI health and model discovery, main-model resolution and delegation, the OpenAI SDK contract, Responses API and session resume, adapter output parsing against recorded CLI fixtures, and the safety invariants (workdir traversal and symlinks, edit-mode gating, abort killing the child process). The Electron E2E tests cover the Setup flow, main-model persistence, startup on a fresh database, key creation, a Playground run, Activity, keyboard navigation, theme persistence and background launch.

**UI rules.** Use BoardUI components (`npx boardui@latest add <name> --yes` from `apps/dashboard`), semantic colour tokens and `cx()`. See `apps/dashboard/AGENTS.md`. Architecture and decision notes for contributors and coding agents live in [AGENTS.md](AGENTS.md).

## Troubleshooting

| Symptom | Fix |
|---|---|
| `NODE_MODULE_VERSION` mismatch | `npm run native:node` (tests and CLI) or `npm run native:electron` (app). |
| `503 no_backend_ready` | Open Setup. Install or log in to Claude Code or Codex, then click **Check again**. |
| CLI "not found" in the app | The app adds Homebrew and `~/.local/bin` to `PATH`. Otherwise start the app with `ROUTER_CLAUDE_COMMAND` / `ROUTER_CODEX_COMMAND` set to an absolute path. |
| Saved main model is "unavailable" | Its CLI isn't ready, so one was picked automatically. Fix the CLI or choose another model on Setup. |
| 403 `workdir_outside_allowlist` | Add the folder in Settings → Workdir allowlist. |
| 400 `workdir_not_found` | The default workdir doesn't exist. Fix it in Settings. |
| 403 `edit_not_permitted` | Use a key with edit permission and send `X-Mode: edit`. |
| 429 `concurrency_limit_exceeded` | Wait for running requests to finish, or retry shortly. |
| 409 `session_busy` | Another turn for that `X-Session-Id` is still running. |
| Other PC can't connect | Turn on Settings → Network access and restart. Use the address shown there, allow incoming connections in the macOS prompt, and check both PCs are on the same network (guest Wi-Fi often blocks device-to-device traffic). |
| Port in use | Set `ROUTER_PORT` / `ROUTER_ADMIN_PORT` and restart. |
| A model id behaves like a different model | Inspect the routed model in Activity or use `router doctor --verify`. |
| App won't open (unsigned build) | See [Build an installable app](#build-an-installable-app) for the Gatekeeper and SmartScreen steps. |

## Status and roadmap

Working today: the gateway, main-model delegation, both CLI adapters, resumable sessions, the four-page dashboard, and the Electron app with tray and background launch.

Known gaps (good places to contribute):

- Windows and Linux builds are configured but untested, and every build is unsigned.
- No app icon yet.
- Usage and cost are best effort. `usage_estimated` is true when the CLI doesn't report them.
- CLI command path changes need a restart.
- The dashboard's main chunk is about 717 kB and could be split.
- The Claude model list isn't sorted.
- No start-at-login option yet.

## Contributing

Contributions are welcome: bug reports, fixes, docs, and testing on Windows and Linux. Read [CONTRIBUTING.md](CONTRIBUTING.md) for setup, the project rules and the pull request checklist. For larger changes, please open an issue first.

```bash
npm install && npm run ci
```

## License

Agent Router is free and open source under the [MIT License](LICENSE). You may use, copy, modify, merge, publish, distribute, sublicense and sell it, including for commercial use, as long as the copyright and license notice stay with it. The software is provided as is, without warranty.
