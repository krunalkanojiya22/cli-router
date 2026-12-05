import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { classify, extractFeatures, flattenMessages, resolveWorkdir, WorkdirError, route, parseClaudeLine, parseCodexLine, buildClaudeArgs, buildCodexArgs, parseEffort, parseSpeed } from "../src/index.js";
import { SettingsPatchSchema, SettingsSchema, type RouterConfig } from "@agent-router/schema";
import { Pool, QueueTimeoutError } from "../src/runtime/pool.js";

const user = (t: string) => [{ role: "user" as const, content: t }];
const backend = { enabled: true, maxConcurrency: 3, queueTimeoutMs: 30_000 };
/** Two Claude Code models and one Codex model, with `claude-code:m1` as the main model. */
const cfgOf = (): RouterConfig => ({
  server: { host: "127.0.0.1", lan: false, port: 0, adminPort: 0, cors: [], bodyLimitBytes: 1_000_000, globalMaxConcurrency: 8 },
  workdir: { default: "/tmp", allowedRoots: ["/tmp"] },
  defaults: { mode: "readonly", timeoutMs: 5000 },
  logging: { retentionDays: 30, redactPrompts: false, redactResponses: false },
  backends: { "claude-code": backend, codex: backend },
  models: {
    "claude-code:m1": { backend: "claude-code", id: "m1", notes: "strongest" },
    "claude-code:m2": { backend: "claude-code", id: "m2", notes: "fast and cheap" },
    "codex:m3": { backend: "codex", id: "m3" },
  },
  virtual_models: { auto: { profile: "auto" } },
  profiles: { auto: { default: { route: "claude-code:m1", fallbacks: ["claude-code:m2", "codex:m3"] } } },
});

describe("feature extraction", () => {
  it("detects fences, stack traces, paths, diffs", () => {
    const { features } = extractFeatures(user("Fix this:\n```js\nx()\n```\nTypeError\n    at foo (/a/b.js:1:2)\nsee src/app/main.ts\n@@ -1,2 +1,2 @@"), { mode: "readonly" });
    expect(features.codeFences).toBe(1);
    expect(features.stackTraces).toBe(1);
    expect(features.filePaths).toBeGreaterThanOrEqual(1);
    expect(features.diffMarkers).toBe(1);
  });
  it("counts images from content parts", () => {
    const { features } = extractFeatures([{ role: "user", content: [{ type: "text", text: "hi" }, { type: "image_url", image_url: { url: "x" } }] }], { mode: "readonly" });
    expect(features.images).toBe(1);
  });
});

describe("classifier", () => {
  const c = (t: string) => { const { features, lastUser } = extractFeatures(user(t), { mode: "readonly" }); return classify(features, lastUser); };
  it("flags stack traces as debug", () => expect(c("it crashes\nTraceback (most recent call last)\n  File \"a.py\", line 3").type).toBe("debug"));
  it("trivial short question", () => expect(c("what is a monad?").complexity).toBe("trivial"));
  it("low confidence when nothing matches", () => expect(c("hello there").confidence).toBeLessThan(0.6));
  it("refactor across files is hard", () => {
    const r = c("refactor the auth module across the codebase: src/a/x.ts src/b/y.ts src/c/z.ts src/d/w.ts");
    expect(["refactor", "agentic-multifile"]).toContain(r.type);
    expect(r.complexity).toBe("hard");
  });
});

