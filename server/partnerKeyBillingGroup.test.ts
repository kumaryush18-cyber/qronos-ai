import { describe, expect, it } from "vitest";
import { resolvePartnerKeyBillingGroup } from "./partners";

describe("partner key billing group resolution", () => {
  it("uses the key override when present", () => {
    expect(resolvePartnerKeyBillingGroup("payg", "token_plan")).toBe("token_plan");
    expect(resolvePartnerKeyBillingGroup("token_plan", "payg")).toBe("payg");
    expect(resolvePartnerKeyBillingGroup("payg", "coding_plan")).toBe("coding_plan");
  });

  it("inherits the partner default for legacy keys without an override", () => {
    expect(resolvePartnerKeyBillingGroup("payg", null)).toBe("payg");
    expect(resolvePartnerKeyBillingGroup("token_plan", undefined)).toBe("token_plan");
    expect(resolvePartnerKeyBillingGroup("coding_plan", "")).toBe("coding_plan");
  });

  it("falls back safely for invalid values", () => {
    expect(resolvePartnerKeyBillingGroup("token_plan", "invalid")).toBe("token_plan");
    expect(resolvePartnerKeyBillingGroup("payg", "invalid")).toBe("payg");
    expect(resolvePartnerKeyBillingGroup("invalid", null)).toBe("payg");
  });
});
