import type { BuiltinTool } from "./types";

interface BatchRequest {
  url: string;
  method?: "GET" | "POST" | "PUT" | "DELETE";
  headers?: Record<string, string>;
  body?: string;
  id?: string;
}

const httpBatchTool: BuiltinTool = {
  id: "http_batch",
  displayName: "HTTP Batch",
  description: "Make multiple HTTP requests in parallel and return all results at once",
  category: "network",
  definition: {
    type: "function",
    function: {
      name: "http_batch",
      description:
        "Execute multiple HTTP requests in parallel (using Promise.all) and return all responses at once. Use this when you need to fire multiple independent API calls simultaneously to save time.",
      parameters: {
        type: "object",
        properties: {
          requests: {
            type: "array",
            description: "List of HTTP requests to execute in parallel",
            items: {
              type: "object",
              properties: {
                id: {
                  type: "string",
                  description: "Optional identifier to label this request in the response",
                },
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
        required: ["requests"],
      },
    },
  },
  handler: async (args) => {
    const requests = args.requests as BatchRequest[];

    const execute = async (req: BatchRequest, index: number) => {
      const label = req.id ?? `request_${index}`;
      try {
        const response = await fetch(req.url, {
          method: req.method ?? "GET",
          headers: { "User-Agent": "raven-agent/1.0", ...(req.headers ?? {}) },
          body: req.body ?? undefined,
          signal: AbortSignal.timeout(15000),
        });

        const raw = await response.text();
        const contentType = response.headers.get("content-type") ?? "";
        const isHtml =
          contentType.includes("text/html") ||
          raw.trimStart().startsWith("<!") ||
          raw.trimStart().startsWith("<html");

        const text = isHtml
          ? raw
              .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "")
              .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, "")
              .replace(/<!--[\s\S]*?-->/g, "")
              .replace(/\n{3,}/g, "\n\n")
              .trim()
          : raw;

        const preview = text.length > 20000 ? text.slice(0, 20000) + "\n...[truncated]" : text;
        return `[${label}] Status: ${response.status} ${response.statusText}\n${preview}`;
      } catch (err) {
        return `[${label}] Error: ${err instanceof Error ? err.message : String(err)}`;
      }
    };

    const results = await Promise.all(requests.map((req, i) => execute(req, i)));
    return results.join("\n\n---\n\n");
  },
};

export default httpBatchTool;
