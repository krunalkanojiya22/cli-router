import type { ChatMessage, Features, Mode } from "@agent-router/schema";

export function contentToText(c: ChatMessage["content"]): string {
  if (c == null) return "";
  if (typeof c === "string") return c;
  return c.map((p) => ((p as { type: string; text?: string }).type === "text" ? (p as { text: string }).text : "")).join("\n");
}
export function countImages(messages: ChatMessage[]): number {
  let n = 0;
  for (const m of messages) if (Array.isArray(m.content)) for (const p of m.content) if ((p as { type: string }).type === "image_url") n++;
  return n;
}

/** Per-type keyword lists used by both feature extraction and the heuristic classifier. */
export const KEYWORDS: Record<string, string[]> = {
  "code-edit": ["add", "change", "update", "rename", "implement", "fix typo", "write a function", "modify", "insert", "replace"],
  refactor: ["refactor", "restructure", "reorganize", "migrate", "extract", "clean up", "split into", "rewrite"],
  debug: ["bug", "error", "exception", "fails", "failing", "crash", "stack trace", "traceback", "doesn't work", "not working", "broken"],
  review: ["review", "audit", "code review", "look over", "critique", "pull request", "pr "],
  explain: ["explain", "what does", "how does", "walk me through", "why does", "understand"],
  qa: ["what is", "what's", "how do i", "difference between", "can you", "should i", "best way"],
  "agentic-multifile": ["across the codebase", "all files", "every file", "multiple files", "entire repo", "whole project", "end to end", "across files", "throughout"],
  writing: ["release notes", "blog post", "write an email", "draft an email", "write an article", "proofread", "summarize", "rewrite this paragraph"],
  marketing: ["marketing copy", "ad copy", "landing page copy", "launch email", "social media post", "product description"],
  seo: ["seo audit", "technical seo", "keyword research", "search rankings", "meta description"],
  video: ["edit this video", "trim this video", "video editing", "add captions", "render this video"],
};

const STACK = /(^\s+at\s+\S+\s*\(.+:\d+:\d+\))|(Traceback \(most recent call last\))|(Exception in thread)|(panic:)|(^\s+File ".+", line \d+)/gm;
const PATH_RE = /(?:^|[\s"'`(])((?:\.{0,2}\/)?(?:[\w.-]+\/)+[\w.-]+\.\w{1,8})\b/g;
const DIFF = /^(?:diff --git |@@ .+ @@|--- a\/|\+\+\+ b\/)/gm;

export function estimateTokens(text: string): number { return Math.ceil(text.length / 4); }

export function extractFeatures(
  messages: ChatMessage[], opts: { maxTokens?: number | null; mode: Mode },
): { features: Features; text: string; lastUser: string } {
  const texts = messages.map((m) => contentToText(m.content));
  const text = texts.join("\n");
  const lastUserIdx = messages.map((m) => m.role).lastIndexOf("user");
  const lastUser = lastUserIdx >= 0 ? texts[lastUserIdx]! : text;
  const lower = lastUser.toLowerCase();
  const keywordHits: Record<string, number> = {};
  for (const [type, kws] of Object.entries(KEYWORDS)) {
    const n = kws.reduce((a, k) => a + (lower.includes(k) ? 1 : 0), 0);
    if (n) keywordHits[type] = n;
  }
  return {
    text, lastUser,
    features: {
      tokenEstimate: estimateTokens(text),
      messageCount: messages.length,
      codeFences: (text.match(/```/g)?.length ?? 0) >> 1,
      stackTraces: text.match(STACK)?.length ?? 0,
      filePaths: new Set([...text.matchAll(PATH_RE)].map((m) => m[1])).size,
      diffMarkers: text.match(DIFF)?.length ?? 0,
      images: countImages(messages),
      maxTokens: opts.maxTokens ?? null,
      requestedMode: opts.mode,
      keywordHits,
    },
  };
}
