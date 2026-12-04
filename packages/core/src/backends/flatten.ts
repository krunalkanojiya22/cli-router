import type { ChatMessage } from "@agent-router/schema";
import { contentToText } from "../routing/features.js";

/**
 * Flatten OpenAI messages into a single prompt.
 *
 *  - system/developer messages -> an <instructions> block (in order, blank-line separated)
 *  - a lone user message with no system text -> that text, verbatim
 *  - otherwise -> <conversation> transcript with "User:"/"Assistant:" turns, then a closing
 *    line telling the agent to answer the last user turn
 *  - tool-role messages are rendered as "Tool result:" turns
 */
export function flattenMessages(messages: ChatMessage[]): string {
  const system: string[] = [];
  const turns: { role: string; text: string }[] = [];
  for (const m of messages) {
    const text = contentToText(m.content).trim();
    if (!text) continue;
    if (m.role === "system" || m.role === "developer") system.push(text);
    else turns.push({ role: m.role, text });
  }
  if (turns.length === 1 && turns[0]!.role === "user" && system.length === 0) return turns[0]!.text;
  const parts: string[] = [];
  if (system.length) parts.push(`<instructions>\n${system.join("\n\n")}\n</instructions>`);
  if (turns.length === 1 && turns[0]!.role === "user") {
    parts.push(turns[0]!.text);
  } else if (turns.length) {
    const label = (r: string) => (r === "assistant" ? "Assistant" : r === "tool" ? "Tool result" : "User");
    parts.push(`<conversation>\n${turns.map((t) => `${label(t.role)}: ${t.text}`).join("\n\n")}\n</conversation>`);
    parts.push("Respond to the final User message above, taking the prior conversation into account.");
  }
  return parts.join("\n\n");
}
