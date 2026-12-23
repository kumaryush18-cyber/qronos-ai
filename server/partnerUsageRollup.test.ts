import { describe, expect, it } from "vitest";
import { normalizePartnerUsageRollup } from "./partnerUsageRollup";

describe("partner usage rollup normalization", () => {
  it("normalizes billing source aliases", () => {
    expect(normalizePartnerUsageRollup({
      partnerId: 1,
      day: "2026-12-23",
      modelId: "claude-sonnet-5.5",
      billingSource: "coding_plan",
    })?.billingSource).toBe("token_plan");
    expect(normalizePartnerUsageRollup({
      partnerId: 1,
      day: "2026-12-23",
      modelId: "claude-sonnet-5.5",
      billingSource: "bundle",
    })?.billingSource).toBe("payg");
  });

  it("defaults request count, day, and total tokens", () => {
    const row = normalizePartnerUsageRollup({
      partnerId: 1,
      modelId: "claude-haiku-5.5",
      billingSource: "payg",
      inputTokens: 100,
      outputTokens: 25,
    });
    expect(row).toMatchObject({
      partnerId: 1,
      modelId: "claude-haiku-5.5",
      billingSource: "payg",
      requestCount: 1,
      inputTokens: 100,
      outputTokens: 25,
      totalTokens: 125,
      apiKeyId: 0,
    });
    expect(row?.day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("clamps negative and invalid values safely", () => {
    const row = normalizePartnerUsageRollup({
      partnerId: 2,
      day: "2026-12-23",
      modelId: "  gpt-6-luna  ",
      billingSource: "payg",
      requestCount: -5,
      errorCount: -2,
      inputTokens: Number.NaN,
      outputTokens: 3.9,
      paygChargeNanos: -100,
      tokenPlanTokensDeducted: -1,
      paygEquivalentNanos: "50" as unknown as number,
    });
    expect(row).toMatchObject({
      partnerId: 2,
      modelId: "gpt-6-luna",
      requestCount: 0,
      errorCount: 0,
      inputTokens: 0,
      outputTokens: 3,
      totalTokens: 3,
      paygChargeNanos: 0,
      tokenPlanTokensDeducted: 0,
      paygEquivalentNanos: 50,
    });
  });

  it("rejects missing partner, model, billing source, or bad day", () => {
    expect(normalizePartnerUsageRollup({ partnerId: 0, modelId: "x", billingSource: "payg" })).toBeNull();
    expect(normalizePartnerUsageRollup({ partnerId: 1, modelId: "", billingSource: "payg" })).toBeNull();
    expect(normalizePartnerUsageRollup({ partnerId: 1, modelId: "x", billingSource: "bad" as never })).toBeNull();
    expect(normalizePartnerUsageRollup({ partnerId: 1, day: "23-12-2026", modelId: "x", billingSource: "payg" })).toBeNull();
  });
});
