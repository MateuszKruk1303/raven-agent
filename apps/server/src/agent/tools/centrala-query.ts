import { env } from "@raven-agent/env/server";
import type { BuiltinTool } from "./types";

const CENTRALA_URL = "https://hub.ag3nts.org/verify";

const centralaQueryTool: BuiltinTool = {
  id: "centrala_query",
  displayName: "Centrala Query",
  description: "Send an answer to the Centrala grading API (hub.ag3nts.org/verify) and get back the result or error",
  category: "network",
  definition: {
    type: "function",
    function: {
      name: "centrala_query",
      description:
        "Submit a task answer to the Centrala grading system at hub.ag3nts.org. " +
        "Provide the task name and the answer as a JSON-encoded value (string, number, array, or object). " +
        "The API returns {code, message} — code 0 means success, any other code is an error with a description in message.",
      parameters: {
        type: "object",
        properties: {
          task: {
            type: "string",
            description: 'Task identifier, e.g. "photos", "proxy", "mp3"',
          },
          answer_json: {
            type: "string",
            description:
              "The answer value serialized as JSON. Examples: " +
              '"Warsaw" → a JSON string (include the quotes), ' +
              "42 → a number, " +
              '["a","b"] → an array, ' +
              '{"url":"https://…"} → an object. ' +
              "Must be valid JSON.",
          },
        },
        required: ["task", "answer_json"],
      },
    },
  },
  handler: async (args) => {
    const task = args.task as string;
    const answerJson = args.answer_json as string;

    let answer: unknown;
    try {
      answer = JSON.parse(answerJson);
    } catch {
      return `Error: answer_json is not valid JSON: ${answerJson}`;
    }

    const payload = { apikey: env.CENTRALA_API_KEY, task, answer };

    let res: Response;
    try {
      res = await fetch(CENTRALA_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      return `Network error: ${err instanceof Error ? err.message : String(err)}`;
    }

    const text = await res.text();

    let parsed: { code?: number; message?: string } | null = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      // non-JSON response — return raw
    }

    if (parsed !== null && typeof parsed === "object") {
      const code = parsed.code ?? res.status;
      const message = parsed.message ?? "(no message)";

      if (code === 0) {
        return `SUCCESS (code 0): ${message}`;
      }

      return (
        `CENTRALA ERROR (code ${code}): ${message}\n` +
        `HTTP status: ${res.status}\n` +
        `Full response: ${JSON.stringify(parsed, null, 2)}`
      );
    }

    // Fallback: raw text
    const preview = text.length > 2000 ? text.slice(0, 2000) + "\n…[truncated]" : text;
    return `HTTP ${res.status}\n\n${preview}`;
  },
};

export default centralaQueryTool;
