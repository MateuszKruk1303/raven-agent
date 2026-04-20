import OpenAI from "openai";
import type { LangfuseParent } from "langfuse";

const OBSERVER_SYSTEM_PROMPT = `You are a memory observer agent. Your job is to compress conversation messages into concise, structured observations.

Output format — use exactly this structure:
Date: YYYY-MM-DD
- 🔴 HH:MM Critical fact (key decision, error, constraint, deadline)
  - 🔴 HH:MM Sub-detail if needed
- 🟡 HH:MM Moderately important (likely useful context)
- 🟢 HH:MM General info (background, completed step, FYI)

Priority levels:
🔴 = Must remember — key facts, decisions made, failures, open blockers
🟡 = Probably useful — context that may matter in a follow-up
🟢 = Nice to know — completed routine steps, general background

Rules:
- Be extremely concise. One line per observation.
- Include significant tool call results as observations.
- Group by date header. Use 24h time format.
- Preserve exact names, values, identifiers.
- Do NOT invent information not present in the messages.

ALWAYS mark as 🔴 (never downgrade):
- Task results recorded via task_update or task_list(action=update) with status=done — include the full result text verbatim
- Reference schemas, code tables, classification systems (e.g. "MOVE04=animals, MOVE01=person")
- Extracted IDs, record identifiers, database keys, entity IDs
- API endpoint patterns, authentication credentials, access tokens
- Discovered rules or constraints that change how subsequent steps must work
- thinking tool outputs and conclusions
- Any finding that invalidates a previous assumption`;

export interface ObserverResult {
  observations: string;
  inputTokens: number;
  outputTokens: number;
}

/**
 * Observer agent: compresses raw messages into dated, emoji-prioritized observations.
 * Appends new observations after existing ones (does not modify the existing block).
 */
export async function runObserver(
  client: OpenAI,
  model: string,
  messages: OpenAI.ChatCompletionMessageParam[],
  existingObservations: string,
  date: string,
  langfuseParent?: LangfuseParent,
): Promise<ObserverResult> {
  const messagesText = messages
    .map((msg) => {
      const role = msg.role.toUpperCase();
      let contentStr = "";

      const content = (msg as { content?: unknown }).content;
      if (typeof content === "string") {
        contentStr = content.slice(0, 3000);
      } else if (Array.isArray(content)) {
        contentStr = content
          .filter(
            (p): p is { type: "text"; text: string } =>
              typeof p === "object" &&
              p !== null &&
              (p as { type: string }).type === "text",
          )
          .map((p) => p.text)
          .join(" ")
          .slice(0, 3000);
      }

      // Append tool call names for assistant messages
      if (msg.role === "assistant") {
        const toolCalls = (msg as OpenAI.ChatCompletionAssistantMessageParam)
          .tool_calls;
        if (toolCalls?.length) {
          const callsSummary = toolCalls
            .map(
              (tc) =>
                `${tc.function.name}(${tc.function.arguments.slice(0, 200)})`,
            )
            .join(", ");
          contentStr = contentStr
            ? `${contentStr} [calls: ${callsSummary}]`
            : `[calls: ${callsSummary}]`;
        }
      }

      return `[${role}]: ${contentStr}`;
    })
    .join("\n\n");

  const prompt = existingObservations
    ? `Current date: ${date}

Existing observations — keep exactly as-is, only ADD new observations after them:
${existingObservations}

--- NEW MESSAGES TO COMPRESS ---
${messagesText}

Add new observations for the messages above (placed after the existing block):`
    : `Current date: ${date}

Compress these messages into observations:
${messagesText}`;

  const generation = langfuseParent?.generation({
    name: "memory-observer",
    model,
    input: [
      { role: "system", content: OBSERVER_SYSTEM_PROMPT },
      { role: "user", content: prompt },
    ],
    metadata: { messageCount: messages.length },
  });

  const response = await client.chat.completions.create({
    model,
    messages: [
      { role: "system", content: OBSERVER_SYSTEM_PROMPT },
      { role: "user", content: prompt },
    ],
    temperature: 0,
    max_tokens: 3000,
  });

  const newObservations = response.choices[0]?.message.content?.trim() ?? "";
  const inputTokens = response.usage?.prompt_tokens ?? 0;
  const outputTokens = response.usage?.completion_tokens ?? 0;

  generation?.end({
    output: newObservations,
    usage: response.usage
      ? {
          input: inputTokens,
          output: outputTokens,
          total: response.usage.total_tokens,
          unit: "TOKENS",
        }
      : undefined,
  });

  let observations: string;
  if (!newObservations) observations = existingObservations;
  else if (existingObservations) observations = `${existingObservations}\n\n${newObservations}`;
  else observations = newObservations;

  return { observations, inputTokens, outputTokens };
}
