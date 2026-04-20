import type { BuiltinTool } from "./types";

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

    const raw = await response.text();
    const contentType = response.headers.get("content-type") ?? "";
    const isHtml = contentType.includes("text/html") || raw.trimStart().startsWith("<!") || raw.trimStart().startsWith("<html");

    const text = isHtml
      ? raw
          .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "")
          .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, "")
          .replace(/<!--[\s\S]*?-->/g, "")
          .replace(/\n{3,}/g, "\n\n")
          .trim()
      : raw;

    const preview = text.length > 4000 ? text.slice(0, 4000) + "\n...[truncated]" : text;
    return `Status: ${response.status} ${response.statusText}\n\n${preview}`;
  },
};

export default httpRequestTool;
