import { relations } from "drizzle-orm";
import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

export type ScheduleMode = "create" | "resume";

// ── Task status and priority types ───────────────────────────────────────────
export type TaskStatus = "pending" | "in_progress" | "done" | "blocked" | "skipped";
export type TaskPriority = "critical" | "high" | "medium" | "low";

export const systemPrompts = pgTable("system_prompts", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description"),
  content: text("content").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});

export const tools = pgTable("tools", {
  id: text("id").primaryKey(),
  name: text("name").notNull().unique(),
  displayName: text("display_name").notNull(),
  description: text("description").notNull(),
  category: text("category").notNull().default("builtin"),
  isEnabled: boolean("is_enabled").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});

export const agentSessions = pgTable(
  "agent_sessions",
  {
    id: text("id").primaryKey(),
    systemPromptId: text("system_prompt_id").references(() => systemPrompts.id, {
      onDelete: "set null",
    }),
    systemPromptContent: text("system_prompt_content").notNull(),
    task: text("task").notNull(),
    status: text("status").notNull().default("pending"),
    result: text("result"),
    model: text("model").notNull().default("anthropic/claude-sonnet-4-6"),
    maxIterations: integer("max_iterations").notNull().default(30),
    enabledToolIds: text("enabled_tool_ids").notNull().default("[]"),
    messagesJson: jsonb("messages_json").$type<unknown[]>(),
    /** Compressed observations block from the Observational Memory system */
    observationsText: text("observations_text"),
    /** Per-session LLM call timeout in ms (null = use default 120s) */
    iterationTimeoutMs: integer("iteration_timeout_ms"),
    /** JSON config for memory thresholds: { rawThreshold?, observationThreshold?, keepAfterCompression? } */
    memoryConfigJson: text("memory_config_json"),
    /** Marks this as the persistent "primary" session for a user/agent */
    isPrimary: boolean("is_primary").notNull().default(false),
    /** Set when this session was spawned by another session via delegate_to_agent */
    parentSessionId: text("parent_session_id"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [index("agent_sessions_status_idx").on(table.status)],
);

/**
 * Structured task plan for a session.
 * The agent works through tasks in order, using the task_update tool to track progress.
 * Supports dependencies: a task is eligible when all its dependsOn tasks are done.
 */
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
  },
  (table) => [index("agent_tasks_session_idx").on(table.sessionId)],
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

export const systemPromptRelations = relations(systemPrompts, ({ many }) => ({
  sessions: many(agentSessions),
}));

export const agentSessionRelations = relations(agentSessions, ({ many, one }) => ({
  logs: many(agentLogs),
  tasks: many(agentTasks),
  systemPrompt: one(systemPrompts, {
    fields: [agentSessions.systemPromptId],
    references: [systemPrompts.id],
  }),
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

export type NoteImportance = "critical" | "high" | "medium" | "low";

/**
 * Persistent cross-session scratchpad for agents.
 * Notes are keyed by (namespace, key) — upsert on conflict keeps the latest value.
 * Namespace groups notes by task/topic (e.g. "firmware"); key is a short human label.
 */
export type SessionTemplate = {
  systemPromptContent: string;
  task: string;
  model?: string;
  maxIterations?: number;
  enabledToolIds?: string[];
};

/**
 * Scheduled agent executions (heartbeat / cron-style triggers).
 *
 * mode="create"  → creates a fresh session from sessionTemplate on each tick
 * mode="resume"  → injects resumeMessage into targetSessionId and re-runs it
 */
export const agentSchedules = pgTable(
  "agent_schedules",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    description: text("description"),
    isEnabled: boolean("is_enabled").notNull().default(true),
    /** How often to fire, in minutes */
    intervalMinutes: integer("interval_minutes").notNull(),
    mode: text("mode").notNull().default("create").$type<ScheduleMode>(),
    /** mode=create: full session config */
    sessionTemplate: jsonb("session_template").$type<SessionTemplate>(),
    /** mode=resume: session to continue */
    targetSessionId: text("target_session_id"),
    /** mode=resume: message injected into the session */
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
    /** Task/topic grouping, e.g. "firmware", "recon", "general" */
    namespace: text("namespace").notNull(),
    /** Short unique label within the namespace, e.g. "password", "failed_approach_1" */
    key: text("key").notNull(),
    /** The actual fact or observation */
    content: text("content").notNull(),
    /** Importance level for the agent to prioritise reading */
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
