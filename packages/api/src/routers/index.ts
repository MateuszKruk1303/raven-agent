import { protectedProcedure, publicProcedure, router } from "../index";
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
  sessions: sessionsRouter,
  tasks: tasksRouter,
  schedules: schedulesRouter,
});

export type AppRouter = typeof appRouter;
