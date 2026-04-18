export interface AgentDefinition {
  id: string;
  displayName: string;
  /** One-line description shown to the manager LLM in delegate_to_agent */
  description: string;
  systemPrompt: string;
  defaultModel: string;
  defaultMaxIterations: number;
  /** IDs of builtin tools available to this sub-agent */
  enabledToolIds: string[];
  /** Called once before runAgent — use to allocate resources (e.g. browser page) */
  setup?: (sessionId: string) => Promise<void>;
  /** Called once after runAgent (success or failure) — use to release resources */
  teardown?: (sessionId: string) => Promise<void>;
}
