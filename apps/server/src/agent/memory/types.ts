/** Token threshold for raw messages block — triggers observer compression */
export const RAW_MESSAGES_TOKEN_THRESHOLD = 30_000;

/** Token threshold for observations block — triggers reflector garbage collection */
export const OBSERVATIONS_TOKEN_THRESHOLD = 40_000;

/** Max tokens to keep in the raw messages block after compression */
export const KEEP_AFTER_COMPRESSION_TOKENS = 5_000;

/**
 * Cheap, fast model used for observer and reflector agents.
 * Separate from the main agent model to minimize cost.
 */
export const MEMORY_MODEL = "google/gemini-2.5-flash-lite";

/**
 * Per-session memory configuration.
 * All fields are optional — unset fields fall back to the module constants above.
 */
export interface MemoryConfig {
  /** Token threshold for raw messages before observer runs (default: 30_000) */
  rawThreshold?: number;
  /** Token threshold for observations before reflector runs (default: 40_000) */
  observationThreshold?: number;
  /** Max tokens to keep in raw block after compression (default: 5_000) */
  keepAfterCompression?: number;
}
