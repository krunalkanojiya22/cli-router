import fs from "node:fs";
import path from "node:path";
import { createPatch } from "diff";
import type { ConfigIssue, RouterConfig } from "@agent-router/schema";
import { loadConfigFile, parseConfig } from "./load.js";
import type { Store } from "../store/db.js";

export type ConfigListener = (cfg: RouterConfig) => void;

/** Owns the live config: hot reload with atomic swap, write-back, history. */
export class ConfigManager {
  private current: RouterConfig;
  private raw: string;
  lastError: ConfigIssue[] | null = null;
  private listeners = new Set<ConfigListener>();
  private watcher?: fs.FSWatcher;
  private debounce?: NodeJS.Timeout;
  private selfWriteUntil = 0;

  constructor(readonly file: string, private store: Store) {
    const r = loadConfigFile(file);
    if (!r.ok) throw new ConfigError(r.issues);
    this.current = r.config;
    this.raw = r.raw;
  }

  get config(): RouterConfig { return this.current; }
  get rawYaml(): string { return this.raw; }
  onChange(fn: ConfigListener) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  watch() {
    if (this.watcher) return;
    // Watch the directory: editors often replace the file (rename) which breaks a file-level watch.
    const dir = path.dirname(this.file), base = path.basename(this.file);
    this.watcher = fs.watch(dir, (_e, name) => {
      if (name !== base) return;
      clearTimeout(this.debounce);
      this.debounce = setTimeout(() => this.reloadFromDisk("file-edit"), 150);
    });
  }
  close() { this.watcher?.close(); clearTimeout(this.debounce); this.watcher = undefined; }

  reloadFromDisk(source = "reload"): { ok: boolean; issues?: ConfigIssue[] } {
    if (Date.now() < this.selfWriteUntil) return { ok: true };
    let raw: string;
    try { raw = fs.readFileSync(this.file, "utf8"); } catch { return { ok: false, issues: [{ file: this.file, path: "(file)", message: "cannot read" }] }; }
    if (raw === this.raw) return { ok: true };
    const r = parseConfig(raw, this.file);
    if (!r.ok) { this.lastError = r.issues; return { ok: false, issues: r.issues }; } // keep old config
    this.history(source, this.raw, raw);
    this.swap(r.config, raw);
    return { ok: true };
  }

  validate(yamlText: string) { return parseConfig(yamlText, this.file); }

  /** Validate then atomically write (tmp + rename) and swap. */
  save(yamlText: string, source = "dashboard"): { ok: true } | { ok: false; issues: ConfigIssue[] } {
    const r = parseConfig(yamlText, this.file);
    if (!r.ok) return { ok: false, issues: r.issues };
    if (yamlText !== this.raw) this.history(source, this.raw, yamlText);
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, yamlText, { mode: 0o600 });
    this.selfWriteUntil = Date.now() + 400;
    fs.renameSync(tmp, this.file);
    this.swap(r.config, yamlText);
    return { ok: true };
  }

  revert(historyId: number) {
    const h = this.store.getHistory(historyId);
    if (!h) return { ok: false as const, issues: [{ path: "(history)", message: `no history entry ${historyId}` }] };
    return this.save(h.yaml, `revert:${historyId}`);
  }

  private history(source: string, before: string, after: string) {
    // Snapshot of the *previous* config is what revert restores, so store `before` as yaml.
    this.store.addHistory(source, before, createPatch(path.basename(this.file), before, after, "before", "after"));
  }
  private swap(cfg: RouterConfig, raw: string) {
    this.current = cfg; this.raw = raw; this.lastError = null;
    for (const l of this.listeners) { try { l(cfg); } catch { /* listener errors must not break reload */ } }
  }
}

export class ConfigError extends Error {
  constructor(readonly issues: ConfigIssue[]) {
    super("Invalid config:\n" + issues.map((i) => `  ${i.file ?? ""} ${i.path}: ${i.message}`).join("\n"));
  }
}
