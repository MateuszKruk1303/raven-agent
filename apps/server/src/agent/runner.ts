import { db } from "@raven-agent/db";
import { agentLogs, agentNotes, agentSessions, agentTasks } from "@raven-agent/db/schema";
import { asc, eq, like } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import OpenAI from "openai";

import { DEFAULT_MAX_ITERATIONS, OPENROUTER_BASE_URL, PROMPTS_DIR } from "./config.js";
import { getOrCreateEmitter, removeEmitter } from "./emitter.js";
import { UserStopError } from "./errors.js";
import { callLlmWithRetry, LLM_MAX_RETRY_ATTEMPTS } from "./llm-retry.js";
import { getHooks, unregisterHooks } from "./hooks.js";
export { registerHooks } from "./hooks.js";
export type { AgentHooks } from "./hooks.js";
import { createMemoryManager, type MemoryManager } from "./memory/manager.js";
import type { MemoryConfig } from "./memory/types.js";
import { sanitizeMessagesForStorage } from "./message-sanitizer.js";
import { buildErrorNotesSection, buildTaskPlanSection, getEligibleTasks, type AgentTask } from "./task-plan.js";
import { executeTool, type LogFn } from "./tool-executor.js";
import { BUILTIN_TOOLS } from "./tools/index.js";
import type { ToolContext } from "./tools/types.js";
import { createSessionLogger, type SessionLogger } from "./session-logger.js";
import { createTrace, flushTrace } from "./langfuse-client.js";
import { scoreSession } from "./evaluator.js";

