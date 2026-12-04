import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ClaudeCodeBackend } from "../src/backends/claudeCode.js";
import { FakeBackend } from "../src/backends/fake.js";
import type { Backend } from "../src/backends/types.js";
import { makeGateway, msg } from "./helpers.js";

let cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { await Promise.all(cleanup.map((f) => f())); cleanup = []; });
const boot = async (...a: Parameters<typeof makeGateway>) => { const t = await makeGateway(...a); cleanup.push(t.close); return t; };
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("OpenAI API", () => {
  it("non-streaming response with x_router and headers", async () => {
    const t = await boot();
    const r = await t.post(msg("hello world"));
    expect(r.status).toBe(200);
    const j: any = await r.json();
    expect(j.object).toBe("chat.completion");
    expect(j.model).toBe("auto");
    expect(j.choices[0].message.content).toContain("[fake:model-a]");
    expect(j.usage.total_tokens).toBeGreaterThan(0);
    expect(j.x_router).toMatchObject({ profile: "p", backend: "fake", model: "model-a", usage_estimated: true, fallbacks_tried: [] });
    expect(r.headers.get("x-router-decision-id")).toBe(j.x_router.decision_id);
    expect(r.headers.get("x-router-backend")).toBe("fake");
  });

  it("streams SSE chunks and ends with [DONE]", async () => {
    const t = await boot();
    const r = await t.post({ ...msg("stream me please"), stream: true });
    expect(r.headers.get("content-type")).toContain("text/event-stream");
    const body = await r.text();
    const datas = body.split("\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6));
    expect(datas.at(-1)).toBe("[DONE]");
    const chunks = datas.slice(0, -1).map((d) => JSON.parse(d));
    expect(chunks[0].choices[0].delta.role).toBe("assistant");
    expect(chunks.map((c) => c.choices[0].delta.content ?? "").join("")).toContain("stream me please");
    expect(chunks.at(-1).choices[0].finish_reason).toBe("stop");
    expect(chunks.at(-1).x_router.decision_id).toMatch(/^dec_/);
  });

  it("401 without or with a bad key; keys are hashed at rest", async () => {
    const t = await boot();
    const none = await fetch(t.g.apiUrl + "/v1/models");
    expect(none.status).toBe(401);
    const bad = await fetch(t.g.apiUrl + "/v1/models", { headers: { authorization: "Bearer sk-router-nope" } });
    expect(bad.status).toBe(401);
    expect(((await bad.json()) as any).error.code).toBe("invalid_api_key");
    const rows = t.g.store.db.prepare("SELECT * FROM api_keys").all() as any[];
    expect(JSON.stringify(rows)).not.toContain(t.secret);
  });

  it("404 unknown model, 400 bad body, /v1/models lists virtual models", async () => {
    const t = await boot();
    const r = await t.post({ model: "ghost", messages: [{ role: "user", content: "x" }] });
    expect(r.status).toBe(404);
    expect(((await r.json()) as any).error).toMatchObject({ code: "model_not_found", type: "invalid_request_error" });
    expect((await t.post({ model: "auto" })).status).toBe(400);
    const m: any = await (await fetch(t.g.apiUrl + "/v1/models", { headers: { authorization: `Bearer ${t.secret}` } })).json();
    expect(m.data.map((x: any) => x.id)).toEqual(["auto"]);
  });

  it("ignores client tools with a warning header", async () => {
    const t = await boot();
    const r = await t.post({ ...msg("hi"), tools: [{ type: "function", function: { name: "f" } }] });
    expect(r.status).toBe(200);
    expect(r.headers.get("x-router-warning")).toContain("tools are ignored");
  });

  it("returns tool activity from the backend", async () => {
    const t = await boot();
    const j: any = await (await t.post(msg("do it [[tool]]"))).json();
    expect(j.x_router.tool_activity).toEqual([{ tool: "read_file", summary: "read README.md (fake) " .trim() }]);
  });

  it("X-Route-Model override bypasses rules but must be configured", async () => {
    const t = await boot();
    const ok: any = await (await t.post(msg("x"), { "x-route-model": "b" })).json();
    expect(ok.x_router.model).toBe("model-b");
    expect((await t.post(msg("x"), { "x-route-model": "gpt-unknown" })).status).toBe(400);
    const pm: any = await (await t.post({ model: "fake/model-b", messages: [{ role: "user", content: "x" }] })).json();
    expect(pm.x_router.model).toBe("model-b");
  });

  it("rejects images when the backend cannot take them", async () => {
    const be = new Map<string, Backend>([["fake", Object.assign(new FakeBackend(), { supportsImages: false })]]);
    const t = await boot(undefined, be);
    const r = await t.post({ model: "auto", messages: [{ role: "user", content: [{ type: "text", text: "see" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }] }] });
    expect(r.status).toBe(400);
    expect(((await r.json()) as any).error.code).toBe("unsupported_content");
  });
});

describe("safety", () => {
  it("rejects X-Workdir outside the allowlist", async () => {
    const t = await boot();
    const r = await t.post(msg("x"), { "x-workdir": "/etc" });
    expect(r.status).toBe(403);
    expect(((await r.json()) as any).error.code).toBe("workdir_outside_allowlist");
  });
  it("accepts a subdirectory of an allowed root", async () => {
    const t = await boot();
    const sub = path.join(t.work, "sub"); fs.mkdirSync(sub);
    expect((await t.post(msg("x"), { "x-workdir": sub })).status).toBe(200);
  });
  it("edit mode needs a permitted key", async () => {
    const t = await boot();
    const r = await t.post(msg("x"), { "x-mode": "edit" });
    expect(r.status).toBe(403);
    expect(((await r.json()) as any).error.code).toBe("edit_not_permitted");
    const { secret } = t.g.store.createKey({ name: "editor", canEdit: true });
    const ok = await fetch(t.g.apiUrl + "/v1/chat/completions", { method: "POST", headers: { authorization: `Bearer ${secret}`, "content-type": "application/json", "x-mode": "edit" }, body: JSON.stringify(msg("x")) });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as any).choices[0].message.content).toContain("(edit)");
  });
  it("per-key rate limit and profile allowlist", async () => {
    const t = await boot();
    const lim = t.g.store.createKey({ name: "lim", rateLimitPerMin: 1 }).secret;
    const go = () => fetch(t.g.apiUrl + "/v1/chat/completions", { method: "POST", headers: { authorization: `Bearer ${lim}`, "content-type": "application/json" }, body: JSON.stringify(msg("x")) });
    expect((await go()).status).toBe(200);
    expect((await go()).status).toBe(429);
    const nop = t.g.store.createKey({ name: "nop", allowedProfiles: ["other"] }).secret;
    const r = await fetch(t.g.apiUrl + "/v1/chat/completions", { method: "POST", headers: { authorization: `Bearer ${nop}`, "content-type": "application/json" }, body: JSON.stringify(msg("x")) });
    expect(r.status).toBe(403);
  });
});

