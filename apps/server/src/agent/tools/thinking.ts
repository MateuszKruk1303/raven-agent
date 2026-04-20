import OpenAI from "openai";
import { env } from "@raven-agent/env/server";
import { getTrace } from "../langfuse-client.js";
import type { BuiltinTool } from "./types";

const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
const DEFAULT_MODEL = "openai/gpt-5.4";

const SYSTEM_PROMPT = `You are a focused reasoning assistant embedded inside an autonomous AI agent.
Your job is to help the agent pause, step back, and think clearly about its current situation.

When given a problem or context, you must:
1. Summarize what is actually known vs. assumed.
2. Identify what is unclear, missing, or potentially wrong.
3. Reason through the best approach step by step.
4. Produce a clear, actionable conclusion or recommended next action.

Be concise but thorough. Think out loud. Avoid restating the problem — get to the analysis immediately.`;

const thinkingTool: BuiltinTool = {
  id: "thinking",
  displayName: "Thinking",
  category: "utility",
  description:
    "Pause and think deeply about the current problem. Delegates reasoning to a smart model (GPT-5.4) that summarizes known facts, identifies gaps, reasons through options, and recommends a concrete next step.",
  definition: {
    type: "function",
    function: {
      name: "thinking",
      description:
        "Stop and think carefully before acting. Use this when you feel confused, stuck, or unsure how to proceed. " +
        "Provide the current context — what you know, what you've tried, what the goal is — and get back a structured analysis with a recommended next step. " +
        "This is NOT for producing a final answer — it is for reasoning through the situation.",
      parameters: {
        type: "object",
        properties: {
          context: {
            type: "string",
            description:
              "Everything relevant to the current situation: the task goal, what has been done so far, what results or errors were received, and what is unclear. Be thorough — the quality of the thinking depends on the quality of the context.",
          },
          question: {
            type: "string",
            description:
              "Optional specific question to focus the reasoning, e.g. 'Which of these two paths should I take?' or 'Why is the pathfinding returning no result?'",
          },
        },
        required: ["context"],
      },
    },
  },
  handler: async (args, context) => {
    const userContext = args.context as string;
    const question = args.question as string | undefined;

    const userMessage = question
      ? `${userContext}\n\n---\nFocus question: ${question}`
      : userContext;

    const client = new OpenAI({
      apiKey: env.OPENROUTER_API_KEY,
      baseURL: OPENROUTER_BASE_URL,
      defaultHeaders: {
        "HTTP-Referer": "http://localhost:3001",
        "X-Title": "raven-agent",
      },
    });

    const trace = getTrace(context.sessionId);
    const generation = trace?.generation({
      name: "thinking",
      model: DEFAULT_MODEL,
      input: { context: userContext, question },
    });

    let response: OpenAI.Chat.ChatCompletion;
    try {
      response = await client.chat.completions.create({
        model: DEFAULT_MODEL,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: userMessage },
        ],
        temperature: 0.4,
        max_tokens: 2048,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      generation?.end({ output: `error: ${msg}`, level: "ERROR" });
      return `Thinking tool error: ${msg}`;
    }

    const text = response.choices[0]?.message.content?.trim() ?? "";

    if (!text) {
      generation?.end({ output: "empty response", level: "WARNING" });
      return "Thinking returned an empty response.";
    }

    generation?.end({
      output: text,
      usage: response.usage
        ? {
            input: response.usage.prompt_tokens,
            output: response.usage.completion_tokens,
            total: response.usage.total_tokens,
            unit: "TOKENS",
          }
        : undefined,
    });

    return text;
  },
};

export default thinkingTool;
