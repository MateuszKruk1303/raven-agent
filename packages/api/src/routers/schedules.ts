import { db } from "@raven-agent/db";
import { agentSchedules } from "@raven-agent/db/schema";
import type { ScheduleMode, SessionTemplate } from "@raven-agent/db/schema";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { publicProcedure, router } from "../index";

const sessionTemplateSchema = z.object({
  systemPromptContent: z.string().min(1),
  task: z.string().min(1),
  model: z.string().optional(),
  maxIterations: z.number().int().min(1).max(500).optional(),
  enabledToolIds: z.array(z.string()).optional(),
});

export const schedulesRouter = router({
  list: publicProcedure.query(async () => {
    return db.select().from(agentSchedules).orderBy(asc(agentSchedules.createdAt));
  }),

  get: publicProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ input }) => {
      const [schedule] = await db
        .select()
        .from(agentSchedules)
        .where(eq(agentSchedules.id, input.id));
      return schedule ?? null;
    }),

  create: publicProcedure
    .input(
      z.object({
        name: z.string().min(1),
        description: z.string().optional(),
        intervalMinutes: z.number().int().min(1),
        mode: z.enum(["create", "resume"]).default("create"),
        sessionTemplate: sessionTemplateSchema.optional(),
        targetSessionId: z.string().optional(),
        resumeMessage: z.string().optional(),
        /** Start firing immediately (nextRunAt = now) or after first interval */
        runImmediately: z.boolean().default(false),
      }),
    )
    .mutation(async ({ input }) => {
      const now = new Date();
      const nextRunAt = input.runImmediately
        ? now
        : new Date(now.getTime() + input.intervalMinutes * 60_000);

      const [created] = await db
        .insert(agentSchedules)
        .values({
          id: crypto.randomUUID(),
          name: input.name,
          description: input.description ?? null,
          isEnabled: true,
          intervalMinutes: input.intervalMinutes,
          mode: input.mode as ScheduleMode,
          sessionTemplate: (input.sessionTemplate as SessionTemplate) ?? null,
          targetSessionId: input.targetSessionId ?? null,
          resumeMessage: input.resumeMessage ?? null,
          nextRunAt,
        })
        .returning();

      return created;
    }),

  update: publicProcedure
    .input(
      z.object({
        id: z.string(),
        name: z.string().min(1).optional(),
        description: z.string().optional(),
        isEnabled: z.boolean().optional(),
        intervalMinutes: z.number().int().min(1).optional(),
        sessionTemplate: sessionTemplateSchema.optional(),
        targetSessionId: z.string().optional(),
        resumeMessage: z.string().optional(),
      }),
    )
    .mutation(async ({ input }) => {
      const { id, ...fields } = input;
      const [updated] = await db
        .update(agentSchedules)
        .set({
          ...fields,
          sessionTemplate: fields.sessionTemplate as SessionTemplate | undefined,
        })
        .where(eq(agentSchedules.id, id))
        .returning();
      return updated ?? null;
    }),

  delete: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ input }) => {
      await db.delete(agentSchedules).where(eq(agentSchedules.id, input.id));
      return { ok: true };
    }),

  toggle: publicProcedure
    .input(z.object({ id: z.string(), enabled: z.boolean() }))
    .mutation(async ({ input }) => {
      const [updated] = await db
        .update(agentSchedules)
        .set({ isEnabled: input.enabled })
        .where(eq(agentSchedules.id, input.id))
        .returning();
      return updated ?? null;
    }),
});