describe("execution", () => {
  it("falls back before output and reports it", async () => {
    // model a crashes once via failMode, b succeeds: use two fake backends
    const flaky = new FakeBackend({ failMode: "crash" });
    const good = new FakeBackend();
    const be = new Map<string, Backend>([["fake", flaky], ["codex", Object.assign(good, { id: "codex" })]]);
    const t = await boot((c) => { c.backends.codex = { enabled: true }; c.models.b.backend = "codex"; }, be);
    const j: any = await (await t.post(msg("hello"))).json();
    expect(j.x_router.model).toBe("model-b");
    expect(j.x_router.backend).toBe("codex");
    expect(j.x_router.fallbacks_tried[0].model).toBe("a");
    expect(j.x_router.fallbacks_tried[0].error).toContain("crash");
  });

  it("502 when every candidate fails; decision is recorded", async () => {
    const t = await boot();
    const r = await t.post(msg("go [[fail]]"));
    expect(r.status).toBe(502);
    expect(((await r.json()) as any).error.code).toBe("backend_error");
    const list = t.g.store.listDecisions().items;
    expect(list[0]).toMatchObject({ status: "error", backend: "fake" });
    expect(t.g.store.getDecision(list[0]!.id)?.details.fallbacksTried).toHaveLength(2);
  });

  it("504 on backend timeout", async () => {
    const t = await boot((c) => { c.defaults.timeoutMs = 1000; c.profiles.p.default.fallbacks = []; });
    const r = await t.post(msg("x [[hang]]"));
    expect(r.status).toBe(504);
  });

  it("429 when concurrency is exhausted and nothing else can serve", async () => {
    const t = await boot((c) => { c.backends.fake.maxConcurrency = 1; c.profiles.p.default.fallbacks = []; });
    const slow = t.post(msg("hold [[slow]]"));
    await sleep(80);
    const r = await t.post(msg("second"));
    expect(r.status).toBe(429);
    expect(((await r.json()) as any).error.code).toBe("concurrency_limit_exceeded");
    expect((await slow).status).toBe(200);
  });

  it("does not switch models after streaming started", async () => {
    // First model emits text, then fails: error must surface, no fallback.
    class Mid extends FakeBackend { async *run(): AsyncIterable<any> { yield { type: "text_delta", text: "partial" }; yield { type: "error", kind: "crash", message: "died mid-stream" }; } }
    const be = new Map<string, Backend>([["fake", new Mid()]]);
    const t = await boot(undefined, be);
    const r = await t.post({ ...msg("x"), stream: true });
    const body = await r.text();
    expect(body).toContain("partial");
    expect(body).toContain("died mid-stream");
    expect(body).toContain("[DONE]");
    const d = t.g.store.listDecisions().items[0]!;
    expect(d.status).toBe("error");
    expect((t.g.store.getDecision(d.id)!.details.fallbacksTried as any[]).map((x) => x.model)).toEqual(["a"]);
  });
});

