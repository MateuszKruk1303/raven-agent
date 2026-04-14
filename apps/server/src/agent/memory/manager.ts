import OpenAI from "openai";
import { runObserver } from "./observer.js";
import { runReflector } from "./reflector.js";
import { estimateMessagesTokens, estimateTokens } from "./token-counter.js";
import {
  KEEP_AFTER_COMPRESSION_TOKENS,
  MEMORY_MODEL,
  OBSERVATIONS_TOKEN_THRESHOLD,
  RAW_MESSAGES_TOKEN_THRESHOLD,
} from "./types.js";

type LogFn = (type: string, payload: Record<string, unknown>) => Promise<void>;

/**
 * MemoryManager implements the Observational Memory pattern:
 * - Observations block (top): compressed, distilled memory with emoji priorities
 * - Raw messages block (bottom): recent uncompressed messages
 *
 * When raw messages exceed RAW_MESSAGES_TOKEN_THRESHOLD, the observer agent
 * compresses them into the observations block. When observations exceed
 * OBSERVATIONS_TOKEN_THRESHOLD, the reflector agent garbage-collects them.
 */
export class MemoryManager {
  private systemMessage: OpenAI.ChatCompletionMessageParam;
  private rawMessages: OpenAI.ChatCompletionMessageParam[];
  private observations: string;

  constructor(
    systemMessage: OpenAI.ChatCompletionMessageParam,
    rawMessages: OpenAI.ChatCompletionMessageParam[],
    observations: string,
  ) {
    this.systemMessage = systemMessage;
    this.rawMessages = rawMessages;
    this.observations = observations;
  }

  /**
   * Build the messages array to pass to the LLM.
   * Injects observations into the system message so the model sees compressed memory
   * before the raw recent messages.
   */
  buildLlmMessages(): OpenAI.ChatCompletionMessageParam[] {
    let systemContent =
      typeof this.systemMessage.content === "string"
        ? this.systemMessage.content
        : "";

    if (this.observations) {
      systemContent +=
        `\n\n---\n## MEMORY (Compressed Observations)\n` +
        `The following are compressed observations from earlier in this conversation.\n` +
        `Priority: 🔴 critical · 🟡 important · 🟢 informational\n\n` +
        this.observations;
    }

    return [{ role: "system", content: systemContent }, ...this.rawMessages];
  }

  /** Append a message to the raw block */
  addMessage(msg: OpenAI.ChatCompletionMessageParam): void {
    this.rawMessages.push(msg);
  }

  /**
   * Check thresholds and run compression if needed.
   * Returns true if compression was performed.
   *
   * Should be called before each LLM invocation.
   */
  async maybeCompress(
    client: OpenAI,
    log: LogFn,
    model: string = MEMORY_MODEL,
  ): Promise<boolean> {
    const rawTokens = estimateMessagesTokens(this.rawMessages);

    if (rawTokens < RAW_MESSAGES_TOKEN_THRESHOLD) {
      return false;
    }

    const date = new Date().toISOString().slice(0, 10);

    await log("memory_compressing", {
      rawTokens,
      threshold: RAW_MESSAGES_TOKEN_THRESHOLD,
      messageCount: this.rawMessages.length,
    });

    // Observer: compress raw messages into observations
    this.observations = await runObserver(
      client,
      model,
      this.rawMessages,
      this.observations,
      date,
    );

    // Trim raw messages, keeping only the most recent window for continuity
    this.rawMessages = this.trimToRecentMessages(this.rawMessages);

    // Reflector: garbage-collect if observations block is also too large
    const obsTokens = estimateTokens(this.observations);
    if (obsTokens > OBSERVATIONS_TOKEN_THRESHOLD) {
      await log("memory_reflecting", {
        obsTokens,
        threshold: OBSERVATIONS_TOKEN_THRESHOLD,
      });
      this.observations = await runReflector(
        client,
        model,
        this.observations,
      );
    }

    await log("memory_compressed", {
      observationTokens: estimateTokens(this.observations),
      keptMessageCount: this.rawMessages.length,
    });

    return true;
  }

  /** Current token estimates for logging */
  getTokenCounts(): { raw: number; observations: number } {
    return {
      raw: estimateMessagesTokens(this.rawMessages),
      observations: estimateTokens(this.observations),
    };
  }

  /** Returns the persistent state to be saved to DB */
  getState(): {
    rawMessages: OpenAI.ChatCompletionMessageParam[];
    observations: string;
  } {
    return {
      rawMessages: this.rawMessages,
      observations: this.observations,
    };
  }

  /**
   * Trim the raw messages array to the most recent messages within the
   * KEEP_AFTER_COMPRESSION_TOKENS budget.
   *
   * Ensures we never start mid-tool-call (tool results without their call).
   */
  private trimToRecentMessages(
    messages: OpenAI.ChatCompletionMessageParam[],
  ): OpenAI.ChatCompletionMessageParam[] {
    if (messages.length === 0) return [];

    // Walk backwards accumulating tokens until we exceed the budget
    let tokenCount = 0;
    let cutIndex = messages.length;

    for (let i = messages.length - 1; i >= 0; i--) {
      const msgTokens = estimateMessagesTokens([messages[i]!]);
      if (tokenCount + msgTokens > KEEP_AFTER_COMPRESSION_TOKENS) break;
      tokenCount += msgTokens;
      cutIndex = i;
    }

    const kept = messages.slice(cutIndex);

    // Don't start with orphaned tool results — skip until a user or assistant message
    let safeStart = 0;
    while (safeStart < kept.length && kept[safeStart]?.role === "tool") {
      safeStart++;
    }

    return kept.slice(safeStart);
  }
}

/**
 * Factory: creates a MemoryManager from a session's persisted state.
 *
 * Handles both fresh sessions (no stored messages) and continuations.
 * Strips any system message from storedMessages — the system message is
 * managed separately and injected dynamically via buildLlmMessages().
 */
export function createMemoryManager(
  systemPromptContent: string,
  storedMessages: OpenAI.ChatCompletionMessageParam[] | null,
  observations: string,
  task: string,
): MemoryManager {
  const systemMessage: OpenAI.ChatCompletionMessageParam = {
    role: "system",
    content: systemPromptContent,
  };

  let rawMessages: OpenAI.ChatCompletionMessageParam[];

  if (storedMessages && storedMessages.length > 0) {
    // Strip system messages — they're managed separately.
    // Handles legacy sessions that stored the system message inside messagesJson.
    rawMessages = storedMessages.filter((m) => m.role !== "system");
  } else {
    // Fresh session: start with just the user task
    rawMessages = [{ role: "user", content: task }];
  }

  return new MemoryManager(systemMessage, rawMessages, observations);
}
