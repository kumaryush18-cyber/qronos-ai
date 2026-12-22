import { createHmac, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { findPartnerByApiKey, isPartnerKeySecret, type PartnerAuth } from "./partners";
import { partnerLimiter } from "./partnerLimiter";
import { setPartnerRequestContext } from "./partnerContext";
import { recordPartnerLimitRejection, recordPartnerQueueWaitMs } from "./observability";

export const PARTNER_USER_HEADER = "x-partner-user-id";
const END_USER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/;

export function extractGatewaySecret(req: Request): string | null {
  const auth = req.headers.authorization;
  if (typeof auth === "string" && auth.startsWith("Bearer ")) return auth.slice(7).trim();
  const key = req.headers["x-api-key"];
  const value = Array.isArray(key) ? key[0] : key;
  return typeof value === "string" ? value.trim() : null;
}

/**
 * Detect a valid partner API key before the general IP rate limiters run.
 * Invalid keys are not marked, so they still hit normal IP limits.
 */
export async function partnerKeyDetectionMiddleware(req: Request, _res: Response, next: NextFunction) {
  const token = extractGatewaySecret(req);
  if (!isPartnerKeySecret(token)) return next();
  try {
    const auth = await findPartnerByApiKey(token);
    if (auth) (req as any).partnerAuth = auth;
  } catch {
    // fall through to normal authentication/limiting
  }
  next();
}

export function parsePartnerEndUserId(req: Request): string | null {
  const raw = req.headers[PARTNER_USER_HEADER];
  const value = Array.isArray(raw) ? raw[0] : raw;
  const trimmed = typeof value === "string" ? value.trim() : "";
  return END_USER_PATTERN.test(trimmed) ? trimmed : null;
}

export function verifyPartnerRequestSignature(
  req: Request,
  auth: PartnerAuth,
  endUserId: string,
): { ok: true } | { ok: false; message: string } {
  if (!auth.partner.requireSignature) return { ok: true };
  if (!auth.signingSecret) return { ok: false, message: "Partner signing secret is not configured." };
  const rawTimestamp = req.headers["x-partner-timestamp"];
  const rawSignature = req.headers["x-partner-signature"];
  const timestampText = Array.isArray(rawTimestamp) ? rawTimestamp[0] : rawTimestamp;
  const signatureText = Array.isArray(rawSignature) ? rawSignature[0] : rawSignature;
  const timestamp = Number(timestampText);
  if (!timestampText || !Number.isInteger(timestamp)) {
    return { ok: false, message: "Send x-partner-timestamp in unix seconds." };
  }
  if (Math.abs(Math.floor(Date.now() / 1000) - timestamp) > 300) {
    return { ok: false, message: "Partner request timestamp is too old." };
  }
  if (typeof signatureText !== "string" || !/^[a-f0-9]{64}$/i.test(signatureText)) {
    return { ok: false, message: "Send a valid x-partner-signature." };
  }
  const expected = createHmac("sha256", auth.signingSecret).update(`${timestamp}.${endUserId}`).digest("hex");
  const a = Buffer.from(signatureText.toLowerCase(), "hex");
  const b = Buffer.from(expected, "hex");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, message: "Partner signature is invalid." };
  }
  return { ok: true };
}

export function partnerGatewayKey(auth: PartnerAuth): any {
  const billingKeyGroup = auth.billingKeyGroup;
  return {
    // Partner keys live in partner_api_keys, not api_keys. Keeping id undefined
    // makes optional apiKeyId columns stay null instead of violating a foreign key.
    id: undefined,
    userId: auth.partner.userId,
    keyPrefix: auth.apiKey.keyPrefix,
    keyHash: "",
    label: `Partner: ${auth.partner.name}`,
    keyGroup: billingKeyGroup,
    status: "active",
    expiresAt: null,
    spendLimitTokens: null,
    spendLimitNanos: null,
    lastUsedAt: auth.apiKey.lastUsedAt,
    revokedAt: null,
    createdAt: auth.apiKey.createdAt,
    updatedAt: auth.apiKey.createdAt,
  };
}

export function partnerLimitConfig(auth: PartnerAuth) {
  return {
    partnerId: auth.partner.id,
    requestsPerMinute: Number(auth.partner.requestsPerMinute),
    maxConcurrent: Number(auth.partner.maxConcurrent),
    perUserRequestsPerMinute: Number(auth.partner.perUserRequestsPerMinute),
    perUserMaxConcurrent: Number(auth.partner.perUserMaxConcurrent),
    queueMaxSize: Number(auth.partner.queueMaxSize),
    queueMaxWaitMs: Number(auth.partner.queueMaxWaitMs),
  };
}

export type PartnerAcquireResult =
  | { ok: true; release: () => void }
  | { ok: false; status: 429 | 503; code: string; message: string; retryAfterSeconds: number };

export async function acquirePartnerRequestSlot(
  res: Response,
  auth: PartnerAuth,
  endUserId: string,
): Promise<PartnerAcquireResult> {
  const result = await partnerLimiter.acquire(partnerLimitConfig(auth), endUserId);
  if (!result.ok) {
    recordPartnerLimitRejection();
    return result;
  }
  recordPartnerQueueWaitMs(result.waitedMs);
  setPartnerRequestContext({
    partnerId: auth.partner.id,
    partnerApiKeyId: auth.apiKey.id,
    partnerEndUserId: endUserId,
    partnerName: auth.partner.name,
    partnerBillingKeyGroup: auth.billingKeyGroup,
  });
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    result.release();
  };
  res.once("finish", release);
  res.once("close", release);
  return { ok: true, release };
}
