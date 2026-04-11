interface ContextSnapshot {
  iteration: number;
  messageCount: number;
  messages: unknown[];
  updatedAt: string;
}

const store = new Map<string, ContextSnapshot>();

export function updateContext(
  sessionId: string,
  iteration: number,
  messages: unknown[],
): void {
  store.set(sessionId, {
    iteration,
    messageCount: messages.length,
    messages,
    updatedAt: new Date().toISOString(),
  });
}

export function getContext(sessionId: string): ContextSnapshot | null {
  return store.get(sessionId) ?? null;
}

export function removeContext(sessionId: string): void {
  store.delete(sessionId);
}
