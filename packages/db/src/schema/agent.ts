import { relations } from "drizzle-orm";
import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

export type ScheduleMode = "create" | "resume";

export type TaskStatus = "pending" | "in_progress" | "done" | "blocked" | "skipped" | "todo" | "waiting";
export type TaskPriority = "critical" | "high" | "medium" | "low";

export const agentSessions = pgTable(
  "agent_sessions",
  {
    id: text("id").primaryKey(),
    promptFileSlug: text("prompt_file_slug"),
    task: text("task").notNull(),
    goal: text("goal"),
    status: text("status").notNull().default("pending"),
    result: text("result"),
    model: text("model").notNull().default("anthropic/claude-sonnet-4-6"),
    maxIterations: integer("max_iterations").notNull().default(30),
    messagesJson: jsonb("messages_json").$type<unknown[]>(),
    observationsText: text("observations_text"),
    iterationTimeoutMs: integer("iteration_timeout_ms"),
    memoryConfigJson: text("memory_config_json"),
    isPrimary: boolean("is_primary").notNull().default(false),
    parentSessionId: text("parent_session_id"),
    enabledTools: jsonb("enabled_tools").$type<string[]>(),
    usageJson: jsonb("usage_json").$type<{ inputTokens: number; outputTokens: number; totalTokens: number; cachedTokens: number }>(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [index("agent_sessions_status_idx").on(table.status)],
);

export const agentTasks = pgTable(
  "agent_tasks",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id")
      .notNull()
      .references(() => agentSessions.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    status: text("status").notNull().default("pending").$type<TaskStatus>(),
    dependsOn: jsonb("depends_on").$type<string[]>().notNull().default([]),
    priority: text("priority").notNull().default("medium").$type<TaskPriority>(),
    result: text("result"),
    taskOrder: integer("task_order").notNull().default(0),
    startedAt: timestamp("started_at"),
    completedAt: timestamp("completed_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    parentTaskId: text("parent_task_id"),
    ownerActorId: text("owner_actor_id"),
    memoryJson: jsonb("memory_json").$type<{ observations: string; lastObservedSeq: number; observationTokens: number; generation: number }>(),
    recoveryJson: jsonb("recovery_json").$type<{ autoRetry: boolean; attempts: number; lastFailureKind: string; lastFailureMessage: string; lastFailureAt: string; nextRetryAt?: string }>(),
  },
  (table) => [index("agent_tasks_session_idx").on(table.sessionId)],
);

export const agentActors = pgTable(
  "agent_actors",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id").notNull().references(() => agentSessions.id, { onDelete: "cascade" }),
    type: text("type").notNull().default("agent"),
    name: text("name").notNull(),
    status: text("status").notNull().default("idle"),
    capabilitiesJson: jsonb("capabilities_json").$type<{ tools: string[]; instructions: string; webSearch?: boolean }>(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [index("agent_actors_session_idx").on(table.sessionId)],
);

export const agentItems = pgTable(
  "agent_items",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id").notNull().references(() => agentSessions.id, { onDelete: "cascade" }),
    taskId: text("task_id").references(() => agentTasks.id, { onDelete: "cascade" }),
    actorId: text("actor_id"),
    type: text("type").notNull(),
    contentJson: jsonb("content_json").notNull().default({}),
    sequence: integer("sequence").notNull().default(0),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("agent_items_session_idx").on(table.sessionId),
    index("agent_items_task_idx").on(table.taskId),
  ],
);

export const agentArtifacts = pgTable(
  "agent_artifacts",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id").notNull().references(() => agentSessions.id, { onDelete: "cascade" }),
    taskId: text("task_id").references(() => agentTasks.id, { onDelete: "set null" }),
    kind: text("kind").notNull().default("file"),
    path: text("path").notNull(),
    version: integer("version").notNull().default(1),
    metadataJson: jsonb("metadata_json").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [index("agent_artifacts_session_idx").on(table.sessionId)],
);

export const agentRelations = pgTable(
  "agent_relations",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id").notNull().references(() => agentSessions.id, { onDelete: "cascade" }),
    fromKind: text("from_kind").notNull(),
    fromId: text("from_id").notNull(),
    relationType: text("relation_type").notNull(),
    toKind: text("to_kind").notNull(),
    toId: text("to_id").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("agent_relations_session_idx").on(table.sessionId),
    index("agent_relations_from_idx").on(table.fromId),
  ],
);

export const agentLogs = pgTable(
  "agent_logs",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id")
      .notNull()
      .references(() => agentSessions.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    payload: jsonb("payload").notNull().default({}),
    timestamp: timestamp("timestamp").defaultNow().notNull(),
  },
  (table) => [index("agent_logs_session_idx").on(table.sessionId)],
);

export const agentSessionRelations = relations(agentSessions, ({ many }) => ({
  logs: many(agentLogs),
  tasks: many(agentTasks),
  actors: many(agentActors),
  items: many(agentItems),
  artifacts: many(agentArtifacts),
  relations: many(agentRelations),
}));

export const agentTaskRelations = relations(agentTasks, ({ one }) => ({
  session: one(agentSessions, {
    fields: [agentTasks.sessionId],
    references: [agentSessions.id],
  }),
}));

export const agentLogRelations = relations(agentLogs, ({ one }) => ({
  session: one(agentSessions, {
    fields: [agentLogs.sessionId],
    references: [agentSessions.id],
  }),
}));

export const agentActorRelations = relations(agentActors, ({ one }) => ({
  session: one(agentSessions, {
    fields: [agentActors.sessionId],
    references: [agentSessions.id],
  }),
}));

export const agentItemRelations = relations(agentItems, ({ one }) => ({
  session: one(agentSessions, {
    fields: [agentItems.sessionId],
    references: [agentSessions.id],
  }),
  task: one(agentTasks, {
    fields: [agentItems.taskId],
    references: [agentTasks.id],
  }),
}));

export const agentArtifactRelations = relations(agentArtifacts, ({ one }) => ({
  session: one(agentSessions, {
    fields: [agentArtifacts.sessionId],
    references: [agentSessions.id],
  }),
  task: one(agentTasks, {
    fields: [agentArtifacts.taskId],
    references: [agentTasks.id],
  }),
}));

export const agentRelationRelations = relations(agentRelations, ({ one }) => ({
  session: one(agentSessions, {
    fields: [agentRelations.sessionId],
    references: [agentSessions.id],
  }),
}));

export type NoteImportance = "critical" | "high" | "medium" | "low";

export type SessionTemplate = {
  promptFileSlug: string;
  task: string;
  model?: string;
  maxIterations?: number;
};

export const agentSchedules = pgTable(
  "agent_schedules",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    description: text("description"),
    isEnabled: boolean("is_enabled").notNull().default(true),
    intervalMinutes: integer("interval_minutes").notNull(),
    mode: text("mode").notNull().default("create").$type<ScheduleMode>(),
    sessionTemplate: jsonb("session_template").$type<SessionTemplate>(),
    targetSessionId: text("target_session_id"),
    resumeMessage: text("resume_message"),
    lastRunAt: timestamp("last_run_at"),
    nextRunAt: timestamp("next_run_at").notNull(),
    runCount: integer("run_count").notNull().default(0),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [index("agent_schedules_next_run_idx").on(table.nextRunAt, table.isEnabled)],
);

export const agentNotes = pgTable(
  "agent_notes",
  {
    id: text("id").primaryKey(),
    namespace: text("namespace").notNull(),
    key: text("key").notNull(),
    content: text("content").notNull(),
    importance: text("importance").notNull().default("medium").$type<NoteImportance>(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    index("agent_notes_namespace_idx").on(table.namespace),
    uniqueIndex("agent_notes_namespace_key_uniq").on(table.namespace, table.key),
  ],
);
