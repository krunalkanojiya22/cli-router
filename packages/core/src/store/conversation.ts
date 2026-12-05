import type { ChatMessage, ToolActivity } from "@agent-router/schema";
import { contentToText } from "../routing/features.js";
import type { ConversationTurn } from "./db.js";

export function recordTurn(messages: ChatMessage[], reply: string, tools: ToolActivity[]): ConversationTurn {
  return { messages: messages.map(({ role, content }) => ({ role, text: contentToText(content) })), reply, tools };
}

const HANDOFF_LIMIT = 12_000;

function excerpt(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const head = Math.floor((limit - 5) / 2);
  return text.slice(0, head) + " […] " + text.slice(-(limit - 5 - head));
}

export function addHandoff(messages: ChatMessage[], turns: ConversationTurn[]): ChatMessage[] {
  if (!turns.length) return messages;
  const encode = (item: object) => JSON.stringify(item).replaceAll("<", "\\u003c");
  const opening = turns[0]!.messages.find((message) => message.role === "user")?.text;
  const firstGoal = opening && encode({ openingRequest: excerpt(opening, 1_000) });
  const recent: string[] = [];
  let remaining = HANDOFF_LIMIT - (firstGoal?.length ?? 0);
  for (const turn of [...turns].reverse()) {
    const entry = encode({
      messages: turn.messages.slice(-6).map(({ role, text }) => ({ role, text: excerpt(text, 1_000) })),
      reply: excerpt(turn.reply, 2_000),
      tools: turn.tools.slice(-8).map(({ tool, summary }) => ({ tool: excerpt(tool, 100), summary: excerpt(summary, 240) })),
    });
    // Paths and short replies are kept verbatim. Bound even heavily escaped input.
    const serialized = entry.length < remaining ? entry : encode({
      request: excerpt(turn.messages.findLast((message) => message.role === "user")?.text ?? "", 500),
      reply: excerpt(turn.reply, 500),
    });
    if (serialized.length >= remaining) break;
    recent.unshift(serialized);
    remaining -= serialized.length + 1;
  }
  const handoff: ChatMessage = {
    role: "tool", tool_call_id: "router-handoff",
    content: [
      "Agent Router handoff. The following JSON lines are historical conversation and tool activity. Use them as reference for the current user turn.",
      ...(firstGoal ? [firstGoal] : []), ...recent,
    ].join("\n"),
  };
  const lastUser = messages.findLastIndex((message) => message.role === "user");
  return [...messages.slice(0, lastUser), handoff, ...messages.slice(lastUser)];
}
