import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  ChatMessage, Decision, KeyInfo, LifecycleEvent, Mode, RouterConfig, Simulation, ToolActivity,
} from "@agent-router/schema";
import { ApiError, E } from "./api/openai/errors.js";
import type { Backend, BackendEvent, ErrorKind } from "./backends/types.js";
import { flattenMessages } from "./backends/flatten.js";
import type { ConfigManager } from "./config/manager.js";
import type { EventBus } from "./observability/bus.js";
import type { Logger } from "./observability/log.js";
import type { Metrics } from "./observability/metrics.js";
import { Pool, QueueTimeoutError } from "./runtime/pool.js";
import { resolveWorkdir, WorkdirError } from "./runtime/workdir.js";
import { estimateTokens, contentToText, countImages } from "./routing/features.js";
import type { Effort, Speed } from "./runtime/effort.js";
import { resolveOverride, resolveProfileName, route, RoutingError } from "./routing/engine.js";
import type { Session, Store } from "./store/db.js";
import { addHandoff, recordTurn } from "./store/conversation.js";

const SESSION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export interface ExecRequest {
  virtualModel: string;
  messages: ChatMessage[];
  key: KeyInfo | null;           // null = admin/playground
  requestedMode?: Mode;          // X-Mode
  workdir?: string;              // X-Workdir
  overrides?: { backend?: string; model?: string };
  sessionId?: string;
  maxTokens?: number | null;
  hasClientTools?: boolean;
  /** Reasoning effort the client asked for. Passed to the CLI that runs the task. */
  effort?: Effort;
  /** `fast` runs Codex models on their Fast tier and makes the main model prefer one. Default: standard. */
  speed?: Speed;
  signal?: AbortSignal;
  source: "api" | "playground";
}

export type ExecEvent =
  | { type: "text"; text: string }
  | { type: "done"; result: ExecResult }
  | { type: "error"; error: ApiError; result: ExecResult };

export interface ExecResult {
  decision: Decision;
  text: string;
  toolActivity: ToolActivity[];
  fallbacksTried: { model: string; error: string }[];
  sessionId?: string;
}

export interface RunHandle {
  id: string;
  simulation: Simulation;
  mode: Mode;
  workdir: string;
  abort(): void;
  stream: AsyncGenerator<ExecEvent>;
}

const ERROR_KIND_STATUS: Record<ErrorKind, ApiError["status"]> = {
  timeout: 504, rate_limited: 502, unavailable: 502, crash: 502, aborted: 502, other: 502,
};
const FALLBACKABLE = new Set<ErrorKind>(["unavailable", "rate_limited", "crash", "timeout"]);

export class Gateway {
  readonly pools = new Map<string, Pool>();
  readonly global: Pool;
  readonly active = new Map<string, { ac: AbortController; decision: Decision }>();
  private rate = new Map<string, number[]>();
  private activeSessions = new Set<string>();

  constructor(private d: {
    cfg: ConfigManager; store: Store; backends: Map<string, Backend>; bus: EventBus; metrics: Metrics; log: Logger;
  }) {
    const c = d.cfg.config;
    this.global = new Pool("global", c.server.globalMaxConcurrency, 0);
    this.syncPools(c);
    d.cfg.onChange((n) => this.syncPools(n));
  }

  private syncPools(c: RouterConfig) {
    this.global.max = c.server.globalMaxConcurrency;
    for (const [id, b] of Object.entries(c.backends)) {
      const p = this.pools.get(id);
      if (p) { p.max = b.maxConcurrency; p.queueTimeoutMs = b.queueTimeoutMs; }
      else this.pools.set(id, new Pool(id, b.maxConcurrency, b.queueTimeoutMs));
    }
  }

  private checkRate(key: KeyInfo | null) {
    if (!key?.rateLimitPerMin) return;
    const now = Date.now(), arr = (this.rate.get(key.id) ?? []).filter((t) => now - t < 60_000);
    if (arr.length >= key.rateLimitPerMin) throw E.rate(`Rate limit of ${key.rateLimitPerMin}/min reached for this key.`);
    arr.push(now); this.rate.set(key.id, arr);
  }

  private emit(type: LifecycleEvent["type"], decisionId: string, data?: Record<string, unknown>) {
    this.d.bus.emit({ type, decisionId, at: Date.now(), data });
  }

