import { PRICING_URL } from "../shared/const";
import {
  FXQIDIAN_PROVIDER_SLUG,
  CLUSTER_PROTOCOL_PROVIDER_SLUG,
  TOKENHARBOR_PROVIDER_SLUG,
  CLAUDE_OPUS5_PROVIDER_SLUG,
  GPT6_ASTRA_PROVIDER_SLUG,
  PARTICLE_PROVIDER_SLUG,
  TOKENROUTER_PROVIDER_SLUG,
  QRONOS_MODEL_CATALOGUE,
  type QronosProviderSlug,
  type QronosModelDefinition,
} from "../shared/modelCatalogue";

export {
  FXQIDIAN_PROVIDER_SLUG,
  CLUSTER_PROTOCOL_PROVIDER_SLUG,
  TOKENHARBOR_PROVIDER_SLUG,
  CLAUDE_OPUS5_PROVIDER_SLUG,
  GPT6_ASTRA_PROVIDER_SLUG,
  PARTICLE_PROVIDER_SLUG,
  TOKENROUTER_PROVIDER_SLUG,
  QRONOS_MODEL_CATALOGUE,
  type QronosProviderSlug,
  type QronosModelDefinition,
};
export const QRONOS_DEFAULT_MODEL_IDS = QRONOS_MODEL_CATALOGUE.map(model => model.id);
export type QronosModelId = string;

export let QRONOS_MODEL_IDS: string[] = [...QRONOS_DEFAULT_MODEL_IDS];

export let dynamicModelCatalogue: QronosModelDefinition[] = QRONOS_MODEL_CATALOGUE.map(model => ({ ...model }));
const modelById = new Map<string, QronosModelDefinition>(dynamicModelCatalogue.map(model => [model.id, model]));

type CatalogueChangeListener = () => void;
const catalogueChangeListeners: CatalogueChangeListener[] = [];

export function onModelCatalogueChanged(listener: CatalogueChangeListener) {
  catalogueChangeListeners.push(listener);
}

function notifyCatalogueChanged() {
  QRONOS_MODEL_IDS = dynamicModelCatalogue.map(m => m.id);
  for (const listener of catalogueChangeListeners) {
    try {
      listener();
    } catch (e) {
      console.error("[ModelCatalogue] error in listener", e);
    }
  }
}

export function getDynamicModelCatalogue(): QronosModelDefinition[] {
  return dynamicModelCatalogue;
}

export function getDynamicModelIds(): string[] {
  return dynamicModelCatalogue.map(m => m.id);
}

export function isQronosModelId(model: string): model is QronosModelId {
  return modelById.has(model);
}

export function getQronosModel(model: string): QronosModelDefinition | undefined {
  return modelById.get(model);
}

export function getQronosProviderSlug(model: string): QronosProviderSlug | undefined {
  return modelById.get(model)?.providerSlug;
}

export function getQronosUpstreamModelId(model: string) {
  return modelById.get(model)?.upstreamModelId ?? modelById.get(model)?.id;
}

/**
 * Synchronizes an individual model row from the database into the runtime in-memory catalogue.
 */
export function syncModelFromDatabaseRecord(record: {
  modelId: string;
  displayName: string;
  description?: string | null;
  providerSlug: string;
  capabilities?: unknown;
}) {
  const existingDef = modelById.get(record.modelId);
  const caps = Array.isArray(record.capabilities) ? record.capabilities : existingDef?.capabilities ?? ["reasoning", "coding", "streaming"];

  const updatedDef: QronosModelDefinition = {
    id: record.modelId,
    displayName: record.displayName,
    description: record.description ?? existingDef?.description ?? "",
    providerSlug: (record.providerSlug as QronosProviderSlug) || existingDef?.providerSlug || TOKENROUTER_PROVIDER_SLUG,
    providerName: existingDef?.providerName ?? "Qronos AI",
    capabilities: caps,
    inputUsdPerMillion: existingDef?.inputUsdPerMillion ?? 0.5,
    outputUsdPerMillion: existingDef?.outputUsdPerMillion ?? 2.0,
    pricingSource: existingDef?.pricingSource ?? "Qronos AI pricing",
    pricingUrl: existingDef?.pricingUrl ?? PRICING_URL,
    upstreamModelId: existingDef?.upstreamModelId ?? (record.modelId === "deepseek-v4-pro" ? "deepseek-v4.1-flash:free" : record.modelId),
    upstreamHandler: existingDef?.upstreamHandler ?? (record.modelId === "deepseek-v4-pro" ? "deepseek-v4-pro" : undefined),
    isPremium: existingDef?.isPremium,
    isFree: existingDef?.isFree,
    identityWatchTerms: existingDef?.identityWatchTerms,
  };

  const idx = dynamicModelCatalogue.findIndex(m => m.id === record.modelId);
  if (idx !== -1) {
    dynamicModelCatalogue[idx] = updatedDef;
  } else {
    dynamicModelCatalogue.push(updatedDef);
  }
  modelById.set(record.modelId, updatedDef);
}

/**
 * Sets or clears a model's per-model identity watch list at runtime.
 * Pass null to restore the universal provider/brand list for that model.
 */
export function setIdentityWatchTerms(model: string, terms: readonly string[] | null): boolean {
  const existingDef = modelById.get(model);
  if (!existingDef) return false;
  const nextDef: QronosModelDefinition = terms === null
    ? (({ identityWatchTerms: _omitted, ...rest }) => rest)(existingDef)
    : { ...existingDef, identityWatchTerms: terms.map(term => String(term).trim()).filter(Boolean) };
  dynamicModelCatalogue[dynamicModelCatalogue.findIndex(entry => entry.id === model)] = nextDef;
  modelById.set(model, nextDef);
  notifyCatalogueChanged();
  return true;
}

