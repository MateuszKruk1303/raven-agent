export interface ModelOption {
  id: string;
  name: string;
  provider: string;
  description?: string;
}

export const OPENROUTER_MODELS: ModelOption[] = [
  // Anthropic
  { id: "anthropic/claude-opus-4-6",       name: "Claude Opus 4.6",        provider: "Anthropic", description: "Most capable" },
  { id: "anthropic/claude-sonnet-4-6",     name: "Claude Sonnet 4.6",      provider: "Anthropic", description: "Balanced" },
  { id: "anthropic/claude-3-5-haiku",      name: "Claude 3.5 Haiku",       provider: "Anthropic", description: "Fast & cheap" },
  // OpenAI
  { id: "openai/gpt-4o",                   name: "GPT-4o",                 provider: "OpenAI" },
  { id: "openai/gpt-4o-mini",              name: "GPT-4o mini",            provider: "OpenAI", description: "Fast & cheap" },
  { id: "openai/o3-mini",                  name: "o3-mini",                provider: "OpenAI", description: "Reasoning" },
  // Google
  { id: "google/gemini-2.5-pro-preview",   name: "Gemini 2.5 Pro",         provider: "Google", description: "Long context" },
  { id: "google/gemini-2.0-flash-001",     name: "Gemini 2.0 Flash",       provider: "Google", description: "Fast" },
  // Meta
  { id: "meta-llama/llama-3.3-70b-instruct", name: "Llama 3.3 70B",       provider: "Meta", description: "Open source" },
  { id: "meta-llama/llama-4-maverick",     name: "Llama 4 Maverick",       provider: "Meta" },
  // Mistral
  { id: "mistralai/mistral-large",         name: "Mistral Large",          provider: "Mistral" },
  { id: "mistralai/mistral-small-3.2-24b-instruct", name: "Mistral Small 3.2", provider: "Mistral", description: "Fast" },
  // DeepSeek
  { id: "deepseek/deepseek-r1",            name: "DeepSeek R1",            provider: "DeepSeek", description: "Reasoning" },
  { id: "deepseek/deepseek-chat-v3-0324",  name: "DeepSeek V3",            provider: "DeepSeek" },
  // xAI
  { id: "x-ai/grok-3",                    name: "Grok 3",                 provider: "xAI" },
  { id: "x-ai/grok-3-mini",               name: "Grok 3 Mini",            provider: "xAI", description: "Fast" },
];

export const DEFAULT_MODEL = "anthropic/claude-sonnet-4-6";

export const PROVIDERS = [...new Set(OPENROUTER_MODELS.map((m) => m.provider))];
