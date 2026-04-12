export interface ModelOption {
  id: string;
  name: string;
  provider: string;
  contextK: number;   // context window in K tokens
  inputPerM: number;  // USD per million input tokens
  outputPerM: number; // USD per million output tokens
}

export const OPENROUTER_MODELS: ModelOption[] = [
  // OpenAI
  { id: "openai/gpt-4o-mini",                      name: "GPT-4o mini",              provider: "OpenAI",   contextK: 128,   inputPerM: 0.15,   outputPerM: 0.60  },
  { id: "openai/gpt-5-mini",                        name: "GPT-5 mini",               provider: "OpenAI",   contextK: 400,   inputPerM: 0.25,   outputPerM: 2.00  },
  { id: "openai/gpt-5.4-mini",                      name: "GPT-5.4 mini",             provider: "OpenAI",   contextK: 400,   inputPerM: 0.75,   outputPerM: 4.50  },
  { id: "openai/gpt-5.4",                           name: "GPT-5.4",                  provider: "OpenAI",   contextK: 1050,  inputPerM: 2.50,   outputPerM: 15.00 },
  { id: "openai/gpt-oss-120b",                      name: "GPT OSS 120B",             provider: "OpenAI",   contextK: 131,   inputPerM: 0.039,  outputPerM: 0.19  },
  // Google
  { id: "google/gemini-2.5-flash-lite",             name: "Gemini 2.5 Flash Lite",    provider: "Google",   contextK: 1050,  inputPerM: 0.10,   outputPerM: 0.40  },
  { id: "google/gemini-2.5-flash",                  name: "Gemini 2.5 Flash",         provider: "Google",   contextK: 1050,  inputPerM: 0.30,   outputPerM: 2.50  },
  { id: "google/gemini-3-flash-preview",            name: "Gemini 3 Flash (Preview)", provider: "Google",   contextK: 1050,  inputPerM: 0.50,   outputPerM: 3.00  },
  // Anthropic
  { id: "anthropic/claude-haiku-4-5",               name: "Claude Haiku 4.5",         provider: "Anthropic", contextK: 200, inputPerM: 1.00,   outputPerM: 5.00  },
  // xAI
  { id: "x-ai/grok-4.1-fast",                      name: "Grok 4.1 Fast",            provider: "xAI",      contextK: 2000,  inputPerM: 0.20,   outputPerM: 0.50  },
  // DeepSeek
  { id: "deepseek/deepseek-v3.2",                   name: "DeepSeek V3.2",            provider: "DeepSeek", contextK: 164,   inputPerM: 0.26,   outputPerM: 0.38  },
  // MiniMax
  { id: "minimax/minimax-m2.7",                     name: "MiniMax M2.7",             provider: "MiniMax",  contextK: 205,   inputPerM: 0.30,   outputPerM: 1.20  },
  // Moonshot
  { id: "moonshotai/kimi-k2.5",                     name: "Kimi K2.5",                provider: "Moonshot", contextK: 262,   inputPerM: 0.3827, outputPerM: 1.72  },
  // NVIDIA
  { id: "nvidia/nemotron-3-super-120b-a12b:free",   name: "Nemotron 3 Super 120B",    provider: "NVIDIA",   contextK: 262,   inputPerM: 0.00,   outputPerM: 0.00  },
  // Z-AI
  { id: "z-ai/glm-5",                               name: "GLM-5",                    provider: "Z-AI",     contextK: 80,    inputPerM: 0.72,   outputPerM: 2.30  },
];

export const DEFAULT_MODEL = "google/gemini-2.5-flash";

export const MODEL_PRICES: Record<string, { inputPerM: number; outputPerM: number }> = Object.fromEntries(
  OPENROUTER_MODELS.map((m) => [m.id, { inputPerM: m.inputPerM, outputPerM: m.outputPerM }]),
);

export const PROVIDERS = [...new Set(OPENROUTER_MODELS.map((m) => m.provider))];

export function formatPrice(perM: number): string {
  if (perM === 0) return "free";
  if (perM < 0.1) return `$${perM.toFixed(3)}`;
  return `$${perM.toFixed(2)}`;
}
