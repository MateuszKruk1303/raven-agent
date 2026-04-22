import { db } from "@raven-agent/db";
import { agentSessions, agentActors, agentTasks, agentItems, agentArtifacts, agentRelations } from "@raven-agent/db/schema";
import { eq, max } from "drizzle-orm";
import { resolve } from "node:path";
import type {
  DbSession, DbActor, DbTask, DbItem, DbArtifact, DbRelation,
  TokenUsage, MemoryState,
  EntityKind, RelationType, ArtifactKind, ItemType,
} from "./domain.js";

export type { DbSession, DbActor, DbTask, DbItem, DbArtifact, DbRelation };

export interface SessionStore {
  get: (id: string) => Promise<DbSession | undefined>;
  update: (id: string, data: Partial<DbSession>) => Promise<DbSession | undefined>;
}

export interface ActorStore {
  add: (data: DbActor) => Promise<DbActor>;
  getById: (id: string) => Promise<DbActor | undefined>;
  find: (predicate: (a: DbActor) => boolean) => Promise<DbActor[]>;
  update: (id: string, data: Partial<DbActor>) => Promise<DbActor | undefined>;
}

export interface TaskStore {
  add: (data: DbTask) => Promise<DbTask>;
  getById: (id: string) => Promise<DbTask | undefined>;
  find: (predicate: (t: DbTask) => boolean) => Promise<DbTask[]>;
  update: (id: string, data: Partial<DbTask>) => Promise<DbTask | undefined>;
}

export interface ItemStore {
  add: (data: DbItem) => Promise<DbItem>;
  find: (predicate: (i: DbItem) => boolean) => Promise<DbItem[]>;
}

export interface ArtifactStore {
  add: (data: DbArtifact) => Promise<DbArtifact>;
  getById: (id: string) => Promise<DbArtifact | undefined>;
  find: (predicate: (a: DbArtifact) => boolean) => Promise<DbArtifact[]>;
  update: (id: string, data: Partial<DbArtifact>) => Promise<DbArtifact | undefined>;
}

export interface RelationStore {
  add: (data: DbRelation) => Promise<DbRelation>;
  find: (predicate: (r: DbRelation) => boolean) => Promise<DbRelation[]>;
  ensureRelation: (
    sessionId: string,
    fromKind: EntityKind,
    fromId: string,
    relationType: RelationType,
    toKind: EntityKind,
    toId: string,
  ) => Promise<DbRelation>;
}

export interface Runtime {
  readonly dataDir: string;
  readonly sessions: SessionStore;
  readonly actors: ActorStore;
  readonly tasks: TaskStore;
  readonly items: ItemStore;
  readonly artifacts: ArtifactStore;
  readonly relations: RelationStore;
  nextSequence: (sessionId: string) => Promise<number>;
}

function rowToSession(row: typeof agentSessions.$inferSelect): DbSession {
  return {
    id: row.id,
    title: row.task,
    task: row.task,
    goal: row.goal,
    status: row.status,
    usageJson: row.usageJson as TokenUsage | null | undefined,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    promptFileSlug: row.promptFileSlug,
    model: row.model,
    maxIterations: row.maxIterations,
    messagesJson: row.messagesJson as unknown[] | null | undefined,
    observationsText: row.observationsText,
    iterationTimeoutMs: row.iterationTimeoutMs,
    memoryConfigJson: row.memoryConfigJson,
    enabledTools: row.enabledTools as string[] | null | undefined,
  };
}

function rowToActor(row: typeof agentActors.$inferSelect): DbActor {
  return {
    id: row.id,
    sessionId: row.sessionId,
    type: row.type,
    name: row.name,
    status: row.status,
    capabilitiesJson: row.capabilitiesJson as { tools: string[]; instructions: string; webSearch?: boolean } | null | undefined,
    createdAt: row.createdAt,
  };
}

