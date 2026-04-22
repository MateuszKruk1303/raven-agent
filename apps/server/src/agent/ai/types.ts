export type ResponseInputItem =
  | { type: 'message'; role: 'user' | 'assistant'; content: string; phase?: string }
  | { type: 'function_call'; call_id: string; name: string; arguments: string; status?: string }
  | { type: 'function_call_output'; call_id: string; output: string; status?: string };

export type ResponseInput = ResponseInputItem[];

export interface FunctionToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  callId: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cachedTokens: number;
}

export interface GenerateTextInput {
  instructions: string;
  input: string | ResponseInput;
  model?: string;
}

export interface GenerateTextResult {
  text: string;
  usage: TokenUsage;
}

export interface GenerateToolStepInput {
  instructions: string;
  input: ResponseInput;
  tools: FunctionToolDefinition[];
  webSearch?: boolean;
  model: string;
  sessionId: string;
}

export interface GenerateToolStepResult {
  text: string;
  toolCalls: ToolCall[];
  usage: TokenUsage;
}
