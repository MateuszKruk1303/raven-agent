import OpenAI from "openai";
import { OPENROUTER_BASE_URL } from "../config.js";
import type { GenerateTextInput, GenerateTextResult, GenerateToolStepInput, GenerateToolStepResult } from "./types.js";
import { responseInputToMessages, extractToolCallsFromChoice, extractUsageFromCompletion } from "./parsers.js";

const DEFAULT_MODEL = "anthropic/claude-haiku-4-5-20251001";
const BASE_DELAY_MS = 1_500;
const MAX_DELAY_MS = 15_000;
const MAX_RETRY_ATTEMPTS = 3;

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

async function callWithRetry<T>(fn: () => Promise<T>): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= MAX_RETRY_ATTEMPTS; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (!isTransientLlmError(err) || attempt === MAX_RETRY_ATTEMPTS) throw err;
      const delay = retryDelayMs(attempt);
      await sleep(delay);
    }
  }
  throw lastErr;
}

let _client: OpenAI | null = null;
let _apiKey: string = "";

export function getClient(apiKey: string): OpenAI {
  if (!_client || _apiKey !== apiKey) {
    _client = new OpenAI({
      apiKey,
      baseURL: OPENROUTER_BASE_URL,
      defaultHeaders: { "HTTP-Referer": "http://localhost:3001", "X-Title": "raven-agent" },
    });
    _apiKey = apiKey;
  }
  return _client;
}

export async function generateText(apiKey: string, input: GenerateTextInput): Promise<GenerateTextResult> {
  const client = getClient(apiKey);
  const messages: OpenAI.ChatCompletionMessageParam[] = typeof input.input === "string"
    ? [{ role: "system" as const, content: input.instructions }, { role: "user" as const, content: input.input }]
    : responseInputToMessages(input.instructions, input.input);

  const response = await callWithRetry(() =>
    client.chat.completions.create({ model: input.model ?? DEFAULT_MODEL, messages })
  );

  return {
    text: response.choices[0]?.message.content ?? "",
    usage: extractUsageFromCompletion(response.usage),
  };
}

export async function generateToolStep(apiKey: string, input: GenerateToolStepInput): Promise<GenerateToolStepResult> {
  const client = getClient(apiKey);
  const messages = responseInputToMessages(input.instructions, input.input);
  const tools: OpenAI.ChatCompletionTool[] = input.tools.map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));

  const response = await callWithRetry(() =>
    client.chat.completions.create({
      model: input.model,
      messages,
      tools: tools.length > 0 ? tools : undefined,
      tool_choice: tools.length > 0 ? "auto" : undefined,
    })
  );

  const choice = response.choices[0]!;
  return {
    text: choice.message.content ?? "",
    toolCalls: extractToolCallsFromChoice(choice),
    usage: extractUsageFromCompletion(response.usage),
  };
}
