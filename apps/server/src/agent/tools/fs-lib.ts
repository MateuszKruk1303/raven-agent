/**
 * Shared filesystem utilities for agent fs_* tools.
 * Uses FS_ROOT env var as the sandboxed root directory.
 */

import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { env } from "@raven-agent/env/server";

// ─────────────────────────────────────────────────────────────
// Root resolution
// ─────────────────────────────────────────────────────────────

export function getFsRoot(): string {
  const root = env.FS_ROOT;
  if (!root) throw new Error("FS_ROOT is not configured. Set FS_ROOT in your .env file to enable filesystem tools.");
  return path.resolve(root);
}

/**
 * Resolve a relative path against FS_ROOT with security checks.
 */
export function resolveSafePath(
  relativePath: string,
): { ok: true; absolutePath: string } | { ok: false; error: string } {
  let root: string;
  try {
    root = getFsRoot();
  } catch {
    return { ok: false, error: "FS_ROOT is not configured" };
  }

  const trimmed = relativePath.trim();

  if (trimmed === "." || trimmed === "" || trimmed === "/") {
    return { ok: true, absolutePath: root };
  }

  // Reject absolute paths
  if (path.isAbsolute(trimmed)) {
    return {
      ok: false,
      error: `Absolute paths are not allowed. Use paths relative to the configured root.`,
    };
  }

  // Reject traversal attempts
  const segments = trimmed.split(/[/\\]/);
  if (segments.some((s) => s === "..")) {
    return { ok: false, error: 'Path cannot contain ".." segments' };
  }

  const absolutePath = path.resolve(root, trimmed);

  // Security: must stay within root
  if (
    !absolutePath.startsWith(root + path.sep) &&
    absolutePath !== root
  ) {
    return { ok: false, error: "Path is outside the allowed root directory" };
  }

  return { ok: true, absolutePath };
}

// ─────────────────────────────────────────────────────────────
// Checksum
// ─────────────────────────────────────────────────────────────

export function generateChecksum(content: string): string {
  return createHash("md5").update(content).digest("hex");
}

// ─────────────────────────────────────────────────────────────
// Line utilities
// ─────────────────────────────────────────────────────────────

export function addLineNumbers(content: string, startLine = 1): string {
  const lines = content.split("\n");
  return lines.map((line, i) => `${startLine + i}: ${line}`).join("\n");
}

export function parseLineRange(
  spec: string,
): { start: number; end: number } | null {
  const m = spec.trim().match(/^(\d+)(?:-(\d+))?$/);
  if (!m) return null;
  const start = parseInt(m[1]!, 10);
  const end = m[2] ? parseInt(m[2], 10) : start;
  if (start < 1 || end < start) return null;
  return { start, end };
}

export function extractLines(
  content: string,
  start: number,
  end: number,
): { text: string; actualStart: number; actualEnd: number } {
  const lines = content.split("\n");
  const actualStart = Math.max(1, start);
  const actualEnd = Math.min(lines.length, end);
  const extracted = lines.slice(actualStart - 1, actualEnd);
  return { text: extracted.join("\n"), actualStart, actualEnd };
}

export function replaceLines(
  content: string,
  start: number,
  end: number,
  replacement: string,
): string {
  const lines = content.split("\n");
  const before = lines.slice(0, start - 1);
  const after = lines.slice(end);
  const newLines = replacement === "" ? [] : replacement.split("\n");
  return [...before, ...newLines, ...after].join("\n");
}

export function insertBeforeLine(
  content: string,
  lineNum: number,
  insertion: string,
): string {
  const lines = content.split("\n");
  const before = lines.slice(0, lineNum - 1);
  const after = lines.slice(lineNum - 1);
  return [...before, ...insertion.split("\n"), ...after].join("\n");
}

export function insertAfterLine(
  content: string,
  lineNum: number,
  insertion: string,
): string {
  const lines = content.split("\n");
  const before = lines.slice(0, lineNum);
  const after = lines.slice(lineNum);
  return [...before, ...insertion.split("\n"), ...after].join("\n");
}

export function deleteLines(
  content: string,
  start: number,
  end: number,
): string {
  const lines = content.split("\n");
  const before = lines.slice(0, start - 1);
  const after = lines.slice(end);
  return [...before, ...after].join("\n");
}

// ─────────────────────────────────────────────────────────────
// File type detection
// ─────────────────────────────────────────────────────────────

const TEXT_EXTENSIONS = new Set([
  "ts", "tsx", "js", "jsx", "mjs", "cjs",
  "json", "jsonc", "json5",
  "md", "mdx", "txt", "text",
  "html", "htm", "xml", "svg",
  "css", "scss", "sass", "less",
  "yaml", "yml", "toml", "ini", "cfg", "conf",
  "sh", "bash", "zsh", "fish",
  "py", "rb", "rs", "go", "java", "kt", "swift", "c", "cpp", "h", "hpp",
  "sql", "graphql", "gql",
  "env", "example", "lock",
  "gitignore", "dockerignore",
  "Dockerfile", "Makefile",
  "csv", "tsv",
  "log",
]);

