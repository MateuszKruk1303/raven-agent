import type OpenAI from "openai";

export interface ToolContext {
  sessionId: string;
}

export interface BuiltinTool {
  id: string;
  displayName: string;
  description: string;
  category: string;
  definition: OpenAI.ChatCompletionTool;
  handler: (args: Record<string, unknown>, context: ToolContext) => Promise<string>;
}
