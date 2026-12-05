/**
 * Reasoning effort and speed hints that clients send (`reasoning_effort`, `reasoning.effort`, `speed`,
 * `service_tier`, or the X-Route-Effort / X-Route-Speed headers).
 *
 * Effort goes to whichever CLI runs the task. Speed is a Codex-only setting (its Fast service tier); Claude Code has
 * no equivalent and ignores it. Speed defaults to standard.
 */
export const EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"] as const;
export type Effort = (typeof EFFORTS)[number];

/** A recognised effort level, or undefined for anything else (unknown values are ignored, never forwarded). */
export function parseEffort(value: unknown): Effort | undefined {
  if (typeof value !== "string") return undefined;
  const v = value.trim().toLowerCase();
  return (EFFORTS as readonly string[]).includes(v) ? (v as Effort) : undefined;
}

/** Claude Code accepts low, medium, high, xhigh and max. */
export const claudeEffort = (e: Effort): string => (e === "none" || e === "minimal" ? "low" : e === "ultra" ? "max" : e);
/** Codex accepts low, medium, high, xhigh, max and (on some models) ultra. */
export const codexEffort = (e: Effort): string => (e === "none" || e === "minimal" ? "low" : e);

/** `standard` is the default. `fast` runs Codex models on their Fast service tier (faster, higher usage). */
export type Speed = "fast" | "standard";

/** `speed: "fast"` (or the OpenAI `priority` service tier) means fast. Anything else, or nothing, means standard. */
export function parseSpeed(speed: unknown, serviceTier?: unknown): Speed {
  const v = typeof speed === "string" ? speed.trim().toLowerCase() : "";
  if (v) return v === "fast" ? "fast" : "standard";
  return typeof serviceTier === "string" && serviceTier.trim().toLowerCase() === "priority" ? "fast" : "standard";
}
