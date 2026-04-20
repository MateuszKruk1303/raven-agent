import { db } from "@raven-agent/db";
import { agentLogs, agentSessions } from "@raven-agent/db/schema";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { getOrCreateEmitter } from "../agent/emitter.js";

export const agentStreamRoutes = new Hono();

agentStreamRoutes.get("/stream/:sessionId", async (c) => {
  const sessionId = c.req.param("sessionId");

  return streamSSE(c, async (stream) => {
    const existingLogs = await db
      .select()
      .from(agentLogs)
      .where(eq(agentLogs.sessionId, sessionId))
      .orderBy(agentLogs.timestamp);

    for (const log of existingLogs) {
      await stream.writeSSE({ data: JSON.stringify({ ...log, timestamp: log.timestamp.toISOString() }) });
    }

    const [session] = await db
      .select({ status: agentSessions.status })
      .from(agentSessions)
      .where(eq(agentSessions.id, sessionId));

    if (!session || ["completed", "error", "stopped"].includes(session.status)) {
      await stream.writeSSE({ data: JSON.stringify({ type: "done" }) });
      return;
    }

    const emitter = getOrCreateEmitter(sessionId);

    await new Promise<void>((resolve) => {
      const onLog = async (data: unknown) => {
        try { await stream.writeSSE({ data: JSON.stringify(data) }); }
        catch { resolve(); }
      };

      const onDone = async () => {
        try { await stream.writeSSE({ data: JSON.stringify({ type: "done" }) }); }
        catch { /* ignore */ }
        emitter.off("log", onLog);
        emitter.off("done", onDone);
        resolve();
      };

      emitter.on("log", onLog);
      emitter.on("done", onDone);

      stream.onAbort(() => {
        emitter.off("log", onLog);
        emitter.off("done", onDone);
        resolve();
      });
    });
  });
});