function rowToTask(row: typeof agentTasks.$inferSelect): DbTask {
  return {
    id: row.id,
    sessionId: row.sessionId,
    title: row.title,
    description: row.description,
    status: row.status,
    dependsOn: (row.dependsOn as string[]) ?? [],
    priority: row.priority,
    result: row.result,
    taskOrder: row.taskOrder,
    startedAt: row.startedAt,
    completedAt: row.completedAt,
    createdAt: row.createdAt,
    parentTaskId: row.parentTaskId,
    ownerActorId: row.ownerActorId,
    memoryJson: row.memoryJson as MemoryState | null | undefined,
    recoveryJson: row.recoveryJson as DbTask['recoveryJson'],
  };
}

function rowToItem(row: typeof agentItems.$inferSelect): DbItem {
  return {
    id: row.id,
    sessionId: row.sessionId,
    taskId: row.taskId,
    actorId: row.actorId,
    type: row.type,
    contentJson: (row.contentJson as Record<string, unknown>) ?? {},
    sequence: row.sequence,
    createdAt: row.createdAt,
  };
}

function rowToArtifact(row: typeof agentArtifacts.$inferSelect): DbArtifact {
  return {
    id: row.id,
    sessionId: row.sessionId,
    taskId: row.taskId,
    kind: row.kind,
    path: row.path,
    version: row.version,
    metadataJson: row.metadataJson as Record<string, unknown> | null | undefined,
    createdAt: row.createdAt,
  };
}

function rowToRelation(row: typeof agentRelations.$inferSelect): DbRelation {
  return {
    id: row.id,
    sessionId: row.sessionId,
    fromKind: row.fromKind,
    fromId: row.fromId,
    relationType: row.relationType,
    toKind: row.toKind,
    toId: row.toId,
    createdAt: row.createdAt,
  };
}