describe("main model delegation", () => {
  const ask = (reply: string | null, extra: Partial<Parameters<typeof route>[0]> = {}) => {
    const prompts: { alias: string; prompt: string }[] = [];
    const run = route({
      config: cfgOf(), model: "auto", messages: user("write a haiku"), mode: "readonly", ...extra,
      mainModelPlanner: async (alias, prompt) => { prompts.push({ alias, prompt }); return reply; },
    });
    return { run, prompts };
  };
  it("asks the main model, naming every candidate, and runs the model it picks", async () => {
    const { run, prompts } = ask('{"model":"claude-code:m2"}');
    const s = await run;
    expect(s.route).toMatchObject({ model: "claude-code:m2", backend: "claude-code", modelId: "m2", fallbacks: ["claude-code:m1"], overridden: false });
    expect(s.route.reason).toBe("Main model delegated to claude-code:m2");
    expect(s.llmClassifierUsed).toBe(true);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]!.alias).toBe("claude-code:m1");
    for (const alias of ["claude-code:m1", "claude-code:m2", "codex:m3"]) expect(prompts[0]!.prompt).toContain(`"alias":"${alias}"`);
    expect(prompts[0]!.prompt).toContain("fast and cheap");
  });
  it("keeps the main model when it keeps the task or answers badly", async () => {
    expect((await ask('{"model":"claude-code:m1"}').run).route.reason).toBe("Main model kept the task");
    for (const reply of ["not json", '{"model":"made-up"}', null]) {
      const s = await ask(reply).run;
      expect(s.route.model).toBe("claude-code:m1");
      expect(s.route.reason).toContain("Using the main model");
    }
  });
  it("falls back to a model on another backend when the main model's own backend fails", async () => {
    const s = await ask('{"model":"claude-code:m1"}').run;
    expect(s.route.fallbacks).toEqual(["codex:m3"]);
  });
  it("does not ask when only one model is eligible, or for a preview", async () => {
    const config = cfgOf();
    config.backends.codex = { ...backend, enabled: false };
    config.profiles.auto!.default.fallbacks = ["codex:m3"];
    let calls = 0;
    const s = await route({ config, model: "auto", messages: user("x"), mode: "readonly", mainModelPlanner: async () => { calls++; return null; } });
    expect(s.route.model).toBe("claude-code:m1");
    expect(s.route.reason).toBe("Only one eligible model");
    expect(calls).toBe(0);
    expect((await route({ config: cfgOf(), model: "auto", messages: user("x"), mode: "readonly" })).route.reason).toContain("Preview uses the main model");
  });
  it("skips models on backends that are not ready and models that cannot take images", async () => {
    const config = cfgOf();
    config.backends.codex = { ...backend, enabled: false };
    const picked = await route({ config, model: "auto", messages: user("x"), mode: "readonly", mainModelPlanner: async () => '{"model":"codex:m3"}' });
    expect(picked.route.model).toBe("claude-code:m1");
    const s = await route({
      config: cfgOf(), model: "auto", messages: [{ role: "user", content: [{ type: "text", text: "see" }, { type: "image_url", image_url: { url: "x" } }] }], mode: "readonly",
      canRouteTo: (id) => id === "codex", mainModelPlanner: async () => { throw new Error("main cannot take images, so it must not be asked"); },
    });
    expect(s.route).toMatchObject({ model: "codex:m3", reason: "Main model unavailable for this request. Using an eligible alternative." });
  });
  it("hands the previous model and conversation context to the main model", async () => {
    const { run, prompts } = ask('{"model":"claude-code:m2"}', { previousModel: "claude-code:m2", plannerContext: () => "earlier turn" });
    await run;
    expect(prompts[0]!.prompt).toContain('"previousModel":"claude-code:m2"');
    expect(prompts[0]!.prompt).toContain("earlier turn");
  });
  it("labels the task with the local classifier without calling any model", async () => {
    const s = await route({ config: cfgOf(), model: "auto", messages: user("what is a monad?"), mode: "readonly" });
    expect(s.classification).toMatchObject({ type: "qa", complexity: "trivial" });
    expect(s.evaluations).toEqual([]);
  });
});

describe("overrides", () => {
  it("provider/model form", async () => {
    const s = await route({ config: cfgOf(), model: "codex/m3", messages: user("x"), mode: "readonly" });
    expect(s.route.model).toBe("codex:m3"); expect(s.route.overridden).toBe(true);
  });
  it("accepts a model id or alias, with or without a backend", async () => {
    const run = (o: { backend?: string; model?: string }) => route({ config: cfgOf(), model: "auto", messages: user("x"), mode: "readonly", overrides: o }).then((s) => s.route.model);
    expect(await run({ model: "m2" })).toBe("claude-code:m2");
    expect(await run({ model: "codex:m3" })).toBe("codex:m3");
    expect(await run({ backend: "codex" })).toBe("codex:m3");
  });
  it("rejects models that were not discovered", async () => {
    await expect(route({ config: cfgOf(), model: "auto", messages: user("x"), mode: "readonly", overrides: { model: "gpt-nope" } })).rejects.toThrow(/not an available model/);
  });
  it("pins a resumed session to its model", async () => {
    const s = await route({ config: cfgOf(), model: "auto", messages: user("x"), mode: "readonly", sessionModel: "codex:m3" });
    expect(s.route).toMatchObject({ model: "codex:m3", fallbacks: [], reason: "session resume → codex:m3" });
  });
  it("unknown virtual model", async () => {
    await expect(route({ config: cfgOf(), model: "nope", messages: user("x"), mode: "readonly" })).rejects.toThrow(/does not exist/);
  });
});

