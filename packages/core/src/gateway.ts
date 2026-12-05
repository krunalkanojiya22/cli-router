import { serve, type ServerType } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import fs from "node:fs";
import { Hono } from "hono";
import crypto from "node:crypto";
import path from "node:path";
import { ConfigManager } from "./config/manager.js";
import { Store } from "./store/db.js";
import { Gateway } from "./service.js";
import { ClaudeCodeBackend } from "./backends/claudeCode.js";
import { CodexBackend } from "./backends/codex.js";
import { FakeBackend } from "./backends/fake.js";
import type { Backend } from "./backends/types.js";
import { EventBus } from "./observability/bus.js";
import { Metrics } from "./observability/metrics.js";
import { jsonLogger, type Logger } from "./observability/log.js";
import { openaiRoutes } from "./api/openai/routes.js";
import { adminRoutes } from "./api/admin/routes.js";

export interface GatewayOptions {
  configPath: string;
  dataDir: string;
  /** Keep gateway data in memory for this process. */
  ephemeralDatabase?: boolean;
  adminToken: string;
  log?: Logger;
  /** Extra CORS origins for the admin API (e.g. the Electron renderer's origin). */
  adminExtraOrigins?: string[];
  /** Override host/ports from config (tests use 0 for ephemeral). */
  listen?: { host?: string; port?: number; adminPort?: number };
  /** Inject backends (tests). */
  backends?: Map<string, Backend>;
  watchConfig?: boolean;
  /** Directory with the built dashboard (index.html). Served at / on the admin port. */
  dashboardDir?: string;
}

export interface RunningGateway {
  gw: Gateway; cfg: ConfigManager; store: Store; bus: EventBus; metrics: Metrics;
  apiUrl: string; adminUrl: string; apiApp: Hono<any>; adminApp: Hono<any>;
  stop(): Promise<void>;
}

export function buildBackends(cfg: ConfigManager): Map<string, Backend> {
  const m = new Map<string, Backend>();
  const bc = cfg.config.backends;
  m.set("claude-code", new ClaudeCodeBackend(bc["claude-code"]?.command ?? "claude", bc["claude-code"]?.extraArgs));
  m.set("codex", new CodexBackend(bc["codex"]?.command ?? "codex", bc["codex"]?.extraArgs));
  m.set("fake", new FakeBackend({ latencyMs: bc["fake"]?.latencyMs, failRate: bc["fake"]?.failRate }));
  return m;
}

export async function startGateway(o: GatewayOptions): Promise<RunningGateway> {
  const log = o.log ?? jsonLogger;
  const store = new Store(o.ephemeralDatabase ? ":memory:" : path.join(o.dataDir, "router.db"));
  const cfg = new ConfigManager(o.configPath, store);
  const backends = o.backends ?? buildBackends(cfg);
  const bus = new EventBus(), metrics = new Metrics(), startedAt = Date.now();
  const gw = new Gateway({ cfg, store, backends, bus, metrics, log });

  // Keep the fake backend and commands in sync with hot-reloaded config.
  cfg.onChange((c) => {
    const fake = backends.get("fake") as FakeBackend | undefined;
    fake?.setOptions({ latencyMs: c.backends["fake"]?.latencyMs, failRate: c.backends["fake"]?.failRate });
  });

  const apiApp = openaiRoutes({ gw, cfg, store, backends, metrics, startedAt });
  const adminApi = adminRoutes({ gw, cfg, store, backends, bus, adminToken: o.adminToken, startedAt, extraOrigins: o.adminExtraOrigins });
  // Admin port: JSON/SSE API under /admin/api, built dashboard (if present) at /.
  const adminApp = new Hono();
  adminApp.route("/admin/api", adminApi);
  if (o.dashboardDir && fs.existsSync(path.join(o.dashboardDir, "index.html"))) {
    const root = path.relative(process.cwd(), o.dashboardDir) || ".";
    adminApp.use("/*", serveStatic({ root }));
    adminApp.get("*", serveStatic({ root, path: "index.html" }));
  }

  const c = cfg.config.server;
  const host = o.listen?.host ?? c.host;
  if (host === "0.0.0.0" || host === "::")
    log("warn", "Binding to all interfaces without TLS. Put a reverse proxy with TLS in front or bind to 127.0.0.1.", { host });

  const listen = (app: Hono<any>, port: number) => new Promise<{ srv: ServerType; port: number }>((resolve, reject) => {
    const srv = serve({ fetch: app.fetch, hostname: host, port }, (info) => resolve({ srv, port: info.port }));
    srv.on("error", reject);
  });
  const api = await listen(apiApp, o.listen?.port ?? c.port);
  const admin = await listen(adminApp, o.listen?.adminPort ?? c.adminPort);

  if (o.watchConfig !== false) cfg.watch();
  store.pruneDecisions(cfg.config.logging.retentionDays);
  const prune = setInterval(() => store.pruneDecisions(cfg.config.logging.retentionDays), 6 * 3_600_000);
  prune.unref();

  log("info", "gateway started", { api: `${host}:${api.port}`, admin: `${host}:${admin.port}` });
  return {
    gw, cfg, store, bus, metrics, apiApp, adminApp,
    apiUrl: `http://${host}:${api.port}`, adminUrl: `http://${host}:${admin.port}`,
    async stop() {
      clearInterval(prune); cfg.close();
      for (const id of [...gw.active.keys()]) gw.cancel(id);
      await Promise.all([api.srv, admin.srv].map((s) => new Promise<void>((r) => { (s as { closeAllConnections?: () => void }).closeAllConnections?.(); s.close(() => r()); })));
      store.close();
    },
  };
}

export const newAdminToken = () => crypto.randomBytes(24).toString("base64url");
