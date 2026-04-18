import { protectedProcedure, publicProcedure, router } from "../index";
import { systemPromptsRouter } from "./systemPrompts";
import { toolsRouter } from "./tools";
import { sessionsRouter } from "./sessions";
import { tasksRouter } from "./tasks";
import { schedulesRouter } from "./schedules";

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
  sessions: sessionsRouter,
  tasks: tasksRouter,
  schedules: schedulesRouter,
});

export type AppRouter = typeof appRouter;
