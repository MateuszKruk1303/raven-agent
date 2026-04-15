"use client";

import { useMemo } from "react";

// ── Types (mirrors LogEntry from page.tsx) ───────────────────────────────────

interface LogEntry {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  timestamp: string;
}

interface SessionInfo {
  status: string;
  model: string;
  maxIterations: number;
  createdAt: string | Date;
}

interface Props {
  logs: LogEntry[];
  session: SessionInfo | null | undefined;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function fmtDuration(ms: number): string {
  if (ms < 1_000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1_000).toFixed(1)}s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.round((ms % 60_000) / 1_000);
  return `${m}m ${s}s`;
}

function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function fmtCost(usd: number): string {
  if (usd === 0) return "$0.00";
  if (usd < 0.0001) return "<$0.0001";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(4)}`;
}

function pct(value: number, total: number): string {
  if (total === 0) return "0%";
  return `${Math.round((value / total) * 100)}%`;
}

// ── Metric computation ───────────────────────────────────────────────────────

interface IterationData {
  iteration: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  toolNames: string[];
  hasError: boolean;
  startedAt: string | null;
}

interface ToolStat {
  name: string;
  calls: number;
  errors: number;
  retries: number;
}

interface MemoryEvent {
  type: "compress" | "reflect";
  iteration: number;
  rawTokensBefore?: number;
  obsTokensAfter?: number;
  timestamp: string;
}

interface ErrorEntry {
  iteration: number;
  context: string;
  message: string;
  timestamp: string;
}

interface Metrics {
  // Summary
  totalDurationMs: number | null;
  iterationsUsed: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCostUsd: number | null;
  // Per-iteration
  iterations: IterationData[];
  // Tools
  toolStats: ToolStat[];
  totalToolCalls: number;
  totalToolErrors: number;
  totalToolRetries: number;
  // Memory
  memoryEvents: MemoryEvent[];
  compressionCount: number;
  // Errors
  errors: ErrorEntry[];
}

function computeMetrics(logs: LogEntry[]): Metrics {
  if (logs.length === 0) {
    return {
      totalDurationMs: null,
      iterationsUsed: 0,
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalCostUsd: null,
      iterations: [],
      toolStats: [],
      totalToolCalls: 0,
      totalToolErrors: 0,
      totalToolRetries: 0,
      memoryEvents: [],
      compressionCount: 0,
      errors: [],
    };
  }

  // ── Duration ──────────────────────────────────────────────────────────────
  const firstTs = new Date(logs[0]!.timestamp).getTime();
  const lastTs  = new Date(logs[logs.length - 1]!.timestamp).getTime();
  const totalDurationMs = lastTs - firstTs;

  // ── Track current iteration index ─────────────────────────────────────────
  let currentIter = 0;
  const iterMap = new Map<number, IterationData>();
  const toolMap = new Map<string, ToolStat>();
  const memoryEvents: MemoryEvent[] = [];
  const errors: ErrorEntry[] = [];

  const getOrCreateIter = (i: number): IterationData => {
    if (!iterMap.has(i)) {
      iterMap.set(i, {
        iteration: i,
        inputTokens: 0,
        outputTokens: 0,
        costUsd: null,
        toolNames: [],
        hasError: false,
        startedAt: null,
      });
    }
    return iterMap.get(i)!;
  };

  for (const log of logs) {
    const p = log.payload;

    switch (log.type) {
      case "iteration": {
        currentIter = Number(p.i ?? 0);
        const iter = getOrCreateIter(currentIter);
        iter.startedAt = log.timestamp;
        break;
      }

      case "token_usage": {
        const iter = getOrCreateIter(currentIter);
        iter.inputTokens  = Number(p.inputTokens ?? 0);
        iter.outputTokens = Number(p.outputTokens ?? 0);
        iter.costUsd      = p.iterCostUsd != null ? Number(p.iterCostUsd) : null;
        break;
      }

      case "tool_call": {
        const name = String(p.name ?? "unknown");
        const iter = getOrCreateIter(currentIter);
        iter.toolNames.push(name);

        if (!toolMap.has(name)) {
          toolMap.set(name, { name, calls: 0, errors: 0, retries: 0 });
        }
        toolMap.get(name)!.calls += 1;
        break;
      }

      case "tool_retry": {
        const name = String(p.name ?? "unknown");
        if (!toolMap.has(name)) {
          toolMap.set(name, { name, calls: 0, errors: 0, retries: 0 });
        }
        toolMap.get(name)!.retries += 1;
        break;
      }

      case "error": {
        const ctx = String(p.context ?? "");
        const msg = String(p.message ?? "");

        getOrCreateIter(currentIter).hasError = true;

        // Only count errors that originate from a tool (have a context)
        if (ctx) {
          if (toolMap.has(ctx)) {
            toolMap.get(ctx)!.errors += 1;
          }
          errors.push({
            iteration: currentIter,
            context: ctx,
            message: msg,
            timestamp: log.timestamp,
          });
        }
        break;
      }

      case "memory_compressing": {
        memoryEvents.push({
          type: "compress",
          iteration: currentIter,
          rawTokensBefore: Number(p.rawTokens ?? 0),
          timestamp: log.timestamp,
        });
        break;
      }

      case "memory_compressed": {
        const last = memoryEvents.findLast((e) => e.type === "compress");
        if (last) {
          last.obsTokensAfter = Number(p.obsTokens ?? 0);
        }
        break;
      }

      case "memory_reflecting": {
        memoryEvents.push({
          type: "reflect",
          iteration: currentIter,
          rawTokensBefore: Number(p.obsTokens ?? 0),
          timestamp: log.timestamp,
        });
        break;
      }
    }
  }

  // ── Aggregate token totals from last token_usage log ─────────────────────
  const tokenLogs = logs.filter((l) => l.type === "token_usage");
  const lastToken = tokenLogs.at(-1);
  const totalInputTokens  = lastToken ? Number(lastToken.payload.totalInputTokens  ?? 0) : 0;
  const totalOutputTokens = lastToken ? Number(lastToken.payload.totalOutputTokens ?? 0) : 0;
  const totalCostUsd      = lastToken && lastToken.payload.totalCostUsd != null
    ? Number(lastToken.payload.totalCostUsd)
    : null;

  const toolStats      = [...toolMap.values()].sort((a, b) => b.calls - a.calls);
  const totalToolCalls  = toolStats.reduce((s, t) => s + t.calls, 0);
  const totalToolErrors = toolStats.reduce((s, t) => s + t.errors, 0);
  const totalToolRetries = toolStats.reduce((s, t) => s + t.retries, 0);
  const compressionCount = memoryEvents.filter((e) => e.type === "compress").length;

  return {
    totalDurationMs,
    iterationsUsed: iterMap.size,
    totalInputTokens,
    totalOutputTokens,
    totalCostUsd,
    iterations: [...iterMap.values()].sort((a, b) => a.iteration - b.iteration),
    toolStats,
    totalToolCalls,
    totalToolErrors,
    totalToolRetries,
    memoryEvents,
    compressionCount,
    errors,
  };
}

// ── Sub-components ───────────────────────────────────────────────────────────

function StatCard({
  label,
  value,
  sub,
  accent,
}: {
  label: string;
  value: string;
  sub?: string;
  accent?: string;
}) {
  return (
    <div className="border border-border rounded p-3 space-y-0.5">
      <p className="text-[10px] uppercase font-semibold text-muted-foreground">{label}</p>
      <p className={`text-lg font-mono font-bold leading-tight ${accent ?? "text-foreground"}`}>
        {value}
      </p>
      {sub && <p className="text-[10px] text-muted-foreground">{sub}</p>}
    </div>
  );
}

// Tiny inline bar: coloured rectangle proportional to `pct` (0–1)
function Bar({ value, max, color }: { value: number; max: number; color: string }) {
  const w = max > 0 ? Math.round((value / max) * 100) : 0;
  return (
    <div className="h-1.5 w-full bg-muted/40 rounded-full overflow-hidden">
      <div className={`h-full rounded-full ${color}`} style={{ width: `${w}%` }} />
    </div>
  );
}

// ── Main component ───────────────────────────────────────────────────────────

export function SessionMetrics({ logs, session }: Props) {
  const m = useMemo(() => computeMetrics(logs), [logs]);

  const statusColor: Record<string, string> = {
    completed: "text-emerald-400",
    error:     "text-red-400",
    stopped:   "text-yellow-400",
    running:   "text-blue-400",
    pending:   "text-muted-foreground",
  };

  const maxIter = session?.maxIterations ?? 30;
  const maxInputTokens  = Math.max(...m.iterations.map((i) => i.inputTokens),  1);
  const maxOutputTokens = Math.max(...m.iterations.map((i) => i.outputTokens), 1);

  if (logs.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-full text-muted-foreground gap-2">
        <p className="text-sm">No data yet</p>
        <p className="text-xs opacity-60">Metrics appear once the agent starts running</p>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto bg-background p-4 space-y-6">

      {/* ── Summary ────────────────────────────────────────────────────── */}
      <section>
        <h2 className="text-[10px] uppercase font-semibold text-muted-foreground mb-3">Summary</h2>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
          <StatCard
            label="Status"
            value={session?.status ?? "—"}
            accent={statusColor[session?.status ?? ""] ?? "text-foreground"}
          />
          <StatCard
            label="Duration"
            value={m.totalDurationMs != null ? fmtDuration(m.totalDurationMs) : "—"}
          />
          <StatCard
            label="Iterations"
            value={`${m.iterationsUsed} / ${maxIter}`}
            sub={`${pct(m.iterationsUsed, maxIter)} of budget`}
            accent={m.iterationsUsed >= maxIter * 0.9 ? "text-orange-400" : undefined}
          />
          <StatCard
            label="Tokens"
            value={fmtTokens(m.totalInputTokens + m.totalOutputTokens)}
            sub={`${fmtTokens(m.totalInputTokens)} in / ${fmtTokens(m.totalOutputTokens)} out`}
          />
          {m.totalCostUsd != null ? (
            <StatCard
              label="Cost"
              value={fmtCost(m.totalCostUsd)}
              accent="text-amber-400"
            />
          ) : (
            <StatCard label="Cost" value="—" sub="model not priced" />
          )}
        </div>
      </section>

      {/* ── Per-iteration breakdown ─────────────────────────────────────── */}
      {m.iterations.length > 0 && (
        <section>
          <h2 className="text-[10px] uppercase font-semibold text-muted-foreground mb-3">
            Per-iteration breakdown
          </h2>
          <div className="border border-border rounded overflow-hidden">
            <table className="w-full text-xs font-mono">
              <thead>
                <tr className="border-b border-border bg-muted/30">
                  <th className="px-3 py-2 text-left text-[10px] uppercase text-muted-foreground font-semibold w-10">#</th>
                  <th className="px-3 py-2 text-left text-[10px] uppercase text-muted-foreground font-semibold">Tokens in</th>
                  <th className="px-3 py-2 text-left text-[10px] uppercase text-muted-foreground font-semibold">Tokens out</th>
                  <th className="px-3 py-2 text-left text-[10px] uppercase text-muted-foreground font-semibold">Cost</th>
                  <th className="px-3 py-2 text-left text-[10px] uppercase text-muted-foreground font-semibold">Tools</th>
                  <th className="px-3 py-2 text-left text-[10px] uppercase text-muted-foreground font-semibold w-4"></th>
                </tr>
              </thead>
              <tbody>
                {m.iterations.map((iter) => (
                  <tr
                    key={iter.iteration}
                    className={`border-b border-border last:border-0 ${iter.hasError ? "bg-red-500/5" : "hover:bg-muted/20"}`}
                  >
                    <td className="px-3 py-2 text-muted-foreground">{iter.iteration}</td>
                    <td className="px-3 py-2">
                      <div className="space-y-1">
                        <span>{fmtTokens(iter.inputTokens)}</span>
                        <Bar value={iter.inputTokens} max={maxInputTokens} color="bg-blue-500/60" />
                      </div>
                    </td>
                    <td className="px-3 py-2">
                      <div className="space-y-1">
                        <span>{fmtTokens(iter.outputTokens)}</span>
                        <Bar value={iter.outputTokens} max={maxOutputTokens} color="bg-green-500/60" />
                      </div>
                    </td>
                    <td className="px-3 py-2 text-amber-400/80">
                      {iter.costUsd != null ? fmtCost(iter.costUsd) : "—"}
                    </td>
                    <td className="px-3 py-2">
                      {iter.toolNames.length > 0 ? (
                        <span className="text-purple-400">
                          {iter.toolNames.join(", ")}
                        </span>
                      ) : (
                        <span className="text-muted-foreground opacity-40">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-center">
                      {iter.hasError && <span className="text-red-400">✗</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* ── Tool usage ──────────────────────────────────────────────────── */}
      {m.toolStats.length > 0 && (
        <section>
          <h2 className="text-[10px] uppercase font-semibold text-muted-foreground mb-3">
            Tool usage
            <span className="ml-2 normal-case font-normal opacity-60">
              {m.totalToolCalls} calls · {m.totalToolErrors} errors · {m.totalToolRetries} retries
            </span>
          </h2>
          <div className="border border-border rounded overflow-hidden">
            <table className="w-full text-xs font-mono">
              <thead>
                <tr className="border-b border-border bg-muted/30">
                  <th className="px-3 py-2 text-left text-[10px] uppercase text-muted-foreground font-semibold">Tool</th>
                  <th className="px-3 py-2 text-right text-[10px] uppercase text-muted-foreground font-semibold">Calls</th>
                  <th className="px-3 py-2 text-right text-[10px] uppercase text-muted-foreground font-semibold">Errors</th>
                  <th className="px-3 py-2 text-right text-[10px] uppercase text-muted-foreground font-semibold">Retries</th>
                  <th className="px-3 py-2 text-left text-[10px] uppercase text-muted-foreground font-semibold">Share</th>
                </tr>
              </thead>
              <tbody>
                {m.toolStats.map((t) => (
                  <tr key={t.name} className="border-b border-border last:border-0 hover:bg-muted/20">
                    <td className="px-3 py-2 text-purple-400 font-semibold">{t.name}</td>
                    <td className="px-3 py-2 text-right">{t.calls}</td>
                    <td className={`px-3 py-2 text-right ${t.errors > 0 ? "text-red-400" : "text-muted-foreground opacity-40"}`}>
                      {t.errors}
                    </td>
                    <td className={`px-3 py-2 text-right ${t.retries > 0 ? "text-orange-400" : "text-muted-foreground opacity-40"}`}>
                      {t.retries}
                    </td>
                    <td className="px-3 py-2 w-32">
                      <div className="space-y-1">
                        <span className="text-[10px] text-muted-foreground">
                          {pct(t.calls, m.totalToolCalls)}
                        </span>
                        <Bar value={t.calls} max={m.totalToolCalls} color="bg-purple-500/50" />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* ── Memory events ───────────────────────────────────────────────── */}
      {m.memoryEvents.length > 0 && (
        <section>
          <h2 className="text-[10px] uppercase font-semibold text-muted-foreground mb-3">
            Memory events
            <span className="ml-2 normal-case font-normal opacity-60">
              {m.compressionCount} compression{m.compressionCount !== 1 ? "s" : ""}
            </span>
          </h2>
          <div className="space-y-1">
            {m.memoryEvents.map((e, i) => (
              <div key={i} className="border border-border rounded px-3 py-2 flex items-center gap-4 text-xs font-mono">
                <span className={e.type === "compress" ? "text-cyan-400" : "text-violet-400"}>
                  {e.type === "compress" ? "⟳ compress" : "✦ reflect"}
                </span>
                <span className="text-muted-foreground">iter {e.iteration}</span>
                {e.rawTokensBefore != null && (
                  <span className="text-muted-foreground opacity-70">
                    {fmtTokens(e.rawTokensBefore)} tokens before
                  </span>
                )}
                {e.obsTokensAfter != null && (
                  <span className="text-muted-foreground opacity-70">
                    → {fmtTokens(e.obsTokensAfter)} obs after
                  </span>
                )}
                <span className="ml-auto text-[10px] text-muted-foreground opacity-40">
                  {new Date(e.timestamp).toLocaleTimeString("en", { hour12: false })}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* ── Error log ───────────────────────────────────────────────────── */}
      {m.errors.length > 0 && (
        <section>
          <h2 className="text-[10px] uppercase font-semibold text-muted-foreground mb-3">
            Errors
            <span className="ml-2 normal-case font-normal opacity-60">{m.errors.length} total</span>
          </h2>
          <div className="space-y-1.5">
            {m.errors.map((e, i) => (
              <div key={i} className="border border-red-500/20 bg-red-500/5 rounded px-3 py-2 space-y-1">
                <div className="flex items-center gap-3 text-[10px] font-mono">
                  <span className="text-red-400 font-semibold">{e.context}</span>
                  <span className="text-muted-foreground opacity-50">iter {e.iteration}</span>
                  <span className="ml-auto text-muted-foreground opacity-40">
                    {new Date(e.timestamp).toLocaleTimeString("en", { hour12: false })}
                  </span>
                </div>
                <p className="text-[11px] font-mono text-red-300/80 break-words whitespace-pre-wrap">
                  {e.message.slice(0, 300)}{e.message.length > 300 ? "…" : ""}
                </p>
              </div>
            ))}
          </div>
        </section>
      )}

    </div>
  );
}