export function createRuntime(): Runtime {
  const dataDir = process.env.DATA_DIR
    ? resolve(process.env.DATA_DIR)
    : resolve(process.cwd(), "../../.data");

  const sessions: SessionStore = {
    get: async (id) => {
      const [row] = await db.select().from(agentSessions).where(eq(agentSessions.id, id));
      return row ? rowToSession(row) : undefined;
    },
    update: async (id, data) => {
      const updateData: Record<string, unknown> = {};
      if (data.status !== undefined) updateData.status = data.status;
      if (data.goal !== undefined) updateData.goal = data.goal;
      if (data.usageJson !== undefined) updateData.usageJson = data.usageJson;
      if (data.messagesJson !== undefined) updateData.messagesJson = data.messagesJson;
      if (data.observationsText !== undefined) updateData.observationsText = data.observationsText;
      if (Object.keys(updateData).length === 0) return sessions.get(id);
      const [row] = await db.update(agentSessions).set(updateData).where(eq(agentSessions.id, id)).returning();
      return row ? rowToSession(row) : undefined;
    },
  };

  const actors: ActorStore = {
    add: async (data) => {
      const [row] = await db.insert(agentActors).values({
        id: data.id,
        sessionId: data.sessionId,
        type: data.type,
        name: data.name,
        status: data.status,
        capabilitiesJson: data.capabilitiesJson ?? null,
        createdAt: data.createdAt,
      }).returning();
      return rowToActor(row!);
    },
    getById: async (id) => {
      const [row] = await db.select().from(agentActors).where(eq(agentActors.id, id));
      return row ? rowToActor(row) : undefined;
    },
    find: async (predicate) => {
      const rows = await db.select().from(agentActors);
      return rows.map(rowToActor).filter(predicate);
    },
    update: async (id, data) => {
      const updateData: Record<string, unknown> = {};
      if (data.status !== undefined) updateData.status = data.status;
      if (data.capabilitiesJson !== undefined) updateData.capabilitiesJson = data.capabilitiesJson;
      if (data.type !== undefined) updateData.type = data.type;
      if (data.name !== undefined) updateData.name = data.name;
      if (Object.keys(updateData).length === 0) return actors.getById(id);
      const [row] = await db.update(agentActors).set(updateData).where(eq(agentActors.id, id)).returning();
      return row ? rowToActor(row) : undefined;
    },
  };

  const tasks: TaskStore = {
    add: async (data) => {
      const insertValues = {
        id: data.id,
        sessionId: data.sessionId,
        title: data.title,
        description: data.description ?? "",
        status: data.status as typeof agentTasks.$inferInsert['status'],
        dependsOn: (data.dependsOn ?? []) as string[],
        priority: data.priority as typeof agentTasks.$inferInsert['priority'],
        result: data.result ?? null,
        taskOrder: data.taskOrder ?? 0,
        startedAt: data.startedAt ?? null,
        completedAt: data.completedAt ?? null,
        createdAt: data.createdAt,
        parentTaskId: data.parentTaskId ?? null,
        ownerActorId: data.ownerActorId ?? null,
        memoryJson: (data.memoryJson ?? null) as typeof agentTasks.$inferInsert['memoryJson'],
        recoveryJson: (data.recoveryJson ?? null) as typeof agentTasks.$inferInsert['recoveryJson'],
      };
      const [row] = await db.insert(agentTasks).values(insertValues).returning();
      return rowToTask(row!);
    },
    getById: async (id) => {
      const [row] = await db.select().from(agentTasks).where(eq(agentTasks.id, id));
      return row ? rowToTask(row) : undefined;
    },
    find: async (predicate) => {
      const rows = await db.select().from(agentTasks);
      return rows.map(rowToTask).filter(predicate);
    },
    update: async (id, data) => {
      const updateData: Record<string, unknown> = {};
      if (data.status !== undefined) updateData.status = data.status;
      if (data.result !== undefined) updateData.result = data.result;
      if (data.startedAt !== undefined) updateData.startedAt = data.startedAt;
      if (data.completedAt !== undefined) updateData.completedAt = data.completedAt;
      if (data.memoryJson !== undefined) updateData.memoryJson = data.memoryJson;
      if (data.recoveryJson !== undefined) updateData.recoveryJson = data.recoveryJson;
      if (data.ownerActorId !== undefined) updateData.ownerActorId = data.ownerActorId;
      if (data.parentTaskId !== undefined) updateData.parentTaskId = data.parentTaskId;
      if (data.priority !== undefined) updateData.priority = data.priority;
      if (data.title !== undefined) updateData.title = data.title;
      if (Object.keys(updateData).length === 0) return tasks.getById(id);
      const [row] = await db.update(agentTasks).set(updateData).where(eq(agentTasks.id, id)).returning();
      return row ? rowToTask(row) : undefined;
    },
  };

  const items: ItemStore = {
    add: async (data) => {
      const [row] = await db.insert(agentItems).values({
        id: data.id,
        sessionId: data.sessionId,
        taskId: data.taskId ?? null,
        actorId: data.actorId ?? null,
        type: data.type,
        contentJson: data.contentJson ?? {},
        sequence: data.sequence,
        createdAt: data.createdAt,
      }).returning();
      return rowToItem(row!);
    },
    find: async (predicate) => {
      const rows = await db.select().from(agentItems);
      return rows.map(rowToItem).filter(predicate);
    },
  };

  const artifactStore: ArtifactStore = {
    add: async (data) => {
      const [row] = await db.insert(agentArtifacts).values({
        id: data.id,
        sessionId: data.sessionId,
        taskId: data.taskId ?? null,
        kind: data.kind,
        path: data.path,
        version: data.version,
        metadataJson: data.metadataJson ?? null,
        createdAt: data.createdAt,
      }).returning();
      return rowToArtifact(row!);
    },
    getById: async (id) => {
      const [row] = await db.select().from(agentArtifacts).where(eq(agentArtifacts.id, id));
      return row ? rowToArtifact(row) : undefined;
    },
    find: async (predicate) => {
      const rows = await db.select().from(agentArtifacts);
      return rows.map(rowToArtifact).filter(predicate);
    },
    update: async (id, data) => {
      const updateData: Record<string, unknown> = {};
      if (data.version !== undefined) updateData.version = data.version;
      if (data.taskId !== undefined) updateData.taskId = data.taskId;
      if (data.metadataJson !== undefined) updateData.metadataJson = data.metadataJson;
      if (data.path !== undefined) updateData.path = data.path;
      if (Object.keys(updateData).length === 0) return artifactStore.getById(id);
      const [row] = await db.update(agentArtifacts).set(updateData).where(eq(agentArtifacts.id, id)).returning();
      return row ? rowToArtifact(row) : undefined;
    },
  };

  const relationsStore: RelationStore = {
    add: async (data) => {
      const [row] = await db.insert(agentRelations).values({
        id: data.id,
        sessionId: data.sessionId,
        fromKind: data.fromKind,
        fromId: data.fromId,
        relationType: data.relationType,
        toKind: data.toKind,
        toId: data.toId,
        createdAt: data.createdAt,
      }).returning();
      return rowToRelation(row!);
    },
    find: async (predicate) => {
      const rows = await db.select().from(agentRelations);
      return rows.map(rowToRelation).filter(predicate);
    },
    ensureRelation: async (sessionId, fromKind, fromId, relationType, toKind, toId) => {
      const existing = await relationsStore.find(
        r => r.sessionId === sessionId && r.fromKind === fromKind && r.fromId === fromId
          && r.relationType === relationType && r.toKind === toKind && r.toId === toId,
      );
      if (existing[0]) return existing[0];
      return relationsStore.add({
        id: crypto.randomUUID(),
        sessionId,
        fromKind,
        fromId,
        relationType,
        toKind,
        toId,
        createdAt: new Date(),
      });
    },
  };

  const nextSequence = async (sessionId: string): Promise<number> => {
    const result = await db.select({ maxSeq: max(agentItems.sequence) })
      .from(agentItems)
      .where(eq(agentItems.sessionId, sessionId));
    return (result[0]?.maxSeq ?? 0) + 1;
  };

  return {
    dataDir,
    sessions,
    actors,
    tasks,
    items,
    artifacts: artifactStore,
    relations: relationsStore,
    nextSequence,
  };
}

