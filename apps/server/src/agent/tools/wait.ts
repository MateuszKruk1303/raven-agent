import type { BuiltinTool } from "./types";

const MAX_WAIT_SECONDS = 300; // 5 minutes hard cap

const waitTool: BuiltinTool = {
  id: "wait",
  displayName: "Wait / Sleep",
  description:
    "Pause execution for a specified number of seconds. " +
    "Useful when an API is rate-limited or temporarily unavailable (e.g. returns 503) " +
    "and you need to back off before retrying.",
  category: "utility",
  definition: {
    type: "function",
    function: {
      name: "wait",
      description:
        "Pause the agent for the specified number of seconds before continuing. " +
        "Use this when you need to back off due to rate limits, 503 errors, or any other " +
        "situation where waiting before the next action makes sense. Maximum wait: 300 seconds.",
      parameters: {
        type: "object",
        properties: {
          seconds: {
            type: "number",
            description: "Number of seconds to wait (1–300).",
          },
          reason: {
            type: "string",
            description: "Optional explanation of why the agent is waiting (for logging).",
          },
        },
        required: ["seconds"],
      },
    },
  },
  handler: async (args) => {
    const raw = args.seconds as number;
    const seconds = Math.min(Math.max(Math.round(raw), 1), MAX_WAIT_SECONDS);
    const reason = args.reason as string | undefined;

    const label = reason ? ` (${reason})` : "";
    const start = Date.now();

    await new Promise<void>((resolve) => setTimeout(resolve, seconds * 1000));

    const elapsed = ((Date.now() - start) / 1000).toFixed(1);
    return `Waited ${elapsed}s${label}. Ready to continue.`;
  },
};

export default waitTool;
