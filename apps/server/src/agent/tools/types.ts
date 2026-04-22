import type { ToolCall } from "../ai/types.js";
import type { DbActor, DbTask } from "../domain.js";
import type { Runtime } from "../runtime.js";

export interface ToolExecutionOutcome {
  status: "continue" | "completed" | "blocked";
  output: string;
  message: string;
}

export type LogFn = (type: string, payload: Record<string, unknown>) => Promise<void>;

export interface GraphToolContext {
  call: ToolCall;
  task: DbTask;
  actor: DbActor;
  rt: Runtime;
  apiKey: string;
  log: LogFn;
}

export type ToolHandler = (ctx: GraphToolContext) => Promise<ToolExecutionOutcome>;

export interface RegisteredTool {
  id: string;
  displayName: string;
  description: string;
  category: string;
  definition: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
  handler: ToolHandler;
}

export interface ToolContext {
  sessionId: string;
  log: LogFn;
  signal: AbortSignal;
  openrouterApiKey: string;
}

export interface LegacyBuiltinTool {
  id: string;
  displayName: string;
  description: string;
  category: string;
  definition: { type: "function"; function: { name: string; description: string; parameters: Record<string, unknown> } };
  handler: (args: Record<string, unknown>, context: ToolContext) => Promise<string>;
}

export type BuiltinTool = LegacyBuiltinTool;

export type { FunctionToolDefinition } from "../ai/types.js";
