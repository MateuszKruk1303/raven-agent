/**
 * Hook system for the agent runner.
 *
 * Hooks are registered per-session and called at specific lifecycle points:
 *  - onToolCallStart  — just before a tool is executed
 *  - onToolCallFinish — after every tool result (success or error)
 *  - beforeFinish     — when the LLM signals completion (finish_reason=stop)
 *
 * The beforeFinish hook implements the "guardian" pattern: returning a non-empty
 * string injects it as a user message and forces another iteration, allowing
 * the hook to verify required steps were completed before the session ends.
 */

export type ToolCallStartEvent = {
  toolName: string;
  args: Record<string, unknown>;
};

export type ToolCallFinishEvent = {
  toolName: string;
  args: Record<string, unknown>;
  result: string;
  isError: boolean;
};

export type BeforeFinishEvent = {
  finalResponse: string;
  iteration: number;
  totalToolCalls: number;
  totalErrors: number;
  /** Full list of tool calls made in this session, in order */
  toolCallHistory: Array<{
    name: string;
    args: Record<string, unknown>;
    result: string;
    isError: boolean;
  }>;
};

export type AgentHooks = {
  onToolCallStart?: (event: ToolCallStartEvent) => Promise<void> | void;
  onToolCallFinish?: (event: ToolCallFinishEvent) => Promise<void> | void;
  /**
   * Return a non-empty string to inject as a user message and continue.
   * Return null/void/empty to let the session finish normally.
   */
  beforeFinish?: (
    event: BeforeFinishEvent,
  ) => Promise<string | null | void> | string | null | void;
};

const registry = new Map<string, AgentHooks>();

export function registerHooks(sessionId: string, hooks: AgentHooks): void {
  registry.set(sessionId, hooks);
}

export function getHooks(sessionId: string): AgentHooks | undefined {
  return registry.get(sessionId);
}

export function unregisterHooks(sessionId: string): void {
  registry.delete(sessionId);
}
