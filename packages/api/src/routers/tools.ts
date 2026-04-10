import { db } from "@raven-agent/db";
import { tools } from "@raven-agent/db/schema";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { publicProcedure, router } from "../index";

export const toolsRouter = router({
  list: publicProcedure.query(async () => {
    return db.select().from(tools).orderBy(tools.category, tools.displayName);
  }),

  toggle: publicProcedure
    .input(z.object({ id: z.string(), isEnabled: z.boolean() }))
    .mutation(async ({ input }) => {
      const [updated] = await db
        .update(tools)
        .set({ isEnabled: input.isEnabled })
        .where(eq(tools.id, input.id))
        .returning();
      return updated;
    }),

  seed: publicProcedure
    .input(
      z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          displayName: z.string(),
          description: z.string(),
          category: z.string(),
        }),
      ),
    )
    .mutation(async ({ input }) => {
      for (const tool of input) {
        await db
          .insert(tools)
          .values({
            id: tool.id,
            name: tool.name,
            displayName: tool.displayName,
            description: tool.description,
            category: tool.category,
            isEnabled: true,
          })
          .onConflictDoNothing();
      }
      return { ok: true };
    }),
});
