import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import OpenAI from "openai";
import { afterEach, describe, expect, it } from "vitest";
import { ClaudeCodeBackend } from "../src/backends/claudeCode.js";
import { CodexBackend } from "../src/backends/codex.js";
import { FakeBackend } from "../src/backends/fake.js";
import type { Backend } from "../src/backends/types.js";
import { startGateway } from "../src/index.js";
import { lanAddresses } from "../src/runtime/network.js";
import { makeGateway, msg } from "./helpers.js";

let cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { await Promise.all(cleanup.map((f) => f())); cleanup = []; });
const boot = async (...a: Parameters<typeof makeGateway>) => { const t = await makeGateway(...a); cleanup.push(t.close); return t; };

describe("admin API", () => {
  it("requires the admin token (separate from API keys)", async () => {
    const t = await boot();
    expect((await fetch(t.g.adminUrl + "/admin/api/overview")).status).toBe(401);
    expect((await fetch(t.g.adminUrl + "/admin/api/overview", { headers: { authorization: `Bearer ${t.secret}` } })).status).toBe(401);
    expect((await t.admin("/overview")).status).toBe(200);
  });
  it("reports whether each CLI is installed and logged in, with fix hints and discovered models", async () => {
    const cli = path.join(import.meta.dirname, "fixtures", "fake-claude.mjs");
    const t = await boot({ backends: new Map<string, Backend>([["claude-code", new ClaudeCodeBackend(cli)], ["codex", new CodexBackend("/nonexistent/codex")]]) });
    expect((await fetch(t.g.adminUrl + "/admin/api/health")).status).toBe(401);
    const h: any = await (await t.admin("/health")).json();
    expect(h.ready).toBe(true);
    expect(h.main).toMatchObject({ backend: "claude-code", id: "fixture-claude", source: "auto" });
    const claude = h.backends.find((b: any) => b.id === "claude-code"), codex = h.backends.find((b: any) => b.id === "codex");
    expect(claude).toMatchObject({ installed: true, loggedIn: true, ready: true, version: "9.9.9 (fake claude)", models: [{ id: "fixture-claude", label: "Fixture Claude" }] });
    expect(codex).toMatchObject({ installed: false, ready: false, models: [] });
    expect(codex.hint).toContain("npm install -g @openai/codex");

    process.env.CLAUDE_FAKE_LOGGED_OUT = "1";
    try {
      const out: any = await (await t.admin("/health/refresh", { method: "POST" })).json();
      expect(out.ready).toBe(false);
      expect(out.backends.find((b: any) => b.id === "claude-code")).toMatchObject({ installed: true, loggedIn: false, ready: false, hint: "Run `claude auth login` in a terminal." });
    } finally { delete process.env.CLAUDE_FAKE_LOGGED_OUT; }
    expect(((await (await t.post(msg("x"))).json()) as any).error.code).toBe("no_backend_ready");
    expect((await t.admin("/health/refresh", { method: "POST" })).status).toBe(200);
    expect(((await (await t.admin("/health")).json()) as any).ready).toBe(true);
  });
  it("discovers Codex models through its app server", async () => {
    const catalog = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "catalog-")), "codex");
    fs.copyFileSync(path.join(import.meta.dirname, "fixtures", "fake-model-catalog.mjs"), catalog);
    fs.chmodSync(catalog, 0o700);
    const t = await boot({ backends: new Map<string, Backend>([["codex", new CodexBackend(catalog)]]) });
    const h: any = await (await t.admin("/health")).json();
    expect(h.backends[0].models).toEqual([
      { id: "fixture-codex", label: "Fixture Codex", recommended: true },
      { id: "fixture-codex-2", label: "fixture-codex-2", description: "Fast and affordable for easier tasks.", economy: true },
    ]);
  });
  it("CORS only for configured origins", async () => {
    const t = await boot();
    const ok = await fetch(t.g.adminUrl + "/admin/api/overview", { method: "OPTIONS", headers: { origin: "http://localhost:5173", "access-control-request-method": "GET" } });
    expect(ok.headers.get("access-control-allow-origin")).toBe("http://localhost:5173");
    const bad = await fetch(t.g.adminUrl + "/admin/api/overview", { method: "OPTIONS", headers: { origin: "http://evil.example", "access-control-request-method": "GET" } });
    expect(bad.headers.get("access-control-allow-origin")).toBeNull();
  });
  it("simulate returns the route without running a backend", async () => {
    const t = await boot();
    const r: any = await (await t.admin("/routing/simulate", { method: "POST", body: JSON.stringify({ virtual_model: "auto", messages: [{ role: "user", content: "hello" }] }) })).json();
    expect(r.route.model).toBe("fake:model-a");
    expect(r.route.reason).toContain("main model");
    expect(t.g.store.listDecisions().items).toHaveLength(0);
  });
  it("keys: secret shown once, revoke blocks use", async () => {
    const t = await boot();
    const c: any = await (await t.admin("/keys", { method: "POST", body: JSON.stringify({ name: "ci", rateLimitPerMin: 5 }) })).json();
    expect(c.secret).toMatch(/^sk-router-/);
    const list: any[] = await (await t.admin("/keys")).json() as any[];
    expect(JSON.stringify(list)).not.toContain(c.secret);
    const use = (s: string) => fetch(t.g.apiUrl + "/v1/models", { headers: { authorization: `Bearer ${s}` } });
    expect((await use(c.secret)).status).toBe(200);
    expect((await t.admin(`/keys/${c.key.id}`, { method: "DELETE" })).status).toBe(200);
    expect((await use(c.secret)).status).toBe(401);
  });
  it("decisions: filter, search, detail", async () => {
    const t = await boot();
    await t.post(msg("needle in haystack")); await t.post(msg("something else [[fail]]"));
    const all: any = await (await t.admin("/decisions")).json();
    expect(all.items).toHaveLength(2);
    const err: any = await (await t.admin("/decisions?status=error")).json();
    expect(err.items).toHaveLength(1);
    const q: any = await (await t.admin("/decisions?q=needle")).json();
    expect(q.items).toHaveLength(1);
    const det: any = await (await t.admin(`/decisions/${q.items[0].id}`)).json();
    expect(det.details.evaluations).toBeDefined();
    expect(det.details.promptPreview).toContain("needle");
  });
  it("pages through decisions that share a timestamp without dropping rows", async () => {
    const t = await boot();
    await t.post(msg("seed"));
    const decision = t.g.store.listDecisions().items[0]!;
    for (const id of ["dec_c", "dec_b", "dec_a"]) t.g.store.upsertDecision({ ...decision, id });
    t.g.store.upsertDecision({ ...decision, id: "dec_older", createdAt: decision.createdAt - 1 });
    const page = async (cursor?: string) => {
      const params = new URLSearchParams({ limit: "2" });
      if (cursor) params.set("cursor", cursor);
      return await (await t.admin(`/decisions?${params}`)).json() as { items: { id: string }[]; nextCursor: string | null };
    };
    const first = await page();
    const second = await page(first.nextCursor!);
    const last = await page(second.nextCursor!);
    expect([...first.items, ...second.items, ...last.items].map(({ id }) => id)).toEqual([
      ...[decision.id, "dec_c", "dec_b", "dec_a"].sort().reverse(), "dec_older",
    ]);
    expect(last.nextCursor).toBeNull();
    expect((await page(String(decision.createdAt))).items.map(({ id }) => id)).toEqual(["dec_older"]);
  });
  it("decision redaction toggle hides prompt/response", async () => {
    const t = await boot({ settings: { logging: { redactPrompts: true, redactResponses: true } } });
    await t.post(msg("secret stuff"));
    const d = t.g.store.getDecision(t.g.store.listDecisions().items[0]!.id)!;
    expect(JSON.stringify(d.details)).not.toContain("secret stuff");
  });
  it("settings: validate, save, and the main model takes effect immediately", async () => {
    const t = await boot();
    const cur: any = await (await t.admin("/settings")).json();
    expect(cur.main).toMatchObject({ id: "model-a", source: "auto" });
    expect(cur.settings.mainModel).toBeNull();
    const put = (body: unknown) => t.admin("/settings", { method: "PUT", body: JSON.stringify(body) });
    expect((await put({ mode: "bogus" })).status).toBe(400);
    expect((await put({ unknownField: 1 })).status).toBe(400);
    const saved: any = await (await put({ mainModel: { backend: "fake", id: "model-b" } })).json();
    expect(saved.main).toMatchObject({ id: "model-b", source: "settings" });
    expect(((await (await t.post(msg("x"))).json()) as any).x_router.model).toBe("model-b");
    expect(t.g.store.getSetting<any>("settings").mainModel).toEqual({ backend: "fake", id: "model-b" });
    // Partial nested updates keep sibling fields.
    const nested: any = await (await put({ logging: { redactPrompts: true } })).json();
    expect(nested.settings.logging).toMatchObject({ redactPrompts: true, retentionDays: 30 });
  });
  it("a chosen main model that is not in the CLI's catalog still works (custom id)", async () => {
    const t = await boot({ settings: { mainModel: { backend: "fake", id: "custom-model" } } });
    expect(((await (await t.post(msg("x"))).json()) as any).x_router.model).toBe("custom-model");
  });
  it("falls back to an automatic main model when the chosen backend is not ready", async () => {
    const backends = new Map<string, Backend>([["fake", new FakeBackend({ loggedIn: false })], ["codex", Object.assign(new FakeBackend({ models: ["m1"] }), { id: "codex" })]]);
    const t = await boot({ backends, settings: { mainModel: { backend: "fake", id: "model-a" } } });
    expect(t.g.cfg.main).toMatchObject({ backend: "codex", id: "m1", source: "auto" });
    expect(((await (await t.post(msg("x"))).json()) as any).x_router.backend).toBe("codex");
  });
  it("settings survive a restart", async () => {
    const t = await boot({ settings: { mainModel: { backend: "fake", id: "model-b" }, mode: "readonly" } });
    const store = t.g.store.db.name;
    await t.g.stop();
    const again = await startGateway({
      dataDir: path.dirname(store), adminToken: "x", listen: { host: "127.0.0.1", port: 0, adminPort: 0 }, healthIntervalMs: 0,
      backends: new Map<string, Backend>([["fake", new FakeBackend()]]), defaults: { workdir: { default: t.work, allowedRoots: [t.work] } },
    });
    cleanup.push(() => again.stop());
    expect(again.cfg.main).toMatchObject({ id: "model-b", source: "settings" });
  });
  it("playground streams routed → text → done", async () => {
    const t = await boot();
    const r = await t.admin("/playground/run", { method: "POST", body: JSON.stringify({ virtual_model: "auto", messages: [{ role: "user", content: "hey" }] }) });
    const body = await r.text();
    expect(body).toMatch(/event: routed[\s\S]*event: text[\s\S]*event: done/);
    const dry: any = await (await t.admin("/playground/run", { method: "POST", body: JSON.stringify({ virtual_model: "auto", dry_run: true, messages: [{ role: "user", content: "hey" }] }) })).json();
    expect(dry.dryRun).toBe(true);
  });
  it("overview aggregates and /events streams lifecycle", async () => {
    const t = await boot();
    const ev = await t.admin("/events");
    const reader = ev.body!.getReader();
    await t.post(msg("hi"));
    let seen = ""; const dec = new TextDecoder();
    for (let i = 0; i < 20 && !seen.includes("event: finished"); i++) { const { value } = await reader.read(); seen += dec.decode(value); }
    await reader.cancel();
    for (const k of ["queued", "routed", "started", "streaming", "finished"]) expect(seen).toContain(`event: ${k}`);
    const o: any = await (await t.admin("/overview")).json();
    expect(o.requests24h).toBe(1); expect(o.byBackend.fake).toBe(1); expect(o.successRate).toBe(1);
  });
});

