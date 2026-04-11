import fs from "node:fs/promises";
import path from "node:path";
import type { BuiltinTool } from "./types";
import {
  isTextFile,
  matchesExtension,
  matchesGlob,
  resolveSafePath,
} from "./fs-lib";

interface FileMatch {
  name: string;
  path: string;
}

interface ContentMatch {
  path: string;
  line: number;
  text: string;
}

async function walkForSearch(
  absRoot: string,
  relBase: string,
  options: {
    depth: number;
    types?: string[];
    glob?: string;
    maxFiles?: number;
  },
): Promise<Array<{ absPath: string; relPath: string }>> {
  const results: Array<{ absPath: string; relPath: string }> = [];
  const maxFiles = options.maxFiles ?? 10000;

  async function walk(dir: string, rel: string, d: number): Promise<void> {
    if (d > options.depth || results.length >= maxFiles) return;
    let items: string[];
    try {
      items = await fs.readdir(dir);
    } catch {
      return;
    }
    for (const item of items) {
      if (results.length >= maxFiles) break;
      const absItem = path.join(dir, item);
      const relItem = rel ? path.join(rel, item) : item;
      const relNorm = relItem.replace(/\\/g, "/");

      try {
        const stat = await fs.stat(absItem);
        if (stat.isDirectory()) {
          if (d < options.depth) await walk(absItem, relItem, d + 1);
        } else if (stat.isFile() && isTextFile(absItem)) {
          if (options.types?.length && !matchesExtension(absItem, options.types)) continue;
          if (options.glob && !matchesGlob(relNorm, options.glob)) continue;
          results.push({ absPath: absItem, relPath: relNorm });
        }
      } catch {}
    }
  }

  await walk(absRoot, relBase, 1);
  return results;
}

function fuzzyMatch(filename: string, query: string): boolean {
  const f = filename.toLowerCase();
  const q = query.toLowerCase();
  if (f.includes(q)) return true;
  // Simple fuzzy: all chars of query appear in order
  let qi = 0;
  for (const ch of f) {
    if (ch === q[qi]) qi++;
    if (qi === q.length) return true;
  }
  return false;
}

function searchContent(
  content: string,
  filePath: string,
  query: string,
  options: {
    patternMode: "literal" | "regex" | "fuzzy";
    caseInsensitive: boolean;
    wholeWord: boolean;
    maxResults: number;
  },
): ContentMatch[] {
  const lines = content.split("\n");
  const matches: ContentMatch[] = [];

  let pattern: RegExp;
  try {
    if (options.patternMode === "regex") {
      const flags = options.caseInsensitive ? "gi" : "g";
      pattern = new RegExp(options.wholeWord ? `\\b(?:${query})\\b` : query, flags);
    } else {
      const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const flags = options.caseInsensitive ? "gi" : "g";
      pattern = new RegExp(
        options.wholeWord ? `\\b${escaped}\\b` : escaped,
        flags,
      );
    }
  } catch {
    return [];
  }

  for (let i = 0; i < lines.length; i++) {
    if (matches.length >= options.maxResults) break;
    const line = lines[i] ?? "";
    if (pattern.test(line)) {
      matches.push({ path: filePath, line: i + 1, text: line.trim() });
    }
    pattern.lastIndex = 0;
  }

  return matches;
}

