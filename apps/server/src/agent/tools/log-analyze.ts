/**
 * log_analyze — streaming log file analysis tool.
 *
 * Designed for large log files (millions of lines) that CANNOT be loaded
 * into the agent's context. Uses Node.js readline streaming so the entire
 * file is never held in memory.
 *
 * Modes:
 *   info       — file size, line count, recommended batch strategy
 *   read_chunk — read a specific line range with progress tracking
 *   grep       — search for patterns (regex / literal) across the whole file
 */

import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import readline from "node:readline";
import type { BuiltinTool } from "./types";
import { resolveSafePath } from "./fs-lib";

// ── Helpers ──────────────────────────────────────────────────────────────────

/** Estimate token count using ~4 chars/token heuristic (conservative: 3.5). */
function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.5);
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Stream through a file line by line and count total lines without loading
 * the whole file into memory.
 */
async function countLines(absPath: string): Promise<number> {
  return new Promise((resolve, reject) => {
    let count = 0;
    const rl = readline.createInterface({
      input: createReadStream(absPath, { encoding: "utf8" }),
      crlfDelay: Infinity,
    });
    rl.on("line", () => { count++; });
    rl.on("close", () => resolve(count));
    rl.on("error", reject);
  });
}

/**
 * Read lines [startLine, startLine + count - 1] (1-indexed) from a file
 * using streaming — never loads the whole file.
 */
async function readChunk(
  absPath: string,
  startLine: number,
  count: number,
): Promise<Array<{ lineNumber: number; text: string }>> {
  return new Promise((resolve, reject) => {
    const lines: Array<{ lineNumber: number; text: string }> = [];
    let current = 0;

    const rl = readline.createInterface({
      input: createReadStream(absPath, { encoding: "utf8" }),
      crlfDelay: Infinity,
    });

    rl.on("line", (line) => {
      current++;
      if (current >= startLine && current < startLine + count) {
        lines.push({ lineNumber: current, text: line });
      }
      // Once we have enough lines, destroy the stream early
      if (current >= startLine + count - 1) {
        rl.close();
        (rl as unknown as { input: { destroy: () => void } }).input?.destroy?.();
      }
    });

    rl.on("close", () => resolve(lines));
    rl.on("error", reject);
  });
}

interface GrepMatch {
  lineNumber: number;
  text: string;
  /** Which of the supplied patterns matched (indices into `patterns` array). */
  matchedPatterns: number[];
}

/**
 * Stream through the file and collect lines matching any/all of the given
 * compiled regex patterns.
 */
async function grepFile(
  absPath: string,
  patterns: RegExp[],
  matchMode: "any" | "all",
  maxResults: number,
  skipLines: number,
): Promise<{ matches: GrepMatch[]; totalMatches: number; truncated: boolean; linesScanned: number }> {
  return new Promise((resolve, reject) => {
    const matches: GrepMatch[] = [];
    let totalMatches = 0;
    let truncated = false;
    let linesScanned = 0;

    const rl = readline.createInterface({
      input: createReadStream(absPath, { encoding: "utf8" }),
      crlfDelay: Infinity,
    });

    rl.on("line", (line) => {
      linesScanned++;

      if (linesScanned <= skipLines) return;

      const matched: number[] = [];
      for (let i = 0; i < patterns.length; i++) {
        const p = patterns[i]!;
        p.lastIndex = 0;
        if (p.test(line)) matched.push(i);
      }

      const isMatch =
        matchMode === "any" ? matched.length > 0 : matched.length === patterns.length;

      if (isMatch) {
        totalMatches++;
        if (matches.length < maxResults) {
          matches.push({ lineNumber: linesScanned, text: line, matchedPatterns: matched });
        } else {
          truncated = true;
        }
      }
    });

    rl.on("close", () => resolve({ matches, totalMatches, truncated, linesScanned }));
    rl.on("error", reject);
  });
}

// ── Tool definition ───────────────────────────────────────────────────────────