describe("settings validation", () => {
  const base = { workdir: { default: "/tmp" } };
  it("fills defaults: no main model, read-only, standard ports", () => {
    expect(SettingsSchema.parse(base)).toMatchObject({
      mainModel: null, mode: "readonly", timeoutMs: 600_000,
      server: { host: "127.0.0.1", port: 8787, adminPort: 8788 }, logging: { retentionDays: 30, redactPrompts: false, redactResponses: false },
    });
  });
  it("rejects bad values", () => {
    expect(SettingsSchema.safeParse({ ...base, mode: "root" }).success).toBe(false);
    expect(SettingsSchema.safeParse({ ...base, mainModel: { backend: "codex", id: "" } }).success).toBe(false);
    expect(SettingsSchema.safeParse({ ...base, timeoutMs: 5 }).success).toBe(false);
  });
  it("patches are strict and partial", () => {
    expect(SettingsPatchSchema.parse({ workdir: { allowedRoots: ["/a"] } })).toEqual({ workdir: { allowedRoots: ["/a"] } });
    expect(SettingsPatchSchema.safeParse({ server: { port: 1 } }).success).toBe(false);
    expect(SettingsPatchSchema.safeParse({ mainModel: null }).success).toBe(true);
  });
});

describe("workdir safety", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wd-")));
  const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wd-out-")));
  fs.mkdirSync(path.join(root, "proj"));
  fs.symlinkSync(outside, path.join(root, "escape"));
  const run = (p?: string) => resolveWorkdir(p, root, [root]);
  it("default and subdir ok", () => { expect(run()).toBe(root); expect(run(path.join(root, "proj"))).toBe(path.join(root, "proj")); });
  it("rejects .. traversal", () => expect(() => run(path.join(root, "proj", "..", "..", path.basename(outside)))).toThrow(WorkdirError));
  it("rejects symlink escape", () => expect(() => run(path.join(root, "escape"))).toThrow(/outside the allowed roots/));
  it("rejects relative and NUL", () => { expect(() => run("proj")).toThrow(WorkdirError); expect(() => run(root + "\0/x")).toThrow(WorkdirError); });
  it("rejects missing dirs", () => expect(() => run(path.join(root, "nope"))).toThrow(/does not exist/));
  it("a sibling with a shared prefix is outside", () => {
    const sib = root + "-evil"; fs.mkdirSync(sib);
    expect(() => run(sib)).toThrow(/outside/);
  });
});

describe("message flattening", () => {
  it("single user message is verbatim", () => expect(flattenMessages(user("hi"))).toBe("hi"));
  it("system becomes instructions", () => expect(flattenMessages([{ role: "system", content: "be brief" }, { role: "user", content: "hi" }])).toBe("<instructions>\nbe brief\n</instructions>\n\nhi"));
  it("history becomes a transcript", () => {
    const out = flattenMessages([{ role: "user", content: "a" }, { role: "assistant", content: "b" }, { role: "user", content: "c" }]);
    expect(out).toContain("<conversation>\nUser: a\n\nAssistant: b\n\nUser: c\n</conversation>");
    expect(out).toContain("Respond to the final User message");
  });
  it("handles content-part arrays and skips empties", () =>
    expect(flattenMessages([{ role: "user", content: [{ type: "text", text: "x" }, { type: "text", text: "y" }] }, { role: "assistant", content: "" }])).toBe("x\ny"));
});

