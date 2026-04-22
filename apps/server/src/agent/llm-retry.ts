import type OpenAI from "openai";

const BASE_DELAY_MS = 1_500;
const MAX_DELAY_MS = 15_000;
export const LLM_MAX_RETRY_ATTEMPTS = 3;

const TRANSIENT_STATUS_CODES = new Set([408, 409, 425, 429, 500, 502, 503, 504]);
const TRANSIENT_ERROR_CODES = new Set([
  "ECONNABORTED", "ECONNREFUSED", "ECONNRESET",
  "EAI_AGAIN", "ENETDOWN", "ENETUNREACH", "ETIMEDOUT",
]);

export function isTransientLlmError(err: unknown): boolean {
  if (err instanceof Error && err.name === "AbortError") return false;
  const rec = typeof err === "object" && err !== null ? err as Record<string, unknown> : {};
  if (typeof rec.status === "number" && TRANSIENT_STATUS_CODES.has(rec.status)) return true;
  if (typeof rec.code === "string" && TRANSIENT_ERROR_CODES.has(rec.code)) return true;
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes("timeout") ||
    msg.includes("temporarily unavailable") ||
    msg.includes("connection reset") ||
    msg.includes("network") ||
    msg.includes("rate limit") ||
    msg.includes("overloaded") ||
    msg.includes("502") ||
    msg.includes("503") ||
    msg.includes("504")
  );
}

export function retryDelayMs(attempt: number): number {
  return Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** (attempt - 1));
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export async function callLlmWithRetry(
  fn: () => Promise<OpenAI.ChatCompletion>,
  onRetry?: (attempt: number, delayMs: number, err: unknown) => void,
): Promise<OpenAI.ChatCompletion> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= LLM_MAX_RETRY_ATTEMPTS; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (!isTransientLlmError(err) || attempt === LLM_MAX_RETRY_ATTEMPTS) throw err;
      const delay = retryDelayMs(attempt);
      onRetry?.(attempt, delay, err);
      await sleep(delay);
    }
  }
  throw lastErr;
}
