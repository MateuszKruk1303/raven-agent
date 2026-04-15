import Langfuse from "langfuse";
import type { LangfuseTraceClient } from "langfuse";

let _client: Langfuse | null = null;

function getClient(): Langfuse | null {
  if (_client) return _client;

  const secretKey = process.env.LANGFUSE_SECRET_KEY;
  const publicKey = process.env.LANGFUSE_PUBLIC_KEY;
  if (!secretKey || !publicKey) return null;

  const baseUrl = process.env.LANGFUSE_BASE_URL;
  _client = new Langfuse({
    secretKey,
    publicKey,
    ...(baseUrl ? { baseUrl } : {}),
    flushAt: 20,
    flushInterval: 5000,
  });

  return _client;
}

// Per-session trace registry — allows tools to attach spans without threading params
const sessionTraces = new Map<string, LangfuseTraceClient>();

export function createTrace(params: {
  sessionId: string;
  name: string;
  userId?: string;
  metadata?: Record<string, unknown>;
  tags?: string[];
}): LangfuseTraceClient | null {
  const client = getClient();
  if (!client) return null;

  const trace = client.trace({
    id: params.sessionId,
    name: params.name,
    sessionId: params.sessionId,
    userId: params.userId,
    metadata: params.metadata,
    tags: params.tags,
  });

  sessionTraces.set(params.sessionId, trace);
  return trace;
}

export function getTrace(sessionId: string): LangfuseTraceClient | null {
  return sessionTraces.get(sessionId) ?? null;
}

export function removeTrace(sessionId: string): void {
  sessionTraces.delete(sessionId);
}

export async function flushTrace(sessionId: string): Promise<void> {
  sessionTraces.delete(sessionId);
  await getClient()?.flushAsync();
}
