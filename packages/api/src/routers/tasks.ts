import { db } from "@raven-agent/db";
import { agentTasks } from "@raven-agent/db/schema";
import type { TaskStatus } from "@raven-agent/db/schema";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { publicProcedure, router } from "../index";

export const tasksRouter = router({
  /** List all tasks for a session, ordered by taskOrder */
  list: publicProcedure
    .input(z.object({ sessionId: z.string() }))
    .query(async ({ input }) => {
      return db
        .select()
        .from(agentTasks)
        .where(eq(agentTasks.sessionId, input.sessionId))
        .orderBy(asc(agentTasks.taskOrder));
    }),

  /** Manually update a task's status (e.g. reset a blocked task) */
  update: publicProcedure
    .input(
      z.object({
        taskId: z.string(),
        status: z.enum(["pending", "in_progress", "done", "blocked", "skipped"]).optional(),
        result: z.string().optional(),
      }),
    )
    .mutation(async ({ input }) => {
      const updates: {
        status?: TaskStatus;
        result?: string;
        startedAt?: Date | null;
        completedAt?: Date | null;
      } = {};

      if (input.status) {
        updates.status = input.status as TaskStatus;
        if (input.status === "in_progress") updates.startedAt = new Date();
        if (["done", "blocked", "skipped"].includes(input.status)) {
          updates.completedAt = new Date();
        }
        if (input.status === "pending") {
          updates.startedAt = null;
          updates.completedAt = null;
        }
      }

      if (input.result !== undefined) updates.result = input.result;

      const [updated] = await db
        .update(agentTasks)
        .set(updates)
        .where(eq(agentTasks.id, input.taskId))
        .returning();

      return updated ?? null;
    }),
});
