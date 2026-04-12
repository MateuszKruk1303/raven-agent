import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { db } from "@raven-agent/db";
import { agentLogs, agentSessions, mcpServers } from "@raven-agent/db/schema";
import { eq, inArray } from "drizzle-orm";
import type { EventEmitter } from "events";
import OpenAI from "openai";
import { getOrCreateEmitter, removeEmitter } from "./emitter.js";
import { UserStopError } from "./errors.js";
import { getBuiltinTool } from "./tools/index.js";
import type { ToolContext } from "./tools/types.js";
import { removeContext, updateContext } from "./context-store.js";

// ── Model pricing (USD per million tokens) ───────────────────────────────────
const MODEL_PRICES: Record<string, { inputPerM: number; outputPerM: number }> = {
  "openai/gpt-4o-mini":                    { inputPerM: 0.15,   outputPerM: 0.60  },
  "openai/gpt-5-mini":                     { inputPerM: 0.25,   outputPerM: 2.00  },
  "openai/gpt-5.4-mini":                   { inputPerM: 0.75,   outputPerM: 4.50  },
  "openai/gpt-oss-120b":                   { inputPerM: 0.039,  outputPerM: 0.19  },
  "google/gemini-2.5-flash-lite":          { inputPerM: 0.10,   outputPerM: 0.40  },
  "google/gemini-2.5-flash":               { inputPerM: 0.30,   outputPerM: 2.50  },
  "google/gemini-3-flash-preview":         { inputPerM: 0.50,   outputPerM: 3.00  },
  "anthropic/claude-haiku-4-5":            { inputPerM: 1.00,   outputPerM: 5.00  },
  "x-ai/grok-4.1-fast":                   { inputPerM: 0.20,   outputPerM: 0.50  },
  "deepseek/deepseek-v3.2":               { inputPerM: 0.26,   outputPerM: 0.38  },
  "minimax/minimax-m2.7":                 { inputPerM: 0.30,   outputPerM: 1.20  },
  "moonshotai/kimi-k2.5":                 { inputPerM: 0.3827, outputPerM: 1.72  },
  "nvidia/nemotron-3-super-120b-a12b:free": { inputPerM: 0.00,  outputPerM: 0.00  },
  "z-ai/glm-5":                           { inputPerM: 0.72,   outputPerM: 2.30  },
};

const DEFAULT_MAX_ITERATIONS = 30;
const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

// ── Tool retry constants ─────────────────────────────────────────────────────
// Delays between normal error retries (attempt 1→2, 2→3)
const RETRY_DELAYS_MS: number[] = [10_000, 20_000];
// Delays between rate-limit retries (attempt 1→2, 2→3)
const RATE_LIMIT_DELAYS_MS: number[] = [30_000, 60_000];

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function isRateLimitError(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes("429") ||
    lower.includes("rate limit") ||
    lower.includes("too many requests") ||
    lower.includes("quota exceeded")
  );
}

type LogFn = (type: string, payload: Record<string, unknown>) => Promise<void>;
type ToolHandler = (args: Record<string, unknown>, context: ToolContext) => Promise<string>;

async function waitForUserAction(
  emitter: EventEmitter,
  signal: AbortSignal,
): Promise<"stop" | "retry"> {
  return new Promise((resolve, reject) => {
    const onAction = (action: string) => {
      cleanup();
      resolve(action === "retry" ? "retry" : "stop");
    };
    const onAbort = () => {
      cleanup();
      reject(new UserStopError());
    };
    const cleanup = () => {
      emitter.off("user_action", onAction);
      signal.removeEventListener("abort", onAbort);
    };
    emitter.on("user_action", onAction);
    signal.addEventListener("abort", onAbort);
  });
}

