import type { BackendModelOption, ChatMessage, Mode } from "@agent-router/schema";

export interface BackendRequest {
  messages: ChatMessage[];
  /** Flattened prompt (see flatten.ts). */
  prompt: string;
  /** Concrete model id, from router.yaml. */
  model: string;
  workdir: string;
  mode: Mode;
  timeoutMs: number;
  env: Record<string, string>;
  /** Whether the gateway opted in to saving this conversation in the CLI. */
  persistSession?: boolean;
  /** Backend-issued ID for an existing conversation owned by this key. */
  sessionId?: string;
  /** Use the adapter's isolated, noninteractive routing configuration. */
  routeOnly?: boolean;
}

export type ErrorKind = "unavailable" | "rate_limited" | "crash" | "timeout" | "aborted" | "other";

export type BackendEvent =
  | { type: "text_delta"; text: string }
  | { type: "tool"; tool: string; summary: string }
  | { type: "usage"; promptTokens?: number; completionTokens?: number; costUsd?: number; estimated: boolean }
  | { type: "raw"; event: unknown }
  | { type: "final"; text?: string; sessionId?: string }
  | { type: "error"; kind: ErrorKind; message: string };

export interface BackendStatus { ok: boolean; version?: string; error?: string }

export interface Backend {
  id: string;
  isAvailable(): Promise<BackendStatus>;
  listModels?(workdir: string): Promise<BackendModelOption[]>;
  run(req: BackendRequest, signal: AbortSignal): AsyncIterable<BackendEvent>;
  /** Whether image parts can be forwarded. */
  readonly supportsImages: boolean;
}
