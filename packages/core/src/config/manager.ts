import os from "node:os";
import path from "node:path";
import {
  SettingsPatchSchema, SettingsSchema,
  type BackendHealth, type MainModelInfo, type ModelConfig, type RouterConfig, type Settings, type SettingsPatch,
} from "@agent-router/schema";
import type { HealthMonitor } from "../backends/health.js";
import type { Store } from "../store/db.js";

export type ConfigListener = (cfg: RouterConfig) => void;

const SETTINGS_KEY = "settings";
/** Which CLI supplies the automatic main model when the user has not chosen one. */
const BACKEND_PREFERENCE = ["claude-code", "codex"];
const DEFAULT_LIMITS = { maxConcurrency: 3, queueTimeoutMs: 30_000 };

export interface Limits { maxConcurrency: number; queueTimeoutMs: number; bodyLimitBytes?: number }

export const modelAlias = (backend: string, id: string) => `${backend}:${id}`;

export function expandHome(p: string): string {
  if (p === "~") return os.homedir();
  if (p.startsWith("~/")) return path.join(os.homedir(), p.slice(2));
  return p;
}

/**
 * Owns the live configuration. There is no config file: user choices are `Settings` rows in SQLite, and the
 * model list comes from CLI discovery. Both are folded into a `RouterConfig` that the rest of the gateway reads.
 */
export class ConfigManager {
  private settingsValue: Settings;
  private current!: RouterConfig;
  private mainValue: MainModelInfo | null = null;
  private listeners = new Set<ConfigListener>();

  constructor(
    private store: Store, private health: HealthMonitor, defaults: Partial<Settings> & Pick<Settings, "workdir">,
    private limits: Limits = DEFAULT_LIMITS,
  ) {
    this.settingsValue = this.normalize(SettingsSchema.parse({ ...defaults, ...store.getSetting<Partial<Settings>>(SETTINGS_KEY) }));
    this.rebuild(false);
    health.onChange(() => this.rebuild());
  }

  get config(): RouterConfig { return this.current; }
  get settings(): Settings { return this.settingsValue; }
  /** The model that delegates requests, or null when no CLI is ready. */
  get main(): MainModelInfo | null { return this.mainValue; }
  /** True when at least one CLI is installed, logged in, and has a model to run. */
  get ready(): boolean { return this.mainValue !== null; }
  get backendHealth(): BackendHealth[] { return this.health.snapshot; }
  onChange(fn: ConfigListener) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  /** Validate, persist, and apply a partial settings update. Throws a ZodError on invalid input. */
  updateSettings(input: unknown): Settings {
    const patch: SettingsPatch = SettingsPatchSchema.parse(input);
    const s = this.settingsValue;
    const next = SettingsSchema.parse({
      ...s, ...patch,
      workdir: { ...s.workdir, ...patch.workdir },
      logging: { ...s.logging, ...patch.logging },
      server: { ...s.server, ...patch.server },
    });
    this.settingsValue = this.normalize(next);
    this.store.setSetting(SETTINGS_KEY, this.settingsValue);
    this.rebuild();
    return this.settingsValue;
  }

  close() { this.listeners.clear(); }

  private normalize(s: Settings): Settings {
    return { ...s, workdir: { default: expandHome(s.workdir.default), allowedRoots: s.workdir.allowedRoots.map(expandHome) } };
  }

  private rebuild(notify = true) {
    const s = this.settingsValue;
    const health = this.health.snapshot;
    const ready = health.filter((h) => h.ready);
    const models: Record<string, ModelConfig> = {};
    for (const h of ready) {
      for (const m of h.models) models[modelAlias(h.id, m.id)] = { backend: h.id, id: m.id, notes: m.description ?? (m.label !== m.id ? m.label : undefined) };
    }

    let main: MainModelInfo | null = null;
    const want = s.mainModel;
    if (want && ready.some((h) => h.id === want.backend)) {
      // A model the user chose stays usable even if discovery did not list it (for example a custom id).
      const alias = modelAlias(want.backend, want.id);
      models[alias] ??= { backend: want.backend, id: want.id };
      main = { backend: want.backend, id: want.id, alias, source: "settings" };
    }
    if (!main) {
      const order = [...BACKEND_PREFERENCE, ...ready.map((h) => h.id).filter((id) => !BACKEND_PREFERENCE.includes(id))];
      for (const id of order) {
        const h = ready.find((r) => r.id === id);
        const pick = h?.models.find((m) => m.recommended) ?? h?.models[0];
        if (h && pick) { main = { backend: h.id, id: pick.id, alias: modelAlias(h.id, pick.id), source: "auto" }; break; }
      }
    }
    this.mainValue = main;

    // Limit routing to the models the user selected. The main model always stays so it can keep a task itself.
    if (s.allowedModels.length) {
      const wanted = new Set(s.allowedModels.filter((m) => ready.some((h) => h.id === m.backend)).map((m) => modelAlias(m.backend, m.id)));
      if (main) wanted.add(main.alias);
      for (const alias of Object.keys(models)) if (!wanted.has(alias)) delete models[alias];
      // Like the main model, a selected custom id stays usable even if discovery did not list it.
      for (const m of s.allowedModels) {
        const alias = modelAlias(m.backend, m.id);
        if (wanted.has(alias) && ready.some((h) => h.id === m.backend)) models[alias] ??= { backend: m.backend, id: m.id };
      }
    }

    this.current = {
      server: { ...s.server, cors: [], bodyLimitBytes: this.limits.bodyLimitBytes ?? 2_000_000, globalMaxConcurrency: 8 },
      workdir: s.workdir,
      defaults: { mode: s.mode, timeoutMs: s.timeoutMs },
      logging: s.logging,
      backends: Object.fromEntries(health.map((h) => [h.id, { enabled: h.ready, maxConcurrency: this.limits.maxConcurrency, queueTimeoutMs: this.limits.queueTimeoutMs }])),
      models,
      virtual_models: { auto: { profile: "auto" } },
      profiles: { auto: { default: { route: main?.alias ?? "", fallbacks: Object.keys(models).filter((a) => a !== main?.alias) } } },
    };
    if (notify) for (const l of this.listeners) { try { l(this.current); } catch { /* listener errors must not break updates */ } }
  }
}
