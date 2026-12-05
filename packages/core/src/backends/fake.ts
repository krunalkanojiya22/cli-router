import type { Backend, BackendEvent, BackendRequest } from "./types.js";
import { estimateTokens } from "../routing/features.js";

export interface FakeOptions { /** model ids it advertises; default model-a and model-b */ models?: string[]; loggedIn?: boolean; latencyMs?: number; failRate?: number; /** force a failure: "crash" | "rate_limited" | "timeout" | "hang" */ failMode?: string }

/** Deterministic backend for tests and demo mode. Special tokens in the prompt drive behaviour:
 *  [[fail]] [[rate_limit]] [[hang]] [[slow]] [[tool]] */
export class FakeBackend implements Backend {
  readonly id = "fake";
  readonly supportsImages = true;
  constructor(private opts: FakeOptions = {}) {}
  setOptions(o: FakeOptions) { this.opts = o; }

  async isAvailable() { return { ok: true, version: "fake-1.0" }; }
  async authStatus() { return { loggedIn: this.opts.loggedIn ?? true }; }
  async listModels() { return (this.opts.models ?? ["model-a", "model-b"]).map((id) => ({ id, label: id })); }

  async *run(req: BackendRequest, signal: AbortSignal): AsyncIterable<BackendEvent> {
    const wait = (ms: number) => new Promise<void>((res, rej) => {
      if (signal.aborted) return rej(new Error("aborted"));
      const t = setTimeout(res, ms);
      signal.addEventListener("abort", () => { clearTimeout(t); rej(new Error("aborted")); }, { once: true });
    });
    const p = req.prompt;
    const base = this.opts.latencyMs ?? 5;
    try {
      await wait(p.includes("[[slow]]") ? Math.max(base, 300) : base);
      if (p.includes("[[hang]]")) {
        const timeout = new Promise<void>((res) => setTimeout(res, req.timeoutMs));
        await Promise.race([timeout, wait(1e9)]);
        yield { type: "error", kind: "timeout", message: `fake backend timed out after ${req.timeoutMs}ms` };
        return;
      }
      if (p.includes("[[rate_limit]]") || this.opts.failMode === "rate_limited") {
        yield { type: "error", kind: "rate_limited", message: "fake rate limit" }; return;
      }
      if (p.includes("[[fail]]") || this.opts.failMode === "crash" || (this.opts.failRate && Math.random() < this.opts.failRate)) {
        yield { type: "error", kind: "crash", message: "fake backend crashed" }; return;
      }
      if (p.includes("[[tool]]")) yield { type: "tool", tool: "read_file", summary: "read README.md (fake)" };
      const text = `[fake:${req.model}] (${req.mode}) ${p.replace(/\s+/g, " ").slice(0, 80)}`;
      for (const w of text.match(/\S+\s*/g) ?? []) {
        yield { type: "text_delta", text: w };
        await wait(Math.min(base, 20));
      }
      yield { type: "usage", promptTokens: estimateTokens(p), completionTokens: estimateTokens(text), costUsd: 0, estimated: true };
      yield { type: "final", text, sessionId: req.persistSession ? req.sessionId ?? randomUUID() : undefined };
    } catch {
      yield { type: "error", kind: "aborted", message: "aborted" };
    }
  }
}
import { randomUUID } from "node:crypto";
