import type { RegisteredTool, ToolHandler } from "../types.js";
import { getString, getPositiveInteger, getStringArray } from "../args.js";
import { addItem, ensureRelation } from "../../runtime.js";

const handler: ToolHandler = async ({ call, task, actor, rt }) => {
  const actorName = getString(call.arguments.actorName, "actorName");
  const title = getString(call.arguments.title, "title");
  const instructions = getString(call.arguments.instructions, "instructions");
  const priority = getPositiveInteger(call.arguments.priority, 1);
  const dependsOnTaskIds = getStringArray(call.arguments.dependsOnTaskIds);

  const assignees = await rt.actors.find(a => a.sessionId === task.sessionId && a.name === actorName);
  const assignee = assignees[0];
  if (!assignee) throw new Error(`Unknown actor: ${actorName}`);

  const priorityMap: Record<number, string> = { 1: "high", 2: "medium", 3: "low", 4: "low" };
  const priorityStr = priorityMap[priority] ?? "medium";

  const childTask = await rt.tasks.add({
    id: crypto.randomUUID(),
    sessionId: task.sessionId,
    parentTaskId: task.id,
    ownerActorId: assignee.id,
    title,
    description: instructions,
    status: dependsOnTaskIds.length > 0 ? "waiting" : "todo",
    priority: priorityStr,
    dependsOn: [],
    taskOrder: 0,
    result: null,
    startedAt: null,
    completedAt: null,
    createdAt: new Date(),
    memoryJson: null,
    recoveryJson: null,
  });

  await ensureRelation(rt, task.sessionId, "task", childTask.id, "assigned_to", "actor", assignee.id);

  for (const depTaskId of dependsOnTaskIds) {
    await ensureRelation(rt, task.sessionId, "task", childTask.id, "depends_on", "task", depTaskId);
  }

  await addItem(rt, task.sessionId, "message", {
    role: "delegator", text: instructions, fromActor: actor.name,
  }, { taskId: childTask.id, actorId: actor.id });

  return {
    status: "continue",
    message: `Delegated "${title}" to ${assignee.name}. The scheduler will resume this task after child work finishes.`,
    output: JSON.stringify({
      taskId: childTask.id, actorName: assignee.name,
      title: childTask.title, status: childTask.status, dependsOnTaskIds,
    }),
  };
};

export const delegateTaskTool: RegisteredTool = {
  id: "delegate_task",
  displayName: "Delegate Task",
  description: "Create a child task assigned to an existing actor.",
  category: "graph",
  definition: {
    name: "delegate_task",
    description: "Create a child task assigned to an existing actor. Use returned task ids when creating dependency chains.",
    parameters: {
      type: "object",
      properties: {
        actorName: { type: "string", description: "Target actor name, e.g. researcher or writer" },
        title: { type: "string", description: "Short task title" },
        instructions: { type: "string", description: "Detailed instructions for the delegated task" },
        priority: { type: "integer", description: "Lower runs first. Default 1" },
        dependsOnTaskIds: {
          type: "array",
          description: "Task ids that must finish before this task can run",
          items: { type: "string" },
        },
      },
      required: ["actorName", "title", "instructions"],
      additionalProperties: false,
    },
  },
  handler,
};