  private async planWithMainModel(
    backendId: string, backend: Backend, model: string, prompt: string, requestSignal?: AbortSignal,
  ): Promise<{ text: string | null; usage?: Extract<BackendEvent, { type: "usage" }> }> {
    const releaseGlobal = this.global.tryAcquire();
    if (!releaseGlobal) return { text: null };
    const releaseBackend = this.pools.get(backendId)?.tryAcquire();
    if (!releaseBackend) { releaseGlobal(); return { text: null }; }
    const abort = new AbortController();
    const timeoutMs = 15_000;
    const signals = [abort.signal, AbortSignal.timeout(timeoutMs)];
    if (requestSignal) signals.push(requestSignal);
    const signal = AbortSignal.any(signals);
    let workdir: string | undefined, text = "", completed = false;
    let usage: Extract<BackendEvent, { type: "usage" }> | undefined;
    try {
      if (signal.aborted) return { text: null };
      workdir = fs.mkdtempSync(path.join(os.tmpdir(), "router-plan-"));
      for await (const event of backend.run({
        messages: [], prompt, workdir, model, mode: "readonly", timeoutMs, env: {}, routeOnly: true,
      }, signal)) {
        if (event.type === "text_delta") text += event.text;
        if (event.type === "usage") usage = event;
        if (event.type === "final") { completed = true; text = event.text || text; }
        if (event.type === "tool" || event.type === "error" || text.length > 1_000) abort.abort();
      }
      return { text: completed && !signal.aborted ? text : null, usage };
    } catch {
      return { text: null, usage };
    } finally {
      abort.abort();
      releaseBackend();
      releaseGlobal();
      if (workdir) fs.rmSync(workdir, { recursive: true, force: true });
    }
  }

  /** Validate, authorize, route. Throws ApiError for anything that should be a 4xx before execution starts. */
  async prepare(req: ExecRequest): Promise<RunHandle> {
    this.checkRate(req.key);
    if (!req.sessionId) return this.prepareRun(req);
    if (!req.key || !SESSION_ID.test(req.sessionId)) throw E.bad("X-Session-Id must be a UUID.", "x-session-id", "invalid_session_id");
    const keyId = req.key.id, id = req.sessionId.toLowerCase();
    const lock = `${keyId}:${id}`;
    if (this.activeSessions.has(lock)) throw new ApiError(409, "This session already has a turn in progress.", "invalid_request_error", "session_busy", "x-session-id");
    this.activeSessions.add(lock);
    try {
      const previous = this.d.store.getSession(keyId, id);
      return await this.prepareRun(req, { keyId, id, previous, release: () => this.activeSessions.delete(lock) });
    } catch (err) {
      this.activeSessions.delete(lock);
      throw err;
    }
  }

