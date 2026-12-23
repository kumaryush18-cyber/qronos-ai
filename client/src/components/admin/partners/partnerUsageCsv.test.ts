import { describe, expect, it } from "vitest";
import { buildPartnerUsageCsv, formatUsdNanos } from "./partnerUsageCsv";

describe("partner usage CSV", () => {
  it("formats nanos as dollars", () => {
    expect(formatUsdNanos(10_088_610_880)).toBe("$10.0886");
    expect(formatUsdNanos(-1)).toBe("$0.0000");
  });

  it("builds CSV with summary, model, key, and daily sections", () => {
    const csv = buildPartnerUsageCsv({
      partnerName: "Altare AI",
      rangeLabel: "last 30 days",
      usage: {
        durable: true,
        wallet: { paygBalanceUsd: 50.0163, codingPlanTokens: 1_000_000 },
        totals: { requests: 2, totalTokens: 300, paygChargeNanos: 1_500_000_000, tokenPlanTokensUsed: 400, paygEquivalentNanos: 2_000_000_000, errors: 1 },
        byModel: [{ modelId: "claude-sonnet-5.5", requests: 2, totalTokens: 300, paygChargeNanos: 1_500_000_000, tokenPlanTokensUsed: 400, paygEquivalentNanos: 2_000_000_000, errors: 1 }],
        byKey: [{ label: "Altare PAYG", keyPrefix: "qr_pt_abc", billingSource: "payg", requests: 1, totalTokens: 100, paygChargeNanos: 1_500_000_000 }],
        daily: [{ day: "2026-12-23", requests: 1, totalTokens: 100, paygChargeNanos: 500_000_000 }],
      },
    });
    expect(csv).toContain("Partner usage report");
    expect(csv).toContain("Altare AI");
    expect(csv).toContain("By model");
    expect(csv).toContain("By API key");
    expect(csv).toContain("claude-sonnet-5.5");
    expect(csv).toContain("Altare PAYG");
    expect(csv).toContain("$1.5000");
    expect(csv).toContain("2026-12-23");
  });
});
