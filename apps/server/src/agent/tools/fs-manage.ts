import fs from "node:fs/promises";
import path from "node:path";
import type { BuiltinTool } from "./types";
import { resolveSafePath } from "./fs-lib";

async function pathExists(absPath: string): Promise<boolean> {
  try {
    await fs.access(absPath);
    return true;
  } catch {
    return false;
  }
}

const fsManageTool: BuiltinTool = {
  id: "fs_manage",
  displayName: "Manage Files",
  description: "Structural filesystem operations (delete, rename, move, copy, mkdir, stat) in FS_ROOT",
  category: "filesystem",

  definition: {
    type: "function",
    function: {
      name: "fs_manage",
      description: `Structural filesystem operations within the sandboxed filesystem (FS_ROOT).

OPERATIONS:
- delete: Remove a single file or empty directory (no recursive delete for safety)
- rename: Rename a file or directory
- move: Move file/directory to a new location
- copy: Duplicate file or directory
- mkdir: Create a directory (use recursive=true for nested paths)
- stat: Get file/directory metadata (size, modified, created)

DELETE IS PERMANENT — only single files or empty directories.`,
      parameters: {
        type: "object",
        properties: {
          operation: {
            type: "string",
            enum: ["delete", "rename", "move", "copy", "mkdir", "stat"],
            description: "Operation to perform",
          },
          path: {
            type: "string",
            description: "Source file or directory path (relative to FS_ROOT)",
          },
          target: {
            type: "string",
            description: "Destination path for rename/move/copy",
          },
          recursive: {
            type: "boolean",
            description: "For mkdir: create parents. For copy/move: include subdirs. Default: false",
          },
          force: {
            type: "boolean",
            description: "Overwrite target if it exists. Default: false",
          },
        },
        required: ["operation", "path"],
      },
    },
  },

  handler: async (args) => {
    const operation = args.operation as string;
    const inputPath = args.path as string;
    const inputTarget = args.target as string | undefined;
    const recursive = (args.recursive as boolean) ?? false;
    const force = (args.force as boolean) ?? false;

    const resolved = resolveSafePath(inputPath);
    if (!resolved.ok) {
      return JSON.stringify({ success: false, error: resolved.error });
    }
    const { absolutePath: absSource } = resolved;

    // Resolve target if provided
    let absTarget: string | undefined;
    if (inputTarget) {
      const resolvedTarget = resolveSafePath(inputTarget);
      if (!resolvedTarget.ok) {
        return JSON.stringify({ success: false, error: `Invalid target: ${resolvedTarget.error}` });
      }
      absTarget = resolvedTarget.absolutePath;
    }

    let stat: Awaited<ReturnType<typeof fs.stat>> | null = null;
    try {
      stat = await fs.stat(absSource);
    } catch {
      stat = null;
    }

    try {
      switch (operation) {
        // ── stat ────────────────────────────────────────────────
        case "stat": {
          if (!stat) {
            return JSON.stringify({
              success: false,
              path: inputPath,
              error: "Path does not exist",
            });
          }
          return JSON.stringify({
            success: true,
            operation: "stat",
            path: inputPath,
            stat: {
              size: stat.size,
              modified: stat.mtime.toISOString(),
              created: stat.birthtime.toISOString(),
              isDirectory: stat.isDirectory(),
            },
          });
        }

        // ── mkdir ───────────────────────────────────────────────
        case "mkdir": {
          if (await pathExists(absSource)) {
            if (!recursive) {
              return JSON.stringify({
                success: false,
                path: inputPath,
                error: "Directory already exists",
                hint: "Use recursive=true to ignore existing paths.",
              });
            }
            return JSON.stringify({
              success: true,
              operation: "mkdir",
              path: inputPath,
              hint: "Directory already exists (recursive=true treated as success).",
            });
          }
          await fs.mkdir(absSource, { recursive });
          return JSON.stringify({ success: true, operation: "mkdir", path: inputPath });
        }

        // ── delete ──────────────────────────────────────────────
        case "delete": {
          if (!stat) {
            return JSON.stringify({ success: false, path: inputPath, error: "Path does not exist" });
          }
          if (stat.isDirectory()) {
            const entries = await fs.readdir(absSource);
            if (entries.length > 0) {
              return JSON.stringify({
                success: false,
                path: inputPath,
                error: `Directory has ${entries.length} item(s) — cannot delete non-empty directory`,
                hint: "Delete all files inside first. Recursive delete is disabled for safety.",
              });
            }
          }
          await fs.rm(absSource, { recursive: false, force: false });
          return JSON.stringify({
            success: true,
            operation: "delete",
            path: inputPath,
            hint: stat.isDirectory() ? "Empty directory deleted." : "File deleted.",
          });
        }

        // ── rename / move / copy ────────────────────────────────
        case "rename":
        case "move":
        case "copy": {
          if (!absTarget || !inputTarget) {
            return JSON.stringify({
              success: false,
              error: `target is required for ${operation}`,
            });
          }

          if (!stat) {
            return JSON.stringify({ success: false, path: inputPath, error: "Source does not exist" });
          }

          if (stat.isDirectory() && (operation === "move" || operation === "copy") && !recursive) {
            return JSON.stringify({
              success: false,
              path: inputPath,
              error: "Directory operation requires recursive=true",
            });
          }

          // Handle existing target
          if (await pathExists(absTarget)) {
            if (!force) {
              return JSON.stringify({
                success: false,
                path: inputPath,
                target: inputTarget,
                error: "Target already exists",
                hint: "Use force=true to overwrite.",
              });
            }
            await fs.rm(absTarget, { recursive: true, force: true });
          }

          // Ensure target parent exists
          await fs.mkdir(path.dirname(absTarget), { recursive: true });

          if (operation === "copy") {
            await fs.cp(absSource, absTarget, {
              recursive: recursive || stat.isDirectory(),
              force,
            });
            return JSON.stringify({ success: true, operation: "copy", path: inputPath, target: inputTarget });
          }

          // rename / move
          try {
            await fs.rename(absSource, absTarget);
          } catch (e) {
            const err = e as NodeJS.ErrnoException;
            if (operation === "move" && err.code === "EXDEV") {
              // Cross-device move: copy + delete
              await fs.cp(absSource, absTarget, {
                recursive: recursive || stat.isDirectory(),
                force: true,
              });
              await fs.rm(absSource, { recursive: recursive || stat.isDirectory(), force: false });
            } else {
              throw e;
            }
          }

          return JSON.stringify({ success: true, operation, path: inputPath, target: inputTarget });
        }

        default:
          return JSON.stringify({
            success: false,
            error: `Unknown operation: ${operation}. Use: delete, rename, move, copy, mkdir, stat`,
          });
      }
    } catch (e) {
      const err = e as NodeJS.ErrnoException;
      return JSON.stringify({
        success: false,
        operation,
        path: inputPath,
        error: err.message,
        code: err.code,
      });
    }
  },
};

export default fsManageTool;