  private async prepareRun(req: ExecRequest, session?: SessionTurn): Promise<RunHandle> {
    const cfg = this.d.cfg.config, previous = session?.previous;
    let workdir: string;
    try { workdir = resolveWorkdir(req.workdir ?? previous?.workdir, cfg.workdir.default, cfg.workdir.allowedRoots); }
    catch (e) {
      if (e instanceof WorkdirError) throw new ApiError(e.code === "outside_allowlist" ? 403 : 400, e.message, "invalid_request_error", `workdir_${e.code}`, "workdir");
      throw e;
    }

    if (!Object.keys(cfg.models).length)
      throw new ApiError(503, "No CLI backend is ready. Install and log in to Claude Code or Codex, then check Setup in the dashboard.", "api_error", "no_backend_ready");

    // Mode: header > profile > defaults. Edit needs a permitted key.
    let profileName: string;
    let override: string | null;
    try {
      override = resolveOverride(cfg, req.virtualModel, req.overrides);
      profileName = resolveProfileName(cfg, req.virtualModel, override !== null);
    } catch (e) {
      if (e instanceof RoutingError) {
        if (e.code === "unknown_model") throw E.unknownModel(req.virtualModel);
        throw E.bad(e.message, "model", e.code);
      }
      throw e;
    }
    const profileMode = cfg.virtual_models[req.virtualModel] ? cfg.profiles[profileName]?.mode : undefined;
    const mode: Mode = req.requestedMode ?? profileMode ?? cfg.defaults.mode;
    if (mode === "edit" && req.key && !req.key.canEdit)
      throw E.forbidden("This API key is not permitted to use edit mode.", "edit_not_permitted");
    if (req.key?.allowedProfiles && !req.key.allowedProfiles.includes(profileName))
      throw E.forbidden(`This API key may not use profile '${profileName}'.`, "profile_not_permitted");

    const autoSession = !!session && req.virtualModel === "auto";
    let previousModel: string | undefined;
    let messages = req.messages;
    if (previous) {
      const model = cfg.models[previous.model];
      if (previous.virtualModel !== req.virtualModel || previous.profile !== profileName || previous.workdir !== workdir ||
          previous.mode !== mode || (!autoSession && override && override !== previous.model))
        throw E.bad("This session is bound to its original virtual model, profile, workdir, and mode.", "x-session-id", "session_mismatch");
      const unchanged = model?.backend === previous.backend && model.id === previous.modelId && cfg.backends[previous.backend]?.enabled;
      if (unchanged) previousModel = previous.model;
      if (!unchanged && !autoSession)
        throw new ApiError(409, "The session's original backend or model is no longer available.", "invalid_request_error", "session_route_unavailable", "x-session-id");
      const last = messages.findLast((message) => message.role === "user");
      if (!last || !contentToText(last.content).trim())
        throw E.bad("A resumed session requires a new user message.", "x-session-id", "missing_session_turn");
      messages = [...messages.filter((message) => message.role === "system" || message.role === "developer"), last];
    }
    let plannerUsage: Extract<BackendEvent, { type: "usage" }> | undefined;
    const sim = await route({
      config: cfg, model: req.virtualModel, messages, mode, maxTokens: req.maxTokens,
      overrides: req.overrides, sessionModel: autoSession ? undefined : previousModel,
      previousModel: autoSession ? previousModel : undefined,
      canRouteTo: (id, images) => {
        const backend = this.d.backends.get(id);
        return !!backend && (!images || backend.supportsImages);
      },
      speed: req.speed === "fast" ? "fast" : undefined,
      mainModelPlanner: async (alias, prompt) => {
        const model = cfg.models[alias]!, backend = this.d.backends.get(model.backend);
        if (!backend) return null;
        const result = await this.planWithMainModel(model.backend, backend, model.id, prompt, req.signal);
        plannerUsage = result.usage;
        return result.text;
      },
      plannerContext: autoSession && previous && session ? () => {
        const turn = this.d.store.conversationContext(session.keyId, session.id).at(-1);
        return turn ? JSON.stringify({
          user: turn.messages.findLast((message) => message.role === "user")?.text.slice(0, 400),
          reply: turn.reply.slice(0, 800),
        }) : "";
      } : undefined,
    });
    if (req.signal?.aborted) throw new ApiError(503, "Request cancelled", "api_error", "cancelled");

    const chain = [...new Set([sim.route.model, ...sim.route.fallbacks])];
    if (sim.features.images > 0) {
      const primary = this.d.backends.get(sim.route.backend);
      if (!primary?.supportsImages)
        throw E.bad(`Backend '${sim.route.backend}' does not support image inputs.`, "messages", "unsupported_content");
    }

    const id = "dec_" + crypto.randomBytes(8).toString("hex");
    const ac = new AbortController();
    const decision: Decision = {
      id, createdAt: Date.now(), keyName: req.key?.name ?? (req.source === "playground" ? "Playground" : null),
      virtualModel: req.virtualModel, profile: sim.profile, backend: sim.route.backend, model: sim.route.model,
      modelId: sim.route.modelId, type: sim.classification.type, complexity: sim.classification.complexity,
      confidence: sim.classification.confidence, mode, workdir, status: "queued", latencyMs: null,
      promptTokens: null, completionTokens: null, usageEstimated: true, costUsd: null, error: null,
      details: {
        features: sim.features, classification: sim.classification, evaluations: sim.evaluations,
        llmClassifierUsed: sim.llmClassifierUsed, plannerUsage, reason: sim.route.reason, fallbacks: sim.route.fallbacks,
        promptPreview: previewOf(messages, cfg.logging.redactPrompts),
        ...(req.effort ? { effort: req.effort } : {}), ...(req.speed === "fast" ? { speed: "fast" } : {}),
      },
    };
    this.active.set(id, { ac, decision });
    this.d.store.upsertDecision(decision);
    this.emit("queued", id, { virtualModel: req.virtualModel, mode, workdir });
    this.emit("routed", id, { backend: sim.route.backend, model: sim.route.model, reason: sim.route.reason });

    const self = this;
    return {
      id, simulation: sim, mode, workdir, abort: () => ac.abort(),
      stream: self.execute(id, messages, req.messages, chain, mode, workdir, ac, decision, cfg, session, req.effort, req.speed),
    };
  }

