import OpenAI from "openai";
import type { LangfuseParent } from "langfuse";

const REFLECTOR_SYSTEM_PROMPT = `You are a memory reflector agent. Your job is garbage-collect observations by removing outdated or irrelevant entries.

REMOVE observations that are:
- Completed/resolved with no future relevance
- Redundant with other observations (keep the most specific/recent one)
- Very old 🟢 entries unlikely to matter for the current task
- Steps that are done and have no ongoing impact

ALWAYS KEEP observations that are:
- 🔴 priority — never remove these, ever
- Contain open questions, unresolved blockers, or future deadlines
- Reference key decisions that shape ongoing work
- Recent 🟡 entries (last 2 date groups)
- Task results (entries containing "Result:" or recorded via task completion) — these are anchors for the task plan
- Reference schemas, lookup tables, classification codes (e.g. API codes, status mappings, category systems)
- Extracted entity IDs, record identifiers, database keys
- Any entry that documents a discovered rule or constraint affecting how subsequent steps must behave

Output only the cleaned observations, maintaining the exact same format:
Date: YYYY-MM-DD
- 🔴 HH:MM ...
- 🟡 HH:MM ...
- 🟢 HH:MM ...`;

export interface ReflectorResult {
  observations: string;
  inputTokens: number;
  outputTokens: number;
}

/**
 * Reflector agent: garbage-collects the observations block when it exceeds the token threshold.
 * Removes redundant/completed entries while preserving critical information.
 */
export async function runReflector(
  client: OpenAI,
  model: string,
  observations: string,
  langfuseParent?: LangfuseParent,
): Promise<ReflectorResult> {
  const generation = langfuseParent?.generation({
    name: "memory-reflector",
    model,
    input: [
      { role: "system", content: REFLECTOR_SYSTEM_PROMPT },
      {
        role: "user",
        content: `Garbage-collect these observations, removing outdated or irrelevant entries:\n\n${observations}`,
      },
    ],
    metadata: { observationsLength: observations.length },
  });

  const response = await client.chat.completions.create({
    model,
    messages: [
      { role: "system", content: REFLECTOR_SYSTEM_PROMPT },
      {
        role: "user",
        content: `Garbage-collect these observations, removing outdated or irrelevant entries:\n\n${observations}`,
      },
    ],
    temperature: 0,
    max_tokens: 4000,
  });

  const result = response.choices[0]?.message.content?.trim() ?? observations;
  const inputTokens = response.usage?.prompt_tokens ?? 0;
  const outputTokens = response.usage?.completion_tokens ?? 0;

  generation?.end({
    output: result,
    usage: response.usage
      ? {
          input: inputTokens,
          output: outputTokens,
          total: response.usage.total_tokens,
          unit: "TOKENS",
        }
      : undefined,
  });

  return { observations: result, inputTokens, outputTokens };
}
