import type { ToolCall, FunctionToolDefinition } from "../ai/types.js";
import type { DbActor, DbTask } from "../domain.js";
import type { Runtime } from "../runtime.js";
import type { RegisteredTool, ToolExecutionOutcome, LogFn } from "./types.js";
import { adaptLegacyTool } from "./legacy-adapter.js";

import { createActorTool } from "./actor/create.js";
import { delegateTaskTool } from "./task/delegate.js";
import { completeTaskTool } from "./task/complete.js";
import { blockTaskTool } from "./task/block.js";
import { readArtifactTool } from "./artifact/read.js";
import { writeArtifactTool } from "./artifact/write.js";

import agentNoteLegacy from "./agent-note.js";
import audioTranscribeLegacy from "./audio-transcribe.js";
import buddyLegacy from "./buddy.js";
import centralaQueryLegacy from "./centrala-query.js";
import firecrawlScraperLegacy from "./firecrawl-scraper.js";
import fsGrepLegacy from "./fs-grep.js";
import fsManageLegacy from "./fs-manage.js";
import fsReadLegacy from "./fs-read.js";
import fsSearchLegacy from "./fs-search.js";
import fsWriteLegacy from "./fs-write.js";
import httpBatchLegacy from "./http-batch.js";
import httpRequestLegacy from "./http-request.js";
import httpSessionLegacy from "./http-session.js";
import imageAnalyzeLegacy from "./image-analyze.js";
import logAnalyzeLegacy from "./log-analyze.js";
import waitLegacy from "./wait.js";
import webScrapeLegacy from "./web-scrape.js";
import thinkingLegacy from "./thinking.js";
import ttsGenerateLegacy from "./tts-generate.js";

export type { RegisteredTool, ToolExecutionOutcome, LogFn };
export type { FunctionToolDefinition } from "../ai/types.js";

export const GRAPH_TOOLS = ["create_actor", "delegate_task", "complete_task", "block_task", "read_artifact", "write_artifact"] as const;

const ALL_TOOLS: Record<string, RegisteredTool> = {
  create_actor: createActorTool,
  delegate_task: delegateTaskTool,
  complete_task: completeTaskTool,
  block_task: blockTaskTool,
  read_artifact: readArtifactTool,
  write_artifact: writeArtifactTool,

  agent_note: adaptLegacyTool(agentNoteLegacy),
  audio_transcribe: adaptLegacyTool(audioTranscribeLegacy),
  buddy: adaptLegacyTool(buddyLegacy),
  centrala_query: adaptLegacyTool(centralaQueryLegacy),
  firecrawl_scraper: adaptLegacyTool(firecrawlScraperLegacy),
  fs_grep: adaptLegacyTool(fsGrepLegacy),
  fs_manage: adaptLegacyTool(fsManageLegacy),
  fs_read: adaptLegacyTool(fsReadLegacy),
  fs_search: adaptLegacyTool(fsSearchLegacy),
  fs_write: adaptLegacyTool(fsWriteLegacy),
  http_batch: adaptLegacyTool(httpBatchLegacy),
  http_request: adaptLegacyTool(httpRequestLegacy),
  http_session: adaptLegacyTool(httpSessionLegacy),
  image_analyze: adaptLegacyTool(imageAnalyzeLegacy),
  log_analyze: adaptLegacyTool(logAnalyzeLegacy),
  wait: adaptLegacyTool(waitLegacy),
  web_scrape: adaptLegacyTool(webScrapeLegacy),
  thinking: adaptLegacyTool(thinkingLegacy),
  tts_generate: adaptLegacyTool(ttsGenerateLegacy),
};

export type ToolName = keyof typeof ALL_TOOLS;

export async function executeToolCall(
  call: ToolCall,
  task: DbTask,
  actor: DbActor,
  rt: Runtime,
  apiKey: string,
  log: LogFn,
): Promise<ToolExecutionOutcome> {
  const tool = ALL_TOOLS[call.name];
  if (!tool) throw new Error(`Unknown tool: ${call.name}`);
  return tool.handler({ call, task, actor, rt, apiKey, log });
}

export function getActorToolDefinitions(toolNames: string[]): FunctionToolDefinition[] {
  return toolNames
    .map(n => ALL_TOOLS[n])
    .filter((t): t is RegisteredTool => Boolean(t))
    .map(t => ({
      name: t.definition.name,
      description: t.definition.description,
      parameters: t.definition.parameters,
    }));
}

export function getAllToolIds(): string[] {
  return Object.keys(ALL_TOOLS);
}

export { ALL_TOOLS };
