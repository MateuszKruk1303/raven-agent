import { db } from "@raven-agent/db";
import { agentLogs, agentNotes, agentSessions, agentTasks } from "@raven-agent/db/schema";
import type { TaskPriority, TaskStatus } from "@raven-agent/db/schema";
import { asc, eq, like } from "drizzle-orm";
import type { EventEmitter } from "events";
import OpenAI from "openai";
import { getOrCreateEmitter, removeEmitter } from "./emitter.js";
import { UserStopError } from "./errors.js";
import { getHooks, unregisterHooks } from "./hooks.js";
export { registerHooks } from "./hooks.js";
export type { AgentHooks } from "./hooks.js";
import { createMemoryManager, type MemoryManager } from "./memory/manager.js";
import type { MemoryConfig } from "./memory/types.js";
import { getBuiltinTool } from "./tools/index.js";
import type { ToolContext } from "./tools/types.js";
import { createSessionLogger, type SessionLogger } from "./session-logger.js";
import { createTrace, flushTrace } from "./langfuse-client.js";
import { scoreSession } from "./evaluator.js";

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
// For noUserAction tools: 1 retry after 5 s, then return error string
const NO_USER_ACTION_RETRY_DELAY_MS = 5_000;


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
  noUserAction = false,
): Promise<string> {
  // noUserAction tools: 1 retry after 5 s, then return error string (never block)
  if (noUserAction) {
    try {
      return await handler(args, context);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await log("tool_retry", {
        name: toolName,
        attempt: 1,
        maxAttempts: 2,
        error: message,
        retryInSeconds: NO_USER_ACTION_RETRY_DELAY_MS / 1000,
        reason: "tool error",
      });
      await sleep(NO_USER_ACTION_RETRY_DELAY_MS);
      try {
        return await handler(args, context);
      } catch (retryErr) {
        const retryMessage = retryErr instanceof Error ? retryErr.message : String(retryErr);
        return JSON.stringify({ status: "error", error: retryMessage });
      }
    }
  }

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

// ── Task plan helpers ─────────────────────────────────────────────────────────

type AgentTask = {
  id: string;
  title: string;
  description: string;
  status: TaskStatus;
  dependsOn: string[];
  priority: TaskPriority;
  result: string | null;
  taskOrder: number;
};

function buildTaskPlanSection(tasks: AgentTask[]): string {
  if (tasks.length === 0) return "";

  const done = tasks.filter((t) => t.status === "done").length;
  const ICON: Record<TaskStatus, string> = {
    pending: "⬜",
    in_progress: "🔄",
    done: "✅",
    blocked: "🚫",
    skipped: "⏭️",
  };

  const lines: string[] = [
    `## TASK PLAN (${done}/${tasks.length} completed)`,
    "",
    "Work through tasks in order. Respect dependencies (a task can only start when all its `requires` tasks are done).",
    "Use the `task_update` tool to mark each task as `in_progress` when you start it, and `done` (with result summary) when you finish.",
    "When all tasks are complete, write a final summary.",
    "",
  ];

  for (const task of tasks) {
    const icon = ICON[task.status] ?? "?";
    const deps =
      task.dependsOn.length > 0 ? ` | requires: ${task.dependsOn.join(", ")}` : "";
    lines.push(`${icon} [${task.id}] ${task.title}${deps}`);
    if (task.description) {
      lines.push(`   ${task.description}`);
    }
    if (task.result) {
      lines.push(`   → ${task.result}`);
    }
  }

  return lines.join("\n");
}

/**
 * Returns tasks eligible to start: pending tasks whose dependencies are all done.
 */
function getEligibleTasks(tasks: AgentTask[]): AgentTask[] {
  const doneIds = new Set(tasks.filter((t) => t.status === "done").map((t) => t.id));
  return tasks.filter(
    (t) =>
      t.status === "pending" &&
      t.dependsOn.every((dep) => doneIds.has(dep)),
  );
}

function buildErrorNotesSection(notes: Array<{ namespace: string; key: string; content: string; importance: string }>): string {
  if (notes.length === 0) return "";

  const lines = [
    "## LEARNED ERROR PATTERNS",
    "These are documented errors from previous sessions. Avoid repeating them.",
    "",
  ];

  for (const n of notes) {
    const toolName = n.namespace.replace(/^errors:/, "");
    lines.push(`• [${toolName}] ${n.key}: ${n.content}`);
  }

  return lines.join("\n");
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

  let fileLogger: SessionLogger | null = null;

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
    fileLogger?.write(type, payload);
  };

  const [session] = await db
    .select()
    .from(agentSessions)
    .where(eq(agentSessions.id, sessionId));

  if (!session) {
    emitter.emit("done", {});
    return;
  }

  const model = session.model ?? "google/gemini-2.5-flash";
  fileLogger = createSessionLogger(sessionId, { task: session.task, model, createdAt: session.createdAt });

  // Parse per-session config
  const iterationTimeoutMs: number | null = session.iterationTimeoutMs ?? null;
  const memoryConfig: MemoryConfig | undefined = (() => {
    if (!session.memoryConfigJson) return undefined;
    try {
      return JSON.parse(session.memoryConfigJson) as MemoryConfig;
    } catch {
      return undefined;
    }
  })();

  // Create Langfuse trace for this session (no-op if keys not configured)
  const trace = createTrace({
    sessionId,
    name: "agent-session",
    metadata: {
      task: session.task,
      model,
      maxIterations: session.maxIterations ?? DEFAULT_MAX_ITERATIONS,
      systemPromptId: session.systemPromptId,
    },
    tags: [model],
  });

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

  // Hoisted so the finally block can save the latest state even on abort/error
  let memory: MemoryManager | null = null;

  try {
    const tools: OpenAI.ChatCompletionTool[] = [];
    const toolHandlers = new Map<
      string,
      (args: Record<string, unknown>, context: ToolContext) => Promise<string>
    >();
    const toolNoUserAction = new Map<string, boolean>();

    // Built-in tools
    const enabledToolIds = JSON.parse(session.enabledToolIds) as string[];
    for (const toolId of enabledToolIds) {
      const tool = getBuiltinTool(toolId);
      if (tool) {
        tools.push(tool.definition);
        toolHandlers.set(tool.definition.function.name, tool.handler);
        if (tool.noUserAction) toolNoUserAction.set(tool.definition.function.name, true);
      }
    }

    await log("info", {
      message: `Agent started — model: ${model}, tools: ${tools.length}, maxIterations: ${maxIterations}`,
      model,
      tools: tools.map((t) => t.function.name),
    });

    // Load persistent error notes (from all sessions) to inject as learned patterns
    const agentNoteEnabled = enabledToolIds.includes("agent_note");
    const errorNotes = agentNoteEnabled
      ? await db
          .select()
          .from(agentNotes)
          .where(like(agentNotes.namespace, "errors:%"))
      : [];

    // Build memory manager from persisted state (or fresh for new sessions)
    const storedMessages =
      Array.isArray(session.messagesJson) && session.messagesJson.length > 0
        ? (session.messagesJson as OpenAI.ChatCompletionMessageParam[])
        : null;

    memory = createMemoryManager(
      session.systemPromptContent,
      storedMessages,
      session.observationsText ?? "",
      session.task,
      memoryConfig,
    );

    // Load task plan (if any) for this session
    const sessionTasks = (await db
      .select()
      .from(agentTasks)
      .where(eq(agentTasks.sessionId, sessionId))
      .orderBy(asc(agentTasks.taskOrder))) as AgentTask[];

    const hasTasks = sessionTasks.length > 0;

    if (hasTasks) {
      // Auto-start the first eligible task if nothing is in_progress yet
      const inProgress = sessionTasks.find((t) => t.status === "in_progress");
      if (!inProgress) {
        const eligible = getEligibleTasks(sessionTasks);
        if (eligible[0]) {
          await db
            .update(agentTasks)
            .set({ status: "in_progress", startedAt: new Date() })
            .where(eq(agentTasks.id, eligible[0].id));
          eligible[0].status = "in_progress";
          await log("task_started", { taskId: eligible[0].id, title: eligible[0].title });
        }
      }

      // Inject initial task plan into memory dynamic context
      const taskSection = buildTaskPlanSection(sessionTasks);
      const errorSection = buildErrorNotesSection(errorNotes);
      memory.setDynamicContext([taskSection, errorSection].filter(Boolean).join("\n\n"));
    } else if (errorNotes.length > 0) {
      memory.setDynamicContext(buildErrorNotesSection(errorNotes));
    }

    // Log the full system prompt so the file reflects exactly what the LLM sees
    await log("system_prompt", { content: session.systemPromptContent });

    // Log stored observations if the session is being resumed with existing memory
    if (session.observationsText) {
      await log("observations_updated", {
        tokens: session.observationsText.length,
        content: session.observationsText,
        source: "restored_from_db",
      });
    }

    let finalResponse = "";
    let toolCallCount = 0;
    let errorCount = 0;
    let learningNudgeSent = false;
    let taskVerificationSent = false;
    const toolCallHistory: Array<{
      name: string;
      args: Record<string, unknown>;
      result: string;
      isError: boolean;
    }> = [];

    const hooks = getHooks(sessionId);

    for (let iteration = 1; iteration <= maxIterations; iteration++) {
      if (aborted) break;
      const iterStart = Date.now();
      await log("iteration", { i: iteration, max: maxIterations });

      const iterationSpan = trace?.span({
        name: `iteration-${iteration}`,
        metadata: { iteration, maxIterations },
      });

      // Refresh task plan from DB and update dynamic context
      if (hasTasks) {
        const freshTasks = (await db
          .select()
          .from(agentTasks)
          .where(eq(agentTasks.sessionId, sessionId))
          .orderBy(asc(agentTasks.taskOrder))) as AgentTask[];
        const taskSection = buildTaskPlanSection(freshTasks);
        const errorSection = buildErrorNotesSection(errorNotes);
        memory.setDynamicContext([taskSection, errorSection].filter(Boolean).join("\n\n"));
      }

      // Check memory thresholds — compress raw messages if they're too large
      const compressionResult = await memory.maybeCompress(client, log, undefined, iterationSpan ?? undefined);
      if (compressionResult.compressed) {
        totalInputTokens += compressionResult.inputTokens;
        totalOutputTokens += compressionResult.outputTokens;
        const { observations } = memory.getState();
        await log("observations_updated", {
          tokens: observations.length,
          content: observations,
          source: "compression",
        });
      }

      const llmMessages = memory.buildLlmMessages();

      const snapshotMessages = llmMessages.map((msg) => {
        const content = (msg as { content?: unknown }).content;
        if (typeof content === "string" && content.length > 3000) {
          return { ...msg, content: content.slice(0, 3000) + "…[truncated]" };
        }
        return msg;
      });

      const generation = iterationSpan?.generation({
        name: "llm-call",
        model,
        input: snapshotMessages,
        modelParameters: {
          toolCount: tools.length,
        },
      });

      const llmCallOptions = {
        signal: abortController.signal,
        timeout: iterationTimeoutMs ?? 120_000,
      };

      const llmCall = client.chat.completions.create(
        {
          model,
          messages: llmMessages,
          tools: tools.length > 0 ? tools : undefined,
          tool_choice: tools.length > 0 ? "auto" : undefined,
        },
        llmCallOptions,
      );

      // If caller configured an explicit iteration timeout, race against it
      const response = iterationTimeoutMs
        ? await Promise.race([
            llmCall,
            new Promise<never>((_, reject) =>
              setTimeout(
                () => reject(new Error(`LLM call timed out after ${iterationTimeoutMs}ms`)),
                iterationTimeoutMs,
              ),
            ),
          ])
        : await llmCall;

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

        generation?.end({
          output: response.choices[0]?.message,
          usage: {
            input: inputTokens,
            output: outputTokens,
            total: inputTokens + outputTokens,
            unit: "TOKENS",
          },
          metadata: {
            iterCostUsd,
            totalCostUsd,
            finishReason: response.choices[0]?.finish_reason,
          },
        });
      } else {
        generation?.end({ output: response.choices[0]?.message });
      }

      const choice = response.choices[0];
      if (!choice) {
        iterationSpan?.end();
        break;
      }

      const assistantMessage = choice.message;
      memory.addMessage(assistantMessage);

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
        // ── Built-in learning nudge ──────────────────────────────────────────
        // If errors occurred and agent_note is available, nudge the agent once
        // to document recurring errors before finishing.
        if (!learningNudgeSent && errorCount > 0 && agentNoteEnabled) {
          learningNudgeSent = true;
          const nudge =
            `[System: You encountered ${errorCount} error(s) this session. ` +
            `Before finishing, consider saving any recurring or non-obvious errors using ` +
            `agent_note (namespace="errors:<toolName>", key="<brief_label>", importance="high") ` +
            `so future sessions can avoid them. If all errors were trivial or already documented, ` +
            `you may skip this step.]`;
          memory.addMessage({ role: "user", content: nudge });
          await log("hook_learning_nudge", { errorCount });
          iterationSpan?.end();
          continue;
        }

        // ── Task completion verification ─────────────────────────────────────
        // Before finishing, verify all tasks are done when a task plan exists.
        if (!taskVerificationSent && hasTasks) {
          taskVerificationSent = true;
          const freshTasksForVerify = (await db
            .select()
            .from(agentTasks)
            .where(eq(agentTasks.sessionId, sessionId))
            .orderBy(asc(agentTasks.taskOrder))) as AgentTask[];
          const incompleteTasks = freshTasksForVerify.filter(
            (t) => t.status !== "done" && t.status !== "skipped",
          );
          const tasksWithoutResult = freshTasksForVerify.filter(
            (t) => t.status === "done" && !t.result,
          );
          if (incompleteTasks.length > 0) {
            const list = incompleteTasks
              .map((t) => `[${t.id}] ${t.title} (${t.status})`)
              .join(", ");
            memory.addMessage({
              role: "user",
              content:
                `[System: You are about to finish but ${incompleteTasks.length} task(s) are not yet done: ${list}. ` +
                `Complete all tasks before writing the final answer.]`,
            });
            await log("hook_task_verification", { incompleteCount: incompleteTasks.length, tasks: list });
            iterationSpan?.end();
            continue;
          }
          if (tasksWithoutResult.length > 0) {
            const list = tasksWithoutResult.map((t) => `[${t.id}] ${t.title}`).join(", ");
            memory.addMessage({
              role: "user",
              content:
                `[System: ${tasksWithoutResult.length} completed task(s) have no recorded result: ${list}. ` +
                `Call task_update (or task_list action=update) with a result= that captures key findings — ` +
                `IDs, codes, values, URLs — so the information survives memory compression.]`,
            });
            await log("hook_task_result_nudge", { count: tasksWithoutResult.length, tasks: list });
            iterationSpan?.end();
            continue;
          }
        }

        // ── beforeFinish hook (guardian pattern) ────────────────────────────
        if (hooks?.beforeFinish) {
          const guardianMessage = await hooks.beforeFinish({
            finalResponse,
            iteration,
            totalToolCalls: toolCallCount,
            totalErrors: errorCount,
            toolCallHistory,
          });
          if (guardianMessage) {
            memory.addMessage({ role: "user", content: guardianMessage });
            await log("hook_before_finish", { message: guardianMessage });
            iterationSpan?.end();
            continue;
          }
        }

        iterationSpan?.end({ output: { response: finalResponse } });
        break;
      }

      // Execute tool calls
      for (const toolCall of assistantMessage.tool_calls) {
        if (toolCall.type !== "function") continue;
        if (aborted) break;

        let result: string;
        let args: Record<string, unknown> = {};
        let isToolError = false;

        try {
          args = JSON.parse(toolCall.function.arguments) as Record<
            string,
            unknown
          >;
          await log("tool_call", { name: toolCall.function.name, args });
          toolCallCount++;

          // ── onToolCallStart hook ───────────────────────────────────────────
          if (hooks?.onToolCallStart) {
            await hooks.onToolCallStart({ toolName: toolCall.function.name, args });
          }

          const handler = toolHandlers.get(toolCall.function.name);
          if (!handler)
            throw new Error(`Unknown tool: ${toolCall.function.name}`);

          const toolSpan = iterationSpan?.span({
            name: `tool:${toolCall.function.name}`,
            input: args,
          });

          result = await executeToolWithRetry(
            handler,
            args,
            { sessionId, log, signal: abortController.signal, openrouterApiKey },
            toolCall.function.name,
            log,
            emitter,
            abortController.signal,
            toolNoUserAction.get(toolCall.function.name) ?? false,
          );

          toolSpan?.end({ output: { result } });

          await log("tool_result", {
            name: toolCall.function.name,
            result,
          });
        } catch (err) {
          if (err instanceof UserStopError) {
            aborted = true;
            abortController.abort();
            break;
          }
          isToolError = true;
          errorCount++;
          result = `Error: ${err instanceof Error ? err.message : String(err)}`;
          await log("error", {
            context: toolCall.function.name,
            message: result,
          });

          // Append error-learning hint so the agent knows it can document this
          if (agentNoteEnabled) {
            result +=
              `\n\n[Hint: If this error is likely to recur, document it: ` +
              `agent_note write namespace="errors:${toolCall.function.name}" ` +
              `key="<brief_label>" importance="high" — so future sessions avoid repeating it.]`;
          }

          // ── onToolCallFinish hook (error path) ─────────────────────────────
          if (hooks?.onToolCallFinish) {
            await hooks.onToolCallFinish({
              toolName: toolCall.function.name,
              args,
              result,
              isError: true,
            });
          }

          toolCallHistory.push({ name: toolCall.function.name, args, result, isError: true });

          memory.addMessage({
            role: "tool",
            tool_call_id: toolCall.id,
            content: result,
          });
          continue;
        }

        // ── Task result enforcement ──────────────────────────────────────────
        // When a task is marked done without a result, append a warning to the
        // tool result so it's immediately visible to the agent in raw messages.
        const isTaskDoneWithoutResult =
          (toolCall.function.name === "task_update" || toolCall.function.name === "task_list") &&
          (args.status === "done" || args.status === "blocked") &&
          !args.result;
        if (isTaskDoneWithoutResult) {
          const taskId = (args.task_id ?? "") as string;
          result +=
            `\n\n[System: ⚠️ Task "${taskId}" marked done without a result. ` +
            `Before continuing, call task_update (or task_list action=update) again with result= ` +
            `capturing the key findings — exact IDs, codes, values, URLs — that subsequent tasks will need. ` +
            `These results persist in the task plan and survive memory compression.]`;
        }

        // ── onToolCallFinish hook (success path) ────────────────────────────
        if (hooks?.onToolCallFinish) {
          await hooks.onToolCallFinish({
            toolName: toolCall.function.name,
            args,
            result,
            isError: false,
          });
        }

        toolCallHistory.push({ name: toolCall.function.name, args, result, isError: isToolError });

        memory.addMessage({
          role: "tool",
          tool_call_id: toolCall.id,
          content: result,
        });
      }

      await log("iteration_done", { i: iteration, exec_ms: Date.now() - iterStart });
      iterationSpan?.end();
    }

    if (!aborted) {
      const { rawMessages, observations } = memory.getState();
      const sanitizedMessages = sanitizeMessagesForStorage(rawMessages);
      try {
        await db
          .update(agentSessions)
          .set({
            status: "completed",
            result: finalResponse,
            messagesJson: sanitizedMessages,
            observationsText: observations || null,
          })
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
      const outputWords = finalResponse.split(/\s+/).filter(Boolean).length;
      await log("response", {
        message: finalResponse,
        outputWords,
        outputChars: finalResponse.length,
        totalInputTokens,
        totalOutputTokens,
      });
      trace?.update({
        output: { response: finalResponse },
        metadata: { status: "completed", totalInputTokens, totalOutputTokens },
      });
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
      trace?.update({ metadata: { status: "error", error: message } });
    }
  } finally {
    emitter.off("stop", onStop);
    if (aborted) {
      const state = memory?.getState() ?? { rawMessages: [], observations: "" };
      await db
        .update(agentSessions)
        .set({
          status: "stopped",
          messagesJson: sanitizeMessagesForStorage(state.rawMessages),
          observationsText: state.observations || null,
        })
        .where(eq(agentSessions.id, sessionId))
        .catch(() => {});
      await log("info", { message: "Agent stopped by user" }).catch(() => {});
      trace?.update({ metadata: { status: "stopped" } });
    }
    await fileLogger?.close().catch(() => {});
    // Flush Langfuse events for this session before cleanup
    await flushTrace(sessionId).catch(() => {});
    // Attach rule-based eval scores to the trace (no-op if LANGFUSE_EVALS_ENABLED is not set)
    await scoreSession(sessionId).catch(() => {});
    unregisterHooks(sessionId);
    emitter.emit("done", {});
    setTimeout(() => removeEmitter(sessionId), 5000);
  }
}
