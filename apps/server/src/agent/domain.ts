export type SessionStatus = 'active' | 'paused' | 'done';
export type ActorType = 'user' | 'agent';
export type ActorStatus = 'active' | 'idle';
export type TaskStatus = 'todo' | 'in_progress' | 'waiting' | 'blocked' | 'done';
export type TaskPriority = 'critical' | 'high' | 'medium' | 'low';
export type ItemType = 'message' | 'decision' | 'invocation' | 'result';
export type ArtifactKind = 'file' | 'plan' | 'diff' | 'image';
export type RelationType = 'depends_on' | 'assigned_to' | 'produces' | 'uses';
export type EntityKind = 'session' | 'actor' | 'task' | 'item' | 'artifact';
export type TaskRecoveryKind = 'explicit_block' | 'llm_transient' | 'runtime_error';

export interface MemoryState {
  observations: string;
  lastObservedSeq: number;
  observationTokens: number;
  generation: number;
}

export interface TaskRecoveryState {
  autoRetry: boolean;
  attempts: number;
  lastFailureKind: TaskRecoveryKind;
  lastFailureMessage: string;
  lastFailureAt: string;
  nextRetryAt?: string;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cachedTokens: number;
}

export const emptyUsage = (): TokenUsage => ({ inputTokens: 0, outputTokens: 0, totalTokens: 0, cachedTokens: 0 });
export const addUsage = (a: TokenUsage, b: TokenUsage): TokenUsage => ({
  inputTokens: a.inputTokens + b.inputTokens,
  outputTokens: a.outputTokens + b.outputTokens,
  totalTokens: a.totalTokens + b.totalTokens,
  cachedTokens: a.cachedTokens + b.cachedTokens,
});

export interface DbSession {
  id: string; title: string; task: string; goal?: string | null; status: string;
  usageJson?: TokenUsage | null; createdAt: Date; updatedAt: Date;
  promptFileSlug?: string | null; model: string; maxIterations: number;
  messagesJson?: unknown[] | null; observationsText?: string | null;
  iterationTimeoutMs?: number | null; memoryConfigJson?: string | null;
  enabledTools?: string[] | null;
}
export interface DbActor {
  id: string; sessionId: string; type: string; name: string; status: string;
  capabilitiesJson?: { tools: string[]; instructions: string; webSearch?: boolean } | null;
  createdAt: Date;
}
export interface DbTask {
  id: string; sessionId: string; title: string; description: string;
  status: string; dependsOn: string[]; priority: string;
  result?: string | null; taskOrder: number;
  startedAt?: Date | null; completedAt?: Date | null; createdAt: Date;
  parentTaskId?: string | null; ownerActorId?: string | null;
  memoryJson?: MemoryState | null; recoveryJson?: TaskRecoveryState | null;
}
export interface DbItem {
  id: string; sessionId: string; taskId?: string | null; actorId?: string | null;
  type: string; contentJson: Record<string, unknown>; sequence: number; createdAt: Date;
}
export interface DbArtifact {
  id: string; sessionId: string; taskId?: string | null;
  kind: string; path: string; version: number;
  metadataJson?: Record<string, unknown> | null; createdAt: Date;
}
export interface DbRelation {
  id: string; sessionId: string; fromKind: string; fromId: string;
  relationType: string; toKind: string; toId: string; createdAt: Date;
}
