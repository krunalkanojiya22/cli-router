import fs from "node:fs";
import path from "node:path";
import OpenAI from "openai";
import { afterEach, describe, expect, it } from "vitest";
import { makeGateway, msg } from "./helpers.js";

let cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { await Promise.all(cleanup.map((f) => f())); cleanup = []; });
const boot = async (...a: Parameters<typeof makeGateway>) => { const t = await makeGateway(...a); cleanup.push(t.close); return t; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("admin API", () => {
  it("requires the admin token (separate from API keys)", async () => {
    const t = await boot();
    expect((await fetch(t.g.adminUrl + "/admin/api/overview")).status).toBe(401);
    expect((await fetch(t.g.adminUrl + "/admin/api/overview", { headers: { authorization: `Bearer ${t.secret}` } })).status).toBe(401);
    expect((await t.admin("/overview")).status).toBe(200);
  });
  it("lists available CLI models via the admin API even for disabled backends", async () => {
    const t = await boot((c) => {
      const command = path.join(c.workdir.default, "catalog.mjs");
      fs.copyFileSync(path.join(import.meta.dirname, "fixtures", "fake-model-catalog.mjs"), command);
      fs.chmodSync(command, 0o700);
      c.backends["claude-code"].command = command;
      c.backends.codex.command = command;
    });
    for (const [backend, models] of [
      ["claude-code", [{ id: "fixture-claude", label: "Fixture Claude" }]],
      ["codex", [{ id: "fixture-codex", label: "Fixture Codex", recommended: true }, { id: "fixture-codex-2", label: "fixture-codex-2", description: "Fast and affordable for easier tasks.", economy: true }]],
    ] as const) {
      const url = `/backends/${backend}/models`;
      expect((await fetch(t.g.adminUrl + "/admin/api" + url)).status).toBe(401);
      const result = await t.admin(url);
      expect(result.status).toBe(200);
      expect(await result.json()).toEqual({ models });
    }
    expect((await t.admin("/backends/fake/models")).status).toBe(404);
  });
  it("CORS only for configured origins", async () => {
    const t = await boot();
    const ok = await fetch(t.g.adminUrl + "/admin/api/overview", { method: "OPTIONS", headers: { origin: "http://localhost:5173", "access-control-request-method": "GET" } });
    expect(ok.headers.get("access-control-allow-origin")).toBe("http://localhost:5173");
    const bad = await fetch(t.g.adminUrl + "/admin/api/overview", { method: "OPTIONS", headers: { origin: "http://evil.example", "access-control-request-method": "GET" } });
    expect(bad.headers.get("access-control-allow-origin")).toBeNull();
  });
  it("simulate returns evaluations and route without running a backend", async () => {
    const t = await boot((c) => { c.profiles.p.rules = [{ name: "qa", when: { type: ["review"] }, route: "b" }]; });
    const r: any = await (await t.admin("/routing/simulate", { method: "POST", body: JSON.stringify({ virtual_model: "auto", messages: [{ role: "user", content: "hello" }] }) })).json();
    expect(r.evaluations[0]).toMatchObject({ name: "qa", matched: false });
    expect(r.route.model).toBe("a");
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
    const t = await boot((c) => { c.logging = { redactPrompts: true, redactResponses: true }; });
    await t.post(msg("secret stuff"));
    const d = t.g.store.getDecision(t.g.store.listDecisions().items[0]!.id)!;
    expect(JSON.stringify(d.details)).not.toContain("secret stuff");
  });
  it("config: validate, save writes file + history, revert", async () => {
    const t = await boot();
    const cur: any = await (await t.admin("/config")).json();
    const bad = await t.admin("/config/validate", { method: "POST", body: JSON.stringify({ yaml: cur.raw.replace("route: a", "route: ghost") }) });
    const bj: any = await bad.json();
    expect(bj.ok).toBe(false); expect(bj.issues[0].path).toBe("profiles.p.default.route");
    expect((await t.admin("/config", { method: "PUT", body: JSON.stringify({ yaml: cur.raw.replace("route: a", "route: ghost") }) })).status).toBe(400);
    const edited = cur.raw.replace("route: a", "route: b");
    expect((await t.admin("/config", { method: "PUT", body: JSON.stringify({ yaml: edited }) })).status).toBe(200);
    expect(fs.readFileSync(t.cfgPath, "utf8")).toBe(edited);
    expect(((await (await t.post(msg("x"))).json()) as any).x_router.model).toBe("model-b");
    const hist: any[] = await (await t.admin("/config/history")).json() as any[];
    expect(hist[0].diff).toContain("-");
    expect((await t.admin(`/config/history/${hist[0].id}/revert`, { method: "POST" })).status).toBe(200);
    expect(((await (await t.post(msg("x"))).json()) as any).x_router.model).toBe("model-a");
  });
  it("model CRUD edits yaml and validates references", async () => {
    const t = await boot();
    expect((await t.admin("/models/c", { method: "PUT", body: JSON.stringify({ backend: "fake", id: "model-c" }) })).status).toBe(200);
    expect(fs.readFileSync(t.cfgPath, "utf8")).toContain("model-c");
    const del = await t.admin("/models/a", { method: "DELETE" });
    expect(del.status).toBe(400); // still referenced by profile p
    expect(((await del.json()) as any).issues[0].message).toContain("not defined");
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

describe("hot reload", () => {
  it("applies valid edits and keeps the old config on invalid ones", async () => {
    const t = await boot();
    t.g.cfg.watch();
    const orig = fs.readFileSync(t.cfgPath, "utf8");
    fs.writeFileSync(t.cfgPath, orig.replace("route: a", "route: b"));
    for (let i = 0; i < 30 && t.g.cfg.config.profiles.p!.default.route !== "b"; i++) await sleep(100);
    expect(t.g.cfg.config.profiles.p!.default.route).toBe("b");
    fs.writeFileSync(t.cfgPath, orig.replace("route: a", "route: nope"));
    for (let i = 0; i < 20 && !t.g.cfg.lastError; i++) await sleep(100);
    expect(t.g.cfg.lastError?.[0]?.path).toBe("profiles.p.default.route");
    expect(t.g.cfg.config.profiles.p!.default.route).toBe("b");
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
