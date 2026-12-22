import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyPartnerRequestSignature } from "./partnerGateway";

function auth(requireSignature: boolean, signingSecret: string | null = "signing-secret") {
  return {
    partner: { id: 1, userId: 1, name: "Altare AI", status: "active", requireSignature },
    apiKey: { id: 1, keyPrefix: "qr_pt_test", lastUsedAt: null, createdAt: new Date() },
    allowedModels: ["claude-haiku-5.5"],
    billingKeyGroup: "payg",
    signingSecret,
  } as any;
}

function request(headers: Record<string, string>) {
  return { headers } as any;
}

describe("partner signature verification", () => {
  it("allows unsigned requests when the partner has not turned signature on", () => {
    expect(verifyPartnerRequestSignature(request({}), auth(false), "user_1")).toEqual({ ok: true });
  });

  it("accepts a valid HMAC signature", () => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac("sha256", "signing-secret").update(`${timestamp}.user_1`).digest("hex");
    expect(verifyPartnerRequestSignature(request({
      "x-partner-timestamp": timestamp,
      "x-partner-signature": signature,
    }), auth(true), "user_1")).toEqual({ ok: true });
  });

  it("rejects missing, wrong, and old signatures", () => {
    expect(verifyPartnerRequestSignature(request({}), auth(true), "user_1").ok).toBe(false);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const wrong = createHmac("sha256", "other-secret").update(`${timestamp}.user_1`).digest("hex");
    expect(verifyPartnerRequestSignature(request({
      "x-partner-timestamp": timestamp,
      "x-partner-signature": wrong,
    }), auth(true), "user_1").ok).toBe(false);
    const oldTimestamp = String(Math.floor(Date.now() / 1000) - 600);
    const oldSig = createHmac("sha256", "signing-secret").update(`${oldTimestamp}.user_1`).digest("hex");
    expect(verifyPartnerRequestSignature(request({
      "x-partner-timestamp": oldTimestamp,
      "x-partner-signature": oldSig,
    }), auth(true), "user_1").ok).toBe(false);
  });
});
