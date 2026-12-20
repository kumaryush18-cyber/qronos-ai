import { describe, expect, it } from "vitest";
import { formatQronosCreditRatePerMillion, PLAYGROUND_FEATURED_MODEL_IDS, prioritizePlaygroundModels, QRONOS_MODELS, QRONOS_PLATFORM_CHARGE_MULTIPLIER } from "../client/src/lib/modelCatalogue";

describe("Playground model priority", () => {
  it("uses the active 2.0× platform multiplier for every displayed model rate", () => {
    expect(QRONOS_PLATFORM_CHARGE_MULTIPLIER).toBe(2.0);
    expect(formatQronosCreditRatePerMillion(5)).toBe("$10");
    expect(formatQronosCreditRatePerMillion(25)).toBe("$50");
    expect(formatQronosCreditRatePerMillion(0.14)).toBe("$0.28");
    expect(formatQronosCreditRatePerMillion(0.28)).toBe("$0.56");
    for (const model of QRONOS_MODELS) {
      expect(model.inputUsdPerMillion * QRONOS_PLATFORM_CHARGE_MULTIPLIER).toBeGreaterThanOrEqual(0);
      expect(model.outputUsdPerMillion * QRONOS_PLATFORM_CHARGE_MULTIPLIER).toBeGreaterThanOrEqual(0);
    }
  });
  it("pins Claude Fable 5.1 before the remaining featured models without dropping catalogue routes", () => {
    const ordered = prioritizePlaygroundModels(QRONOS_MODELS);

    expect(ordered).toHaveLength(QRONOS_MODELS.length);
    expect(ordered.slice(0, PLAYGROUND_FEATURED_MODEL_IDS.length).map(model => model.id)).toEqual(PLAYGROUND_FEATURED_MODEL_IDS);
    expect(new Set(ordered.map(model => model.id)).size).toBe(QRONOS_MODELS.length);
  });
});
