import OpenAI from "openai";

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
- Do NOT invent information not present in the messages.`;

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
): Promise<string> {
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

  const response = await client.chat.completions.create({
    model,
    messages: [
      { role: "system", content: OBSERVER_SYSTEM_PROMPT },
      { role: "user", content: prompt },
    ],
    temperature: 0,
    max_tokens: 2000,
  });

  const newObservations = response.choices[0]?.message.content?.trim() ?? "";

  if (!newObservations) return existingObservations;
  if (existingObservations) return `${existingObservations}\n\n${newObservations}`;
  return newObservations;
}