export function isTextFile(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase().replace(".", "");
  const basename = path.basename(filePath);
  return TEXT_EXTENSIONS.has(ext) || TEXT_EXTENSIONS.has(basename) || ext === "";
}

export function matchesExtension(filePath: string, types: string[]): boolean {
  const ext = path.extname(filePath).toLowerCase().replace(".", "");
  return types.some((t) => t.toLowerCase() === ext);
}

// ─────────────────────────────────────────────────────────────
// Simple glob matching
// ─────────────────────────────────────────────────────────────

export function matchesGlob(filePath: string, pattern: string): boolean {
  // Convert glob to regex
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "__DOUBLE_STAR__")
    .replace(/\*/g, "[^/]*")
    .replace(/__DOUBLE_STAR__/g, ".*");
  const regex = new RegExp(`^${escaped}$`);
  return regex.test(filePath) || regex.test(filePath.replace(/\\/g, "/"));
}

// ─────────────────────────────────────────────────────────────
// Simple unified diff
// ─────────────────────────────────────────────────────────────

export function generateSimpleDiff(
  oldContent: string,
  newContent: string,
  filePath: string,
): string {
  const oldLines = oldContent.split("\n");
  const newLines = newContent.split("\n");

  if (oldLines.join("\n") === newLines.join("\n")) return "(no changes)";

  const lines: string[] = [`--- ${filePath}`, `+++ ${filePath}`];

  // Simple diff: find changed sections
  const maxLen = Math.max(oldLines.length, newLines.length);
  let i = 0;
  while (i < maxLen) {
    const oldLine = oldLines[i] ?? "";
    const newLine = newLines[i] ?? "";
    if (oldLine !== newLine) {
      if (oldLines[i] !== undefined) lines.push(`- ${oldLine}`);
      if (newLines[i] !== undefined) lines.push(`+ ${newLine}`);
    } else {
      lines.push(`  ${oldLine}`);
    }
    i++;
  }

  return lines.join("\n");
}

// ─────────────────────────────────────────────────────────────
// Directory walker
// ─────────────────────────────────────────────────────────────

export interface DirEntry {
  path: string;
  kind: "file" | "directory";
  size?: string;
  modified?: string;
  children?: number;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

function formatRelativeTime(date: Date): string {
  const diff = Date.now() - date.getTime();
  const minutes = Math.floor(diff / 60000);
  const hours = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  if (hours < 24) return `${hours}h ago`;
  if (days < 7) return `${days}d ago`;
  return date.toISOString().split("T")[0] ?? date.toISOString();
}

export async function walkDirectory(
  absRoot: string,
  options: {
    depth?: number;
    limit?: number;
    offset?: number;
    types?: string[];
    glob?: string;
    includeFiles?: boolean;
    includeDirs?: boolean;
    details?: boolean;
  },
): Promise<{ entries: DirEntry[]; total: number; hasMore: boolean }> {
  const depth = options.depth ?? 1;
  const limit = options.limit ?? 100;
  const offset = options.offset ?? 0;
  const includeFiles = options.includeFiles ?? true;
  const includeDirs = options.includeDirs ?? true;

  const all: DirEntry[] = [];

  async function walk(dir: string, relDir: string, currentDepth: number): Promise<void> {
    if (currentDepth > depth || all.length > 10000) return;

    let items: string[];
    try {
      items = await fs.readdir(dir);
    } catch {
      return;
    }

    for (const item of items) {
      const itemPath = path.join(dir, item);
      const itemRelPath = relDir ? path.join(relDir, item) : item;
      const itemRelNorm = itemRelPath.replace(/\\/g, "/");

      try {
        const stat = await fs.stat(itemPath);

        if (stat.isDirectory()) {
          if (includeDirs) {
            if (!options.glob || matchesGlob(itemRelNorm, options.glob)) {
              let childCount = 0;
              try {
                childCount = (await fs.readdir(itemPath)).length;
              } catch {}
              const entry: DirEntry = { path: itemRelNorm, kind: "directory", children: childCount };
              if (options.details) entry.modified = formatRelativeTime(stat.mtime);
              all.push(entry);
            }
          }
          if (currentDepth < depth) await walk(itemPath, itemRelPath, currentDepth + 1);
        } else if (stat.isFile()) {
          if (!includeFiles) continue;
          if (options.types?.length && !matchesExtension(itemPath, options.types)) continue;
          if (options.glob && !matchesGlob(itemRelNorm, options.glob)) continue;

          const entry: DirEntry = { path: itemRelNorm, kind: "file" };
          if (options.details) {
            entry.size = formatSize(stat.size);
            entry.modified = formatRelativeTime(stat.mtime);
          }
          all.push(entry);
        }
      } catch {}
    }
  }

  await walk(absRoot, "", 1);

  const total = all.length;
  const paginated = all.slice(offset, offset + limit);
  return { entries: paginated, total, hasMore: total > offset + paginated.length };
}
