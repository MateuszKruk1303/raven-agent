import type OpenAI from "openai";

export interface BuiltinTool {
  id: string;
  displayName: string;
  description: string;
  category: string;
  definition: OpenAI.ChatCompletionTool;
  handler: (args: Record<string, unknown>) => Promise<string>;
}

const httpRequestTool: BuiltinTool = {
  id: "http_request",
  displayName: "HTTP Request",
  description: "Make HTTP GET or POST requests to external URLs",
  category: "network",
  definition: {
    type: "function",
    function: {
      name: "http_request",
      description: "Make an HTTP request to a URL and return the response",
      parameters: {
        type: "object",
        properties: {
          url: { type: "string", description: "The URL to request" },
          method: {
            type: "string",
            enum: ["GET", "POST", "PUT", "DELETE"],
            description: "HTTP method (default: GET)",
          },
          headers: {
            type: "object",
            description: "Optional HTTP headers as key-value pairs",
          },
          body: { type: "string", description: "Request body for POST/PUT requests" },
        },
        required: ["url"],
      },
    },
  },
  handler: async (args) => {
    const url = args.url as string;
    const method = (args.method as string | undefined) ?? "GET";
    const headers = (args.headers as Record<string, string> | undefined) ?? {};
    const body = args.body as string | undefined;

    const response = await fetch(url, {
      method,
      headers: { "User-Agent": "raven-agent/1.0", ...headers },
      body: body ?? undefined,
      signal: AbortSignal.timeout(15000),
    });

    const text = await response.text();
    const preview = text.length > 2000 ? text.slice(0, 2000) + "\n...[truncated]" : text;
    return `Status: ${response.status} ${response.statusText}\n\n${preview}`;
  },
};

const webScrapeTool: BuiltinTool = {
  id: "web_scrape",
  displayName: "Web Scrape",
  description: "Fetch a webpage and extract readable text content",
  category: "network",
  definition: {
    type: "function",
    function: {
      name: "web_scrape",
      description: "Fetch a webpage and return its text content with links",
      parameters: {
        type: "object",
        properties: {
          url: { type: "string", description: "The URL of the webpage to scrape" },
          extract_links: {
            type: "boolean",
            description: "Whether to include a list of links found on the page (default: false)",
          },
        },
        required: ["url"],
      },
    },
  },
  handler: async (args) => {
    const url = args.url as string;
    const extractLinks = (args.extract_links as boolean | undefined) ?? false;

    const response = await fetch(url, {
      headers: { "User-Agent": "raven-agent/1.0" },
      signal: AbortSignal.timeout(15000),
    });

    const html = await response.text();

    const text = html
      .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, "")
      .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/\s+/g, " ")
      .trim();

    const preview = text.length > 3000 ? text.slice(0, 3000) + "\n...[truncated]" : text;
    let result = `URL: ${url}\nStatus: ${response.status}\n\n${preview}`;

    if (extractLinks) {
      const linkRegex = /href=["']([^"']+)["']/gi;
      const links: string[] = [];
      let match;
      while ((match = linkRegex.exec(html)) !== null && links.length < 50) {
        const href = match[1];
        if (href && !href.startsWith("#") && !href.startsWith("javascript:")) {
          try {
            links.push(new URL(href, url).toString());
          } catch {
            // skip invalid
          }
        }
      }
      const uniqueLinks = [...new Set(links)];
      result += `\n\n--- Links found (${uniqueLinks.length}) ---\n${uniqueLinks.join("\n")}`;
    }

    return result;
  },
};

const calculatorTool: BuiltinTool = {
  id: "calculator",
  displayName: "Calculator",
  description: "Evaluate mathematical expressions",
  category: "utility",
  definition: {
    type: "function",
    function: {
      name: "calculator",
      description: "Evaluate a mathematical expression and return the result",
      parameters: {
        type: "object",
        properties: {
          expression: {
            type: "string",
            description: "Mathematical expression to evaluate (e.g. '2 + 2 * 3')",
          },
        },
        required: ["expression"],
      },
    },
  },
  handler: async (args) => {
    const expr = args.expression as string;
    try {
      const sanitized = expr.replace(/[^0-9+\-*/().%, ]/g, "");
      if (!sanitized) throw new Error("Invalid expression");
      // eslint-disable-next-line @typescript-eslint/no-implied-eval
      const result = Function(`"use strict"; return (${sanitized})`)();
      return `${expr} = ${result}`;
    } catch {
      return `Error evaluating: ${expr}`;
    }
  },
};

const BUILTIN_TOOLS: Record<string, BuiltinTool> = {
  http_request: httpRequestTool,
  web_scrape: webScrapeTool,
  calculator: calculatorTool,
};

export function getBuiltinTool(id: string): BuiltinTool | undefined {
  return BUILTIN_TOOLS[id];
}

export function getAllBuiltinTools(): BuiltinTool[] {
  return Object.values(BUILTIN_TOOLS);
}

export { BUILTIN_TOOLS };
