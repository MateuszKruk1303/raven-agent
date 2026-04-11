import fs from "node:fs/promises";
import path from "node:path";
import type { BuiltinTool } from "./types";
import {
  deleteLines,
  generateChecksum,
  generateSimpleDiff,
  insertAfterLine,
  insertBeforeLine,
  isTextFile,
  parseLineRange,
  replaceLines,
  resolveSafePath,
} from "./fs-lib";

async function fileExists(absPath: string): Promise<boolean> {
  try {
    await fs.access(absPath);
    return true;
  } catch {
    return false;
  }
}

function ensureTrailingNewline(content: string): string {
  return content.endsWith("\n") ? content : `${content}\n`;
}

const fsWriteTool: BuiltinTool = {
  id: "fs_write",
  displayName: "Write / Edit File",
  description: "Create new files or update existing files with line-based precision in FS_ROOT",
  category: "filesystem",

  definition: {
    type: "function",
    function: {
      name: "fs_write",
      description: `Create or update files in the sandboxed filesystem (FS_ROOT).

PREREQUISITE: Call fs_read before modifying — you need the checksum and line numbers.

OPERATIONS:
- create: Make a new file. Fails if file exists.
- update: Modify existing file using line-based targeting.

UPDATE ACTIONS (require "lines" and "action"):
- replace: Replace target lines with new content
- insert_before: Insert content before target line
- insert_after: Insert content after target line
- delete_lines: Remove target lines (no content needed)

SAFETY:
- Pass checksum from fs_read to prevent stale overwrites
- Use dryRun=true to preview changes before applying`,
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "Relative path to the file (from FS_ROOT)",
          },
          operation: {
            type: "string",
            enum: ["create", "update"],
            description: "create = new file, update = modify existing",
          },
          content: {
            type: "string",
            description: "Content to write (required for create, replace, insert_before, insert_after)",
          },
          lines: {
            type: "string",
            description: 'Target lines for update: "10" or "10-15"',
          },
          action: {
            type: "string",
            enum: ["replace", "insert_before", "insert_after", "delete_lines"],
            description: "What to do with targeted lines (required for update)",
          },
          checksum: {
            type: "string",
            description: "Expected checksum from fs_read (strongly recommended for updates)",
          },
          dryRun: {
            type: "boolean",
            description: "Preview changes without applying (default: false)",
          },
          createDirs: {
            type: "boolean",
            description: "Create parent directories if missing for create operation (default: true)",
          },
        },
        required: ["path", "operation"],
      },
    },
  },

  handler: async (args) => {
    const inputPath = args.path as string;
    const operation = args.operation as "create" | "update";
    const content = args.content as string | undefined;
    const linesSpec = args.lines as string | undefined;
    const action = args.action as
      | "replace"
      | "insert_before"
      | "insert_after"
      | "delete_lines"
      | undefined;
    const checksum = args.checksum as string | undefined;
    const dryRun = (args.dryRun as boolean) ?? false;
    const createDirs = (args.createDirs as boolean) ?? true;

    if (!inputPath) {
      return JSON.stringify({ success: false, error: "path is required" });
    }

    const resolved = resolveSafePath(inputPath);
    if (!resolved.ok) {
      return JSON.stringify({ success: false, error: resolved.error });
    }

    const { absolutePath } = resolved;

    // ── CREATE ─────────────────────────────────────────────────
    if (operation === "create") {
      if (content === undefined) {
        return JSON.stringify({
          success: false,
          error: "content is required for create operation",
        });
      }

      if (await fileExists(absolutePath)) {
        return JSON.stringify({
          success: false,
          path: inputPath,
          error: "File already exists",
          hint: 'Use operation="update" to modify an existing file. Read it first with fs_read.',
        });
      }

      const finalContent = ensureTrailingNewline(content);
      const diff = generateSimpleDiff("", finalContent, inputPath);

      if (dryRun) {
        return JSON.stringify({
          status: "preview",
          path: inputPath,
          operation: "create",
          diff,
          hint: "DRY RUN: Call again with dryRun=false to create the file.",
        });
      }

      if (createDirs) {
        await fs.mkdir(path.dirname(absolutePath), { recursive: true });
      }
      await fs.writeFile(absolutePath, finalContent, "utf8");
      const newChecksum = generateChecksum(finalContent);

      return JSON.stringify({
        status: "applied",
        path: inputPath,
        operation: "create",
        newChecksum,
        diff,
        hint: `File created. Checksum: ${newChecksum}`,
      });
    }

    // ── UPDATE ─────────────────────────────────────────────────
    if (operation === "update") {
      if (!action) {
        return JSON.stringify({
          success: false,
          error: 'action is required for update. Use "replace", "insert_before", "insert_after", or "delete_lines".',
        });
      }

      if (!linesSpec) {
        return JSON.stringify({
          success: false,
          error: 'lines is required for update. Get line numbers from fs_read.',
        });
      }

      if (action !== "delete_lines" && content === undefined) {
        return JSON.stringify({
          success: false,
          error: "content is required for replace/insert actions",
        });
      }

      if (!(await fileExists(absolutePath))) {
        return JSON.stringify({
          success: false,
          path: inputPath,
          error: "File not found",
          hint: 'Use operation="create" to create a new file.',
        });
      }

      if (!isTextFile(absolutePath)) {
        return JSON.stringify({
          success: false,
          path: inputPath,
          error: "Cannot modify binary files",
        });
      }

      const currentContent = await fs.readFile(absolutePath, "utf8");
      const currentChecksum = generateChecksum(currentContent);

      if (checksum && checksum !== currentChecksum) {
        return JSON.stringify({
          success: false,
          path: inputPath,
          error: `Checksum mismatch — file changed since last read`,
          expected: checksum,
          current: currentChecksum,
          hint: `Re-read the file with fs_read to get the current checksum (${currentChecksum}).`,
        });
      }

      const range = parseLineRange(linesSpec);
      if (!range) {
        return JSON.stringify({
          success: false,
          error: `Invalid line range: ${linesSpec}. Use "10" or "10-15".`,
        });
      }

      const totalLines = currentContent.split("\n").length;
      if (range.start > totalLines) {
        return JSON.stringify({
          success: false,
          error: `Line ${range.start} is beyond file end (file has ${totalLines} lines)`,
        });
      }

      const targetEnd = Math.min(range.end, totalLines);
      let newContent: string;
      let actionDesc: string;

      switch (action) {
        case "replace":
          newContent = replaceLines(currentContent, range.start, targetEnd, content!);
          actionDesc = "replaced";
          break;
        case "insert_before":
          newContent = insertBeforeLine(currentContent, range.start, content!);
          actionDesc = "inserted_before";
          break;
        case "insert_after":
          newContent = insertAfterLine(currentContent, targetEnd, content!);
          actionDesc = "inserted_after";
          break;
        case "delete_lines":
          newContent = deleteLines(currentContent, range.start, targetEnd);
          actionDesc = "deleted_lines";
          break;
        default:
          return JSON.stringify({ success: false, error: `Unknown action: ${action}` });
      }

      const finalContent = ensureTrailingNewline(newContent);
      const diff = generateSimpleDiff(currentContent, finalContent, inputPath);

      if (dryRun) {
        return JSON.stringify({
          status: "preview",
          path: inputPath,
          operation: "update",
          action: `would_${actionDesc}`,
          targetRange: { start: range.start, end: targetEnd },
          diff,
          hint: "DRY RUN: Call again with dryRun=false to apply changes.",
        });
      }

      await fs.writeFile(absolutePath, finalContent, "utf8");
      const newChecksum = generateChecksum(finalContent);

      return JSON.stringify({
        status: "applied",
        path: inputPath,
        operation: "update",
        action: actionDesc,
        targetRange: { start: range.start, end: targetEnd },
        newChecksum,
        diff,
        hint: `Updated: ${actionDesc} lines ${range.start}-${targetEnd}. New checksum: ${newChecksum}`,
      });
    }

    return JSON.stringify({
      success: false,
      error: `Unknown operation: ${operation}. Use "create" or "update".`,
    });
  },
};

export default fsWriteTool;