describe("OpenAI SDK contract", () => {
  it("chat.completions create + stream + models.list + error mapping", async () => {
    const t = await boot();
    const client = new OpenAI({ baseURL: t.g.apiUrl + "/v1", apiKey: t.secret, maxRetries: 0 });
    const models = await client.models.list();
    expect(models.data[0]!.id).toBe("auto");
    const res = await client.chat.completions.create({ model: "auto", messages: [{ role: "system", content: "s" }, { role: "user", content: "sdk hello" }] });
    expect(res.choices[0]!.message.content).toContain("sdk hello");
    expect(res.usage!.total_tokens).toBeGreaterThan(0);
    const stream = await client.chat.completions.create({ model: "auto", stream: true, messages: [{ role: "user", content: "sdk stream" }] });
    let acc = ""; for await (const c of stream) acc += c.choices[0]?.delta?.content ?? "";
    expect(acc).toContain("sdk stream");
    await expect(client.chat.completions.create({ model: "nope", messages: [{ role: "user", content: "x" }] })).rejects.toMatchObject({ status: 404, code: "model_not_found" });
    await expect(new OpenAI({ baseURL: t.g.apiUrl + "/v1", apiKey: "bad", maxRetries: 0 }).models.list()).rejects.toMatchObject({ status: 401 });
  });
});

