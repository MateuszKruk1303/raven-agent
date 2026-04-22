import { db } from "@raven-agent/db";
import { agentTasks } from "@raven-agent/db/schema";
import type { TaskStatus, TaskPriority } from "@raven-agent/db/schema";
import { and, eq, max } from "drizzle-orm";
import type { BuiltinTool } from "./types.js";

const STATUS_ICON: Record<TaskStatus, string> = {
  pending: "⬜",
  in_progress: "🔄",
  done: "✅",
  blocked: "🚫",
  skipped: "⏭️",
};

function formatTaskList(tasks: typeof agentTasks.$inferSelect[]): string {
  if (tasks.length === 0) return "No tasks in the list.";

  const done = tasks.filter((t) => t.status === "done").length;
  const lines: string[] = [`## Task List (${done}/${tasks.length} done)\n`];

  for (const t of tasks) {
    const icon = STATUS_ICON[t.status as TaskStatus] ?? "?";
    const deps = (t.dependsOn as string[]).length > 0 ? ` | requires: ${(t.dependsOn as string[]).join(", ")}` : "";
    const priority = t.priority !== "medium" ? ` [${t.priority}]` : "";
    lines.push(`${icon} [${t.id}] ${t.title}${priority}${deps}`);
    if (t.description) lines.push(`   ${t.description}`);
    if (t.result) lines.push(`   → ${t.result}`);
  }

  return lines.join("\n");
}

