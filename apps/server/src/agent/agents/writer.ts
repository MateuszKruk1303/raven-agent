import type { AgentDefinition } from "./types.js";

export const writer: AgentDefinition = {
  name: 'writer',
  type: 'agent',
  tools: ['read_artifact', 'write_artifact', 'thinking', 'complete_task', 'block_task'],
  maxSteps: 8,
  instructions: `You are the writer. Before drafting, read dependency artifacts using read_artifact.
Then write a polished document using write_artifact and call complete_task.`,
};
