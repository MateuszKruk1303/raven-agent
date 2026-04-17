import { db } from "@raven-agent/db";
import { agentTasks } from "@raven-agent/db/schema";
import type { TaskStatus } from "@raven-agent/db/schema";
import { and, eq } from "drizzle-orm";
import type { BuiltinTool } from "./types.js";

const taskUpdateTool: BuiltinTool = {
  id: "task_update",
  displayName: "Task Update",
  description: "Update the status of a task in the current task plan. Call this when you start or finish a task.",
  category: "tasks",
  definition: {
    type: "function",
    function: {
      name: "task_update",
      description:
        "Update a task's status in the session task plan. " +
        "Call with status='in_progress' when starting a task, " +
        "status='done' (with result) when finished, " +
        "or status='blocked' / 'skipped' when appropriate.",
      parameters: {
        type: "object",
        properties: {
          task_id: {
            type: "string",
            description: "The ID of the task to update (from the task plan)",
          },
          status: {
            type: "string",
            enum: ["in_progress", "done", "blocked", "skipped"],
            description: "New status for the task",
          },
          result: {
            type: "string",
            description: "Brief summary of what was accomplished (include when status is 'done')",
          },
        },
        required: ["task_id", "status"],
      },
    },
  },
  handler: async (args, context) => {
    const taskId = args["task_id"] as string;
    const status = args["status"] as string;
    const result = args["result"] as string | undefined;

    if (!taskId || !status) {
      return "Error: task_id and status are required";
    }

    const now = new Date();
    const updates: {
      status: TaskStatus;
      result?: string;
      startedAt?: Date;
      completedAt?: Date;
    } = { status: status as TaskStatus };

    if (status === "in_progress") {
      updates.startedAt = now;
    } else if (status === "done" || status === "blocked" || status === "skipped") {
      updates.completedAt = now;
      if (result) updates.result = result;
    }

    const [updated] = await db
      .update(agentTasks)
      .set(updates)
      .where(and(eq(agentTasks.id, taskId), eq(agentTasks.sessionId, context.sessionId)))
      .returning();

    if (!updated) {
      return `Error: Task "${taskId}" not found in this session`;
    }

    // Report progress across all tasks
    const allTasks = await db
      .select({ id: agentTasks.id, status: agentTasks.status, title: agentTasks.title })
      .from(agentTasks)
      .where(eq(agentTasks.sessionId, context.sessionId))
      .orderBy(agentTasks.taskOrder);

    const total = allTasks.length;
    const done = allTasks.filter((t) => t.status === "done").length;
    const pending = allTasks.filter((t) => t.status === "pending").length;
    const inProgress = allTasks.filter((t) => t.status === "in_progress").length;

    const nextPending = allTasks.find((t) => t.status === "pending");
    const nextHint = nextPending ? ` Next pending: "${nextPending.title}" (id: ${nextPending.id})` : " All tasks accounted for.";

    return (
      `Task "${updated.title}" → ${status}.${result ? ` Result: ${result}` : ""}\n` +
      `Progress: ${done}/${total} done, ${inProgress} in progress, ${pending} pending.${nextHint}`
    );
  },
};

export default taskUpdateTool;
