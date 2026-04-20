import { trpcServer } from "@hono/trpc-server";
import { createContext } from "@raven-agent/api/context";
import { appRouter } from "@raven-agent/api/routers/index";
import { auth } from "@raven-agent/auth";
import { env } from "@raven-agent/env/server";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";

import { startScheduler, stopScheduler } from "./agent/scheduler.js";
import { agentControlRoutes } from "./routes/agent-control.js";
import { agentStreamRoutes } from "./routes/agent-stream.js";
import { logFileRoutes } from "./routes/log-files.js";
import { promptFileRoutes } from "./routes/prompt-files.js";

const app = new Hono();

app.use(logger());
app.use(
  "/*",
  cors({
    origin: env.CORS_ORIGIN,
    allowMethods: ["GET", "POST", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization"],
    credentials: true,
  }),
);

app.on(["POST", "GET"], "/api/auth/*", (c) => auth.handler(c.req.raw));

app.use(
  "/trpc/*",
  trpcServer({
    router: appRouter,
    createContext: (_opts, context) => createContext({ context }),
  }),
);

app.route("/agent", agentControlRoutes);
app.route("/agent", agentStreamRoutes);
app.route("/agent/logs", logFileRoutes);
app.route("/agent", promptFileRoutes);

app.post("/centrala/verify", async (c) => {
  const { task, answer } = await c.req.json<{ task: string; answer: unknown }>();
  const payload = { apikey: env.CENTRALA_API_KEY, task, answer };
  const res = await fetch("https://hub.ag3nts.org/verify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  return c.json(data, res.status as 200);
});

app.get("/", (c) => c.text("OK"));

startScheduler(env.OPENROUTER_API_KEY);

process.on("exit",   () => { stopScheduler(); });
process.on("SIGINT",  () => { stopScheduler(); process.exit(0); });
process.on("SIGTERM", () => { stopScheduler(); process.exit(0); });

export default {
  port: Number(process.env.PORT) || 3000,
  idleTimeout: 120,
  fetch: app.fetch,
};
