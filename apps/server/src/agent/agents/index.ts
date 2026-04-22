import { orchestrator } from './orchestrator.js';
import { researcher } from './researcher.js';
import { writer } from './writer.js';
import { specialist } from './specialist.js';

export type { AgentDefinition } from './types.js';

const agents: Record<string, import('./types.js').AgentDefinition> = {
  orchestrator,
  researcher,
  writer,
  specialist,
};

export const bootstrapAgents = ['orchestrator'] as const;
export const agentNames = Object.keys(agents);
export const getAgentDefinition = (name: string) => agents[name];