describe("network access", () => {
  it("stays on loopback by default and reports a restart is needed after the setting changes", async () => {
    const t = await boot();
    const before: any = await (await t.admin("/network")).json();
    expect(before).toMatchObject({ exposed: false, pendingRestart: false, addresses: [] });
    expect((await t.admin("/settings", { method: "PUT", body: JSON.stringify({ server: { lan: true } }) })).status).toBe(200);
    const after: any = await (await t.admin("/network")).json();
    expect(after).toMatchObject({ exposed: false, pendingRestart: true });
    expect((await t.admin("/settings", { method: "PUT", body: JSON.stringify({ server: { host: "0.0.0.0" } }) })).status).toBe(400); // host is not patchable
  });

  it("opens only the API port to the network when LAN access is on", async () => {
    const t = await boot({ lan: true });
    const info: any = await (await t.admin("/network")).json();
    expect(info).toMatchObject({ exposed: true, pendingRestart: false });
    expect(info.port).toBe(Number(new URL(t.g.apiUrl).port));
    const address = lanAddresses()[0];
    if (!address) return; // no network interface in this environment
    expect((await fetch(`http://${address}:${info.port}/healthz`)).status).toBe(200);
    const adminPort = new URL(t.g.adminUrl).port;
    await expect(fetch(`http://${address}:${adminPort}/admin/api/health`, { signal: AbortSignal.timeout(2000) })).rejects.toThrow();
  });
});
