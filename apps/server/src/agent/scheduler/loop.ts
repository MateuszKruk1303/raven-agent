import type { TokenUsage, DbActor, DbTask } from "../domain.js";
import { emptyUsage, addUsage } from "../domain.js";
import type { Runtime } from "../runtime.js";
import type { LogFn } from "../tools/types.js";
import { createGraphQueries } from "./graph.js";
import { runActorTask } from "./actor.js";
import {
  MAX_AUTO_RETRY_ATTEMPTS,
  RecoverableActorError,
  formatError,
} from "./recovery.js";

const MAX_ROUNDS = 30;

async function processOneTask(
  task: DbTask,
  rt: Runtime,
  apiKey: string,
  log: LogFn,
): Promise<void> {
  const graph = createGraphQueries(rt);

  await rt.tasks.update(task.id, { status: 'in_progress' });

  const actor = await graph.findAssignedActor(task);
  if (!actor) {
    await rt.tasks.update(task.id, {
      status: 'blocked',
      recoveryJson: {
        autoRetry: false,
        attempts: task.recoveryJson?.attempts ?? 0,
        lastFailureKind: 'runtime_error',
        lastFailureMessage: 'No assigned actor',
        lastFailureAt: new Date().toISOString(),
      },
    });
    await log('warn', { message: `No assigned actor for "${task.title}"`, taskId: task.id });
    return;
  }

  await log('actor_start', { actorName: actor.name, taskId: task.id, taskTitle: task.title });

  try {
    const result = await runActorTask(task, actor, rt, graph, apiKey, log);

    await accumulateSessionUsage(task.sessionId, result.usage, rt);

    if (result.status === 'completed') {
      await rt.tasks.update(task.id, { status: 'done', result: result.message, completedAt: new Date(), recoveryJson: null });
      await graph.unblockParents(task);
      await log('task_done', { actorName: actor.name, taskId: task.id, message: result.message });
      await updateActorStatus(actor, rt);
      return;
    }

    const shouldWait =
      result.status === 'waiting'
      || (result.status === 'blocked' && await graph.hasUnfinishedChildren(task));

    if (shouldWait) {
      await rt.tasks.update(task.id, { status: 'waiting', recoveryJson: null });
      await log('task_waiting', { actorName: actor.name, taskId: task.id, message: result.message });
      return;
    }

    await rt.tasks.update(task.id, {
      status: 'blocked',
      recoveryJson: {
        autoRetry: false,
        attempts: task.recoveryJson?.attempts ?? 0,
        lastFailureKind: 'explicit_block',
        lastFailureMessage: result.message,
        lastFailureAt: new Date().toISOString(),
      },
    });
    await log('task_blocked', { actorName: actor.name, taskId: task.id, message: result.message });
    await updateActorStatus(actor, rt);
  } catch (err) {
    const message = formatError(err);

    if (err instanceof RecoverableActorError) {
      const retry = await scheduleRecoverableRetry(task, message, err.retryAfterMs, rt);
      const retryMessage = retry.scheduled && retry.nextRetryAt
        ? `${message}. Auto-retry ${retry.attempts}/${MAX_AUTO_RETRY_ATTEMPTS} scheduled for ${retry.nextRetryAt}.`
        : `${message}. Auto-retry limit reached after ${retry.attempts} attempts.`;

      await log('task_blocked', { actorName: actor.name, taskId: task.id, message: retryMessage });
      return;
    }

    await rt.tasks.update(task.id, {
      status: 'blocked',
      recoveryJson: {
        autoRetry: false,
        attempts: task.recoveryJson?.attempts ?? 0,
        lastFailureKind: 'runtime_error',
        lastFailureMessage: message,
        lastFailureAt: new Date().toISOString(),
      },
    });
    await log('error', { context: 'actor', message, taskId: task.id, actorId: actor.id });
  }
}

async function updateActorStatus(actor: DbActor, rt: Runtime): Promise<void> {
  const ownedTasks = await rt.tasks.find(
    t => t.sessionId === actor.sessionId && t.ownerActorId === actor.id,
  );
  const hasActiveWork = ownedTasks.some(
    t => t.status !== 'done' && t.status !== 'blocked',
  );
  const next = hasActiveWork ? 'active' : 'idle';
  if (actor.status !== next) {
    await rt.actors.update(actor.id, { status: next });
  }
}

async function accumulateSessionUsage(sessionId: string, usage: TokenUsage, rt: Runtime): Promise<void> {
  const session = await rt.sessions.get(sessionId);
  if (!session) return;
  const prev = session.usageJson ?? emptyUsage();
  await rt.sessions.update(sessionId, { usageJson: addUsage(prev, usage) });
}

async function scheduleRecoverableRetry(
  task: DbTask,
  message: string,
  retryAfterMs: number,
  rt: Runtime,
): Promise<{ scheduled: boolean; attempts: number; nextRetryAt?: string }> {
  const attempts = (task.recoveryJson?.attempts ?? 0) + 1;
  const scheduled = attempts <= MAX_AUTO_RETRY_ATTEMPTS;
  const nextRetryAt = scheduled
    ? new Date(Date.now() + retryAfterMs).toISOString()
    : undefined;

  await rt.tasks.update(task.id, {
    status: 'blocked',
    recoveryJson: {
      autoRetry: scheduled,
      attempts,
      lastFailureKind: 'llm_transient',
      lastFailureMessage: message,
      lastFailureAt: new Date().toISOString(),
      nextRetryAt,
    },
  });

  return { scheduled, attempts, nextRetryAt };
}

async function recoverStaleTasks(sessionId: string, rt: Runtime, log: LogFn): Promise<number> {
  const stale = await rt.tasks.find(
    t => t.sessionId === sessionId && t.status === 'in_progress',
  );
  for (const task of stale) {
    await rt.tasks.update(task.id, { status: 'todo' });
    await log('info', { message: `Recovered stale task "${task.title}" (in_progress → todo)`, taskId: task.id });
  }
  return stale.length;
}

export async function processSession(
  sessionId: string,
  rt: Runtime,
  apiKey: string,
  log: LogFn,
): Promise<void> {
  const graph = createGraphQueries(rt);
  let round = 0;

  await recoverStaleTasks(sessionId, rt, log);

  while (round < MAX_ROUNDS) {
    round++;
    const ready = await graph.findReadyTasks(sessionId);
    if (ready.length === 0) break;

    await log('scheduler_round', { round, readyCount: ready.length });

    for (const task of ready) {
      try {
        await processOneTask(task, rt, apiKey, log);
      } catch (err) {
        await log('error', { context: 'scheduler', message: formatError(err), taskId: task.id });
      }
    }
  }
}
