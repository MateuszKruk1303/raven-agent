export type { BuiltinTool } from "./types";

import agentNoteTool from "./agent-note";
import buddyTool from "./buddy";
import requestConfirmationTool from "./request-confirmation";
import calculatorTool from "./calculator";
import centralaQueryTool from "./centrala-query";
import electricityBoardTool from "./electricity-board";
import firecrawlScraperTool from "./firecrawl-scraper";
import fsGrepTool from "./fs-grep";
import fsManageTool from "./fs-manage";
import fsReadTool from "./fs-read";
import fsSearchTool from "./fs-search";
import fsWriteTool from "./fs-write";
import httpRequestTool from "./http-request";
import imageAnalyzeTool from "./image-analyze";
import logAnalyzeTool from "./log-analyze";
import operatorNotesClassifierTool from "./operator-notes-classifier";
import pwdTool from "./pwd";
import taskUpdateTool from "./task-update";
import vmShellTool from "./vm-shell";
import railwayApiTool from "./railway-api";
import reactorRobotTool from "./reactor-robot";
import waitTool from "./wait";
import webScrapeTool from "./web-scrape";
import delegateToAgentTool from "./delegate-to-agent";
import { BROWSER_TOOLS } from "../agents/browser/tools";

const BUILTIN_TOOLS: Record<string, import("./types").BuiltinTool> = {
  // Memory tools
  agent_note: agentNoteTool,
  // Control tools
  request_confirmation: requestConfirmationTool,
  delegate_to_agent: delegateToAgentTool,
  // General tools
  buddy: buddyTool,
  http_request: httpRequestTool,
  web_scrape: webScrapeTool,
  calculator: calculatorTool,
  firecrawl_scraper: firecrawlScraperTool,
  image_analyze: imageAnalyzeTool,
  describe_image: imageAnalyzeTool, // alias for sessions using the old renamed key
  electricity_board: electricityBoardTool,
  centrala_query: centralaQueryTool,
  railway_api: railwayApiTool,
  reactor_robot: reactorRobotTool,
  wait: waitTool,
  // Filesystem tools (require FS_ROOT env var)
  pwd: pwdTool,
  fs_read: fsReadTool,
  fs_search: fsSearchTool,
  fs_grep: fsGrepTool,
  fs_write: fsWriteTool,
  fs_manage: fsManageTool,
  log_analyze: logAnalyzeTool,
  operator_notes_classifier: operatorNotesClassifierTool,
  task_update: taskUpdateTool,
  vm_shell: vmShellTool,
  // Browser tools (used by browser sub-agent)
  ...Object.fromEntries(BROWSER_TOOLS.map((t) => [t.id, t])),
};

export function getBuiltinTool(id: string) {
  return BUILTIN_TOOLS[id];
}

export function getAllBuiltinTools() {
  return Object.values(BUILTIN_TOOLS);
}

export { BUILTIN_TOOLS };
