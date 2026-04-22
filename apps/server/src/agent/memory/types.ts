export interface MemoryConfig {
  observationThresholdTokens: number;
  reflectionThresholdTokens: number;
  reflectionTargetTokens: number;
}

export const DEFAULT_MEMORY_CONFIG: MemoryConfig = {
  observationThresholdTokens: 800,
  reflectionThresholdTokens: 1500,
  reflectionTargetTokens: 800,
};
