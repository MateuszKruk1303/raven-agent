import fs from "node:fs/promises";
import type { BuiltinTool } from "./types";
import {
  addLineNumbers,
  extractLines,
  generateChecksum,
  getFsRoot,
  isTextFile,
  parseLineRange,
  resolveSafePath,
  walkDirectory,
} from "./fs-lib";

const MAX_FILE_SIZE = 50 * 1024 * 1024; // 50MB
const PREVIEW_LINES = 100;

const fsReadTool: BuiltinTool = {
  id: "fs_read",
  displayName: "Read File / List Directory",
  description: "Read files or list directories in the sandboxed FS_ROOT filesystem",
  category: "filesystem",

  definition: {
    type: "function",
    function: {
      name: "fs_read",
      description: `Read a file or list a directory within the sandboxed filesystem (FS_ROOT).

MODES:
- auto (default): detects file vs directory automatically
- tree: directories only with child counts
- list: files + directories (paginated)
- content: read file content with line numbers

Always call fs_read before modifying a file — you need the checksum.
Use lines="10-50" to read a specific range in large files.
Root path "." lists the configured root directory.`,
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: 'Relative path from FS_ROOT. Use "." for root listing.',
          },
          mode: {
            type: "string",
            enum: ["auto", "tree", "list", "content"],
            description: "Exploration mode (default: auto)",
          },
          lines: {
            type: "string",
            description: 'Line range for files: "10" or "10-50"',
          },
          limit: {
            type: "number",
            description: "Max directory entries to return (default 100)",
          },
          offset: {
            type: "number",
            description: "Skip first N entries for pagination (default 0)",
          },
          depth: {
            type: "number",
            description: "Directory traversal depth (default 1)",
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
          details: {
            type: "boolean",
            description: "Include size/modified in directory listings (default false)",
          },
        },
        required: ["path"],
      },
    },
  },

  handler: async (args) => {
    const inputPath = (args.path as string) ?? ".";
    const mode = (args.mode as string) ?? "auto";
    const linesSpec = args.lines as string | undefined;
    const limit = (args.limit as number) ?? 100;
    const offset = (args.offset as number) ?? 0;
    const depth = (args.depth as number) ?? 1;
    const types = args.types as string[] | undefined;
    const glob = args.glob as string | undefined;
    const details = (args.details as boolean) ?? false;

    const resolved = resolveSafePath(inputPath);
    if (!resolved.ok) {
      return JSON.stringify({ success: false, error: resolved.error });
    }

    const { absolutePath } = resolved;

    let stat: Awaited<ReturnType<typeof fs.stat>> | null = null;
    try {
      stat = await fs.stat(absolutePath);
    } catch {
      return JSON.stringify({
        success: false,
        path: inputPath,
        error: `Path does not exist: ${inputPath}`,
        hint: 'Use fs_read(".") to list the root directory.',
      });
    }

    const isDir = stat.isDirectory();
    const effectiveMode =
      mode === "auto" ? (isDir ? "list" : "content") : mode;

    // ── Directory ──────────────────────────────────────────────
    if (isDir) {
      if (effectiveMode === "content") {
        return JSON.stringify({
          success: false,
          path: inputPath,
          error: "Path is a directory, not a file",
          hint: 'Use mode="list" or mode="tree".',
        });
      }

      const { entries, total, hasMore } = await walkDirectory(absolutePath, {
        depth,
        limit,
        offset,
        types,
        glob,
        includeFiles: effectiveMode !== "tree",
        includeDirs: true,
        details,
      });

      const root = getFsRoot();
      const fileCount = entries.filter((e) => e.kind === "file").length;
      const dirCount = entries.filter((e) => e.kind === "directory").length;

      return JSON.stringify({
        success: true,
        path: inputPath,
        type: "directory",
        root,
        entries,
        summary: `${entries.length} items (${fileCount} files, ${dirCount} dirs)`,
        stats: { returned: entries.length, total, offset, limit, hasMore },
        hint: hasMore
          ? `Showing ${entries.length} of ${total}. Use offset=${offset + entries.length} for next page.`
          : `${entries.length} items total. Use fs_read on a specific path to read its content.`,
      });
    }

    // ── File ───────────────────────────────────────────────────
    if (effectiveMode === "list" || effectiveMode === "tree") {
      return JSON.stringify({
        success: false,
        path: inputPath,
        error: "Path is a file, not a directory",
        hint: 'Use mode="content" or omit mode to read file content.',
      });
    }

    // Size check
    if (stat.size > MAX_FILE_SIZE) {
      return JSON.stringify({
        success: false,
        path: inputPath,
        error: `File too large (${(stat.size / 1024 / 1024).toFixed(1)}MB)`,
        hint: "Use lines='1-100' to read a portion.",
      });
    }

    // Binary check
    if (!isTextFile(absolutePath)) {
      return JSON.stringify({
        success: false,
        path: inputPath,
        error: "Cannot read binary file",
      });
    }

    let content: string;
    try {
      content = await fs.readFile(absolutePath, "utf8");
    } catch (e) {
      return JSON.stringify({
        success: false,
        path: inputPath,
        error: `Cannot read file: ${(e as Error).message}`,
      });
    }

    const checksum = generateChecksum(content);
    const totalLines = content.split("\n").length;
    let text: string;
    let range: { start: number; end: number } | undefined;
    let truncated = false;

    if (linesSpec) {
      const parsed = parseLineRange(linesSpec);
      if (!parsed) {
        return JSON.stringify({
          success: false,
          path: inputPath,
          error: `Invalid line range: ${linesSpec}`,
          hint: 'Format: "10" or "10-50"',
        });
      }
      const extracted = extractLines(content, parsed.start, parsed.end);
      text = addLineNumbers(extracted.text, extracted.actualStart);
      range = { start: extracted.actualStart, end: extracted.actualEnd };
    } else if (totalLines > PREVIEW_LINES) {
      const extracted = extractLines(content, 1, PREVIEW_LINES);
      text = addLineNumbers(extracted.text);
      range = { start: 1, end: PREVIEW_LINES };
      truncated = true;
    } else {
      text = addLineNumbers(content);
    }

    return JSON.stringify({
      success: true,
      path: inputPath,
      type: "file",
      content: { text, checksum, totalLines, range, truncated },
      hint: truncated
        ? `Large file: ${totalLines} lines total, showing 1-${PREVIEW_LINES}. Use lines="101-200" to read more. Checksum: ${checksum}`
        : `Checksum: ${checksum}. Use this checksum with fs_write to safely edit the file.`,
    });
  },
};

export default fsReadTool;
