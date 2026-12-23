import { sql } from "drizzle-orm";
import { getDb } from "./db";
import { partnerUsageDaily } from "../drizzle/schema";

export const PARTNER_USAGE_BILLING_SOURCES = ["payg", "token_plan"] as const;
export type PartnerUsageBillingSource = (typeof PARTNER_USAGE_BILLING_SOURCES)[number];

export type PartnerUsageRollupInput = {
  partnerId: number;
  day?: string;
  modelId: string;
  apiKeyId?: number | null;
  billingSource: PartnerUsageBillingSource | "coding_plan" | "bundle" | "tokens";
  requestCount?: number;
  errorCount?: number;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  paygChargeNanos?: number;
  tokenPlanTokensDeducted?: number;
  paygEquivalentNanos?: number;
};

export type NormalizedPartnerUsageRollup = {
  partnerId: number;
  day: string;
  modelId: string;
  apiKeyId: number;
  billingSource: PartnerUsageBillingSource;
  requestCount: number;
  errorCount: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  paygChargeNanos: number;
  tokenPlanTokensDeducted: number;
  paygEquivalentNanos: number;
};

function nonNegativeInt(value: unknown, fallback = 0): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.trunc(n)));
}

function normalizeBillingSource(raw: unknown): PartnerUsageBillingSource | null {
  const value = String(raw ?? "").trim().toLowerCase();
  if (value === "payg" || value === "bundle") return "payg";
  if (value === "token_plan" || value === "tokens" || value === "coding_plan") return "token_plan";
  return null;
}

export function normalizePartnerUsageRollup(input: PartnerUsageRollupInput): NormalizedPartnerUsageRollup | null {
  const partnerId = nonNegativeInt(input.partnerId);
  if (partnerId <= 0) return null;
  const modelId = typeof input.modelId === "string" ? input.modelId.trim().slice(0, 128) : "";
  if (!modelId) return null;
  const billingSource = normalizeBillingSource(input.billingSource);
  if (!billingSource) return null;
  const rawDay = typeof input.day === "string" && input.day.trim() ? input.day.trim() : new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(rawDay)) return null;
  const inputTokens = nonNegativeInt(input.inputTokens);
  const outputTokens = nonNegativeInt(input.outputTokens);
  const totalTokens = input.totalTokens === undefined
    ? inputTokens + outputTokens
    : nonNegativeInt(input.totalTokens);
  return {
    partnerId,
    day: rawDay,
    modelId,
    apiKeyId: nonNegativeInt(input.apiKeyId),
    billingSource,
    requestCount: input.requestCount === undefined ? 1 : nonNegativeInt(input.requestCount),
    errorCount: nonNegativeInt(input.errorCount),
    inputTokens,
    outputTokens,
    totalTokens,
    paygChargeNanos: nonNegativeInt(input.paygChargeNanos),
    tokenPlanTokensDeducted: nonNegativeInt(input.tokenPlanTokensDeducted),
    paygEquivalentNanos: nonNegativeInt(input.paygEquivalentNanos),
  };
}

/** Adds one request to the durable partner daily rollup. Safe to retry because values are additive increments. */
export async function recordPartnerUsageRollup(input: PartnerUsageRollupInput): Promise<boolean> {
  const row = normalizePartnerUsageRollup(input);
  if (!row) return false;
  const db = await getDb();
  if (!db) return false;
  try {
    await db
      .insert(partnerUsageDaily)
      .values(row)
      .onDuplicateKeyUpdate({
        set: {
          requestCount: sql`${partnerUsageDaily.requestCount} + ${row.requestCount}`,
          errorCount: sql`${partnerUsageDaily.errorCount} + ${row.errorCount}`,
          inputTokens: sql`${partnerUsageDaily.inputTokens} + ${row.inputTokens}`,
          outputTokens: sql`${partnerUsageDaily.outputTokens} + ${row.outputTokens}`,
          totalTokens: sql`${partnerUsageDaily.totalTokens} + ${row.totalTokens}`,
          paygChargeNanos: sql`${partnerUsageDaily.paygChargeNanos} + ${row.paygChargeNanos}`,
          tokenPlanTokensDeducted: sql`${partnerUsageDaily.tokenPlanTokensDeducted} + ${row.tokenPlanTokensDeducted}`,
          paygEquivalentNanos: sql`${partnerUsageDaily.paygEquivalentNanos} + ${row.paygEquivalentNanos}`,
          updatedAt: new Date(),
        },
      });
    return true;
  } catch (error) {
    console.warn("[partner-usage] rollup write failed:", error instanceof Error ? error.message : String(error));
    return false;
  }
}
