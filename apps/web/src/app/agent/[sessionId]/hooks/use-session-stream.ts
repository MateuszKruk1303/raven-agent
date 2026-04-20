"use client";

import { env } from "@raven-agent/env/web";
import { useEffect, useRef, useState } from "react";
import type { LogEntry } from "../log-entry";

export interface PendingAction {
  toolName: string;
  error: string;
  attemptsMade: number;
  actionSent: boolean;
}

export interface PendingBuddy {
  question: string;
  responseSent: boolean;
}

interface UseSessionStreamResult {
  logs: LogEntry[];
  streaming: boolean;
  done: boolean;
  pendingAction: PendingAction | null;
  pendingBuddy: PendingBuddy | null;
  evtSourceRef: React.MutableRefObject<EventSource | null>;
  seenIds: React.MutableRefObject<Set<string>>;
  setLogs: React.Dispatch<React.SetStateAction<LogEntry[]>>;
  setStreaming: React.Dispatch<React.SetStateAction<boolean>>;
  setDone: React.Dispatch<React.SetStateAction<boolean>>;
  setPendingAction: React.Dispatch<React.SetStateAction<PendingAction | null>>;
  setPendingBuddy: React.Dispatch<React.SetStateAction<PendingBuddy | null>>;
  reconnect: () => void;
  onSessionDone: () => void;
}

export function useSessionStream(
  sessionId: string,
  onDone: () => void,
): UseSessionStreamResult {
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [done, setDone] = useState(false);
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);
  const [pendingBuddy, setPendingBuddy] = useState<PendingBuddy | null>(null);
  const [reconnectKey, setReconnectKey] = useState(0);

  const evtSourceRef = useRef<EventSource | null>(null);
  const seenIds = useRef(new Set<string>());

  useEffect(() => {
    setStreaming(true);
    if (reconnectKey === 0) seenIds.current.clear();

    const url = `${env.NEXT_PUBLIC_SERVER_URL}/agent/stream/${sessionId}`;
    const evtSource = new EventSource(url);
    evtSourceRef.current = evtSource;

    evtSource.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data as string) as LogEntry & { type?: string };

        if (data.type === "done") {
          setDone(true);
          setStreaming(false);
          setPendingAction(null);
          setPendingBuddy(null);
          evtSource.close();
          onDone();
          return;
        }

        if (data.id && !seenIds.current.has(data.id)) {
          seenIds.current.add(data.id);
          setLogs((prev) => [...prev, data as LogEntry]);

          if (data.type === "awaiting_user_action") {
            const p = data.payload;
            setPendingAction({
              toolName: String(p.toolName ?? ""),
              error: String(p.error ?? ""),
              attemptsMade: Number(p.attemptsMade ?? 0),
              actionSent: false,
            });
          } else if (data.type === "buddy_request") {
            const p = data.payload;
            setPendingBuddy({ question: String(p.question ?? ""), responseSent: false });
          } else if (data.type === "tool_retry" || data.type === "tool_result") {
            setPendingAction(null);
            setPendingBuddy(null);
          }
        }
      } catch { /* ignore parse errors */ }
    };

    evtSource.onerror = () => {
      setStreaming(false);
      evtSource.close();
    };

    return () => {
      evtSource.close();
      evtSourceRef.current = null;
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, reconnectKey]);

  const reconnect = () => {
    setDone(false);
    setStreaming(true);
    setReconnectKey((k) => k + 1);
  };

  const onSessionDone = onDone;

  return {
    logs, streaming, done,
    pendingAction, pendingBuddy,
    evtSourceRef, seenIds,
    setLogs, setStreaming, setDone,
    setPendingAction, setPendingBuddy,
    reconnect, onSessionDone,
  };
}
