import { db } from "@raven-agent/db";
import { agentLogs, agentSessions } from "@raven-agent/db/schema";
import { env } from "@raven-agent/env/server";
import { eq } from "drizzle-orm";
import Langfuse from "langfuse";

// Lazy singleton — created only when evals are enabled and Langfuse keys exist
let _client: Langfuse | null = null;

function getClient(): Langfuse | null {
  if (!env.LANGFUSE_EVALS_ENABLED) return null;

  const secretKey = env.LANGFUSE_SECRET_KEY;
  const publicKey = env.LANGFUSE_PUBLIC_KEY;
  if (!secretKey || !publicKey) return null;

  if (_client) return _client;

  _client = new Langfuse({
    secretKey,
    publicKey,
    ...(env.LANGFUSE_BASE_URL ? { baseUrl: env.LANGFUSE_BASE_URL } : {}),
    flushAt: 20,
    flushInterval: 5_000,
  });

  return _client;
}

type LogRow = { type: string; payload: unknown; timestamp: Date };

function asRecord(payload: unknown): Record<string, unknown> {
  return typeof payload === "object" && payload !== null
    ? (payload as Record<string, unknown>)
    : {};
}

/**
 * Computes rule-based quality scores for a completed session and attaches them
 * to the existing Langfuse trace (traceId === sessionId).
 *
 * Called after every session regardless of outcome — gated by
 * LANGFUSE_EVALS_ENABLED=true in env. Zero LLM calls, zero extra tokens.
 */
export async function scoreSession(sessionId: string): Promise<void> {
  const client = getClient();
  if (!client) return;

  const [[session], logs] = await Promise.all([
    db.select().from(agentSessions).where(eq(agentSessions.id, sessionId)),
    db
      .select()
      .from(agentLogs)
      .where(eq(agentLogs.sessionId, sessionId))
      .orderBy(agentLogs.timestamp),
  ]);

  if (!session) return;

  // ── Derive metrics from structured log rows ──────────────────────────────

  const typed = logs as LogRow[];

  const toolCallLogs  = typed.filter((l) => l.type === "tool_call");
  const toolRetryLogs = typed.filter((l) => l.type === "tool_retry");
  const errorLogs     = typed.filter(
    (l) => l.type === "error" && asRecord(l.payload).context,
  );
  const iterationLogs = typed.filter((l) => l.type === "iteration");

  const totalToolCalls = toolCallLogs.length;
  const toolErrorRate  = totalToolCalls > 0 ? errorLogs.length  / totalToolCalls : 0;
  const toolRetryRate  = totalToolCalls > 0 ? toolRetryLogs.length / totalToolCalls : 0;

  const iterationsUsed = iterationLogs.length;
  const maxIterations  = session.maxIterations ?? 30;
  const iterationsUsedPct = iterationsUsed / maxIterations;

  // Last token_usage log holds the cumulative totals
  const tokenLogs = typed.filter((l) => l.type === "token_usage");
  const lastToken  = tokenLogs.at(-1);
  const totalCostUsd = lastToken
    ? Number(asRecord(lastToken.payload).totalCostUsd ?? 0)
    : 0;

  // Tool diversity — unique tools used
  const uniqueTools = new Set(
    toolCallLogs.map((l) => String(asRecord(l.payload).name ?? "")),
  ).size;

  // ── Build score list ─────────────────────────────────────────────────────

  const scores: Array<{ name: string; value: number; comment?: string }> = [
    {
      name: "session_completed",
      value: session.status === "completed" ? 1 : 0,
      comment: `status=${session.status}`,
    },
    {
      name: "tool_error_rate",
      value: toolErrorRate,
      comment: `${errorLogs.length} errors / ${totalToolCalls} tool calls`,
    },
    {
      name: "tool_retry_rate",
      value: toolRetryRate,
      comment: `${toolRetryLogs.length} retries / ${totalToolCalls} tool calls`,
    },
    {
      name: "iterations_used_pct",
      value: iterationsUsedPct,
      comment: `${iterationsUsed} / ${maxIterations} iterations`,
    },
    {
      name: "unique_tools_used",
      value: uniqueTools,
      comment: `${uniqueTools} distinct tools invoked`,
    },
  ];

  if (totalCostUsd > 0) {
    scores.push({
      name: "total_cost_usd",
      value: totalCostUsd,
      comment: `$${totalCostUsd.toFixed(6)}`,
    });
  }

  // ── Push scores to existing trace (same ID used in langfuse-client.ts) ──

  for (const s of scores) {
    client.score({
      traceId: sessionId,
      name: s.name,
      value: s.value,
      comment: s.comment,
    });
  }

  await client.flushAsync();
}
