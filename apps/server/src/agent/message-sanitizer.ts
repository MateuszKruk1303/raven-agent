import type OpenAI from "openai";

const MAX_CONTENT_LENGTH = 50_000;

function sanitizeString(s: string): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = s.replace(/\u0000/g, "").replace(/[\x01-\x08\x0b\x0c\x0e-\x1f]/g, "");
  if (cleaned.length > MAX_CONTENT_LENGTH) {
    return cleaned.slice(0, MAX_CONTENT_LENGTH) + "…[truncated for storage]";
  }
  return cleaned;
}

/**
 * Sanitize messages before storing in PostgreSQL JSONB.
 * Strips null bytes and truncates oversized string fields that could cause
 * "invalid byte sequence" or "value too long" errors.
 */
export function sanitizeMessagesForStorage(
  messages: OpenAI.ChatCompletionMessageParam[],
): OpenAI.ChatCompletionMessageParam[] {
  return messages.map((msg) => {
    if (typeof (msg as { content?: unknown }).content === "string") {
      return { ...msg, content: sanitizeString((msg as { content: string }).content) };
    }
    return msg;
  });
}
