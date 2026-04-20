import OpenAI from "openai";
import type { LangfuseParent } from "langfuse";
import { runObserver } from "./observer.js";
import { runReflector } from "./reflector.js";
import { estimateMessagesTokens, estimateTokens } from "./token-counter.js";
import {
  KEEP_AFTER_COMPRESSION_TOKENS,
  MEMORY_MODEL,
  OBSERVATIONS_TOKEN_THRESHOLD,
  RAW_MESSAGES_TOKEN_THRESHOLD,
  type MemoryConfig,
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
  /** Dynamic context injected between system prompt and memory (e.g. task plan) */
  private dynamicContext: string = "";
  /** Effective thresholds — defaults overridden by session MemoryConfig */
  private readonly rawThreshold: number;
  private readonly observationThreshold: number;
  private readonly keepAfterCompression: number;

  constructor(
    systemMessage: OpenAI.ChatCompletionMessageParam,
    rawMessages: OpenAI.ChatCompletionMessageParam[],
    observations: string,
    config?: MemoryConfig,
  ) {
    this.systemMessage = systemMessage;
    this.rawMessages = rawMessages;
    this.observations = observations;
    this.rawThreshold = config?.rawThreshold ?? RAW_MESSAGES_TOKEN_THRESHOLD;
    this.observationThreshold = config?.observationThreshold ?? OBSERVATIONS_TOKEN_THRESHOLD;
    this.keepAfterCompression = config?.keepAfterCompression ?? KEEP_AFTER_COMPRESSION_TOKENS;
  }

  /**
   * Set dynamic context shown between the base system prompt and memory observations.
   * Used to inject the current task plan on each iteration without modifying the base prompt.
   */
  setDynamicContext(context: string): void {
    this.dynamicContext = context;
  }

  /**
   * Build the messages array to pass to the LLM.
   * Order: base system prompt → dynamic context (task plan) → memory observations → raw messages
   */
  buildLlmMessages(): OpenAI.ChatCompletionMessageParam[] {
    let systemContent =
      typeof this.systemMessage.content === "string"
        ? this.systemMessage.content
        : "";

    if (this.dynamicContext) {
      systemContent += `\n\n---\n${this.dynamicContext}`;
    }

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
   * Returns { compressed, inputTokens, outputTokens } where token counts cover
   * all LLM calls made during compression (observer + optional reflector).
   *
   * Should be called before each LLM invocation.
   */
  async maybeCompress(
    client: OpenAI,
    log: LogFn,
    model: string = MEMORY_MODEL,
    langfuseParent?: LangfuseParent,
  ): Promise<{ compressed: boolean; inputTokens: number; outputTokens: number }> {
    const rawTokens = estimateMessagesTokens(this.rawMessages);

    if (rawTokens < this.rawThreshold) {
      return { compressed: false, inputTokens: 0, outputTokens: 0 };
    }

    const date = new Date().toISOString().slice(0, 10);
    let compressionInputTokens = 0;
    let compressionOutputTokens = 0;

    await log("memory_compressing", {
      rawTokens,
      threshold: this.rawThreshold,
      messageCount: this.rawMessages.length,
    });

    // Observer: compress raw messages into observations
    const observerResult = await runObserver(
      client,
      model,
      this.rawMessages,
      this.observations,
      date,
      langfuseParent,
    );
    this.observations = observerResult.observations;
    compressionInputTokens += observerResult.inputTokens;
    compressionOutputTokens += observerResult.outputTokens;

    // Trim raw messages, keeping only the most recent window for continuity
    this.rawMessages = this.trimToRecentMessages(this.rawMessages);

    // Reflector: garbage-collect if observations block is also too large
    const obsTokens = estimateTokens(this.observations);
    if (obsTokens > this.observationThreshold) {
      await log("memory_reflecting", {
        obsTokens,
        threshold: this.observationThreshold,
      });
      const reflectorResult = await runReflector(
        client,
        model,
        this.observations,
        langfuseParent,
      );
      this.observations = reflectorResult.observations;
      compressionInputTokens += reflectorResult.inputTokens;
      compressionOutputTokens += reflectorResult.outputTokens;
    }

    await log("memory_compressed", {
      observationTokens: estimateTokens(this.observations),
      keptMessageCount: this.rawMessages.length,
    });

    // Continuation hint — prevents agent confusion after history truncation
    this.rawMessages.push({
      role: "user",
      content:
        "[System: Earlier conversation was compressed into memory observations above. " +
        "Review the MEMORY block in the system prompt — it contains critical facts, task results, " +
        "discovered IDs, codes, and schemas from earlier steps. " +
        "The TASK PLAN in the system prompt is always current (live DB state) — check it to know where you are. " +
        "Continue the work from where you left off. Do not mention compression or memory mechanics.]",
    });

    return { compressed: true, inputTokens: compressionInputTokens, outputTokens: compressionOutputTokens };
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
      if (tokenCount + msgTokens > this.keepAfterCompression) break;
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
  config?: MemoryConfig,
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

  return new MemoryManager(systemMessage, rawMessages, observations, config);
}
