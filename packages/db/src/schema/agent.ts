import { relations } from "drizzle-orm";
import { boolean, index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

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

export const mcpServers = pgTable("mcp_servers", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description"),
  url: text("url"),
  command: text("command"),
  type: text("type").notNull().default("sse"),
  port: integer("port"),
  isEnabled: boolean("is_enabled").notNull().default(false),
  /** Environment variables for locally-spawned servers (type = "local") */
  envVars: jsonb("env_vars").$type<Record<string, string>>().notNull().default({}),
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
    enabledMcpServerIds: text("enabled_mcp_server_ids").notNull().default("[]"),
    messagesJson: jsonb("messages_json").$type<unknown[]>(),
    /** Compressed observations block from the Observational Memory system */
    observationsText: text("observations_text"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [index("agent_sessions_status_idx").on(table.status)],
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
  systemPrompt: one(systemPrompts, {
    fields: [agentSessions.systemPromptId],
    references: [systemPrompts.id],
  }),
}));

export const agentLogRelations = relations(agentLogs, ({ one }) => ({
  session: one(agentSessions, {
    fields: [agentLogs.sessionId],
    references: [agentSessions.id],
  }),
}));
