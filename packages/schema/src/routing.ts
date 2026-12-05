import { z } from "zod";

export const TASK_TYPES = [
  "code-edit", "refactor", "debug", "review", "explain", "qa",
  "agentic-multifile", "long-context", "writing", "marketing", "seo", "video", "other",
] as const;
export const COMPLEXITIES = ["trivial", "medium", "hard"] as const;
export const CONTEXT_SIZES = ["small", "medium", "large"] as const;
export const MODES = ["readonly", "edit"] as const;

export const TaskTypeSchema = z.enum(TASK_TYPES);
export const ComplexitySchema = z.enum(COMPLEXITIES);
export const ContextSizeSchema = z.enum(CONTEXT_SIZES);
export const ModeSchema = z.enum(MODES);

export type TaskType = z.infer<typeof TaskTypeSchema>;
export type Complexity = z.infer<typeof ComplexitySchema>;
export type ContextSize = z.infer<typeof ContextSizeSchema>;
export type Mode = z.infer<typeof ModeSchema>;

export const FeaturesSchema = z.object({
  tokenEstimate: z.number(),
  messageCount: z.number(),
  codeFences: z.number(),
  stackTraces: z.number(),
  filePaths: z.number(),
  diffMarkers: z.number(),
  images: z.number(),
  maxTokens: z.number().nullable(),
  requestedMode: ModeSchema,
  keywordHits: z.record(z.string(), z.number()),
});
export type Features = z.infer<typeof FeaturesSchema>;

export const ClassificationSchema = z.object({
  type: TaskTypeSchema,
  complexity: ComplexitySchema,
  contextSize: ContextSizeSchema,
  confidence: z.number().min(0).max(1),
  source: z.enum(["heuristic", "llm", "default"]),
});
export type Classification = z.infer<typeof ClassificationSchema>;

export const RuleEvaluationSchema = z.object({
  name: z.string(),
  matched: z.boolean(),
  /** Per-condition outcome, e.g. { type: "pass", complexity: "fail: hard not in [trivial]" } */
  checks: z.array(z.object({ field: z.string(), pass: z.boolean(), detail: z.string() })),
});
export type RuleEvaluation = z.infer<typeof RuleEvaluationSchema>;

export const RouteChoiceSchema = z.object({
  model: z.string(), // model alias
  backend: z.string(),
  modelId: z.string(),
  fallbacks: z.array(z.string()),
  matchedRule: z.string().nullable(),
  reason: z.string(),
  overridden: z.boolean(),
});
export type RouteChoice = z.infer<typeof RouteChoiceSchema>;

export const SimulationSchema = z.object({
  profile: z.string(),
  features: FeaturesSchema,
  classification: ClassificationSchema,
  llmClassifierUsed: z.boolean(),
  evaluations: z.array(RuleEvaluationSchema),
  route: RouteChoiceSchema,
});
export type Simulation = z.infer<typeof SimulationSchema>;
