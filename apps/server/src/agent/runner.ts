import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { db } from "@raven-agent/db";
import { agentLogs, agentSessions, mcpServers } from "@raven-agent/db/schema";
import { eq, inArray } from "drizzle-orm";
import OpenAI from "openai";
import { getOrCreateEmitter, removeEmitter } from "./emitter.js";
import { getBuiltinTool } from "./tools/index.js";
import type { ToolContext } from "./tools/types.js";

const MAX_ITERATIONS = 30;
const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

export async function runAgent(sessionId: string, openrouterApiKey: string) {
  const emitter = getOrCreateEmitter(sessionId);

  const log = async (type: string, payload: Record<string, unknown>) => {
    const entry = {
      id: crypto.randomUUID(),
      sessionId,
      type,
      payload,
      timestamp: new Date(),
    };
    try {
      await db.insert(agentLogs).values(entry);
    } catch {
      // non-fatal
    }
    emitter.emit("log", { ...entry, timestamp: entry.timestamp.toISOString() });
  };

  const [session] = await db
    .select()
    .from(agentSessions)
    .where(eq(agentSessions.id, sessionId));

  if (!session) {
    emitter.emit("done", {});
    return;
  }

  await db
    .update(agentSessions)
    .set({ status: "running" })
    .where(eq(agentSessions.id, sessionId));

  let aborted = false;
  const abortController = new AbortController();
  const onStop = () => {
    aborted = true;
    abortController.abort();
  };
  emitter.once("stop", onStop);

  const model = session.model ?? "anthropic/claude-sonnet-4-6";

  const client = new OpenAI({
    apiKey: openrouterApiKey,
    baseURL: OPENROUTER_BASE_URL,
    defaultHeaders: {
      "HTTP-Referer": "http://localhost:3001",
      "X-Title": "raven-agent",
    },
  });

  const mcpClients: Client[] = [];

  try {
    const tools: OpenAI.ChatCompletionTool[] = [];
    const toolHandlers = new Map<
      string,
      (args: Record<string, unknown>, context: ToolContext) => Promise<string>
    >();

    // Built-in tools
    const enabledToolIds = JSON.parse(session.enabledToolIds) as string[];
    for (const toolId of enabledToolIds) {
      const tool = getBuiltinTool(toolId);
      if (tool) {
        tools.push(tool.definition);
        toolHandlers.set(tool.definition.function.name, tool.handler);
      }
    }

    // MCP tools — convert MCP schema to OpenAI tool format
    const enabledMcpIds = JSON.parse(session.enabledMcpServerIds) as string[];
    if (enabledMcpIds.length > 0) {
      const servers = await db
        .select()
        .from(mcpServers)
        .where(inArray(mcpServers.id, enabledMcpIds));

      for (const server of servers) {
        if (!server.url) continue;
        try {
          const mcpClient = new Client({
            name: "raven-agent",
            version: "1.0.0",
          });
          const transport = new StreamableHTTPClientTransport(
            new URL(server.url),
          );
          await mcpClient.connect(transport as never);
          const { tools: mcpTools } = await mcpClient.listTools();

          for (const t of mcpTools) {
            const openAiTool: OpenAI.ChatCompletionTool = {
              type: "function",
              function: {
                name: t.name,
                description: t.description ?? "",
                parameters: t.inputSchema as OpenAI.FunctionParameters,
              },
            };
            tools.push(openAiTool);
            const capturedClient = mcpClient;
            toolHandlers.set(t.name, async (args, _context) => {
              const result = await capturedClient.callTool({
                name: t.name,
                arguments: args,
              });
              const content = result.content as Array<{
                type: string;
                text?: string;
              }>;
              return content
                .filter((c) => c.type === "text")
                .map((c) => c.text ?? "")
                .join("\n");
            });
          }

          mcpClients.push(mcpClient);
          await log("info", {
            message: `Connected to MCP: ${server.name} (${mcpTools.length} tools)`,
          });
        } catch (err) {
          await log("error", {
            context: `MCP connect: ${server.name}`,
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    await log("info", {
      message: `Agent started — model: ${model}, tools: ${tools.length}`,
      model,
      tools: tools.map((t) => t.function.name),
    });

    const messages: OpenAI.ChatCompletionMessageParam[] = [
      { role: "system", content: session.systemPromptContent },
      { role: "user", content: session.task },
    ];

    let finalResponse = "";

    for (let iteration = 1; iteration <= MAX_ITERATIONS; iteration++) {
      if (aborted) break;
      await log("iteration", { i: iteration, max: MAX_ITERATIONS });

      const response = await client.chat.completions.create(
        {
          model,
          messages,
          tools: tools.length > 0 ? tools : undefined,
          tool_choice: tools.length > 0 ? "auto" : undefined,
        },
        { signal: abortController.signal, timeout: 120_000 },
      );

      const choice = response.choices[0];
      if (!choice) break;

      const assistantMessage = choice.message;
      messages.push(assistantMessage);

      if (assistantMessage.content?.trim()) {
        await log("llm_message", {
          role: "assistant",
          content: assistantMessage.content,
        });
        finalResponse = assistantMessage.content;
      }

      // Stop if no tool calls or model said stop
      if (
        choice.finish_reason === "stop" ||
        !assistantMessage.tool_calls?.length
      ) {
        break;
      }

      // Execute tool calls
      for (const toolCall of assistantMessage.tool_calls) {
        if (toolCall.type !== "function") continue;

        let result: string;
        let args: Record<string, unknown> = {};

        try {
          args = JSON.parse(toolCall.function.arguments) as Record<
            string,
            unknown
          >;
          await log("tool_call", { name: toolCall.function.name, args });

          const handler = toolHandlers.get(toolCall.function.name);
          if (!handler)
            throw new Error(`Unknown tool: ${toolCall.function.name}`);
          result = await handler(args, { sessionId });

          await log("tool_result", {
            name: toolCall.function.name,
            result: result.length > 800 ? result.slice(0, 800) + "…" : result,
          });
        } catch (err) {
          result = `Error: ${err instanceof Error ? err.message : String(err)}`;
          await log("error", {
            context: toolCall.function.name,
            message: result,
          });
        }

        messages.push({
          role: "tool",
          tool_call_id: toolCall.id,
          content: result,
        });
      }
    }

    if (!aborted) {
      await db
        .update(agentSessions)
        .set({ status: "completed", result: finalResponse })
        .where(eq(agentSessions.id, sessionId));
      await log("response", { message: finalResponse });
    }
  } catch (err) {
    // aborted = true means the throw came from AbortController — not a real error
    if (!aborted) {
      const message = err instanceof Error ? err.message : String(err);
      await db
        .update(agentSessions)
        .set({ status: "error", result: message })
        .where(eq(agentSessions.id, sessionId));
      await log("error", { context: "agent", message });
    }
  } finally {
    emitter.off("stop", onStop);
    if (aborted) {
      await db
        .update(agentSessions)
        .set({ status: "stopped" })
        .where(eq(agentSessions.id, sessionId))
        .catch(() => {});
      await log("info", { message: "Agent stopped by user" }).catch(() => {});
    }
    for (const c of mcpClients) {
      await c.close().catch(() => {});
    }
    emitter.emit("done", {});
    setTimeout(() => removeEmitter(sessionId), 5000);
  }
}
