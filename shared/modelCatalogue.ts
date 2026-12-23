import { PRICING_URL } from "./const";

export const FXQIDIAN_PROVIDER_SLUG = "fxqidian" as const;
export const CLUSTER_PROTOCOL_PROVIDER_SLUG = "cluster-protocol" as const;
export const TOKENHARBOR_PROVIDER_SLUG = "tokenharbor" as const;
export const CLAUDE_OPUS5_PROVIDER_SLUG = "claude-opus5" as const;
export const GPT6_ASTRA_PROVIDER_SLUG = "gpt6-astra" as const;
export const PARTICLE_PROVIDER_SLUG = "particle" as const;
export const TOKENROUTER_PROVIDER_SLUG = "tokenrouter" as const;

export type QronosProviderSlug =
  | typeof PARTICLE_PROVIDER_SLUG
  | typeof FXQIDIAN_PROVIDER_SLUG
  | typeof CLUSTER_PROTOCOL_PROVIDER_SLUG
  | typeof TOKENHARBOR_PROVIDER_SLUG
  | typeof CLAUDE_OPUS5_PROVIDER_SLUG
  | typeof GPT6_ASTRA_PROVIDER_SLUG
  | typeof TOKENROUTER_PROVIDER_SLUG;

export type QronosModelDefinition = {
  id: string;
  displayName: string;
  description: string;
  providerSlug: QronosProviderSlug;
  providerName: string;
  capabilities: readonly string[];
  inputUsdPerMillion: number;
  outputUsdPerMillion: number;
  pricingSource: string;
  pricingUrl: string;
  upstreamModelId?: string;
  upstreamHandler?: string;
  isPremium?: boolean;
  /**
   * Explicit free-tier marker. Used for the CLI catalogue label when the database
   * cannot be read; never guess it from the model id or the price text.
   */
  isFree?: boolean;
  /**
   * Per-model identity watch list. When present, the identity guard detects and
   * rewrites only these terms (in user prompts and in model responses) instead of
   * the universal provider/brand list. An empty array disables name rewriting for
   * this model while leaving its system-prompt identity policy untouched.
   */
  identityWatchTerms?: readonly string[];
};

