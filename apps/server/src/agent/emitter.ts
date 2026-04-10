import { EventEmitter } from "events";

export const sessionEmitters = new Map<string, EventEmitter>();

export function getOrCreateEmitter(sessionId: string): EventEmitter {
  const existing = sessionEmitters.get(sessionId);
  if (existing) return existing;
  const emitter = new EventEmitter();
  emitter.setMaxListeners(20);
  sessionEmitters.set(sessionId, emitter);
  return emitter;
}

export function removeEmitter(sessionId: string) {
  sessionEmitters.delete(sessionId);
}
