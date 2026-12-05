import { Hono } from "hono";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import crypto from "node:crypto";
import os from "node:os";
import YAML from "yaml";
import { CreateKeySchema, SimulateInputSchema, ChatMessageSchema } from "@agent-router/schema";
import { z } from "zod";
import type { Gateway } from "../../service.js";
import type { ConfigManager } from "../../config/manager.js";
import type { Store } from "../../store/db.js";
import type { Backend } from "../../backends/types.js";
import type { EventBus } from "../../observability/bus.js";
import { route, RoutingError } from "../../routing/engine.js";
import { resolveWorkdir, WorkdirError } from "../../runtime/workdir.js";
import { ApiError } from "../openai/errors.js";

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
  gw: Gateway; cfg: ConfigManager; store: Store; backends: Map<string, Backend>; bus: EventBus; adminToken: string; startedAt: number;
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

  // ---------- backends ----------
  const backendInfo = async (id: string) => {
    const b = d.backends.get(id), cfg = d.cfg.config.backends[id], pool = d.gw.pools.get(id);
    const st = b ? await b.isAvailable() : { ok: false, error: "no adapter" };
    return {
      id, enabled: cfg?.enabled ?? false, command: cfg?.command ?? null, maxConcurrency: cfg?.maxConcurrency ?? 0,
      active: pool?.active ?? 0, queued: pool?.queued ?? 0, ...st,
    };
  };
  app.get("/backends", async (c) => c.json(await Promise.all(Object.keys(d.cfg.config.backends).map(backendInfo))));
  app.post("/backends/:id/check", async (c) => {
    const id = c.req.param("id");
    if (!d.cfg.config.backends[id]) return fail(c, 404, `unknown backend '${id}'`);
    return c.json(await backendInfo(id));
  });
  /** Detect installed CLIs regardless of config (onboarding). */
  app.get("/detect", async (c) => {
    const entries = await Promise.all(["claude-code", "codex"].map(async (id) => {
      const backend = d.backends.get(id);
      return [id, backend ? await backend.isAvailable() : { ok: false, error: "no adapter" }] as const;
    }));
    return c.json(Object.fromEntries(entries));
  });

  app.get("/backends/:id/models", async (c) => {
    const backend = d.backends.get(c.req.param("id"));
    if (!backend?.listModels) return fail(c, 404, "Model discovery is unavailable for this backend.");
    const { workdir } = d.cfg.config;
    let cwd = os.tmpdir();
    try { cwd = resolveWorkdir(undefined, workdir.default, workdir.allowedRoots); }
    catch (e) { if (!(e instanceof WorkdirError)) throw e; }
    try { return c.json({ models: await backend.listModels(cwd) }); }
    catch { return c.json({ error: { message: "The backend could not list models." } }, 502); }
  });

  // ---------- config ----------
  app.get("/config", (c) => c.json({ raw: d.cfg.rawYaml, parsed: d.cfg.config, file: d.cfg.file, reloadError: d.cfg.lastError }));
  app.put("/config", async (c) => {
    const { yaml } = z.object({ yaml: z.string() }).parse(await c.req.json());
    const r = d.cfg.save(yaml, "dashboard");
    return r.ok ? c.json({ ok: true }) : c.json({ ok: false, issues: r.issues }, 400);
  });
  app.post("/config/validate", async (c) => {
    const { yaml } = z.object({ yaml: z.string() }).parse(await c.req.json());
    const r = d.cfg.validate(yaml);
    return c.json(r.ok ? { ok: true } : { ok: false, issues: r.issues });
  });
  app.get("/config/history", (c) => c.json(d.store.listHistory()));
  app.post("/config/history/:id/revert", (c) => {
    const r = d.cfg.revert(Number(c.req.param("id")));
    return r.ok ? c.json({ ok: true }) : c.json({ ok: false, issues: r.issues }, 400);
  });

  // CRUD helpers: edit the YAML document in place (comments preserved), validate, save.
  const section = (name: "models" | "profiles" | "virtual_models") => {
    const mutate = (fn: (doc: YAML.Document) => void) => {
      const doc = YAML.parseDocument(d.cfg.rawYaml);
      fn(doc);
      return d.cfg.save(doc.toString(), "dashboard");
    };
    app.get(`/${name.replace("_", "-")}`, (c) => c.json(d.cfg.config[name]));
    app.put(`/${name.replace("_", "-")}/:key`, async (c) => {
      const key = c.req.param("key"), body = await c.req.json();
      const r = mutate((doc) => { if (!doc.has(name)) doc.set(name, doc.createNode({})); doc.setIn([name, key], doc.createNode(body)); });
      return r.ok ? c.json({ ok: true }) : c.json({ ok: false, issues: r.issues }, 400);
    });
    app.delete(`/${name.replace("_", "-")}/:key`, (c) => {
      const key = c.req.param("key");
      const r = mutate((doc) => { doc.deleteIn([name, key]); });
      return r.ok ? c.json({ ok: true }) : c.json({ ok: false, issues: r.issues }, 400);
    });
  };
  section("models"); section("profiles"); section("virtual_models");

  // ---------- routing ----------
  app.post("/routing/simulate", async (c) => {
    const input = SimulateInputSchema.parse(await c.req.json());
    const messages = z.array(ChatMessageSchema).parse(input.messages);
    let cfg = d.cfg.config;
    if (input.draft_yaml) {
      const r = d.cfg.validate(input.draft_yaml);
      if (!r.ok) return c.json({ error: { message: "draft config is invalid", code: "invalid_draft" }, issues: r.issues }, 400);
      cfg = r.config;
    }
    const model = input.virtual_model ?? (cfg.virtual_models.auto ? "auto" : Object.keys(cfg.virtual_models)[0] ?? "");
    try {
      return c.json(await route({ config: cfg, model, messages, mode: input.mode, profileOverride: input.profile }));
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

  /** Verify a model alias by running a tiny prompt. */
  app.post("/models/:alias/verify", async (c) => {
    const alias = c.req.param("alias"), m = d.cfg.config.models[alias];
    if (!m) return fail(c, 404, "unknown model alias");
    const handle = await d.gw.prepare({
      virtualModel: Object.keys(d.cfg.config.virtual_models)[0] ?? "", key: null, source: "playground",
      messages: [{ role: "user", content: "Reply with the single word: ok" }], overrides: { model: alias },
    });
    let text = "";
    for await (const ev of handle.stream) {
      if (ev.type === "text") text += ev.text;
      else if (ev.type === "error") return c.json({ ok: false, error: ev.error.message });
    }
    return c.json({ ok: true, output: text.slice(0, 200) });
  });

  return app;
}
