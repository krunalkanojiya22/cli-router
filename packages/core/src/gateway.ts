import { serve, type ServerType } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import fs from "node:fs";
import os from "node:os";
import { Hono } from "hono";
import crypto from "node:crypto";
import path from "node:path";
import type { Settings } from "@agent-router/schema";
import { ConfigManager } from "./config/manager.js";
import { HealthMonitor } from "./backends/health.js";
import { resolveWorkdir, WorkdirError } from "./runtime/workdir.js";
import { Store } from "./store/db.js";
import { Gateway } from "./service.js";
import { ClaudeCodeBackend } from "./backends/claudeCode.js";
import { CodexBackend } from "./backends/codex.js";
import type { Backend } from "./backends/types.js";
import { EventBus } from "./observability/bus.js";
import { Metrics } from "./observability/metrics.js";
import { jsonLogger, type Logger } from "./observability/log.js";
import { openaiRoutes } from "./api/openai/routes.js";
import { adminRoutes } from "./api/admin/routes.js";

export interface GatewayOptions {
  dataDir: string;
  /** Keep gateway data in memory for this process. */
  ephemeralDatabase?: boolean;
  adminToken: string;
  log?: Logger;
  /** Extra CORS origins for the admin API (e.g. the Electron renderer's origin). */
  adminExtraOrigins?: string[];
  /** Override host/ports from config (tests use 0 for ephemeral). */
  listen?: { host?: string; port?: number; adminPort?: number };
  /** Force LAN access on or off for this run (ROUTER_LAN). Unset = use the saved setting. */
  lan?: boolean;
  /** Inject backends (tests). */
  backends?: Map<string, Backend>;
  /** First-run values for settings the user has not changed yet. */
  defaults?: Partial<Settings>;
  /** CLI executables, if they are not on PATH as `claude` and `codex`. */
  commands?: { claudeCode?: string; codex?: string };
  /** Per-backend concurrency and queue wait. Defaults: 3 runs, 30 s. */
  limits?: { maxConcurrency?: number; queueTimeoutMs?: number; bodyLimitBytes?: number };
  /** Milliseconds between background CLI health checks. 0 disables them. */
  healthIntervalMs?: number;
  /** Directory with the built dashboard (index.html). Served at / on the admin port. */
  dashboardDir?: string;
}

export interface RunningGateway {
  gw: Gateway; cfg: ConfigManager; health: HealthMonitor; store: Store; bus: EventBus; metrics: Metrics;
  apiUrl: string; adminUrl: string; apiApp: Hono<any>; adminApp: Hono<any>;
  stop(): Promise<void>;
}

export function buildBackends(commands: GatewayOptions["commands"] = {}): Map<string, Backend> {
  return new Map<string, Backend>([
    ["claude-code", new ClaudeCodeBackend(commands.claudeCode ?? "claude")],
    ["codex", new CodexBackend(commands.codex ?? "codex")],
  ]);
}

const isAllInterfaces = (host: string) => host === "0.0.0.0" || host === "::";

