import { randomBytes } from "node:crypto";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { getDb, hashApiKey } from "./db";
import {
  creditAccounts,
  partnerAccounts,
  partnerApiKeys,
  partnerUsageDaily,
  usageEvents,
  users,
  type PartnerAccount,
  type PartnerApiKey,
} from "../drizzle/schema";
import { QRONOS_MODEL_CATALOGUE } from "./modelCatalogue";
import { decryptProviderRuntimeConfig, encryptProviderRuntimeConfig } from "./providerRuntimeConfigVault";

export const PARTNER_KEY_PREFIX = "qr_pt_";

export const PARTNER_DEFAULT_LIMITS = {
  requestsPerMinute: 6000,
  maxConcurrent: 200,
  perUserRequestsPerMinute: 60,
  perUserMaxConcurrent: 3,
  queueMaxSize: 500,
  queueMaxWaitMs: 10_000,
} as const;

export const PARTNER_BILLING_KEY_GROUPS = ["payg", "token_plan", "coding_plan"] as const;
export type PartnerBillingKeyGroup = (typeof PARTNER_BILLING_KEY_GROUPS)[number];

export type PartnerAccountView = {
  id: number;
  userId: number;
  name: string;
  email: string | null;
  userName: string | null;
  status: PartnerAccount["status"];
  billingKeyGroup: PartnerBillingKeyGroup;
  allowedModels: string[];
  requireSignature: boolean;
  hasSigningSecret: boolean;
  requestsPerMinute: number;
  maxConcurrent: number;
  perUserRequestsPerMinute: number;
  perUserMaxConcurrent: number;
  queueMaxSize: number;
  queueMaxWaitMs: number;
  notes: string | null;
  activeApiKeys: number;
  createdAt: Date;
  updatedAt: Date;
};

export type PartnerApiKeyView = {
  id: number;
  partnerId: number;
  label: string;
  keyPrefix: string;
  billingKeyGroup: PartnerBillingKeyGroup;
  billingKeyGroupOverride: PartnerBillingKeyGroup | null;
  status: PartnerApiKey["status"];
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
};

const MODEL_IDS = new Set(QRONOS_MODEL_CATALOGUE.map(model => model.id));

function clampInt(value: unknown, fallback: number, min: number, max: number) {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(number)));
}

