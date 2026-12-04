import crypto from "node:crypto";
import type { ChatMessage, ResponsesRequest, XRouter } from "@agent-router/schema";
import type { SSEStreamingApi } from "hono/streaming";
import type { ExecEvent, ExecResult } from "../../service.js";

export function responseMessages(body: ResponsesRequest): ChatMessage[] {
  const input: ChatMessage[] = typeof body.input === "string" ? [{ role: "user", content: body.input }] :
    body.input.map(({ role, content }) => ({ role, content: typeof content === "string" ? content : content.map(({ text }) => ({ type: "text", text })) }));
  if (body.instructions) input.unshift({ role: "system", content: body.instructions });
  return input;
}

export function responsesFormat(body: ResponsesRequest, router: (result: ExecResult) => XRouter) {
  const id = "resp_" + crypto.randomBytes(12).toString("hex");
  const itemId = "msg_" + crypto.randomBytes(12).toString("hex");
  const created = Math.floor(Date.now() / 1000);
  const part = (text: string) => ({ type: "output_text", text, annotations: [], logprobs: [] });
  const item = (status: "in_progress" | "completed" | "incomplete", content: ReturnType<typeof part>[]) => ({
    id: itemId, type: "message", role: "assistant", status, content,
  });
  const response = (status: "in_progress" | "completed" | "failed", result?: ExecResult, error?: { code: string; message: string }) => {
    const input = result?.decision.promptTokens ?? 0, output = result?.decision.completionTokens ?? 0;
    return {
      id, object: "response", created_at: created, status, error: error ?? null, incomplete_details: null,
      completed_at: status === "completed" ? Math.floor(Date.now() / 1000) : null,
      model: body.model, instructions: body.instructions ?? null,
      output: status === "completed" || (status === "failed" && result?.text) ?
        [item(status === "completed" ? "completed" : "incomplete", [part(result?.text ?? "")])] : [],
      usage: result ? {
        input_tokens: input, output_tokens: output, total_tokens: input + output,
        input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 },
      } : null,
      metadata: body.metadata ?? {}, max_output_tokens: body.max_output_tokens ?? null,
      store: false, background: false, previous_response_id: null, truncation: "disabled",
      parallel_tool_calls: false, tools: [], tool_choice: body.tool_choice ?? "none",
      temperature: null, top_p: null, text: { format: { type: "text" } },
      ...(result ? { x_router: router(result) } : {}),
    };
  };
  return {
    json: (result: ExecResult) => response("completed", result),
    async stream(s: SSEStreamingApi, events: AsyncIterable<ExecEvent>) {
      let sequence = 0;
      const send = (type: string, data: object) =>
        s.writeSSE({ event: type, data: JSON.stringify({ type, sequence_number: sequence++, ...data }) });
      const itemIndex = { output_index: 0 };
      const contentIndex = { ...itemIndex, item_id: itemId, content_index: 0 };
      await send("response.created", { response: response("in_progress") });
      await send("response.in_progress", { response: response("in_progress") });
      await send("response.output_item.added", { ...itemIndex, item: item("in_progress", []) });
      await send("response.content_part.added", { ...contentIndex, part: part("") });
      for await (const ev of events) {
        if (ev.type === "text") {
          await send("response.output_text.delta", { ...contentIndex, delta: ev.text, logprobs: [] });
        } else if (ev.type === "done") {
          const text = ev.result.text;
          await send("response.output_text.done", { ...contentIndex, text, logprobs: [] });
          await send("response.content_part.done", { ...contentIndex, part: part(text) });
          await send("response.output_item.done", { ...itemIndex, item: item("completed", [part(text)]) });
          await send("response.completed", { response: response("completed", ev.result) });
        } else {
          await send("response.failed", {
            response: response("failed", ev.result, { message: ev.error.message, code: "server_error" }),
          });
        }
      }
    },
  };
}
