"use client";

import { Badge } from "@raven-agent/ui/components/badge";
import { Button } from "@raven-agent/ui/components/button";
import { Card, CardContent } from "@raven-agent/ui/components/card";
import { env } from "@raven-agent/env/web";
import { useMutation, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { trpc } from "@/utils/trpc";

interface LogEntry {
  id: string;
  sessionId: string;
  type: string;
  payload: Record<string, unknown>;
  timestamp: string;
}

const LOG_COLORS: Record<string, { bg: string; text: string; icon: string; label: string }> = {
  iteration:   { bg: "bg-blue-500/10",    text: "text-blue-500",    icon: "≡", label: "Iteration" },
  llm_message: { bg: "bg-green-500/10",   text: "text-green-400",   icon: "·", label: "LLM" },
  tool_call:   { bg: "bg-purple-500/10",  text: "text-purple-400",  icon: "⚙", label: "Tool Call" },
  tool_result: { bg: "bg-cyan-500/10",    text: "text-cyan-400",    icon: "✓", label: "Tool Result" },
  response:    { bg: "bg-emerald-500/10", text: "text-emerald-400", icon: "←", label: "Response" },
  info:        { bg: "bg-slate-500/10",   text: "text-slate-400",   icon: "ℹ", label: "Info" },
  error:       { bg: "bg-red-500/10",     text: "text-red-400",     icon: "✗", label: "Error" },
  session:     { bg: "bg-yellow-500/10",  text: "text-yellow-400",  icon: "◉", label: "Session" },
};

function LogLine({ log }: { log: LogEntry }) {
  const style = LOG_COLORS[log.type] ?? { bg: "bg-muted/30", text: "text-muted-foreground", icon: "·", label: log.type };
  const time = new Date(log.timestamp).toLocaleTimeString("en", { hour12: false });

  const renderPayload = () => {
    const p = log.payload;
    switch (log.type) {
      case "iteration":
        return (
          <span className="font-semibold">
            Iteration {String(p.i)}/{String(p.max)}
          </span>
        );
      case "llm_message":
        return (
          <span className="whitespace-pre-wrap break-words">
            <span className="opacity-60">[{String(p.role)}]</span> {String(p.content ?? "")}
          </span>
        );
      case "tool_call":
        return (
          <span>
            <span className="font-semibold">{String(p.name)}</span>
            <span className="opacity-60 ml-2 font-mono text-[10px]">
              {JSON.stringify(p.args, null, 0).slice(0, 120)}
            </span>
          </span>
        );
      case "tool_result":
        return (
          <span>
            <span className="font-semibold">{String(p.name)}</span>
            <span className="opacity-70 ml-2 whitespace-pre-wrap break-words">
              {String(p.result ?? "").slice(0, 500)}
            </span>
          </span>
        );
      case "response":
        return (
          <span className="whitespace-pre-wrap break-words font-medium">
            {String(p.message ?? "")}
          </span>
        );
      case "error":
        return (
          <span className="whitespace-pre-wrap break-words">
            <span className="font-semibold">{String(p.context ?? "")}</span>
            {p.context ? ": " : ""}
            {String(p.message ?? "")}
          </span>
        );
      case "info":
        return <span>{String(p.message ?? "")}</span>;
      default:
        return (
          <span className="font-mono text-[10px] opacity-70">
            {JSON.stringify(p)}
          </span>
        );
    }
  };

  return (
    <div className={`flex gap-2.5 px-3 py-1.5 rounded-none ${style.bg} group`}>
      <span className={`text-xs shrink-0 font-mono ${style.text}`}>{style.icon}</span>
      <div className="flex-1 min-w-0 font-mono text-xs">
        <span className="text-[10px] text-muted-foreground mr-2 opacity-60">{time}</span>
        <span className={`text-[10px] font-semibold mr-2 uppercase ${style.text}`}>
          {style.label}
        </span>
        <span className={`${style.text}`}>{renderPayload()}</span>
      </div>
    </div>
  );
}

const statusVariant = {
  pending: "secondary",
  running: "warning",
  completed: "success",
  error: "destructive",
  stopped: "secondary",
} as const;

export default function SessionPage() {
  const { sessionId } = useParams<{ sessionId: string }>();
  const router = useRouter();
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [done, setDone] = useState(false);
  const [stopping, setStopping] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const seenIds = useRef(new Set<string>());
  const evtSourceRef = useRef<EventSource | null>(null);

  const { data: session, refetch: refetchSession } = useQuery(
    trpc.sessions.get.queryOptions({ id: sessionId }),
  );

  const createSession = useMutation(trpc.sessions.create.mutationOptions());

  const handleStop = async () => {
    setStopping(true);
    try {
      const res = await fetch(`${env.NEXT_PUBLIC_SERVER_URL}/agent/stop/${sessionId}`, {
        method: "POST",
      });
      if (!res.ok) {
        const body = await res.json() as { error?: string };
        toast.error(body.error ?? "Failed to stop agent");
        return;
      }
      // Close SSE immediately — don't wait for runner to emit "done"
      evtSourceRef.current?.close();
      evtSourceRef.current = null;
      setStreaming(false);
      setDone(true);
      // Refetch session until status leaves "running"
      const poll = setInterval(() => {
        void refetchSession().then((res) => {
          if (res.data?.status !== "running") clearInterval(poll);
        });
      }, 500);
      setTimeout(() => clearInterval(poll), 15_000);
    } catch {
      toast.error("Failed to stop agent");
    } finally {
      setStopping(false);
    }
  };

  const handleRetry = async () => {
    if (!session) return;
    try {
      const newSession = await createSession.mutateAsync({
        systemPromptId: session.systemPromptId ?? undefined,
        systemPromptContent: session.systemPromptContent,
        task: session.task,
        model: session.model,
        enabledToolIds: JSON.parse(session.enabledToolIds) as string[],
        enabledMcpServerIds: JSON.parse(session.enabledMcpServerIds) as string[],
      });
      await fetch(`${env.NEXT_PUBLIC_SERVER_URL}/agent/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: newSession.id }),
      });
      router.push(`/agent/${newSession.id}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to retry");
    }
  };

  useEffect(() => {
    setStreaming(true);
    seenIds.current.clear();

    const url = `${env.NEXT_PUBLIC_SERVER_URL}/agent/stream/${sessionId}`;
    const evtSource = new EventSource(url);
    evtSourceRef.current = evtSource;

    evtSource.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data as string) as LogEntry & { type?: string };
        if (data.type === "done") {
          setDone(true);
          setStreaming(false);
          evtSource.close();
          refetchSession();
          return;
        }
        if (data.id && !seenIds.current.has(data.id)) {
          seenIds.current.add(data.id);
          setLogs((prev) => [...prev, data as LogEntry]);
        }
      } catch {
        // ignore parse errors
      }
    };

    evtSource.onerror = () => {
      setStreaming(false);
      evtSource.close();
    };

    return () => {
      evtSource.close();
      evtSourceRef.current = null;
    };
  }, [sessionId, refetchSession]);

  useEffect(() => {
    if (bottomRef.current) {
      bottomRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [logs]);

  const status = (session?.status ?? "pending") as keyof typeof statusVariant;

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Header */}
      <div className="shrink-0 px-4 py-3 border-b border-border flex items-center gap-3">
        <Link
          href="/agent"
          className="text-xs text-muted-foreground hover:text-foreground transition-colors"
        >
          ← Back
        </Link>
        <div className="h-4 w-px bg-border" />
        <div className="flex-1 min-w-0">
          <p className="text-xs font-medium truncate">{session?.task ?? "Loading…"}</p>
          <div className="flex items-center gap-2 mt-0.5">
            {session?.model && (
              <span className="text-[10px] font-mono text-primary/70">{session.model}</span>
            )}
            <span className="text-[10px] text-muted-foreground">
              {session ? new Date(session.createdAt).toLocaleString() : ""}
            </span>
          </div>
        </div>
        <Badge variant={statusVariant[status] ?? "secondary"}>
          {status === "running" && streaming ? "Running…" : status}
        </Badge>
        {status === "running" && !done && (
          <Button
            variant="destructive"
            size="sm"
            onClick={handleStop}
            disabled={stopping}
            className="h-6 px-2 text-xs"
          >
            {stopping ? "Stopping…" : "Stop"}
          </Button>
        )}
        {done && (
          <Button
            variant="outline"
            size="sm"
            onClick={handleRetry}
            disabled={createSession.isPending}
            className="h-6 px-2 text-xs"
          >
            {createSession.isPending ? "Starting…" : "Retry"}
          </Button>
        )}
      </div>

      {/* Logs + Result */}
      <div className="flex-1 overflow-y-auto p-2 space-y-0.5 font-mono bg-background">
        {logs.length === 0 && !done && (
          <div className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground">
            <span className="animate-pulse">●</span> Waiting for agent…
          </div>
        )}
        {logs.map((log) => (
          <LogLine key={log.id} log={log} />
        ))}
        {done && (
          <div className="px-3 py-2 text-xs text-muted-foreground border-t border-border mt-2">
            ─── Agent finished ───
          </div>
        )}

        {done && session?.result && session.status !== "error" && (
          <div className="border border-border rounded mt-2 p-4 bg-emerald-500/5">
            <p className="text-[10px] font-semibold text-emerald-500 uppercase mb-1">
              Final Response
            </p>
            <p className="text-xs whitespace-pre-wrap text-foreground">{session.result}</p>
          </div>
        )}

        {done && session?.status === "error" && (
          <div className="border border-border rounded mt-2 p-4 bg-red-500/5">
            <p className="text-[10px] font-semibold text-red-500 uppercase mb-1">Error</p>
            <p className="text-xs whitespace-pre-wrap text-red-400">{session.result}</p>
          </div>
        )}

        <div ref={bottomRef} />
      </div>
    </div>
  );
}
