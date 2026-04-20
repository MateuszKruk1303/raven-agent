import type { TaskPriority, TaskStatus } from "@raven-agent/db/schema";

export type AgentTask = {
  id: string;
  title: string;
  description: string;
  status: TaskStatus;
  dependsOn: string[];
  priority: TaskPriority;
  result: string | null;
  taskOrder: number;
};

const TASK_STATUS_ICON: Record<TaskStatus, string> = {
  pending:     "⬜",
  in_progress: "🔄",
  done:        "✅",
  blocked:     "🚫",
  skipped:     "⏭️",
};

export function buildTaskPlanSection(tasks: AgentTask[]): string {
  if (tasks.length === 0) return "";

  const done = tasks.filter((t) => t.status === "done").length;
  const lines: string[] = [
    `## TASK PLAN (${done}/${tasks.length} completed)`,
    "",
    "Work through tasks in order. Respect dependencies (a task can only start when all its `requires` tasks are done).",
    "Use the `task_update` tool to mark each task as `in_progress` when you start it, and `done` (with result summary) when you finish.",
    "When all tasks are complete, write a final summary.",
    "",
  ];

  for (const task of tasks) {
    const icon = TASK_STATUS_ICON[task.status] ?? "?";
    const deps = task.dependsOn.length > 0 ? ` | requires: ${task.dependsOn.join(", ")}` : "";
    lines.push(`${icon} [${task.id}] ${task.title}${deps}`);
    if (task.description) lines.push(`   ${task.description}`);
    if (task.result) lines.push(`   → ${task.result}`);
  }

  return lines.join("\n");
}

/** Returns tasks eligible to start: pending tasks whose dependencies are all done. */
export function getEligibleTasks(tasks: AgentTask[]): AgentTask[] {
  const doneIds = new Set(tasks.filter((t) => t.status === "done").map((t) => t.id));
  return tasks.filter(
    (t) => t.status === "pending" && t.dependsOn.every((dep) => doneIds.has(dep)),
  );
}

export function buildErrorNotesSection(
  notes: Array<{ namespace: string; key: string; content: string; importance: string }>,
): string {
  if (notes.length === 0) return "";

  const lines = [
    "## LEARNED ERROR PATTERNS",
    "These are documented errors from previous sessions. Avoid repeating them.",
    "",
  ];

  for (const n of notes) {
    const toolName = n.namespace.replace(/^errors:/, "");
    lines.push(`• [${toolName}] ${n.key}: ${n.content}`);
  }

  return lines.join("\n");
}
