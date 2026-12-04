# Agent Router

A **desktop app** that runs an OpenAI-compatible gateway on your machine. Point Cursor, Continue, the OpenAI SDK or `curl` at it, pick one virtual model (`auto`, `fast`, …), and it classifies each task and routes it to **Claude Code** or **Codex CLI** running the concrete model you configured, then returns the result in OpenAI format. A built-in dashboard configures routing, tests prompts and explains every decision.

macOS first (Electron). The gateway also runs headless: `router start`.

## Quick start

```bash
npm install
npm run dev            # builds the dashboard, starts the desktop app (tray-resident)
```

First launch opens the onboarding wizard. After detecting `claude` and `codex`, choose models reported by each CLI or enter custom IDs. Then select a starter profile and create an API key. No CLIs installed? Choose **demo mode** (built-in fake backend).

On macOS, closing the dashboard leaves the gateway running. Use the Agent Router menu bar icon to reopen the dashboard or choose **Quit Agent Router** to stop the gateway. To start from this checkout with the dashboard hidden, run these commands from the repository root:

```bash
npm run native:electron && npm run build
open -gj -a "$PWD/node_modules/electron/dist/Electron.app" --args \
  "$PWD/apps/desktop" --background "--user-data-dir=$HOME/Library/Application Support/Agent Router"
```

Other commands:

```bash
npm run demo           # headless demo on the fake backend, prints routing decisions
npm run ci             # native:node → lint → typecheck → tests → build → Electron E2E
npm run dist           # package a macOS .dmg/.zip (electron-builder)
node apps/gateway/bin/router.mjs doctor [--verify]     # also: start, keys create|list|revoke
```

> `better-sqlite3` is native and compiled per runtime. Tests and the headless CLI need `npm run native:node`; the desktop app needs `npm run native:electron`. `npm run dev`, `dist`, `test:e2e` and `ci` do the right thing; if you see `NODE_MODULE_VERSION` errors, run the other one.

## Use it

```bash
curl http://127.0.0.1:8787/v1/chat/completions \
  -H "Authorization: Bearer $ROUTER_API_KEY" -H "Content-Type: application/json" \
  -d '{"model":"auto","messages":[{"role":"user","content":"Fix the failing test in src/auth.ts"}]}'
```

```python
from openai import OpenAI
client = OpenAI(base_url="http://127.0.0.1:8787/v1", api_key="sk-router-…")
r = client.chat.completions.create(model="auto", messages=[{"role": "user", "content": "explain this repo"}])
print(r.choices[0].message.content, r.x_router)   # decision id, backend, model, reason, fallbacks
```

```js
import OpenAI from "openai";
const client = new OpenAI({ baseURL: "http://127.0.0.1:8787/v1", apiKey: process.env.ROUTER_API_KEY });
```

**Cursor / Continue:** set the OpenAI base URL to `http://127.0.0.1:8787/v1`, paste your router key as the API key, and use a virtual model name (`auto`, `fast`, `sonnet-5.5`) as the model. In Continue: provider `openai`, `apiBase`, `apiKey`, `model`. Tools defined by the client are ignored (`X-Router-Warning`); the agent CLI uses its own tools.

Headers: `X-Workdir` (must be inside an allowed root), `X-Mode: edit` (needs an edit-permitted key), `X-Route-Backend` / `X-Route-Model` (bypass classifier). Responses carry `X-Router-Backend|Model|Profile|Decision-Id` and an `x_router` body field.

### Responses API and session resume

`POST /v1/responses` accepts a text string or an array of text messages in `input`, optional `instructions`, and `stream: true` for named SSE events. Use `response.output_text` in the OpenAI SDK. The text endpoint supports creating responses. Continue a conversation with `X-Session-Id`; OpenAI-managed response storage, `previous_response_id`, multimodal inputs, and client tools are outside this endpoint's supported subset.

```python
from uuid import uuid4

headers = {"X-Session-Id": str(uuid4())}
first = client.responses.create(model="auto", input="My project is called Juniper.", extra_headers=headers)
second = client.responses.create(model="auto", input="What did I call my project?", extra_headers=headers)
print(second.output_text)
```

Send the same UUID and API key on each turn, including the first. The header works on both completion endpoints and a successful turn includes it in `x_router.session_id`. The gateway resumes the original Claude Code or Codex CLI session with the original model, profile, workdir, and mode. Subsequent turns need only the new user message and any instructions for that turn. Send edit mode again if needed to match the original mode. Concurrent turns for one session return `409 session_busy`.

Requests without the header use ephemeral CLI sessions. With the header, the CLI saves conversation history locally and the gateway saves the key-scoped session mapping across restarts. The decision retention period also expires inactive mappings. CLI transcripts follow the CLI's own retention settings.

Also: `GET /v1/models`, `/healthz`, `/readyz`, `/metrics` (Prometheus).

## Configuration

`router.yaml` is the source of truth (desktop: `~/Library/Application Support/Agent Router/router.yaml`; "Reveal in Finder" is in Settings and the tray menu). Edits on disk hot-reload atomically; an invalid file keeps the old config and shows the error. Dashboard saves write back with a diff and a revertable history entry. Model ids are config, never code. Reference and rules semantics: [docs/routing.md](docs/routing.md). Backend flags and quirks: [docs/backends.md](docs/backends.md).

## Dashboard

Overview · Live requests (cancel kills the process) · Decisions (evidence drawer, CSV/JSON export) · Routing rules (drag to reorder, per-field validation, test panel, history) · Models & backends · Playground · API keys · Settings (workdir allowlist, raw YAML editor) · Onboarding. Built with [BoardUI](https://www.boardui.com) components; charts use Recharts with BoardUI chart tokens. Dark/light follows the system.

Decisions and Live requests render rows near the viewport and keep column headers visible while scrolling. Use **Load more** in Decisions to fetch older records. CSV and JSON include every loaded record matching the current filters.

## Security

Read-only by default, workdir allowlist with realpath checks, hashed keys, separate admin token in the OS keychain, loopback bind. Details: [docs/security.md](docs/security.md). Architecture: [docs/architecture.md](docs/architecture.md).

## Troubleshooting

| Symptom | Fix |
|---|---|
| `NODE_MODULE_VERSION` mismatch | `npm run native:node` (tests/CLI) or `npm run native:electron` (app) |
| CLI "not found" in the app | The app adds Homebrew/`~/.local/bin` to PATH; or set `backends.<id>.command` to an absolute path |
| 403 `workdir_outside_allowlist` | Add the folder in Settings → Workdir allowlist |
| 400 `workdir_not_found` | The default workdir doesn't exist; fix `workdir.default` |
| 403 `edit_not_permitted` | Create/enable a key with edit permission, and send `X-Mode: edit` |
| 429 `concurrency_limit_exceeded` | Raise `backends.<id>.maxConcurrency` or `queueTimeoutMs` |
| Claude startup customizations | Omit `backends.claude-code.extraArgs` for safe mode on supported releases. Set it to `[]` to load your usual hooks and `CLAUDE.md`. [Backend flags](docs/backends.md) |
| Port in use | Change `server.port` / `adminPort` in `router.yaml`, restart |

## Status / known gaps

- Usage/cost are best-effort: `usage_estimated` is true when the CLI doesn't report them.
- Packaging produces unsigned builds; code signing/notarization needs your Apple credentials.
