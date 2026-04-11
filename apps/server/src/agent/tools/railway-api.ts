import { env } from "@raven-agent/env/server";
import type { BuiltinTool } from "./types";

const CENTRALA_URL = "https://hub.ag3nts.org/verify";
const TASK = "railway";

// Retry with exponential back-off on 503 / rate-limit responses.
async function postWithRetry(
  payload: unknown,
  maxAttempts = 5,
): Promise<{ status: number; body: string }> {
  let delay = 2000;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let res: Response;
    try {
      res = await fetch(CENTRALA_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (err) {
      if (attempt === maxAttempts) throw err;
      await new Promise((r) => setTimeout(r, delay));
      delay = Math.min(delay * 2, 30_000);
      continue;
    }

    if (res.status === 503 || res.status === 429) {
      if (attempt === maxAttempts) {
        return { status: res.status, body: await res.text() };
      }
      await new Promise((r) => setTimeout(r, delay));
      delay = Math.min(delay * 2, 30_000);
      continue;
    }

    return { status: res.status, body: await res.text() };
  }
  throw new Error("Unreachable");
}

const railwayApiTool: BuiltinTool = {
  id: "railway_api",
  displayName: "Railway API",
  description:
    "Interact with the undocumented Railway API at hub.ag3nts.org. " +
    "Start with action=help to get documentation, then use discovered actions to activate route X-01. " +
    "Handles 503/rate-limit retries automatically.",
  category: "network",
  definition: {
    type: "function",
    function: {
      name: "railway_api",
      description:
        "Call the Railway API (task=railway) at hub.ag3nts.org/verify. " +
        'Use action="help" first to discover available actions, then call the appropriate ' +
        "actions to activate train route X-01. " +
        "The API is intentionally overloaded and may return 503 — retries are handled automatically.",
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            description: 'The action to invoke, e.g. "help", "status", "activate", etc.',
          },
          params: {
            type: "object",
            description:
              "Additional parameters required by the action (discovered via help). " +
              "Pass as a key-value object; will be merged into the answer payload.",
          },
        },
        required: ["action"],
      },
    },
  },
  handler: async (args) => {
    const action = args.action as string;
    const params = (args.params as Record<string, unknown> | undefined) ?? {};

    const answer = { action, ...params };
    const payload = { apikey: env.CENTRALA_API_KEY, task: TASK, answer };

    let result: { status: number; body: string };
    try {
      result = await postWithRetry(payload);
    } catch (err) {
      return `Network error after retries: ${err instanceof Error ? err.message : String(err)}`;
    }

    const { status, body } = result;

    let pretty: string;
    try {
      pretty = JSON.stringify(JSON.parse(body), null, 2);
    } catch {
      pretty = body;
    }

    const preview = pretty.length > 3000 ? pretty.slice(0, 3000) + "\n…[truncated]" : pretty;
    return `HTTP ${status}\n\n${preview}`;
  },
};

export default railwayApiTool;