const fsSearchTool: BuiltinTool = {
  id: "fs_search",
  displayName: "Search Files",
  description: "Find files by name and search file contents in the FS_ROOT filesystem",
  category: "filesystem",

  definition: {
    type: "function",
    function: {
      name: "fs_search",
      description: `Find files by name and search content within the sandboxed filesystem (FS_ROOT).

SEARCH MODES:
- target="filename": Find files by name (fuzzy match)
- target="content": Search text inside files
- target="all" (default): Both filename and content search

PATTERN MODES:
- literal (default): Exact text match
- regex: Regular expression
- fuzzy: Fuzzy filename matching

Use path="." to search from the root directory.`,
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: 'Directory to search in. Use "." for root.',
          },
          query: {
            type: "string",
            description: "Search term for filename and/or content",
          },
          target: {
            type: "string",
            enum: ["all", "filename", "content"],
            description: "What to search (default: all)",
          },
          patternMode: {
            type: "string",
            enum: ["literal", "regex", "fuzzy"],
            description: "How to interpret query (default: literal)",
          },
          caseInsensitive: {
            type: "boolean",
            description: "Ignore case in content search (default: false)",
          },
          wholeWord: {
            type: "boolean",
            description: "Match whole words only (default: false)",
          },
          types: {
            type: "array",
            items: { type: "string" },
            description: 'Filter by file extension: ["ts", "md"]',
          },
          glob: {
            type: "string",
            description: 'Glob pattern filter: "**/*.ts"',
          },
          depth: {
            type: "number",
            description: "Max traversal depth (default: 5)",
          },
          maxResults: {
            type: "number",
            description: "Max results to return (default: 50)",
          },
        },
        required: ["path", "query"],
      },
    },
  },

  handler: async (args) => {
    const inputPath = (args.path as string) ?? ".";
    const query = args.query as string;
    const target = (args.target as string) ?? "all";
    const patternMode = (args.patternMode as "literal" | "regex" | "fuzzy") ?? "literal";
    const caseInsensitive = (args.caseInsensitive as boolean) ?? false;
    const wholeWord = (args.wholeWord as boolean) ?? false;
    const types = args.types as string[] | undefined;
    const glob = args.glob as string | undefined;
    const depth = (args.depth as number) ?? 5;
    const maxResults = (args.maxResults as number) ?? 50;

    if (!query) {
      return JSON.stringify({ success: false, error: "query is required" });
    }

    const resolved = resolveSafePath(inputPath);
    if (!resolved.ok) {
      return JSON.stringify({ success: false, error: resolved.error });
    }

    const { absolutePath } = resolved;

    // Collect all searchable files
    const relBase = inputPath === "." || inputPath === "" ? "" : "";
    const files = await walkForSearch(absolutePath, relBase, {
      depth,
      types,
      glob,
      maxFiles: 5000,
    });

    const fileMatches: FileMatch[] = [];
    const contentMatches: ContentMatch[] = [];

    // Filename search
    if (target === "all" || target === "filename") {
      for (const { relPath } of files) {
        if (fileMatches.length >= maxResults) break;
        const basename = path.basename(relPath);
        const matched =
          patternMode === "fuzzy"
            ? fuzzyMatch(basename, query)
            : caseInsensitive
              ? basename.toLowerCase().includes(query.toLowerCase())
              : basename.includes(query);
        if (matched) {
          fileMatches.push({ name: basename, path: relPath });
        }
      }
    }

    // Content search
    if (target === "all" || target === "content") {
      const CONCURRENCY = 10;
      let remaining = maxResults - contentMatches.length;

      for (let i = 0; i < files.length && remaining > 0; i += CONCURRENCY) {
        const batch = files.slice(i, i + CONCURRENCY);
        const batchResults = await Promise.all(
          batch.map(async ({ absPath, relPath }) => {
            try {
              const content = await fs.readFile(absPath, "utf8");
              return searchContent(content, relPath, query, {
                patternMode: patternMode === "fuzzy" ? "literal" : patternMode,
                caseInsensitive,
                wholeWord,
                maxResults: remaining,
              });
            } catch {
              return [];
            }
          }),
        );
        for (const matches of batchResults) {
          for (const m of matches) {
            if (contentMatches.length >= maxResults) break;
            contentMatches.push(m);
          }
          remaining = maxResults - contentMatches.length;
          if (remaining <= 0) break;
        }
      }
    }

    const truncated =
      fileMatches.length >= maxResults || contentMatches.length >= maxResults;

    return JSON.stringify({
      success: true,
      query,
      files: fileMatches,
      content: target !== "filename" ? contentMatches : undefined,
      totalCount: fileMatches.length + contentMatches.length,
      truncated,
      hint: truncated
        ? `Results limited to ${maxResults}. Narrow your search with types/glob or increase maxResults.`
        : `Found ${fileMatches.length} file(s) and ${contentMatches.length} content match(es). Use fs_read to inspect.`,
    });
  },
};

export default fsSearchTool;
