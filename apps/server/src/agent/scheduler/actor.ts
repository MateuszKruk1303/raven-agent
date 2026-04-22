import type { TokenUsage, DbActor, DbTask } from "../domain.js";
import { emptyUsage, addUsage } from "../domain.js";
import type { Runtime } from "../runtime.js";
import { addItem } from "../runtime.js";
import { generateToolStep } from "../ai/client.js";
import type { GenerateToolStepInput } from "../ai/types.js";
import { getActorToolDefinitions, executeToolCall } from "../tools/index.js";
import type { LogFn } from "../tools/types.js";
import { getAgentDefinition } from "../agents/index.js";
import type { GraphQueries } from "./graph.js";
import { buildTaskPromptPrefix, buildTaskRunInput } from "./context.js";
import { processTaskMemory } from "../memory/index.js";
import {
  MAX_LLM_CALL_ATTEMPTS,
  RecoverableActorError,
  computeRetryDelayMs,
  formatError,
  isTransientLlmError,
} from "./recovery.js";

const DEFAULT_MAX_ACTOR_STEPS = 8;

const sleep = (ms: number): Promise<void> =>
  new Promise(resolve => setTimeout(resolve, ms));

async function generateToolStepWithRetry(
  apiKey: string,
  input: GenerateToolStepInput,
  actorName: string,
  step: number,
) {
  let lastError: unknown;

  for (let attempt = 1; attempt <= MAX_LLM_CALL_ATTEMPTS; attempt++) {
    try {
      return await generateToolStep(apiKey, input);
    } catch (error) {
      lastError = error;

      if (!isTransientLlmError(error)) {
        throw error;
      }

      if (attempt === MAX_LLM_CALL_ATTEMPTS) {
        throw new RecoverableActorError(
          `Transient LLM failure for "${actorName}" on step ${step}: ${formatError(error)}`,
          computeRetryDelayMs(attempt),
        );
      }

      const delayMs = computeRetryDelayMs(attempt);
      await sleep(delayMs);
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

export interface ActorRunResult {
  status: 'completed' | 'waiting' | 'blocked';
  message: string;
  usage: TokenUsage;
}

export async function runActorTask(
  task: DbTask,
  actor: DbActor,
  rt: Runtime,
  graph: GraphQueries,
  apiKey: string,
  log: LogFn,
): Promise<ActorRunResult> {
  const capabilities = actor.capabilitiesJson;
  const definition = getAgentDefinition(actor.name);
  const toolNames = Array.isArray(capabilities?.tools)
    ? capabilities!.tools
    : definition?.tools ?? ['complete_task', 'block_task'];

  const session = await rt.sessions.get(task.sessionId);
  const enabledTools = session?.enabledTools;
  const effectiveToolNames = enabledTools
    ? toolNames.filter(t => enabledTools.includes(t))
    : toolNames;

  const tools = getActorToolDefinitions(effectiveToolNames);

  if (tools.length === 0) {
    return { status: 'blocked', message: `Actor "${actor.name}" has no tools configured`, usage: emptyUsage() };
  }

  const instructions = typeof capabilities?.instructions === 'string'
    ? capabilities.instructions
    : definition?.instructions ?? 'Use the available tools to finish the task.';

  const model = session?.model ?? 'anthropic/claude-sonnet-4-6';
  const maxSteps = definition?.maxSteps ?? DEFAULT_MAX_ACTOR_STEPS;

  let cumulative = emptyUsage();
  const promptPrefix = await buildTaskPromptPrefix(task, actor, rt);

  for (let step = 1; step <= maxSteps; step++) {
    await log('actor_step', { actorName: actor.name, taskId: task.id, step, maxSteps });

    try {
      await processTaskMemory(task.id, apiKey, rt);
    } catch (err) {
      // non-fatal
    }

    const input = await buildTaskRunInput(task, rt, graph, promptPrefix);

    const response = await generateToolStepWithRetry(apiKey, {
      instructions,
      input,
      tools,
      webSearch: capabilities?.webSearch ?? definition?.webSearch ?? false,
      model,
      sessionId: task.sessionId,
    }, actor.name, step);

    if (response.usage) {
      cumulative = addUsage(cumulative, response.usage);
    }

    const text = response.text.trim();
    if (text) {
      await addItem(rt, task.sessionId, 'decision', { text, step }, { taskId: task.id, actorId: actor.id });
    }

    if (response.toolCalls.length === 0) {
      if (await graph.hasUnfinishedChildren(task)) {
        return {
          status: 'waiting',
          message: `Waiting for delegated child tasks to finish before continuing "${task.title}"`,
          usage: cumulative,
        };
      }

      return {
        status: text ? 'completed' : 'blocked',
        message: text || `Actor "${actor.name}" produced no output and no tool calls`,
        usage: cumulative,
      };
    }

    let terminalOutcome: { status: 'completed' | 'blocked'; message: string } | undefined;

    for (const call of response.toolCalls) {
      await log('tool_call', { name: call.name, args: call.arguments, taskId: task.id, actorId: actor.id });

      await addItem(rt, task.sessionId, 'invocation', {
        callId: call.callId, tool: call.name, input: call.arguments, step,
      }, { taskId: task.id, actorId: actor.id });

      let outcome: { status: 'continue' | 'completed' | 'blocked'; output: string; message: string };
      let toolOk = true;

      try {
        outcome = await executeToolCall(call, task, actor, rt, apiKey, log);
      } catch (err) {
        const errorMsg = err instanceof Error ? err.message : String(err);
        toolOk = false;
        outcome = {
          status: 'continue',
          message: errorMsg,
          output: JSON.stringify({ error: errorMsg }),
        };
      }

      await log('tool_result', { name: call.name, result: outcome.output, ok: toolOk, taskId: task.id });

      await addItem(rt, task.sessionId, 'result', {
        callId: call.callId, tool: call.name, output: outcome.output, status: outcome.status, step,
      }, { taskId: task.id, actorId: actor.id });

      if (!terminalOutcome && (outcome.status === 'completed' || outcome.status === 'blocked')) {
        terminalOutcome = { status: outcome.status, message: outcome.message };
      }
    }

    if (terminalOutcome) {
      return { status: terminalOutcome.status, message: terminalOutcome.message, usage: cumulative };
    }
  }

  if (await graph.hasUnfinishedChildren(task)) {
    return {
      status: 'waiting',
      message: `Waiting for delegated child tasks to finish before continuing "${task.title}"`,
      usage: cumulative,
    };
  }

  return { status: 'blocked', message: `Actor "${actor.name}" reached the max step limit (${maxSteps})`, usage: cumulative };
}
