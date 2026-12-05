import { Hono, type Context } from "hono";
import { stream, streamSSE, type SSEStreamingApi } from "hono/streaming";
import { bodyLimit } from "hono/body-limit";
import crypto from "node:crypto";
import { ChatRequestSchema, ResponsesRequestSchema, MODES, type ChatRequest, type KeyInfo, type Mode, type XRouter } from "@agent-router/schema";
import type { Gateway, ExecEvent, ExecRequest, ExecResult, RunHandle } from "../../service.js";
import type { ConfigManager } from "../../config/manager.js";
import type { HealthMonitor } from "../../backends/health.js";
import type { Store } from "../../store/db.js";
import type { Backend } from "../../backends/types.js";
import type { Metrics } from "../../observability/metrics.js";
import { ApiError, E } from "./errors.js";
import { responseMessages, responsesFormat } from "./responses.js";
import { z } from "zod";
import { parseEffort, parseSpeed } from "../../runtime/effort.js";

type Env = { Variables: { key: KeyInfo | null } };

export function openaiRoutes(d: { gw: Gateway; cfg: ConfigManager; health: HealthMonitor; store: Store; backends: Map<string, Backend>; metrics: Metrics; startedAt: number }) {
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
    await d.health.refresh();
    return d.cfg.ready ? c.json({ ready: true }) : c.json({ ready: false, error: "no CLI backend is installed and logged in" }, 503);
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

  const limit = bodyLimit({
    maxSize: d.cfg.config.server.bodyLimitBytes,
    onError: (c) => c.json(E.bad("Request body too large", null, "request_too_large").toBody(), 413),
  });

  const prepare = async (c: Context<Env>, request: Pick<ExecRequest, "virtualModel" | "messages" | "maxTokens" | "hasClientTools" | "effort" | "speed">) => {
    const h = (name: string) => c.req.header(name) || undefined;
    const mode = h("x-mode");
    if (mode && !(MODES as readonly string[]).includes(mode)) throw E.bad(`X-Mode must be one of ${MODES.join(", ")}`, "x-mode");
    const sessionId = c.req.header("x-session-id");
    if (sessionId === "") throw E.bad("X-Session-Id must be a UUID.", "x-session-id", "invalid_session_id");
    const handle = await d.gw.prepare({
      ...request, effort: parseEffort(h("x-route-effort")) ?? request.effort, speed: h("x-route-speed") ? parseSpeed(h("x-route-speed")) : request.speed,
      key: c.get("key"), requestedMode: mode as Mode | undefined, workdir: h("x-workdir"),
      overrides: { backend: h("x-route-backend"), model: h("x-route-model") }, sessionId, signal: c.req.raw.signal, source: "api",
    });
    const { profile, route } = handle.simulation;
    c.header("X-Router-Backend", route.backend);
    c.header("X-Router-Model", route.modelId);
    c.header("X-Router-Profile", profile);
    c.header("X-Router-Decision-Id", handle.id);
    if (sessionId) c.header("X-Session-Id", sessionId.toLowerCase());
    if (request.hasClientTools) c.header("X-Router-Warning", "client tools are ignored; the agent CLI uses its own tools");
    const router = (res: ExecResult): XRouter => ({
      decision_id: handle.id, profile, backend: res.decision.backend ?? route.backend,
      model: res.decision.modelId ?? route.modelId, reason: route.reason, fallbacks_tried: res.fallbacksTried,
      latency_ms: res.decision.latencyMs ?? 0, tool_activity: res.toolActivity, usage_estimated: res.decision.usageEstimated,
      ...(res.sessionId ? { session_id: res.sessionId } : {}),
    });
    return { handle, router };
  };

  app.post("/v1/chat/completions", limit, async (c) => {
    const body = await readBody(c, ChatRequestSchema);
    const { handle, router } = await prepare(c, {
      virtualModel: body.model, messages: body.messages,
      maxTokens: body.max_completion_tokens ?? body.max_tokens ?? null, hasClientTools: !!body.tools?.length,
      effort: parseEffort(body.reasoning_effort), speed: parseSpeed(body.speed, body.service_tier),
    });
    return respond(c, handle, body.stream, chatFormat(body, router));
  });

  app.post("/v1/responses", limit, async (c) => {
    const body = await readBody(c, ResponsesRequestSchema);
    const { handle, router } = await prepare(c, {
      virtualModel: body.model, messages: responseMessages(body), maxTokens: body.max_output_tokens ?? null, hasClientTools: !!body.tools?.length,
      effort: parseEffort((body.reasoning as { effort?: unknown } | null | undefined)?.effort), speed: parseSpeed(body.speed, body.service_tier),
    });
    return respond(c, handle, body.stream, responsesFormat(body, router));
  });

  app.all("/v1/*", () => { throw new ApiError(404, "Unknown API route", "invalid_request_error", "not_found"); });
  return app;
}

