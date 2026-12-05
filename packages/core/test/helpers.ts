import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Settings, SettingsPatch } from "@agent-router/schema";
import { startGateway, type RunningGateway } from "../src/index.js";
import { FakeBackend } from "../src/backends/fake.js";
import type { Backend } from "../src/backends/types.js";

export const ADMIN = "test-admin-token";

export interface BootOptions {
  /** Backends to expose. Default: one fake backend advertising `models`. */
  backends?: Map<string, Backend>;
  /** Model ids the default fake backend advertises. Use a single id to skip main-model delegation. */
  models?: string[];
  /** First-run defaults (before any saved setting). */
  defaults?: Partial<Settings>;
  /** Applied through the settings API right after start. */
  settings?: SettingsPatch;
  /** Start with LAN access on: the API binds to all interfaces, the admin API stays on loopback. */
  lan?: boolean;
  limits?: { maxConcurrency?: number; queueTimeoutMs?: number; bodyLimitBytes?: number };
  /** Called with the temp work directory before the gateway starts. */
  prepare?: (work: string) => void;
}

export async function makeGateway(o: BootOptions = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "router-test-"));
  const work = fs.realpathSync(fs.mkdirSync(path.join(dir, "work"), { recursive: true })!);
  o.prepare?.(work);
  const backends = o.backends ?? new Map<string, Backend>([["fake", new FakeBackend({ models: o.models })]]);
  const g = await startGateway({
    dataDir: path.join(dir, "data"), adminToken: ADMIN, listen: { host: o.lan ? undefined : "127.0.0.1", port: 0, adminPort: 0 }, backends,
    adminExtraOrigins: ["http://localhost:5173"], healthIntervalMs: 0, limits: { maxConcurrency: 2, queueTimeoutMs: 0, ...o.limits },
    defaults: { workdir: { default: work, allowedRoots: [work] }, timeoutMs: 5000, ...(o.lan ? { server: { lan: true } as Settings["server"] } : {}), ...o.defaults },
  });
  if (o.settings) g.cfg.updateSettings(o.settings);
  const { secret } = g.store.createKey({ name: "t", canEdit: false });
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    fetch(g.apiUrl + "/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${secret}`, ...headers }, body: JSON.stringify(body) });
  const admin = (p: string, init: RequestInit = {}) =>
    fetch(g.adminUrl + "/admin/api" + p, { ...init, headers: { authorization: `Bearer ${ADMIN}`, "content-type": "application/json", ...(init.headers as object) } });
  return { g, dir, work, secret, post, admin, close: () => g.stop() } as { g: RunningGateway; dir: string; work: string; secret: string; post: typeof post; admin: typeof admin; close: () => Promise<void> };
}
export const msg = (content: string) => ({ model: "auto", messages: [{ role: "user", content }] });
