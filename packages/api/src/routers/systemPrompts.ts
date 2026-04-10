import { db } from "@raven-agent/db";
import { systemPrompts } from "@raven-agent/db/schema";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { publicProcedure, router } from "../index";

export const systemPromptsRouter = router({
  list: publicProcedure.query(async () => {
    return db
      .select()
      .from(systemPrompts)
      .orderBy(systemPrompts.createdAt);
  }),

  get: publicProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ input }) => {
      const [prompt] = await db
        .select()
        .from(systemPrompts)
        .where(eq(systemPrompts.id, input.id));
      return prompt ?? null;
    }),

  create: publicProcedure
    .input(
      z.object({
        name: z.string().min(1),
        description: z.string().optional(),
        content: z.string().min(1),
      }),
    )
    .mutation(async ({ input }) => {
      const [created] = await db
        .insert(systemPrompts)
        .values({
          id: crypto.randomUUID(),
          name: input.name,
          description: input.description ?? null,
          content: input.content,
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
        content: z.string().min(1).optional(),
      }),
    )
    .mutation(async ({ input }) => {
      const { id, ...data } = input;
      const [updated] = await db
        .update(systemPrompts)
        .set(data)
        .where(eq(systemPrompts.id, id))
        .returning();
      return updated;
    }),

  delete: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ input }) => {
      await db.delete(systemPrompts).where(eq(systemPrompts.id, input.id));
      return { ok: true };
    }),
});
