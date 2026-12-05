import { z } from "zod";
import { ContextSizeSchema, ComplexitySchema, ModeSchema, TaskTypeSchema } from "./routing.js";

const Alias = z.string().min(1).regex(/^[A-Za-z0-9._-]+$/, "use letters, digits, '.', '_' or '-'");

export const BackendConfigSchema = z.object({
  enabled: z.boolean().default(true),
  maxConcurrency: z.number().int().min(1).max(64).default(3),
  command: z.string().optional(),
  /** Extra CLI flags. Omit to use the adapter's defaults, or set [] to use none. Applied at startup. */
  extraArgs: z.array(z.string()).optional(),
  queueTimeoutMs: z.number().int().min(0).default(30_000),
  /** fake backend only */
  latencyMs: z.number().int().min(0).optional(),
  failRate: z.number().min(0).max(1).optional(),
});
export type BackendConfig = z.infer<typeof BackendConfigSchema>;

export const ModelConfigSchema = z.object({
  backend: z.string(),
  id: z.string().min(1),
  notes: z.string().optional(),
});
export type ModelConfig = z.infer<typeof ModelConfigSchema>;

export const WhenSchema = z.object({
  type: z.array(TaskTypeSchema).optional(),
  complexity: z.array(ComplexitySchema).optional(),
  contextSize: z.array(ContextSizeSchema).optional(),
  keywords: z.array(z.string().min(1)).optional(),
  regex: z.string().optional(),
  mode: z.array(ModeSchema).optional(),
});
export type When = z.infer<typeof WhenSchema>;

export const RuleSchema = z.object({
  name: z.string().min(1),
  when: WhenSchema,
  route: z.string(),
  fallbacks: z.array(z.string()).default([]),
});
export type Rule = z.infer<typeof RuleSchema>;

export const ProfileSchema = z.object({
  classifier: z.object({
    llmFallback: z.boolean().default(false),
    confidenceThreshold: z.number().min(0).max(1).default(0.6),
    model: z.string().optional(),
    timeoutMs: z.number().int().min(100).default(8000),
  }).default({}),
  /** Default mode for requests on this profile. 'edit' is an opt-in; the key must also be permitted to edit. */
  mode: ModeSchema.optional(),
  default: z.object({ route: z.string(), fallbacks: z.array(z.string()).default([]) }),
  /** Optional lower-cost route for lightweight tasks sent to the auto virtual model. */
  economy: z.string().optional(),
  /** How the auto virtual model chooses between this profile's configured routes. */
  autoRouting: z.enum(["rules", "primary"]).optional(),
  rules: z.array(RuleSchema).default([]),
});
export type Profile = z.infer<typeof ProfileSchema>;

export const ConfigSchema = z.object({
  server: z.object({
    host: z.string().default("127.0.0.1"),
    port: z.number().int().min(1).max(65535).default(8787),
    adminPort: z.number().int().min(1).max(65535).default(8788),
    cors: z.array(z.string()).default([]),
    bodyLimitBytes: z.number().int().min(1024).default(2_000_000),
    globalMaxConcurrency: z.number().int().min(1).default(8),
  }).default({}),
  workdir: z.object({
    default: z.string().default("~/projects"),
    allowedRoots: z.array(z.string()).default([]),
  }).default({}),
  defaults: z.object({
    mode: ModeSchema.default("readonly"),
    timeoutMs: z.number().int().min(1000).default(600_000),
  }).default({}),
  logging: z.object({
    retentionDays: z.number().int().min(1).default(30),
    redactPrompts: z.boolean().default(false),
    redactResponses: z.boolean().default(false),
  }).default({}),
  backends: z.record(z.string(), BackendConfigSchema),
  models: z.record(Alias, ModelConfigSchema),
  virtual_models: z.record(Alias, z.object({ profile: z.string() })),
  profiles: z.record(Alias, ProfileSchema),
}).superRefine((cfg, ctx) => {
  const add = (path: (string | number)[], message: string) =>
    ctx.addIssue({ code: "custom", path, message });
  const ALLOWED = new Set(["claude-code", "codex", "fake"]);
  for (const id of Object.keys(cfg.backends))
    if (!ALLOWED.has(id)) add(["backends", id], `unknown backend '${id}' (expected claude-code, codex or fake)`);
  for (const [alias, m] of Object.entries(cfg.models))
    if (!(m.backend in cfg.backends)) add(["models", alias, "backend"], `backend '${m.backend}' is not defined under backends`);
  for (const [name, vm] of Object.entries(cfg.virtual_models))
    if (!(vm.profile in cfg.profiles)) add(["virtual_models", name, "profile"], `profile '${vm.profile}' does not exist`);
  const needModel = (path: (string | number)[], alias: string | undefined) => {
    if (alias !== undefined && !(alias in cfg.models)) add(path, `model alias '${alias}' is not defined under models`);
  };
  for (const [pn, p] of Object.entries(cfg.profiles)) {
    needModel(["profiles", pn, "default", "route"], p.default.route);
    needModel(["profiles", pn, "economy"], p.economy);
    p.default.fallbacks.forEach((f, i) => needModel(["profiles", pn, "default", "fallbacks", i], f));
    needModel(["profiles", pn, "classifier", "model"], p.classifier.model);
    if (p.classifier.llmFallback && !p.classifier.model)
      add(["profiles", pn, "classifier", "model"], "llmFallback is on but no classifier model is set");
    p.rules.forEach((r, i) => {
      needModel(["profiles", pn, "rules", i, "route"], r.route);
      r.fallbacks.forEach((f, j) => needModel(["profiles", pn, "rules", i, "fallbacks", j], f));
      if (r.when.regex !== undefined) {
        try { new RegExp(r.when.regex); }
        catch (e) { add(["profiles", pn, "rules", i, "when", "regex"], `invalid regex: ${(e as Error).message}`); }
      }
    });
    const names = new Set<string>();
    p.rules.forEach((r, i) => {
      if (names.has(r.name)) add(["profiles", pn, "rules", i, "name"], `duplicate rule name '${r.name}'`);
      names.add(r.name);
    });
  }
});
export type RouterConfig = z.infer<typeof ConfigSchema>;
export type RouterConfigInput = z.input<typeof ConfigSchema>;

export interface ConfigIssue { file?: string; path: string; message: string }
