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
