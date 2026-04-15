"use client";

import { env } from "@raven-agent/env/web";
import { useCallback, useEffect, useRef, useState } from "react";

// ── Types ─────────────────────────────────────────────────────────────────────

interface FileMeta {
  found: true;
  fileName: string;
  sizeBytes: number;
  totalLines: number;
  modifiedAt: string;
  typeCounts: Record<string, number>;
}

interface LinesResponse {
  found: boolean;
  lines: string[];
  from: number;
  count: number;
  totalLines: number;
}

interface SearchResult {
  lineNo: number;
  line: string;
}

interface SearchResponse {
  found: boolean;
  results: SearchResult[];
  total: number;
  capped?: boolean;
}

// ── Constants ─────────────────────────────────────────────────────────────────

const PAGE_SIZE = 200;

// Maps log type → Tailwind colour classes for the entry-header line
const TYPE_COLORS: Record<string, { bg: string; text: string }> = {
  iteration:            { bg: "bg-blue-500/10",    text: "text-blue-400" },
  llm_message:          { bg: "bg-green-500/10",   text: "text-green-400" },
  tool_call:            { bg: "bg-purple-500/10",  text: "text-purple-400" },
  tool_result:          { bg: "bg-cyan-500/10",    text: "text-cyan-400" },
  tool_retry:           { bg: "bg-orange-500/10",  text: "text-orange-400" },
  awaiting_user_action: { bg: "bg-yellow-500/15",  text: "text-yellow-400" },
  response:             { bg: "bg-emerald-500/10", text: "text-emerald-400" },
  user_message:         { bg: "bg-sky-500/15",     text: "text-sky-300" },
  info:                 { bg: "bg-slate-500/10",   text: "text-slate-400" },
  error:                { bg: "bg-red-500/12",     text: "text-red-400" },
  token_usage:          { bg: "bg-slate-500/5",    text: "text-slate-500" },
  system_prompt:        { bg: "bg-yellow-500/8",   text: "text-yellow-500" },
  observations_updated: { bg: "bg-violet-500/10",  text: "text-violet-400" },
  memory_compressing:   { bg: "bg-teal-500/10",    text: "text-teal-400" },
  memory_compressed:    { bg: "bg-teal-500/10",    text: "text-teal-400" },
  memory_reflecting:    { bg: "bg-violet-500/8",   text: "text-violet-400" },
  buddy_request:        { bg: "bg-violet-500/10",  text: "text-violet-400" },
};

const TYPE_ORDER = [
  "tool_call", "tool_result", "llm_message", "error", "tool_retry",
  "iteration", "token_usage", "info", "response", "user_message",
  "system_prompt", "observations_updated", "memory_compressing",
  "memory_compressed", "memory_reflecting", "awaiting_user_action",
  "buddy_request",
];

// Regex to extract [type] from entry header lines
const ENTRY_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d+Z\s{2}\[(\w+)\]/;

// ── Helpers ───────────────────────────────────────────────────────────────────

function fmtBytes(b: number): string {
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / 1024 / 1024).toFixed(2)} MB`;
}

function highlight(text: string, query: string): React.ReactNode {
  if (!query) return text;
  const idx = text.toLowerCase().indexOf(query.toLowerCase());
  if (idx < 0) return text;
  return (
    <>
      {text.slice(0, idx)}
      <mark className="bg-yellow-400/40 text-inherit rounded-sm">{text.slice(idx, idx + query.length)}</mark>
      {text.slice(idx + query.length)}
    </>
  );
}

// ── Sub-components ────────────────────────────────────────────────────────────

function TypeBadge({ type, count }: { type: string; count: number }) {
  const c = TYPE_COLORS[type] ?? { bg: "bg-muted/40", text: "text-muted-foreground" };
  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono ${c.bg} ${c.text}`}>
      <span className="opacity-60">[{type}]</span>
      <span className="font-bold">{count}</span>
    </span>
  );
}

