import type { BackendModelOption } from "@agent-router/schema";
import { z } from "zod";
import { minimalEnv, spawnLines } from "../runtime/spawn.js";

const ModelId = z.string().min(1);
const DisplayName = z.string().optional();
const ClaudeModels = z.array(z.object({ value: ModelId, displayName: DisplayName, description: z.string().optional() }));
const CodexModels = z.object({
  data: z.array(z.object({
    model: ModelId, displayName: DisplayName, description: z.string().optional(),
    hidden: z.boolean().optional(), isDefault: z.boolean().optional(),
  })),
  nextCursor: z.string().nullish(),
});
const ECONOMY_DESCRIPTION = /\b(?:affordable|cost-effective|most efficient for simpler tasks)\b/i;

export async function discoverModels(command: string, kind: "claude" | "codex", workdir: string): Promise<BackendModelOption[]> {
  const abort = new AbortController();
  const args = kind === "claude"
    ? ["--safe-mode", "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--no-session-persistence", "--tools", "", "--verbose"]
    : ["app-server", "--listen", "stdio://"];
  const proc = spawnLines({ command, args, cwd: workdir, env: minimalEnv(), timeoutMs: 10_000, signal: abort.signal, keepStdinOpen: true });
  const send = (message: object) => proc.input.write(JSON.stringify(message) + "\n");
  const options = new Map<string, BackendModelOption>();
  const add = (id: string, label?: string, description?: string, recommended?: boolean) => options.set(id, {
    id, label: label || id,
    ...(description && { description }),
    ...(recommended && { recommended: true }),
    ...(description && ECONOMY_DESCRIPTION.test(description) && { economy: true }),
  });
  const cursors = new Set<string>();
  let requestId = 1;

  try {
    if (kind === "claude") {
      send({ type: "control_request", request_id: "models", request: { subtype: "initialize" } });
    } else {
      send({ id: requestId, method: "initialize", params: { clientInfo: { name: "agent_router", title: "Agent Router", version: "0.1.0" } } });
    }
    for await (const line of proc.lines) {
      let message: any;
      try { message = JSON.parse(line); } catch { continue; }
      if (kind === "claude") {
        if (message?.type !== "control_response" || message.response?.request_id !== "models") continue;
        if (message.response.subtype !== "success") break;
        const list = ClaudeModels.parse(message.response.response?.models);
        for (const item of list) add(item.value, item.displayName, item.description, /\(recommended\)/i.test(item.displayName ?? ""));
        return [...options.values()];
      }
      if (message?.id !== requestId) continue;
      if (message.error) break;
      if (requestId === 1) {
        send({ method: "initialized" });
        send({ id: ++requestId, method: "model/list", params: { limit: 100 } });
        continue;
      }
      const page = CodexModels.parse(message.result);
      for (const item of page.data) if (!item.hidden) add(item.model, item.displayName, item.description, item.isDefault);
      if (!page.nextCursor) return [...options.values()];
      if (cursors.has(page.nextCursor)) break;
      cursors.add(page.nextCursor);
      send({ id: ++requestId, method: "model/list", params: { limit: 100, cursor: page.nextCursor } });
    }
    throw new Error("The CLI did not return a model catalog.");
  } finally {
    proc.input.end();
    abort.abort();
    await proc.done;
  }
}