async function executeToolWithRetry(
  handler: ToolHandler,
  args: Record<string, unknown>,
  context: ToolContext,
  toolName: string,
  log: LogFn,
  emitter: EventEmitter,
  signal: AbortSignal,
): Promise<string> {
  const maxAttempts = 3;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await handler(args, context);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const rateLimit = isRateLimitError(message);

      if (attempt < maxAttempts) {
        const idx = attempt - 1;
        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
        const delayMs: number = rateLimit
          ? (RATE_LIMIT_DELAYS_MS[idx] ?? RATE_LIMIT_DELAYS_MS.at(-1)!)
          : (RETRY_DELAYS_MS[idx] ?? RETRY_DELAYS_MS.at(-1)!);
        const reason = rateLimit ? "rate-limit detected" : "tool error";
        await log("tool_retry", {
          name: toolName,
          attempt,
          maxAttempts,
          error: message,
          retryInSeconds: delayMs / 1000,
          reason,
        });
        await sleep(delayMs);
      } else {
        // All automatic retries exhausted — ask the user what to do
        await log("awaiting_user_action", {
          toolName,
          error: message,
          attemptsMade: maxAttempts,
        });

        const action = await waitForUserAction(emitter, signal);

        if (action === "stop") {
          throw new UserStopError();
        }

        // Retry once more on user request
        await log("tool_retry", {
          name: toolName,
          attempt: maxAttempts + 1,
          maxAttempts: maxAttempts + 1,
          error: message,
          retryInSeconds: 0,
          reason: "user requested retry",
        });
        try {
          return await handler(args, context);
        } catch (retryErr) {
          const retryMessage = retryErr instanceof Error ? retryErr.message : String(retryErr);
          return `Error: ${retryMessage}`;
        }
      }
    }
  }
  // Unreachable, but TypeScript needs it
  return "Error: unexpected retry exhaustion";
}

/**
 * Sanitize messages before storing in PostgreSQL JSONB.
 * Strips null bytes and truncates oversized string fields that could cause
 * "invalid byte sequence" or "value too long" errors.
 */
function sanitizeMessagesForStorage(
  messages: OpenAI.ChatCompletionMessageParam[],
): OpenAI.ChatCompletionMessageParam[] {
  const MAX_CONTENT_LENGTH = 50_000;

  const sanitizeString = (s: string): string => {
    // Remove null bytes and other control chars that break JSONB
    // eslint-disable-next-line no-control-regex
    const cleaned = s.replace(/\u0000/g, "").replace(/[\x01-\x08\x0b\x0c\x0e-\x1f]/g, "");
    if (cleaned.length > MAX_CONTENT_LENGTH) {
      return cleaned.slice(0, MAX_CONTENT_LENGTH) + "…[truncated for storage]";
    }
    return cleaned;
  };

  return messages.map((msg) => {
    if (typeof (msg as { content?: unknown }).content === "string") {
      return { ...msg, content: sanitizeString((msg as { content: string }).content) };
    }
    return msg;
  });
}

