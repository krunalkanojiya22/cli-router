import type { Classification, Complexity, ContextSize, Features, TaskType } from "@agent-router/schema";

const DELIVERABLES: [TaskType, RegExp][] = [
  ["seo", /^(?:please\s+)?(?:run |do |perform |conduct )?(?:(?:an?|the) )?(?:technical )?seo audit\b/i],
  ["writing", /^(?:please\s+)?(?:write|draft|prepare|summarize|proofread)\b[^\n.!?]{0,60}\b(?:release notes|blog post|article|email|changelog)\b/i],
  ["marketing", /^(?:please\s+)?(?:write|draft|create|rewrite)\b[^\n.!?]{0,60}\b(?:marketing copy|ad copy|landing page copy|launch email|social media post|product description)\b/i],
  ["video", /^(?:please\s+)?(?:edit|trim|render|cut)\b[^\n.!?]{0,60}\b(?:video|clip|footage)\b/i],
];

export function contextSize(tokens: number): ContextSize {
  return tokens < 2_000 ? "small" : tokens < 20_000 ? "medium" : "large";
}

/** Deterministic classifier. Confidence reflects how clearly one type won. */
export function classify(f: Features, lastUser: string): Classification {
  const scores = new Map<TaskType, number>();
  const bump = (t: TaskType, n: number) => scores.set(t, (scores.get(t) ?? 0) + n);
  for (const [t, n] of Object.entries(f.keywordHits)) bump(t as TaskType, n * 1.0);
  for (const [type, pattern] of DELIVERABLES) if (pattern.test(lastUser.trim())) bump(type, 2);
  if (f.stackTraces > 0) bump("debug", 3);
  if (f.diffMarkers > 0) bump("review", 2);
  if (f.filePaths >= 4) bump("agentic-multifile", 2);
  if (f.tokenEstimate > 30_000) bump("long-context", 3);
  if (f.requestedMode === "edit") bump("code-edit", 1);
  if (/\?\s*$/.test(lastUser.trim()) && f.codeFences === 0) bump("qa", 0.5);

  let best: TaskType = "other", top = 0, second = 0;
  for (const [t, s] of scores) {
    if (s > top) { second = top; top = s; best = t; } else if (s > second) second = s;
  }
  const confidence = top === 0 ? 0.2 : Math.min(0.95, 0.45 + 0.15 * top - 0.2 * second / Math.max(top, 1) + (top - second) * 0.05);

  let complexity: Complexity = "medium";
  const hardSignals = (f.filePaths >= 4 ? 1 : 0) + (f.tokenEstimate > 8_000 ? 1 : 0) + (f.stackTraces > 1 ? 1 : 0)
    + (best === "agentic-multifile" ? 1 : 0) + (best === "refactor" ? 1 : 0);
  if (hardSignals >= 2) complexity = "hard";
  else if (f.tokenEstimate < 150 && f.codeFences === 0 && f.filePaths === 0 && f.stackTraces === 0) complexity = "trivial";

  return { type: best, complexity, contextSize: contextSize(f.tokenEstimate), confidence: round(confidence), source: top === 0 ? "default" : "heuristic" };
}
const round = (n: number) => Math.round(n * 100) / 100;