describe("adapter flags", () => {
  const req = { messages: [], prompt: "p", model: "m1", workdir: "/w", mode: "readonly" as const, timeoutMs: 1, env: {} };
  it("claude readonly: plan + deny edit tools, prompt not in args", () => {
    const a = buildClaudeArgs(req);
    expect(a).toEqual(expect.arrayContaining(["-p", "--output-format", "stream-json", "--model", "m1", "--permission-mode", "plan"]));
    expect(a.join(" ")).toContain("--disallowedTools Edit,Write");
    expect(a).not.toContain("p");
  });
  it("extraArgs are appended (claude) / placed before stdin marker (codex)", () => {
    expect(buildClaudeArgs(req, ["--disable-slash-commands"]).at(-1)).toBe("--disable-slash-commands");
    const c = buildCodexArgs(req, ["--ignore-user-config"]);
    expect(c.slice(-2)).toEqual(["--ignore-user-config", "-"]);
  });
  it("claude edit", () => expect(buildClaudeArgs({ ...req, mode: "edit" })).toEqual(expect.arrayContaining(["--permission-mode", "acceptEdits"])));
  it("codex sandbox follows mode", () => {
    expect(buildCodexArgs(req)).toEqual(expect.arrayContaining(["-s", "read-only", "-C", "/w", "-m", "m1", "--json"]));
    expect(buildCodexArgs({ ...req, mode: "edit" })).toEqual(expect.arrayContaining(["-s", "workspace-write"]));
  });
  it("persists only opted-in sessions and passes the backend ID to the native resume command", () => {
    const sessionId = "11111111-2222-3333-4444-555555555555";
    expect(buildClaudeArgs(req)).toContain("--no-session-persistence");
    expect(buildCodexArgs(req)).toContain("--ephemeral");
    const start = { ...req, persistSession: true };
    expect(buildClaudeArgs(start)).not.toContain("--no-session-persistence");
    expect(buildCodexArgs(start)).not.toContain("--ephemeral");
    expect(buildClaudeArgs({ ...start, sessionId }).slice(-2)).toEqual(["--resume", sessionId]);
    const resume = buildCodexArgs({ ...start, sessionId }, ["--ignore-user-config"]);
    expect(resume.slice(-4)).toEqual(["--ignore-user-config", "resume", sessionId, "-"]);
    expect(resume.indexOf("read-only")).toBeLessThan(resume.indexOf("resume"));
  });
});

describe("recorded CLI fixtures", () => {
  const lines = (f: string) => fs.readFileSync(path.join(import.meta.dirname, "fixtures", f), "utf8").split("\n").filter(Boolean);
  it("claude stream-json -> text, usage, final", () => {
    const st = { sawText: false, seenTools: new Set<string>() };
    const evs = lines("claude-hello.jsonl").flatMap((l) => parseClaudeLine(l, st));
    const text = evs.filter((e) => e.type === "text_delta").map((e: any) => e.text).join("");
    expect(text).toBe("Hello, nice day!");
    expect(evs.find((e) => e.type === "usage")).toMatchObject({ estimated: false });
    expect(evs.filter((e) => e.type === "final")).toHaveLength(1);
  });
  it("codex jsonl -> text, usage, final", () => {
    const st = { text: "" } as { threadId?: string; text: string };
    const evs = lines("codex-hello.jsonl").flatMap((l) => parseCodexLine(l, st));
    expect(evs.filter((e) => e.type === "text_delta").map((e: any) => e.text).join("")).toBe("Hi there, friend!");
    expect(evs.find((e) => e.type === "usage")).toMatchObject({ promptTokens: 32305, completionTokens: 9 });
    expect(st.threadId).toBeTruthy();
  });
  it("reports completed Codex shell and file tool activity once in recording order", () => {
    const state: { text: string; threadId?: string } = { text: "" };
    const events = lines("codex-tool-activity.jsonl").flatMap((line) => parseCodexLine(line, state));
    expect(events.filter((event) => event.type === "tool")).toEqual([
      { type: "tool", tool: "shell", summary: "/bin/zsh -lc 'cat fixture.txt'" },
      { type: "tool", tool: "edit_file", summary: "/fixture-workspace/fixture.txt" },
    ]);
    expect(events.filter((event) => event.type === "error")).toEqual([]);
    expect(events.at(-2)).toEqual({ type: "usage", estimated: false, promptTokens: 72426, completionTokens: 94 });
    const text = events.flatMap((event) => event.type === "text_delta" ? [event.text] : []).join("");
    expect(text).toContain("\n\nFixture updated.");
    expect(events.at(-1)).toEqual({ type: "final", text, sessionId: "11111111-2222-4333-8444-555555555555" });
  });
  it("claude tool_use becomes a tool event once", () => {
    const st = { sawText: true, seenTools: new Set<string>() };
    const l = JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "/a/b.ts" } }] } });
    const a = parseClaudeLine(l, st).filter((e) => e.type === "tool"), b = parseClaudeLine(l, st).filter((e) => e.type === "tool");
    expect(a).toEqual([{ type: "tool", tool: "Read", summary: "/a/b.ts" }]); expect(b).toHaveLength(0);
  });
});