const logAnalyzeTool: BuiltinTool = {
  id: "log_analyze",
  displayName: "Log File Analyzer",
  description:
    "Analyze large log files via streaming — never loads the whole file into context. Modes: info (size/line-count), read_chunk (range of lines with progress), grep (pattern search across entire file).",
  category: "filesystem",

  definition: {
    type: "function",
    function: {
      name: "log_analyze",
      description: `Analyze large log files without loading them into context (streaming).

MODES:
- info        : Get file stats (size, line count, recommended batch strategy).
                Call this FIRST to decide whether to read sequentially or grep.
- read_chunk  : Read a specific line range (start_line + batch_size).
                Returns the chunk + progress info (percent done, iterations left).
                Use for sequential processing; work on one chunk at a time.
- grep        : Search the ENTIRE file for lines matching one or more patterns.
                Supports regex. Returns matching lines with line numbers and
                an estimated token count so you can judge context budget.

WORKFLOW FOR LARGE FILES:
1. Call mode="info" to get total line count.
2a. If you need ALL lines: loop mode="read_chunk" with batch_size lines at a time.
    Process each chunk, then discard it — keep only your filtered output.
2b. If you want specific log levels / keywords: use mode="grep" with patterns
    like ["ERROR", "WARN", "CRIT"] — far cheaper than reading every line.

NOTE: After processing each chunk, drop it from your working memory.
Only keep the filtered/summarized output you care about.`,
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "Path to the log file (relative to FS_ROOT).",
          },
          mode: {
            type: "string",
            enum: ["info", "read_chunk", "grep"],
            description: "Operation mode (required).",
          },
          // read_chunk params
          start_line: {
            type: "number",
            description: "[read_chunk] First line to read (1-indexed). Start at 1.",
          },
          batch_size: {
            type: "number",
            description: "[read_chunk] Number of lines to return (default: 20).",
          },
          total_lines: {
            type: "number",
            description:
              "[read_chunk] Pass the totalLines from a prior info call so the tool can compute accurate progress.",
          },
          // grep params
          patterns: {
            type: "array",
            items: { type: "string" },
            description:
              '[grep] List of patterns to search for, e.g. ["ERROR", "WARN", "CRIT"]. Each is treated as a regex unless regex=false.',
          },
          match_mode: {
            type: "string",
            enum: ["any", "all"],
            description:
              '[grep] "any" — line matches if ANY pattern matches (default). "all" — line must match ALL patterns.',
          },
          case_sensitive: {
            type: "boolean",
            description: "[grep] Case-sensitive matching (default: false).",
          },
          regex: {
            type: "boolean",
            description:
              "[grep] Treat patterns as regular expressions (default: true). Set false for plain literal strings.",
          },
          max_results: {
            type: "number",
            description: "[grep] Maximum matching lines to return (default: 200).",
          },
          skip_lines: {
            type: "number",
            description:
              "[grep] Skip the first N lines before starting search (useful for resuming after a previous grep with offset).",
          },
        },
        required: ["path", "mode"],
      },
    },
  },

  handler: async (args) => {
    const inputPath = args.path as string;
    const mode = args.mode as "info" | "read_chunk" | "grep";

    const resolved = resolveSafePath(inputPath);
    if (!resolved.ok) {
      return JSON.stringify({ success: false, error: resolved.error });
    }
    const { absolutePath } = resolved;

    // Verify the file exists
    let stat: Awaited<ReturnType<typeof fs.stat>>;
    try {
      stat = await fs.stat(absolutePath);
    } catch {
      return JSON.stringify({
        success: false,
        path: inputPath,
        error: `File not found: ${inputPath}`,
      });
    }

    if (stat.isDirectory()) {
      return JSON.stringify({
        success: false,
        path: inputPath,
        error: "Path is a directory, not a file",
      });
    }

    // ── MODE: info ────────────────────────────────────────────────────────────
    if (mode === "info") {
      const totalLines = await countLines(absolutePath);
      const sizeBytes = stat.size;
      const sizeMB = sizeBytes / (1024 * 1024);

      const strategies: Record<string, { iterations: number; linesPerIteration: number }> = {};
      for (const batchSize of [20, 50, 100, 200]) {
        strategies[`batch_${batchSize}`] = {
          iterations: Math.ceil(totalLines / batchSize),
          linesPerIteration: batchSize,
        };
      }

      return JSON.stringify({
        success: true,
        path: inputPath,
        totalLines,
        sizeBytes,
        sizeFormatted: formatSize(sizeBytes),
        sizeMB: +sizeMB.toFixed(2),
        readStrategies: strategies,
        recommendation:
          totalLines > 1000
            ? "Large file — prefer mode='grep' with specific patterns (ERROR/WARN/CRIT) rather than sequential read_chunk. Only use read_chunk if you need every line."
            : totalLines > 20
            ? "Medium file — use mode='read_chunk' with batch_size=20. Don't load the whole file at once."
            : "Small file — safe to use mode='read_chunk' start_line=1 batch_size=100 to get everything in one call.",
      });
    }

    // ── MODE: read_chunk ──────────────────────────────────────────────────────
    if (mode === "read_chunk") {
      const startLine = (args.start_line as number) ?? 1;
      const batchSize = (args.batch_size as number) ?? 20;
      const totalLinesHint = args.total_lines as number | undefined;

      if (startLine < 1) {
        return JSON.stringify({ success: false, error: "start_line must be >= 1" });
      }
      if (batchSize < 1 || batchSize > 500) {
        return JSON.stringify({ success: false, error: "batch_size must be between 1 and 500" });
      }

      const lines = await readChunk(absolutePath, startLine, batchSize);

      if (lines.length === 0) {
        return JSON.stringify({
          success: false,
          path: inputPath,
          error: `No lines found starting at line ${startLine}. File may have fewer lines.`,
          hint: "Call mode='info' to get the total line count.",
        });
      }

      const actualEnd = lines[lines.length - 1]!.lineNumber;
      const isLastChunk = lines.length < batchSize;

      // Progress (requires total_lines hint from a prior info call)
      let progress:
        | {
            startLine: number;
            endLine: number;
            totalLines: number;
            remaining: number;
            percentDone: number;
            iterationsLeft: number;
            nextStartLine: number;
            isLastChunk: boolean;
          }
        | { startLine: number; endLine: number; nextStartLine: number; isLastChunk: boolean };

      if (totalLinesHint && totalLinesHint > 0) {
        const remaining = Math.max(0, totalLinesHint - actualEnd);
        const percentDone = Math.min(100, Math.round((actualEnd / totalLinesHint) * 100));
        const iterationsLeft = Math.ceil(remaining / batchSize);
        progress = {
          startLine,
          endLine: actualEnd,
          totalLines: totalLinesHint,
          remaining,
          percentDone,
          iterationsLeft,
          nextStartLine: actualEnd + 1,
          isLastChunk,
        };
      } else {
        progress = {
          startLine,
          endLine: actualEnd,
          nextStartLine: actualEnd + 1,
          isLastChunk,
        };
      }

      const text = lines.map((l) => `${l.lineNumber}: ${l.text}`).join("\n");
      const estimatedTokens = estimateTokens(text);

      return JSON.stringify({
        success: true,
        path: inputPath,
        lines,
        progress,
        estimatedTokens,
        hint: isLastChunk
          ? "This is the last chunk — no more lines to read."
          : `Next call: start_line=${progress.nextStartLine}, batch_size=${batchSize}. After processing this chunk, discard it from context — only keep your filtered output.`,
      });
    }

    // ── MODE: grep ────────────────────────────────────────────────────────────
    if (mode === "grep") {
      const patternStrings = (args.patterns as string[] | undefined) ?? [];
      if (patternStrings.length === 0) {
        return JSON.stringify({
          success: false,
          error: "patterns array is required for grep mode",
        });
      }

      const matchMode = (args.match_mode as "any" | "all") ?? "any";
      const caseSensitive = (args.case_sensitive as boolean) ?? false;
      const useRegex = (args.regex as boolean) ?? true;
      const maxResults = (args.max_results as number) ?? 200;
      const skipLines = (args.skip_lines as number) ?? 0;

      if (maxResults < 1 || maxResults > 5000) {
        return JSON.stringify({ success: false, error: "max_results must be between 1 and 5000" });
      }

      // Compile patterns
      const patterns: RegExp[] = [];
      for (const p of patternStrings) {
        try {
          const flags = caseSensitive ? "g" : "gi";
          const source = useRegex ? p : p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          patterns.push(new RegExp(source, flags));
        } catch (e) {
          return JSON.stringify({
            success: false,
            error: `Invalid pattern "${p}": ${(e as Error).message}`,
          });
        }
      }

      const result = await grepFile(absolutePath, patterns, matchMode, maxResults, skipLines);

      const allText = result.matches.map((m) => `${m.lineNumber}: ${m.text}`).join("\n");
      const estimatedTokens = estimateTokens(allText);

      return JSON.stringify({
        success: true,
        path: inputPath,
        patterns: patternStrings,
        matchMode,
        matches: result.matches,
        totalMatches: result.totalMatches,
        returned: result.matches.length,
        truncated: result.truncated,
        linesScanned: result.linesScanned,
        estimatedTokens,
        hint: result.truncated
          ? `Results capped at ${maxResults}. ${result.totalMatches} total matches found. Use skip_lines or narrower patterns to page through results.`
          : `All ${result.totalMatches} matches returned. Estimated ~${estimatedTokens} tokens.`,
      });
    }

    return JSON.stringify({ success: false, error: `Unknown mode: ${mode}` });
  },
};

export default logAnalyzeTool;
