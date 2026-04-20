import { db } from "@raven-agent/db";
import { agentLogs, agentSessions } from "@raven-agent/db/schema";
import { env } from "@raven-agent/env/server";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { getOrCreateEmitter } from "../agent/emitter.js";
import { runAgent } from "../agent/runner.js";

export const agentControlRoutes = new Hono();

agentControlRoutes.post("/execute", async (c) => {
  const body = await c.req.json<{ sessionId: string }>();
  const { sessionId } = body;

  if (!sessionId) return c.json({ error: "sessionId required" }, 400);

  const [session] = await db
    .select({ id: agentSessions.id, status: agentSessions.status })
    .from(agentSessions)
    .where(eq(agentSessions.id, sessionId));

  if (!session) return c.json({ error: "Session not found" }, 404);
  if (session.status === "running") return c.json({ error: "Session already running" }, 409);

  runAgent(sessionId, env.OPENROUTER_API_KEY).catch(console.error);

  return c.json({ ok: true, sessionId });
});


agentControlRoutes.post("/buddy/:sessionId", async (c) => {
  const sessionId = c.req.param("sessionId");
  const body = await c.req.json<{ response: string }>();
  const { response } = body;

  if (typeof response !== "string" || !response.trim()) {
    return c.json({ error: "response must be a non-empty string" }, 400);
  }

  const [session] = await db
    .select({ status: agentSessions.status })
    .from(agentSessions)
    .where(eq(agentSessions.id, sessionId));

  if (!session) return c.json({ error: "Session not found" }, 404);
  if (session.status !== "running") return c.json({ error: "Session not running" }, 409);

  getOrCreateEmitter(sessionId).emit("buddy_response", response.trim());

  return c.json({ ok: true });
});

agentControlRoutes.post("/confirm/:sessionId", async (c) => {
  const sessionId = c.req.param("sessionId");
  const body = await c.req.json<{ approved: boolean; message?: string }>();
  const { approved, message } = body;

  if (typeof approved !== "boolean") {
    return c.json({ error: "approved (boolean) is required" }, 400);
  }

  const [session] = await db
    .select({ status: agentSessions.status })
    .from(agentSessions)
    .where(eq(agentSessions.id, sessionId));

  if (!session) return c.json({ error: "Session not found" }, 404);
  if (session.status !== "awaiting_confirmation") {
    return c.json({ error: "Session is not awaiting confirmation" }, 409);
  }

  getOrCreateEmitter(sessionId).emit("confirmation_response", { approved, message: message?.trim() });

  return c.json({ ok: true });
});

agentControlRoutes.post("/continue/:sessionId", async (c) => {
  const sessionId = c.req.param("sessionId");
  const body = await c.req.json<{ userMessage: string }>();
  const { userMessage } = body;

  if (typeof userMessage !== "string" || !userMessage.trim()) {
    return c.json({ error: "userMessage must be a non-empty string" }, 400);
  }

  const [session] = await db.select().from(agentSessions).where(eq(agentSessions.id, sessionId));

  if (!session) return c.json({ error: "Session not found" }, 404);
  if (session.status === "running") return c.json({ error: "Session is already running" }, 409);

  const storedMessages = Array.isArray(session.messagesJson) && session.messagesJson.length > 0
    ? session.messagesJson
    : null;

  if (!storedMessages) {
    return c.json({ error: "No conversation history found for this session" }, 422);
  }

  const updatedMessages = [...storedMessages, { role: "user", content: userMessage.trim() }];

  await db
    .update(agentSessions)
    .set({ status: "running", result: null, messagesJson: updatedMessages })
    .where(eq(agentSessions.id, sessionId));

  const emitter = getOrCreateEmitter(sessionId);
  const logEntry = {
    id: crypto.randomUUID(),
    sessionId,
    type: "user_message",
    payload: { content: userMessage.trim() },
    timestamp: new Date(),
  };
  await db.insert(agentLogs).values(logEntry).catch(() => {});
  emitter.emit("log", { ...logEntry, timestamp: logEntry.timestamp.toISOString() });

  runAgent(sessionId, env.OPENROUTER_API_KEY).catch(console.error);

  return c.json({ ok: true, logEntry: { ...logEntry, timestamp: logEntry.timestamp.toISOString() } });
});

agentControlRoutes.post("/stop/:sessionId", async (c) => {
  const sessionId = c.req.param("sessionId");

  const [session] = await db
    .select({ status: agentSessions.status })
    .from(agentSessions)
    .where(eq(agentSessions.id, sessionId));

  if (!session) return c.json({ error: "Session not found" }, 404);
  if (session.status !== "running") return c.json({ error: "Session not running" }, 409);

  getOrCreateEmitter(sessionId).emit("stop");

  await db
    .update(agentSessions)
    .set({ status: "stopped" })
    .where(eq(agentSessions.id, sessionId));

  return c.json({ ok: true });
});