export function normalizePartnerAllowedModels(input: unknown): string[] {
  const source = Array.isArray(input) ? input : [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of source) {
    const id = typeof item === "string" ? item.trim() : "";
    if (!id || !MODEL_IDS.has(id) || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
}

function parseAllowedModels(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    return normalizePartnerAllowedModels(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function defaultPartnerAllowedModels() {
  return QRONOS_MODEL_CATALOGUE.map(model => model.id);
}

function normalizeBillingKeyGroup(raw: unknown): PartnerBillingKeyGroup {
  return (PARTNER_BILLING_KEY_GROUPS as readonly string[]).includes(String(raw))
    ? (String(raw) as PartnerBillingKeyGroup)
    : "payg";
}

function parseBillingKeyGroupExplicit(raw: unknown): PartnerBillingKeyGroup | null {
  const value = String(raw ?? "").trim();
  return (PARTNER_BILLING_KEY_GROUPS as readonly string[]).includes(value)
    ? (value as PartnerBillingKeyGroup)
    : null;
}

/** Resolve a partner key's billing group. New keys can override the partner default; legacy keys inherit it. */
export function resolvePartnerKeyBillingGroup(
  partnerDefault: unknown,
  keyOverride: unknown,
): PartnerBillingKeyGroup {
  return parseBillingKeyGroupExplicit(keyOverride) ?? normalizeBillingKeyGroup(partnerDefault);
}

function toPartnerView(
  row: PartnerAccount,
  user?: { email?: string | null; name?: string | null } | null,
  activeApiKeys = 0,
): PartnerAccountView {
  return {
    id: row.id,
    userId: row.userId,
    name: row.name,
    email: user?.email ?? null,
    userName: user?.name ?? null,
    status: row.status,
    billingKeyGroup: normalizeBillingKeyGroup(row.billingKeyGroup),
    allowedModels: parseAllowedModels(row.allowedModels),
    requireSignature: Boolean((row as any).requireSignature),
    hasSigningSecret: Boolean(row.signingSecretEncrypted),
    requestsPerMinute: Number(row.requestsPerMinute),
    maxConcurrent: Number(row.maxConcurrent),
    perUserRequestsPerMinute: Number(row.perUserRequestsPerMinute),
    perUserMaxConcurrent: Number(row.perUserMaxConcurrent),
    queueMaxSize: Number(row.queueMaxSize),
    queueMaxWaitMs: Number(row.queueMaxWaitMs),
    notes: row.notes,
    activeApiKeys,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

// Partner auth cache. It is cleared whenever an admin changes a partner or key.
const partnerAuthCache = new Map<string, { expiresAt: number; value: PartnerAuth | null }>();
const PARTNER_AUTH_TTL_MS = 30_000;
const PARTNER_AUTH_NEGATIVE_TTL_MS = 10_000;
const partnerKeyTouchCache = new Map<number, number>();
const PARTNER_KEY_TOUCH_INTERVAL_MS = 60_000;

export function clearPartnerAuthCache() {
  partnerAuthCache.clear();
}

export type PartnerAuth = {
  partner: PartnerAccount;
  apiKey: PartnerApiKey;

  allowedModels: string[];
  billingKeyGroup: PartnerBillingKeyGroup;
  signingSecret: string | null;
};

export function isPartnerKeySecret(secret: string | null | undefined): secret is string {
  return Boolean(secret && secret.trim().startsWith(PARTNER_KEY_PREFIX));
}

export async function findPartnerByApiKey(secret: string): Promise<PartnerAuth | null> {
  if (!isPartnerKeySecret(secret)) return null;
  const normalized = secret.trim();
  const cached = partnerAuthCache.get(normalized);
  if (cached && Date.now() < cached.expiresAt) return cached.value;

  const db = await getDb();
  if (!db) return null;
  const keyHash = hashApiKey(normalized);
  const rows = await db
    .select({ apiKey: partnerApiKeys, partner: partnerAccounts })
    .from(partnerApiKeys)
    .innerJoin(partnerAccounts, eq(partnerApiKeys.partnerId, partnerAccounts.id))
    .where(and(eq(partnerApiKeys.keyHash, keyHash), eq(partnerApiKeys.status, "active")))
    .limit(1);

  const row = rows[0];
  let signingSecret: string | null = null;
  if (row?.partner.signingSecretEncrypted) {
    try {
      const encrypted = JSON.parse(row.partner.signingSecretEncrypted) as { ciphertext: string; iv: string; authTag: string };
      const decrypted = decryptProviderRuntimeConfig(encrypted) as { secret?: unknown };
      if (typeof decrypted?.secret === "string" && decrypted.secret) signingSecret = decrypted.secret;
    } catch {
      signingSecret = null;
    }
  }
  const value = row && row.partner.status === "active"
    ? {
        partner: row.partner,
        apiKey: row.apiKey,
        allowedModels: parseAllowedModels(row.partner.allowedModels),
        billingKeyGroup: resolvePartnerKeyBillingGroup(row.partner.billingKeyGroup, row.apiKey.billingKeyGroup),
        signingSecret,
      }
    : null;

  if (partnerAuthCache.size > 2_000) partnerAuthCache.clear();
  partnerAuthCache.set(normalized, {
    expiresAt: Date.now() + (value ? PARTNER_AUTH_TTL_MS : PARTNER_AUTH_NEGATIVE_TTL_MS),
    value,
  });

  if (value) {
    const now = Date.now();
    const last = partnerKeyTouchCache.get(value.apiKey.id) ?? 0;
    if (now - last >= PARTNER_KEY_TOUCH_INTERVAL_MS) {
      partnerKeyTouchCache.set(value.apiKey.id, now);
      void db
        .update(partnerApiKeys)
        .set({ lastUsedAt: new Date() })
        .where(eq(partnerApiKeys.id, value.apiKey.id))
        .catch(() => undefined);
    }
  }
  return value;
}

export async function listPartnerAccounts(): Promise<PartnerAccountView[]> {
  const db = await getDb();
  if (!db) return [];
  const rows = await db
    .select({ partner: partnerAccounts, email: users.email, userName: users.name })
    .from(partnerAccounts)
    .leftJoin(users, eq(partnerAccounts.userId, users.id))
    .orderBy(desc(partnerAccounts.createdAt));
  const [keyCounts] = await Promise.all([
    db
      .select({ partnerId: partnerApiKeys.partnerId, count: sql<number>`count(*)` })
      .from(partnerApiKeys)
      .where(eq(partnerApiKeys.status, "active"))
      .groupBy(partnerApiKeys.partnerId),
  ]);
  const countMap = new Map((keyCounts as Array<{ partnerId: number; count: number | string }>).map(row => [row.partnerId, Number(row.count)]));
  return rows.map(row => toPartnerView(row.partner, { email: row.email, name: row.userName }, countMap.get(row.partner.id) ?? 0));
}

export async function createPartnerAccount(input: {
  email: string;
  name: string;
  billingKeyGroup?: string;
  allowedModels?: string[];
  requestsPerMinute?: number;
  maxConcurrent?: number;
  perUserRequestsPerMinute?: number;
  perUserMaxConcurrent?: number;
  queueMaxSize?: number;
  queueMaxWaitMs?: number;
  notes?: string | null;
}): Promise<{ ok: true; partner: PartnerAccountView } | { ok: false; code: string; message: string }> {
  const db = await getDb();
  if (!db) return { ok: false, code: "db_unavailable", message: "Database is unavailable." };
  const email = input.email.trim().toLowerCase();
  if (!email) return { ok: false, code: "invalid_email", message: "Email is required." };
  const userRows = await db
    .select({ id: users.id, email: users.email, name: users.name })
    .from(users)
    .where(sql`lower(${users.email}) = ${email}`)
    .limit(1);
  const user = userRows[0];
  if (!user) return { ok: false, code: "user_not_found", message: "No Qronos account exists with that email." };
  const existing = await db
    .select({ id: partnerAccounts.id })
    .from(partnerAccounts)
    .where(eq(partnerAccounts.userId, user.id))
    .limit(1);
  if (existing[0]) {
    return { ok: false, code: "already_partner", message: "This Qronos account is already a partner account." };
  }
  const allowedModels = input.allowedModels === undefined
    ? defaultPartnerAllowedModels()
    : normalizePartnerAllowedModels(input.allowedModels);
  const limits = PARTNER_DEFAULT_LIMITS;
  const [result] = await db.insert(partnerAccounts).values({
    userId: user.id,
    name: input.name.trim() || user.name || "Partner",
    status: "active",
    billingKeyGroup: normalizeBillingKeyGroup(input.billingKeyGroup),
    allowedModels: JSON.stringify(allowedModels),
    requestsPerMinute: clampInt(input.requestsPerMinute, limits.requestsPerMinute, 1, 100_000),
    maxConcurrent: clampInt(input.maxConcurrent, limits.maxConcurrent, 1, 100_000),
    perUserRequestsPerMinute: clampInt(input.perUserRequestsPerMinute, limits.perUserRequestsPerMinute, 1, 100_000),
    perUserMaxConcurrent: clampInt(input.perUserMaxConcurrent, limits.perUserMaxConcurrent, 1, 100_000),
    queueMaxSize: clampInt(input.queueMaxSize, limits.queueMaxSize, 0, 100_000),
    queueMaxWaitMs: clampInt(input.queueMaxWaitMs, limits.queueMaxWaitMs, 0, 300_000),
    notes: input.notes?.trim() || null,
  });
  clearPartnerAuthCache();
  const insertedId = Number((result as any)?.insertId ?? 0);
  const rows = insertedId > 0
    ? await db.select().from(partnerAccounts).where(eq(partnerAccounts.id, insertedId)).limit(1)
    : [];
  const partner = rows[0];
  if (!partner) return { ok: false, code: "create_failed", message: "Partner account was not created." };
  return { ok: true, partner: toPartnerView(partner, { email: user.email, name: user.name }, 0) };
}

export async function updatePartnerAccount(input: {
  partnerId: number;
  name?: string;
  status?: PartnerAccount["status"];
  billingKeyGroup?: string;
  allowedModels?: string[];
  requestsPerMinute?: number;
  maxConcurrent?: number;
  perUserRequestsPerMinute?: number;
  perUserMaxConcurrent?: number;
  queueMaxSize?: number;
  queueMaxWaitMs?: number;
  notes?: string | null;
}): Promise<PartnerAccountView | null> {
  const db = await getDb();
  if (!db) return null;
  const existingRows = await db.select().from(partnerAccounts).where(eq(partnerAccounts.id, input.partnerId)).limit(1);
  const existing = existingRows[0];
  if (!existing) return null;
  const patch: Partial<typeof partnerAccounts.$inferInsert> = {};
  if (input.name !== undefined) patch.name = input.name.trim() || existing.name;
  if (input.status !== undefined) patch.status = input.status;
  if (input.billingKeyGroup !== undefined) patch.billingKeyGroup = normalizeBillingKeyGroup(input.billingKeyGroup);
  if (input.allowedModels !== undefined) patch.allowedModels = JSON.stringify(normalizePartnerAllowedModels(input.allowedModels));
  if (input.requestsPerMinute !== undefined) patch.requestsPerMinute = clampInt(input.requestsPerMinute, existing.requestsPerMinute, 1, 100_000);
  if (input.maxConcurrent !== undefined) patch.maxConcurrent = clampInt(input.maxConcurrent, existing.maxConcurrent, 1, 100_000);
  if (input.perUserRequestsPerMinute !== undefined) patch.perUserRequestsPerMinute = clampInt(input.perUserRequestsPerMinute, existing.perUserRequestsPerMinute, 1, 100_000);
  if (input.perUserMaxConcurrent !== undefined) patch.perUserMaxConcurrent = clampInt(input.perUserMaxConcurrent, existing.perUserMaxConcurrent, 1, 100_000);
  if (input.queueMaxSize !== undefined) patch.queueMaxSize = clampInt(input.queueMaxSize, existing.queueMaxSize, 0, 100_000);
  if (input.queueMaxWaitMs !== undefined) patch.queueMaxWaitMs = clampInt(input.queueMaxWaitMs, existing.queueMaxWaitMs, 0, 300_000);
  if (input.notes !== undefined) patch.notes = input.notes?.trim() || null;
  if (Object.keys(patch).length > 0) {
    await db.update(partnerAccounts).set(patch).where(eq(partnerAccounts.id, input.partnerId));
  }
  clearPartnerAuthCache();
  const updatedRows = await db
    .select({ partner: partnerAccounts, email: users.email, userName: users.name })
    .from(partnerAccounts)
    .leftJoin(users, eq(partnerAccounts.userId, users.id))
    .where(eq(partnerAccounts.id, input.partnerId))
    .limit(1);
  const row = updatedRows[0];
  if (!row) return null;
  const keys = await db
    .select({ count: sql<number>`count(*)` })
    .from(partnerApiKeys)
    .where(and(eq(partnerApiKeys.partnerId, input.partnerId), eq(partnerApiKeys.status, "active")));
  return toPartnerView(row.partner, { email: row.email, name: row.userName }, Number(keys[0]?.count ?? 0));
}

function publicPartnerKey(row: PartnerApiKey, partnerDefaultBillingKeyGroup: unknown): PartnerApiKeyView {
  const override = parseBillingKeyGroupExplicit(row.billingKeyGroup);
  return {
    id: row.id,
    partnerId: row.partnerId,
    label: row.label,
    keyPrefix: row.keyPrefix,
    billingKeyGroup: override ?? normalizeBillingKeyGroup(partnerDefaultBillingKeyGroup),
    billingKeyGroupOverride: override,
    status: row.status,
    lastUsedAt: row.lastUsedAt,
    revokedAt: row.revokedAt,
    createdAt: row.createdAt,
  };
}

export async function createPartnerApiKey(
  partnerId: number,
  label: string,
  billingKeyGroup?: string,
): Promise<{ key: string; record: PartnerApiKeyView } | null> {
  const db = await getDb();
  if (!db) return null;
  const partnerRows = await db
    .select({ id: partnerAccounts.id, billingKeyGroup: partnerAccounts.billingKeyGroup })
    .from(partnerAccounts)
    .where(eq(partnerAccounts.id, partnerId))
    .limit(1);
  if (!partnerRows[0]) return null;
  const explicitGroup = billingKeyGroup === undefined || billingKeyGroup === null
    ? normalizeBillingKeyGroup(partnerRows[0].billingKeyGroup)
    : parseBillingKeyGroupExplicit(billingKeyGroup);
  if (!explicitGroup) return null;
  const secret = `${PARTNER_KEY_PREFIX}${randomBytes(32).toString("base64url")}`;
  const keyPrefix = `${secret.slice(0, 18)}…`;
  const keyHash = hashApiKey(secret);
  await db.insert(partnerApiKeys).values({
    partnerId,
    label: label.trim() || "Partner key",
    keyPrefix,
    keyHash,
    billingKeyGroup: explicitGroup,
  });
  const created = await db.select().from(partnerApiKeys).where(eq(partnerApiKeys.keyHash, keyHash)).limit(1);
  if (!created[0]) return null;
  clearPartnerAuthCache();
  return { key: secret, record: publicPartnerKey(created[0], partnerRows[0].billingKeyGroup) };
}

export async function listPartnerApiKeys(partnerId: number): Promise<PartnerApiKeyView[]> {
  const db = await getDb();
  if (!db) return [];
  const partnerRows = await db
    .select({ billingKeyGroup: partnerAccounts.billingKeyGroup })
    .from(partnerAccounts)
    .where(eq(partnerAccounts.id, partnerId))
    .limit(1);
  if (!partnerRows[0]) return [];
  const rows = await db
    .select()
    .from(partnerApiKeys)
    .where(eq(partnerApiKeys.partnerId, partnerId))
    .orderBy(desc(partnerApiKeys.createdAt));
  return rows.map(row => publicPartnerKey(row, partnerRows[0].billingKeyGroup));
}

export async function generatePartnerSigningSecret(partnerId: number): Promise<{ secret: string } | null> {
  const db = await getDb();
  if (!db) return null;
  const rows = await db.select({ id: partnerAccounts.id }).from(partnerAccounts).where(eq(partnerAccounts.id, partnerId)).limit(1);
  if (!rows[0]) return null;
  const secret = `qr_sig_${randomBytes(32).toString("base64url")}`;
  const encrypted = encryptProviderRuntimeConfig({ secret });
  await db
    .update(partnerAccounts)
    .set({ requireSignature: true, signingSecretEncrypted: JSON.stringify(encrypted) })
    .where(eq(partnerAccounts.id, partnerId));
  clearPartnerAuthCache();
  return { secret };
}

export async function disablePartnerSignature(partnerId: number): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  const result = await db
    .update(partnerAccounts)
    .set({ requireSignature: false, signingSecretEncrypted: null })
    .where(eq(partnerAccounts.id, partnerId));
  clearPartnerAuthCache();
  return Number((result as any)?.[0]?.affectedRows ?? 0) > 0;
}

export async function revokePartnerApiKey(partnerId: number, keyId: number): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  const result = await db
    .update(partnerApiKeys)
    .set({ status: "revoked", revokedAt: new Date() })
    .where(and(eq(partnerApiKeys.id, keyId), eq(partnerApiKeys.partnerId, partnerId), eq(partnerApiKeys.status, "active")));
  clearPartnerAuthCache();
  return Number((result as any)?.[0]?.affectedRows ?? 0) > 0;
}

export type PartnerUsageRange = "7d" | "30d" | "90d" | "all";

export function normalizePartnerUsageRange(range?: string | null, days?: number | null) {
  const rangeMap: Record<string, number> = { "7d": 7, "30d": 30, "90d": 90 };
  if (range === "all") {
    return { range: "all" as PartnerUsageRange, days: 0, startDay: null as string | null };
  }
  let boundedDays: number;
  if (range && rangeMap[range]) {
    boundedDays = rangeMap[range];
  } else {
    const raw = Number(days ?? 30);
    boundedDays = Math.min(3650, Math.max(1, Math.trunc(Number.isFinite(raw) ? raw : 30)));
  }
  const startDay = new Date(Date.now() - boundedDays * 86_400_000).toISOString().slice(0, 10);
  const normalizedRange: PartnerUsageRange = boundedDays === 7 ? "7d" : boundedDays === 30 ? "30d" : boundedDays === 90 ? "90d" : (range as PartnerUsageRange) || "30d";
  return { range: normalizedRange, days: boundedDays, startDay };
}

function nanosToUsd(nanos: number): number {
  return Math.round((Math.max(0, Number(nanos) || 0) / 1e9) * 1e6) / 1e6;
}

async function loadPartnerWallet(db: Awaited<ReturnType<typeof getDb>>, partnerId: number) {
  const empty = { paygBalanceNanos: 0, paygBalanceUsd: 0, codingPlanTokens: 0 };
  if (!db) return empty;
  const partnerRows = await db.select({ userId: partnerAccounts.userId })
    .from(partnerAccounts).where(eq(partnerAccounts.id, partnerId)).limit(1);
  const userId = Number(partnerRows[0]?.userId ?? 0);
  if (!userId) return empty;
  const rows = await db.select({
    paygBalanceNanos: creditAccounts.paygBalanceNanos,
    codingPlanTokens: creditAccounts.codingPlanTokens,
  }).from(creditAccounts).where(eq(creditAccounts.userId, userId)).limit(1);
  const paygBalanceNanos = Number(rows[0]?.paygBalanceNanos ?? 0);
  return {
    paygBalanceNanos,
    paygBalanceUsd: nanosToUsd(paygBalanceNanos),
    codingPlanTokens: Number(rows[0]?.codingPlanTokens ?? 0),
  };
}

function rollupFields(row: any) {
  const paygChargeNanos = Number(row?.paygChargeNanos ?? 0);
  const paygEquivalentNanos = Number(row?.paygEquivalentNanos ?? 0);
  return {
    requests: Number(row?.requests ?? 0),
    inputTokens: Number(row?.inputTokens ?? 0),
    outputTokens: Number(row?.outputTokens ?? 0),
    totalTokens: Number(row?.totalTokens ?? 0),
    chargeNanos: paygChargeNanos,
    paygChargeNanos,
    paygChargeUsd: nanosToUsd(paygChargeNanos),
    tokenPlanTokensUsed: Number(row?.tokenPlanTokensUsed ?? row?.tokenPlanTokensDeducted ?? 0),
    paygEquivalentNanos,
    paygEquivalentUsd: nanosToUsd(paygEquivalentNanos),
    errors: Number(row?.errors ?? 0),
  };
}

const rollupAggregates = {
  requests: sql<number>`coalesce(sum(${partnerUsageDaily.requestCount}), 0)`,
  inputTokens: sql<number>`coalesce(sum(${partnerUsageDaily.inputTokens}), 0)`,
  outputTokens: sql<number>`coalesce(sum(${partnerUsageDaily.outputTokens}), 0)`,
  totalTokens: sql<number>`coalesce(sum(${partnerUsageDaily.totalTokens}), 0)`,
  paygChargeNanos: sql<number>`coalesce(sum(${partnerUsageDaily.paygChargeNanos}), 0)`,
  tokenPlanTokensUsed: sql<number>`coalesce(sum(${partnerUsageDaily.tokenPlanTokensDeducted}), 0)`,
  paygEquivalentNanos: sql<number>`coalesce(sum(${partnerUsageDaily.paygEquivalentNanos}), 0)`,
  errors: sql<number>`coalesce(sum(${partnerUsageDaily.errorCount}), 0)`,
};

async function legacyPartnerUsageSummary(db: Awaited<ReturnType<typeof getDb>>, partnerId: number, days: number) {
  if (!db) return null;
  const boundedDays = Math.min(90, Math.max(1, Math.trunc(days || 30)));
  const start = new Date(Date.now() - boundedDays * 86_400_000);
  const baseWhere = and(eq(usageEvents.partnerId, partnerId), gte(usageEvents.createdAt, start));
  const wallet = await loadPartnerWallet(db, partnerId).catch(() => ({ paygBalanceNanos: 0, paygBalanceUsd: 0, codingPlanTokens: 0 }));
  const [totalsRows, byModel, topUsers, daily] = await Promise.all([
    db.select({
      requests: sql<number>`count(*)`,
      totalTokens: sql<number>`coalesce(sum(${usageEvents.totalTokens}), 0)`,
      chargeNanos: sql<number>`coalesce(sum(${usageEvents.chargeNanos}), 0)`,
      errors: sql<number>`coalesce(sum(case when ${usageEvents.status} = 'provider_error' then 1 else 0 end), 0)`,
    }).from(usageEvents).where(baseWhere),
    db.select({
      modelId: usageEvents.modelId,
      requests: sql<number>`count(*)`,
      totalTokens: sql<number>`coalesce(sum(${usageEvents.totalTokens}), 0)`,
      chargeNanos: sql<number>`coalesce(sum(${usageEvents.chargeNanos}), 0)`,
    }).from(usageEvents).where(baseWhere).groupBy(usageEvents.modelId).orderBy(desc(sql`sum(${usageEvents.totalTokens})`)),
    db.select({
      endUserId: usageEvents.partnerEndUserId,
      requests: sql<number>`count(*)`,
      totalTokens: sql<number>`coalesce(sum(${usageEvents.totalTokens}), 0)`,
      chargeNanos: sql<number>`coalesce(sum(${usageEvents.chargeNanos}), 0)`,
    }).from(usageEvents).where(and(baseWhere, sql`${usageEvents.partnerEndUserId} is not null`)).groupBy(usageEvents.partnerEndUserId).orderBy(desc(sql`count(*)`)).limit(25),
    db.select({
      day: sql<string>`DATE_FORMAT(${usageEvents.createdAt}, '%Y-%m-%d')`,
      requests: sql<number>`count(*)`,
      totalTokens: sql<number>`coalesce(sum(${usageEvents.totalTokens}), 0)`,
      chargeNanos: sql<number>`coalesce(sum(${usageEvents.chargeNanos}), 0)`,
    }).from(usageEvents).where(baseWhere).groupBy(sql`DATE_FORMAT(${usageEvents.createdAt}, '%Y-%m-%d')`).orderBy(desc(sql`DATE_FORMAT(${usageEvents.createdAt}, '%Y-%m-%d')`)).limit(boundedDays).catch(() => []),
  ]);
  const totals = totalsRows[0] ?? { requests: 0, totalTokens: 0, chargeNanos: 0, errors: 0 };
  const chargeNanos = Number((totals as any).chargeNanos ?? 0);
  return {
    days: boundedDays,
    range: (boundedDays === 7 ? "7d" : boundedDays === 30 ? "30d" : boundedDays === 90 ? "90d" : "30d") as PartnerUsageRange,
    source: "usage_events" as const,
    durable: false,
    wallet,
    totals: {
      requests: Number((totals as any).requests ?? 0),
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: Number((totals as any).totalTokens ?? 0),
      chargeNanos,
      paygChargeNanos: chargeNanos,
      paygChargeUsd: nanosToUsd(chargeNanos),
      tokenPlanTokensUsed: 0,
      paygEquivalentNanos: chargeNanos,
      paygEquivalentUsd: nanosToUsd(chargeNanos),
      errors: Number((totals as any).errors ?? 0),
    },
    byModel: (byModel as any[]).map(row => {
      const c = Number(row.chargeNanos ?? 0);
      return {
        modelId: row.modelId,
        requests: Number(row.requests ?? 0),
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: Number(row.totalTokens ?? 0),
        chargeNanos: c,
        paygChargeNanos: c,
        paygChargeUsd: nanosToUsd(c),
        tokenPlanTokensUsed: 0,
        paygEquivalentNanos: c,
        paygEquivalentUsd: nanosToUsd(c),
        errors: 0,
      };
    }),
    byBillingSource: [],
    byModelBySource: [],
    dailyBySource: [],
    byKey: [],
    topUsers: (topUsers as any[]).map(row => {
      const c = Number(row.chargeNanos ?? 0);
      return {
        endUserId: row.endUserId as string,
        requests: Number(row.requests ?? 0),
        totalTokens: Number(row.totalTokens ?? 0),
        chargeNanos: c,
        paygChargeUsd: nanosToUsd(c),
      };
    }),
    daily: (daily as any[]).map(row => {
      const c = Number(row.chargeNanos ?? 0);
      return {
        day: String(row.day),
        requests: Number(row.requests ?? 0),
        totalTokens: Number(row.totalTokens ?? 0),
        chargeNanos: c,
        paygChargeNanos: c,
        paygChargeUsd: nanosToUsd(c),
        tokenPlanTokensUsed: 0,
        paygEquivalentNanos: c,
        paygEquivalentUsd: nanosToUsd(c),
        errors: 0,
      };
    }),
  };
}

export async function getPartnerUsageSummary(
  partnerId: number,
  optionsOrDays: number | { days?: number | null; range?: PartnerUsageRange | null } = 30,
) {
  const db = await getDb();
  if (!db) return null;
  const options = typeof optionsOrDays === "number" ? { days: optionsOrDays } : optionsOrDays;
  const windowInfo = normalizePartnerUsageRange(options.range, options.days);
  const whereParts = [eq(partnerUsageDaily.partnerId, partnerId)];
  if (windowInfo.startDay) whereParts.push(gte(partnerUsageDaily.day, windowInfo.startDay));
  const baseWhere = and(...whereParts);
  const wallet = await loadPartnerWallet(db, partnerId).catch(() => ({ paygBalanceNanos: 0, paygBalanceUsd: 0, codingPlanTokens: 0 }));

  try {
    const [totalsRows, byModelRows, bySourceRows, byKeyRows, dailyRows, bySourceModelRows, bySourceDailyRows, keyRows, topUsers] = await Promise.all([
      db.select(rollupAggregates).from(partnerUsageDaily).where(baseWhere),
      db.select({ modelId: partnerUsageDaily.modelId, ...rollupAggregates })
        .from(partnerUsageDaily).where(baseWhere)
        .groupBy(partnerUsageDaily.modelId)
        .orderBy(desc(sql`sum(${partnerUsageDaily.totalTokens})`)),
      db.select({ billingSource: partnerUsageDaily.billingSource, ...rollupAggregates })
        .from(partnerUsageDaily).where(baseWhere)
        .groupBy(partnerUsageDaily.billingSource),
      db.select({ apiKeyId: partnerUsageDaily.apiKeyId, billingSource: partnerUsageDaily.billingSource, ...rollupAggregates })
        .from(partnerUsageDaily).where(baseWhere)
        .groupBy(partnerUsageDaily.apiKeyId, partnerUsageDaily.billingSource),
      db.select({
        day: partnerUsageDaily.day,
        ...rollupAggregates,
      }).from(partnerUsageDaily).where(baseWhere)
        .groupBy(partnerUsageDaily.day)
        .orderBy(desc(partnerUsageDaily.day))
        .limit(400),
      db.select({
        billingSource: partnerUsageDaily.billingSource,
        modelId: partnerUsageDaily.modelId,
        ...rollupAggregates,
      }).from(partnerUsageDaily).where(baseWhere)
        .groupBy(partnerUsageDaily.billingSource, partnerUsageDaily.modelId)
        .orderBy(desc(sql`sum(${partnerUsageDaily.totalTokens})`)),
      db.select({
        billingSource: partnerUsageDaily.billingSource,
        day: partnerUsageDaily.day,
        ...rollupAggregates,
      }).from(partnerUsageDaily).where(baseWhere)
        .groupBy(partnerUsageDaily.billingSource, partnerUsageDaily.day)
        .orderBy(desc(partnerUsageDaily.day))
        .limit(400),
      db.select({ id: partnerApiKeys.id, label: partnerApiKeys.label, keyPrefix: partnerApiKeys.keyPrefix })
        .from(partnerApiKeys).where(eq(partnerApiKeys.partnerId, partnerId)).catch(() => []),
      db.select({
        endUserId: usageEvents.partnerEndUserId,
        requests: sql<number>`count(*)`,
        totalTokens: sql<number>`coalesce(sum(${usageEvents.totalTokens}), 0)`,
        chargeNanos: sql<number>`coalesce(sum(${usageEvents.chargeNanos}), 0)`,
      }).from(usageEvents)
        .where(and(eq(usageEvents.partnerId, partnerId), sql`${usageEvents.partnerEndUserId} is not null`,
          ...(windowInfo.startDay ? [gte(usageEvents.createdAt, new Date(Date.now() - (windowInfo.days || 30) * 86_400_000))] : [])))
        .groupBy(usageEvents.partnerEndUserId)
        .orderBy(desc(sql`count(*)`))
        .limit(25)
        .catch(() => []),
    ]);
    const totalsRow = totalsRows[0] ?? {};
    const mappedTotals = rollupFields(totalsRow);
    const keyLabels = new Map<number, { label: string; keyPrefix: string }>();
    for (const key of keyRows as any[]) keyLabels.set(Number(key.id), { label: String(key.label), keyPrefix: String(key.keyPrefix) });
    return {
      days: windowInfo.days,
      range: windowInfo.range,
      source: "rollup" as const,
      durable: true,
      wallet,
      totals: mappedTotals,
      byModel: (byModelRows as any[]).map(row => ({ modelId: row.modelId, ...rollupFields(row) })),
      byModelBySource: (bySourceModelRows as any[]).map(row => ({
        billingSource: row.billingSource,
        modelId: row.modelId,
        ...rollupFields(row),
      })),
      byBillingSource: (bySourceRows as any[]).map(row => ({ billingSource: row.billingSource, ...rollupFields(row) })),
      dailyBySource: (bySourceDailyRows as any[]).map(row => ({
        billingSource: row.billingSource,
        day: String(row.day),
        ...rollupFields(row),
      })),
      byKey: (byKeyRows as any[]).map(row => {
        const id = Number(row.apiKeyId ?? 0);
        const info = keyLabels.get(id);
        return {
          apiKeyId: id,
          label: info?.label ?? (id === 0 ? "Unknown key" : `Key ${id}`),
          keyPrefix: info?.keyPrefix ?? null,
          billingSource: row.billingSource,
          ...rollupFields(row),
        };
      }),
      topUsers: (topUsers as any[]).map(row => {
        const c = Number(row.chargeNanos ?? 0);
        return {
          endUserId: row.endUserId as string,
          requests: Number(row.requests ?? 0),
          totalTokens: Number(row.totalTokens ?? 0),
          chargeNanos: c,
          paygChargeUsd: nanosToUsd(c),
        };
      }),
      daily: (dailyRows as any[]).map(row => ({ day: String(row.day), ...rollupFields(row) })),
    };
  } catch (error: any) {
    console.warn("[partner-usage] durable rollup query failed; falling back to usage_events:", error?.message || String(error));
    return await legacyPartnerUsageSummary(db, partnerId, windowInfo.days || 30);
  }
}