export async function runAgent(sessionId: string, openrouterApiKey: string) {
  const emitter = getOrCreateEmitter(sessionId);

  let fileLogger: SessionLogger | null = null;

  const log: LogFn = async (type, payload) => {
    const entry = { id: crypto.randomUUID(), sessionId, type, payload, timestamp: new Date() };
    try { await db.insert(agentLogs).values(entry); } catch { /* non-fatal */ }
    emitter.emit("log", { ...entry, timestamp: entry.timestamp.toISOString() });
    fileLogger?.write(type, payload);
  };

  const [session] = await db.select().from(agentSessions).where(eq(agentSessions.id, sessionId));
  if (!session) { emitter.emit("done", {}); return; }

  const model = session.model ?? "google/gemini-2.5-flash";
  fileLogger = createSessionLogger(sessionId, { task: session.task, model, createdAt: session.createdAt });

  if (!session.promptFileSlug) {
    await log("error", { context: "system_prompt", message: "No prompt file slug set for session" });
    await db.update(agentSessions).set({ status: "error", result: "No prompt file slug set for session" }).where(eq(agentSessions.id, sessionId));
    emitter.emit("done", {});
    return;
  }
  const safeSlug = session.promptFileSlug.replace(/[^a-zA-Z0-9_-]/g, "");
  const filePath = join(PROMPTS_DIR, `${safeSlug}.md`);
  let systemPromptContent: string;
  try {
    systemPromptContent = readFileSync(filePath, "utf8");
  } catch {
    await log("error", { context: "system_prompt", message: `Prompt file not found: ${safeSlug}.md` });
    await db.update(agentSessions).set({ status: "error", result: `Prompt file not found: ${safeSlug}.md` }).where(eq(agentSessions.id, sessionId));
    emitter.emit("done", {});
    return;
  }

  const iterationTimeoutMs: number | null = session.iterationTimeoutMs ?? null;
  const memoryConfig: MemoryConfig | undefined = (() => {
    if (!session.memoryConfigJson) return undefined;
    try { return JSON.parse(session.memoryConfigJson) as MemoryConfig; } catch { return undefined; }
  })();

  const trace = createTrace({
    sessionId,
    name: "agent-session",
    metadata: { task: session.task, model, maxIterations: session.maxIterations ?? DEFAULT_MAX_ITERATIONS, promptFileSlug: session.promptFileSlug },
    tags: [model],
  });

  await db.update(agentSessions).set({ status: "running" }).where(eq(agentSessions.id, sessionId));

  let aborted = false;
  const abortController = new AbortController();
  const onStop = () => { aborted = true; abortController.abort(); };
  emitter.once("stop", onStop);

  const maxIterations = session.maxIterations ?? DEFAULT_MAX_ITERATIONS;

  const client = new OpenAI({
    apiKey: openrouterApiKey,
    baseURL: OPENROUTER_BASE_URL,
    defaultHeaders: { "HTTP-Referer": "http://localhost:3001", "X-Title": "raven-agent" },
  });

  let memory: MemoryManager | null = null;

  try {
    const enabledToolIds = Array.isArray(session.enabledTools) && session.enabledTools.length > 0
      ? new Set(session.enabledTools as string[])
      : null;

    const tools: OpenAI.ChatCompletionTool[] = [];
    const toolHandlers = new Map<string, (args: Record<string, unknown>, context: ToolContext) => Promise<string>>();
    for (const tool of Object.values(BUILTIN_TOOLS)) {
      if (enabledToolIds && !enabledToolIds.has(tool.id)) continue;
      tools.push(tool.definition);
      toolHandlers.set(tool.definition.function.name, tool.handler);
    }

    await log("info", {
      message: `Agent started — model: ${model}, tools: ${tools.length}, maxIterations: ${maxIterations}`,
      model,
      tools: tools.map((t) => t.function.name),
    });

    const errorNotes = await db.select().from(agentNotes).where(like(agentNotes.namespace, "errors:%"));

    const storedMessages =
      Array.isArray(session.messagesJson) && session.messagesJson.length > 0
        ? (session.messagesJson as OpenAI.ChatCompletionMessageParam[])
        : null;

    memory = createMemoryManager(
      systemPromptContent,
      storedMessages,
      session.observationsText ?? "",
      session.task,
      memoryConfig,
    );

    const sessionTasks = (await db
      .select()
      .from(agentTasks)
      .where(eq(agentTasks.sessionId, sessionId))
      .orderBy(asc(agentTasks.taskOrder))) as AgentTask[];

    // ── Stale task recovery ──────────────────────────────────────────────────
    const staleInProgress = sessionTasks.filter((t) => t.status === "in_progress");
    if (staleInProgress.length > 0) {
      for (const task of staleInProgress) {
        await db.update(agentTasks)
          .set({ status: "pending", startedAt: null })
          .where(eq(agentTasks.id, task.id));
        task.status = "pending";
      }
      await log("info", {
        message: `Recovered ${staleInProgress.length} stale task(s) back to pending`,
        taskIds: staleInProgress.map((t) => t.id),
      });
    }

    const hasTasks = sessionTasks.length > 0;

    if (hasTasks) {
      const inProgress = sessionTasks.find((t) => t.status === "in_progress");
      if (!inProgress) {
        const eligible = getEligibleTasks(sessionTasks);
        if (eligible[0]) {
          await db.update(agentTasks).set({ status: "in_progress", startedAt: new Date() }).where(eq(agentTasks.id, eligible[0].id));
          eligible[0].status = "in_progress";
          await log("task_started", { taskId: eligible[0].id, title: eligible[0].title });
        }
      }
      const taskSection = buildTaskPlanSection(sessionTasks);
      const errorSection = buildErrorNotesSection(errorNotes);
      memory.setDynamicContext([taskSection, errorSection].filter(Boolean).join("\n\n"));
    } else if (errorNotes.length > 0) {
      memory.setDynamicContext(buildErrorNotesSection(errorNotes));
    }

    await log("system_prompt", { content: systemPromptContent, source: `file:${session.promptFileSlug}` });

    if (session.observationsText) {
      await log("observations_updated", { tokens: session.observationsText.length, content: session.observationsText, source: "restored_from_db" });
    }

    let finalResponse = "";
    let toolCallCount = 0;
    let errorCount = 0;
    let learningNudgeSent = false;
    let taskVerificationSent = false;
    const toolCallHistory: Array<{ name: string; args: Record<string, unknown>; result: string; isError: boolean }> = [];

    const hooks = getHooks(sessionId);

    for (let iteration = 1; iteration <= maxIterations; iteration++) {
      if (aborted) break;
      const iterStart = Date.now();
      await log("iteration", { i: iteration, max: maxIterations });

      const iterationSpan = trace?.span({ name: `iteration-${iteration}`, metadata: { iteration, maxIterations } });

      if (hasTasks) {
        const freshTasks = (await db.select().from(agentTasks).where(eq(agentTasks.sessionId, sessionId)).orderBy(asc(agentTasks.taskOrder))) as AgentTask[];
        const taskSection = buildTaskPlanSection(freshTasks);
        const errorSection = buildErrorNotesSection(errorNotes);
        memory.setDynamicContext([taskSection, errorSection].filter(Boolean).join("\n\n"));
      }

      const compressionResult = await memory.maybeCompress(client, log, undefined, iterationSpan ?? undefined);
      if (compressionResult.compressed) {
        const { observations } = memory.getState();
        await log("observations_updated", { tokens: observations.length, content: observations, source: "compression" });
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
        modelParameters: { toolCount: tools.length },
      });

      const response = await callLlmWithRetry(
        () => {
          const call = client.chat.completions.create(
            {
              model,
              messages: llmMessages,
              tools: tools.length > 0 ? tools : undefined,
              tool_choice: tools.length > 0 ? "auto" : undefined,
            },
            { signal: abortController.signal, timeout: iterationTimeoutMs ?? 120_000 },
          );
          return iterationTimeoutMs
            ? Promise.race([
                call,
                new Promise<never>((_, reject) =>
                  setTimeout(() => reject(new Error(`LLM call timed out after ${iterationTimeoutMs}ms`)), iterationTimeoutMs),
                ),
              ])
            : call;
        },
        (attempt, delayMs, err) => {
          void log("warn", {
            message: `Transient LLM error (attempt ${attempt}/${LLM_MAX_RETRY_ATTEMPTS}), retrying in ${delayMs}ms: ${err instanceof Error ? err.message : String(err)}`,
          });
        },
      );

      if (!response || !response.choices?.length) {
        const body = JSON.stringify(response ?? null);
        throw new Error(`Invalid LLM response (no choices): ${body}`);
      }

      generation?.end({ output: response.choices[0]?.message });

      const choice = response.choices[0];
      if (!choice) { iterationSpan?.end(); break; }

      const assistantMessage = choice.message;
      memory.addMessage(assistantMessage);

      if (assistantMessage.content?.trim()) {
        await log("llm_message", { role: "assistant", content: assistantMessage.content });
        finalResponse = assistantMessage.content;
      }

      if (choice.finish_reason === "stop" || !assistantMessage.tool_calls?.length) {
        if (!learningNudgeSent && errorCount > 0) {
          learningNudgeSent = true;
          const nudge =
            `[System: You encountered ${errorCount} error(s) this session. ` +
            `Before finishing, consider saving any recurring or non-obvious errors using ` +
            `agent_note (namespace="errors:<toolName>", key="<brief_label>", importance="high") ` +
            `so future sessions can avoid them. If all errors were trivial or already documented, you may skip this step.]`;
          memory.addMessage({ role: "user", content: nudge });
          await log("hook_learning_nudge", { errorCount });
          iterationSpan?.end();
          continue;
        }

        if (!taskVerificationSent && hasTasks) {
          taskVerificationSent = true;
          const freshTasksForVerify = (await db.select().from(agentTasks).where(eq(agentTasks.sessionId, sessionId)).orderBy(asc(agentTasks.taskOrder))) as AgentTask[];
          const incompleteTasks = freshTasksForVerify.filter((t) => t.status !== "done" && t.status !== "skipped");
          const tasksWithoutResult = freshTasksForVerify.filter((t) => t.status === "done" && !t.result);

          if (incompleteTasks.length > 0) {
            const list = incompleteTasks.map((t) => `[${t.id}] ${t.title} (${t.status})`).join(", ");
            memory.addMessage({ role: "user", content: `[System: You are about to finish but ${incompleteTasks.length} task(s) are not yet done: ${list}. Complete all tasks before writing the final answer.]` });
            await log("hook_task_verification", { incompleteCount: incompleteTasks.length, tasks: list });
            iterationSpan?.end();
            continue;
          }
          if (tasksWithoutResult.length > 0) {
            const list = tasksWithoutResult.map((t) => `[${t.id}] ${t.title}`).join(", ");
            memory.addMessage({ role: "user", content: `[System: ${tasksWithoutResult.length} completed task(s) have no recorded result: ${list}. Call task_list action=update with a result= that captures key findings — IDs, codes, values, URLs — so the information survives memory compression.]` });
            await log("hook_task_result_nudge", { count: tasksWithoutResult.length, tasks: list });
            iterationSpan?.end();
            continue;
          }
        }

        if (hooks?.beforeFinish) {
          const guardianMessage = await hooks.beforeFinish({ finalResponse, iteration, totalToolCalls: toolCallCount, totalErrors: errorCount, toolCallHistory });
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

      for (const toolCall of assistantMessage.tool_calls) {
        if (toolCall.type !== "function") continue;
        if (aborted) break;

        let result: string;
        let args: Record<string, unknown> = {};
        let isToolError = false;

        try {
          args = JSON.parse(toolCall.function.arguments) as Record<string, unknown>;
          await log("tool_call", { name: toolCall.function.name, args });
          toolCallCount++;

          if (hooks?.onToolCallStart) {
            await hooks.onToolCallStart({ toolName: toolCall.function.name, args });
          }

          const handler = toolHandlers.get(toolCall.function.name);
          if (!handler) throw new Error(`Unknown tool: ${toolCall.function.name}`);

          const toolSpan = iterationSpan?.span({ name: `tool:${toolCall.function.name}`, input: args });
          result = await executeTool(
            handler,
            args,
            { sessionId, log, signal: abortController.signal, openrouterApiKey },
          );
          toolSpan?.end({ output: { result } });

          await log("tool_result", { name: toolCall.function.name, result });
        } catch (err) {
          if (err instanceof UserStopError) { aborted = true; abortController.abort(); break; }
          isToolError = true;
          errorCount++;
          result = `Error: ${err instanceof Error ? err.message : String(err)}`;
          await log("error", { context: toolCall.function.name, message: result });

          result +=
            `\n\n[Hint: If this error is likely to recur, document it: ` +
            `agent_note write namespace="errors:${toolCall.function.name}" ` +
            `key="<brief_label>" importance="high" — so future sessions avoid repeating it.]`;

          if (hooks?.onToolCallFinish) {
            await hooks.onToolCallFinish({ toolName: toolCall.function.name, args, result, isError: true });
          }

          toolCallHistory.push({ name: toolCall.function.name, args, result, isError: true });
          memory.addMessage({ role: "tool", tool_call_id: toolCall.id, content: result });
          continue;
        }

        const isTaskDoneWithoutResult =
          toolCall.function.name === "task_list" &&
          (args.status === "done" || args.status === "blocked") &&
          !args.result;
        if (isTaskDoneWithoutResult) {
          const taskId = (args.task_id ?? "") as string;
          result +=
            `\n\n[System: ⚠️ Task "${taskId}" marked done without a result. ` +
            `Before continuing, call task_list action=update again with result= ` +
            `capturing the key findings — exact IDs, codes, values, URLs — that subsequent tasks will need. ` +
            `These results persist in the task plan and survive memory compression.]`;
        }

        if (hooks?.onToolCallFinish) {
          await hooks.onToolCallFinish({ toolName: toolCall.function.name, args, result, isError: false });
        }

        toolCallHistory.push({ name: toolCall.function.name, args, result, isError: isToolError });
        memory.addMessage({ role: "tool", tool_call_id: toolCall.id, content: result });
      }

      await log("iteration_done", { i: iteration, exec_ms: Date.now() - iterStart });
      iterationSpan?.end();
    }

    if (!aborted) {
      const { rawMessages, observations } = memory.getState();
      const sanitizedMessages = sanitizeMessagesForStorage(rawMessages);
      try {
        await db.update(agentSessions).set({ status: "completed", result: finalResponse, messagesJson: sanitizedMessages, observationsText: observations || null }).where(eq(agentSessions.id, sessionId));
      } catch (dbErr) {
        const dbErrMsg = dbErr instanceof Error ? dbErr.message : String(dbErr);
        await log("error", { context: "db_save_messages", message: `Failed to save messages to DB: ${dbErrMsg}` });
        await db.update(agentSessions).set({ status: "completed", result: finalResponse }).where(eq(agentSessions.id, sessionId));
      }
      const outputWords = finalResponse.split(/\s+/).filter(Boolean).length;
      await log("response", { message: finalResponse, outputWords, outputChars: finalResponse.length });
      trace?.update({ output: { response: finalResponse }, metadata: { status: "completed" } });
    }
  } catch (err) {
    if (!aborted) {
      const message = err instanceof Error ? err.message : String(err);
      await db.update(agentSessions).set({ status: "error", result: message }).where(eq(agentSessions.id, sessionId));
      await log("error", { context: "agent", message });
      trace?.update({ metadata: { status: "error", error: message } });
    }
  } finally {
    emitter.off("stop", onStop);
    if (aborted) {
      const state = memory?.getState() ?? { rawMessages: [], observations: "" };
      await db.update(agentSessions)
        .set({ status: "stopped", messagesJson: sanitizeMessagesForStorage(state.rawMessages), observationsText: state.observations || null })
        .where(eq(agentSessions.id, sessionId))
        .catch(() => {});
      await log("info", { message: "Agent stopped by user" }).catch(() => {});
      trace?.update({ metadata: { status: "stopped" } });
    }
    await fileLogger?.close().catch(() => {});
    await flushTrace(sessionId).catch(() => {});
    await scoreSession(sessionId).catch(() => {});
    unregisterHooks(sessionId);
    emitter.emit("done", {});
    setTimeout(() => removeEmitter(sessionId), 5000);
  }
}
