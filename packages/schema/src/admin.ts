import { z } from "zod";
import { ModeSchema } from "./routing.js";

export interface BackendModelOption {
  id: string;
  label: string;
  description?: string;
  recommended?: boolean;
  economy?: boolean;
}

export const DecisionStatusSchema = z.enum(["queued", "running", "ok", "error", "cancelled", "timeout"]);
export type DecisionStatus = z.infer<typeof DecisionStatusSchema>;

export const DecisionSchema = z.object({
  id: z.string(),
  createdAt: z.number(),
  keyName: z.string().nullable(),
  virtualModel: z.string(),
  profile: z.string(),
  backend: z.string().nullable(),
  model: z.string().nullable(),
  modelId: z.string().nullable(),
  type: z.string().nullable(),
  complexity: z.string().nullable(),
  confidence: z.number().nullable(),
  mode: ModeSchema,
  workdir: z.string().nullable(),
  status: DecisionStatusSchema,
  latencyMs: z.number().nullable(),
  promptTokens: z.number().nullable(),
  completionTokens: z.number().nullable(),
  usageEstimated: z.boolean(),
  costUsd: z.number().nullable(),
  error: z.string().nullable(),
  details: z.any().optional(), // features, evaluations, fallbacks, previews, raw events
});
export type Decision = z.infer<typeof DecisionSchema>;

export const KeyInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  prefix: z.string(),
  createdAt: z.number(),
  lastUsedAt: z.number().nullable(),
  allowedProfiles: z.array(z.string()).nullable(),
  rateLimitPerMin: z.number().nullable(),
  canEdit: z.boolean(),
  revoked: z.boolean(),
});
export type KeyInfo = z.infer<typeof KeyInfoSchema>;

export const CreateKeySchema = z.object({
  name: z.string().min(1).max(80),
  allowedProfiles: z.array(z.string()).nullable().optional(),
  rateLimitPerMin: z.number().int().positive().nullable().optional(),
  canEdit: z.boolean().optional(),
});
export type CreateKeyInput = z.infer<typeof CreateKeySchema>;

export const SimulateInputSchema = z.object({
  profile: z.string().optional(),
  virtual_model: z.string().optional(),
  messages: z.array(z.object({ role: z.string(), content: z.any() })).min(1),
  mode: ModeSchema.default("readonly"),
  /** Simulate against an unsaved draft of the full router.yaml instead of the live config. */
  draft_yaml: z.string().optional(),
});
export type SimulateInput = z.infer<typeof SimulateInputSchema>;

export const LifecycleEventSchema = z.object({
  type: z.enum(["queued", "routed", "started", "streaming", "fallback", "finished", "failed", "cancelled"]),
  decisionId: z.string(),
  at: z.number(),
  data: z.record(z.string(), z.any()).optional(),
});
export type LifecycleEvent = z.infer<typeof LifecycleEventSchema>;
