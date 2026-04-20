import type { ToolContext } from "./tools/types.js";

export type LogFn = (type: string, payload: Record<string, unknown>) => Promise<void>;
export type ToolHandler = (args: Record<string, unknown>, context: ToolContext) => Promise<string>;

export async function executeTool(
  handler: ToolHandler,
  args: Record<string, unknown>,
  context: ToolContext,
): Promise<string> {
  return handler(args, context);
}
