import type { RegisteredTool, ToolHandler } from "../types.js";
import { getString } from "../args.js";

const handler: ToolHandler = async ({ call }) => {
  const reason = getString(call.arguments.reason, "reason");
  return { status: "blocked", message: reason, output: JSON.stringify({ ok: false, reason }) };
};

export const blockTaskTool: RegisteredTool = {
  id: "block_task",
  displayName: "Block Task",
  description: "Block the current task when you cannot make progress.",
  category: "graph",
  definition: {
    name: "block_task",
    description: "Block the current task when you cannot make progress.",
    parameters: {
      type: "object",
      properties: {
        reason: { type: "string", description: "Why the task is blocked" },
      },
      required: ["reason"],
      additionalProperties: false,
    },
  },
  handler,
};
