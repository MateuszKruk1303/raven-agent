import type { DbItem, MemoryState, TokenUsage } from "../domain.js";
import { emptyUsage, addUsage } from "../domain.js";
import type { Runtime } from "../runtime.js";
import { serializeItems, runObserver, estimateTokens } from "./observer.js";
import { runReflector } from "./reflector.js";
import { DEFAULT_MEMORY_CONFIG, type MemoryConfig } from "./types.js";

const ACTIVE_TAIL_RATIO = 0.3;
const MIN_ACTIVE_TAIL_TOKENS = 120;

const freshMemory = (): MemoryState => ({
  observations: "",
  lastObservedSeq: 0,
  observationTokens: 0,
  generation: 0,
});

const estimateItemTokens = (
  item: DbItem,
  actorNames: Map<string, string>,
): number => estimateTokens(serializeItems([item], actorNames));

const splitByTailBudget = (
  items: DbItem[],
  tailBudget: number,
  actorNames: Map<string, string>,
): { head: DbItem[]; tail: DbItem[] } => {
  let tailTokens = 0;
  let splitIndex = items.length;

  for (let i = items.length - 1; i >= 0; i -= 1) {
    const tokens = estimateItemTokens(items[i]!, actorNames);
    if (tailTokens + tokens > tailBudget && splitIndex < items.length) break;
    tailTokens += tokens;
    splitIndex = i;
  }

  while (splitIndex > 0 && splitIndex < items.length) {
    const current = items[splitIndex];
    const previous = items[splitIndex - 1];
    if (current?.type === "result" && previous?.type === "invocation") {
      splitIndex -= 1;
      continue;
    }
    break;
  }

  return {
    head: items.slice(0, splitIndex),
    tail: items.slice(splitIndex),
  };
};

export async function processTaskMemory(
  taskId: string,
  apiKey: string,
  rt: Runtime,
  config: MemoryConfig = DEFAULT_MEMORY_CONFIG,
): Promise<void> {
  const task = await rt.tasks.getById(taskId);
  if (!task) return;

  const memory: MemoryState = task.memoryJson ?? freshMemory();

  const newItems = await rt.items.find(
    i => i.taskId === taskId && i.sequence > memory.lastObservedSeq,
  );
  if (newItems.length === 0) return;

  const actors = await rt.actors.find(a => a.sessionId === task.sessionId);
  const actorNames = new Map(actors.map(a => [a.id, a.name]));
  const pendingTokens = estimateTokens(serializeItems(newItems, actorNames));

  if (pendingTokens < config.observationThresholdTokens) {
    return;
  }

  let memoryUsage: TokenUsage = emptyUsage();

  const tailBudget = Math.max(
    MIN_ACTIVE_TAIL_TOKENS,
    Math.floor(config.observationThresholdTokens * ACTIVE_TAIL_RATIO),
  );
  const { head } = splitByTailBudget(newItems, tailBudget, actorNames);
  const itemsToObserve = head.length > 0 ? head : newItems;

  const observed = await runObserver(apiKey, memory.observations, itemsToObserve, actorNames);
  memoryUsage = addUsage(memoryUsage, observed.usage);
  if (!observed.observations) {
    return;
  }

  const sealedThroughSeq = itemsToObserve[itemsToObserve.length - 1]?.sequence;
  if (sealedThroughSeq === undefined) {
    return;
  }

  const merged = memory.observations
    ? `${memory.observations.trim()}\n\n${observed.observations.trim()}`
    : observed.observations.trim();

  memory.observations = merged;
  memory.lastObservedSeq = sealedThroughSeq;
  memory.observationTokens = estimateTokens(merged);

  if (memory.observationTokens > config.reflectionThresholdTokens) {
    try {
      const reflected = await runReflector(apiKey, memory.observations, config.reflectionTargetTokens);
      memoryUsage = addUsage(memoryUsage, reflected.usage);
      memory.observations = reflected.observations;
      memory.observationTokens = reflected.tokenCount;
      memory.generation += 1;
    } catch {
      // best-effort
    }
  }

  await rt.tasks.update(task.id, { memoryJson: memory });

  if (memoryUsage.totalTokens > 0) {
    const session = await rt.sessions.get(task.sessionId);
    if (session) {
      const prev = session.usageJson ?? emptyUsage();
      await rt.sessions.update(task.sessionId, { usageJson: addUsage(prev, memoryUsage) });
    }
  }
}
