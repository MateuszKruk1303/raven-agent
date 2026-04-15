import { createWriteStream, mkdirSync, readdirSync, type WriteStream } from "node:fs";
import { join } from "node:path";

const LOGS_DIR = process.env.AGENT_LOGS_DIR
  ? process.env.AGENT_LOGS_DIR
  : join(process.cwd(), "logs", "sessions");

// Maximum total line width before hard-wrapping content
const WRAP_WIDTH = 120;
const INDENT = "    ";  // 4-space indent for content blocks

function ensureLogsDir(): void {
  mkdirSync(LOGS_DIR, { recursive: true });
}

/**
 * Hard-wrap `text` so no line exceeds (WRAP_WIDTH - indent.length) characters.
 * Preserves existing newlines in the source text.
 * Returns the indented, wrapped block (no trailing newline).
 */
function block(text: string, indent: string = INDENT): string {
  const maxWidth = WRAP_WIDTH - indent.length;
  const outputLines: string[] = [];

  for (const sourceLine of text.split("\n")) {
    if (sourceLine.length === 0) {
      outputLines.push(indent);
      continue;
    }
    let remaining = sourceLine;
    while (remaining.length > maxWidth) {
      outputLines.push(indent + remaining.slice(0, maxWidth));
      remaining = remaining.slice(maxWidth);
    }
    outputLines.push(indent + remaining);
  }

  return outputLines.join("\n");
}

function formatEntry(type: string, payload: Record<string, unknown>): string {
  const ts = new Date().toISOString();
  const tag = `[${type}]`;
  const parts: string[] = [];

  switch (type) {
    // ── Simple one-liners ────────────────────────────────────────────────────
    case "info": {
      const ctx = payload.context ? `[${String(payload.context)}] ` : "";
      parts.push(`${ts}  ${tag}  ${ctx}${String(payload.message ?? "")}`);
      break;
    }

    case "error": {
      const ctx = payload.context ? `[${String(payload.context)}] ` : "";
      parts.push(`${ts}  ${tag}  ${ctx}${String(payload.message ?? "")}`);
      break;
    }

    case "iteration": {
      parts.push(`${ts}  ${tag}  #${payload.i}/${payload.max}`);
      break;
    }

    case "token_usage": {
      const totalCost =
        typeof payload.totalCostUsd === "number"
          ? `  ∑cost=$${payload.totalCostUsd.toFixed(6)}`
          : "";
      const iterCost =
        typeof payload.iterCostUsd === "number"
          ? `  iter_cost=$${payload.iterCostUsd.toFixed(6)}`
          : "";
      parts.push(
        `${ts}  ${tag}  iter=${payload.iteration}` +
        `  in=${payload.inputTokens}  out=${payload.outputTokens}` +
        `  ∑in=${payload.totalInputTokens}  ∑out=${payload.totalOutputTokens}` +
        `${iterCost}${totalCost}`,
      );
      break;
    }

    case "awaiting_user_action": {
      parts.push(
        `${ts}  ${tag}  tool=${String(payload.toolName ?? "")}` +
        `  attempts=${payload.attemptsMade}  → waiting for user input`,
      );
      break;
    }

    case "context_snapshot": {
      const tok = payload.memoryTokens as { raw?: number; observations?: number } | undefined;
      const tokStr = tok
        ? `  tokens_raw=${tok.raw ?? 0}  tokens_obs=${tok.observations ?? 0}`
        : "";
      parts.push(
        `${ts}  ${tag}  iter=${payload.iteration}  messages=${payload.messageCount}${tokStr}`,
      );
      break;
    }

    case "memory_compressing": {
      parts.push(
        `${ts}  ${tag}  rawTokens=${payload.rawTokens}  threshold=${payload.threshold}` +
        `  messages=${payload.messageCount}`,
      );
      break;
    }

    case "memory_compressed": {
      parts.push(
        `${ts}  ${tag}  obsTokens=${payload.observationTokens}  keptMessages=${payload.keptMessageCount}`,
      );
      break;
    }

    case "memory_reflecting": {
      parts.push(
        `${ts}  ${tag}  obsTokens=${payload.obsTokens}  threshold=${payload.threshold}`,
      );
      break;
    }

    case "tool_retry": {
      parts.push(
        `${ts}  ${tag}  tool=${String(payload.name ?? "")}` +
        `  attempt=${payload.attempt}/${payload.maxAttempts}` +
        `  reason=${String(payload.reason ?? "")}  retryIn=${payload.retryInSeconds}s`,
      );
      parts.push(block(`error: ${String(payload.error ?? "")}`));
      parts.push("");
      break;
    }

    // ── Multi-line / content blocks ──────────────────────────────────────────
    case "tool_call": {
      parts.push(`${ts}  ${tag}  name=${String(payload.name ?? "")}`);
      const argsJson = JSON.stringify(payload.args ?? {}, null, 2);
      parts.push(`${INDENT}args:`);
      parts.push(block(argsJson, INDENT + "  "));
      parts.push("");
      break;
    }

    case "tool_result": {
      parts.push(`${ts}  ${tag}  name=${String(payload.name ?? "")}`);
      parts.push(`${INDENT}result:`);
      parts.push(block(String(payload.result ?? ""), INDENT + "  "));
      parts.push("");
      break;
    }

    case "llm_message": {
      parts.push(`${ts}  ${tag}  role=${String(payload.role ?? "")}`);
      const content = String(payload.content ?? "");
      parts.push(block(content));
      parts.push("");
      break;
    }

    case "response": {
      parts.push(`${ts}  ${tag}  (final response)`);
      parts.push(block(String(payload.message ?? "")));
      parts.push("");
      break;
    }

    case "system_prompt": {
      parts.push(`${ts}  ${tag}`);
      parts.push(block(String(payload.content ?? "")));
      parts.push("");
      break;
    }

    case "observations_updated": {
      parts.push(`${ts}  ${tag}  tokens=${payload.tokens ?? "?"}`);
      if (payload.content) {
        parts.push(block(String(payload.content)));
      }
      parts.push("");
      break;
    }

    case "user_message": {
      parts.push(`${ts}  ${tag}`);
      parts.push(block(String(payload.content ?? "")));
      parts.push("");
      break;
    }

    default: {
      parts.push(`${ts}  ${tag}`);
      parts.push(block(JSON.stringify(payload, null, 2)));
      parts.push("");
    }
  }

  return parts.join("\n") + "\n";
}

