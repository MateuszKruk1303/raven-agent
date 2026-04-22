import type { RegisteredTool, ToolHandler } from "../types.js";
import { getString } from "../args.js";

const handler: ToolHandler = async ({ call }) => {
  const summary = getString(call.arguments.summary, "summary");
  return { status: "completed", message: summary, output: JSON.stringify({ ok: true, summary }) };
};

export const completeTaskTool: RegisteredTool = {
  id: "complete_task",
  displayName: "Complete Task",
  description: "Mark the current task finished once the work is truly done.",
  category: "graph",
  definition: {
    name: "complete_task",
    description: "Mark the current task finished once the work is truly done.",
    parameters: {
      type: "object",
      properties: {
        summary: { type: "string", description: "Short summary of what was completed" },
      },
      required: ["summary"],
      additionalProperties: false,
    },
  },
  handler,
};
