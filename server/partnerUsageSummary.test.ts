import { describe, expect, it } from "vitest";
import { normalizePartnerUsageRange } from "./partners";

describe("partner usage range normalization", () => {
  it("supports named ranges", () => {
    expect(normalizePartnerUsageRange("7d", 30)).toMatchObject({ range: "7d", days: 7 });
    expect(normalizePartnerUsageRange("30d", 7)).toMatchObject({ range: "30d", days: 30 });
    expect(normalizePartnerUsageRange("90d", 30)).toMatchObject({ range: "90d", days: 90 });
    expect(normalizePartnerUsageRange("all", 30)).toEqual({ range: "all", days: 0, startDay: null });
  });

  it("keeps old days input working and clamps bad values", () => {
    expect(normalizePartnerUsageRange(undefined, 45)).toMatchObject({ days: 45 });
    expect(normalizePartnerUsageRange(undefined, 0)).toMatchObject({ days: 1 });
    expect(normalizePartnerUsageRange(undefined, -10)).toMatchObject({ days: 1 });
    expect(normalizePartnerUsageRange(undefined, 99999)).toMatchObject({ days: 3650 });
  });

  it("returns a UTC start day for bounded ranges", () => {
    expect(normalizePartnerUsageRange("7d").startDay).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});
