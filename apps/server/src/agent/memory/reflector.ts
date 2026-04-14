import OpenAI from "openai";

const REFLECTOR_SYSTEM_PROMPT = `You are a memory reflector agent. Your job is garbage-collect observations by removing outdated or irrelevant entries.

REMOVE observations that are:
- Completed/resolved with no future relevance
- Redundant with other observations (keep the most specific/recent one)
- Very old 🟢 entries unlikely to matter for the current task
- Steps that are done and have no ongoing impact

ALWAYS KEEP observations that are:
- 🔴 priority — never remove these
- Contain open questions, unresolved blockers, or future deadlines
- Reference key decisions that shape ongoing work
- Recent 🟡 entries (last 2 date groups)

Output only the cleaned observations, maintaining the exact same format:
Date: YYYY-MM-DD
- 🔴 HH:MM ...
- 🟡 HH:MM ...
- 🟢 HH:MM ...`;

/**
 * Reflector agent: garbage-collects the observations block when it exceeds the token threshold.
 * Removes redundant/completed entries while preserving critical information.
 */
export async function runReflector(
  client: OpenAI,
  model: string,
  observations: string,
): Promise<string> {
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

  return response.choices[0]?.message.content?.trim() ?? observations;
}