export async function runAgent(sessionId: string, openrouterApiKey: string) {
  const emitter = getOrCreateEmitter(sessionId);

  const log = async (type: string, payload: Record<string, unknown>) => {
    const entry = {
      id: crypto.randomUUID(),
      sessionId,
      type,
      payload,
      timestamp: new Date(),
    };
    try {
      await db.insert(agentLogs).values(entry);
    } catch {
      // non-fatal
    }
    emitter.emit("log", { ...entry, timestamp: entry.timestamp.toISOString() });
  };

  const [session] = await db
    .select()
    .from(agentSessions)
    .where(eq(agentSessions.id, sessionId));

  if (!session) {
    emitter.emit("done", {});
    return;
  }

  await db
    .update(agentSessions)
    .set({ status: "running" })
    .where(eq(agentSessions.id, sessionId));

  let aborted = false;
  const abortController = new AbortController();
  const onStop = () => {
    aborted = true;
    abortController.abort();
  };
  emitter.once("stop", onStop);

  const model = session.model ?? "google/gemini-2.5-flash";
  const maxIterations = session.maxIterations ?? DEFAULT_MAX_ITERATIONS;
  const prices = MODEL_PRICES[model] ?? null;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;

  const client = new OpenAI({
    apiKey: openrouterApiKey,
    baseURL: OPENROUTER_BASE_URL,
    defaultHeaders: {
      "HTTP-Referer": "http://localhost:3001",
      "X-Title": "raven-agent",
    },
  });

  const mcpClients: Client[] = [];
  // Hoisted so the finally block can save the latest messages even on abort/error
  let messages: OpenAI.ChatCompletionMessageParam[] = [];

  try {
    const tools: OpenAI.ChatCompletionTool[] = [];
    const toolHandlers = new Map<
      string,
      (args: Record<string, unknown>, context: ToolContext) => Promise<string>
    >();

    // Built-in tools
    const enabledToolIds = JSON.parse(session.enabledToolIds) as string[];
    for (const toolId of enabledToolIds) {
      const tool = getBuiltinTool(toolId);
      if (tool) {
        tools.push(tool.definition);
        toolHandlers.set(tool.definition.function.name, tool.handler);
      }
    }

    // MCP tools — convert MCP schema to OpenAI tool format
    const enabledMcpIds = JSON.parse(session.enabledMcpServerIds) as string[];
    if (enabledMcpIds.length > 0) {
      const servers = await db
        .select()
        .from(mcpServers)
        .where(inArray(mcpServers.id, enabledMcpIds));

      for (const server of servers) {
        if (!server.url) continue;
        try {
          const mcpClient = new Client({
            name: "raven-agent",
            version: "1.0.0",
          });
          const transport = new StreamableHTTPClientTransport(
            new URL(server.url),
          );
          await mcpClient.connect(transport as never);
          const { tools: mcpTools } = await mcpClient.listTools();

          for (const t of mcpTools) {
            const openAiTool: OpenAI.ChatCompletionTool = {
              type: "function",
              function: {
                name: t.name,
                description: t.description ?? "",
                parameters: t.inputSchema as OpenAI.FunctionParameters,
              },
            };
            tools.push(openAiTool);
            const capturedClient = mcpClient;
            toolHandlers.set(t.name, async (args, _context) => {
              const result = await capturedClient.callTool({
                name: t.name,
                arguments: args,
              });
              const content = result.content as Array<{
                type: string;
                text?: string;
              }>;
              return content
                .filter((c) => c.type === "text")
                .map((c) => c.text ?? "")
                .join("\n");
            });
          }

          mcpClients.push(mcpClient);
          await log("info", {
            message: `Connected to MCP: ${server.name} (${mcpTools.length} tools)`,
          });
        } catch (err) {
          await log("error", {
            context: `MCP connect: ${server.name}`,
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    await log("info", {
      message: `Agent started — model: ${model}, tools: ${tools.length}, maxIterations: ${maxIterations}`,
      model,
      tools: tools.map((t) => t.function.name),
    });

    // Use persisted messages for continuation, or build fresh from session data
    const storedMessages = Array.isArray(session.messagesJson) && session.messagesJson.length > 0
      ? session.messagesJson as OpenAI.ChatCompletionMessageParam[]
      : null;

    messages = storedMessages ?? [
      { role: "system", content: session.systemPromptContent },
      { role: "user", content: session.task },
    ];

    let finalResponse = "";

    for (let iteration = 1; iteration <= maxIterations; iteration++) {
      if (aborted) break;
      await log("iteration", { i: iteration, max: maxIterations });

      // Snapshot the messages being sent to the LLM (truncate long content for storage)
      const snapshotMessages = messages.map((msg) => {
        const content = (msg as { content?: unknown }).content;
        if (typeof content === "string" && content.length > 3000) {
          return { ...msg, content: content.slice(0, 3000) + "…[truncated]" };
        }
        return msg;
      });
      updateContext(sessionId, iteration, snapshotMessages);
      emitter.emit("log", {
        id: crypto.randomUUID(),
        sessionId,
        type: "context_snapshot",
        payload: {
          iteration,
          messageCount: messages.length,
          messages: snapshotMessages,
        },
        timestamp: new Date().toISOString(),
      });

      const response = await client.chat.completions.create(
        {
          model,
          messages,
          tools: tools.length > 0 ? tools : undefined,
          tool_choice: tools.length > 0 ? "auto" : undefined,
        },
        { signal: abortController.signal, timeout: 120_000 },
      );

      // Track token usage
      if (response.usage) {
        const inputTokens = response.usage.prompt_tokens ?? 0;
        const outputTokens = response.usage.completion_tokens ?? 0;
        totalInputTokens += inputTokens;
        totalOutputTokens += outputTokens;
        const iterCostUsd = prices
          ? (inputTokens * prices.inputPerM + outputTokens * prices.outputPerM) / 1_000_000
          : null;
        const totalCostUsd = prices
          ? (totalInputTokens * prices.inputPerM + totalOutputTokens * prices.outputPerM) / 1_000_000
          : null;
        await log("token_usage", {
          iteration,
          inputTokens,
          outputTokens,
          totalInputTokens,
          totalOutputTokens,
          iterCostUsd,
          totalCostUsd,
        });
      }

      const choice = response.choices[0];
      if (!choice) break;

      const assistantMessage = choice.message;
      messages.push(assistantMessage);

      if (assistantMessage.content?.trim()) {
        await log("llm_message", {
          role: "assistant",
          content: assistantMessage.content,
        });
        finalResponse = assistantMessage.content;
      }

      // Stop if no tool calls or model said stop
      if (
        choice.finish_reason === "stop" ||
        !assistantMessage.tool_calls?.length
      ) {
        break;
      }

      // Execute tool calls
      for (const toolCall of assistantMessage.tool_calls) {
        if (toolCall.type !== "function") continue;
        if (aborted) break;

        let result: string;
        let args: Record<string, unknown> = {};

        try {
          args = JSON.parse(toolCall.function.arguments) as Record<
            string,
            unknown
          >;
          await log("tool_call", { name: toolCall.function.name, args });

          const handler = toolHandlers.get(toolCall.function.name);
          if (!handler)
            throw new Error(`Unknown tool: ${toolCall.function.name}`);

          result = await executeToolWithRetry(
            handler,
            args,
            { sessionId, log, signal: abortController.signal },
            toolCall.function.name,
            log,
            emitter,
            abortController.signal,
          );

          await log("tool_result", {
            name: toolCall.function.name,
            result: result.length > 800 ? result.slice(0, 800) + "…" : result,
          });
        } catch (err) {
          if (err instanceof UserStopError) {
            aborted = true;
            abortController.abort();
            break;
          }
          result = `Error: ${err instanceof Error ? err.message : String(err)}`;
          await log("error", {
            context: toolCall.function.name,
            message: result,
          });
          messages.push({
            role: "tool",
            tool_call_id: toolCall.id,
            content: result,
          });
          continue;
        }

        messages.push({
          role: "tool",
          tool_call_id: toolCall.id,
          content: result,
        });
      }
    }

    if (!aborted) {
      const sanitizedMessages = sanitizeMessagesForStorage(messages);
      try {
        await db
          .update(agentSessions)
          .set({ status: "completed", result: finalResponse, messagesJson: sanitizedMessages })
          .where(eq(agentSessions.id, sessionId));
      } catch (dbErr) {
        const dbErrMsg = dbErr instanceof Error ? dbErr.message : String(dbErr);
        await log("error", { context: "db_save_messages", message: `Failed to save messages to DB: ${dbErrMsg}` });
        // Retry without messages
        await db
          .update(agentSessions)
          .set({ status: "completed", result: finalResponse })
          .where(eq(agentSessions.id, sessionId));
      }
      await log("response", { message: finalResponse });
    }
  } catch (err) {
    // aborted = true means the throw came from AbortController — not a real error
    if (!aborted) {
      const message = err instanceof Error ? err.message : String(err);
      await db
        .update(agentSessions)
        .set({ status: "error", result: message })
        .where(eq(agentSessions.id, sessionId));
      await log("error", { context: "agent", message });
    }
  } finally {
    emitter.off("stop", onStop);
    if (aborted) {
      await db
        .update(agentSessions)
        .set({ status: "stopped", messagesJson: sanitizeMessagesForStorage(messages) })
        .where(eq(agentSessions.id, sessionId))
        .catch(() => {});
      await log("info", { message: "Agent stopped by user" }).catch(() => {});
    }
    for (const c of mcpClients) {
      await c.close().catch(() => {});
    }
    emitter.emit("done", {});
    setTimeout(() => removeEmitter(sessionId), 5000);
    // Keep context snapshot available for 10 min after session ends
    setTimeout(() => removeContext(sessionId), 600_000);
  }
}
