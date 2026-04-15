"use client";

import { SessionMetrics } from "./session-metrics";
import { LogFileViewer } from "./log-file-viewer";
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

interface LogEntry {
  id: string;
  sessionId: string;
  type: string;
  payload: Record<string, unknown>;
  timestamp: string;
}

interface ContextMessage {
  role: string;
  content?: string | null;
  tool_calls?: Array<{
    id: string;
    type: string;
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
  name?: string;
}

interface ContextSnapshot {
  iteration: number;
  messageCount: number;
  messages: ContextMessage[];
  updatedAt?: string;
}

interface TokenStats {
  totalInput: number;
  totalOutput: number;
  totalCostUsd: number | null;
}

const LOG_COLORS: Record<string, { bg: string; text: string; icon: string; label: string }> = {
  iteration:            { bg: "bg-blue-500/10",    text: "text-blue-500",    icon: "≡", label: "Iteration" },
  llm_message:          { bg: "bg-green-500/10",   text: "text-green-400",   icon: "·", label: "LLM" },
  tool_call:            { bg: "bg-purple-500/10",  text: "text-purple-400",  icon: "⚙", label: "Tool Call" },
  tool_result:          { bg: "bg-cyan-500/10",    text: "text-cyan-400",    icon: "✓", label: "Tool Result" },
  tool_retry:           { bg: "bg-orange-500/10",  text: "text-orange-400",  icon: "↺", label: "Retry" },
  awaiting_user_action: { bg: "bg-yellow-500/15",  text: "text-yellow-400",  icon: "?", label: "Action Required" },
  buddy_request:        { bg: "bg-violet-500/10",  text: "text-violet-400",  icon: "◎", label: "Buddy" },
  response:             { bg: "bg-emerald-500/10", text: "text-emerald-400", icon: "←", label: "Response" },
  user_message:         { bg: "bg-sky-500/15",     text: "text-sky-300",     icon: "›", label: "You" },
  info:                 { bg: "bg-slate-500/10",   text: "text-slate-400",   icon: "ℹ", label: "Info" },
  error:                { bg: "bg-red-500/10",     text: "text-red-400",     icon: "✗", label: "Error" },
  session:              { bg: "bg-yellow-500/10",  text: "text-yellow-400",  icon: "◉", label: "Session" },
  token_usage:          { bg: "bg-slate-500/8",    text: "text-slate-500",   icon: "~", label: "Tokens" },
};

function formatCost(usd: number): string {
  if (usd === 0) return "$0.00";
  if (usd < 0.0001) return `<$0.0001`;
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(4)}`;
}

function formatTokenCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

const EXPANDABLE_TYPES = new Set([
  "tool_call", "tool_result", "tool_retry", "awaiting_user_action",
  "llm_message", "response", "buddy_request", "user_message", "error",
]);

function renderExpandedDetail(log: LogEntry, style: { text: string }) {
  const p = log.payload;

  switch (log.type) {
    case "tool_call": {
      let pretty = "";
      try {
        pretty = JSON.stringify(
          typeof p.args === "string" ? JSON.parse(p.args as string) : p.args,
          null,
          2,
        );
      } catch {
        pretty = String(p.args ?? "");
      }
      return (
        <div className="mt-2 space-y-1.5">
          <div className="flex items-center gap-2">
            <span className={`text-[10px] font-semibold uppercase ${style.text} opacity-60`}>Tool</span>
            <span className="font-mono text-xs font-bold">{String(p.name)}</span>
            {!!p.id && (
              <span className="text-[10px] font-mono opacity-40 truncate">id: {String(p.id)}</span>
            )}
          </div>
          <div>
            <span className={`text-[10px] font-semibold uppercase ${style.text} opacity-60 block mb-1`}>Arguments</span>
            <pre className="text-[11px] font-mono bg-muted/40 rounded px-3 py-2 whitespace-pre-wrap break-words leading-relaxed overflow-auto max-h-[400px]">
              {pretty}
            </pre>
          </div>
        </div>
      );
    }

    case "tool_result": {
      const result = String(p.result ?? "");
      let tryJson: string | null = null;
      try {
        tryJson = JSON.stringify(JSON.parse(result), null, 2);
      } catch {
        tryJson = null;
      }
      return (
        <div className="mt-2 space-y-1.5">
          <div className="flex items-center gap-2">
            <span className={`text-[10px] font-semibold uppercase ${style.text} opacity-60`}>Tool</span>
            <span className="font-mono text-xs font-bold">{String(p.name)}</span>
            {!!p.id && (
              <span className="text-[10px] font-mono opacity-40 truncate">id: {String(p.id)}</span>
            )}
          </div>
          <div>
            <span className={`text-[10px] font-semibold uppercase ${style.text} opacity-60 block mb-1`}>Result</span>
            <pre className="text-[11px] font-mono bg-muted/40 rounded px-3 py-2 whitespace-pre-wrap break-words leading-relaxed overflow-auto max-h-[500px]">
              {tryJson ?? result}
            </pre>
          </div>
        </div>
      );
    }

    case "tool_retry":
      return (
        <div className="mt-2 space-y-1.5">
          <div className="flex items-center gap-2">
            <span className={`text-[10px] font-semibold uppercase ${style.text} opacity-60`}>Tool</span>
            <span className="font-mono text-xs font-bold">{String(p.name)}</span>
          </div>
          <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-[11px] font-mono">
            <span className="opacity-50">Attempt</span>
            <span>{String(p.attempt)} / {String(p.maxAttempts)}</span>
            <span className="opacity-50">Reason</span>
            <span>{String(p.reason)}</span>
            {Number(p.retryInSeconds) > 0 && (
              <>
                <span className="opacity-50">Retry in</span>
                <span>{String(p.retryInSeconds)}s</span>
              </>
            )}
          </div>
          {!!p.error && (
            <div>
              <span className={`text-[10px] font-semibold uppercase ${style.text} opacity-60 block mb-1`}>Error</span>
              <pre className="text-[11px] font-mono bg-muted/40 rounded px-3 py-2 whitespace-pre-wrap break-words leading-relaxed overflow-auto max-h-[300px]">
                {String(p.error)}
              </pre>
            </div>
          )}
        </div>
      );

    case "awaiting_user_action":
      return (
        <div className="mt-2 space-y-1.5">
          <div className="flex items-center gap-2">
            <span className={`text-[10px] font-semibold uppercase ${style.text} opacity-60`}>Tool</span>
            <span className="font-mono text-xs font-bold">{String(p.toolName)}</span>
          </div>
          <div className="text-[11px] font-mono opacity-70">
            Failed after {String(p.attemptsMade)} attempts
          </div>
          {!!p.error && (
            <div>
              <span className={`text-[10px] font-semibold uppercase ${style.text} opacity-60 block mb-1`}>Error</span>
              <pre className="text-[11px] font-mono bg-muted/40 rounded px-3 py-2 whitespace-pre-wrap break-words leading-relaxed overflow-auto max-h-[300px]">
                {String(p.error)}
              </pre>
            </div>
          )}
        </div>
      );

    case "llm_message":
      return (
        <div className="mt-2 space-y-1.5">
          <span className={`text-[10px] font-semibold uppercase ${style.text} opacity-60 block`}>
            [{String(p.role)}] Full message
          </span>
          <pre className="text-[11px] font-mono bg-muted/40 rounded px-3 py-2 whitespace-pre-wrap break-words leading-relaxed overflow-auto max-h-[500px]">
            {String(p.content ?? "")}
          </pre>
        </div>
      );

    case "response":
      return (
        <div className="mt-2">
          <pre className="text-[11px] font-mono bg-muted/40 rounded px-3 py-2 whitespace-pre-wrap break-words leading-relaxed overflow-auto max-h-[600px]">
            {String(p.message ?? "")}
          </pre>
        </div>
      );

    case "buddy_request":
      return (
        <div className="mt-2">
          <pre className="text-[11px] font-mono bg-muted/40 rounded px-3 py-2 whitespace-pre-wrap break-words leading-relaxed overflow-auto max-h-[400px]">
            {String(p.question ?? "")}
          </pre>
        </div>
      );

    case "user_message":
      return (
        <div className="mt-2">
          <pre className="text-[11px] font-mono bg-muted/40 rounded px-3 py-2 whitespace-pre-wrap break-words leading-relaxed overflow-auto max-h-[400px]">
            {String(p.content ?? "")}
          </pre>
        </div>
      );

    case "error":
      return (
        <div className="mt-2 space-y-1.5">
          {!!p.context && (
            <div className="text-[10px] font-semibold font-mono opacity-70">{String(p.context)}</div>
          )}
          <pre className="text-[11px] font-mono bg-muted/40 rounded px-3 py-2 whitespace-pre-wrap break-words leading-relaxed overflow-auto max-h-[400px]">
            {String(p.message ?? "")}
          </pre>
          {!!p.stack && (
            <pre className="text-[10px] font-mono opacity-50 px-3 py-2 whitespace-pre-wrap break-words overflow-auto max-h-[200px]">
              {String(p.stack)}
            </pre>
          )}
        </div>
      );

    default:
      return (
        <pre className="mt-2 text-[10px] font-mono bg-muted/40 rounded px-3 py-2 whitespace-pre-wrap break-words overflow-auto max-h-[400px]">
          {JSON.stringify(p, null, 2)}
        </pre>
      );
  }
}

function LogLine({ log }: { log: LogEntry }) {
  const [expanded, setExpanded] = useState(false);
  const style = LOG_COLORS[log.type] ?? { bg: "bg-muted/30", text: "text-muted-foreground", icon: "·", label: log.type };
  const time = new Date(log.timestamp).toLocaleTimeString("en", { hour12: false });
  const canExpand = EXPANDABLE_TYPES.has(log.type);

  const renderSummary = () => {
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
          <span className="truncate max-w-[60ch] inline-block align-bottom overflow-hidden">
            <span className="opacity-60">[{String(p.role)}]</span>{" "}
            <span>{String(p.content ?? "").slice(0, 120)}{String(p.content ?? "").length > 120 ? "…" : ""}</span>
          </span>
        );
      case "tool_call":
        return (
          <span>
            <span className="font-semibold">{String(p.name)}</span>
            <span className="opacity-60 ml-2 font-mono text-[10px]">
              {JSON.stringify(p.args, null, 0).slice(0, 80)}{JSON.stringify(p.args, null, 0).length > 80 ? "…" : ""}
            </span>
          </span>
        );
      case "tool_result":
        return (
          <span>
            <span className="font-semibold">{String(p.name)}</span>
            <span className="opacity-70 ml-2">
              {String(p.result ?? "").slice(0, 100)}{String(p.result ?? "").length > 100 ? "…" : ""}
            </span>
          </span>
        );
      case "tool_retry":
        return (
          <span>
            <span className="font-semibold">{String(p.name)}</span>
            <span className="opacity-70 ml-2">
              attempt {String(p.attempt)}/{String(p.maxAttempts)} — {String(p.reason)}
              {Number(p.retryInSeconds) > 0 ? `, retrying in ${String(p.retryInSeconds)}s` : ", retrying now"}
            </span>
          </span>
        );
      case "awaiting_user_action":
        return (
          <span>
            <span className="font-semibold">{String(p.toolName)}</span>
            <span className="opacity-70 ml-2">
              failed after {String(p.attemptsMade)} attempts — waiting for user action
            </span>
          </span>
        );
      case "buddy_request":
        return (
          <span className="truncate max-w-[60ch] inline-block align-bottom overflow-hidden">
            {String(p.question ?? "").slice(0, 120)}{String(p.question ?? "").length > 120 ? "…" : ""}
          </span>
        );
      case "user_message":
        return (
          <span className="font-semibold truncate max-w-[60ch] inline-block align-bottom overflow-hidden">
            {String(p.content ?? "").slice(0, 120)}{String(p.content ?? "").length > 120 ? "…" : ""}
          </span>
        );
      case "response":
        return (
          <span className="font-medium truncate max-w-[60ch] inline-block align-bottom overflow-hidden">
            {String(p.message ?? "").slice(0, 120)}{String(p.message ?? "").length > 120 ? "…" : ""}
          </span>
        );
      case "error":
        return (
          <span>
            <span className="font-semibold">{String(p.context ?? "")}</span>
            {p.context ? ": " : ""}
            {String(p.message ?? "").slice(0, 120)}
          </span>
        );
      case "info":
        return <span>{String(p.message ?? "")}</span>;
      case "token_usage": {
        const inTok = Number(p.inputTokens ?? 0);
        const outTok = Number(p.outputTokens ?? 0);
        const iterCost = p.iterCostUsd != null ? Number(p.iterCostUsd) : null;
        const totalIn = Number(p.totalInputTokens ?? 0);
        const totalOut = Number(p.totalOutputTokens ?? 0);
        const totalCost = p.totalCostUsd != null ? Number(p.totalCostUsd) : null;
        return (
          <span className="font-mono">
            iter: {formatTokenCount(inTok)}↑ {formatTokenCount(outTok)}↓
            {iterCost !== null && <span className="ml-1 opacity-70">{formatCost(iterCost)}</span>}
            <span className="opacity-40 mx-1.5">|</span>
            total: {formatTokenCount(totalIn)}↑ {formatTokenCount(totalOut)}↓
            {totalCost !== null && <span className="ml-1 opacity-70 font-semibold">{formatCost(totalCost)}</span>}
          </span>
        );
      }
      default:
        return (
          <span className="font-mono text-[10px] opacity-70">
            {JSON.stringify(log.payload).slice(0, 120)}
          </span>
        );
    }
  };

  return (
    <div
      className={`px-3 py-1.5 rounded-none ${style.bg} ${canExpand ? "cursor-pointer select-none" : ""}`}
      onClick={canExpand ? () => setExpanded((v) => !v) : undefined}
    >
      {/* Summary row */}
      <div className="flex gap-2.5 items-baseline">
        <span className={`text-xs shrink-0 font-mono ${style.text}`}>{style.icon}</span>
        <div className="flex-1 min-w-0 font-mono text-xs overflow-hidden">
          <span className="text-[10px] text-muted-foreground mr-2 opacity-60">{time}</span>
          <span className={`text-[10px] font-semibold mr-2 uppercase ${style.text}`}>
            {style.label}
          </span>
          <span className={`${style.text}`}>{renderSummary()}</span>
        </div>
        {canExpand && (
          <span className={`text-[10px] shrink-0 font-mono transition-transform ${style.text} opacity-40`}>
            {expanded ? "▲" : "▼"}
          </span>
        )}
      </div>

      {/* Expanded detail */}
      {expanded && (
        <div className={`ml-5 pb-2 ${style.text}`} onClick={(e) => e.stopPropagation()}>
          {renderExpandedDetail(log, style)}
        </div>
      )}
    </div>
  );
}

const ROLE_STYLES: Record<string, { border: string; badge: string; label: string }> = {
  system:    { border: "border-yellow-500/30",  badge: "bg-yellow-500/20 text-yellow-400",  label: "system"    },
  user:      { border: "border-blue-500/30",    badge: "bg-blue-500/20 text-blue-400",      label: "user"      },
  assistant: { border: "border-green-500/30",   badge: "bg-green-500/20 text-green-400",    label: "assistant" },
  tool:      { border: "border-purple-500/30",  badge: "bg-purple-500/20 text-purple-400",  label: "tool"      },
};

function MessageCard({ msg, index }: { msg: ContextMessage; index: number }) {
  const [expanded, setExpanded] = useState(false);
  const style = ROLE_STYLES[msg.role] ?? { border: "border-border", badge: "bg-muted text-muted-foreground", label: msg.role };
  const content = msg.content ?? "";
  const MAX_PREVIEW = 600;
  const isLong = content.length > MAX_PREVIEW;
  const displayContent = isLong && !expanded ? content.slice(0, MAX_PREVIEW) + "…" : content;

  return (
    <div className={`border rounded-none ${style.border} bg-background`}>
      {/* Header */}
      <div className="flex items-center gap-2 px-3 py-1.5 border-b border-inherit">
        <span className={`text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded ${style.badge}`}>
          {style.label}
        </span>
        <span className="text-[10px] text-muted-foreground opacity-50 font-mono">#{index + 1}</span>
        {msg.name && (
          <span className="text-[10px] font-mono text-muted-foreground">{msg.name}</span>
        )}
        {msg.tool_call_id && (
          <span className="text-[10px] font-mono text-muted-foreground opacity-60 truncate max-w-[160px]">
            id: {msg.tool_call_id}
          </span>
        )}
      </div>

      {/* Content */}
      {content && (
        <div className="px-3 py-2">
          <pre className="text-[11px] font-mono whitespace-pre-wrap break-words text-foreground/80 leading-relaxed">
            {displayContent}
          </pre>
          {isLong && (
            <button
              onClick={() => setExpanded(!expanded)}
              className="text-[10px] text-primary hover:underline mt-1"
            >
              {expanded ? "Show less" : `Show ${content.length - MAX_PREVIEW} more chars`}
            </button>
          )}
        </div>
      )}

      {/* Tool calls */}
      {msg.tool_calls && msg.tool_calls.length > 0 && (
        <div className="px-3 pb-2 space-y-1">
          {msg.tool_calls.map((tc) => (
            <div key={tc.id} className="bg-purple-500/10 border border-purple-500/20 rounded px-2 py-1.5">
              <div className="flex items-center gap-2 mb-1">
                <span className="text-[10px] font-semibold text-purple-400">{tc.function?.name}</span>
                <span className="text-[10px] font-mono text-muted-foreground opacity-50 truncate">
                  {tc.id}
                </span>
              </div>
              <pre className="text-[10px] font-mono text-purple-300/70 whitespace-pre-wrap break-words">
                {tc.function?.arguments?.slice(0, 500)}
                {(tc.function?.arguments?.length ?? 0) > 500 && "…"}
              </pre>
            </div>
          ))}
        </div>
      )}

      {!content && !msg.tool_calls?.length && (
        <p className="px-3 py-2 text-[10px] text-muted-foreground italic">(empty)</p>
      )}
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
  const [activeTab, setActiveTab] = useState<"logs" | "context" | "metrics" | "logfile">("logs");
  const [reconnectKey, setReconnectKey] = useState(0);
  const [continueInput, setContinueInput] = useState("");
  const [continuing, setContinuing] = useState(false);
  const [tokenStats, setTokenStats] = useState<TokenStats>({ totalInput: 0, totalOutput: 0, totalCostUsd: null });
  const [context, setContext] = useState<ContextSnapshot | null>(null);
  const [pendingAction, setPendingAction] = useState<{
    toolName: string;
    error: string;
    attemptsMade: number;
    actionSent: boolean;
  } | null>(null);
  const [pendingBuddy, setPendingBuddy] = useState<{
    question: string;
    responseSent: boolean;
  } | null>(null);
  const [buddyInput, setBuddyInput] = useState("");
  const bottomRef = useRef<HTMLDivElement>(null);
  const seenIds = useRef(new Set<string>());
  const evtSourceRef = useRef<EventSource | null>(null);

  const { data: session, refetch: refetchSession } = useQuery(
    trpc.sessions.get.queryOptions({ id: sessionId }),
  );

  const createSession = useMutation(trpc.sessions.create.mutationOptions());

  // Fetch current context snapshot on load (in-memory store, survives 10 min after session ends)
  useEffect(() => {
    fetch(`${env.NEXT_PUBLIC_SERVER_URL}/agent/context/${sessionId}`)
      .then((r) => r.json())
      .then((data: ContextSnapshot & { found: boolean }) => {
        if (data.found && data.messages?.length > 0) {
          setContext(data);
        }
      })
      .catch(() => {});
  }, [sessionId]);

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
      evtSourceRef.current?.close();
      evtSourceRef.current = null;
      setStreaming(false);
      setDone(true);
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
      const body = await res.json() as { ok: boolean; logEntry?: LogEntry };
      // Immediately show the user message in the log
      if (body.logEntry && !seenIds.current.has(body.logEntry.id)) {
        seenIds.current.add(body.logEntry.id);
        setLogs((prev) => [...prev, body.logEntry as LogEntry]);
      }
      setContinueInput("");
      setDone(false);
      setStreaming(true);
      setReconnectKey((k) => k + 1);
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

  useEffect(() => {
    setStreaming(true);
    // Only clear seenIds on initial mount (reconnectKey === 0), not on continuation
    if (reconnectKey === 0) {
      seenIds.current.clear();
    }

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
          refetchSession();
          return;
        }

        // context_snapshot — update context viewer, don't add to log list
        if (data.type === "context_snapshot") {
          const p = data.payload as unknown as ContextSnapshot;
          setContext({
            iteration: Number(p.iteration ?? 0),
            messageCount: Number(p.messageCount ?? 0),
            messages: (p.messages ?? []) as ContextMessage[],
          });
          return;
        }

        if (data.id && !seenIds.current.has(data.id)) {
          seenIds.current.add(data.id);

          // token_usage — update header counter AND keep in log list
          if (data.type === "token_usage") {
            const p = data.payload;
            setTokenStats({
              totalInput: Number(p.totalInputTokens ?? 0),
              totalOutput: Number(p.totalOutputTokens ?? 0),
              totalCostUsd: p.totalCostUsd != null ? Number(p.totalCostUsd) : null,
            });
          }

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
  // reconnectKey triggers re-connection after agent continuation
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, refetchSession, reconnectKey]);

  useEffect(() => {
    if (activeTab === "logs" && bottomRef.current) {
      bottomRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [logs, activeTab]);

  const status = (session?.status ?? "pending") as keyof typeof statusVariant;
  const hasTokens = tokenStats.totalInput > 0 || tokenStats.totalOutput > 0;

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
          <div className="flex items-center gap-2 mt-0.5 flex-wrap">
            {session?.model && (
              <span className="text-[10px] font-mono text-primary/70">{session.model}</span>
            )}
            {session?.maxIterations != null && (
              <span className="text-[10px] font-mono text-muted-foreground/60">
                max {session.maxIterations} iter
              </span>
            )}
            <span className="text-[10px] text-muted-foreground">
              {session ? new Date(session.createdAt).toLocaleString() : ""}
            </span>
            {hasTokens && (
              <span className="text-[10px] font-mono text-muted-foreground/70 border border-border px-1.5 py-0.5 rounded-sm">
                {formatTokenCount(tokenStats.totalInput)}↑{" "}
                {formatTokenCount(tokenStats.totalOutput)}↓
                {tokenStats.totalCostUsd !== null && (
                  <span className="ml-1 text-amber-400/80">
                    {formatCost(tokenStats.totalCostUsd)}
                  </span>
                )}
              </span>
            )}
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

      {/* Tab bar */}
      <div className="shrink-0 flex border-b border-border">
        <button
          onClick={() => setActiveTab("logs")}
          className={`px-4 py-2 text-xs font-medium border-b-2 transition-colors ${
            activeTab === "logs"
              ? "border-primary text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
        >
          Logs
        </button>
        <button
          onClick={() => setActiveTab("context")}
          className={`px-4 py-2 text-xs font-medium border-b-2 transition-colors ${
            activeTab === "context"
              ? "border-primary text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
        >
          <span className="flex items-center gap-1.5">
            Context
            {context && (
              <span className="text-[9px] bg-muted text-muted-foreground px-1 py-0.5 rounded">
                {context.messageCount}
              </span>
            )}
          </span>
        </button>
        <button
          onClick={() => setActiveTab("metrics")}
          className={`px-4 py-2 text-xs font-medium border-b-2 transition-colors ${
            activeTab === "metrics"
              ? "border-primary text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
        >
          <span className="flex items-center gap-1.5">
            Metrics
            {logs.length > 0 && (
              <span className="text-[9px] bg-muted text-muted-foreground px-1 py-0.5 rounded">
                {logs.filter((l) => l.type === "iteration").length}
              </span>
            )}
          </span>
        </button>
        <button
          onClick={() => setActiveTab("logfile")}
          className={`px-4 py-2 text-xs font-medium border-b-2 transition-colors ${
            activeTab === "logfile"
              ? "border-primary text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
        >
          Log File
        </button>
      </div>

      {/* Logs tab */}
      {activeTab === "logs" && (
        <div className="flex-1 overflow-y-auto p-2 space-y-0.5 font-mono bg-background">
          {logs.length === 0 && !done && (
            <div className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground">
              <span className="animate-pulse">●</span> Waiting for agent…
            </div>
          )}
          {logs.map((log) => (
            <LogLine key={log.id} log={log} />
          ))}
          {pendingAction && !pendingAction.actionSent && (
            <div className="mx-2 mt-2 border border-yellow-500/40 bg-yellow-500/10 rounded p-3 space-y-2">
              <p className="text-xs font-semibold text-yellow-400">
                Tool <span className="font-mono">{pendingAction.toolName}</span> failed after {pendingAction.attemptsMade} attempts
              </p>
              <p className="text-[11px] text-yellow-300/70 font-mono break-words">
                {pendingAction.error.slice(0, 200)}
              </p>
              <div className="flex gap-2 pt-1">
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 px-3 text-xs border-yellow-500/40 text-yellow-400 hover:bg-yellow-500/20"
                  onClick={() => void handleUserAction("retry")}
                >
                  Retry
                </Button>
                <Button
                  size="sm"
                  variant="destructive"
                  className="h-7 px-3 text-xs"
                  onClick={() => void handleUserAction("stop")}
                >
                  Stop Agent
                </Button>
              </div>
            </div>
          )}

          {pendingAction?.actionSent && (
            <div className="mx-2 mt-2 px-3 py-2 text-xs text-muted-foreground border border-border rounded">
              Action sent, waiting for agent…
            </div>
          )}

          {pendingBuddy && !pendingBuddy.responseSent && (
            <div className="mx-2 mt-2 border border-violet-500/40 bg-violet-500/10 rounded p-3 space-y-2">
              <div className="flex items-center gap-2">
                <span className="text-violet-400 text-sm">◎</span>
                <p className="text-xs font-semibold text-violet-400">Buddy — agent is asking for your input</p>
              </div>
              <p className="text-[11px] text-violet-300/80 font-mono break-words whitespace-pre-wrap">
                {pendingBuddy.question}
              </p>
              <Textarea
                value={buddyInput}
                onChange={(e) => setBuddyInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    void handleBuddySubmit();
                  }
                }}
                placeholder="Type your response… (Cmd/Ctrl+Enter to send)"
                className="text-xs font-mono min-h-[60px] bg-background border-violet-500/30 focus-visible:ring-violet-500/40 resize-none"
                autoFocus
              />
              <div className="flex gap-2 pt-1">
                <Button
                  size="sm"
                  className="h-7 px-3 text-xs bg-violet-600 hover:bg-violet-500 text-white"
                  onClick={() => void handleBuddySubmit()}
                  disabled={!buddyInput.trim()}
                >
                  Send
                </Button>
              </div>
            </div>
          )}

          {pendingBuddy?.responseSent && (
            <div className="mx-2 mt-2 px-3 py-2 text-xs text-muted-foreground border border-border rounded">
              Response sent, waiting for agent…
            </div>
          )}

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

          {done && session?.status !== "error" && (
            <div className="mx-2 mt-3 border border-border bg-muted/10 rounded p-3 space-y-2">
              <p className="text-[10px] font-semibold text-muted-foreground uppercase">
                Continue conversation
              </p>
              <Textarea
                value={continueInput}
                onChange={(e) => setContinueInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    void handleContinue();
                  }
                }}
                placeholder="Send a follow-up message… (Cmd/Ctrl+Enter to send)"
                className="text-xs font-mono min-h-[60px] bg-background resize-none"
                autoFocus
              />
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  className="h-7 px-3 text-xs"
                  onClick={() => void handleContinue()}
                  disabled={!continueInput.trim() || continuing}
                >
                  {continuing ? "Starting…" : "Send & continue"}
                </Button>
                <span className="text-[10px] text-muted-foreground">
                  Iterations reset · full history preserved
                </span>
              </div>
            </div>
          )}

          <div ref={bottomRef} />
        </div>
      )}

      {/* Log File tab */}
      {activeTab === "logfile" && (
        <LogFileViewer sessionId={sessionId} />
      )}

      {/* Metrics tab */}
      {activeTab === "metrics" && (
        <SessionMetrics
          logs={logs}
          session={
            session
              ? {
                  status: session.status,
                  model: session.model,
                  maxIterations: session.maxIterations,
                  createdAt: session.createdAt,
                }
              : null
          }
        />
      )}

      {/* Context tab */}
      {activeTab === "context" && (
        <div className="flex-1 overflow-y-auto bg-background">
          {!context || context.messages.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full text-muted-foreground gap-2">
              <p className="text-sm">No context snapshot available</p>
              <p className="text-xs opacity-60">
                {status === "running"
                  ? "Waiting for the first LLM call…"
                  : "Context is captured live during agent runs"}
              </p>
            </div>
          ) : (
            <>
              {/* Context summary bar */}
              <div className="sticky top-0 z-10 bg-background/95 backdrop-blur border-b border-border px-4 py-2 flex items-center gap-4">
                <span className="text-[10px] font-semibold text-muted-foreground uppercase">
                  Iteration {context.iteration}
                </span>
                <span className="text-[10px] text-muted-foreground">
                  {context.messageCount} messages
                </span>
                {context.updatedAt && (
                  <span className="text-[10px] text-muted-foreground opacity-50">
                    snapshot at {new Date(context.updatedAt).toLocaleTimeString("en", { hour12: false })}
                  </span>
                )}
                {status === "running" && (
                  <span className="text-[10px] text-primary animate-pulse ml-auto">● live</span>
                )}
              </div>

              {/* Message list */}
              <div className="p-4 space-y-2 max-w-4xl">
                {context.messages.map((msg, i) => (
                  <MessageCard key={i} msg={msg} index={i} />
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