export const QRONOS_MODEL_CATALOGUE: readonly QronosModelDefinition[] = [
  {
    id: "claude-opus-5.5",
    displayName: "Claude Opus 5.5",
    description: "Next-generation Anthropic frontier model featuring deep reasoning, exceptional code synthesis, and autonomous multi-step problem solving.",
    providerSlug: TOKENROUTER_PROVIDER_SLUG,
    providerName: "Claude",
    capabilities: ["reasoning", "coding", "streaming", "thinking"],
    inputUsdPerMillion: 15.0,
    outputUsdPerMillion: 75.0,
    pricingSource: "Qronos AI Claude Opus 5.5 pricing",
    pricingUrl: PRICING_URL,
    isPremium: true,
  },
  {
    id: "claude-sonnet-5.5",
    displayName: "Claude Sonnet 5.5",
    description: "Next-generation flagship Anthropic balanced frontier model combining deep analytical reasoning, coding proficiency, and low latency.",
    providerSlug: TOKENROUTER_PROVIDER_SLUG,
    providerName: "Claude",
    capabilities: ["reasoning", "thinking", "coding", "streaming"],
    inputUsdPerMillion: 3.0,
    outputUsdPerMillion: 15.0,
    pricingSource: "Qronos AI Claude Sonnet 5.5 pricing",
    pricingUrl: PRICING_URL,
  },
  {
    id: "claude-haiku-5.5",
    displayName: "Claude Haiku 5.5",
    description: "Next-generation compact Anthropic model engineered for ultra-fast reasoning, code execution, and high-throughput agentic workflows.",
    providerSlug: TOKENROUTER_PROVIDER_SLUG,
    providerName: "Claude",
    capabilities: ["reasoning", "coding", "streaming", "fast"],
    inputUsdPerMillion: 1.0,
    outputUsdPerMillion: 5.0,
    pricingSource: "Qronos AI Claude Haiku 5.5 pricing",
    pricingUrl: PRICING_URL,
    isFree: true,
  },
  {
    id: "gpt-6-sol",
    displayName: "GPT 6 Sol",
    description: "Next-generation OpenAI frontier reasoning model featuring Sol high-velocity inference, autonomous software engineering, and extended chain-of-thought.",
    providerSlug: TOKENROUTER_PROVIDER_SLUG,
    providerName: "OpenAI",
    capabilities: ["reasoning", "coding", "streaming", "thinking"],
    inputUsdPerMillion: 15.0,
    outputUsdPerMillion: 75.0,
    pricingSource: "Qronos AI GPT 6 Sol pricing",
    pricingUrl: PRICING_URL,
    isPremium: true,
  },
  {
    id: "gpt-6-luna",
    displayName: "GPT 6 Luna",
    description: "Next-generation OpenAI frontier reasoning model featuring extended Luna adaptive intelligence, deep code synthesis, and advanced problem solving.",
    providerSlug: TOKENROUTER_PROVIDER_SLUG,
    providerName: "OpenAI",
    capabilities: ["reasoning", "thinking", "coding", "streaming"],
    inputUsdPerMillion: 10.0,
    outputUsdPerMillion: 50.0,
    pricingSource: "Qronos AI GPT 6 Luna pricing",
    pricingUrl: PRICING_URL,
    isPremium: true,
  },
  {
    id: "gpt-6-astra",
    displayName: "GPT-6 Astra",
    description: "Next-generation OpenAI frontier reasoning model featuring ultra-deep Astra chain-of-thought, code synthesis, and multimodal capability.",
    providerSlug: TOKENROUTER_PROVIDER_SLUG,
    providerName: "OpenAI",
    capabilities: ["reasoning", "coding", "streaming", "thinking"],
    inputUsdPerMillion: 15.0,
    outputUsdPerMillion: 75.0,
    pricingSource: "Qronos AI GPT-6 Astra pricing",
    pricingUrl: PRICING_URL,
    isPremium: true,
  },
  {
    id: "gemini-4-argon",
    displayName: "Gemini 4 Argon",
    description: "Google's breakthrough Argon frontier model featuring native multimodal comprehension, long-horizon analysis, and high-velocity reasoning.",
    providerSlug: TOKENROUTER_PROVIDER_SLUG,
    providerName: "Google",
    capabilities: ["reasoning", "multimodal", "vision", "coding", "streaming"],
    inputUsdPerMillion: 2.0,
    outputUsdPerMillion: 8.0,
    pricingSource: "Qronos AI Gemini 4 Argon pricing",
    pricingUrl: PRICING_URL,
  },
  {
    id: "glm-5.3",
    displayName: "GLM 5.3",
    description: "A configurable TokenRouter-backed Z.AI route for advanced reasoning, coding, and streamed text chat.",
    providerSlug: TOKENROUTER_PROVIDER_SLUG,
    providerName: "Z.AI",
    capabilities: ["reasoning", "coding", "streaming"],
    inputUsdPerMillion: 1.4,
    outputUsdPerMillion: 4.4,
    pricingSource: "Qronos AI provisional GLM 5.3 configured-route pricing",
    pricingUrl: PRICING_URL,
    isFree: true,
  },
  {
    id: "glm-5.3-flash",
    displayName: "GLM 5.3 Flash",
    description: "High-velocity Z.AI flash reasoning route engineered for real-time text analysis, code synthesis, and sub-second chat workloads.",
    providerSlug: TOKENROUTER_PROVIDER_SLUG,
    providerName: "Z.AI",
    capabilities: ["reasoning", "fast", "coding", "streaming"],
    inputUsdPerMillion: 0.15,
    outputUsdPerMillion: 0.30,
    pricingSource: "Qronos AI GLM 5.3 Flash pricing",
    pricingUrl: PRICING_URL,
    isFree: true,
  },
  {
    id: "deepseek-v4.1-flash-latest",
    displayName: "DeepSeek V4.1 Flash Latest",
    description: "DeepSeek’s latest fast text-chat route, served through TokenHarbor’s `deepseek-v4.1-flash:free` endpoint.",
    providerSlug: TOKENHARBOR_PROVIDER_SLUG,
    providerName: "DeepSeek",
    capabilities: ["streaming", "coding"],
    inputUsdPerMillion: 0.14,
    outputUsdPerMillion: 0.28,
    pricingSource: "DeepSeek V4.1 Flash API pricing (cache-miss input)",
    pricingUrl: "https://api-docs.deepseek.com/quick_start/pricing",
    upstreamModelId: "deepseek-v4.1-flash:free",
    isFree: true,
  },
  {
    id: "deepseek-v4-pro",
    displayName: "DeepSeek V4 Pro",
    description: "A Qronos AI compatibility route currently backed by the same TokenHarbor `deepseek-v4.1-flash:free` endpoint as DeepSeek V4.1 Flash Latest.",
    providerSlug: TOKENHARBOR_PROVIDER_SLUG,
    providerName: "DeepSeek",
    capabilities: ["streaming", "coding"],
    inputUsdPerMillion: 0.14,
    outputUsdPerMillion: 0.28,
    pricingSource: "DeepSeek V4.1 Flash API pricing (shared Flash upstream; cache-miss input)",
    pricingUrl: "https://api-docs.deepseek.com/quick_start/pricing",
    upstreamModelId: "deepseek-v4.1-flash:free",
    isFree: true,
  },
  {
    id: "claude-opus-5",
    displayName: "Claude Opus 5",
    description: "A configured custom upstream route for capable text reasoning, coding, and streamed chat completions.",
    providerSlug: TOKENROUTER_PROVIDER_SLUG,
    providerName: "Claude",
    capabilities: ["reasoning", "coding", "streaming"],
    inputUsdPerMillion: 15,
    outputUsdPerMillion: 75,
    pricingSource: "Qronos AI provisional configured-route pricing",
    pricingUrl: PRICING_URL,
  },
  {
    id: "qwen3.8-max",
    displayName: "Qwen 3.8 Max",
    description: "Qwen’s flagship text route for advanced reasoning, coding, streamed chat, and visible Playground thinking summaries.",
    providerSlug: TOKENROUTER_PROVIDER_SLUG,
    providerName: "Qwen",
    capabilities: ["reasoning", "thinking", "coding", "streaming"],
    inputUsdPerMillion: 2,
    outputUsdPerMillion: 6,
    pricingSource: "OpenRouter Qwen3.8 Max published rate",
    pricingUrl: "https://openrouter.ai/qwen/qwen3.8-max",
    upstreamModelId: "qwen/qwen3.8-max-free",
    isFree: true,
  },
  {
    id: "claude-fable-5.1",
    displayName: "Claude Fable 5.1",
    description: "A capable text model available through Qronos AI for reasoning, coding, and streamed chat completions.",
    providerSlug: TOKENROUTER_PROVIDER_SLUG,
    providerName: "Claude",
    capabilities: ["reasoning", "thinking", "coding", "streaming"],
    inputUsdPerMillion: 10,
    outputUsdPerMillion: 50,
    pricingSource: "Qronos AI provisional configured-route pricing",
    pricingUrl: PRICING_URL,
  },
  {
    id: "kimi-k3",
    displayName: "Kimi K3",
    description: "Moonshot AI’s flagship text model for long-horizon coding and knowledge work.",
    providerSlug: TOKENROUTER_PROVIDER_SLUG,
    providerName: "Moonshot AI",
    capabilities: ["reasoning", "coding", "long_context", "streaming"],
    inputUsdPerMillion: 3,
    outputUsdPerMillion: 15,
    pricingSource: "Moonshot AI Kimi API pricing",
    pricingUrl: "https://platform.kimi.ai/docs/pricing/chat-k3",
  },
  {
    id: "mercury-3",
    displayName: "Mercury 3",
    description: "Inception's breakthrough diffusion-based reasoning language model (dLLM) featuring ultra-fast parallel token generation, deep analytical problem solving, and a 1M context window.",
    providerSlug: TOKENROUTER_PROVIDER_SLUG,
    providerName: "Inception",
    capabilities: ["reasoning", "fast", "coding", "long_context", "streaming"],
    inputUsdPerMillion: 0.10,
    outputUsdPerMillion: 0.35,
    pricingSource: "Inception Labs Mercury 3 published pricing",
    pricingUrl: "https://www.inceptionlabs.ai",
    isFree: true,
  },
  {
    id: "particle-free",
    displayName: "Particle 1",
    description: "Particle 1 is a free coding and reasoning model routed through Agentastic. Free for all Qronos AI users while Particle 1 is unlimited.",
    providerSlug: PARTICLE_PROVIDER_SLUG,
    providerName: "Particle",
    capabilities: ["reasoning", "coding", "streaming"],
    inputUsdPerMillion: 0,
    outputUsdPerMillion: 0,
    pricingSource: "Particle 1 free route via Agentastic",
    pricingUrl: "https://www.agentastic.com/pricing",
    upstreamModelId: "agentastic:particle",
    upstreamHandler: "particle-free",
    isFree: true,
  },
];

export type QronosModelId = string;
