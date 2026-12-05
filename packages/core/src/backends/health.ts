import type { BackendHealth } from "@agent-router/schema";
import type { Backend } from "./types.js";

/** What to tell the user when a CLI is missing or logged out. Unknown backends get a generic message. */
const GUIDE: Record<string, { name: string; install: string; login: string }> = {
  "claude-code": { name: "Claude Code", install: "Install it with `npm install -g @anthropic-ai/claude-code`.", login: "Run `claude auth login` in a terminal." },
  codex: { name: "Codex CLI", install: "Install it with `npm install -g @openai/codex`.", login: "Run `codex login` in a terminal." },
};

const MODELS_TTL_MS = 10 * 60_000;

/**
 * Probes each CLI (installed? logged in? which models?) and keeps the latest result. Cheap checks run on every
 * refresh. Model discovery spawns the CLI, so its result is reused until it is empty, stale, or a refresh is forced.
 */
export class HealthMonitor {
  private results = new Map<string, BackendHealth>();
  private listeners = new Set<(health: BackendHealth[]) => void>();
  private inflight?: Promise<BackendHealth[]>;
  private modelsAt = new Map<string, number>();
  private timer?: NodeJS.Timeout;

  constructor(private backends: Map<string, Backend>, private discoveryDir: () => string) {}

  get snapshot(): BackendHealth[] { return [...this.backends.keys()].map((id) => this.results.get(id) ?? pending(id)); }
  get ready(): boolean { return this.snapshot.some((h) => h.ready); }
  onChange(fn: (health: BackendHealth[]) => void) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  start(intervalMs = 60_000) {
    this.timer ??= setInterval(() => { void this.refresh(); }, intervalMs);
    this.timer.unref();
  }
  stop() { clearInterval(this.timer); this.timer = undefined; }

  /** Concurrent callers share one probe. `force` also rediscovers models. */
  refresh(force = false): Promise<BackendHealth[]> {
    if (this.inflight) return this.inflight;
    const run = Promise.all([...this.backends].map(([id, backend]) => this.probe(id, backend, force)))
      .then((all) => {
        const before = JSON.stringify(this.snapshot.map(comparable));
        for (const h of all) this.results.set(h.id, h);
        if (before !== JSON.stringify(this.snapshot.map(comparable))) for (const l of this.listeners) { try { l(this.snapshot); } catch { /* listeners must not break probing */ } }
        return this.snapshot;
      })
      .finally(() => { this.inflight = undefined; });
    this.inflight = run;
    return run;
  }

  private async probe(id: string, backend: Backend, force: boolean): Promise<BackendHealth> {
    const guide = GUIDE[id] ?? { name: id, install: `Install the ${id} CLI.`, login: `Log in to the ${id} CLI.` };
    const checkedAt = Date.now();
    const previous = this.results.get(id);
    const status = await backend.isAvailable().catch((e: unknown) => ({ ok: false, error: (e as Error).message }));
    if (!status.ok) {
      return { id, installed: false, loggedIn: null, ready: false, models: [], checkedAt, error: `${guide.name} was not found.`, hint: guide.install };
    }
    const auth = await (backend.authStatus?.() ?? Promise.resolve({ loggedIn: null as boolean | null }))
      .catch((e: unknown) => ({ loggedIn: null as boolean | null, error: (e as Error).message }));
    const base = { id, installed: true, version: (status as { version?: string }).version, loggedIn: auth.loggedIn, checkedAt };
    if (auth.loggedIn === false) {
      return { ...base, ready: false, models: [], error: `${guide.name} is not logged in.`, hint: guide.login };
    }
    const reuse = !force && previous?.ready && previous.models.length > 0 && checkedAt - (this.modelsAt.get(id) ?? 0) < MODELS_TTL_MS;
    if (reuse || !backend.listModels) {
      return { ...base, ready: true, models: reuse ? previous.models : [], modelsError: reuse ? previous.modelsError : undefined };
    }
    // Keep the old list when rediscovery fails so a transient error doesn't empty the router.
    try {
      const models = await backend.listModels(this.discoveryDir());
      this.modelsAt.set(id, checkedAt);
      return { ...base, ready: true, models };
    } catch (e) {
      return { ...base, ready: true, models: previous?.models ?? [], modelsError: `Could not list models: ${(e as Error).message}` };
    }
  }
}

const pending = (id: string): BackendHealth => ({ id, installed: false, loggedIn: null, ready: false, models: [], checkedAt: 0, error: "Not checked yet." });
/** Everything except the timestamp, so an unchanged re-check does not notify listeners. */
const comparable = ({ checkedAt: _checkedAt, ...rest }: BackendHealth) => rest;