export async function addItem(
  rt: Runtime,
  sessionId: string,
  type: ItemType,
  content: Record<string, unknown>,
  opts?: { taskId?: string; actorId?: string },
): Promise<DbItem> {
  return rt.items.add({
    id: crypto.randomUUID(),
    sessionId,
    taskId: opts?.taskId ?? null,
    actorId: opts?.actorId ?? null,
    type,
    contentJson: content,
    sequence: await rt.nextSequence(sessionId),
    createdAt: new Date(),
  });
}

export async function addRelation(
  rt: Runtime,
  sessionId: string,
  fromKind: EntityKind,
  fromId: string,
  relationType: RelationType,
  toKind: EntityKind,
  toId: string,
): Promise<DbRelation> {
  return rt.relations.add({
    id: crypto.randomUUID(),
    sessionId,
    fromKind,
    fromId,
    relationType,
    toKind,
    toId,
    createdAt: new Date(),
  });
}

export async function addArtifact(
  rt: Runtime,
  sessionId: string,
  kind: ArtifactKind,
  artifactPath: string,
  opts?: { metadata?: Record<string, unknown>; taskId?: string },
): Promise<DbArtifact> {
  return rt.artifacts.add({
    id: crypto.randomUUID(),
    sessionId,
    taskId: opts?.taskId ?? null,
    kind,
    path: artifactPath,
    version: 1,
    metadataJson: opts?.metadata ?? null,
    createdAt: new Date(),
  });
}

export async function ensureRelation(
  rt: Runtime,
  sessionId: string,
  fromKind: EntityKind,
  fromId: string,
  relationType: RelationType,
  toKind: EntityKind,
  toId: string,
): Promise<DbRelation> {
  return rt.relations.ensureRelation(sessionId, fromKind, fromId, relationType, toKind, toId);
}
