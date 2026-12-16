export enum ModelId {
  PRO = "gemini-3.1-pro-preview",
  FLASH_3_8 = "gemini-3.8-flash",
  FLASH_3_5 = "gemini-3.7-flash",
  FLASH = "gemini-3.8-flash",
  LITE = "gemini-3.1-flash-lite",
  IMAGE = "gemini-3.1-flash-image",
  VIDEO = "veo-3.1-lite-generate-preview",
  HYBRID = "hybrid"
}

export enum Provider {
  GOOGLE = "google",
  OPENAI = "openai",
  ANTHROPIC = "anthropic",
  XAI = "xai",
  GROQ = "groq",
  NVIDIA = "nvidia",
  OPENROUTER = "openrouter",
  TOGETHER = "together",
  CEREBRAS = "cerebras",
  DEEPSEEK = "deepseek",
  PERPLEXITY = "perplexity",
  MISTRAL = "mistral",
  OLLAMA = "ollama",
  HUGGINGFACE = "huggingface",
  GITHUB = "github",
  CUSTOM = "custom"
}

export interface ApiKey {
  name: string;
  key: string;
  id: string;
  provider: Provider;
  models?: string[];
  baseUrl?: string;
  expectedPrefix?: string;
}

export type ThinkingLevel =
  | "MINIMAL"
  | "LOW"
  | "MEDIUM"
  | "HIGH"
  | "none"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "extra_high";

