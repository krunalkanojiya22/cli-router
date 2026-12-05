import { z } from "zod";
import { ModeSchema } from "./routing.js";

/**
 * The router has no config file. User choices live in `Settings` (SQLite); everything else, including the
 * model list, is discovered from the installed CLIs. `RouterConfig` is the runtime view synthesized from both.
 */

export const SettingsSchema = z.object({
  /** The model that reads each request and delegates to the best-fit model. Null = pick one automatically. */
  mainModel: z.object({ backend: z.string().min(1), id: z.string().min(1) }).nullable().default(null),
  /** Models the router may delegate to or route to. Empty = every discovered model. The main model is always allowed. */
  allowedModels: z.array(z.object({ backend: z.string().min(1), id: z.string().min(1) })).default([]),
  workdir: z.object({
    default: z.string().min(1),
    allowedRoots: z.array(z.string()).default([]),
  }),
  /** Default mode for requests. 'edit' is an opt-in; the key must also be permitted to edit. */
  mode: ModeSchema.default("readonly"),
  timeoutMs: z.number().int().min(1000).default(600_000),
  logging: z.object({
    retentionDays: z.number().int().min(1).default(30),
    redactPrompts: z.boolean().default(false),
    redactResponses: z.boolean().default(false),
  }).default({}),
  /** Applied at startup. */
  server: z.object({
    host: z.string().default("127.0.0.1"),
    /** Let other devices on the local network reach the API port. The admin port always stays on `host`. Applies at startup. */
    lan: z.boolean().default(false),
    port: z.number().int().min(0).max(65535).default(8787),
    adminPort: z.number().int().min(0).max(65535).default(8788),
  }).default({}),
});
export type Settings = z.infer<typeof SettingsSchema>;

/** Partial update accepted by `PUT /admin/api/settings`. Nested objects are merged one level deep. */
export const SettingsPatchSchema = z.object({
  mainModel: SettingsSchema.shape.mainModel.optional(),
  allowedModels: SettingsSchema.shape.allowedModels.optional(),
  workdir: z.object({ default: z.string().min(1), allowedRoots: z.array(z.string()) }).partial().optional(),
  mode: ModeSchema.optional(),
  timeoutMs: z.number().int().min(1000).optional(),
  server: z.object({ lan: z.boolean() }).partial().strict().optional(),
  logging: z.object({
    retentionDays: z.number().int().min(1),
    redactPrompts: z.boolean(),
    redactResponses: z.boolean(),
  }).partial().optional(),
}).strict();
export type SettingsPatch = z.infer<typeof SettingsPatchSchema>;

export interface BackendConfig {
  /** True when the CLI is installed and logged in. */
  enabled: boolean;
  maxConcurrency: number;
  queueTimeoutMs: number;
}

export interface ModelConfig {
  backend: string;
  id: string;
  notes?: string;
}

export interface Profile {
  mode?: z.infer<typeof ModeSchema>;
  /** `route` is the main model. `fallbacks` are the other delegation candidates. */
  default: { route: string; fallbacks: string[] };
}

export interface RouterConfig {
  server: { host: string; lan: boolean; port: number; adminPort: number; cors: string[]; bodyLimitBytes: number; globalMaxConcurrency: number };
  workdir: { default: string; allowedRoots: string[] };
  defaults: { mode: z.infer<typeof ModeSchema>; timeoutMs: number };
  logging: { retentionDays: number; redactPrompts: boolean; redactResponses: boolean };
  backends: Record<string, BackendConfig>;
  /** Alias (`<backend>:<model id>`) → model. Only models of ready backends are present. */
  models: Record<string, ModelConfig>;
  virtual_models: Record<string, { profile: string }>;
  profiles: Record<string, Profile>;
}
