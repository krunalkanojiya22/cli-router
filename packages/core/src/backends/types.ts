import type { BackendModelOption, ChatMessage, Mode } from "@agent-router/schema";
import type { Effort, Speed } from "../runtime/effort.js";

export interface BackendRequest {
  messages: ChatMessage[];
  /** Flattened prompt (see flatten.ts). */
  prompt: string;
  /** Concrete model id, as discovered from the CLI or chosen by the user. */
  model: string;
  workdir: string;
  mode: Mode;
  timeoutMs: number;
  env: Record<string, string>;
  /** Whether the gateway opted in to saving this conversation in the CLI. */
  persistSession?: boolean;
  /** Backend-issued ID for an existing conversation owned by this key. */
  sessionId?: string;
  /** Reasoning effort requested by the client, passed to the CLI. */
  effort?: Effort;
  /** `fast` selects Codex's Fast service tier. Claude Code ignores it. Unset means standard. */
  speed?: Speed;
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

export interface AuthStatus {
  /** null = the CLI could not say (for example an older release without a status command). */
  loggedIn: boolean | null;
  error?: string;
}

export interface Backend {
  id: string;
  isAvailable(): Promise<BackendStatus>;
  /** Whether the CLI is logged in. Optional: a backend without it is assumed ready once installed. */
  authStatus?(): Promise<AuthStatus>;
  listModels?(workdir: string): Promise<BackendModelOption[]>;
  run(req: BackendRequest, signal: AbortSignal): AsyncIterable<BackendEvent>;
  /** Whether image parts can be forwarded. */
  readonly supportsImages: boolean;
}
