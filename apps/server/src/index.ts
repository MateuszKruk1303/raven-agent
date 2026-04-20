import { trpcServer } from "@hono/trpc-server";
import { createContext } from "@raven-agent/api/context";
import { appRouter } from "@raven-agent/api/routers/index";
import { auth } from "@raven-agent/auth";
import { db } from "@raven-agent/db";
import { agentLogs, agentSessions } from "@raven-agent/db/schema";
import { env } from "@raven-agent/env/server";
import { eq } from "drizzle-orm";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";

import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { streamSSE } from "hono/streaming";
import { runAgent } from "./agent/runner.js";
import { getOrCreateEmitter } from "./agent/emitter.js";
import { startScheduler, stopScheduler } from "./agent/scheduler.js";
import { findLogFile } from "./agent/session-logger.js";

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
    createContext: (_opts, context) => {
      return createContext({ context });
    },
  }),
);

// ── Agent execution endpoint ─────────────────────────────────────────────────

app.post("/agent/execute", async (c) => {
  const body = await c.req.json<{ sessionId: string }>();
  const { sessionId } = body;

  if (!sessionId) {
    return c.json({ error: "sessionId required" }, 400);
  }

  const [session] = await db
    .select({ id: agentSessions.id, status: agentSessions.status })
    .from(agentSessions)
    .where(eq(agentSessions.id, sessionId));

  if (!session) {
    return c.json({ error: "Session not found" }, 404);
  }

  if (session.status === "running") {
    return c.json({ error: "Session already running" }, 409);
  }

  // Run agent in background (non-blocking)
  runAgent(sessionId, env.OPENROUTER_API_KEY).catch(console.error);

  return c.json({ ok: true, sessionId });
});

// ── SSE log stream endpoint ──────────────────────────────────────────────────

app.get("/agent/stream/:sessionId", async (c) => {
  const sessionId = c.req.param("sessionId");

  return streamSSE(c, async (stream) => {
    // Send existing logs first
    const existingLogs = await db
      .select()
      .from(agentLogs)
      .where(eq(agentLogs.sessionId, sessionId))
      .orderBy(agentLogs.timestamp);

    for (const log of existingLogs) {
      await stream.writeSSE({
        data: JSON.stringify({
          ...log,
          timestamp: log.timestamp.toISOString(),
        }),
      });
    }

    // Check if session is already done
    const [session] = await db
      .select({ status: agentSessions.status })
      .from(agentSessions)
      .where(eq(agentSessions.id, sessionId));

    if (!session || ["completed", "error", "stopped"].includes(session.status)) {
      await stream.writeSSE({ data: JSON.stringify({ type: "done" }) });
      return;
    }

    // Subscribe to live events
    const emitter = getOrCreateEmitter(sessionId);

    await new Promise<void>((resolve) => {
      const onLog = async (data: unknown) => {
        try {
          await stream.writeSSE({ data: JSON.stringify(data) });
        } catch {
          resolve();
        }
      };

      const onDone = async () => {
        try {
          await stream.writeSSE({ data: JSON.stringify({ type: "done" }) });
        } catch {
          // ignore
        }
        emitter.off("log", onLog);
        emitter.off("done", onDone);
        resolve();
      };

      emitter.on("log", onLog);
      emitter.on("done", onDone);

      // Cleanup if client disconnects
      stream.onAbort(() => {
        emitter.off("log", onLog);
        emitter.off("done", onDone);
        resolve();
      });
    });
  });
});

// ── Agent user-action endpoint ───────────────────────────────────────────────

app.post("/agent/action/:sessionId", async (c) => {
  const sessionId = c.req.param("sessionId");
  const body = await c.req.json<{ action: string }>();
  const { action } = body;

  if (!action || !["stop", "retry"].includes(action)) {
    return c.json({ error: "action must be 'stop' or 'retry'" }, 400);
  }

  const [session] = await db
    .select({ status: agentSessions.status })
    .from(agentSessions)
    .where(eq(agentSessions.id, sessionId));

  if (!session) return c.json({ error: "Session not found" }, 404);
  if (session.status !== "running") return c.json({ error: "Session not running" }, 409);

  const emitter = getOrCreateEmitter(sessionId);
  emitter.emit("user_action", action);

  return c.json({ ok: true });
});

