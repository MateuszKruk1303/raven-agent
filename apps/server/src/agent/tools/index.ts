export type { BuiltinTool } from "./types";

import agentNoteTool from "./agent-note";
import buddyTool from "./buddy";
import centralaQueryTool from "./centrala-query";
import firecrawlScraperTool from "./firecrawl-scraper";
import fsGrepTool from "./fs-grep";
import fsManageTool from "./fs-manage";
import fsReadTool from "./fs-read";
import fsSearchTool from "./fs-search";
import fsWriteTool from "./fs-write";
import httpRequestTool from "./http-request";
import httpSessionTool from "./http-session";
import imageAnalyzeTool from "./image-analyze";
import logAnalyzeTool from "./log-analyze";
import taskUpdateTool from "./task-update";
import taskListTool from "./task-list";
import waitTool from "./wait";
import webScrapeTool from "./web-scrape";
import thinkingTool from "./thinking";

const BUILTIN_TOOLS: Record<string, import("./types").BuiltinTool> = {
  // Memory tools
  agent_note: agentNoteTool,
  // Control tools
  // General tools
  thinking: thinkingTool,
  buddy: buddyTool,
  http_request: httpRequestTool,
  http_session: httpSessionTool,
  web_scrape: webScrapeTool,
  firecrawl_scraper: firecrawlScraperTool,
  image_analyze: imageAnalyzeTool,
  describe_image: imageAnalyzeTool, // alias for sessions using the old renamed key
  centrala_query: centralaQueryTool,
  wait: waitTool,
  // Filesystem tools (require FS_ROOT env var)
  fs_read: fsReadTool,
  fs_search: fsSearchTool,
  fs_grep: fsGrepTool,
  fs_write: fsWriteTool,
  fs_manage: fsManageTool,
  log_analyze: logAnalyzeTool,
  task_update: taskUpdateTool,
  task_list: taskListTool,
};

export function getBuiltinTool(id: string) {
  return BUILTIN_TOOLS[id];
}

export function getAllBuiltinTools() {
  return Object.values(BUILTIN_TOOLS);
}

export { BUILTIN_TOOLS };
