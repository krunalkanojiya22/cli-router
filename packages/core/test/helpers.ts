import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import YAML from "yaml";
import { startGateway, type RunningGateway } from "../src/index.js";
import type { Backend } from "../src/backends/types.js";

export const ADMIN = "test-admin-token";

export function baseConfig(workRoot: string, patch: (c: any) => void = () => {}) {
  const c: any = {
    server: { cors: ["http://localhost:5173"] },
    workdir: { default: workRoot, allowedRoots: [workRoot] },
    defaults: { mode: "readonly", timeoutMs: 5000 },
    backends: { fake: { enabled: true, maxConcurrency: 2, queueTimeoutMs: 0 }, "claude-code": { enabled: false }, codex: { enabled: false } },
    models: { a: { backend: "fake", id: "model-a" }, b: { backend: "fake", id: "model-b" } },
    virtual_models: { auto: { profile: "p" } },
    profiles: { p: { default: { route: "a", fallbacks: ["b"] }, rules: [] } },
  };
  patch(c);
  return c;
}

export async function makeGateway(patch?: (c: any) => void, backends?: Map<string, Backend>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "router-test-"));
  const work = fs.realpathSync(fs.mkdirSync(path.join(dir, "work"), { recursive: true })!);
  const cfgPath = path.join(dir, "router.yaml");
  fs.writeFileSync(cfgPath, YAML.stringify(baseConfig(work, patch)));
  const g = await startGateway({ configPath: cfgPath, dataDir: path.join(dir, "data"), adminToken: ADMIN, listen: { host: "127.0.0.1", port: 0, adminPort: 0 }, backends, watchConfig: false });
  const { secret } = g.store.createKey({ name: "t", canEdit: false });
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    fetch(g.apiUrl + "/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${secret}`, ...headers }, body: JSON.stringify(body) });
  const admin = (p: string, init: RequestInit = {}) =>
    fetch(g.adminUrl + "/admin/api" + p, { ...init, headers: { authorization: `Bearer ${ADMIN}`, "content-type": "application/json", ...(init.headers as object) } });
  return { g, dir, work, cfgPath, secret, post, admin, close: () => g.stop() } as { g: RunningGateway; dir: string; work: string; cfgPath: string; secret: string; post: typeof post; admin: typeof admin; close: () => Promise<void> };
}
export const msg = (content: string) => ({ model: "auto", messages: [{ role: "user", content }] });
