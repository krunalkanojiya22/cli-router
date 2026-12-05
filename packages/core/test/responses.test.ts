import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startGateway } from "../src/gateway.js";
import { FakeBackend } from "../src/backends/fake.js";
import type { Backend, BackendEvent, BackendRequest } from "../src/backends/types.js";
import { ADMIN, makeGateway, msg } from "./helpers.js";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
async function boot(...args: Parameters<typeof makeGateway>) {
  const t = await makeGateway(...args);
  cleanup.push(t.close);
  return t;
}

const post = (url: string, secret: string, body: object, headers: Record<string, string> = {}, signal?: AbortSignal) =>
  fetch(url, {
    method: "POST", signal, headers: { authorization: `Bearer ${secret}`, "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
const input = (text: string) => ({ model: "auto", input: text });
const sessionHeader = (id = randomUUID()) => ({ "X-Session-Id": id });

/** Records task runs. Routing questions to the main model are kept apart and answered with `choice`. */
class RecordingBackend extends FakeBackend {
  requests: BackendRequest[] = [];
  planner: BackendRequest[] = [];
  /** Alias the main model names when asked where to route. Unset = an unusable reply, so the main model keeps the task. */
  choice?: string;
  override run(req: BackendRequest, signal: AbortSignal): AsyncIterable<BackendEvent> {
    if (!req.routeOnly) {
      this.requests.push(req);
      return super.run(req, signal);
    }
    this.planner.push(req);
    const text = this.choice ? JSON.stringify({ model: this.choice }) : "no choice";
    return (async function* () { yield { type: "final", text } as BackendEvent; })();
  }
}

const catalog = (...ids: string[]) => async () => ids.map((id) => ({ id, label: id }));

describe("main model delegation", () => {
  it("lets the main model choose, ignores unknown choices, and sends the task to the chosen model", async () => {
    const calls: BackendRequest[] = [];
    let choice = "fake:model-b";
    const backend: Backend = {
      id: "fake", supportsImages: false, isAvailable: async () => ({ ok: true }), listModels: catalog("model-a", "model-b"),
      async *run(req): AsyncIterable<BackendEvent> {
        calls.push(req);
        if (req.routeOnly) {
          yield { type: "usage", promptTokens: 100, completionTokens: 8, costUsd: 0.01, estimated: false };
          yield { type: "final", text: JSON.stringify({ model: choice }) };
        } else {
          yield { type: "usage", promptTokens: 10, completionTokens: 2, costUsd: 0.02, estimated: false };
          yield { type: "final", text: req.model, sessionId: req.sessionId ?? randomUUID() };
        }
      },
    };
    const t = await boot({ backends: new Map([["fake", backend]]) });
    const headers = sessionHeader();
    const first = await t.post(msg("first task"), headers);
    expect(first.status).toBe(200);
    const decision = first.headers.get("x-router-decision-id")!;
    expect(t.g.store.getDecision(decision)?.details).toMatchObject({ plannerUsage: { promptTokens: 100 }, reason: "Main model delegated to fake:model-b" });
    // The recorded cost is the run plus the main model's routing call.
    expect(t.g.store.getDecision(decision)?.costUsd).toBeCloseTo(0.03, 6);
    expect(calls[0]).toMatchObject({ routeOnly: true, model: "model-a", mode: "readonly" });
    expect(calls[0]!.sessionId).toBeUndefined();
    expect(calls[0]!.workdir).not.toBe(t.work);
    expect(calls[1]).toMatchObject({ model: "model-b", workdir: t.work });

    choice = "fake:not-a-model";
    const second = await t.post(msg("follow-up"), headers);
    expect(second.status).toBe(200);
    expect(calls[2]!.prompt).toContain("first task");
    expect(calls[2]!.prompt).not.toContain("not-a-model\"}");
    expect(calls[3]!.prompt).toContain("Agent Router handoff");
    expect(calls[3]!.model).toBe("model-a");

    expect((await t.post(msg("explicit choice"), { "X-Route-Model": "model-b" })).status).toBe(200);
    expect(calls[4]).toMatchObject({ model: "model-b" });
    expect(calls).toHaveLength(5);
  });

  it("skips the routing call when there is only one candidate", async () => {
    const fake = new RecordingBackend({ models: ["model-a"] });
    const t = await boot({ backends: new Map([["fake", fake]]) });
    expect((await t.post(msg("only one model"))).status).toBe(200);
    expect(fake.planner).toHaveLength(0);
    expect(fake.requests).toHaveLength(1);
  });

  it("limits routing and overrides to the selected models, and always keeps the main model", async () => {
    const fake = new RecordingBackend({ models: ["model-a", "model-b", "model-c"] });
    const t = await boot({ backends: new Map([["fake", fake]]), settings: { allowedModels: [{ backend: "fake", id: "model-c" }] } });
    expect((await t.post(msg("hello"))).status).toBe(200);
    const prompt = fake.planner[0]!.prompt;
    expect(prompt).toContain('"fake:model-a"'); // the main model is always allowed
    expect(prompt).toContain('"fake:model-c"');
    expect(prompt).not.toContain('"fake:model-b"');
    expect((await t.post(msg("x"), { "X-Route-Model": "model-b" })).status).toBe(400);
    expect((await t.post(msg("x"), { "X-Route-Model": "model-c" })).status).toBe(200);
    t.g.cfg.updateSettings({ allowedModels: [] });
    expect((await t.post(msg("x"), { "X-Route-Model": "model-b" })).status).toBe(200);
  });

  it("passes the client's effort to the CLI and makes the main model prefer speed when asked", async () => {
    const fake = new RecordingBackend({ models: ["model-a", "model-b"] });
    const t = await boot({ backends: new Map([["fake", fake]]) });
    const efforts = () => fake.requests.map((r) => r.effort);
    expect((await t.post({ ...msg("one"), reasoning_effort: "high" })).status).toBe(200);
    expect((await post(t.g.apiUrl + "/v1/responses", t.secret, { ...input("two"), reasoning: { effort: "Low" } })).status).toBe(200);
    expect((await t.post({ ...msg("three"), reasoning_effort: "low" }, { "X-Route-Effort": "max" })).status).toBe(200); // header wins
    expect((await t.post({ ...msg("four"), reasoning_effort: "turbo" })).status).toBe(200); // unknown values are ignored
    expect(efforts()).toEqual(["high", "low", "max", undefined]);
    expect(fake.requests.map((r) => r.speed)).toEqual(["standard", "standard", "standard", "standard"]); // standard unless asked

    expect(fake.planner.every((p) => !p.prompt.includes("The client asked for fast mode"))).toBe(true);
    const fast = await t.post({ ...msg("quick one"), speed: "fast" });
    expect(t.g.store.getDecision(fast.headers.get("x-router-decision-id")!)?.details).toMatchObject({ speed: "fast" });
    await t.post({ ...msg("tier"), service_tier: "priority" });
    await t.post(msg("header"), { "X-Route-Speed": "fast" });
    const asked = fake.planner.filter((p) => p.prompt.includes("The client asked for fast mode"));
    expect(asked).toHaveLength(3);
    expect(asked[0]!.prompt).toContain('"speed":"fast"');
    expect(fake.requests.filter((r) => r.speed === "fast")).toHaveLength(3);
  });

  it("makes no routing call when only the main model is selected", async () => {
    const fake = new RecordingBackend({ models: ["model-a", "model-b"] });
    const t = await boot({ backends: new Map([["fake", fake]]), settings: { allowedModels: [{ backend: "fake", id: "model-a" }] } });
    expect((await t.post(msg("only the main model"))).status).toBe(200);
    expect(fake.planner).toHaveLength(0);
    expect(fake.requests[0]).toMatchObject({ model: "model-a" });
  });

  it("offers the main model every ready model with its description, and a main model that cannot take images steps aside", async () => {
    const fake = new RecordingBackend();
    const t = await boot({ backends: new Map([["fake", fake]]) });
    await t.post(msg("hello"));
    const prompt = fake.planner[0]!.prompt;
    expect(prompt).toContain('"fake:model-a"');
    expect(prompt).toContain('"fake:model-b"');
    const noImages = Object.assign(new RecordingBackend({ models: ["m1", "m2"] }), { supportsImages: false });
    const u = await boot({ backends: new Map([["fake", noImages]]) });
    const r = await u.post({ model: "auto", messages: [{ role: "user", content: [{ type: "text", text: "see" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }] }] });
    expect(r.status).toBe(400);
  });
});

describe("Responses API", () => {
  it("normalizes instructions and text parts and returns a response object", async () => {
    const fake = new RecordingBackend();
    const t = await boot({ backends: new Map([["fake", fake]]) });
    const r = await post(t.g.apiUrl + "/v1/responses", t.secret, {
      model: "auto", instructions: "Be brief.",
      input: [{ role: "user", content: [{ type: "input_text", text: "Hello" }] }],
      metadata: { source: "test" }, store: false,
    });
    expect(r.status).toBe(200);
    expect(fake.requests[0]?.prompt).toBe("<instructions>\nBe brief.\n</instructions>\n\nHello");
    const body = await r.json();
    expect(body).toMatchObject({
      id: expect.stringMatching(/^resp_/), object: "response", status: "completed", model: "auto",
      output: [{ id: expect.stringMatching(/^msg_/), type: "message", role: "assistant", status: "completed",
        content: [{ type: "output_text", text: expect.stringContaining("Hello"), annotations: [] }] }],
      usage: { input_tokens: expect.any(Number), output_tokens: expect.any(Number), total_tokens: expect.any(Number) },
      metadata: { source: "test" }, x_router: { backend: "fake", decision_id: r.headers.get("x-router-decision-id") },
    });
  });

  it("streams named events with consistent IDs, sequence numbers, and text", async () => {
    const t = await boot();
    const r = await post(t.g.apiUrl + "/v1/responses", t.secret, { ...input("hello stream"), stream: true }, sessionHeader());
    expect(r.headers.get("content-type")).toContain("text/event-stream");
    const frames = (await r.text()).trim().split("\n\n").map((frame) => {
      const lines = frame.split("\n");
      const event = lines.find((line) => line.startsWith("event: "))?.slice(7);
      const data = JSON.parse(lines.find((line) => line.startsWith("data: "))!.slice(6));
      expect(event).toBe(data.type);
      return data;
    });
    expect(frames.map((f) => f.sequence_number)).toEqual(frames.map((_, i) => i));
    expect(frames.slice(0, 4).map((f) => f.type)).toEqual([
      "response.created", "response.in_progress", "response.output_item.added", "response.content_part.added",
    ]);
    expect(frames.slice(-4).map((f) => f.type)).toEqual([
      "response.output_text.done", "response.content_part.done", "response.output_item.done", "response.completed",
    ]);
    const final = frames.at(-1).response;
    const deltas = frames.filter((f) => f.type === "response.output_text.delta");
    expect(deltas.every((f) => f.item_id === final.output[0].id)).toBe(true);
    expect(deltas.map((f) => f.delta).join("")).toBe(final.output[0].content[0].text);
    expect(final.id).toBe(frames[0].response.id);
    expect(final.x_router.session_id).toBe(r.headers.get("x-session-id"));
  });

  it("reuses key checks, workdir authorization, and body limits", async () => {
    const t = await boot({ limits: { bodyLimitBytes: 1024 } });
    const url = t.g.apiUrl + "/v1/responses";
    expect((await post(url, "nope", input("hello"))).status).toBe(401);
    expect((await post(url, t.secret, input("hello"), { "X-Mode": "edit" })).status).toBe(403);
    expect((await post(url, t.secret, input("hello"), { "X-Workdir": t.dir })).status).toBe(403);
    expect((await post(url, t.secret, { model: "auto", input: [{ role: "user", content: [{ type: "input_image", image_url: "image.png" }] }] })).status).toBe(400);
    expect((await post(url, t.secret, { ...input("hello"), previous_response_id: "resp_old" })).status).toBe(400);
    // Agent clients send these on every call. They are accepted and ignored, never stored.
    const lenient = await post(url, t.secret, {
      ...input("hello"), store: true, reasoning: { effort: "low" }, service_tier: "priority",
      tools: [{ type: "function", name: "read_file", parameters: { type: "object", properties: {} } }], tool_choice: { type: "function", name: "read_file" },
    });
    expect(lenient.status).toBe(200);
    expect(lenient.headers.get("x-router-warning")).toMatch(/client tools are ignored/);
    expect(await lenient.json()).toMatchObject({ store: false, tools: [], tool_choice: "none" });
    expect((await post(url, t.secret, input("x".repeat(1024)))).status).toBe(413);
    const earlyFailure = await post(url, t.secret, { ...input("[[fail]]"), stream: true });
    expect(earlyFailure.status).toBe(502);
    expect(await earlyFailure.json()).toMatchObject({ error: { code: "backend_error" } });
  });

  it("ends a failed stream with response.failed and does not save an unfinished session", async () => {
    const fake: Backend = {
      id: "fake", supportsImages: false, isAvailable: async () => ({ ok: true }), listModels: catalog("model-a"),
      async *run() {
        yield { type: "text_delta", text: "partial" };
        yield { type: "error", kind: "crash", message: "backend stopped" };
      },
    };
    const t = await boot({ backends: new Map([["fake", fake]]) });
    const r = await post(t.g.apiUrl + "/v1/responses", t.secret, { ...input("hello"), stream: true }, sessionHeader());
    expect(r.status).toBe(200);
    const stream = await r.text();
    expect(stream).toContain("event: response.failed");
    expect(stream).toContain('"status":"failed"');
    expect(stream).not.toContain("response.completed");
    expect(t.g.store.db.prepare("SELECT count(*) AS count FROM sessions").get()).toEqual({ count: 0 });
  });
});

describe("X-Session-Id", () => {
  const restart = async (t: Awaited<ReturnType<typeof makeGateway>>, backends: Map<string, Backend>) => {
    await t.close();
    const gateway = await startGateway({
      dataDir: path.join(t.dir, "data"), adminToken: ADMIN, listen: { host: "127.0.0.1", port: 0, adminPort: 0 }, backends,
      healthIntervalMs: 0, limits: { queueTimeoutMs: 0 }, defaults: { workdir: { default: t.work, allowedRoots: [t.work] }, timeoutMs: 5000 },
    });
    cleanup.push(gateway.stop);
    return gateway;
  };

  it("resumes across a gateway restart and across endpoints on the original workdir", async () => {
    const fake = new RecordingBackend({ models: ["model-a"] }), backends = new Map([["fake", fake]]);
    const t = await makeGateway({ backends });
    const subdir = path.join(t.work, "subdir");
    fs.mkdirSync(subdir);
    const headers = sessionHeader();
    const first = await t.post(msg("first"), { ...headers, "X-Workdir": subdir });
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ x_router: { session_id: headers["X-Session-Id"] } });

    const gateway = await restart(t, backends);
    const resumed = await post(gateway.apiUrl + "/v1/responses", t.secret, {
      model: "auto",
      instructions: "Be brief",
      input: [{ role: "user", content: "old turn" }, { role: "assistant", content: "old answer" }, { role: "user", content: "again" }],
    }, headers);
    expect(resumed.status).toBe(200);
    expect(await resumed.json()).toMatchObject({ x_router: { model: "model-a", session_id: headers["X-Session-Id"] } });
    expect(fake.requests[0]).toMatchObject({ persistSession: true, sessionId: undefined });
    expect(fake.requests[1]).toMatchObject({
      persistSession: true, sessionId: expect.stringMatching(/^[\da-f-]{36}$/), workdir: subdir,
      model: "model-a", prompt: "<instructions>\nBe brief\n</instructions>\n\nagain",
    });
    expect(fake.requests[1]!.sessionId).not.toBe(headers["X-Session-Id"]);
    expect((await post(gateway.apiUrl + "/v1/responses", t.secret, { model: "auto", input: "x" }, { ...headers, "X-Workdir": t.work })).status).toBe(400);
  });

  it("pins a session to its original model when the caller named one explicitly", async () => {
    const fake = new RecordingBackend();
    const t = await boot({ backends: new Map([["fake", fake]]) });
    const headers = sessionHeader();
    expect((await t.post({ model: "fake/model-a", messages: [{ role: "user", content: "pinned" }] }, headers)).status).toBe(200);
    expect((await t.post({ model: "fake/model-a", messages: [{ role: "user", content: "pinned again" }] }, headers)).status).toBe(200);
    expect(fake.requests[1]?.model).toBe("model-a");
    expect((await t.post({ model: "fake/model-a", messages: [{ role: "user", content: "other" }] }, { ...headers, "X-Route-Model": "model-b" })).status).toBe(400);
  });

  it("carries conversation and tool activity across backends after a restart, then resumes the new backend", async () => {
    const primary = new RecordingBackend({ models: ["model-a"] }), economy = new RecordingBackend({ models: ["model-b"] });
    const backends = new Map([["codex", primary], ["claude-code", economy]]);
    const t = await makeGateway({ backends, settings: { mainModel: { backend: "codex", id: "model-a" } } });
    const headers = sessionHeader();
    const first = await t.post(msg("Fix the Juniper login bug [[tool]]"), headers);
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ x_router: { backend: "codex", model: "model-a" } });

    const gateway = await restart(t, backends);
    expect(gateway.cfg.main).toMatchObject({ backend: "codex", id: "model-a", source: "settings" });
    const url = gateway.apiUrl + "/v1/responses";
    primary.choice = "claude-code:model-b";
    const switched = await post(url, t.secret, input("Write release notes for the bug."), headers);
    expect(switched.status).toBe(200);
    const body = await switched.json() as { x_router: { decision_id: string } };
    expect(body).toMatchObject({ x_router: { backend: "claude-code", model: "model-b" } });
    expect(gateway.store.getDecision(body.x_router.decision_id)?.details).toMatchObject({ memory: "handoff" });
    expect(economy.requests[0]).toMatchObject({ model: "model-b", sessionId: undefined, persistSession: true });
    expect(economy.requests[0]!.prompt).toContain("Fix the Juniper login bug");
    expect(economy.requests[0]!.prompt).toContain("read README.md (fake)");
    expect(economy.requests[0]!.prompt).toContain("User: Write release notes for the bug.");

    const followUp = await post(url, t.secret, input("Make it shorter."), headers);
    expect(followUp.status).toBe(200);
    expect(economy.requests[1]).toMatchObject({ model: "model-b", sessionId: expect.any(String), prompt: "Make it shorter." });
    primary.choice = "codex:model-a";
    expect((await post(url, t.secret, input("Refactor the authentication module."), headers)).status).toBe(200);
    expect(primary.requests[1]).toMatchObject({ sessionId: undefined });
    expect(primary.requests[1]!.prompt).toContain("Make it shorter.");
    expect(primary.requests[1]!.prompt).toContain("Juniper login");

    const other = gateway.store.createKey({ name: "different" }).secret;
    primary.choice = "claude-code:model-b";
    expect((await post(url, other, input("Write a blog post."), headers)).status).toBe(200);
    expect(economy.requests[2]).toMatchObject({ sessionId: undefined, prompt: "Write a blog post." });
  });

  it("rebuilds from committed memory after a native turn fails", async () => {
    const fake = new RecordingBackend({ models: ["model-a"] });
    const t = await boot({ backends: new Map([["fake", fake]]) });
    const headers = sessionHeader();
    expect((await t.post(msg("Remember Juniper."), headers)).status).toBe(200);
    expect((await t.post(msg("Uncommitted [[fail]]"), headers)).status).toBe(502);
    expect(fake.requests[1]?.sessionId).toEqual(expect.any(String));
    expect((await t.post(msg("What did I ask you to remember?"), headers)).status).toBe(200);
    expect(fake.requests[2]?.sessionId).toBeUndefined();
    expect(fake.requests[2]?.prompt).toContain("Remember Juniper.");
    expect(fake.requests[2]?.prompt).not.toContain("Uncommitted");
  });

  it("keeps sessions key-scoped, rejects malformed IDs, and leaves chat user metadata ephemeral", async () => {
    const fake = new RecordingBackend();
    const t = await boot({ backends: new Map([["fake", fake]]) });
    const headers = sessionHeader(), id = headers["X-Session-Id"];
    expect((await t.post({ ...msg("metadata"), user: id })).status).toBe(200);
    expect(fake.requests[0]?.persistSession).toBe(false);
    expect((await t.post(msg("bad id"), { "X-Session-Id": "-".repeat(36) })).status).toBe(400);
    expect((await t.post(msg("first"), headers)).status).toBe(200);
    const other = t.g.store.createKey({ name: "t" }).secret;
    expect((await t.post(msg("different key"), { ...headers, authorization: `Bearer ${other}` })).status).toBe(200);
    expect(fake.requests[2]?.sessionId).toBeUndefined();
    expect(t.g.store.db.prepare("SELECT count(*) AS count FROM sessions WHERE id=?").get(id)).toEqual({ count: 2 });
  });

  it("rejects overlapping turns and releases the session after disconnect", async () => {
    const t = await boot({ models: ["model-a"] });
    const headers = sessionHeader(), url = t.g.apiUrl + "/v1/responses", ac = new AbortController();
    const first = post(url, t.secret, { ...input("[[slow]]"), stream: true }, headers, ac.signal);
    const aborted = expect(first).rejects.toMatchObject({ name: "AbortError" });
    await expect.poll(() => t.g.gw.active.size, { interval: 10 }).toBe(1);
    expect((await t.post(msg("overlap"), headers)).status).toBe(409);
    ac.abort();
    await aborted;
    await expect.poll(() => t.g.gw.active.size, { interval: 10 }).toBe(0);
    expect((await t.post(msg("retry"), headers)).status).toBe(200);
  });
});
