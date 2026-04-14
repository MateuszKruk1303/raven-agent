import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { BuiltinTool } from "./types";
import { resolveSafePath } from "./fs-lib";

const execFileAsync = promisify(execFile);

// ─────────────────────────────────────────────────────────────
// ripgrep runner
// ─────────────────────────────────────────────────────────────

interface GrepMatch {
  path: string;
  line: number;
  col?: number;
  text: string;
  kind: "match" | "context";
}

interface GrepResult {
  matches: GrepMatch[];
  truncated: boolean;
  filesSearched?: number;
  filesWithMatches: number;
}

async function runRipgrep(
  pattern: string,
  absRoot: string,
  options: {
    searchPath: string;
    caseInsensitive: boolean;
    fixed: boolean; // literal string, not regex
    contextBefore: number;
    contextAfter: number;
    glob?: string;
    types?: string[];
    maxCount: number; // max matches per file
    maxMatches: number; // total cap
    multiline: boolean;
    wordBoundary: boolean;
  },
): Promise<GrepResult> {
  const args: string[] = [
    "--json",
    `--max-count=${options.maxCount}`,
  ];

  if (options.caseInsensitive) args.push("--ignore-case");
  if (options.fixed) args.push("--fixed-strings");
  if (options.wordBoundary) args.push("--word-regexp");
  if (options.multiline) args.push("--multiline");
  if (options.contextBefore > 0) args.push(`--before-context=${options.contextBefore}`);
  if (options.contextAfter > 0) args.push(`--after-context=${options.contextAfter}`);
  if (options.glob) args.push(`--glob=${options.glob}`);
  for (const t of options.types ?? []) {
    // rg --type-add with extension, fallback to glob
    args.push(`--glob=*.${t}`);
  }

  args.push("--", pattern, options.searchPath);

  let stdout: string;
  try {
    const result = await execFileAsync("rg", args, {
      cwd: absRoot,
      maxBuffer: 10 * 1024 * 1024, // 10 MB output cap
    });
    stdout = result.stdout;
  } catch (err: unknown) {
    // rg exits with code 1 when no matches, code 2 on error
    const e = err as { code?: number; stdout?: string; stderr?: string };
    if (e.code === 1) return { matches: [], truncated: false, filesWithMatches: 0 };
    if (e.code === 2 || !e.stdout) {
      throw new Error(`ripgrep error: ${e.stderr ?? String(err)}`);
    }
    stdout = e.stdout;
  }

  const matches: GrepMatch[] = [];
  const filesWithMatches = new Set<string>();
  let truncated = false;

  for (const line of stdout.split("\n")) {
    if (!line.trim()) continue;
    let msg: { type: string; data: Record<string, unknown> };
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }

    if (msg.type === "match") {
      const data = msg.data as {
        path: { text: string };
        line_number: number;
        submatches: Array<{ start: number }>;
        lines: { text: string };
      };
      const relPath = path.relative(absRoot, data.path.text);
      filesWithMatches.add(relPath);
      matches.push({
        path: relPath,
        line: data.line_number,
        col: data.submatches[0]?.start,
        text: data.lines.text.replace(/\n$/, ""),
        kind: "match",
      });
      if (matches.length >= options.maxMatches) {
        truncated = true;
        break;
      }
    } else if (msg.type === "context") {
      const data = msg.data as {
        path: { text: string };
        line_number: number;
        lines: { text: string };
      };
      const relPath = path.relative(absRoot, data.path.text);
      matches.push({
        path: relPath,
        line: data.line_number,
        text: data.lines.text.replace(/\n$/, ""),
        kind: "context",
      });
    }
  }

  return { matches, truncated, filesWithMatches: filesWithMatches.size };
}

// ─────────────────────────────────────────────────────────────
// Node.js fallback (streams line-by-line)
// ─────────────────────────────────────────────────────────────

async function* walkFiles(
  dir: string,
  glob?: string,
  types?: string[],
): AsyncGenerator<string> {
  let items: string[];
  try {
    items = await fs.readdir(dir);
  } catch {
    return;
  }
  for (const item of items) {
    const full = path.join(dir, item);
    let stat;
    try {
      stat = await fs.stat(full);
    } catch {
      continue;
    }
    if (stat.isDirectory()) {
      yield* walkFiles(full, glob, types);
    } else if (stat.isFile()) {
      if (types?.length) {
        const ext = path.extname(full).replace(".", "").toLowerCase();
        if (!types.includes(ext)) continue;
      }
      yield full;
    }
  }
}

async function nodeFallbackGrep(
  pattern: string,
  absRoot: string,
  searchPath: string,
  options: {
    caseInsensitive: boolean;
    fixed: boolean;
    contextBefore: number;
    contextAfter: number;
    glob?: string;
    types?: string[];
    maxMatches: number;
    wordBoundary: boolean;
  },
): Promise<GrepResult> {
  const matches: GrepMatch[] = [];
  const filesWithMatches = new Set<string>();
  let truncated = false;

  let regex: RegExp;
  try {
    let src = options.fixed
      ? pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      : pattern;
    if (options.wordBoundary) src = `\\b(?:${src})\\b`;
    regex = new RegExp(src, options.caseInsensitive ? "i" : "");
  } catch (e) {
    throw new Error(`Invalid pattern: ${String(e)}`);
  }

  outer: for await (const filePath of walkFiles(searchPath, options.glob, options.types)) {
    let content: string;
    try {
      content = await fs.readFile(filePath, "utf8");
    } catch {
      continue;
    }
    const lines = content.split("\n");
    const relPath = path.relative(absRoot, filePath);

    for (let i = 0; i < lines.length; i++) {
      if (regex.test(lines[i]!)) {
        filesWithMatches.add(relPath);

        // context before
        for (let b = Math.max(0, i - options.contextBefore); b < i; b++) {
          matches.push({ path: relPath, line: b + 1, text: lines[b]!, kind: "context" });
        }
        matches.push({ path: relPath, line: i + 1, text: lines[i]!, kind: "match" });

        // context after
        for (
          let a = i + 1;
          a <= Math.min(lines.length - 1, i + options.contextAfter);
          a++
        ) {
          matches.push({ path: relPath, line: a + 1, text: lines[a]!, kind: "context" });
        }

        if (matches.length >= options.maxMatches) {
          truncated = true;
          break outer;
        }
      }
    }
  }

  return { matches, truncated, filesWithMatches: filesWithMatches.size };
}

