export type { BuiltinTool } from "./types";

import calculatorTool from "./calculator";
import centralaQueryTool from "./centrala-query";
import firecrawlScraperTool from "./firecrawl-scraper";
import httpRequestTool from "./http-request";
import imageAnalyzeTool from "./image-analyze";
import webScrapeTool from "./web-scrape";

const BUILTIN_TOOLS: Record<string, import("./types").BuiltinTool> = {
  http_request: httpRequestTool,
  web_scrape: webScrapeTool,
  calculator: calculatorTool,
  firecrawl_scraper: firecrawlScraperTool,
  image_analyze: imageAnalyzeTool,
  centrala_query: centralaQueryTool,
};

export function getBuiltinTool(id: string) {
  return BUILTIN_TOOLS[id];
}

export function getAllBuiltinTools() {
  return Object.values(BUILTIN_TOOLS);
}

export { BUILTIN_TOOLS };
