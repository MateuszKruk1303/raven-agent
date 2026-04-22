import type OpenAI from "openai";
import type { ResponseInput, ToolCall, TokenUsage } from "./types.js";
import { emptyUsage } from "../domain.js";

export function responseInputToMessages(
  instructions: string,
  input: ResponseInput,
): OpenAI.ChatCompletionMessageParam[] {
  const messages: OpenAI.ChatCompletionMessageParam[] = [
    { role: "system", content: instructions },
  ];

  let pendingToolCalls: OpenAI.ChatCompletionMessageToolCall[] = [];
  let pendingText: string | null = null;

  const flushAssistant = () => {
    if (pendingText !== null || pendingToolCalls.length > 0) {
      messages.push({
        role: "assistant",
        content: pendingText,
        ...(pendingToolCalls.length > 0 ? { tool_calls: pendingToolCalls } : {}),
      } as OpenAI.ChatCompletionAssistantMessageParam);
      pendingText = null;
      pendingToolCalls = [];
    }
  };

  for (const item of input) {
    if (item.type === "message") {
      if (item.role === "assistant") {
        pendingText = (pendingText ?? "") + item.content;
      } else {
        flushAssistant();
        messages.push({ role: "user", content: item.content });
      }
    } else if (item.type === "function_call") {
      pendingToolCalls.push({
        id: item.call_id,
        type: "function",
        function: { name: item.name, arguments: item.arguments },
      });
    } else if (item.type === "function_call_output") {
      flushAssistant();
      messages.push({ role: "tool", tool_call_id: item.call_id, content: item.output });
    }
  }
  flushAssistant();

  return messages;
}

export function extractToolCallsFromChoice(
  choice: OpenAI.ChatCompletion.Choice,
): ToolCall[] {
  return (choice.message.tool_calls ?? []).map((tc) => ({
    callId: tc.id,
    name: tc.function.name,
    arguments: safeParseArgs(tc.function.arguments),
  }));
}

function safeParseArgs(raw: string): Record<string, unknown> {
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function extractUsageFromCompletion(usage: OpenAI.CompletionUsage | undefined): TokenUsage {
  if (!usage) return emptyUsage();
  return {
    inputTokens: usage.prompt_tokens,
    outputTokens: usage.completion_tokens,
    totalTokens: usage.total_tokens,
    cachedTokens: (usage as unknown as { prompt_tokens_details?: { cached_tokens?: number } }).prompt_tokens_details?.cached_tokens ?? 0,
  };
}
