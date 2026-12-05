import { z } from "zod";

const TextPart = z.object({ type: z.literal("text"), text: z.string() });
const ImagePart = z.object({ type: z.literal("image_url"), image_url: z.object({ url: z.string() }).passthrough() });
export const ContentSchema = z.union([z.string(), z.null(), z.array(z.union([TextPart, ImagePart, z.object({ type: z.string() }).passthrough()]))]);

export const ChatMessageSchema = z.object({
  role: z.enum(["system", "developer", "user", "assistant", "tool"]),
  content: ContentSchema.optional(),
  name: z.string().optional(),
}).passthrough();
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

export const ChatRequestSchema = z.object({
  model: z.string().min(1),
  messages: z.array(ChatMessageSchema).min(1),
  stream: z.boolean().optional(),
  temperature: z.number().optional(),
  max_tokens: z.number().int().positive().optional(),
  max_completion_tokens: z.number().int().positive().optional(),
  stop: z.union([z.string(), z.array(z.string())]).optional(),
  user: z.string().optional(),
  tools: z.array(z.unknown()).optional(),
  // Hints that agent clients send. Unknown or malformed values are ignored, so these never reject a request.
  reasoning_effort: z.unknown().optional(),
  speed: z.unknown().optional(),
  service_tier: z.unknown().optional(),
}).passthrough();
export type ChatRequest = z.infer<typeof ChatRequestSchema>;

const ResponseMessageSchema = z.object({
  type: z.literal("message").optional(),
  role: z.enum(["system", "developer", "user", "assistant"]),
  content: z.union([z.string(), z.array(z.object({
    type: z.enum(["input_text", "output_text"]),
    text: z.string(),
  })).min(1)]),
});

export const ResponsesRequestSchema = z.object({
  model: z.string().min(1),
  input: z.union([z.string().min(1), z.array(ResponseMessageSchema).min(1)]),
  instructions: z.string().nullish(),
  stream: z.boolean().optional(),
  max_output_tokens: z.number().int().positive().nullish(),
  metadata: z.record(z.string()).nullish(),
  store: z.boolean().nullish(), // never stored; accepted so clients that send store:true still work
  background: z.literal(false).nullish(),
  previous_response_id: z.null().optional(),
  conversation: z.null().optional(),
  tools: z.array(z.unknown()).nullish(), // ignored, like chat completions: the agent CLI uses its own tools
  tool_choice: z.unknown().nullish(),
  reasoning: z.unknown().optional(),
  speed: z.unknown().optional(),
  service_tier: z.unknown().optional(),
  text: z.object({ format: z.object({ type: z.literal("text") }).optional() }).nullish(),
}).passthrough();
export type ResponsesRequest = z.infer<typeof ResponsesRequestSchema>;

export const ToolActivitySchema = z.object({ tool: z.string(), summary: z.string() });
export type ToolActivity = z.infer<typeof ToolActivitySchema>;

export const XRouterSchema = z.object({
  decision_id: z.string(),
  profile: z.string(),
  backend: z.string(),
  model: z.string(),
  reason: z.string(),
  fallbacks_tried: z.array(z.object({ model: z.string(), error: z.string() })),
  latency_ms: z.number(),
  tool_activity: z.array(ToolActivitySchema),
  usage_estimated: z.boolean(),
  session_id: z.string().optional(),
});
export type XRouter = z.infer<typeof XRouterSchema>;

export interface OpenAIError {
  error: { message: string; type: string; param: string | null; code: string | null };
}
