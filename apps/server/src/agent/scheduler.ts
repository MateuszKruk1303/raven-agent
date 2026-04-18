/**
 * Heartbeat scheduler — fires agent sessions on a configurable interval.
 *
 * Supports two modes:
 *   create  — creates a new session from the stored template each tick
 *   resume  — injects a message into an existing session and re-runs it
 *             (implements the "proactive primary session" pattern)
 */

import { db } from "@raven-agent/db";
import { agentSchedules, agentSessions, agentLogs } from "@raven-agent/db/schema";
import { and, eq, lte } from "drizzle-orm";
import { runAgent } from "./runner.js";

let schedulerInterval: ReturnType<typeof setInterval> | null = null;

export function startScheduler(openrouterApiKey: string): void {
  if (schedulerInterval) return;

  // Tick every 60 seconds
  schedulerInterval = setInterval(() => {
    runDueSchedules(openrouterApiKey).catch((err) =>
      console.error("[scheduler] tick error:", err),
    );
  }, 60_000);

  // Run once immediately on startup (catches schedules that fired while server was down)
  runDueSchedules(openrouterApiKey).catch((err) =>
    console.error("[scheduler] startup error:", err),
  );

  console.log("[scheduler] started");
}

export function stopScheduler(): void {
  if (schedulerInterval) {
    clearInterval(schedulerInterval);
    schedulerInterval = null;
    console.log("[scheduler] stopped");
  }
}

async function runDueSchedules(openrouterApiKey: string): Promise<void> {
  const now = new Date();

  const due = await db
    .select()
    .from(agentSchedules)
    .where(and(eq(agentSchedules.isEnabled, true), lte(agentSchedules.nextRunAt, now)));

  for (const schedule of due) {
    try {
      await executeSchedule(schedule, openrouterApiKey);
    } catch (err) {
      console.error(`[scheduler] failed to execute schedule "${schedule.name}" (${schedule.id}):`, err);
    }
  }
}

async function executeSchedule(
  schedule: typeof agentSchedules.$inferSelect,
  openrouterApiKey: string,
): Promise<void> {
  const nextRunAt = new Date(Date.now() + schedule.intervalMinutes * 60_000);

  // Advance the schedule regardless of outcome
  await db
    .update(agentSchedules)
    .set({ lastRunAt: new Date(), nextRunAt, runCount: schedule.runCount + 1 })
    .where(eq(agentSchedules.id, schedule.id));

  if (schedule.mode === "resume") {
    await executeResume(schedule, openrouterApiKey);
  } else {
    await executeCreate(schedule, openrouterApiKey);
  }
}

async function executeCreate(
  schedule: typeof agentSchedules.$inferSelect,
  openrouterApiKey: string,
): Promise<void> {
  const tpl = schedule.sessionTemplate;
  if (!tpl) {
    console.warn(`[scheduler] schedule "${schedule.name}" has no sessionTemplate — skipping`);
    return;
  }

  const sessionId = crypto.randomUUID();

  await db.insert(agentSessions).values({
    id: sessionId,
    systemPromptContent: tpl.systemPromptContent,
    task: tpl.task,
    model: tpl.model ?? "google/gemini-2.5-flash",
    maxIterations: tpl.maxIterations ?? 30,
    status: "pending",
    enabledToolIds: JSON.stringify(tpl.enabledToolIds ?? []),
  });

  console.log(`[scheduler] created session ${sessionId} for schedule "${schedule.name}"`);
  runAgent(sessionId, openrouterApiKey).catch((err) =>
    console.error(`[scheduler] session ${sessionId} error:`, err),
  );
}

async function executeResume(
  schedule: typeof agentSchedules.$inferSelect,
  openrouterApiKey: string,
): Promise<void> {
  const targetId = schedule.targetSessionId;
  const message = schedule.resumeMessage;

  if (!targetId || !message) {
    console.warn(`[scheduler] schedule "${schedule.name}" missing targetSessionId or resumeMessage — skipping`);
    return;
  }

  const [session] = await db
    .select()
    .from(agentSessions)
    .where(eq(agentSessions.id, targetId));

  if (!session) {
    console.warn(`[scheduler] target session ${targetId} not found — skipping`);
    return;
  }

  // Skip if already running
  if (session.status === "running") {
    console.log(`[scheduler] session ${targetId} already running — skipping`);
    return;
  }

  // Append scheduler message and reset session
  const storedMessages = Array.isArray(session.messagesJson) && session.messagesJson.length > 0
    ? session.messagesJson
    : null;

  const updatedMessages = storedMessages
    ? [...storedMessages, { role: "user", content: message }]
    : [{ role: "user", content: message }];

  await db
    .update(agentSessions)
    .set({ status: "running", result: null, messagesJson: updatedMessages })
    .where(eq(agentSessions.id, targetId));

  // Log the injected message
  await db.insert(agentLogs).values({
    id: crypto.randomUUID(),
    sessionId: targetId,
    type: "scheduler_trigger",
    payload: { scheduleId: schedule.id, scheduleName: schedule.name, message },
    timestamp: new Date(),
  });

  console.log(`[scheduler] resuming session ${targetId} for schedule "${schedule.name}"`);
  runAgent(targetId, openrouterApiKey).catch((err) =>
    console.error(`[scheduler] resumed session ${targetId} error:`, err),
  );
}
