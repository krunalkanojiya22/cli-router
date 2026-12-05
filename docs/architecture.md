# Architecture

```
 Cursor / SDK / curl ──HTTP──► :8787  /v1/*  (OpenAI API, API-key auth)
                                   │
 Desktop window ──same-origin──► :8788  /admin/api/* (admin token) + dashboard at /
        ▲                           │
        │ preload bridge            ▼
 Electron main ── in-process ──► Gateway (packages/core)
   tray · keychain · dialogs        health → routing → pools → backends → CLI processes
                                    SQLite (settings, decisions, keys, session mappings)
```

**Why a desktop shell around an HTTP gateway:** editors speak HTTP, so the gateway must be a real local server. The Electron app embeds it (no sidecar), supervises it, lives in the tray so the gateway stays up with the window closed, keeps the admin token in the OS keychain, and uses native folder pickers for the workdir allowlist.

| Package | Role |
|---|---|
| `packages/schema` | zod schemas/types shared by gateway and dashboard |
| `packages/core` | the gateway as a library: `startGateway()` |
| `apps/gateway` | headless CLI: `router start | doctor | keys` |
| `apps/dashboard` | React + Vite + Tailwind + BoardUI renderer |
| `apps/desktop` | Electron main/preload, tray, packaging |

There is no config file. `Settings` (main model, workdir allowlist, mode, timeout, logging, server) is one JSON row in SQLite. `HealthMonitor` (`backends/health.ts`) probes each CLI for install, login and models (health every 60 s, models cached 10 minutes). `ConfigManager` (`config/manager.ts`) combines Settings and live health into the runtime config and resolves the main model: the saved choice if its CLI is ready, otherwise an automatic pick.

Request lifecycle (`service.ts`): auth → rate limit → workdir + mode checks → route → queue/pool → backend → stream; lifecycle events (`queued, routed, started, streaming, fallback, finished, failed`) go to the event bus (SSE for the dashboard) and every decision is persisted.

Native module note: `better-sqlite3` is compiled per runtime. `npm run native:node` for tests/CLI, `npm run native:electron` for the desktop app (the `dev`, `dist` and `test:e2e` scripts handle it).