describe("real process handling (stand-in claude CLI)", () => {
  const cli = path.join(import.meta.dirname, "fixtures/fake-claude.mjs");
  it.each([
    { name: "advertised default", legacy: false, extraArgs: undefined, expected: ["--safe-mode"] },
    { name: "older CLI default", legacy: true, extraArgs: undefined, expected: [] },
    { name: "explicit opt-out", legacy: false, extraArgs: [], expected: [] },
    { name: "explicit override", legacy: false, extraArgs: ["--disable-slash-commands"], expected: ["--disable-slash-commands"] },
  ])("uses the $name through the gateway", async ({ legacy, extraArgs, expected }) => {
    const t = await boot((c) => {
      let command = cli;
      if (legacy) {
        command = path.join(c.workdir.default, "legacy-claude.mjs");
        const source = fs.readFileSync(cli, "utf8").replace("--safe-mode  Start without customizations", "--old-option");
        fs.writeFileSync(command, source, { mode: 0o700 });
      }
      c.backends["claude-code"] = { enabled: true, command, extraArgs };
      c.models.a.backend = "claude-code";
    });
    expect((await t.post(msg("ping"))).status).toBe(200);
    const argv = JSON.parse(fs.readFileSync(path.join(t.work, "child-args.json"), "utf8")) as string[];
    const guarded = ["--permission-mode", "plan", "--disallowedTools", "Edit,Write,NotebookEdit,Bash", "--no-session-persistence"];
    expect(argv.slice(argv.indexOf("--permission-mode"))).toEqual([...guarded, ...expected]);
    expect(argv).not.toContain("--bare");
  });
  const mk = async () => {
    const be = new Map<string, Backend>([["claude-code", new ClaudeCodeBackend(cli)]]);
    return boot((c) => { c.backends["claude-code"] = { enabled: true, maxConcurrency: 2, queueTimeoutMs: 0 }; c.models.a.backend = "claude-code"; c.profiles.p.default.fallbacks = []; }, be);
  };
  it("runs the adapter end to end", async () => {
    const t = await mk();
    const j: any = await (await t.post(msg("ping"))).json();
    expect(j.choices[0].message.content).toBe("real:ping");
    expect(j.usage).toMatchObject({ prompt_tokens: 3, completion_tokens: 4 });
    expect(j.x_router.usage_estimated).toBe(false);
  });
  it("client abort mid-stream kills the CLI process", async () => {
    const t = await mk();
    const ac = new AbortController();
    const r = await fetch(t.g.apiUrl + "/v1/chat/completions", { method: "POST", signal: ac.signal, headers: { authorization: `Bearer ${t.secret}`, "content-type": "application/json" }, body: JSON.stringify({ ...msg("SLOW please"), stream: true }) });
    const reader = r.body!.getReader();
    await reader.read();
    const pidFile = path.join(t.work, "child.pid");
    for (let i = 0; i < 50 && !fs.existsSync(pidFile); i++) await sleep(50);
    const pid = Number(fs.readFileSync(pidFile, "utf8"));
    expect(alive(pid)).toBe(true);
    ac.abort();
    for (let i = 0; i < 60 && alive(pid); i++) await sleep(100);
    expect(alive(pid)).toBe(false);
    await sleep(100);
    expect(t.g.gw.active.size).toBe(0);
  });
  it("admin cancel kills the process", async () => {
    const t = await mk();
    const p = t.post(msg("SLOW cancel me"));
    const pidFile = path.join(t.work, "child.pid");
    for (let i = 0; i < 60 && !fs.existsSync(pidFile); i++) await sleep(50);
    const pid = Number(fs.readFileSync(pidFile, "utf8"));
    const active: any[] = await (await t.admin("/requests/active")).json() as any[];
    expect((await t.admin(`/requests/${active[0].id}/cancel`, { method: "POST" })).status).toBe(200);
    await p.catch(() => {});
    for (let i = 0; i < 60 && alive(pid); i++) await sleep(100);
    expect(alive(pid)).toBe(false);
  });
  it("timeout kills the process and returns 504", async () => {
    const t = await boot((c) => { c.defaults.timeoutMs = 1000; c.backends["claude-code"] = { enabled: true, maxConcurrency: 2, queueTimeoutMs: 0 }; c.models.a.backend = "claude-code"; c.profiles.p.default.fallbacks = []; },
      new Map<string, Backend>([["claude-code", new ClaudeCodeBackend(cli)]]));
    const r = await t.post(msg("SLOW timeout"));
    expect(r.status).toBe(504);
    const pid = Number(fs.readFileSync(path.join(t.work, "child.pid"), "utf8"));
    for (let i = 0; i < 40 && alive(pid); i++) await sleep(100);
    expect(alive(pid)).toBe(false);
  });
  it("crash maps to 502 with stderr", async () => {
    const t = await mk();
    const r = await t.post(msg("CRASH"));
    expect(r.status).toBe(502);
    expect(((await r.json()) as any).error.message).toContain("boom");
  });
  it("isAvailable reports version / missing", async () => {
    expect(await new ClaudeCodeBackend(cli).isAvailable()).toMatchObject({ ok: true, version: "9.9.9 (fake claude)" });
    expect((await new ClaudeCodeBackend("/nonexistent/claude").isAvailable()).ok).toBe(false);
  });
});

describe("ops endpoints", () => {
  it("healthz, readyz, metrics", async () => {
    const t = await boot();
    expect((await fetch(t.g.apiUrl + "/healthz")).status).toBe(200);
    expect((await fetch(t.g.apiUrl + "/readyz")).status).toBe(200);
    await t.post(msg("x"));
    const m = await (await fetch(t.g.apiUrl + "/metrics")).text();
    expect(m).toContain('router_requests_total{backend="fake",model="a",status="ok"} 1');
    expect(m).toContain("router_request_duration_seconds_bucket");
  });
  it("readyz fails with no available backend", async () => {
    const t = await boot((c) => { c.backends.fake.enabled = false; });
    expect((await fetch(t.g.apiUrl + "/readyz")).status).toBe(503);
  });
});