function LogLine({ line, globalLineNo, highlight: hl }: {
  line: string;
  globalLineNo: number;
  highlight?: string;
}) {
  const match = ENTRY_RE.exec(line);
  const type  = match?.[1];
  const colors = type ? TYPE_COLORS[type] : null;

  // Entry-header line
  if (colors) {
    return (
      <div className={`flex gap-2 px-2 py-0.5 ${colors.bg} border-t border-white/5 first:border-t-0`}>
        <span className="shrink-0 text-[10px] font-mono text-muted-foreground/30 w-10 text-right select-none pt-px">
          {globalLineNo}
        </span>
        <pre className={`text-[11px] font-mono whitespace-pre-wrap break-all leading-relaxed flex-1 ${colors.text}`}>
          {hl ? highlight(line, hl) : line}
        </pre>
      </div>
    );
  }

  // Empty line — separator
  if (line.trim() === "") {
    return (
      <div className="flex gap-2 px-2" style={{ height: "6px" }}>
        <span className="shrink-0 w-10" />
      </div>
    );
  }

  // Content / indented line
  return (
    <div className="flex gap-2 px-2 py-px">
      <span className="shrink-0 text-[10px] font-mono text-muted-foreground/20 w-10 text-right select-none">
        {globalLineNo}
      </span>
      <pre className="text-[11px] font-mono whitespace-pre-wrap break-all leading-relaxed flex-1 text-muted-foreground/70">
        {hl ? highlight(line, hl) : line}
      </pre>
    </div>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

export function LogFileViewer({ sessionId }: { sessionId: string }) {
  const base = env.NEXT_PUBLIC_SERVER_URL;

  const [meta, setMeta]               = useState<FileMeta | null>(null);
  const [metaLoading, setMetaLoading] = useState(true);
  const [metaError, setMetaError]     = useState<string | null>(null);

  const [page, setPage]               = useState(0);
  const [lines, setLines]             = useState<string[]>([]);
  const [linesLoading, setLinesLoading] = useState(false);
  const [totalLines, setTotalLines]   = useState(0);

  const [searchQuery, setSearchQuery] = useState("");
  const [draftQuery, setDraftQuery]   = useState("");
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchCapped, setSearchCapped]   = useState(false);

  const [view, setView] = useState<"browse" | "search">("browse");
  const scrollRef = useRef<HTMLDivElement>(null);

  // ── Metadata ────────────────────────────────────────────────────────────────
  useEffect(() => {
    setMetaLoading(true);
    setMetaError(null);
    fetch(`${base}/agent/logs/file/${sessionId}`)
      .then((r) => r.json() as Promise<FileMeta | { found: false }>)
      .then((data) => {
        if (data.found) {
          setMeta(data as FileMeta);
          setTotalLines((data as FileMeta).totalLines);
        } else {
          setMetaError("Log file not found for this session.");
        }
      })
      .catch(() => setMetaError("Failed to load log file metadata."))
      .finally(() => setMetaLoading(false));
  }, [sessionId, base]);

  // ── Page fetch ──────────────────────────────────────────────────────────────
  const fetchPage = useCallback((p: number) => {
    const from = p * PAGE_SIZE;
    setLinesLoading(true);
    fetch(`${base}/agent/logs/file/${sessionId}/lines?from=${from}&count=${PAGE_SIZE}`)
      .then((r) => r.json() as Promise<LinesResponse>)
      .then((data) => {
        if (data.found) {
          setLines(data.lines);
          setTotalLines(data.totalLines);
        }
      })
      .catch(() => {})
      .finally(() => setLinesLoading(false));
  }, [sessionId, base]);

  useEffect(() => {
    if (view === "browse") {
      fetchPage(page);
      scrollRef.current?.scrollTo({ top: 0 });
    }
  }, [page, view, fetchPage]);

  // ── Search ──────────────────────────────────────────────────────────────────
  const runSearch = useCallback((q: string) => {
    if (!q.trim()) {
      setSearchResults([]);
      return;
    }
    setSearchLoading(true);
    fetch(`${base}/agent/logs/file/${sessionId}/search?q=${encodeURIComponent(q)}&max=100`)
      .then((r) => r.json() as Promise<SearchResponse>)
      .then((data) => {
        if (data.found) {
          setSearchResults(data.results);
          setSearchCapped(data.capped ?? false);
        }
      })
      .catch(() => {})
      .finally(() => setSearchLoading(false));
  }, [sessionId, base]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setSearchQuery(draftQuery);
    setView("search");
    runSearch(draftQuery);
  };

  // Jump to line in browse view
  const jumpToLine = (lineNo: number) => {
    const p = Math.floor((lineNo - 1) / PAGE_SIZE);
    setPage(p);
    setView("browse");
  };

  const totalPages = Math.ceil(totalLines / PAGE_SIZE);

  // ── Sorted type distribution ─────────────────────────────────────────────
  const sortedTypes = meta
    ? [...TYPE_ORDER.filter((t) => (meta.typeCounts[t] ?? 0) > 0)]
        .sort((a, b) => (meta.typeCounts[b] ?? 0) - (meta.typeCounts[a] ?? 0))
        .concat(
          Object.keys(meta.typeCounts)
            .filter((t) => !TYPE_ORDER.includes(t))
            .sort((a, b) => (meta.typeCounts[b] ?? 0) - (meta.typeCounts[a] ?? 0)),
        )
    : [];

  // ── Render ───────────────────────────────────────────────────────────────────

  if (metaLoading) {
    return (
      <div className="flex items-center justify-center h-full text-muted-foreground text-xs gap-2">
        <span className="animate-pulse">●</span> Loading log file…
      </div>
    );
  }

  if (metaError || !meta) {
    return (
      <div className="flex flex-col items-center justify-center h-full text-muted-foreground gap-2">
        <p className="text-sm">{metaError ?? "Log file not available"}</p>
        <p className="text-xs opacity-60">Log files are written to disk during agent runs</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full overflow-hidden">

      {/* ── Info bar ──────────────────────────────────────────────────────── */}
      <div className="shrink-0 border-b border-border bg-muted/10 px-4 py-2 space-y-2">
        {/* File metadata row */}
        <div className="flex items-center gap-4 flex-wrap">
          <span className="font-mono text-[11px] text-primary/80">{meta.fileName}</span>
          <span className="text-[10px] text-muted-foreground">{fmtBytes(meta.sizeBytes)}</span>
          <span className="text-[10px] text-muted-foreground">{totalLines.toLocaleString()} lines</span>
          <span className="text-[10px] text-muted-foreground opacity-50">
            {new Date(meta.modifiedAt).toLocaleString()}
          </span>
          <a
            href={`${base}/agent/logs/file/${sessionId}/download`}
            className="ml-auto text-[10px] text-primary/70 hover:text-primary transition-colors underline underline-offset-2"
            download
          >
            Download
          </a>
        </div>

        {/* Type distribution */}
        <div className="flex flex-wrap gap-1">
          {sortedTypes.map((type) => (
            <TypeBadge key={type} type={type} count={meta.typeCounts[type] ?? 0} />
          ))}
        </div>

        {/* Search bar */}
        <form onSubmit={handleSearchSubmit} className="flex gap-2">
          <input
            type="text"
            value={draftQuery}
            onChange={(e) => setDraftQuery(e.target.value)}
            placeholder="Search in file… (Enter to run)"
            className="flex-1 bg-background border border-border rounded px-2 py-1 text-xs font-mono outline-none focus:border-primary/50 transition-colors"
          />
          <button
            type="submit"
            className="px-3 py-1 text-xs rounded border border-border bg-muted hover:bg-muted/80 transition-colors"
          >
            Search
          </button>
          {view === "search" && (
            <button
              type="button"
              onClick={() => { setView("browse"); setDraftQuery(""); setSearchQuery(""); }}
              className="px-3 py-1 text-xs rounded border border-border text-muted-foreground hover:text-foreground transition-colors"
            >
              ✕ Clear
            </button>
          )}
        </form>
      </div>

      {/* ── Search results ────────────────────────────────────────────────── */}
      {view === "search" && (
        <div className="flex-1 overflow-y-auto bg-background">
          {searchLoading ? (
            <div className="flex items-center gap-2 px-4 py-3 text-xs text-muted-foreground">
              <span className="animate-pulse">●</span> Searching…
            </div>
          ) : (
            <>
              <div className="sticky top-0 z-10 bg-background/95 backdrop-blur border-b border-border px-4 py-2 flex items-center gap-3">
                <span className="text-[10px] font-semibold text-muted-foreground uppercase">
                  {searchResults.length} match{searchResults.length !== 1 ? "es" : ""}
                  {searchCapped && " (capped at 100)"}
                </span>
                <span className="text-[10px] text-muted-foreground opacity-60">
                  for: <code className="font-mono">{searchQuery}</code>
                </span>
              </div>
              {searchResults.length === 0 ? (
                <div className="flex items-center justify-center h-32 text-muted-foreground text-xs">
                  No matches found
                </div>
              ) : (
                <div className="divide-y divide-border/40">
                  {searchResults.map((r) => {
                    const match = ENTRY_RE.exec(r.line);
                    const type  = match?.[1];
                    const colors = type ? TYPE_COLORS[type] : null;
                    return (
                      <button
                        key={r.lineNo}
                        onClick={() => jumpToLine(r.lineNo)}
                        className={`w-full text-left px-4 py-1.5 flex gap-3 hover:bg-muted/30 transition-colors ${colors?.bg ?? ""}`}
                      >
                        <span className="shrink-0 text-[10px] font-mono text-muted-foreground/40 w-10 text-right pt-px">
                          {r.lineNo}
                        </span>
                        <pre className={`text-[11px] font-mono whitespace-pre-wrap break-all flex-1 ${colors?.text ?? "text-muted-foreground"}`}>
                          {highlight(r.line, searchQuery)}
                        </pre>
                      </button>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* ── Browse view ───────────────────────────────────────────────────── */}
      {view === "browse" && (
        <>
          {/* Pagination controls */}
          <div className="shrink-0 border-b border-border bg-muted/5 px-4 py-1.5 flex items-center gap-3">
            <button
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              disabled={page === 0 || linesLoading}
              className="text-[10px] px-2 py-0.5 rounded border border-border disabled:opacity-30 hover:bg-muted/40 transition-colors"
            >
              ← Prev
            </button>
            <span className="text-[10px] font-mono text-muted-foreground">
              Lines {(page * PAGE_SIZE + 1).toLocaleString()}–{Math.min((page + 1) * PAGE_SIZE, totalLines).toLocaleString()}
              {" "}of {totalLines.toLocaleString()}
            </span>
            <span className="text-[10px] text-muted-foreground opacity-50">
              page {page + 1} / {totalPages}
            </span>
            <button
              onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
              disabled={page >= totalPages - 1 || linesLoading}
              className="text-[10px] px-2 py-0.5 rounded border border-border disabled:opacity-30 hover:bg-muted/40 transition-colors"
            >
              Next →
            </button>
            {/* Jump to page */}
            <div className="ml-auto flex items-center gap-1.5">
              <span className="text-[10px] text-muted-foreground">Go to page</span>
              <input
                type="number"
                min={1}
                max={totalPages}
                defaultValue={page + 1}
                key={page}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    const v = parseInt((e.target as HTMLInputElement).value, 10);
                    if (!isNaN(v) && v >= 1 && v <= totalPages) setPage(v - 1);
                  }
                }}
                className="w-14 bg-background border border-border rounded px-1.5 py-0.5 text-[10px] font-mono text-center outline-none focus:border-primary/50"
              />
              <button
                onClick={() => setPage(totalPages - 1)}
                className="text-[10px] px-2 py-0.5 rounded border border-border hover:bg-muted/40 transition-colors"
              >
                End
              </button>
            </div>
          </div>

          {/* Line list */}
          <div ref={scrollRef} className="flex-1 overflow-y-auto bg-background font-mono">
            {linesLoading ? (
              <div className="flex items-center gap-2 px-4 py-3 text-xs text-muted-foreground">
                <span className="animate-pulse">●</span> Loading…
              </div>
            ) : (
              <div className="py-1">
                {lines.map((line, i) => (
                  <LogLine
                    key={i}
                    line={line}
                    globalLineNo={page * PAGE_SIZE + i + 1}
                  />
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
