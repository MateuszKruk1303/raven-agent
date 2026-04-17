import { db } from "@raven-agent/db";
import { agentLogs, agentSessions, agentTasks } from "@raven-agent/db/schema";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { publicProcedure, router } from "../index";

export const sessionsRouter = router({
  list: publicProcedure.query(async () => {
    return db
      .select()
      .from(agentSessions)
      .orderBy(desc(agentSessions.createdAt))
      .limit(50);
  }),

  get: publicProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ input }) => {
      const [session] = await db
        .select()
        .from(agentSessions)
        .where(eq(agentSessions.id, input.id));
      return session ?? null;
    }),

  logs: publicProcedure
    .input(z.object({ sessionId: z.string() }))
    .query(async ({ input }) => {
      return db
        .select()
        .from(agentLogs)
        .where(eq(agentLogs.sessionId, input.sessionId))
        .orderBy(agentLogs.timestamp);
    }),

  create: publicProcedure
    .input(
      z.object({
        systemPromptId: z.string().optional(),
        systemPromptContent: z.string().min(1),
        task: z.string().min(1),
        model: z.string().min(1).default("anthropic/claude-sonnet-4-6"),
        maxIterations: z.number().int().min(1).max(500).default(30),
        enabledToolIds: z.array(z.string()).default([]),
        enabledMcpServerIds: z.array(z.string()).default([]),
        /** LLM call timeout per iteration in ms (null = default 120s) */
        iterationTimeoutMs: z.number().int().min(5_000).max(600_000).nullable().optional(),
        /** Memory compression thresholds override */
        memoryConfig: z
          .object({
            rawThreshold: z.number().int().min(1_000).optional(),
            observationThreshold: z.number().int().min(1_000).optional(),
            keepAfterCompression: z.number().int().min(500).optional(),
          })
          .optional(),
        /** Structured task plan — agent works through these using task_update tool */
        tasks: z
          .array(
            z.object({
              id: z.string().min(1),
              title: z.string().min(1),
              description: z.string().default(""),
              dependsOn: z.array(z.string()).default([]),
              priority: z.enum(["critical", "high", "medium", "low"]).default("medium"),
            }),
          )
          .default([]),
      }),
    )
    .mutation(async ({ input }) => {
      const sessionId = crypto.randomUUID();

      const [created] = await db
        .insert(agentSessions)
        .values({
          id: sessionId,
          systemPromptId: input.systemPromptId ?? null,
          systemPromptContent: input.systemPromptContent,
          task: input.task,
          model: input.model,
          maxIterations: input.maxIterations,
          status: "pending",
          enabledToolIds: JSON.stringify(input.enabledToolIds),
          enabledMcpServerIds: JSON.stringify(input.enabledMcpServerIds),
          iterationTimeoutMs: input.iterationTimeoutMs ?? null,
          memoryConfigJson: input.memoryConfig ? JSON.stringify(input.memoryConfig) : null,
        })
        .returning();

      // Insert tasks if a plan was provided
      if (input.tasks.length > 0) {
        await db.insert(agentTasks).values(
          input.tasks.map((t, idx) => ({
            id: t.id,
            sessionId,
            title: t.title,
            description: t.description,
            status: "pending" as const,
            dependsOn: t.dependsOn,
            priority: t.priority,
            taskOrder: idx,
          })),
        );
      }

      return created;
    }),

  delete: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ input }) => {
      await db.delete(agentSessions).where(eq(agentSessions.id, input.id));
      return { ok: true };
    }),
});
