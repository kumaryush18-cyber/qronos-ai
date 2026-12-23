import { describe, expect, it } from "vitest";
import { getQronosModel, normalizeModelIdentifier } from "./modelCatalogue";
import { getEffectiveModelPricing } from "./creditPricing";
import { PARTICLE_PROVIDER_SLUG } from "../shared/modelCatalogue";

describe("particle-free model catalogue entry", () => {
  it("registers Particle 1 as a free model with the Particle provider slug", () => {
    const model = getQronosModel("particle-free");
    expect(model?.displayName).toBe("Particle 1");
    expect(model?.providerSlug).toBe(PARTICLE_PROVIDER_SLUG);
    expect(model?.isFree).toBe(true);
    expect(model?.inputUsdPerMillion).toBe(0);
    expect(model?.outputUsdPerMillion).toBe(0);
    expect(model?.upstreamModelId).toBe("agentastic:particle");
  });

  it("normalizes common Particle aliases to particle-free", () => {
    expect(normalizeModelIdentifier("particle-1")).toBe("particle-free");
    expect(normalizeModelIdentifier("particle")).toBe("particle-free");
    expect(normalizeModelIdentifier("agentastic:particle")).toBe("particle-free");
    expect(normalizeModelIdentifier("agentastic:code-free")).toBe("particle-free");
  });

  it("prices Particle 1 at zero in both bundle and PAYG tiers", () => {
    expect(getEffectiveModelPricing("particle-free", "bundle").inputUsdPerMillion).toBe(0);
    expect(getEffectiveModelPricing("particle-free", "payg").outputUsdPerMillion).toBe(0);
  });
});