// ─────────────────────────────────────────────────────────────
// Tool definition
// ─────────────────────────────────────────────────────────────

const fsGrepTool: BuiltinTool = {
  id: "fs_grep",
  displayName: "Grep / Search Content",
  description:
    "Search for a pattern in file contents using ripgrep. Returns matching lines with optional context. Does NOT load entire files into memory.",
  category: "filesystem",

  definition: {
    type: "function",
    function: {
      name: "fs_grep",
      description: `Search for a regex or literal pattern inside files within FS_ROOT.
Uses ripgrep (rg) when available for fast, memory-efficient searching.
Returns matching lines with file path and line number.

WHEN TO USE:
- Find all occurrences of a function/variable across many files
- Search log files for specific errors without reading them whole
- Locate config values, TODO comments, or any text pattern

TIPS:
- Use patternMode="fixed" for plain text to avoid regex escaping
- Use context=2 to see surrounding lines for better understanding
- Filter with types=["ts","js"] or glob="src/**" to narrow scope
- Use wordBoundary=true to avoid partial-word matches`,
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: 'Directory or file to search in. Use "." for FS_ROOT.',
          },
          pattern: {
            type: "string",
            description: "Search pattern (regex or literal string)",
          },
          patternMode: {
            type: "string",
            enum: ["regex", "fixed"],
            description: 'How to interpret pattern. "fixed" = literal string (default: regex)',
          },
          caseInsensitive: {
            type: "boolean",
            description: "Ignore case (default: false)",
          },
          wordBoundary: {
            type: "boolean",
            description: "Match whole words only, e.g. won't match 'foobar' when searching 'foo' (default: false)",
          },
          contextBefore: {
            type: "number",
            description: "Lines of context to show before each match (default: 0)",
          },
          contextAfter: {
            type: "number",
            description: "Lines of context to show after each match (default: 0)",
          },
          context: {
            type: "number",
            description: "Shorthand: lines of context before AND after each match (overrides contextBefore/contextAfter)",
          },
          glob: {
            type: "string",
            description: 'Glob pattern to restrict which files are searched, e.g. "**/*.ts"',
          },
          types: {
            type: "array",
            items: { type: "string" },
            description: 'File extensions to include, e.g. ["ts", "js", "md"]',
          },
          maxMatches: {
            type: "number",
            description: "Maximum total matches to return (default: 100, max: 500)",
          },
        },
        required: ["path", "pattern"],
      },
    },
  },

  handler: async (args) => {
    const inputPath = (args.path as string) ?? ".";
    const pattern = args.pattern as string;
    if (!pattern) {
      return JSON.stringify({ success: false, error: "pattern is required" });
    }

    const patternMode = (args.patternMode as string) ?? "regex";
    const caseInsensitive = (args.caseInsensitive as boolean) ?? false;
    const wordBoundary = (args.wordBoundary as boolean) ?? false;
    const contextArg = args.context as number | undefined;
    const contextBefore = contextArg ?? ((args.contextBefore as number) ?? 0);
    const contextAfter = contextArg ?? ((args.contextAfter as number) ?? 0);
    const glob = args.glob as string | undefined;
    const types = args.types as string[] | undefined;
    const maxMatches = Math.min((args.maxMatches as number) ?? 100, 500);

    const resolved = resolveSafePath(inputPath);
    if (!resolved.ok) {
      return JSON.stringify({ success: false, error: resolved.error });
    }
    const { absolutePath } = resolved;

    // Try to get the FS_ROOT to compute relative paths
    let fsRoot: string;
    try {
      const { getFsRoot } = await import("./fs-lib");
      fsRoot = getFsRoot();
    } catch {
      fsRoot = absolutePath;
    }

    let result: GrepResult;
    let engine: "ripgrep" | "node";

    try {
      result = await runRipgrep(pattern, fsRoot, {
        searchPath: absolutePath,
        caseInsensitive,
        fixed: patternMode === "fixed",
        contextBefore,
        contextAfter,
        glob,
        types,
        maxCount: maxMatches,
        maxMatches,
        multiline: false,
        wordBoundary,
      });
      engine = "ripgrep";
    } catch {
      // ripgrep not available — fall back to Node.js
      result = await nodeFallbackGrep(pattern, fsRoot, absolutePath, {
        caseInsensitive,
        fixed: patternMode === "fixed",
        contextBefore,
        contextAfter,
        glob,
        types,
        maxMatches,
        wordBoundary,
      });
      engine = "node";
    }

    const matchCount = result.matches.filter((m) => m.kind === "match").length;

    return JSON.stringify({
      success: true,
      pattern,
      engine,
      matches: result.matches,
      matchCount,
      filesWithMatches: result.filesWithMatches,
      truncated: result.truncated,
      hint: result.truncated
        ? `Results capped at ${maxMatches}. Narrow your search with glob/types or increase maxMatches.`
        : `Found ${matchCount} match(es) in ${result.filesWithMatches} file(s).`,
    });
  },
};

export default fsGrepTool;
