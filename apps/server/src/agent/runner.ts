import { db } from "@raven-agent/db";
import { agentLogs, agentSessions } from "@raven-agent/db/schema";
import { eq } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { PROMPTS_DIR } from "./config.js";
import { getOrCreateEmitter, removeEmitter } from "./emitter.js";
import { createRuntime } from "./runtime.js";
import { processSession } from "./scheduler/index.js";
import { getAgentDefinition } from "./agents/index.js";
import type { LogFn } from "./tools/types.js";

export { registerHooks } from "./hooks.js";
export type { AgentHooks } from "./hooks.js";

export async function runAgent(sessionId: string, openrouterApiKey: string): Promise<void> {
  const emitter = getOrCreateEmitter(sessionId);

  const log: LogFn = async (type, payload) => {
    const entry = { id: crypto.randomUUID(), sessionId, type, payload, timestamp: new Date() };
    try { await db.insert(agentLogs).values(entry); } catch { /* non-fatal */ }
    emitter.emit("log", { ...entry, timestamp: entry.timestamp.toISOString() });
  };

  const [sessionRow] = await db.select().from(agentSessions).where(eq(agentSessions.id, sessionId));
  if (!sessionRow) { emitter.emit("done", {}); return; }

  await db.update(agentSessions).set({ status: "running" }).where(eq(agentSessions.id, sessionId));

  const rt = createRuntime();

  try {
    const existingActors = await rt.actors.find(a => a.sessionId === sessionId);

    if (existingActors.length === 0) {
      const userActor = await rt.actors.add({
        id: crypto.randomUUID(),
        sessionId,
        type: 'user',
        name: 'user',
        status: 'active',
        capabilitiesJson: null,
        createdAt: new Date(),
      });

      const orchDef = getAgentDefinition('orchestrator')!;
      const systemInstructions = buildSystemPrompt(sessionRow);

      const orchestratorActor = await rt.actors.add({
        id: crypto.randomUUID(),
        sessionId,
        type: 'agent',
        name: 'orchestrator',
        status: 'active',
        capabilitiesJson: {
          tools: orchDef.tools,
          instructions: systemInstructions,
          webSearch: false,
        },
        createdAt: new Date(),
      });

      const rootTask = await rt.tasks.add({
        id: crypto.randomUUID(),
        sessionId,
        parentTaskId: null,
        ownerActorId: orchestratorActor.id,
        title: sessionRow.task,
        description: sessionRow.task,
        status: 'todo',
        dependsOn: [],
        priority: 'high',
        taskOrder: 0,
        result: null,
        startedAt: null,
        completedAt: null,
        createdAt: new Date(),
        memoryJson: null,
        recoveryJson: null,
      });

      await rt.items.add({
        id: crypto.randomUUID(),
        sessionId,
        taskId: rootTask.id,
        actorId: userActor.id,
        type: 'message',
        contentJson: { role: 'user', text: sessionRow.task },
        sequence: await rt.nextSequence(sessionId),
        createdAt: new Date(),
      });

      await rt.relations.add({
        id: crypto.randomUUID(),
        sessionId,
        fromKind: 'task',
        fromId: rootTask.id,
        relationType: 'assigned_to',
        toKind: 'actor',
        toId: orchestratorActor.id,
        createdAt: new Date(),
      });
    }

    await log("info", { message: `Agent started — model: ${sessionRow.model}` });

    await processSession(sessionId, rt, openrouterApiKey, log);

    const allTasks = await rt.tasks.find(t => t.sessionId === sessionId);
    const rootTaskFinal = allTasks.find(t => !t.parentTaskId);
    const finalResponse = rootTaskFinal?.result ?? "";

    await db.update(agentSessions)
      .set({ status: "completed", result: finalResponse })
      .where(eq(agentSessions.id, sessionId));

    await log("response", { message: finalResponse });

  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await db.update(agentSessions).set({ status: "error", result: message }).where(eq(agentSessions.id, sessionId));
    await log("error", { context: "agent", message });
  } finally {
    emitter.emit("done", {});
    setTimeout(() => removeEmitter(sessionId), 5000);
  }
}

function buildSystemPrompt(session: typeof agentSessions.$inferSelect): string {
  const orchDef = getAgentDefinition('orchestrator')!;
  const baseInstructions = orchDef.instructions;

  if (!session.promptFileSlug) {
    return baseInstructions;
  }

  const safeSlug = session.promptFileSlug.replace(/[^a-zA-Z0-9_-]/g, "");
  const filePath = join(PROMPTS_DIR, `${safeSlug}.md`);

  try {
    const promptContent = readFileSync(filePath, "utf8");
    return `${baseInstructions}\n\n---\n\n${promptContent}`;
  } catch {
    return baseInstructions;
  }
}