export async function startGateway(o: GatewayOptions): Promise<RunningGateway> {
  const log = o.log ?? jsonLogger;
  const store = new Store(o.ephemeralDatabase ? ":memory:" : path.join(o.dataDir, "router.db"));
  const backends = o.backends ?? buildBackends(o.commands);
  const fallbackWorkdir = process.cwd();
  const defaultWorkdir = o.defaults?.workdir ?? { default: fallbackWorkdir, allowedRoots: [fallbackWorkdir] };
  // Model discovery runs the CLI from the workdir, or the temp dir if the workdir is unusable.
  const discoveryDir = () => {
    try { return resolveWorkdir(undefined, cfg.config.workdir.default, cfg.config.workdir.allowedRoots); }
    catch (e) { if (e instanceof WorkdirError) return os.tmpdir(); throw e; }
  };
  const health = new HealthMonitor(backends, discoveryDir);
  const cfg: ConfigManager = new ConfigManager(store, health, { ...o.defaults, workdir: defaultWorkdir }, { maxConcurrency: o.limits?.maxConcurrency ?? 3, queueTimeoutMs: o.limits?.queueTimeoutMs ?? 30_000, bodyLimitBytes: o.limits?.bodyLimitBytes });
  // Know what is installed before serving, but do not hold startup hostage to a slow CLI.
  await Promise.race([health.refresh(true), new Promise((r) => setTimeout(r, 5_000))]);
  if ((o.healthIntervalMs ?? 60_000) > 0) health.start(o.healthIntervalMs ?? 60_000);
  const bus = new EventBus(), metrics = new Metrics(), startedAt = Date.now();
  const gw = new Gateway({ cfg, store, backends, bus, metrics, log });

  const c = cfg.config.server;
  const adminHost = o.listen?.host ?? c.host;
  // LAN access exposes only the API port, which needs an API key. The admin API and dashboard stay on the admin host.
  const lan = o.lan ?? c.lan;
  const apiHost = o.listen?.host ?? (lan ? "0.0.0.0" : c.host);
  const network = { apiHost, exposed: isAllInterfaces(apiHost), apiPort: 0, lanSetting: () => o.lan ?? cfg.settings.server.lan };

  const apiApp = openaiRoutes({ gw, cfg, health, store, backends, metrics, startedAt });
  const adminApi = adminRoutes({ gw, cfg, health, store, backends, bus, adminToken: o.adminToken, startedAt, extraOrigins: o.adminExtraOrigins, network });
  // Admin port: JSON/SSE API under /admin/api, built dashboard (if present) at /.
  const adminApp = new Hono();
  adminApp.route("/admin/api", adminApi);
  if (o.dashboardDir && fs.existsSync(path.join(o.dashboardDir, "index.html"))) {
    const root = path.relative(process.cwd(), o.dashboardDir) || ".";
    adminApp.use("/*", serveStatic({ root }));
    adminApp.get("*", serveStatic({ root, path: "index.html" }));
  }

  if (isAllInterfaces(apiHost))
    log("warn", "The API port is open to your network without TLS. Anyone who can reach it and holds an API key can run agents. Use trusted networks only.", { host: apiHost });
  if (isAllInterfaces(adminHost))
    log("warn", "Binding the admin API to all interfaces without TLS. Bind it to 127.0.0.1.", { host: adminHost });

  const listen = (app: Hono<any>, host: string, port: number) => new Promise<{ srv: ServerType; port: number }>((resolve, reject) => {
    const srv = serve({ fetch: app.fetch, hostname: host, port }, (info) => resolve({ srv, port: info.port }));
    srv.on("error", reject);
  });
  const api = await listen(apiApp, apiHost, o.listen?.port ?? c.port);
  const admin = await listen(adminApp, adminHost, o.listen?.adminPort ?? c.adminPort);
  network.apiPort = api.port;

  store.pruneDecisions(cfg.config.logging.retentionDays);
  const prune = setInterval(() => store.pruneDecisions(cfg.config.logging.retentionDays), 6 * 3_600_000);
  prune.unref();

  log("info", "gateway started", { api: `${apiHost}:${api.port}`, admin: `${adminHost}:${admin.port}` });
  return {
    gw, cfg, health, store, bus, metrics, apiApp, adminApp,
    apiUrl: `http://${isAllInterfaces(apiHost) ? "127.0.0.1" : apiHost}:${api.port}`, adminUrl: `http://${adminHost}:${admin.port}`,
    async stop() {
      clearInterval(prune); health.stop(); cfg.close();
      for (const id of [...gw.active.keys()]) gw.cancel(id);
      await Promise.all([api.srv, admin.srv].map((s) => new Promise<void>((r) => { (s as { closeAllConnections?: () => void }).closeAllConnections?.(); s.close(() => r()); })));
      store.close();
    },
  };
}

export const newAdminToken = () => crypto.randomBytes(24).toString("base64url");