/**
 * Normalizes user-supplied or client-SDK model names to a canonical QronosModelId.
 */
export function normalizeModelIdentifier(raw: string | unknown): string {
  if (typeof raw !== "string" || !raw.trim()) return "";
  const trimmed = raw.trim();
  if (modelById.has(trimmed)) return trimmed;

  const lower = trimmed.toLowerCase();
  if (modelById.has(lower)) return lower;

  // Normalized hyphenated version
  const dashed = lower.replace(/[\s_]+/g, "-");
  if (modelById.has(dashed)) return dashed;

  // Claude Sonnet 5.5
  if (dashed === "claude-sonnet-5.5" || dashed === "sonnet-5.5" || dashed === "claude-5.5-sonnet" || dashed === "claude-sonnet" || dashed === "sonnet" || dashed.startsWith("claude-3-5-sonnet") || dashed.startsWith("claude-3.5-sonnet") || dashed.startsWith("claude-3-7-sonnet") || dashed.startsWith("claude-3.7-sonnet") || dashed === "anthropic/claude-sonnet-5.5") {
    if (modelById.has("claude-sonnet-5.5")) return "claude-sonnet-5.5";
  }

  // Claude Haiku 5.5
  if (dashed === "claude-haiku-5.5" || dashed === "haiku-5.5" || dashed === "claude-5.5-haiku" || dashed === "claude-haiku" || dashed === "haiku" || dashed.startsWith("claude-3-5-haiku") || dashed.startsWith("claude-3.5-haiku") || dashed === "anthropic/claude-haiku-5.5") {
    if (modelById.has("claude-haiku-5.5")) return "claude-haiku-5.5";
  }

  // Gemini 4 Argon
  if (dashed === "gemini-4-argon" || dashed === "gemini-argon" || dashed === "argon" || dashed === "google/gemini-4-argon" || dashed.startsWith("gemini")) {
    if (modelById.has("gemini-4-argon")) return "gemini-4-argon";
  }

  // GPT-6 Luna
  if (dashed === "gpt-6-luna" || dashed === "gpt6-luna" || dashed === "luna" || dashed === "openai/gpt-6-luna") {
    if (modelById.has("gpt-6-luna")) return "gpt-6-luna";
  }

  // GLM 5.3 Flash
  if (dashed === "glm-5.3-flash" || dashed === "glm5.3-flash" || dashed === "glm53-flash" || dashed === "glm-flash" || dashed === "zhipu/glm-5.3-flash") {
    if (modelById.has("glm-5.3-flash")) return "glm-5.3-flash";
  }

  // GLM aliases
  if (dashed === "glm-5.3" || dashed === "glm5.3" || dashed === "glm-53" || dashed === "glm53" || dashed === "glm-5.3-turbo" || dashed === "glm-5.3-air" || dashed === "glm" || dashed === "glm-5" || dashed === "glm5") {
    if (modelById.has("glm-5.3")) return "glm-5.3";
  }

  // Claude Opus 5.5 aliases
  if (dashed === "claude-opus-5.5" || dashed === "claude-5.5-opus" || dashed === "opus-5.5" || dashed === "opus5.5" || dashed === "anthropic/claude-opus-5.5") {
    if (modelById.has("claude-opus-5.5")) return "claude-opus-5.5";
  }

  // Claude Opus aliases
  if (dashed.startsWith("claude-3-opus") || dashed === "claude-opus" || dashed === "opus") {
    if (modelById.has("claude-opus-5")) return "claude-opus-5";
  }

  // Claude Fable aliases
  if (dashed.startsWith("claude-fable") || dashed.startsWith("fable") || dashed === "claude-fable-5" || dashed === "claude-fable-5.1" || dashed === "fable-5" || dashed === "fable-5.1") {
    if (modelById.has("claude-fable-5.1")) return "claude-fable-5.1";
  }

  // GPT-6 Astra aliases
  if (dashed === "gpt-6" || dashed === "gpt6" || dashed === "gpt-6-astra" || dashed === "astra" || dashed === "openai/gpt-6-astra") {
    if (modelById.has("gpt-6-astra")) return "gpt-6-astra";
  }

  // GPT-6 Sol aliases
  if (dashed === "gpt-6-sol" || dashed === "gpt6-sol" || dashed === "gpt-6sol" || dashed === "sol" || dashed === "gpt-sol" || dashed === "openai/gpt-6-sol") {
    if (modelById.has("gpt-6-sol")) return "gpt-6-sol";
  }

  // DeepSeek V4.1 Flash Latest aliases
  if (dashed === "deepseek-v4.1-flash-latest" || dashed === "deepseek-v4.1-flash" || dashed === "deepseek-v4.1" || dashed === "deepseek-flash") {
    if (modelById.has("deepseek-v4.1-flash-latest")) return "deepseek-v4.1-flash-latest";
  }

  // DeepSeek aliases
  if (dashed === "deepseek" || dashed === "deepseek-v4" || dashed === "deepseek-v4-pro" || dashed === "deepseek-chat") {
    if (modelById.has("deepseek-v4-pro")) return "deepseek-v4-pro";
  }

  // Qwen aliases
  if (dashed === "qwen" || dashed === "qwen-3.8-max" || dashed === "qwen3.8-max") {
    if (modelById.has("qwen3.8-max")) return "qwen3.8-max";
  }

  // Particle 1 free route aliases
  if (
    dashed === "particle-free" ||
    dashed === "particle" ||
    dashed === "particle-1" ||
    dashed === "particle1" ||
    dashed === "particle 1" ||
    dashed === "particle-ai/particle-1" ||
    dashed === "agentastic:particle" ||
    dashed === "agentastic:code-free"
  ) {
    if (modelById.has("particle-free")) return "particle-free";
  }

  return trimmed;
}