// ── Buddy user-input endpoint ────────────────────────────────────────────────

app.post("/agent/buddy/:sessionId", async (c) => {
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

  const emitter = getOrCreateEmitter(sessionId);
  emitter.emit("buddy_response", response.trim());

  return c.json({ ok: true });
});

// ── Human-in-the-loop confirmation endpoint ──────────────────────────────────

app.post("/agent/confirm/:sessionId", async (c) => {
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

  const emitter = getOrCreateEmitter(sessionId);
  emitter.emit("confirmation_response", { approved, message: message?.trim() });

  return c.json({ ok: true });
});

// ── Agent continue endpoint (user sends follow-up message) ───────────────────

app.post("/agent/continue/:sessionId", async (c) => {
  const sessionId = c.req.param("sessionId");
  const body = await c.req.json<{ userMessage: string }>();
  const { userMessage } = body;

  if (typeof userMessage !== "string" || !userMessage.trim()) {
    return c.json({ error: "userMessage must be a non-empty string" }, 400);
  }

  const [session] = await db
    .select()
    .from(agentSessions)
    .where(eq(agentSessions.id, sessionId));

  if (!session) return c.json({ error: "Session not found" }, 404);
  if (session.status === "running") return c.json({ error: "Session is already running" }, 409);

  const storedMessages = Array.isArray(session.messagesJson) && session.messagesJson.length > 0
    ? session.messagesJson
    : null;

  if (!storedMessages) {
    return c.json({ error: "No conversation history found for this session" }, 422);
  }

  // Append new user message and reset session state
  const updatedMessages = [
    ...storedMessages,
    { role: "user", content: userMessage.trim() },
  ];

  await db
    .update(agentSessions)
    .set({ status: "running", result: null, messagesJson: updatedMessages })
    .where(eq(agentSessions.id, sessionId));

  // Persist the user message as a log entry so it appears in the stream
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

  // Run agent in background (non-blocking)
  runAgent(sessionId, env.OPENROUTER_API_KEY).catch(console.error);

  return c.json({ ok: true, logEntry: { ...logEntry, timestamp: logEntry.timestamp.toISOString() } });
});

// ── Agent stop endpoint ──────────────────────────────────────────────────────

app.post("/agent/stop/:sessionId", async (c) => {
  const sessionId = c.req.param("sessionId");

  const [session] = await db
    .select({ status: agentSessions.status })
    .from(agentSessions)
    .where(eq(agentSessions.id, sessionId));

  if (!session) return c.json({ error: "Session not found" }, 404);
  if (session.status !== "running") return c.json({ error: "Session not running" }, 409);

  // Signal the runner (if alive) to abort its in-flight LLM call
  const emitter = getOrCreateEmitter(sessionId);
  emitter.emit("stop");

  // Force-write "stopped" immediately — handles both active runners and
  // orphaned sessions where the server was restarted after the runner died
  await db
    .update(agentSessions)
    .set({ status: "stopped" })
    .where(eq(agentSessions.id, sessionId));

  return c.json({ ok: true });
});

// ── Log file endpoints ───────────────────────────────────────────────────────

const LOG_ENTRY_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d+Z\s{2}\[(\w+)\]/;

function readAllLines(filePath: string): string[] {
  return readFileSync(filePath, "utf8").split("\n");
}

function computeTypeCounts(lines: string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const line of lines) {
    const m = LOG_ENTRY_RE.exec(line);
    if (m?.[1]) counts[m[1]] = (counts[m[1]] ?? 0) + 1;
  }
  return counts;
}

app.get("/agent/logs/file/:sessionId", (c) => {
  const filePath = findLogFile(c.req.param("sessionId"));
  if (!filePath) return c.json({ found: false });
  try {
    const stat = statSync(filePath);
    const lines = readAllLines(filePath);
    return c.json({ found: true, fileName: basename(filePath), sizeBytes: stat.size, totalLines: lines.length, modifiedAt: stat.mtime.toISOString(), typeCounts: computeTypeCounts(lines) });
  } catch { return c.json({ found: false }); }
});

