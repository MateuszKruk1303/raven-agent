import type { LegacyBuiltinTool, RegisteredTool, GraphToolContext } from "./types.js";

export function adaptLegacyTool(legacy: LegacyBuiltinTool): RegisteredTool {
  return {
    id: legacy.id,
    displayName: legacy.displayName,
    description: legacy.description,
    category: legacy.category,
    definition: {
      name: legacy.definition.function.name,
      description: legacy.definition.function.description,
      parameters: legacy.definition.function.parameters,
    },
    handler: async (ctx: GraphToolContext) => {
      const legacyCtx = {
        sessionId: ctx.task.sessionId,
        log: ctx.log,
        signal: new AbortController().signal,
        openrouterApiKey: ctx.apiKey,
      };
      const output = await legacy.handler(ctx.call.arguments, legacyCtx);
      return {
        status: "continue" as const,
        message: output.length > 200 ? output.slice(0, 200) + "..." : output,
        output,
      };
    },
  };
}
