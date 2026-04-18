/**
 * delegate_to_agent — spawns a specialized sub-agent and waits for its result.
 *
 * The parent session blocks until the child completes (synchronous delegation).
 * The child gets a full session in the DB with its own logs, Langfuse trace,
 * and file log. Its parentSessionId is recorded for traceability.
 */

import { eq } from "drizzle-orm";
import { db } from "@raven-agent/db";
import { agentSessions } from "@raven-agent/db/schema";
import { runAgent } from "../runner.js";
import { getAllAgents, getAgent } from "../agents/index.js";
import type { BuiltinTool } from "./types";

function buildDescription(): string {
  const agents = getAllAgents();
  const list = agents.map((a) => `  - "${a.id}": ${a.description}`).join("\n");
  return (
    "Delegate a task to a specialized sub-agent and wait synchronously for its result.\n\n" +
    "Available agents:\n" +
    list +
    "\n\n" +
    "The sub-agent runs as a full session with its own logs and tracing. " +
    "Returns the sub-agent's final response."
  );
}

const delegateToAgentTool: BuiltinTool = {
  id: "delegate_to_agent",
  displayName: "Delegate to Agent",
  description: "Spawn a specialized sub-agent for a task and await its result.",
  category: "control",
  definition: {
    type: "function",
    function: {
      name: "delegate_to_agent",
      description: buildDescription(),
      parameters: {
        type: "object",
        properties: {
          agent: {
            type: "string",
            description: 'ID of the agent to use (e.g. "browser")',
          },
          task: {
            type: "string",
            description: "Clear description of the task for the sub-agent to complete.",
          },
          model: {
            type: "string",
            description: "Optional model override. Defaults to the agent's default model.",
          },
        },
        required: ["agent", "task"],
      },
    },
  },

  handler: async (args, context) => {
    const agentId = String(args.agent);
    const task = String(args.task);
    const modelOverride = args.model ? String(args.model) : undefined;

    const agentDef = getAgent(agentId);
    if (!agentDef) {
      const available = getAllAgents().map((a) => a.id).join(", ");
      return `Error: unknown agent "${agentId}". Available: ${available}`;
    }

    const childSessionId = crypto.randomUUID();
    const model = modelOverride ?? agentDef.defaultModel;

    await db.insert(agentSessions).values({
      id: childSessionId,
      systemPromptContent: agentDef.systemPrompt,
      task,
      model,
      maxIterations: agentDef.defaultMaxIterations,
      enabledToolIds: JSON.stringify(agentDef.enabledToolIds),
      parentSessionId: context.sessionId,
      status: "pending",
    });

    await context.log("delegate_start", {
      agent: agentId,
      childSessionId,
      task,
      model,
    });

    try {
      await agentDef.setup?.(childSessionId);
      await runAgent(childSessionId, context.openrouterApiKey);
    } finally {
      await agentDef.teardown?.(childSessionId).catch(() => {});
    }

    const [child] = await db
      .select({ result: agentSessions.result, status: agentSessions.status })
      .from(agentSessions)
      .where(eq(agentSessions.id, childSessionId));

    await context.log("delegate_done", {
      agent: agentId,
      childSessionId,
      status: child?.status ?? "unknown",
    });

    if (!child?.result) {
      return `Sub-agent "${agentId}" (${childSessionId}) finished with status "${child?.status ?? "unknown"}" but returned no result.`;
    }

    return `[${agentDef.displayName} result]\n${child.result}`;
  },
};

export default delegateToAgentTool;
