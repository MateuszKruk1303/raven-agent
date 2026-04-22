import fs from "node:fs/promises";
import path from "node:path";

import { env } from "@raven-agent/env/server";
import type { BuiltinTool } from "./types";

const CENTRALA_URL = "https://hub.ag3nts.org/verify";

/**
 * Detect file extension from MIME type or Base64 magic bytes.
 * Returns e.g. ".mp3", ".png", ".json", ".bin"
 */
function detectExtension(mimeType: string | undefined, b64: string): string {
  const mime = (mimeType ?? "").toLowerCase().split(";")[0]?.trim() ?? "";
  const mimeMap: Record<string, string> = {
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/png": ".png",
    "image/gif": ".gif",
    "image/webp": ".webp",
    "audio/mpeg": ".mp3",
    "audio/mp3": ".mp3",
    "audio/wav": ".wav",
    "audio/x-wav": ".wav",
    "audio/ogg": ".ogg",
    "audio/flac": ".flac",
    "application/json": ".json",
    "application/pdf": ".pdf",
    "text/plain": ".txt",
    "text/html": ".html",
  };
  if (mime && mimeMap[mime]) return mimeMap[mime]!;

  // Fallback: check Base64 magic bytes
  const header = b64.slice(0, 16);
  const buf = Buffer.from(header, "base64");
  const hex = buf.toString("hex").toLowerCase();
  if (hex.startsWith("ffd8ff")) return ".jpg";
  if (hex.startsWith("89504e47")) return ".png";
  if (hex.startsWith("47494638")) return ".gif";
  if (hex.startsWith("52494646")) return ".wav"; // RIFF
  if (hex.startsWith("494433") || hex.startsWith("fffb") || hex.startsWith("fff3")) return ".mp3";
  if (hex.startsWith("4f676753")) return ".ogg";
  if (hex.startsWith("664c6143")) return ".flac";
  if (hex.startsWith("25504446")) return ".pdf";
  if (hex.startsWith("7b") || hex.startsWith("5b")) return ".json"; // { or [

  return ".bin";
}

/**
 * Save Base64-encoded attachment to FS_ROOT and return its relative path.
 * Falls back gracefully if FS_ROOT is not configured.
 */
async function saveAttachment(
  b64: string,
  mimeType: string | undefined,
  taskName: string,
): Promise<{ saved: true; filePath: string; absPath: string } | { saved: false; reason: string }> {
  const fsRoot = env.FS_ROOT;
  if (!fsRoot) return { saved: false, reason: "FS_ROOT not configured" };

  const ext = detectExtension(mimeType, b64);
  const ts = Date.now();
  const filename = `centrala_${taskName}_${ts}${ext}`;
  const dir = path.resolve(fsRoot, "attachments");
  const absPath = path.join(dir, filename);

  try {
    await fs.mkdir(dir, { recursive: true });
    const buf = Buffer.from(b64, "base64");
    await fs.writeFile(absPath, buf);
    return { saved: true, filePath: `attachments/${filename}`, absPath };
  } catch (err) {
    return { saved: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

const centralaQueryTool: BuiltinTool = {
  id: "centrala_query",
  displayName: "Centrala Query",
  description:
    "Send any request to the Centrala API (hub.ag3nts.org/verify) — exploration, tool calls, or final answer submission",
  category: "network",
  definition: {
    type: "function",
    function: {
      name: "centrala_query",
      description:
        "Send any request to the Centrala API at hub.ag3nts.org/verify. " +
        "This is NOT only for final answer submission — use it for every interaction with the API: " +
        "querying databases, calling tools (e.g. {tool:'database',query:'show tables'}), " +
        "generating signatures, creating/updating orders, fetching help, resetting state, etc. " +
        "Provide the task name and the answer as a JSON-encoded value (string, number, array, or object). " +
        "The API returns {code, message} — code 0 means success, any other code is an error with a description in message.",
      parameters: {
        type: "object",
        properties: {
          task: {
            type: "string",
            description: 'Task identifier, e.g. "photos", "proxy", "mp3"',
          },
          answer: {
            type: "string",
            description:
              "The answer value serialized as JSON. Examples: " +
              '"Warsaw" → a JSON string (include the quotes), ' +
              "42 → a number, " +
              '["a","b"] → an array, ' +
              '{"url":"https://…"} → an object. ' +
              "Must be valid JSON.",
          },
        },
        required: ["task", "answer"],
      },
    },
  },
  handler: async (args) => {
    const task = args.task as string;
    const answerJson = args.answer as string;

    let answer: unknown;
    try {
      answer = JSON.parse(answerJson);
    } catch {
      return `Error: answer is not valid JSON: ${answerJson}`;
    }

    const payload = { apikey: env.CENTRALA_API_KEY, task, answer };

    let res: Response;
    try {
      res = await fetch(CENTRALA_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (err) {
      return `Network error: ${err instanceof Error ? err.message : String(err)}`;
    }

    const text = await res.text();

    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      // non-JSON response — return raw
    }

    if (parsed !== null && typeof parsed === "object") {
      const code = (parsed.code as number | undefined) ?? res.status;
      const message = (parsed.message as string | undefined) ?? "(no message)";

      // Handle binary attachment — save to FS_ROOT instead of dumping Base64 into context
      if (typeof parsed.attachment === "string" && parsed.attachment.length > 0) {
        const b64 = parsed.attachment;
        const mimeType = parsed.meta as string | undefined;
        const fileSizeBytes = (parsed.filesize as number | undefined) ?? Math.ceil(b64.length * 0.75);

        const saveResult = await saveAttachment(b64, mimeType, task);

        const lines = [
          `code: ${code}`,
          `message: ${message}`,
          `attachment: [BINARY — ${(fileSizeBytes / 1024).toFixed(1)} KB, type: ${mimeType ?? "unknown"}]`,
        ];

        if (saveResult.saved) {
          lines.push(`saved_to: ${saveResult.filePath}`);
          lines.push(
            `hint: File saved. Use image_analyze with path "${saveResult.absPath}" for images, ` +
            `or fs_read for text/JSON files. For audio files use an appropriate transcription tool.`,
          );
        } else {
          lines.push(`save_error: ${saveResult.reason}`);
          lines.push(`hint: FS_ROOT not available — configure FS_ROOT env var to enable attachment saving.`);
        }

        // Include transcription if present (small text, safe to include)
        if (typeof parsed.transcription === "string") {
          lines.push(`transcription: ${parsed.transcription}`);
        }

        return lines.join("\n");
      }

      // Text transcription — safe to include as-is
      if (typeof parsed.transcription === "string") {
        return [
          `code: ${code}`,
          `message: ${message}`,
          `transcription: ${parsed.transcription}`,
        ].join("\n");
      }

      if (code === 0) {
        return `SUCCESS (code 0): ${message}`;
      }

      // Generic non-attachment response — safe to return full JSON (no large blobs)
      const safe = { ...parsed };
      delete safe.attachment; // paranoia guard
      const body = JSON.stringify(safe, null, 2);
      const preview = body.length > 3000 ? body.slice(0, 3000) + "\n…[truncated]" : body;
      return `code: ${code}\nmessage: ${message}\n\n${preview}`;
    }

    // Fallback: raw text
    const preview = text.length > 2000 ? text.slice(0, 2000) + "\n…[truncated]" : text;
    return `HTTP ${res.status}\n\n${preview}`;
  },
};

export default centralaQueryTool;
