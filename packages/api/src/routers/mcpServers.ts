import { db } from "@raven-agent/db";
import { mcpServers } from "@raven-agent/db/schema";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { publicProcedure, router } from "../index";

const mcpTypeEnum = z.enum(["sse", "stdio", "local"]);
const envVarsSchema = z.record(z.string(), z.string()).optional();

export const mcpServersRouter = router({
  list: publicProcedure.query(async () => {
    return db.select().from(mcpServers).orderBy(mcpServers.createdAt);
  }),

  create: publicProcedure
    .input(
      z.object({
        name: z.string().min(1),
        description: z.string().optional(),
        url: z.string().optional(),
        command: z.string().optional(),
        type: mcpTypeEnum.default("sse"),
        port: z.number().optional(),
        envVars: envVarsSchema,
      }),
    )
    .mutation(async ({ input }) => {
      const [created] = await db
        .insert(mcpServers)
        .values({
          id: crypto.randomUUID(),
          name: input.name,
          description: input.description ?? null,
          url: input.url ?? null,
          command: input.command ?? null,
          type: input.type,
          port: input.port ?? null,
          envVars: (input.envVars ?? {}) as Record<string, string>,
          isEnabled: false,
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
        url: z.string().optional(),
        command: z.string().optional(),
        type: mcpTypeEnum.optional(),
        port: z.number().optional(),
        isEnabled: z.boolean().optional(),
        envVars: envVarsSchema,
      }),
    )
    .mutation(async ({ input }) => {
      const { id, envVars, ...rest } = input;
      const patch: Partial<typeof mcpServers.$inferInsert> = { ...rest };
      if (envVars !== undefined) patch.envVars = envVars as Record<string, string>;
      const [updated] = await db
        .update(mcpServers)
        .set(patch)
        .where(eq(mcpServers.id, id))
        .returning();
      return updated;
    }),

  delete: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ input }) => {
      await db.delete(mcpServers).where(eq(mcpServers.id, input.id));
      return { ok: true };
    }),

  toggle: publicProcedure
    .input(z.object({ id: z.string(), isEnabled: z.boolean() }))
    .mutation(async ({ input }) => {
      const [updated] = await db
        .update(mcpServers)
        .set({ isEnabled: input.isEnabled })
        .where(eq(mcpServers.id, input.id))
        .returning();
      return updated;
    }),
});
