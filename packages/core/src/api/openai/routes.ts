import { Hono } from "hono";
import { stream, streamSSE } from "hono/streaming";
import { bodyLimit } from "hono/body-limit";
import crypto from "node:crypto";
import { ChatRequestSchema, MODES, type KeyInfo, type Mode, type XRouter } from "@agent-router/schema";
import type { Gateway, ExecResult } from "../../service.js";
import type { ConfigManager } from "../../config/manager.js";
import type { Store } from "../../store/db.js";
import type { Backend } from "../../backends/types.js";
import type { Metrics } from "../../observability/metrics.js";
import { ApiError, E } from "./errors.js";

type Env = { Variables: { key: KeyInfo | null } };

export function openaiRoutes(d: { gw: Gateway; cfg: ConfigManager; store: Store; backends: Map<string, Backend>; metrics: Metrics; startedAt: number }) {
  const app = new Hono<Env>();

  app.onError((err, c) => {
    if (err instanceof ApiError) return c.json(err.toBody(), err.status, err.headers);
    if (err instanceof SyntaxError) return c.json(E.bad("Invalid JSON body").toBody(), 400);
    const maybe = err as { status?: number; message?: string };
    if (maybe.status === 413) return c.json(E.bad("Request body too large", null, "request_too_large").toBody(), 400);
    return c.json({ error: { message: "Internal server error", type: "api_error", param: null, code: "internal_error" } }, 500);
  });

  // ---- unauthenticated ----
  app.get("/healthz", (c) => c.json({ ok: true, uptimeSec: Math.round((Date.now() - d.startedAt) / 1000) }));
  app.get("/readyz", async (c) => {
    const cfg = d.cfg.config;
    for (const [id, b] of d.backends) {
      if (!cfg.backends[id]?.enabled) continue;
      if ((await b.isAvailable()).ok) return c.json({ ready: true });
    }
    return c.json({ ready: false, error: "no backend available" }, 503);
  });
  app.get("/metrics", (c) => {
    const gauges: Record<string, number | { labels: Record<string, string>; value: number }[]> = {
      router_active_runs: d.gw.active.size, router_queue_depth: d.gw.queueDepth,
      router_backend_active: [...d.gw.pools].map(([id, p]) => ({ labels: { backend: id }, value: p.active })),
    };
    return c.text(d.metrics.render(gauges), 200, { "Content-Type": "text/plain; version=0.0.4" });
  });

  // ---- auth ----
  app.use("/v1/*", async (c, next) => {
    const h = c.req.header("authorization") ?? "";
    const m = /^Bearer\s+(\S+)$/i.exec(h);
    if (!m) throw E.unauthorized("You didn't provide an API key. Use 'Authorization: Bearer <key>'.");
    const key = d.store.verifyKey(m[1]!);
    if (!key) throw E.unauthorized();
    c.set("key", key);
    await next();
  });

  app.get("/v1/models", (c) => {
    const key = c.get("key");
    const cfg = d.cfg.config;
    const data = Object.entries(cfg.virtual_models)
      .filter(([, vm]) => !key?.allowedProfiles || key.allowedProfiles.includes(vm.profile))
      .map(([id]) => ({ id, object: "model", created: Math.floor(d.startedAt / 1000), owned_by: "agent-router" }));
    return c.json({ object: "list", data });
  });

  app.post("/v1/chat/completions", bodyLimit({
    maxSize: d.cfg.config.server.bodyLimitBytes,
    onError: (c) => c.json(E.bad("Request body too large", null, "request_too_large").toBody(), 413),
  }), async (c) => {
    const parsed = ChatRequestSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      const i = parsed.error.issues[0]!;
      throw E.bad(`${i.path.join(".") || "body"}: ${i.message}`, String(i.path[0] ?? "") || null, "invalid_request");
    }
    const body = parsed.data;
    const h = (n: string) => c.req.header(n) || undefined;
    const modeHdr = h("x-mode");
    if (modeHdr && !(MODES as readonly string[]).includes(modeHdr)) throw E.bad(`X-Mode must be one of ${MODES.join(", ")}`, "x-mode");
    const sessionRaw = h("x-session-id") ?? body.user;
    const sessionId = sessionRaw && /^[0-9a-f-]{36}$/i.test(sessionRaw) ? sessionRaw : undefined;

    const handle = await d.gw.prepare({
      virtualModel: body.model, messages: body.messages, key: c.get("key"),
      requestedMode: modeHdr as Mode | undefined, workdir: h("x-workdir"),
      overrides: { backend: h("x-route-backend"), model: h("x-route-model") },
      sessionId, maxTokens: body.max_completion_tokens ?? body.max_tokens ?? null,
      hasClientTools: !!body.tools?.length, source: "api",
    });
    const r = handle.simulation.route;
    const headers: Record<string, string> = {
      "X-Router-Backend": r.backend, "X-Router-Model": r.modelId, "X-Router-Profile": handle.simulation.profile,
      "X-Router-Decision-Id": handle.id,
    };
    if (body.tools?.length) headers["X-Router-Warning"] = "client tools are ignored; the agent CLI uses its own tools";
    for (const [k, v] of Object.entries(headers)) c.header(k, v);

    const created = Math.floor(Date.now() / 1000), cid = "chatcmpl-" + crypto.randomBytes(12).toString("hex");
    const xr = (res: ExecResult): XRouter => ({
      decision_id: handle.id, profile: handle.simulation.profile, backend: res.decision.backend ?? r.backend,
      model: res.decision.modelId ?? r.modelId, reason: r.reason, fallbacks_tried: res.fallbacksTried,
      latency_ms: res.decision.latencyMs ?? 0, tool_activity: res.toolActivity, usage_estimated: res.decision.usageEstimated,
    });
    const usage = (res: ExecResult) => ({
      prompt_tokens: res.decision.promptTokens ?? 0, completion_tokens: res.decision.completionTokens ?? 0,
      total_tokens: (res.decision.promptTokens ?? 0) + (res.decision.completionTokens ?? 0),
    });
    const chunk = (delta: object, finish: string | null, extra: object = {}) =>
      JSON.stringify({ id: cid, object: "chat.completion.chunk", created, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }], ...extra });

    if (!body.stream) {
      const onAbort = () => handle.abort();
      c.req.raw.signal.addEventListener("abort", onAbort, { once: true });
      let text = "";
      try {
        for await (const ev of handle.stream) {
          if (ev.type === "text") text += ev.text;
          else if (ev.type === "error") throw ev.error;
          else if (ev.type === "done") {
            return c.json({
              id: cid, object: "chat.completion", created, model: body.model,
              choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
              usage: usage(ev.result), x_router: xr(ev.result),
            });
          }
        }
      } finally { c.req.raw.signal.removeEventListener("abort", onAbort); handle.abort(); }
      throw E.backend("Backend ended without a result");
    }

    // Streaming. Defer headers until we know whether the first event is an error, so a pre-output
    // failure (after fallbacks) can still be returned as a proper HTTP error.
    const it = handle.stream[Symbol.asyncIterator]();
    const first = await it.next();
    if (!first.done && first.value.type === "error") { handle.abort(); throw first.value.error; }
    c.req.raw.signal.addEventListener("abort", () => handle.abort(), { once: true });

    return streamSSE(c, async (s) => {
      s.onAbort(() => { handle.abort(); void it.return?.(undefined as never); });
      await s.writeSSE({ data: chunk({ role: "assistant", content: "" }, null) });
      let cur: IteratorResult<import("../../service.js").ExecEvent> = first;
      try {
        while (!cur.done) {
          const ev = cur.value;
          if (ev.type === "text") await s.writeSSE({ data: chunk({ content: ev.text }, null) });
          else if (ev.type === "done") {
            await s.writeSSE({ data: chunk({}, "stop", { usage: usage(ev.result), x_router: xr(ev.result) }) });
          } else if (ev.type === "error") {
            await s.writeSSE({ data: JSON.stringify(ev.error.toBody()) });
          }
          if (s.aborted) break;
          cur = await it.next();
        }
        await s.writeSSE({ data: "[DONE]" });
      } finally { handle.abort(); }
    });
  });

  app.all("/v1/*", () => { throw new ApiError(404, "Unknown API route", "invalid_request_error", "not_found"); });
  return app;
}
export { stream };
