/**
 * Reasoning effort and speed hints that clients send (`reasoning_effort`, `reasoning.effort`, `speed`,
 * `service_tier`, or the X-Route-Effort / X-Route-Speed headers). Effort is passed to the CLI that runs the task;
 * speed only biases which model the main model picks.
 */
export const EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

/** A recognised effort level, or undefined for anything else (unknown values are ignored, never forwarded). */
export function parseEffort(value: unknown): Effort | undefined {
  if (typeof value !== "string") return undefined;
  const v = value.trim().toLowerCase();
  return (EFFORTS as readonly string[]).includes(v) ? (v as Effort) : undefined;
}

/** Claude Code accepts low, medium, high, xhigh and max. */
export const claudeEffort = (e: Effort): string => (e === "none" || e === "minimal" ? "low" : e);
/** Codex accepts minimal, low, medium, high and xhigh. */
export const codexEffort = (e: Effort): string => (e === "none" ? "minimal" : e === "max" ? "xhigh" : e);

export type Speed = "fast";

/** `fast` (or the OpenAI `priority` service tier) asks for a quicker model. Anything else means no preference. */
export function parseSpeed(speed: unknown, serviceTier?: unknown): Speed | undefined {
  const v = typeof speed === "string" ? speed.trim().toLowerCase() : "";
  if (v === "fast") return "fast";
  if (v) return undefined;
  return typeof serviceTier === "string" && serviceTier.trim().toLowerCase() === "priority" ? "fast" : undefined;
}
