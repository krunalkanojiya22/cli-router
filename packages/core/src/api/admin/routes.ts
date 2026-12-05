import { Hono } from "hono";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import crypto from "node:crypto";
import { CreateKeySchema, ChatMessageSchema } from "@agent-router/schema";
import { z } from "zod";
import type { Gateway } from "../../service.js";
import type { ConfigManager } from "../../config/manager.js";
import type { Store } from "../../store/db.js";
import type { Backend } from "../../backends/types.js";
import type { HealthMonitor } from "../../backends/health.js";
import type { EventBus } from "../../observability/bus.js";
import { route, RoutingError } from "../../routing/engine.js";
import { resolveWorkdir, WorkdirError } from "../../runtime/workdir.js";
import { ApiError } from "../openai/errors.js";
import { lanAddresses } from "../../runtime/network.js";

const pct = (arr: number[], p: number) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]!;
};

function safeEqual(a: string, b: string) {
  const ha = crypto.createHash("sha256").update(a).digest(), hb = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export function adminRoutes(d: {
  gw: Gateway; cfg: ConfigManager; health: HealthMonitor; store: Store; backends: Map<string, Backend>; bus: EventBus; adminToken: string; startedAt: number;
  network: { apiHost: string; exposed: boolean; apiPort: number; lanSetting: () => boolean };
  extraOrigins?: string[];
}) {
  const app = new Hono();
  const fail = (c: import("hono").Context, status: 400 | 401 | 404 | 409, message: string, extra: object = {}) => c.json({ error: { message, ...extra } }, status);

  app.use("*", cors({
    origin: (origin) => ([...d.cfg.config.server.cors, ...(d.extraOrigins ?? [])].includes(origin) ? origin : null),
    allowHeaders: ["Authorization", "Content-Type"], allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  }));
  app.use("*", async (c, next) => {
    if (c.req.method === "OPTIONS") return next();
    const m = /^Bearer\s+(\S+)$/i.exec(c.req.header("authorization") ?? "");
    if (!m || !safeEqual(m[1]!, d.adminToken)) return fail(c, 401, "invalid admin token");
    return next();
  });
  app.onError((err, c) => {
    if (err instanceof ApiError) return c.json(err.toBody(), err.status);
    if (err instanceof z.ZodError) return c.json({ error: { message: err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") } }, 400);
    if (err instanceof SyntaxError) return fail(c, 400, "invalid JSON");
    return c.json({ error: { message: (err as Error).message || "internal error" } }, 500);
  });

  // ---------- overview ----------
  app.get("/overview", (c) => {
    const since = Date.now() - 24 * 3_600_000;
    const rows = d.store.statsRows(since).filter((r) => r.status !== "queued" && r.status !== "running");
    const lat = rows.filter((r) => r.latency_ms != null).map((r) => r.latency_ms!);
    const ok = rows.filter((r) => r.status === "ok").length;
    const byBackend: Record<string, number> = {}, byModel: Record<string, number> = {};
    const hours = new Map<number, { t: number; total: number; errors: number; byBackend: Record<string, number>; lat: number[] }>();
    for (const r of rows) {
      const b = r.backend ?? "none", m = r.model ?? "none";
      byBackend[b] = (byBackend[b] ?? 0) + 1; byModel[m] = (byModel[m] ?? 0) + 1;
      const t = Math.floor(r.created_at / 3_600_000) * 3_600_000;
      const h = hours.get(t) ?? { t, total: 0, errors: 0, byBackend: {}, lat: [] };
      h.total++; if (r.status !== "ok") h.errors++; h.byBackend[b] = (h.byBackend[b] ?? 0) + 1;
      if (r.latency_ms != null) h.lat.push(r.latency_ms);
      hours.set(t, h);
    }
    const series = [...hours.values()].sort((a, b) => a.t - b.t).map((h) => ({
      t: h.t, total: h.total, errorRate: h.total ? h.errors / h.total : 0, byBackend: h.byBackend, p50: pct(h.lat, 50), p95: pct(h.lat, 95),
    }));
    return c.json({
      uptimeSec: Math.round((Date.now() - d.startedAt) / 1000), requests24h: rows.length,
      successRate: rows.length ? ok / rows.length : 1, errorRate: rows.length ? 1 - ok / rows.length : 0,
      p50: pct(lat, 50), p95: pct(lat, 95), costUsd: rows.reduce((a, r) => a + (r.cost_usd ?? 0), 0),
      activeRuns: d.gw.active.size, queueDepth: d.gw.queueDepth, byBackend, byModel, series,
    });
  });

  // ---------- health ----------
  const healthBody = () => ({ ready: d.cfg.ready, main: d.cfg.main, backends: d.cfg.backendHealth });
  /** Installed / logged-in / models for every CLI. The dashboard's Setup page is built on this. */
  app.get("/health", (c) => c.json(healthBody()));
  /** Re-check the CLIs now, including model discovery (after the user installs or logs in). */
  app.post("/health/refresh", async (c) => { await d.health.refresh(true); return c.json(healthBody()); });
  app.get("/backends", (c) => c.json(d.cfg.backendHealth.map((h) => {
    const pool = d.gw.pools.get(h.id);
    return { ...h, enabled: h.ready, active: pool?.active ?? 0, queued: pool?.queued ?? 0 };
  })));

  // ---------- network ----------
  // What the API port is reachable on right now, and whether the saved setting still needs a restart.
  app.get("/network", (c) => c.json({
    exposed: d.network.exposed,
    pendingRestart: d.network.lanSetting() !== d.network.exposed,
    port: d.network.apiPort,
    addresses: d.network.exposed ? lanAddresses() : [],
  }));

  // ---------- settings ----------
  app.get("/settings", (c) => c.json({ settings: d.cfg.settings, main: d.cfg.main }));
  app.put("/settings", async (c) => {
    const settings = d.cfg.updateSettings(await c.req.json());
    return c.json({ settings, main: d.cfg.main });
  });

  // ---------- routing ----------
  app.post("/routing/simulate", async (c) => {
    const input = z.object({ virtual_model: z.string().optional(), mode: z.enum(["readonly", "edit"]).default("readonly"), messages: z.array(ChatMessageSchema).min(1) }).parse(await c.req.json());
    try {
      return c.json(await route({ config: d.cfg.config, model: input.virtual_model ?? "auto", messages: input.messages, mode: input.mode }));
    } catch (e) {
      if (e instanceof RoutingError) return fail(c, 400, e.message, { code: e.code });
      throw e;
    }
  });

  // ---------- decisions ----------
  app.get("/decisions", (c) => {
    const q = c.req.query();
    return c.json(d.store.listDecisions({
      from: q.from ? Number(q.from) : undefined, to: q.to ? Number(q.to) : undefined,
      backend: q.backend, model: q.model, profile: q.profile, status: q.status, q: q.q, cursor: q.cursor,
      limit: q.limit ? Number(q.limit) : undefined,
    }));
  });
  app.get("/decisions/:id", (c) => {
    const dec = d.store.getDecision(c.req.param("id"));
    return dec ? c.json(dec) : fail(c, 404, "decision not found");
  });
  app.get("/requests/active", (c) => c.json(d.gw.activeRuns));
  app.post("/requests/:id/cancel", (c) => (d.gw.cancel(c.req.param("id")) ? c.json({ ok: true }) : fail(c, 404, "no such running request")));

  // ---------- keys ----------
  app.get("/keys", (c) => c.json(d.store.listKeys()));
  app.post("/keys", async (c) => {
    const input = CreateKeySchema.parse(await c.req.json());
    const { key, secret } = d.store.createKey(input);
    return c.json({ key, secret }, 201); // secret is returned exactly once
  });
  app.patch("/keys/:id", async (c) => {
    const patch = CreateKeySchema.partial().parse(await c.req.json());
    const k = d.store.updateKey(c.req.param("id"), patch);
    return k ? c.json(k) : fail(c, 404, "key not found");
  });
  app.delete("/keys/:id", (c) => (d.store.revokeKey(c.req.param("id")) ? c.json({ ok: true }) : fail(c, 404, "key not found")));

  // ---------- events (SSE) ----------
  app.get("/events", (c) => streamSSE(c, async (s) => {
    const off = d.bus.subscribe((e) => { void s.writeSSE({ event: e.type, data: JSON.stringify(e) }); });
    const ping = setInterval(() => { void s.writeSSE({ event: "ping", data: "{}" }); }, 15_000);
    await new Promise<void>((res) => s.onAbort(() => res()));
    off(); clearInterval(ping);
  }));

  // ---------- workdir check ----------
  app.post("/workdir/check", async (c) => {
    const { path: p } = z.object({ path: z.string() }).parse(await c.req.json());
    const cfg = d.cfg.config;
    try { return c.json({ ok: true, resolved: resolveWorkdir(p, cfg.workdir.default, cfg.workdir.allowedRoots) }); }
    catch (e) { if (e instanceof WorkdirError) return c.json({ ok: false, code: e.code, message: e.message }); throw e; }
  });

  // ---------- playground ----------
  const PlayInput = z.object({
    virtual_model: z.string(), messages: z.array(ChatMessageSchema).min(1), mode: z.enum(["readonly", "edit"]).default("readonly"),
    workdir: z.string().optional(), backend: z.string().optional(), model: z.string().optional(), dry_run: z.boolean().default(false),
  });
  app.post("/playground/run", async (c) => {
    const inp = PlayInput.parse(await c.req.json());
    const cfg = d.cfg.config;
    if (inp.dry_run) {
      try { return c.json({ dryRun: true, simulation: await route({ config: cfg, model: inp.virtual_model, messages: inp.messages, mode: inp.mode, overrides: { backend: inp.backend, model: inp.model } }) }); }
      catch (e) { if (e instanceof RoutingError) return fail(c, 400, e.message); throw e; }
    }
    // Admin playground acts with edit permission; edit still needs an explicit mode choice.
    const handle = await d.gw.prepare({
      virtualModel: inp.virtual_model, messages: inp.messages, key: null, requestedMode: inp.mode, workdir: inp.workdir,
      overrides: { backend: inp.backend, model: inp.model }, signal: c.req.raw.signal, source: "playground",
    });
    return streamSSE(c, async (s) => {
      s.onAbort(() => handle.abort());
      await s.writeSSE({ event: "routed", data: JSON.stringify({ decisionId: handle.id, simulation: handle.simulation, mode: handle.mode, workdir: handle.workdir }) });
      try {
        for await (const ev of handle.stream) {
          if (ev.type === "text") await s.writeSSE({ event: "text", data: JSON.stringify({ text: ev.text }) });
          else if (ev.type === "done") await s.writeSSE({ event: "done", data: JSON.stringify({ decision: ev.result.decision, toolActivity: ev.result.toolActivity, fallbacksTried: ev.result.fallbacksTried }) });
          else await s.writeSSE({ event: "error", data: JSON.stringify({ message: ev.error.message, code: ev.error.code, decision: ev.result.decision }) });
        }
      } finally { handle.abort(); }
    });
  });

  return app;
}
