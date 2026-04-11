import { db } from "@raven-agent/db";
import { agentLogs, agentSessions } from "@raven-agent/db/schema";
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
      }),
    )
    .mutation(async ({ input }) => {
      const [created] = await db
        .insert(agentSessions)
        .values({
          id: crypto.randomUUID(),
          systemPromptId: input.systemPromptId ?? null,
          systemPromptContent: input.systemPromptContent,
          task: input.task,
          model: input.model,
          maxIterations: input.maxIterations,
          status: "pending",
          enabledToolIds: JSON.stringify(input.enabledToolIds),
          enabledMcpServerIds: JSON.stringify(input.enabledMcpServerIds),
        })
        .returning();
      return created;
    }),

  delete: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ input }) => {
      await db.delete(agentSessions).where(eq(agentSessions.id, input.id));
      return { ok: true };
    }),
});