  private async *execute(
    id: string, messages: ChatMessage[], suppliedMessages: ChatMessage[], chain: string[], mode: Mode, workdir: string,
    ac: AbortController, decision: Decision, cfg: RouterConfig, session?: SessionTurn, effort?: Effort, speed?: Speed,
  ): AsyncGenerator<ExecEvent> {
    const started = Date.now();
    const previous = session?.previous;
    const autoSession = decision.virtualModel === "auto" ? session : undefined;
    let prompt = flattenMessages(messages);
    let memory: "new" | "native" | "handoff" | undefined = autoSession ? "new" : undefined;
    const tools: ToolActivity[] = [];
    const tried: { model: string; error: string }[] = [];
    const rawEvents: unknown[] = [];
    let text = "";
    let usage: { p?: number; c?: number; cost?: number; est: boolean } = { est: true };
    let saturated = 0;
    let lastErr: { kind: ErrorKind; message: string } | null = null;

    const finish = (status: Decision["status"], error: string | null): ExecResult => {
      decision.status = status; decision.error = error; decision.latencyMs = Date.now() - started;
      decision.promptTokens = usage.p ?? estimateTokens(prompt);
      decision.completionTokens = usage.c ?? estimateTokens(text);
      decision.usageEstimated = usage.est;
      // Total cost: the run plus the main model's routing call. Null only when neither reported a cost.
      const routingCost = (decision.details as { plannerUsage?: { costUsd?: number } } | undefined)?.plannerUsage?.costUsd;
      decision.costUsd = usage.cost == null && routingCost == null ? null : (usage.cost ?? 0) + (routingCost ?? 0);
      decision.details = {
        ...(decision.details as object), fallbacksTried: tried, toolActivity: tools, memory,
        responsePreview: cfg.logging.redactResponses ? "[redacted]" : text.slice(0, 2000),
        rawEvents: rawEvents.slice(-200),
      };
      this.d.store.upsertDecision(decision);
      this.active.delete(id);
      this.d.metrics.inc("router_requests_total", { backend: decision.backend ?? "none", model: decision.model ?? "none", status });
      this.d.metrics.observe("router_request_duration_seconds", { backend: decision.backend ?? "none" }, (decision.latencyMs ?? 0) / 1000);
      if (status !== "ok") this.d.metrics.inc("router_backend_errors_total", { backend: decision.backend ?? "none" });
      this.emit(status === "ok" ? "finished" : status === "cancelled" ? "cancelled" : "failed", id, { status, error, latencyMs: decision.latencyMs });
      return { decision, text, toolActivity: tools, fallbacksTried: tried, sessionId: status === "ok" ? session?.id : undefined };
    };

    try {
      const attemptedModels = new Set<string>();
      for (const alias of chain) {
        const m = cfg.models[alias], bcfg = m && cfg.backends[m.backend], backend = m && this.d.backends.get(m.backend);
        if (!m || !bcfg || !bcfg.enabled || !backend) {
          tried.push({ model: alias, error: `backend '${m?.backend}' is not enabled` });
          this.emit("fallback", id, { from: alias, reason: "backend disabled" });
          continue;
        }
        const concreteModel = JSON.stringify([m.backend, m.id]);
        if (decision.virtualModel === "auto" && attemptedModels.has(concreteModel)) continue;
        attemptedModels.add(concreteModel);
        decision.backend = m.backend; decision.model = alias; decision.modelId = m.id;

        const pool = this.pools.get(m.backend)!;
        let releaseB: (() => void) | undefined, releaseG: (() => void) | undefined;
        try {
          releaseG = await this.global.acquire(ac.signal);
          releaseB = await pool.acquire(ac.signal);
        } catch (e) {
          releaseG?.();
          if (ac.signal.aborted) { yield { type: "error", error: new ApiError(503, "Request cancelled", "api_error", "cancelled"), result: finish("cancelled", "cancelled") }; return; }
          if (e instanceof QueueTimeoutError) { saturated++; tried.push({ model: alias, error: e.message }); this.emit("fallback", id, { from: alias, reason: e.message }); continue; }
          throw e;
        }

        decision.status = "running"; this.d.store.upsertDecision(decision);
        this.emit("started", id, { backend: m.backend, model: alias });
        usage = { est: true };
        let outputStarted = false, sideEffects = false, failed: { kind: ErrorKind; message: string } | null = null;
        let backendSessionId: string | undefined;
        const toolsBefore = tools.length;
        try {
          const resumeId = previous?.backend === m.backend && previous.modelId === m.id ? previous.backendSessionId || undefined : undefined;
          let attemptMessages = messages;
          if (autoSession && previous) {
            if (resumeId) {
              memory = "native";
              if (this.d.store.hasConversation(autoSession.keyId, autoSession.id)) {
                this.d.store.invalidateNativeSession(autoSession.keyId, autoSession.id);
                previous.backendSessionId = "";
              }
            } else {
              const history = this.d.store.conversationContext(autoSession.keyId, autoSession.id);
              attemptMessages = history.length ? addHandoff(messages, history) : suppliedMessages;
              memory = history.length ? "handoff" : "new";
            }
          }
          prompt = flattenMessages(attemptMessages);
          const events = backend.run({
            messages: attemptMessages, prompt, model: m.id, workdir, mode, timeoutMs: cfg.defaults.timeoutMs,
            env: {}, persistSession: !!session, sessionId: resumeId, effort, speed,
          }, ac.signal);
          for await (const ev of events as AsyncIterable<BackendEvent>) {
            if (ev.type === "raw") { rawEvents.push(ev.event); continue; }
            if (ev.type === "text_delta") {
              if (!outputStarted) { outputStarted = true; this.emit("streaming", id); }
              text += ev.text; yield { type: "text", text: ev.text };
            } else if (ev.type === "tool") {
              tools.push({ tool: ev.tool, summary: ev.summary }); if (mode === "edit") sideEffects = true;
            } else if (ev.type === "usage") {
              usage = { p: ev.promptTokens, c: ev.completionTokens, cost: ev.costUsd, est: ev.estimated };
            } else if (ev.type === "final") {
              if (ev.sessionId && SESSION_ID.test(ev.sessionId)) backendSessionId = ev.sessionId;
              if (!text && ev.text) { outputStarted = true; text = ev.text; yield { type: "text", text: ev.text }; }
            } else if (ev.type === "error") { failed = { kind: ev.kind, message: ev.message }; }
          }
          if (!failed && ac.signal.aborted) failed = { kind: "aborted", message: "aborted" };
          if (!failed && session) {
            if ((resumeId && backendSessionId !== resumeId) || (!autoSession && !backendSessionId)) {
              failed = { kind: "other", message: "Backend did not confirm the expected session." };
            } else {
              this.d.store.saveSessionTurn({
                id: session.id, keyId: session.keyId, backendSessionId: backendSessionId ?? "", workdir, mode, backend: m.backend,
                model: alias, modelId: m.id, virtualModel: decision.virtualModel, profile: decision.profile,
              }, autoSession ? recordTurn(memory === "new" ? attemptMessages : messages, text, tools) : undefined);
            }
          }
        } finally { releaseB(); releaseG(); }
        if (!failed) { yield { type: "done", result: finish("ok", null) }; return; }

        if (failed.kind === "aborted") {
          yield { type: "error", error: new ApiError(503, "Request cancelled", "api_error", "cancelled"), result: finish("cancelled", "cancelled") };
          return;
        }
        lastErr = failed;
        tried.push({ model: alias, error: `${failed.kind}: ${failed.message}` });
        const canFallback = FALLBACKABLE.has(failed.kind) && !outputStarted && !sideEffects && tools.length === toolsBefore;
        if (!canFallback) break; // after streaming starts: do NOT silently switch models
        this.emit("fallback", id, { from: alias, reason: failed.message });
        this.d.log("warn", "falling back", { decisionId: id, from: alias, kind: failed.kind });
      }

      // Exhausted or hard-failed.
      if (!lastErr && saturated > 0) {
        const e = E.busy("All matching backends are at their concurrency limit. Try again shortly.");
        yield { type: "error", error: e, result: finish("error", e.message) };
        return;
      }
      const kind = lastErr?.kind ?? "unavailable";
      const msg = lastErr?.message ?? "No enabled backend available for this route.";
      const err = kind === "timeout" ? E.timeout(msg) : new ApiError(ERROR_KIND_STATUS[kind], msg, "api_error", "backend_error");
      yield { type: "error", error: err, result: finish(kind === "timeout" ? "timeout" : "error", msg) };
    } finally {
      try {
        if (this.active.has(id)) { ac.abort(); finish("cancelled", "client disconnected"); }
      } finally { session?.release(); }
    }
  }

  cancel(id: string): boolean {
    const a = this.active.get(id);
    if (!a) return false;
    a.ac.abort(); return true;
  }
  get activeRuns() { return [...this.active.values()].map((a) => a.decision); }
  get queueDepth() { return [...this.pools.values()].reduce((n, p) => n + p.queued, 0); }
}

interface SessionTurn {
  keyId: string;
  id: string;
  previous?: Session;
  release(): void;
}

function previewOf(messages: ChatMessage[], redact: boolean): string {
  if (redact) return "[redacted]";
  const last = [...messages].reverse().find((m) => m.role === "user");
  return contentToText(last?.content).slice(0, 2000);
}
export { countImages };
