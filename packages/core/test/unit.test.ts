import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { classify, extractFeatures, flattenMessages, parseConfig, resolveWorkdir, WorkdirError, route, parseClaudeLine, parseCodexLine, buildClaudeArgs, buildCodexArgs } from "../src/index.js";
import { evaluateRule } from "../src/routing/engine.js";
import { Pool, QueueTimeoutError } from "../src/runtime/pool.js";
import YAML from "yaml";
import { baseConfig } from "./helpers.js";

const user = (t: string) => [{ role: "user" as const, content: t }];
const cfgOf = (patch?: (c: any) => void) => { const r = parseConfig(YAML.stringify(baseConfig("/tmp", patch))); if (!r.ok) throw new Error(JSON.stringify(r.issues)); return r.config; };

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

describe("rule matching", () => {
  const cls = { type: "debug", complexity: "medium", contextSize: "small", confidence: 0.9, source: "heuristic" } as const;
  const f = extractFeatures(user("x"), { mode: "readonly" }).features;
  it("explains failing conditions", () => {
    const ev = evaluateRule({ name: "r", when: { type: ["review"], complexity: ["medium"] }, route: "a", fallbacks: [] }, cls, f, "x", "readonly");
    expect(ev.matched).toBe(false);
    expect(ev.checks.find((k) => k.field === "type")?.detail).toContain("∉");
    expect(ev.checks.find((k) => k.field === "complexity")?.pass).toBe(true);
  });
  it("keywords and regex", () => {
    const ev = evaluateRule({ name: "r", when: { keywords: ["deploy"], regex: "^ship" }, route: "a", fallbacks: [] }, cls, f, "ship the deploy", "readonly");
    expect(ev.matched).toBe(true);
  });
  it("empty when never matches", () => expect(evaluateRule({ name: "r", when: {}, route: "a", fallbacks: [] }, cls, f, "", "readonly").matched).toBe(false));
  it("first match wins", async () => {
    const cfg = cfgOf((c) => { c.profiles.p.rules = [
      { name: "one", when: { keywords: ["zzz"] }, route: "b" }, { name: "two", when: { keywords: ["zzz"] }, route: "a" } ]; });
    const s = await route({ config: cfg, model: "auto", messages: user("zzz"), mode: "readonly" });
    expect(s.route.matchedRule).toBe("one");
    expect(s.evaluations).toHaveLength(1);
  });
  it("falls to default and records why", async () => {
    const s = await route({ config: cfgOf(), model: "auto", messages: user("hello"), mode: "readonly" });
    expect(s.route.matchedRule).toBeNull();
    expect(s.route.reason).toContain("profile default");
  });
});

describe("LLM classifier fallback", () => {
  const cfg = () => cfgOf((c) => {
    c.virtual_models.manual = { profile: "p" };
    c.profiles.p.classifier = { llmFallback: true, confidenceThreshold: 0.6, model: "b" };
    c.profiles.p.rules = [{ name: "reviews", when: { type: ["review"] }, route: "b" }];
  });
  it("is used only on low confidence, then rules re-run", async () => {
    let calls = 0;
    const llm = async () => { calls++; return '{"type":"review","complexity":"medium"}'; };
    const s = await route({ config: cfg(), model: "manual", messages: user("hello there"), mode: "readonly", llm });
    expect(s.llmClassifierUsed).toBe(true);
    expect(s.classification.source).toBe("llm");
    expect(s.route.matchedRule).toBe("reviews");
    await route({ config: cfg(), model: "manual", messages: user("hello there"), mode: "readonly", llm });
    expect(calls).toBe(1); // cached by prompt hash
  });
  it("falls back to heuristic result when the LLM fails", async () => {
    const s = await route({ config: cfg(), model: "manual", messages: user("totally new unseen prompt 123"), mode: "readonly", llm: async () => null });
    expect(s.classification.source).not.toBe("llm");
  });
  it("is skipped for confident prompts", async () => {
    let calls = 0;
    await route({ config: cfg(), model: "manual", messages: user("Traceback (most recent call last)\n  File \"a.py\", line 3\nTypeError bug crash error"), mode: "readonly", llm: async () => { calls++; return null; } });
    expect(calls).toBe(0);
  });
});

describe("Auto routing", () => {
  it("uses local rules, keeps economy work lightweight, and skips paid classification", async () => {
    const config = cfgOf((c) => {
      c.profiles.p.economy = "b";
      c.profiles.p.classifier = { llmFallback: true, model: "b" };
    });
    const llm = async () => { throw new Error("unexpected model call"); };
    const simulate = (prompt: string, mode: "readonly" | "edit" = "readonly") =>
      route({ config, model: "auto", mode, messages: user(prompt), llm });
    expect((await simulate("Write release notes for the failing login bug.")).route).toMatchObject({ model: "b", fallbacks: ["a"] });
    expect((await simulate("Write release notes.", "edit")).route.model).toBe("a");
    expect((await simulate("Write release notes. " + "x".repeat(8_000))).route.model).toBe("a");
    expect((await simulate("Audit the site for technical SEO.")).route.model).toBe("a");
    expect((await simulate("unfamiliar task")).llmClassifierUsed).toBe(false);
  });
});

describe("overrides", () => {
  it("provider/model form", async () => {
    const s = await route({ config: cfgOf(), model: "fake/model-b", messages: user("x"), mode: "readonly" });
    expect(s.route.model).toBe("b"); expect(s.route.overridden).toBe(true);
  });
  it("rejects models outside the allowlist", async () => {
    await expect(route({ config: cfgOf(), model: "auto", messages: user("x"), mode: "readonly", overrides: { model: "gpt-nope" } })).rejects.toThrow(/not in the configured models/);
  });
  it("unknown virtual model", async () => {
    await expect(route({ config: cfgOf(), model: "nope", messages: user("x"), mode: "readonly" })).rejects.toThrow(/does not exist/);
  });
});

describe("config validation", () => {
  const issues = (patch: (c: any) => void) => { const r = parseConfig(YAML.stringify(baseConfig("/tmp", patch)), "router.yaml"); return r.ok ? [] : r.issues; };
  it("accepts valid", () => expect(issues(() => {})).toEqual([]));
  it("points at the offending path", () => {
    const i = issues((c) => { c.profiles.p.rules = [{ name: "x", when: {}, route: "ghost" }]; });
    expect(i[0]).toMatchObject({ file: "router.yaml", path: "profiles.p.rules[0].route" });
  });
  it("bad regex", () => expect(issues((c) => { c.profiles.p.rules = [{ name: "x", when: { regex: "(" }, route: "a" }]; })[0]?.path).toBe("profiles.p.rules[0].when.regex"));
  it("model with unknown backend", () => expect(issues((c) => { c.models.a.backend = "zzz"; }).some((i) => i.path === "models.a.backend")).toBe(true));
  it("reports yaml syntax errors with line", () => { const r = parseConfig("a: [1,"); expect(r.ok).toBe(false); });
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
