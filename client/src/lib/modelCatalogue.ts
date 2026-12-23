import { QRONOS_MODEL_CATALOGUE } from "@shared/modelCatalogue";

export type CatalogueModel = {
  id: string;
  name: string;
  provider: string;
  providerMark: string;
  tone: "lime" | "cyan" | "amber" | "violet" | "coral" | "sky";
  description: string;
  eyebrow: string;
  inputUsdPerMillion: number;
  outputUsdPerMillion: number;
  capabilities: string[];
  pricingSource: string;
  pricingUrl: string;
  isPremium?: boolean;
};

// Presentation-only data. Everything factual (name, description, prices,
// capabilities, premium flag) comes from shared/modelCatalogue.ts so the server
// and the web app can never drift apart again.
const PROVIDER_PRESENTATION: Record<string, { mark: string; tone: CatalogueModel["tone"] }> = {
  Claude: { mark: "AI", tone: "violet" },
  OpenAI: { mark: "O", tone: "sky" },
  Google: { mark: "G", tone: "cyan" },
  "Z.AI": { mark: "GLM", tone: "lime" },
  DeepSeek: { mark: "DS", tone: "sky" },
  Qwen: { mark: "Q", tone: "lime" },
  "Moonshot AI": { mark: "K", tone: "amber" },
  Inception: { mark: "M", tone: "coral" },
  Particle: { mark: "P1", tone: "cyan" },
};

const EYEBROW_BY_ID: Record<string, string> = {
  "claude-opus-5.5": "Anthropic frontier reasoning",
  "claude-sonnet-5.5": "Balanced frontier intelligence",
  "claude-haiku-5.5": "Ultra-fast compact reasoning",
  "gpt-6-sol": "Next-gen Sol frontier reasoning",
  "gpt-6-luna": "Next-gen Luna adaptive reasoning",
  "gpt-6-astra": "Next-gen Astra frontier reasoning",
  "gemini-4-argon": "Google Argon multimodal frontier",
  "glm-5.3": "Advanced Z.AI reasoning",
  "glm-5.3-flash": "Fast Z.AI flash reasoning",
  "deepseek-v4.1-flash-latest": "Latest fast text chat",
  "deepseek-v4-pro": "General text reasoning",
  "claude-opus-5": "Advanced reasoning",
  "qwen3.8-max": "Flagship Qwen reasoning",
  "claude-fable-5.1": "Advanced reasoning",
  "kimi-k3": "Moonshot flagship",
  "mercury-3": "Inception diffusion reasoning",
  "particle-free": "Particle 1 free coding",
};

const CAPABILITY_LABELS: Record<string, string> = {
  reasoning: "Reasoning",
  coding: "Coding",
  streaming: "Streaming",
  thinking: "Thinking",
  fast: "Fast",
  multimodal: "Multimodal",
  vision: "Vision",
  long_context: "Long context",
};

function capabilityLabel(capability: string) {
  return CAPABILITY_LABELS[capability] ?? capability;
}

export const QRONOS_MODELS: CatalogueModel[] = QRONOS_MODEL_CATALOGUE.map((entry) => {
  const presentation = PROVIDER_PRESENTATION[entry.providerName] ?? { mark: entry.providerName.charAt(0), tone: "sky" as const };
  return {
    id: entry.id,
    name: entry.displayName,
    provider: entry.providerName,
    providerMark: presentation.mark,
    tone: presentation.tone,
    description: entry.description,
    eyebrow: EYEBROW_BY_ID[entry.id] ?? entry.displayName,
    inputUsdPerMillion: entry.inputUsdPerMillion,
    outputUsdPerMillion: entry.outputUsdPerMillion,
    capabilities: entry.capabilities.map(capabilityLabel),
    pricingSource: entry.pricingSource,
    pricingUrl: entry.pricingUrl,
    ...("isPremium" in entry && entry.isPremium ? { isPremium: true } : {}),
  };
});

export const PLAYGROUND_FEATURED_MODEL_IDS = [
  "claude-opus-5.5",
  "claude-sonnet-5.5",
  "gpt-6-astra",
  "mercury-3",
  "gpt-6-luna",
  "gemini-4-argon",
  "claude-haiku-5.5",
  "glm-5.3",
  "qwen3.8-max",
  "claude-fable-5.1",
  "deepseek-v4-pro",
] as const;

export function prioritizePlaygroundModels<T extends { id: string }>(models: readonly T[]) {
  const featured = PLAYGROUND_FEATURED_MODEL_IDS.flatMap(id => models.filter(model => model.id === id));
  return [...featured, ...models.filter(model => !PLAYGROUND_FEATURED_MODEL_IDS.includes(model.id as (typeof PLAYGROUND_FEATURED_MODEL_IDS)[number]))];
}

export const formatUsdPerMillion = (value: number) => `$${value.toFixed(2)}`;
export const QRONOS_PLATFORM_CHARGE_MULTIPLIER = 2.0;

export const qronosCreditRatePerMillion = (upstreamRate: number, modelId?: string) => {
  if (
    modelId === "gpt-6-astra" ||
    modelId === "claude-opus-5" ||
    modelId === "claude-opus-5.5" ||
    modelId === "gpt-6-sol" ||
    modelId === "gpt-6-luna"
  ) {
    return upstreamRate;
  }
  return upstreamRate * QRONOS_PLATFORM_CHARGE_MULTIPLIER;
};

export const formatQronosCreditRatePerMillion = (upstreamRate: number, modelId?: string) =>
  `$${qronosCreditRatePerMillion(upstreamRate, modelId).toFixed(4).replace(/0+$/, "").replace(/\.$/, "")}`;
