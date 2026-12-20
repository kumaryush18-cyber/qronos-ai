import { describe, expect, it } from "vitest";
import {
  DAILY_CHECKIN_CREDIT_NANOS,
  INTRODUCTORY_CREDIT_NANOS,
  NANODOLLARS_PER_DOLLAR,
  QRONOS_CREDIT_PRICING,
  QRONOS_PLATFORM_CHARGE_MULTIPLIER,
  calculateCreditChargeNanos,
  normalizedBillableMaxOutputTokens,
} from "./creditPricing";

describe("Qronos promotional credit pricing", () => {
  it("keeps introductory and daily rewards as exact non-floating dollar amounts", () => {
    expect(INTRODUCTORY_CREDIT_NANOS).toBe(0);
    expect(DAILY_CHECKIN_CREDIT_NANOS).toBe(0);
  });

  it("applies the 2.0× platform charge to model-specific input and output settlement in integer nanodollars", () => {
    expect(QRONOS_PLATFORM_CHARGE_MULTIPLIER).toBe(2.0);
    expect(calculateCreditChargeNanos("glm-5.3", 1_000, 500)).toBe(7_200_000);
    expect(calculateCreditChargeNanos("qwen3.8-max", 1_000, 500)).toBe(10_000_000);
    expect(calculateCreditChargeNanos("deepseek-v4.1-flash-latest", 1_000, 500)).toBe(560_000);
    expect(calculateCreditChargeNanos("deepseek-v4-pro", 1_000, 500)).toBe(560_000);
    expect(calculateCreditChargeNanos("glm-5.3", -10, 1.9)).toBe(8_800);
  });

  it("publishes final Qronos credit rates alongside their upstream sources", () => {
    expect(QRONOS_CREDIT_PRICING["glm-5.3"]).toMatchObject({ upstreamInputUsdPerMillion: 1.4, upstreamOutputUsdPerMillion: 4.4, inputUsdPerMillion: 2.8, outputUsdPerMillion: 8.8 });
    expect(QRONOS_CREDIT_PRICING["qwen3.8-max"]).toMatchObject({ upstreamInputUsdPerMillion: 2, upstreamOutputUsdPerMillion: 6, inputUsdPerMillion: 4, outputUsdPerMillion: 12 });
    expect(QRONOS_CREDIT_PRICING["deepseek-v4.1-flash-latest"]).toMatchObject({ upstreamInputUsdPerMillion: 0.14, upstreamOutputUsdPerMillion: 0.28, inputUsdPerMillion: 0.28, outputUsdPerMillion: 0.56 });
    expect(QRONOS_CREDIT_PRICING["deepseek-v4-pro"]).toMatchObject({ upstreamInputUsdPerMillion: 0.14, upstreamOutputUsdPerMillion: 0.28, inputUsdPerMillion: 0.28, outputUsdPerMillion: 0.56 });
    expect(QRONOS_CREDIT_PRICING["glm-5.3-flash"]).toMatchObject({ upstreamInputUsdPerMillion: 0.15, upstreamOutputUsdPerMillion: 0.3, inputUsdPerMillion: 0.3, outputUsdPerMillion: 0.6 });
    expect(QRONOS_CREDIT_PRICING["claude-fable-5.1"]).toMatchObject({ upstreamInputUsdPerMillion: 10, upstreamOutputUsdPerMillion: 50, inputUsdPerMillion: 20, outputUsdPerMillion: 100 });
    expect(QRONOS_CREDIT_PRICING["gpt-6-astra"]).toMatchObject({ upstreamInputUsdPerMillion: 15, upstreamOutputUsdPerMillion: 75, inputUsdPerMillion: 15, outputUsdPerMillion: 75 });
    expect(QRONOS_CREDIT_PRICING["claude-opus-5"]).toMatchObject({ upstreamInputUsdPerMillion: 15, upstreamOutputUsdPerMillion: 75, inputUsdPerMillion: 15, outputUsdPerMillion: 75 });
    expect(QRONOS_CREDIT_PRICING["claude-opus-5.5"]).toMatchObject({ upstreamInputUsdPerMillion: 15, upstreamOutputUsdPerMillion: 75, inputUsdPerMillion: 15, outputUsdPerMillion: 75 });
    expect(QRONOS_CREDIT_PRICING["claude-sonnet-5.5"]).toMatchObject({ upstreamInputUsdPerMillion: 3, upstreamOutputUsdPerMillion: 15, inputUsdPerMillion: 6, outputUsdPerMillion: 30 });
    expect(QRONOS_CREDIT_PRICING["claude-haiku-5.5"]).toMatchObject({ upstreamInputUsdPerMillion: 1, upstreamOutputUsdPerMillion: 5, inputUsdPerMillion: 2, outputUsdPerMillion: 10 });
  });

  it("applies administrator dynamic pricing overrides with exact real rates and 0% platform charge", async () => {
    const { setActivePricingOverrides, getEffectiveModelPricing, calculateCreditChargeNanos } = await import("./creditPricing");
    
    // Set custom rate: $3.50 input / 1M, $12.00 output / 1M (no multiplier)
    setActivePricingOverrides({
      "deepseek-v4.1-flash-latest": { inputUsdPerMillion: 3.5, outputUsdPerMillion: 12.0 },
    });

    const effective = getEffectiveModelPricing("deepseek-v4.1-flash-latest");
    expect(effective.isCustom).toBe(true);
    expect(effective.inputUsdPerMillion).toBe(3.5);
    expect(effective.outputUsdPerMillion).toBe(12.0);
    expect(effective.inputNanosPerToken).toBe(3_500);
    expect(effective.outputNanosPerToken).toBe(12_000);

    // Deduction: 1,000 input tokens * 3,500 nanos + 500 output tokens * 12,000 nanos
    // = 3,500,000 + 6,000,000 = 9,500,000 nanos
    const charge = calculateCreditChargeNanos("deepseek-v4.1-flash-latest", 1_000, 500);
    expect(charge).toBe(9_500_000);

    // Clean up
    setActivePricingOverrides({});
    const restored = getEffectiveModelPricing("deepseek-v4.1-flash-latest");
    expect(restored.isCustom).toBe(false);
  });

  it("reserves a requested positive safe maximum without imposing a local upper ceiling", () => {
    expect(normalizedBillableMaxOutputTokens()).toBe(1_024);
    expect(normalizedBillableMaxOutputTokens(2_000_000)).toBe(2_000_000);
    expect(normalizedBillableMaxOutputTokens(-1)).toBe(1_024);
    expect(normalizedBillableMaxOutputTokens(Number.MAX_SAFE_INTEGER + 1)).toBe(1_024);
  });
});