// ── File lookup ───────────────────────────────────────────────────────────────

/**
 * Finds the log file path for a given sessionId.
 * Filenames are `{YYYYMMDD}_{HHMMSS}_{shortId}.log` where shortId = sessionId.slice(0, 8).
 * Returns null if no matching file is found.
 */
export function findLogFile(sessionId: string): string | null {
  const shortId = sessionId.slice(0, 8);
  try {
    ensureLogsDir();
    const files = readdirSync(LOGS_DIR);
    const match = files.find((f) => f.endsWith(`${shortId}.log`));
    return match ? join(LOGS_DIR, match) : null;
  } catch {
    return null;
  }
}

// ── Public interface ──────────────────────────────────────────────────────────

export interface SessionLogger {
  write(type: string, payload: Record<string, unknown>): void;
  close(): Promise<void>;
  readonly logPath: string;
}

export function createSessionLogger(
  sessionId: string,
  meta?: { task?: string; model?: string; createdAt?: Date },
): SessionLogger {
  ensureLogsDir();

  // Derive filename from session creation time so every runAgent invocation
  // (initial run + all resumptions) appends to the same file.
  const origin = meta?.createdAt ?? new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const datePart =
    `${origin.getFullYear()}${pad(origin.getMonth() + 1)}${pad(origin.getDate())}`;
  const timePart =
    `${pad(origin.getHours())}${pad(origin.getMinutes())}${pad(origin.getSeconds())}`;
  const shortId = sessionId.slice(0, 8);
  const filename = `${datePart}_${timePart}_${shortId}.log`;
  const logPath = join(LOGS_DIR, filename);

  const stream: WriteStream = createWriteStream(logPath, { flags: "a", encoding: "utf8" });

  const now = new Date();
  const sep = "═".repeat(80);
  const thin = "─".repeat(80);

  const isResumption =
    meta?.createdAt ? now.getTime() - origin.getTime() > 5_000 : false;

  let header: string;
  if (isResumption) {
    header =
      `\n${thin}\n` +
      `RESUMED   : ${now.toISOString()}\n` +
      (meta?.model ? `Model     : ${meta.model}\n` : "") +
      `${thin}\n\n`;
  } else {
    header =
      `${sep}\n` +
      `Session   : ${sessionId}\n` +
      `Started   : ${now.toISOString()}\n` +
      (meta?.task  ? `Task      : ${meta.task}\n`  : "") +
      (meta?.model ? `Model     : ${meta.model}\n` : "") +
      `${sep}\n\n`;
  }

  stream.write(header);

  return {
    logPath,

    write(type: string, payload: Record<string, unknown>): void {
      stream.write(formatEntry(type, payload));
    },

    close(): Promise<void> {
      return new Promise((resolve) => {
        const footer = `\n${sep}\nSession ended : ${new Date().toISOString()}\n${sep}\n`;
        stream.end(footer, resolve);
      });
    },
  };
}
