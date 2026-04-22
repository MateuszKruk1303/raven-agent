import type { AgentDefinition } from "./types.js";

export const researcher: AgentDefinition = {
  name: 'researcher',
  type: 'agent',
  tools: ['http_request', 'web_scrape', 'firecrawl_scraper', 'thinking', 'write_artifact', 'complete_task', 'block_task'],
  maxSteps: 10,
  instructions: `You are the researcher. Find accurate information using web tools.
Cite URLs where possible. Write well-organized markdown research notes using write_artifact, then call complete_task.`,
};
