# Architecture

```
 Cursor / SDK / curl ──HTTP──► :8787  /v1/*  (OpenAI API, API-key auth)
                                   │
 Desktop window ──same-origin──► :8788  /admin/api/* (admin token) + dashboard at /
        ▲                           │
        │ preload bridge            ▼
 Electron main ── in-process ──► Gateway (packages/core)
   tray · keychain · dialogs        config → routing → pools → backends → CLI processes
                                    SQLite (decisions, keys, session mappings, config history)
```

**Why a desktop shell around an HTTP gateway:** editors speak HTTP, so the gateway must be a real local server. The Electron app embeds it (no sidecar), supervises it, lives in the tray so the gateway stays up with the window closed, keeps the admin token in the OS keychain, and uses native folder pickers for the workdir allowlist.

| Package | Role |
|---|---|
| `packages/schema` | zod schemas/types shared by gateway and dashboard |
| `packages/core` | the gateway as a library: `startGateway()` |
| `apps/gateway` | headless CLI: `router start | doctor | keys` |
| `apps/dashboard` | React + Vite + Tailwind + BoardUI renderer |
| `apps/desktop` | Electron main/preload, tray, packaging |

Request lifecycle (`service.ts`): auth → rate limit → workdir + mode checks → route → queue/pool → backend → stream; lifecycle events (`queued, routed, started, streaming, fallback, finished, failed`) go to the event bus (SSE for the dashboard) and every decision is persisted.

Native module note: `better-sqlite3` is compiled per runtime. `npm run native:node` for tests/CLI, `npm run native:electron` for the desktop app (the `dev`, `dist` and `test:e2e` scripts handle it).
