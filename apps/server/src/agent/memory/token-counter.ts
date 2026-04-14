import type OpenAI from "openai";

/**
 * Rough token estimate: ~4 chars per token.
 * Good enough for threshold checks without adding tiktoken as a dependency.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export function estimateMessagesTokens(
  messages: OpenAI.ChatCompletionMessageParam[],
): number {
  let total = 0;
  for (const msg of messages) {
    const content = (msg as { content?: unknown }).content;
    if (typeof content === "string") {
      total += estimateTokens(content);
    } else if (Array.isArray(content)) {
      for (const part of content) {
        if (
          typeof part === "object" &&
          part !== null &&
          "text" in part &&
          typeof (part as { text: unknown }).text === "string"
        ) {
          total += estimateTokens((part as { text: string }).text);
        }
      }
    }
    // Tool calls in assistant messages
    if (msg.role === "assistant") {
      const toolCalls = (msg as OpenAI.ChatCompletionAssistantMessageParam)
        .tool_calls;
      if (toolCalls) {
        for (const tc of toolCalls) {
          total += estimateTokens(tc.function.arguments ?? "");
        }
      }
    }
    // Overhead per message (role, separators, metadata)
    total += 8;
  }
  return total;
}
