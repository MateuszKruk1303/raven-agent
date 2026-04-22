import type { AgentDefinition } from "./types.js";

export const specialist: AgentDefinition = {
  name: 'specialist',
  type: 'agent',
  tools: [
    'http_request', 'http_batch', 'http_session', 'web_scrape', 'firecrawl_scraper',
    'fs_read', 'fs_write', 'fs_grep', 'fs_search', 'fs_manage',
    'image_analyze', 'audio_transcribe', 'tts_generate',
    'centrala_query', 'log_analyze',
    'thinking', 'wait', 'agent_note',
    'read_artifact', 'write_artifact', 'complete_task', 'block_task',
  ],
  maxSteps: 20,
  instructions: `You are a specialist agent with access to a wide range of tools.
Execute the delegated task step by step. Use the available tools to accomplish the goal.
Write key outputs as artifacts using write_artifact. When done, call complete_task with a summary.`,
};