app.get("/agent/logs/file/:sessionId/lines", (c) => {
  const from  = Math.max(0, parseInt(c.req.query("from")  ?? "0", 10));
  const count = Math.min(500, Math.max(1, parseInt(c.req.query("count") ?? "200", 10)));
  const filePath = findLogFile(c.req.param("sessionId"));
  if (!filePath) return c.json({ found: false, lines: [], from, count });
  try {
    const all = readAllLines(filePath);
    const slice = all.slice(from, from + count);
    return c.json({ found: true, lines: slice, from, count: slice.length, totalLines: all.length });
  } catch { return c.json({ found: false, lines: [], from, count }); }
});

app.get("/agent/logs/file/:sessionId/search", (c) => {
  const q   = (c.req.query("q") ?? "").trim();
  const max = Math.min(200, Math.max(1, parseInt(c.req.query("max") ?? "100", 10)));
  if (!q) return c.json({ found: true, results: [], total: 0 });
  const filePath = findLogFile(c.req.param("sessionId"));
  if (!filePath) return c.json({ found: false, results: [], total: 0 });
  try {
    const all = readAllLines(filePath);
    const lower = q.toLowerCase();
    const results: Array<{ lineNo: number; line: string }> = [];
    for (let i = 0; i < all.length; i++) {
      if (all[i]!.toLowerCase().includes(lower)) {
        results.push({ lineNo: i + 1, line: all[i]! });
        if (results.length >= max) break;
      }
    }
    return c.json({ found: true, results, total: results.length, capped: results.length >= max });
  } catch { return c.json({ found: false, results: [], total: 0 }); }
});

app.get("/agent/logs/file/:sessionId/download", (c) => {
  const filePath = findLogFile(c.req.param("sessionId"));
  if (!filePath) return c.json({ error: "Log file not found" }, 404);
  try {
    return new Response(readFileSync(filePath, "utf8"), {
      headers: { "Content-Type": "text/plain; charset=utf-8", "Content-Disposition": `attachment; filename="${basename(filePath)}"` },
    });
  } catch { return c.json({ error: "Failed to read log file" }, 500); }
});

// ── Prompt files from filesystem ────────────────────────────────────────────
// Reads .md files from <repo-root>/prompts/ directory

const PROMPTS_DIR = resolve(process.cwd(), "../../prompts");

function safeReadPromptsDir(): Array<{ name: string; slug: string }> {
  try {
    return readdirSync(PROMPTS_DIR)
      .filter((f) => f.endsWith(".md"))
      .map((f) => ({ name: f.replace(/\.md$/, ""), slug: f.replace(/\.md$/, "") }));
  } catch {
    return [];
  }
}

app.get("/agent/prompt-files", (c) => {
  return c.json(safeReadPromptsDir());
});

app.get("/agent/prompt-files/:slug", (c) => {
  const slug = c.req.param("slug").replace(/[^a-zA-Z0-9_-]/g, "");
  if (!slug) return c.json({ error: "Invalid slug" }, 400);

  const filePath = join(PROMPTS_DIR, `${slug}.md`);
  try {
    const content = readFileSync(filePath, "utf8");
    return c.json({ slug, content });
  } catch {
    return c.json({ error: "Prompt file not found" }, 404);
  }
});

// ── Builtin tools list (for frontend seeding) ────────────────────────────────

app.get("/agent/builtin-tools", async (c) => {
  const { getAllBuiltinTools } = await import("./agent/tools/index.js");
  return c.json(getAllBuiltinTools().map(({ id, displayName, description, category, definition }) => ({
    id,
    name: definition.function.name,
    displayName,
    description,
    category,
  })));
});

// ── Centrala proxy ───────────────────────────────────────────────────────────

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

app.get("/", (c) => {
  return c.text("OK");
});

// ── Heartbeat scheduler ──────────────────────────────────────────────────────

startScheduler(env.OPENROUTER_API_KEY);

process.on("exit", () => { stopScheduler(); });
process.on("SIGINT", () => { stopScheduler(); process.exit(0); });
process.on("SIGTERM", () => { stopScheduler(); process.exit(0); });

export default {
  port: Number(process.env.PORT) || 3000,
  idleTimeout: 120,
  fetch: app.fetch,
};
