export type { AgentDefinition } from "./types.js";

import browserAgent from "./browser/index.js";
import type { AgentDefinition } from "./types.js";

const AGENT_REGISTRY: Record<string, AgentDefinition> = {
  browser: browserAgent,
};

export function getAgent(id: string): AgentDefinition | undefined {
  return AGENT_REGISTRY[id];
}

export function getAllAgents(): AgentDefinition[] {
  return Object.values(AGENT_REGISTRY);
}

export { AGENT_REGISTRY };
