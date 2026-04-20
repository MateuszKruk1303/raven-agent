import type OpenAI from "openai";

export interface ToolContext {
  sessionId: string;
  log: (type: string, payload: Record<string, unknown>) => Promise<void>;
  signal: AbortSignal;
  openrouterApiKey: string;
}

export interface BuiltinTool {
  id: string;
  displayName: string;
  description: string;
  category: string;
  definition: OpenAI.ChatCompletionTool;
  handler: (args: Record<string, unknown>, context: ToolContext) => Promise<string>;
  /** When true: only 1 retry (5 s delay) then return error string — never block on user action. */
  noUserAction?: boolean;
}