describe("pool", () => {
  it("queues then times out", async () => {
    const p = new Pool("x", 1, 30);
    const r1 = await p.acquire();
    await expect(p.acquire()).rejects.toBeInstanceOf(QueueTimeoutError);
    r1();
    const r2 = await p.acquire(); expect(p.active).toBe(1); r2(); expect(p.active).toBe(0);
  });
  it("hands the slot to a waiter on release", async () => {
    const p = new Pool("x", 1, 1000);
    const r1 = await p.acquire(); const w = p.acquire(); r1(); (await w)(); expect(p.active).toBe(0);
  });
});

describe("effort and speed hints", () => {
  const base = { messages: [], prompt: "p", model: "m1", workdir: "/w", mode: "readonly" as const, timeoutMs: 1, env: {} };

  it("recognises effort levels and ignores anything else", () => {
    expect(parseEffort("HIGH")).toBe("high");
    expect(parseEffort(" xhigh ")).toBe("xhigh");
    for (const bad of ["turbo", "", 3, null, undefined, "high; rm -rf /"]) expect(parseEffort(bad)).toBeUndefined();
  });

  it("defaults to standard speed and only goes fast when asked", () => {
    expect(parseSpeed("fast")).toBe("fast");
    expect(parseSpeed(undefined, "priority")).toBe("fast");
    expect(parseSpeed("standard", "priority")).toBe("standard");
    expect(parseSpeed(undefined, "flex")).toBe("standard");
    expect(parseSpeed("turbo")).toBe("standard");
    expect(parseSpeed(undefined)).toBe("standard");
  });

  it("gives each CLI a level it accepts", () => {
    const claude = (effort: any) => buildClaudeArgs({ ...base, effort });
    expect(claude("high")).toEqual(expect.arrayContaining(["--effort", "high"]));
    expect(claude("max")).toEqual(expect.arrayContaining(["--effort", "max"]));
    expect(claude("minimal")).toEqual(expect.arrayContaining(["--effort", "low"]));
    expect(claude("ultra")).toEqual(expect.arrayContaining(["--effort", "max"]));
    expect(buildClaudeArgs({ ...base, speed: "fast" }).join(" ")).not.toMatch(/fast|tier|priority/); // Claude Code has no speed setting
    expect(buildClaudeArgs(base)).not.toContain("--effort");
    expect(buildClaudeArgs({ ...base, effort: "high", routeOnly: true })).not.toContain("--effort");

    const codex = (effort: any, extra: Partial<typeof base & { sessionId: string }> = {}) => buildCodexArgs({ ...base, effort, ...extra });
    expect(codex("high")).toEqual(expect.arrayContaining(["-c", 'model_reasoning_effort="high"']));
    expect(codex("max")).toEqual(expect.arrayContaining(["-c", 'model_reasoning_effort="max"']));
    expect(codex("ultra")).toEqual(expect.arrayContaining(["-c", 'model_reasoning_effort="ultra"']));
    expect(codex("none")).toEqual(expect.arrayContaining(["-c", 'model_reasoning_effort="low"']));
    // Standard unless fast is asked for, even if the user's own Codex config says otherwise.
    expect(buildCodexArgs(base)).toEqual(expect.arrayContaining(["-c", 'service_tier="default"']));
    expect(buildCodexArgs({ ...base, speed: "standard" })).toEqual(expect.arrayContaining(["-c", 'service_tier="default"']));
    expect(buildCodexArgs({ ...base, speed: "fast" })).toEqual(expect.arrayContaining(["-c", 'service_tier="priority"']));
    expect(buildCodexArgs(base).join(" ")).not.toContain("model_reasoning_effort");
    const resumed = codex("low", { sessionId: "abc" });
    expect(resumed.indexOf('model_reasoning_effort="low"')).toBeLessThan(resumed.indexOf("resume"));
  });
});
