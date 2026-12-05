import type { Backend, BackendEvent, BackendRequest, ErrorKind } from "./types.js";
import { minimalEnv, runOnce, spawnLines } from "../runtime/spawn.js";
import { discoverModels } from "./modelCatalog.js";
import { claudeEffort } from "../runtime/effort.js";

/** Tools denied in readonly mode on top of plan permission mode. */
const READONLY_DENY = ["Edit", "Write", "NotebookEdit", "Bash"];

export function buildClaudeArgs(req: BackendRequest, extra: string[] = []): string[] {
  const args = ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--model", req.model];
  if (req.routeOnly) return [...args, "--permission-mode", "plan", "--tools", "", "--strict-mcp-config",
    "--setting-sources", "", "--no-session-persistence", ...extra];
  if (req.effort) args.push("--effort", claudeEffort(req.effort));
  if (req.mode === "edit") args.push("--permission-mode", "acceptEdits");
  else args.push("--permission-mode", "plan", "--disallowedTools", READONLY_DENY.join(","));
  if (req.sessionId) args.push("--resume", req.sessionId);
  else if (!req.persistSession) args.push("--no-session-persistence");
  return [...args, ...extra]; // prompt goes over stdin
}

function summarize(tool: string, input: Record<string, unknown> | undefined): string {
  const i = input ?? {};
  const v = (i.file_path ?? i.path ?? i.command ?? i.pattern ?? i.url ?? i.query ?? "") as string;
  return String(v).slice(0, 160) || JSON.stringify(i).slice(0, 160);
}
function classifyError(text: string): ErrorKind {
  return /rate.?limit|overloaded|429|usage limit|quota/i.test(text) ? "rate_limited" : /not logged in|auth|login/i.test(text) ? "unavailable" : "other";
}

/** Parse one stream-json line into zero or more BackendEvents. Exported for fixture tests. */
export function parseClaudeLine(line: string, state: { sawText: boolean; seenTools: Set<string> }): BackendEvent[] {
  let d: any;
  try { d = JSON.parse(line); } catch { return []; }
  const out: BackendEvent[] = [{ type: "raw", event: d }];
  if (d.type === "stream_event" && d.event?.type === "content_block_delta" && d.event.delta?.type === "text_delta") {
    state.sawText = true;
    out.push({ type: "text_delta", text: d.event.delta.text });
  } else if (d.type === "assistant") {
    for (const c of d.message?.content ?? []) {
      if (c.type === "tool_use" && !state.seenTools.has(c.id)) {
        state.seenTools.add(c.id);
        out.push({ type: "tool", tool: c.name, summary: summarize(c.name, c.input) });
      }
      // Without --include-partial-messages the text only arrives here.
      if (c.type === "text" && !state.sawText && c.text) out.push({ type: "text_delta", text: c.text });
    }
  } else if (d.type === "result") {
    const u = d.usage ?? {};
    out.push({
      type: "usage", estimated: false, costUsd: d.total_cost_usd,
      promptTokens: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0),
      completionTokens: u.output_tokens,
    });
    if (d.is_error) out.push({ type: "error", kind: classifyError(String(d.result ?? "")), message: String(d.result ?? "claude reported an error") });
    else out.push({ type: "final", text: d.result, sessionId: d.session_id });
  }
  return out;
}

export class ClaudeCodeBackend implements Backend {
  readonly id = "claude-code";
  readonly supportsImages = false;
  private detectedExtraArgs?: Promise<string[]>;
  constructor(private command = "claude", private extraArgs?: string[]) {}

  private detectSafeMode() {
    // Probe once per configured command. Older releases can continue without the flag.
    return this.detectedExtraArgs ??= runOnce(this.command, ["--help"]).then((r) =>
      r.ok && /^\s*--safe-mode(?:\s|$)/m.test(r.stdout) ? ["--safe-mode"] : [],
    );
  }

  async isAvailable() {
    const r = await runOnce(this.command, ["--version"]);
    return r.ok ? { ok: true, version: r.stdout.split("\n")[0] } : { ok: false, error: r.error ?? "not found" };
  }

  /** `claude auth status` prints JSON with a `loggedIn` flag (and exits non-zero when logged out). */
  async authStatus() {
    const r = await runOnce(this.command, ["auth", "status"]);
    if (!r.spawned) return { loggedIn: null, error: r.error };
    try {
      const status = JSON.parse(r.stdout) as { loggedIn?: unknown };
      if (typeof status.loggedIn === "boolean") return { loggedIn: status.loggedIn };
    } catch { /* Older releases have no JSON status. */ }
    return { loggedIn: null, error: r.ok ? undefined : r.error };
  }

  listModels(workdir: string) { return discoverModels(this.command, "claude", workdir); }

  async *run(req: BackendRequest, signal: AbortSignal): AsyncIterable<BackendEvent> {
    const extraArgs = req.routeOnly ? await this.detectSafeMode() : this.extraArgs ?? await this.detectSafeMode();
    if (signal.aborted) {
      yield { type: "error", kind: "aborted", message: "aborted" };
      return;
    }
    const proc = spawnLines({
      command: this.command, args: buildClaudeArgs(req, extraArgs), cwd: req.workdir, env: minimalEnv(req.env),
      stdin: req.prompt, timeoutMs: req.timeoutMs, signal,
    });
    const state = { sawText: false, seenTools: new Set<string>() };
    let terminal = false;
    for await (const line of proc.lines) {
      for (const ev of parseClaudeLine(line, state)) {
        if (ev.type === "final" || ev.type === "error") terminal = true;
        yield ev;
      }
    }
    const d = await proc.done;
    if (terminal) return;
    if (d.spawnError) yield { type: "error", kind: "unavailable", message: `cannot start '${this.command}': ${d.spawnError}` };
    else if (d.aborted) yield { type: "error", kind: "aborted", message: "aborted" };
    else if (d.timedOut) yield { type: "error", kind: "timeout", message: `claude timed out after ${req.timeoutMs}ms` };
    else yield { type: "error", kind: classifyError(d.stderr) === "other" ? "crash" : classifyError(d.stderr), message: `claude exited ${d.code ?? d.signal}: ${d.stderr.trim().slice(-500)}` };
  }
}
