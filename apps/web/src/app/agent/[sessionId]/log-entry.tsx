"use client";

import { useState } from "react";

export interface LogEntry {
  id: string;
  sessionId: string;
  type: string;
  payload: Record<string, unknown>;
  timestamp: string;
}

export const LOG_COLORS: Record<string, { bg: string; text: string; icon: string; label: string }> = {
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
};

const EXPANDABLE_TYPES = new Set([
  "tool_call", "tool_result", "tool_retry", "awaiting_user_action",
  "llm_message", "response", "buddy_request", "user_message", "error",
]);

export function formatTokenCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function renderExpandedDetail(log: LogEntry, style: { text: string }) {
  const p = log.payload;

  switch (log.type) {
    case "tool_call": {
      let pretty = "";
      try {
        pretty = JSON.stringify(typeof p.args === "string" ? JSON.parse(p.args as string) : p.args, null, 2);
      } catch { pretty = String(p.args ?? ""); }
      return (
        <div className="mt-2 space-y-1.5">
          <div className="flex items-center gap-2">
            <span className={`text-[10px] font-semibold uppercase ${style.text} opacity-60`}>Tool</span>
            <span className="font-mono text-xs font-bold">{String(p.name)}</span>
            {!!p.id && <span className="text-[10px] font-mono opacity-40 truncate">id: {String(p.id)}</span>}
          </div>
          <div>
            <span className={`text-[10px] font-semibold uppercase ${style.text} opacity-60 block mb-1`}>Arguments</span>
            <pre className="text-[11px] font-mono bg-muted/40 rounded px-3 py-2 whitespace-pre-wrap break-words leading-relaxed overflow-auto max-h-[400px]">{pretty}</pre>
          </div>
        </div>
      );
    }

    case "tool_result": {
      const result = String(p.result ?? "");
      let tryJson: string | null = null;
      try { tryJson = JSON.stringify(JSON.parse(result), null, 2); } catch { tryJson = null; }
      return (
        <div className="mt-2 space-y-1.5">
          <div className="flex items-center gap-2">
            <span className={`text-[10px] font-semibold uppercase ${style.text} opacity-60`}>Tool</span>
            <span className="font-mono text-xs font-bold">{String(p.name)}</span>
            {!!p.id && <span className="text-[10px] font-mono opacity-40 truncate">id: {String(p.id)}</span>}
          </div>
          <div>
            <span className={`text-[10px] font-semibold uppercase ${style.text} opacity-60 block mb-1`}>Result</span>
            <pre className="text-[11px] font-mono bg-muted/40 rounded px-3 py-2 whitespace-pre-wrap break-words leading-relaxed overflow-auto max-h-[500px]">{tryJson ?? result}</pre>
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
            <span className="opacity-50">Attempt</span><span>{String(p.attempt)} / {String(p.maxAttempts)}</span>
            <span className="opacity-50">Reason</span><span>{String(p.reason)}</span>
            {Number(p.retryInSeconds) > 0 && (<><span className="opacity-50">Retry in</span><span>{String(p.retryInSeconds)}s</span></>)}
          </div>
          {!!p.error && (
            <div>
              <span className={`text-[10px] font-semibold uppercase ${style.text} opacity-60 block mb-1`}>Error</span>
              <pre className="text-[11px] font-mono bg-muted/40 rounded px-3 py-2 whitespace-pre-wrap break-words leading-relaxed overflow-auto max-h-[300px]">{String(p.error)}</pre>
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
          <div className="text-[11px] font-mono opacity-70">Failed after {String(p.attemptsMade)} attempts</div>
          {!!p.error && (
            <div>
              <span className={`text-[10px] font-semibold uppercase ${style.text} opacity-60 block mb-1`}>Error</span>
              <pre className="text-[11px] font-mono bg-muted/40 rounded px-3 py-2 whitespace-pre-wrap break-words leading-relaxed overflow-auto max-h-[300px]">{String(p.error)}</pre>
            </div>
          )}
        </div>
      );

    case "llm_message":
      return (
        <div className="mt-2 space-y-1.5">
          <span className={`text-[10px] font-semibold uppercase ${style.text} opacity-60 block`}>[{String(p.role)}] Full message</span>
          <pre className="text-[11px] font-mono bg-muted/40 rounded px-3 py-2 whitespace-pre-wrap break-words leading-relaxed overflow-auto max-h-[500px]">{String(p.content ?? "")}</pre>
        </div>
      );

    case "response":
      return (
        <div className="mt-2">
          <pre className="text-[11px] font-mono bg-muted/40 rounded px-3 py-2 whitespace-pre-wrap break-words leading-relaxed overflow-auto max-h-[600px]">{String(p.message ?? "")}</pre>
        </div>
      );

    case "buddy_request":
      return (
        <div className="mt-2">
          <pre className="text-[11px] font-mono bg-muted/40 rounded px-3 py-2 whitespace-pre-wrap break-words leading-relaxed overflow-auto max-h-[400px]">{String(p.question ?? "")}</pre>
        </div>
      );

    case "user_message":
      return (
        <div className="mt-2">
          <pre className="text-[11px] font-mono bg-muted/40 rounded px-3 py-2 whitespace-pre-wrap break-words leading-relaxed overflow-auto max-h-[400px]">{String(p.content ?? "")}</pre>
        </div>
      );

    case "error":
      return (
        <div className="mt-2 space-y-1.5">
          {!!p.context && <div className="text-[10px] font-semibold font-mono opacity-70">{String(p.context)}</div>}
          <pre className="text-[11px] font-mono bg-muted/40 rounded px-3 py-2 whitespace-pre-wrap break-words leading-relaxed overflow-auto max-h-[400px]">{String(p.message ?? "")}</pre>
          {!!p.stack && (
            <pre className="text-[10px] font-mono opacity-50 px-3 py-2 whitespace-pre-wrap break-words overflow-auto max-h-[200px]">{String(p.stack)}</pre>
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

function renderSummary(log: LogEntry, style: { text: string }) {
  const p = log.payload;
  switch (log.type) {
    case "iteration":
      return <span className="font-semibold">Iteration {String(p.i)}/{String(p.max)}</span>;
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
          <span className="opacity-70 ml-2">{String(p.result ?? "").slice(0, 100)}{String(p.result ?? "").length > 100 ? "…" : ""}</span>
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
          <span className="opacity-70 ml-2">failed after {String(p.attemptsMade)} attempts — waiting for user action</span>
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
    default:
      return <span className="font-mono text-[10px] opacity-70">{JSON.stringify(log.payload).slice(0, 120)}</span>;
  }
}

export function LogLine({ log }: { log: LogEntry }) {
  const [expanded, setExpanded] = useState(false);
  const style = LOG_COLORS[log.type] ?? { bg: "bg-muted/30", text: "text-muted-foreground", icon: "·", label: log.type };
  const time = new Date(log.timestamp).toLocaleTimeString("en", { hour12: false });
  const canExpand = EXPANDABLE_TYPES.has(log.type);

  return (
    <div
      className={`px-3 py-1.5 rounded-none ${style.bg} ${canExpand ? "cursor-pointer select-none" : ""}`}
      onClick={canExpand ? () => setExpanded((v) => !v) : undefined}
    >
      <div className="flex gap-2.5 items-baseline">
        <span className={`text-xs shrink-0 font-mono ${style.text}`}>{style.icon}</span>
        <div className="flex-1 min-w-0 font-mono text-xs overflow-hidden">
          <span className="text-[10px] text-muted-foreground mr-2 opacity-60">{time}</span>
          <span className={`text-[10px] font-semibold mr-2 uppercase ${style.text}`}>{style.label}</span>
          <span className={`${style.text}`}>{renderSummary(log, style)}</span>
        </div>
        {canExpand && (
          <span className={`text-[10px] shrink-0 font-mono transition-transform ${style.text} opacity-40`}>
            {expanded ? "▲" : "▼"}
          </span>
        )}
      </div>
      {expanded && (
        <div className={`ml-5 pb-2 ${style.text}`} onClick={(e) => e.stopPropagation()}>
          {renderExpandedDetail(log, style)}
        </div>
      )}
    </div>
  );
}