async function readBody<T>(c: Context<Env>, schema: z.ZodType<T, z.ZodTypeDef, unknown>): Promise<T> {
  const parsed = schema.safeParse(await c.req.json());
  if (parsed.success) return parsed.data;
  const i = parsed.error.issues[0]!;
  throw E.bad(`${i.path.join(".") || "body"}: ${i.message}`, String(i.path[0] ?? "") || null, "invalid_request");
}

interface OutputFormat {
  json(result: ExecResult): object;
  stream(stream: SSEStreamingApi, events: AsyncIterable<ExecEvent>): Promise<void>;
}

async function respond(c: Context<Env>, handle: RunHandle, streaming: boolean | undefined, format: OutputFormat) {
  const signal = c.req.raw.signal;
  if (signal.aborted) handle.abort();
  else signal.addEventListener("abort", handle.abort, { once: true });
  const iterator = handle.stream;
  const close = async () => {
    signal.removeEventListener("abort", handle.abort);
    handle.abort();
    await iterator.return(undefined);
  };

  if (!streaming) {
    try {
      for await (const ev of iterator) {
        if (ev.type === "error") throw ev.error;
        if (ev.type === "done") return c.json(format.json(ev.result));
      }
      throw E.backend("Backend ended without a result");
    } finally { await close(); }
  }

  // Check for a failure before committing to SSE, including fallback attempts.
  try {
    const first = await iterator.next();
    if (first.done) throw E.backend("Backend ended without a result");
    if (first.value.type === "error") throw first.value.error;
    return streamSSE(c, async (s) => {
      s.onAbort(handle.abort);
      async function* events() {
        let next: IteratorResult<ExecEvent> = first;
        while (!next.done && !s.aborted && !signal.aborted) {
          yield next.value;
          next = await iterator.next();
        }
      }
      try { await format.stream(s, events()); } finally { await close(); }
    });
  } catch (err) {
    await close();
    throw err;
  }
}

function chatFormat(body: ChatRequest, router: (result: ExecResult) => XRouter): OutputFormat {
  const id = "chatcmpl-" + crypto.randomBytes(12).toString("hex");
  const created = Math.floor(Date.now() / 1000);
  const usage = (res: ExecResult) => {
    const prompt = res.decision.promptTokens ?? 0, completion = res.decision.completionTokens ?? 0;
    return { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion };
  };
  const chunk = (delta: object, finish: string | null, extra: object = {}) =>
    JSON.stringify({ id, object: "chat.completion.chunk", created, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }], ...extra });

  return {
    json: (result) => ({
      id, object: "chat.completion", created, model: body.model,
      choices: [{ index: 0, message: { role: "assistant", content: result.text }, finish_reason: "stop" }],
      usage: usage(result), x_router: router(result),
    }),
    async stream(s, events) {
      await s.writeSSE({ data: chunk({ role: "assistant", content: "" }, null) });
      for await (const ev of events) {
        if (ev.type === "text") await s.writeSSE({ data: chunk({ content: ev.text }, null) });
        else if (ev.type === "done") await s.writeSSE({ data: chunk({}, "stop", { usage: usage(ev.result), x_router: router(ev.result) }) });
        else await s.writeSSE({ data: JSON.stringify(ev.error.toBody()) });
      }
      if (!s.aborted) await s.writeSSE({ data: "[DONE]" });
    },
  };
}
export { stream };
