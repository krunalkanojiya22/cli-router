import { spawn } from "node:child_process";
import readline from "node:readline";
import type { Writable } from "node:stream";

export interface SpawnOpts {
  command: string; args: string[]; cwd: string; env: Record<string, string>;
  stdin?: string; keepStdinOpen?: boolean; timeoutMs: number; signal: AbortSignal; killGraceMs?: number;
}
export interface SpawnResult {
  lines: AsyncIterable<string>;
  input: Writable;
  /** Resolves after the process exits and stdout is drained. */
  done: Promise<{ code: number | null; signal: NodeJS.Signals | null; stderr: string; timedOut: boolean; aborted: boolean; spawnError?: string }>;
  pid: number | undefined;
}

const PASS_ENV = ["PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "TMPDIR", "SHELL", "TERM", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME"];
const PASS_PREFIX = ["ANTHROPIC_", "CLAUDE_", "OPENAI_", "CODEX_", "AWS_", "GOOGLE_", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY"];

/** Minimal env passthrough: only what the CLIs need to find their login/config. */
export function minimalEnv(extra: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (PASS_ENV.includes(k) || PASS_PREFIX.some((p) => k.startsWith(p))) out[k] = v;
  }
  return { ...out, ...extra };
}

/** Spawn with an args array (never a shell). SIGTERM on abort/timeout, SIGKILL after a grace period. */
export function spawnLines(o: SpawnOpts): SpawnResult {
  const child = spawn(o.command, o.args, { cwd: o.cwd, env: o.env, shell: false, stdio: ["pipe", "pipe", "pipe"] });
  let stderr = "", timedOut = false, aborted = false, spawnError: string | undefined;
  let killTimer: NodeJS.Timeout | undefined;
  const kill = () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGTERM");
    killTimer = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); }, o.killGraceMs ?? 2000);
    killTimer.unref();
  };
  const onAbort = () => { aborted = true; kill(); };
  if (o.signal.aborted) onAbort(); else o.signal.addEventListener("abort", onAbort, { once: true });
  const timeout = setTimeout(() => { timedOut = true; kill(); }, o.timeoutMs);
  child.stderr.on("data", (d: Buffer) => { if (stderr.length < 64_000) stderr += d.toString(); });
  child.stdin.on("error", () => { /* process may exit before reading stdin */ });
  child.on("error", (e) => { spawnError = e.message; });
  if (o.keepStdinOpen) {
    if (o.stdin !== undefined) child.stdin.write(o.stdin);
  } else child.stdin.end(o.stdin);

  const done = new Promise<Awaited<SpawnResult["done"]>>((resolve) => {
    child.on("close", (code, signal) => {
      clearTimeout(timeout); clearTimeout(killTimer); o.signal.removeEventListener("abort", onAbort);
      resolve({ code, signal, stderr, timedOut, aborted, spawnError });
    });
  });
  const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  return { lines: rl, input: child.stdin, done, pid: child.pid };
}

/** Run `command args` to completion and return stdout (for version checks). */
export async function runOnce(command: string, args: string[], timeoutMs = 8000): Promise<{ ok: boolean; stdout: string; error?: string; code?: number | null; spawned: boolean }> {
  const ac = new AbortController();
  const r = spawnLines({ command, args, cwd: process.cwd(), env: minimalEnv(), timeoutMs, signal: ac.signal });
  let stdout = "";
  for await (const l of r.lines) stdout += l + "\n";
  const d = await r.done;
  if (d.spawnError) return { ok: false, stdout, error: d.spawnError, spawned: false };
  if (d.timedOut) return { ok: false, stdout, error: "timed out", spawned: true };
  if (d.code !== 0) return { ok: false, stdout, code: d.code, spawned: true, error: d.stderr.trim().split("\n")[0] || stdout.trim().split("\n")[0] || `exit ${d.code}` };
  return { ok: true, stdout: stdout.trim(), code: 0, spawned: true };
}
