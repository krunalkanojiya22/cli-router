import type { Backend, BackendEvent, BackendRequest, ErrorKind } from "./types.js";
import { minimalEnv, runOnce, spawnLines } from "../runtime/spawn.js";
import { discoverModels } from "./modelCatalog.js";
import { codexEffort } from "../runtime/effort.js";

export function buildCodexArgs(req: BackendRequest, extra: string[] = []): string[] {
  const args = ["exec", "--json", "--skip-git-repo-check", "-C", req.workdir, "-m", req.model,
    "-s", req.mode === "edit" ? "workspace-write" : "read-only"];
  if (req.routeOnly) return [...args, "--ephemeral", "--ignore-user-config", "--ignore-rules",
    "--disable", "shell_tool", "--disable", "unified_exec", "-c", 'web_search="disabled"',
    "-c", 'approval_policy="never"', "-c", "mcp_servers={}", "-"];
  // Always explicit, so a Fast tier set in the user's own Codex config never applies unless the client asked for it.
  args.push("-c", `service_tier="${req.speed === "fast" ? "priority" : "default"}"`);
  if (req.effort) args.push("-c", `model_reasoning_effort="${codexEffort(req.effort)}"`);
  if (!req.sessionId && !req.persistSession) args.push("--ephemeral");
  args.push(...extra);
  if (req.sessionId) args.push("resume", req.sessionId);
  args.push("-"); // read prompt from stdin
  return args;
}
function classifyError(text: string): ErrorKind {
  return /rate.?limit|429|quota|usage limit/i.test(text) ? "rate_limited" : /not logged in|login|auth/i.test(text) ? "unavailable" : "other";
}

/** Parse one codex --json line. Exported for fixture tests. */
export function parseCodexLine(line: string, state: { threadId?: string; text: string }): BackendEvent[] {
  let d: any;
  try { d = JSON.parse(line); } catch { return []; }
  const out: BackendEvent[] = [{ type: "raw", event: d }];
  switch (d.type) {
    case "thread.started": state.threadId = d.thread_id; break;
    case "item.completed": {
      const it = d.item ?? {};
      if (it.type === "agent_message" && it.text) { state.text += (state.text ? "\n\n" : "") + it.text; out.push({ type: "text_delta", text: (state.text === it.text ? "" : "\n\n") + it.text }); }
      else if (it.type === "command_execution") out.push({ type: "tool", tool: "shell", summary: String(it.command ?? "").slice(0, 160) });
      else if (it.type === "file_change") out.push({ type: "tool", tool: "edit_file", summary: (it.changes ?? []).map((c: any) => c.path).join(", ").slice(0, 160) });
      else if (it.type === "mcp_tool_call") out.push({ type: "tool", tool: `${it.server ?? "mcp"}.${it.tool ?? ""}`, summary: "" });
      else if (it.type === "web_search") out.push({ type: "tool", tool: "web_search", summary: String(it.query ?? "") });
      break;
    }
    case "turn.completed": {
      const u = d.usage ?? {};
      out.push({ type: "usage", estimated: false, promptTokens: u.input_tokens, completionTokens: u.output_tokens });
      out.push({ type: "final", text: state.text, sessionId: state.threadId });
      break;
    }
    case "turn.failed": out.push({ type: "error", kind: classifyError(JSON.stringify(d)), message: String(d.error?.message ?? "codex turn failed") }); break;
    case "error": if (!/reconnect/i.test(String(d.message))) out.push({ type: "error", kind: classifyError(String(d.message)), message: String(d.message) }); break;
  }
  return out;
}

export class CodexBackend implements Backend {
  readonly id = "codex";
  readonly supportsImages = false;
  constructor(private command = "codex", private extraArgs: string[] = []) {}

  async isAvailable() {
    const r = await runOnce(this.command, ["--version"]);
    return r.ok ? { ok: true, version: r.stdout.split("\n")[0] } : { ok: false, error: r.error ?? "not found" };
  }

  /** `codex login status` exits 0 when logged in and non-zero otherwise. */
  async authStatus() {
    const r = await runOnce(this.command, ["login", "status"]);
    if (!r.spawned || r.error === "timed out") return { loggedIn: null, error: r.error };
    return r.ok ? { loggedIn: true } : { loggedIn: false, error: r.error };
  }

  listModels(workdir: string) { return discoverModels(this.command, "codex", workdir); }

  async *run(req: BackendRequest, signal: AbortSignal): AsyncIterable<BackendEvent> {
    const proc = spawnLines({
      command: this.command, args: buildCodexArgs(req, this.extraArgs), cwd: req.workdir, env: minimalEnv(req.env),
      stdin: req.prompt, timeoutMs: req.timeoutMs, signal,
    });
    const state = { text: "" } as { threadId?: string; text: string };
    let terminal = false;
    for await (const line of proc.lines) {
      for (const ev of parseCodexLine(line, state)) {
        if (ev.type === "final" || ev.type === "error") terminal = true;
        yield ev;
      }
    }
    const d = await proc.done;
    if (terminal) return;
    if (d.spawnError) yield { type: "error", kind: "unavailable", message: `cannot start '${this.command}': ${d.spawnError}` };
    else if (d.aborted) yield { type: "error", kind: "aborted", message: "aborted" };
    else if (d.timedOut) yield { type: "error", kind: "timeout", message: `codex timed out after ${req.timeoutMs}ms` };
    else yield { type: "error", kind: "crash", message: `codex exited ${d.code ?? d.signal}: ${d.stderr.trim().slice(-500)}` };
  }
}
