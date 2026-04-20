"use client";

import { SessionMetrics } from "./session-metrics";
import { LogFileViewer } from "./log-file-viewer";
import { LogLine } from "./log-entry";
import { useSessionStream } from "./hooks/use-session-stream";
import { Badge } from "@raven-agent/ui/components/badge";
import { Button } from "@raven-agent/ui/components/button";
import { Textarea } from "@raven-agent/ui/components/textarea";
import { env } from "@raven-agent/env/web";
import { useMutation, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { trpc } from "@/utils/trpc";

const statusVariant = {
  pending:   "secondary",
  running:   "warning",
  completed: "success",
  error:     "destructive",
  stopped:   "secondary",
} as const;

export default function SessionPage() {
  const { sessionId } = useParams<{ sessionId: string }>();
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<"logs" | "metrics" | "logfile">("logs");
  const [stopping, setStopping] = useState(false);
  const [continueInput, setContinueInput] = useState("");
  const [continuing, setContinuing] = useState(false);
  const [buddyInput, setBuddyInput] = useState("");
  const bottomRef = useRef<HTMLDivElement>(null);

  const { data: session, refetch: refetchSession } = useQuery(
    trpc.sessions.get.queryOptions({ id: sessionId }),
  );

  const createSession = useMutation(trpc.sessions.create.mutationOptions());

  const {
    logs, streaming, done,
    pendingAction, pendingBuddy,
    evtSourceRef, seenIds,
    setLogs, setDone, setStreaming,
    setPendingAction, setPendingBuddy,
    reconnect,
  } = useSessionStream(sessionId, () => refetchSession());

  useEffect(() => {
    if (activeTab === "logs" && bottomRef.current) {
      bottomRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [logs, activeTab]);

  const handleStop = async () => {
    setStopping(true);
    try {
      const res = await fetch(`${env.NEXT_PUBLIC_SERVER_URL}/agent/stop/${sessionId}`, { method: "POST" });
      if (!res.ok) {
        const body = await res.json() as { error?: string };
        toast.error(body.error ?? "Failed to stop agent");
        return;
      }
      evtSourceRef.current?.close();
      evtSourceRef.current = null;
      setStreaming(false);
      setDone(true);
      const poll = setInterval(() => {
        void refetchSession().then((res) => { if (res.data?.status !== "running") clearInterval(poll); });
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
    if (!session.promptFileSlug) {
      toast.error("Cannot retry: this session has no prompt file assigned");
      return;
    }
    try {
      const newSession = await createSession.mutateAsync({
        promptFileSlug: session.promptFileSlug,
        task: session.task,
        model: session.model,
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

  const handleBuddySubmit = async () => {
    if (!pendingBuddy || pendingBuddy.responseSent || !buddyInput.trim()) return;
    setPendingBuddy((prev) => prev ? { ...prev, responseSent: true } : null);
    try {
      const res = await fetch(`${env.NEXT_PUBLIC_SERVER_URL}/agent/buddy/${sessionId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ response: buddyInput.trim() }),
      });
      if (!res.ok) {
        const body = await res.json() as { error?: string };
        toast.error(body.error ?? "Failed to send response");
        setPendingBuddy((prev) => prev ? { ...prev, responseSent: false } : null);
        return;
      }
      setBuddyInput("");
    } catch {
      toast.error("Failed to send response");
      setPendingBuddy((prev) => prev ? { ...prev, responseSent: false } : null);
    }
  };

  const handleContinue = async () => {
    const msg = continueInput.trim();
    if (!msg || continuing) return;
    setContinuing(true);
    try {
      const res = await fetch(`${env.NEXT_PUBLIC_SERVER_URL}/agent/continue/${sessionId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userMessage: msg }),
      });
      if (!res.ok) {
        const body = await res.json() as { error?: string };
        toast.error(body.error ?? "Failed to continue");
        return;
      }
      const body = await res.json() as { ok: boolean; logEntry?: { id: string; sessionId: string; type: string; payload: Record<string, unknown>; timestamp: string } };
      if (body.logEntry && !seenIds.current.has(body.logEntry.id)) {
        seenIds.current.add(body.logEntry.id);
        setLogs((prev) => [...prev, body.logEntry!]);
      }
      setContinueInput("");
      reconnect();
    } catch {
      toast.error("Failed to continue");
    } finally {
      setContinuing(false);
    }
  };

  const handleUserAction = async (action: "stop" | "retry") => {
    if (!pendingAction || pendingAction.actionSent) return;
    setPendingAction((prev) => prev ? { ...prev, actionSent: true } : null);
    try {
      const res = await fetch(`${env.NEXT_PUBLIC_SERVER_URL}/agent/action/${sessionId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      if (!res.ok) {
        const body = await res.json() as { error?: string };
        toast.error(body.error ?? "Failed to send action");
        setPendingAction((prev) => prev ? { ...prev, actionSent: false } : null);
      }
    } catch {
      toast.error("Failed to send action");
      setPendingAction((prev) => prev ? { ...prev, actionSent: false } : null);
    }
  };

  const status = (session?.status ?? "pending") as keyof typeof statusVariant;

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Header */}
      <div className="shrink-0 px-4 py-3 border-b border-border flex items-center gap-3">
        <Link href="/agent" className="text-xs text-muted-foreground hover:text-foreground transition-colors">
          ← Back
        </Link>
        <div className="h-4 w-px bg-border" />
        <div className="flex-1 min-w-0">
          <p className="text-xs font-medium truncate">{session?.task ?? "Loading…"}</p>
          <div className="flex items-center gap-2 mt-0.5 flex-wrap">
            {session?.model && <span className="text-[10px] font-mono text-primary/70">{session.model}</span>}
            {session?.maxIterations != null && <span className="text-[10px] font-mono text-muted-foreground/60">max {session.maxIterations} iter</span>}
            <span className="text-[10px] text-muted-foreground">{session ? new Date(session.createdAt).toLocaleString() : ""}</span>
          </div>
        </div>
        <Badge variant={statusVariant[status] ?? "secondary"}>
          {status === "running" && streaming ? "Running…" : status}
        </Badge>
        {status === "running" && !done && (
          <Button variant="destructive" size="sm" onClick={handleStop} disabled={stopping} className="h-6 px-2 text-xs">
            {stopping ? "Stopping…" : "Stop"}
          </Button>
        )}
        {done && (
          <Button variant="outline" size="sm" onClick={handleRetry} disabled={createSession.isPending} className="h-6 px-2 text-xs">
            {createSession.isPending ? "Starting…" : "Retry"}
          </Button>
        )}
      </div>

      {/* Tab bar */}
      <div className="shrink-0 flex border-b border-border">
        {(["logs", "metrics", "logfile"] as const).map((tab) => (
          <button
            key={tab}
            onClick={() => setActiveTab(tab)}
            className={`px-4 py-2 text-xs font-medium border-b-2 transition-colors ${
              activeTab === tab ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            {tab === "logs" && "Logs"}
            {tab === "metrics" && (
              <span className="flex items-center gap-1.5">
                Metrics
                {logs.length > 0 && (
                  <span className="text-[9px] bg-muted text-muted-foreground px-1 py-0.5 rounded">
                    {logs.filter((l) => l.type === "iteration").length}
                  </span>
                )}
              </span>
            )}
            {tab === "logfile" && "Log File"}
          </button>
        ))}
      </div>

      {/* Logs tab */}
      {activeTab === "logs" && (
        <div className="flex-1 overflow-y-auto p-2 space-y-0.5 font-mono bg-background">
          {logs.length === 0 && !done && (
            <div className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground">
              <span className="animate-pulse">●</span> Waiting for agent…
            </div>
          )}

          {logs.map((log) => <LogLine key={log.id} log={log} />)}

          {pendingAction && !pendingAction.actionSent && (
            <div className="mx-2 mt-2 border border-yellow-500/40 bg-yellow-500/10 rounded p-3 space-y-2">
              <p className="text-xs font-semibold text-yellow-400">
                Tool <span className="font-mono">{pendingAction.toolName}</span> failed after {pendingAction.attemptsMade} attempts
              </p>
              <p className="text-[11px] text-yellow-300/70 font-mono break-words">{pendingAction.error.slice(0, 200)}</p>
              <div className="flex gap-2 pt-1">
                <Button size="sm" variant="outline" className="h-7 px-3 text-xs border-yellow-500/40 text-yellow-400 hover:bg-yellow-500/20" onClick={() => void handleUserAction("retry")}>Retry</Button>
                <Button size="sm" variant="destructive" className="h-7 px-3 text-xs" onClick={() => void handleUserAction("stop")}>Stop Agent</Button>
              </div>
            </div>
          )}

          {pendingAction?.actionSent && (
            <div className="mx-2 mt-2 px-3 py-2 text-xs text-muted-foreground border border-border rounded">Action sent, waiting for agent…</div>
          )}

          {pendingBuddy && !pendingBuddy.responseSent && (
            <div className="mx-2 mt-2 border border-violet-500/40 bg-violet-500/10 rounded p-3 space-y-2">
              <div className="flex items-center gap-2">
                <span className="text-violet-400 text-sm">◎</span>
                <p className="text-xs font-semibold text-violet-400">Buddy — agent is asking for your input</p>
              </div>
              <p className="text-[11px] text-violet-300/80 font-mono break-words whitespace-pre-wrap">{pendingBuddy.question}</p>
              <Textarea
                value={buddyInput}
                onChange={(e) => setBuddyInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void handleBuddySubmit(); } }}
                placeholder="Type your response… (Cmd/Ctrl+Enter to send)"
                className="text-xs font-mono min-h-[60px] bg-background border-violet-500/30 focus-visible:ring-violet-500/40 resize-none"
                autoFocus
              />
              <div className="flex gap-2 pt-1">
                <Button size="sm" className="h-7 px-3 text-xs bg-violet-600 hover:bg-violet-500 text-white" onClick={() => void handleBuddySubmit()} disabled={!buddyInput.trim()}>Send</Button>
              </div>
            </div>
          )}

          {pendingBuddy?.responseSent && (
            <div className="mx-2 mt-2 px-3 py-2 text-xs text-muted-foreground border border-border rounded">Response sent, waiting for agent…</div>
          )}

          {done && <div className="px-3 py-2 text-xs text-muted-foreground border-t border-border mt-2">─── Agent finished ───</div>}

          {done && session?.result && session.status !== "error" && (
            <div className="border border-border rounded mt-2 p-4 bg-emerald-500/5">
              <p className="text-[10px] font-semibold text-emerald-500 uppercase mb-1">Final Response</p>
              <p className="text-xs whitespace-pre-wrap text-foreground">{session.result}</p>
            </div>
          )}

          {done && session?.status === "error" && (
            <div className="border border-border rounded mt-2 p-4 bg-red-500/5">
              <p className="text-[10px] font-semibold text-red-500 uppercase mb-1">Error</p>
              <p className="text-xs whitespace-pre-wrap text-red-400">{session.result}</p>
            </div>
          )}

          {done && session?.status !== "error" && (
            <div className="mx-2 mt-3 border border-border bg-muted/10 rounded p-3 space-y-2">
              <p className="text-[10px] font-semibold text-muted-foreground uppercase">Continue conversation</p>
              <Textarea
                value={continueInput}
                onChange={(e) => setContinueInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void handleContinue(); } }}
                placeholder="Send a follow-up message… (Cmd/Ctrl+Enter to send)"
                className="text-xs font-mono min-h-[60px] bg-background resize-none"
                autoFocus
              />
              <div className="flex items-center gap-2">
                <Button size="sm" className="h-7 px-3 text-xs" onClick={() => void handleContinue()} disabled={!continueInput.trim() || continuing}>
                  {continuing ? "Starting…" : "Send & continue"}
                </Button>
                <span className="text-[10px] text-muted-foreground">Iterations reset · full history preserved</span>
              </div>
            </div>
          )}

          <div ref={bottomRef} />
        </div>
      )}

      {activeTab === "logfile" && <LogFileViewer sessionId={sessionId} />}

      {activeTab === "metrics" && (
        <SessionMetrics
          logs={logs}
          session={session ? { status: session.status, model: session.model, maxIterations: session.maxIterations, createdAt: session.createdAt } : null}
        />
      )}
    </div>
  );
}
