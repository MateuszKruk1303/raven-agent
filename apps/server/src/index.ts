import { trpcServer } from "@hono/trpc-server";
import { createContext } from "@raven-agent/api/context";
import { appRouter } from "@raven-agent/api/routers/index";
import { auth } from "@raven-agent/auth";
import { db } from "@raven-agent/db";
import { agentLogs, agentSessions } from "@raven-agent/db/schema";
import { env } from "@raven-agent/env/server";
import { eq } from "drizzle-orm";
import { readFileSync, statSync } from "node:fs";
import { basename } from "node:path";

import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { streamSSE } from "hono/streaming";
import { runAgent } from "./agent/runner.js";
import { getOrCreateEmitter } from "./agent/emitter.js";
import { getContext } from "./agent/context-store.js";
import { findLogFile } from "./agent/session-logger.js";
import {
  spawnMcp,
  killMcp,
  getLiveStatuses,
  killAll,
  isMcpRunning,
  getLastOutput,
} from "./mcpManager.js";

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

// ── Local MCP process management ─────────────────────────────────────────────

app.post("/mcp/spawn", async (c) => {
  let body: { serverId: string; appName: string; port: number; envVars?: Record<string, string> };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const { serverId, appName, port, envVars } = body;
  if (!serverId || !appName || !port) return c.json({ error: "serverId, appName and port required" }, 400);

  try {
    spawnMcp({ serverId, appName, port, env: envVars });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[mcp/spawn] ${message}`);
    return c.json({ error: message }, 409);
  }

  // Wait for the process to bind its port, then verify it's still alive
  await new Promise((r) => setTimeout(r, 1500));

  if (!isMcpRunning(serverId)) {
    const output = getLastOutput(serverId);
    const detail = output.length > 0 ? `\n${output.join('\n')}` : '';
    return c.json(
      { error: `MCP process exited immediately after launch.${detail}` },
      500,
    );
  }

  return c.json({ ok: true });
});

app.post("/mcp/stop", async (c) => {
  const body = await c.req.json<{ serverId: string }>();
  const { serverId } = body;
  if (!serverId) return c.json({ error: "serverId required" }, 400);
  killMcp(serverId);
  return c.json({ ok: true });
});

app.post("/mcp/live-status", async (c) => {
  const body = await c.req.json<{ serverIds: string[] }>();
  const { serverIds = [] } = body;
  return c.json(getLiveStatuses(serverIds));
});

// ── Log file endpoints ───────────────────────────────────────────────────────

// Regex that matches the start of a log entry line:
// e.g. "2026-04-14T19:41:11.752Z  [tool_call]  name=fs_read"
const LOG_ENTRY_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d+Z\s{2}\[(\w+)\]/;

/** Read file lines synchronously — fine for files up to a few MB. */
function readAllLines(filePath: string): string[] {
  const content = readFileSync(filePath, "utf8");
  return content.split("\n");
}

/** Count occurrences of each log type from all entry-header lines. */
function computeTypeCounts(lines: string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const line of lines) {
    const m = LOG_ENTRY_RE.exec(line);
    if (m?.[1]) {
      counts[m[1]] = (counts[m[1]] ?? 0) + 1;
    }
  }
  return counts;
}

/** File metadata + type distribution (single pass). */
app.get("/agent/logs/file/:sessionId", (c) => {
  const sessionId = c.req.param("sessionId");
  const filePath = findLogFile(sessionId);

  if (!filePath) return c.json({ found: false });

  try {
    const stat = statSync(filePath);
    const lines = readAllLines(filePath);
    const typeCounts = computeTypeCounts(lines);

    return c.json({
      found: true,
      fileName: basename(filePath),
      sizeBytes: stat.size,
      totalLines: lines.length,
      modifiedAt: stat.mtime.toISOString(),
      typeCounts,
    });
  } catch {
    return c.json({ found: false });
  }
});

/** Paginated lines — ?from=0&count=200 */
app.get("/agent/logs/file/:sessionId/lines", (c) => {
  const sessionId = c.req.param("sessionId");
  const from  = Math.max(0, parseInt(c.req.query("from")  ?? "0", 10));
  const count = Math.min(500, Math.max(1, parseInt(c.req.query("count") ?? "200", 10)));

  const filePath = findLogFile(sessionId);
  if (!filePath) return c.json({ found: false, lines: [], from, count });

  try {
    const all = readAllLines(filePath);
    const slice = all.slice(from, from + count);
    return c.json({ found: true, lines: slice, from, count: slice.length, totalLines: all.length });
  } catch {
    return c.json({ found: false, lines: [], from, count });
  }
});

/** Full-text search — ?q=...&max=100 */
app.get("/agent/logs/file/:sessionId/search", (c) => {
  const sessionId = c.req.param("sessionId");
  const q   = (c.req.query("q") ?? "").trim();
  const max = Math.min(200, Math.max(1, parseInt(c.req.query("max") ?? "100", 10)));

  if (!q) return c.json({ found: true, results: [], total: 0 });

  const filePath = findLogFile(sessionId);
  if (!filePath) return c.json({ found: false, results: [], total: 0 });

  try {
    const all  = readAllLines(filePath);
    const lower = q.toLowerCase();
    const results: Array<{ lineNo: number; line: string }> = [];

    for (let i = 0; i < all.length; i++) {
      if (all[i]!.toLowerCase().includes(lower)) {
        results.push({ lineNo: i + 1, line: all[i]! });
        if (results.length >= max) break;
      }
    }

    return c.json({ found: true, results, total: results.length, capped: results.length >= max });
  } catch {
    return c.json({ found: false, results: [], total: 0 });
  }
});

/** Download raw log file. */
app.get("/agent/logs/file/:sessionId/download", (c) => {
  const sessionId = c.req.param("sessionId");
  const filePath = findLogFile(sessionId);
  if (!filePath) return c.json({ error: "Log file not found" }, 404);

  try {
    const content = readFileSync(filePath, "utf8");
    return new Response(content, {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition": `attachment; filename="${basename(filePath)}"`,
      },
    });
  } catch {
    return c.json({ error: "Failed to read log file" }, 500);
  }
});

// ── Context snapshot endpoint ────────────────────────────────────────────────

app.get("/agent/context/:sessionId", (c) => {
  const sessionId = c.req.param("sessionId");
  const ctx = getContext(sessionId);
  if (!ctx) return c.json({ found: false, messages: [], messageCount: 0, iteration: 0 });
  return c.json({ found: true, ...ctx });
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

process.on("exit", killAll);
process.on("SIGINT", () => { killAll(); process.exit(0); });
process.on("SIGTERM", () => { killAll(); process.exit(0); });

export default {
  port: Number(process.env.PORT) || 3000,
  idleTimeout: 120,
  fetch: app.fetch,
};
