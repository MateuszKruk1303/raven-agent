import { protectedProcedure, publicProcedure, router } from "../index";
import { systemPromptsRouter } from "./systemPrompts";
import { toolsRouter } from "./tools";
import { mcpServersRouter } from "./mcpServers";
import { sessionsRouter } from "./sessions";

export const appRouter = router({
  healthCheck: publicProcedure.query(() => {
    return "OK";
  }),
  privateData: protectedProcedure.query(({ ctx }) => {
    return {
      message: "This is private",
      user: ctx.session.user,
    };
  }),
  systemPrompts: systemPromptsRouter,
  tools: toolsRouter,
  mcpServers: mcpServersRouter,
  sessions: sessionsRouter,
});

export type AppRouter = typeof appRouter;