const taskListTool: BuiltinTool = {
  id: "task_list",
  displayName: "Task List",
  description:
    "Full task list management: plan (create initial list), add, list, update status, delete. " +
    "Use 'plan' at the start of work to define all tasks, then 'update' to mark progress.",
  category: "tasks",
  definition: {
    type: "function",
    function: {
      name: "task_list",
      description:
        "Manage the agent task list for this session.\n\n" +
        "Actions:\n" +
        "  • plan   — create the initial task list (clears existing tasks, then adds all provided)\n" +
        "  • add    — append a single task to the existing list\n" +
        "  • list   — display all tasks with their current status\n" +
        "  • update — change a task's status and optionally record a result\n" +
        "  • delete — remove a task from the list\n\n" +
        "Workflow: call 'plan' at the very start of work to break down the goal into tasks. " +
        "Call 'update' with status='in_progress' when starting a task, and 'done' (with result) when finished.",
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["plan", "add", "list", "update", "delete"],
            description: "Operation to perform.",
          },
          tasks: {
            type: "array",
            description: "List of tasks for the 'plan' action.",
            items: {
              type: "object",
              properties: {
                id: { type: "string", description: "Short unique ID, e.g. 't1', 'recon', 'exploit'" },
                title: { type: "string", description: "Short task title" },
                description: { type: "string", description: "What needs to be done (optional)" },
                priority: { type: "string", enum: ["critical", "high", "medium", "low"], description: "Priority (default: medium)" },
                depends_on: {
                  type: "array",
                  items: { type: "string" },
                  description: "IDs of tasks that must be done first",
                },
              },
              required: ["id", "title"],
            },
          },
          task: {
            type: "object",
            description: "Single task definition for the 'add' action.",
            properties: {
              id: { type: "string" },
              title: { type: "string" },
              description: { type: "string" },
              priority: { type: "string", enum: ["critical", "high", "medium", "low"] },
              depends_on: { type: "array", items: { type: "string" } },
            },
            required: ["id", "title"],
          },
          task_id: {
            type: "string",
            description: "ID of the task to update or delete.",
          },
          status: {
            type: "string",
            enum: ["pending", "in_progress", "done", "blocked", "skipped"],
            description: "New status for the 'update' action.",
          },
          result: {
            type: "string",
            description: "Summary of what was accomplished — include when status is 'done'.",
          },
        },
        required: ["action"],
      },
    },
  },

  handler: async (args, context) => {
    const action = args.action as string;

    // ── list ──────────────────────────────────────────────────────────────────
    if (action === "list") {
      const tasks = await db
        .select()
        .from(agentTasks)
        .where(eq(agentTasks.sessionId, context.sessionId))
        .orderBy(agentTasks.taskOrder);
      return formatTaskList(tasks);
    }

    // ── plan ──────────────────────────────────────────────────────────────────
    if (action === "plan") {
      const rawTasks = args.tasks as Array<{
        id: string;
        title: string;
        description?: string;
        priority?: string;
        depends_on?: string[];
      }>;
      if (!Array.isArray(rawTasks) || rawTasks.length === 0) {
        return "[ERROR] 'tasks' array is required for plan action.";
      }

      // Clear existing tasks for this session
      await db.delete(agentTasks).where(eq(agentTasks.sessionId, context.sessionId));

      const now = new Date();
      const rows = rawTasks.map((t, i) => ({
        id: t.id,
        sessionId: context.sessionId,
        title: t.title,
        description: t.description ?? "",
        status: "pending" as TaskStatus,
        dependsOn: t.depends_on ?? [],
        priority: (t.priority ?? "medium") as TaskPriority,
        taskOrder: i,
        result: null,
        startedAt: null,
        completedAt: null,
        createdAt: now,
      }));

      await db.insert(agentTasks).values(rows);

      await context.log("task_plan_created", {
        count: rows.length,
        taskIds: rows.map((r) => r.id),
      });

      return `Task plan created with ${rows.length} task(s):\n` + rows.map((r, i) => `${i + 1}. [${r.id}] ${r.title}`).join("\n");
    }

    // ── add ───────────────────────────────────────────────────────────────────
    if (action === "add") {
      const t = args.task as { id: string; title: string; description?: string; priority?: string; depends_on?: string[] } | undefined;
      if (!t?.id || !t?.title) return "[ERROR] 'task.id' and 'task.title' are required for add action.";

      // Get max taskOrder for this session
      const orderRows = await db
        .select({ maxOrder: max(agentTasks.taskOrder) })
        .from(agentTasks)
        .where(eq(agentTasks.sessionId, context.sessionId));
      const maxOrder = orderRows[0]?.maxOrder ?? -1;

      await db.insert(agentTasks).values({
        id: t.id,
        sessionId: context.sessionId,
        title: t.title,
        description: t.description ?? "",
        status: "pending" as TaskStatus,
        dependsOn: t.depends_on ?? [],
        priority: (t.priority ?? "medium") as TaskPriority,
        taskOrder: maxOrder + 1,
        result: null,
        startedAt: null,
        completedAt: null,
        createdAt: new Date(),
      });

      await context.log("task_added", { taskId: t.id, title: t.title });
      return `Task added: [${t.id}] ${t.title}`;
    }

    // ── update ────────────────────────────────────────────────────────────────
    if (action === "update") {
      const taskId = args.task_id as string;
      const status = args.status as TaskStatus;
      const result = args.result as string | undefined;

      if (!taskId) return "[ERROR] 'task_id' is required for update action.";
      if (!status) return "[ERROR] 'status' is required for update action.";

      // Guard: enforce dependencies before allowing in_progress
      if (status === "in_progress") {
        const [existing] = await db
          .select()
          .from(agentTasks)
          .where(and(eq(agentTasks.id, taskId), eq(agentTasks.sessionId, context.sessionId)))
          .limit(1);
        if (!existing) return `[ERROR] Task "${taskId}" not found in this session.`;

        const deps = (existing.dependsOn as string[]) ?? [];
        if (deps.length > 0) {
          const allTasks = await db
            .select({ id: agentTasks.id, status: agentTasks.status, title: agentTasks.title })
            .from(agentTasks)
            .where(eq(agentTasks.sessionId, context.sessionId));
          const taskMap = new Map(allTasks.map((t) => [t.id, t]));
          const unfinished = deps.filter((id) => {
            const dep = taskMap.get(id);
            return dep && dep.status !== "done" && dep.status !== "skipped";
          });
          if (unfinished.length > 0) {
            const names = unfinished.map((id) => {
              const dep = taskMap.get(id);
              return `[${id}] ${dep?.title ?? id} (${dep?.status ?? "unknown"})`;
            });
            return `[ERROR] Cannot start "${taskId}" — unfinished dependencies: ${names.join(", ")}. Complete those first.`;
          }
        }
      }

      const now = new Date();
      const updates: { status: TaskStatus; result?: string; startedAt?: Date; completedAt?: Date } = { status };

      if (status === "in_progress") updates.startedAt = now;
      else if (status === "done" || status === "blocked" || status === "skipped") {
        updates.completedAt = now;
        if (result) updates.result = result;
      }

      const [updated] = await db
        .update(agentTasks)
        .set(updates)
        .where(and(eq(agentTasks.id, taskId), eq(agentTasks.sessionId, context.sessionId)))
        .returning();

      if (!updated) return `[ERROR] Task "${taskId}" not found in this session.`;

      const allTasks = await db
        .select({ id: agentTasks.id, status: agentTasks.status, title: agentTasks.title })
        .from(agentTasks)
        .where(eq(agentTasks.sessionId, context.sessionId))
        .orderBy(agentTasks.taskOrder);

      const total = allTasks.length;
      const doneCount = allTasks.filter((t) => t.status === "done").length;
      const pending = allTasks.filter((t) => t.status === "pending").length;
      const inProgress = allTasks.filter((t) => t.status === "in_progress").length;
      const nextPending = allTasks.find((t) => t.status === "pending");
      const nextHint = nextPending ? ` Next: "${nextPending.title}" (${nextPending.id})` : " All tasks accounted for.";

      return (
        `${STATUS_ICON[status]} [${taskId}] ${updated.title} → ${status}.${result ? ` Result: ${result}` : ""}\n` +
        `Progress: ${doneCount}/${total} done, ${inProgress} in progress, ${pending} pending.${nextHint}`
      );
    }

    // ── delete ────────────────────────────────────────────────────────────────
    if (action === "delete") {
      const taskId = args.task_id as string;
      if (!taskId) return "[ERROR] 'task_id' is required for delete action.";

      const deleted = await db
        .delete(agentTasks)
        .where(and(eq(agentTasks.id, taskId), eq(agentTasks.sessionId, context.sessionId)))
        .returning({ id: agentTasks.id, title: agentTasks.title });

      if (deleted.length === 0) return `[ERROR] Task "${taskId}" not found in this session.`;

      await context.log("task_deleted", { taskId, title: deleted[0]?.title });
      return `Deleted task: [${taskId}] ${deleted[0]?.title}`;
    }

    return `[ERROR] Unknown action "${action}". Must be: plan, add, list, update, delete.`;
  },
};

export default taskListTool;
