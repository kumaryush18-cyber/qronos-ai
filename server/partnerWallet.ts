import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import { getDb, getModelTokenMultiplier, settleReservedCredit } from "./db";
import { creditAccounts, creditLedger, inviteMilestoneGrants } from "../drizzle/schema";
import { getRedisClient } from "./redisSharedState";
import { getPartnerRequestContext } from "./partnerContext";

// Partner wallet batching for PAYG money and Token Plan coding tokens.
//
// One partner account pays for many external users. Doing a DB transaction on
// the same credit_accounts row for every request serializes partner traffic.
// Redis holds the live available balances and active reservations; settlements
// are queued in Redis and flushed to the durable DB ledger in batches.

const KEY_PREFIX = "qronos:v1:pw:";
const SETTLEMENTS_KEY = `${KEY_PREFIX}settlements`;
const USERS_KEY = `${KEY_PREFIX}users`;
const FLUSH_LOCK_KEY = `${KEY_PREFIX}flush-lock`;

const INIT_WALLET_SCRIPT = `
local wallet = KEYS[1]
if redis.call("EXISTS", wallet) == 0 then
  redis.call("HSET", wallet, "balance", ARGV[1], "active", "0", "pending", "0", "tokens", ARGV[2], "pendingTokens", "0")
else
  if redis.call("HEXISTS", wallet, "balance") == 0 then redis.call("HSET", wallet, "balance", ARGV[1]) end
  if redis.call("HEXISTS", wallet, "active") == 0 then redis.call("HSET", wallet, "active", "0") end
  if redis.call("HEXISTS", wallet, "pending") == 0 then redis.call("HSET", wallet, "pending", "0") end
  if redis.call("HEXISTS", wallet, "tokens") == 0 then redis.call("HSET", wallet, "tokens", ARGV[2]) end
  if redis.call("HEXISTS", wallet, "pendingTokens") == 0 then redis.call("HSET", wallet, "pendingTokens", "0") end
end
redis.call("SADD", KEYS[2], ARGV[3])
return 1
`;

const RESERVE_SCRIPT = `
local wallet = KEYS[1]
local amount = tonumber(ARGV[1])
local balance = tonumber(redis.call("HGET", wallet, "balance") or "0")
if balance < amount then
  return {0, balance}
end
redis.call("HINCRBY", wallet, "balance", -amount)
redis.call("HINCRBY", wallet, "active", amount)
return {1, balance - amount}
`;

const SETTLE_SCRIPT = `
local wallet = KEYS[1]
local settleList = KEYS[2]
local settledKey = KEYS[3]
local reserved = tonumber(ARGV[1])
local charge = tonumber(ARGV[2])
local entry = ARGV[3]
local balance = tonumber(redis.call("HGET", wallet, "balance") or "0")
if redis.call("EXISTS", settledKey) == 1 then
  local pending = tonumber(redis.call("HGET", wallet, "pending") or "0")
  return {0, balance, pending}
end
redis.call("SET", settledKey, "1", "EX", 3600)
local active = tonumber(redis.call("HGET", wallet, "active") or "0")
local newActive = active - reserved
if newActive < 0 then newActive = 0 end
redis.call("HSET", wallet, "active", newActive)
local newBalance = balance + reserved - charge
redis.call("HSET", wallet, "balance", newBalance)
local newPending = redis.call("HINCRBY", wallet, "pending", charge)
if charge > 0 then
  redis.call("RPUSH", settleList, entry)
end
return {1, newBalance, newPending}
`;

const RESERVE_TOKEN_SCRIPT = `
local wallet = KEYS[1]
local tokens = tonumber(redis.call("HGET", wallet, "tokens") or "0")
local balance = tonumber(redis.call("HGET", wallet, "balance") or "0")
if tokens <= 0 then
  return {0, tokens, balance}
end
return {1, tokens, balance}
`;

const SETTLE_TOKEN_SCRIPT = `
local wallet = KEYS[1]
local settleList = KEYS[2]
local settledKey = KEYS[3]
local deduct = tonumber(ARGV[1])
local entry = cjson.decode(ARGV[2])
local tokens = tonumber(redis.call("HGET", wallet, "tokens") or "0")
local pendingTokens = tonumber(redis.call("HGET", wallet, "pendingTokens") or "0")
if redis.call("EXISTS", settledKey) == 1 then
  return {0, tokens, pendingTokens, 0}
end
redis.call("SET", settledKey, "1", "EX", 3600)
local actual = deduct
if actual > tokens then actual = tokens end
if actual < 0 then actual = 0 end
local remaining = tokens - actual
redis.call("HSET", wallet, "tokens", remaining)
local newPendingTokens = redis.call("HINCRBY", wallet, "pendingTokens", actual)
if actual > 0 then
  entry.tokensDeducted = actual
  redis.call("RPUSH", settleList, cjson.encode(entry))
end
return {1, remaining, newPendingTokens, actual}
`;

const ACK_FLUSH_SCRIPT = `
local list = KEYS[1]
local count = tonumber(ARGV[1])
local totalsNanos = cjson.decode(ARGV[2])
local totalsTokens = cjson.decode(ARGV[3])
local prefix = ARGV[4]
for userId, total in pairs(totalsNanos) do
  local wallet = prefix .. tostring(userId)
  if redis.call("EXISTS", wallet) == 1 then
    local pending = tonumber(redis.call("HGET", wallet, "pending") or "0") - tonumber(total)
    if pending < 0 then pending = 0 end
    redis.call("HSET", wallet, "pending", pending)
  end
end
for userId, total in pairs(totalsTokens) do
  local wallet = prefix .. tostring(userId)
  if redis.call("EXISTS", wallet) == 1 then
    local pending = tonumber(redis.call("HGET", wallet, "pendingTokens") or "0") - tonumber(total)
    if pending < 0 then pending = 0 end
    redis.call("HSET", wallet, "pendingTokens", pending)
  end
end
redis.call("LTRIM", list, count, -1)
return 1
`;

const RECONCILE_SCRIPT = `
local wallet = KEYS[1]
local dbBalance = tonumber(ARGV[1])
local dbTokens = tonumber(ARGV[2])
local active = tonumber(redis.call("HGET", wallet, "active") or "0")
local pending = tonumber(redis.call("HGET", wallet, "pending") or "0")
local pendingTokens = tonumber(redis.call("HGET", wallet, "pendingTokens") or "0")
local available = dbBalance - active - pending
if available < 0 then available = 0 end
local availableTokens = dbTokens - pendingTokens
if availableTokens < 0 then availableTokens = 0 end
redis.call("HSET", wallet, "balance", available, "tokens", availableTokens)
return {available, availableTokens}
`;

type WalletEntry = {
  kind?: "payg" | "token_plan";
  userId: number;
  requestId: string;
  chargeNanos?: number;
  tokensDeducted?: number;
  modelId?: string;
  usedTokens?: number;
  multiplier?: number;
};

function walletKey(userId: number) {
  return `${KEY_PREFIX}${userId}`;
}

async function ensureWalletInitialized(userId: number): Promise<boolean> {
  const redis = getRedisClient();
  if (!redis) return false;
  try {
    const existingFields = await redis.hmget(walletKey(userId), "balance", "tokens");
    if (existingFields[0] !== null && existingFields[1] !== null) return true;
    const db = await getDb();
    if (!db) return false;
    const rows = await db
      .select({ paygBalanceNanos: creditAccounts.paygBalanceNanos, codingPlanTokens: creditAccounts.codingPlanTokens })
      .from(creditAccounts)
      .where(eq(creditAccounts.userId, userId))
      .limit(1);
    if (!rows[0]) return false;
    const balance = Number(rows[0].paygBalanceNanos ?? 0);
    const tokens = rows[0].codingPlanTokens ?? 0;
    await redis.eval(INIT_WALLET_SCRIPT, 2, walletKey(userId), USERS_KEY, String(balance), String(tokens), String(userId));
    return true;
  } catch (error: any) {
    console.warn("[partner-wallet] init failed:", error?.message || String(error));
    return false;
  }
}

export async function reservePartnerPaygCredit(
  userId: number,
  amountNanos: number,
  requestId: string,
): Promise<{ authorized: boolean; balanceNanos: number; paygBalanceNanos: number; codingPlanTokens: number; isPayg?: boolean } | null> {
  const redis = getRedisClient();
  if (!redis) return null;
  try {
    if (!(await ensureWalletInitialized(userId))) return null;
    const amount = Math.max(0, Math.trunc(amountNanos));
    let result = await redis.eval(RESERVE_SCRIPT, 1, walletKey(userId), String(amount)) as unknown;
    if (!Array.isArray(result)) return null;
    if (Number(result[0]) !== 1) {
      // A top-up may have changed DB balance while Redis still had an older
      // value. Reconcile once before saying the balance is too low.
      await reconcileSingleWallet(userId);
      result = await redis.eval(RESERVE_SCRIPT, 1, walletKey(userId), String(amount)) as unknown;
      if (!Array.isArray(result)) return null;
    }
    const authorized = Number(result[0]) === 1;
    const balance = Number(result[1]) || 0;
    return {
      authorized,
      balanceNanos: 0,
      paygBalanceNanos: balance,
      codingPlanTokens: 0,
      isPayg: true,
    };
  } catch (error: any) {
    console.warn("[partner-wallet] reserve failed; falling back to DB:", error?.message || String(error));
    return null;
  }
}

export async function reservePartnerTokenPlanCredit(
  userId: number,
  requestId: string,
): Promise<{ authorized: boolean; balanceNanos: number; paygBalanceNanos: number; codingPlanTokens: number; isCodingPlan?: boolean; insufficientTokenPlan?: boolean } | null> {
  const redis = getRedisClient();
  if (!redis) return null;
  try {
    if (!(await ensureWalletInitialized(userId))) return null;
    let result = await redis.eval(RESERVE_TOKEN_SCRIPT, 1, walletKey(userId)) as unknown;
    if (!Array.isArray(result)) return null;
    if (Number(result[0]) !== 1) {
      await reconcileSingleWallet(userId);
      result = await redis.eval(RESERVE_TOKEN_SCRIPT, 1, walletKey(userId)) as unknown;
      if (!Array.isArray(result)) return null;
    }
    const authorized = Number(result[0]) === 1;
    const tokens = Number(result[1]) || 0;
    const payg = Number(result[2]) || 0;
    if (!authorized) {
      return {
        authorized: false,
        balanceNanos: 0,
        paygBalanceNanos: payg,
        codingPlanTokens: 0,
        isCodingPlan: true,
        insufficientTokenPlan: true,
      };
    }
    return {
      authorized: true,
      balanceNanos: 0,
      paygBalanceNanos: payg,
      codingPlanTokens: tokens,
      isCodingPlan: true,
    };
  } catch (error: any) {
    console.warn("[partner-wallet] token reserve failed; falling back to DB:", error?.message || String(error));
    return null;
  }
}

export async function settlePartnerPaygCredit(input: {
  userId: number;
  requestId: string;
  reservedNanos: number;
  finalChargeNanos: number;
  model?: string;
  modelId?: string;
}): Promise<{ balanceNanos: number; paygBalanceNanos: number; codingPlanTokens: number; chargedNanos: number } | null> {
  const redis = getRedisClient();
  if (!redis) return null;
  const reserved = Math.max(0, Math.trunc(input.reservedNanos));
  const charge = Math.min(reserved, Math.max(0, Math.trunc(input.finalChargeNanos)));
  try {
    const entry: WalletEntry = {
      userId: input.userId,
      requestId: input.requestId,
      chargeNanos: charge,
      modelId: input.model || input.modelId || undefined,
    };
    const result = await redis.eval(
      SETTLE_SCRIPT,
      3,
      walletKey(input.userId),
      SETTLEMENTS_KEY,
      `${KEY_PREFIX}settled:${input.requestId}`,
      String(reserved),
      String(charge),
      JSON.stringify(entry),
    ) as unknown;
    if (!Array.isArray(result)) {
      throw new Error("Unexpected Redis settle result");
    }
    const applied = Number(result[0]) === 1;
    const balance = Number(result[1]) || 0;
    return {
      balanceNanos: 0,
      paygBalanceNanos: balance,
      codingPlanTokens: 0,
      chargedNanos: applied ? charge : 0,
    };
  } catch (error: any) {
    console.warn("[partner-wallet] settle failed; falling back to direct DB:", error?.message || String(error));
    return await settleDirectlyInDb(input.userId, input.requestId, charge, input.model || input.modelId);
  }
}

export async function settlePartnerTokenPlanCredit(input: {
  userId: number;
  requestId: string;
  usedTokens?: number;
  model?: string;
  modelId?: string;
}): Promise<{ balanceNanos: number; paygBalanceNanos: number; codingPlanTokens: number; chargedNanos: number; tokensDeducted: number } | null> {
  const redis = getRedisClient();
  if (!redis) return null;
  const usedTokens = Math.max(0, Math.trunc(Number(input.usedTokens) || 0));
  const modelName = input.model || input.modelId || "";
  const multiplier = await getModelTokenMultiplier(modelName);
  const requestedDeduct = Math.max(0, Math.ceil(usedTokens * multiplier));
  try {
    const baseEntry = {
      kind: "token_plan",
      userId: input.userId,
      requestId: input.requestId,
      modelId: modelName || undefined,
      usedTokens,
      multiplier,
    };
    const result = await redis.eval(
      SETTLE_TOKEN_SCRIPT,
      3,
      walletKey(input.userId),
      SETTLEMENTS_KEY,
      `${KEY_PREFIX}settled:${input.requestId}`,
      String(requestedDeduct),
      JSON.stringify(baseEntry),
    ) as unknown;
    if (!Array.isArray(result)) throw new Error("Unexpected Redis token settle result");
    const remaining = Number(result[1]) || 0;
    return {
      balanceNanos: 0,
      paygBalanceNanos: 0,
      codingPlanTokens: remaining,
      chargedNanos: 0,
      tokensDeducted: Number(result[3]) || 0,
    };
  } catch (error: any) {
    console.warn("[partner-wallet] token settle failed; falling back to direct DB:", error?.message || String(error));
    return await settleTokensDirectlyInDb(input.userId, input.requestId, usedTokens, modelName, multiplier);
  }
}

async function drainInviteMilestoneGrantsTx(tx: any, userId: number, tokensToDrain: number) {
  if (tokensToDrain <= 0) return;
  try {
    const activeGrants = await tx
      .select()
      .from(inviteMilestoneGrants)
      .where(and(eq(inviteMilestoneGrants.userId, userId), eq(inviteMilestoneGrants.status, "active")))
      .orderBy(asc(inviteMilestoneGrants.expiresAt));
    let left = tokensToDrain;
    for (const grant of activeGrants) {
      if (left <= 0) break;
      const current = Number(grant.remainingTokens);
      if (current <= 0) continue;
      const drain = Math.min(current, left);
      const next = current - drain;
      left -= drain;
      await tx
        .update(inviteMilestoneGrants)
        .set({ remainingTokens: next, status: next <= 0 ? "consumed" : "active" })
        .where(eq(inviteMilestoneGrants.id, grant.id));
    }
  } catch {
    // non-blocking FIFO tracker, same as the DB settlement path
  }
}

function tokenLedgerNote(multiplier: number, tokensDeducted: number, usedTokens: number, modelId: string | undefined, remaining: number) {
  if (multiplier > 1) {
    return `Token Plan (${multiplier}x compute weight for ${modelId || "model"}): Deducted ${tokensDeducted.toLocaleString()} tokens (${usedTokens.toLocaleString()} tokens × ${multiplier}x, ${remaining.toLocaleString()} remaining)`;
  }
  return `Token Plan API Key: Deducted ${tokensDeducted.toLocaleString()} tokens (${remaining.toLocaleString()} tokens remaining)`;
}

async function settleTokensDirectlyInDb(userId: number, requestId: string, usedTokens: number, modelName: string, multiplier: number) {
  const db = await getDb();
  if (!db) return null;
  try {
    return await db.transaction(async tx => {
      const account = (await tx.select().from(creditAccounts).where(eq(creditAccounts.userId, userId)).limit(1))[0];
      if (!account) return null;
      const currentTokens = Number(account.codingPlanTokens ?? 0);
      const referenceId = `coding_plan_debit:${requestId}`;
      const existing = await tx
        .select({ id: creditLedger.id })
        .from(creditLedger)
        .where(and(eq(creditLedger.userId, userId), eq(creditLedger.referenceId, referenceId)))
        .limit(1);
      if (existing[0]) {
        return { balanceNanos: 0, paygBalanceNanos: Number(account.paygBalanceNanos ?? 0), codingPlanTokens: currentTokens, chargedNanos: 0, tokensDeducted: 0 };
      }
      const requestedDeduct = Math.max(0, Math.ceil(usedTokens * multiplier));
      const tokensDeducted = Math.min(currentTokens, requestedDeduct);
      const remaining = Math.max(0, currentTokens - tokensDeducted);
      if (tokensDeducted > 0) {
        await tx.update(creditAccounts).set({ codingPlanTokens: remaining }).where(eq(creditAccounts.userId, userId));
        await tx.insert(creditLedger).values({
          userId,
          kind: "usage_debit",
          amountNanos: 0,
          balanceAfterNanos: remaining,
          referenceId,
          note: `${tokenLedgerNote(multiplier, tokensDeducted, usedTokens, modelName, remaining)} [direct fallback]`,
        });
        await drainInviteMilestoneGrantsTx(tx, userId, tokensDeducted);
      }
      return { balanceNanos: 0, paygBalanceNanos: Number(account.paygBalanceNanos ?? 0), codingPlanTokens: remaining, chargedNanos: 0, tokensDeducted };
    });
  } catch (error: any) {
    console.warn("[partner-wallet] direct token settlement failed:", error?.message || String(error));
    return null;
  }
}

async function settleDirectlyInDb(userId: number, requestId: string, charge: number, model?: string) {
  const db = await getDb();
  if (!db) return null;
  try {
    return await db.transaction(async tx => {
      const account = (await tx.select().from(creditAccounts).where(eq(creditAccounts.userId, userId)).limit(1))[0];
      if (!account) return null;
      const current = Number(account.paygBalanceNanos ?? 0);
      const referenceId = `partner_wallet:${requestId}`;
      const existing = await tx
        .select({ id: creditLedger.id })
        .from(creditLedger)
        .where(and(eq(creditLedger.userId, userId), eq(creditLedger.referenceId, referenceId)))
        .limit(1);
      if (existing[0]) {
        return { balanceNanos: 0, paygBalanceNanos: current, codingPlanTokens: 0, chargedNanos: charge };
      }
      const next = Math.max(0, current - charge);
      if (charge > 0) {
        await tx.insert(creditLedger).values({
          userId,
          kind: "usage_debit",
          amountNanos: -charge,
          balanceAfterNanos: next,
          referenceId,
          note: `Partner PAYG usage (${model || "model"}) [direct fallback]`,
        });
      }
      await tx.update(creditAccounts).set({ paygBalanceNanos: next }).where(eq(creditAccounts.userId, userId));
      return { balanceNanos: 0, paygBalanceNanos: next, codingPlanTokens: 0, chargedNanos: charge };
    });
  } catch (error: any) {
    console.warn("[partner-wallet] direct DB settlement failed:", error?.message || String(error));
    return null;
  }
}

type SettleInput = {
  userId: number;
  requestId: string;
  reservedNanos: number;
  finalChargeNanos: number;
  usedTokens?: number;
  model?: string;
  modelId?: string;
  keyGroup?: "payg" | "bundle" | "token_plan" | "tokens" | "coding_plan";
  releaseReason?: string;
};

export async function settlePartnerAwareCredit(input: SettleInput) {
  const walletGroup = getPartnerRequestContext().partnerWalletGroup;
  if (walletGroup === "payg") {
    const result = await settlePartnerPaygCredit({
      userId: input.userId,
      requestId: input.requestId,
      reservedNanos: input.reservedNanos,
      finalChargeNanos: input.finalChargeNanos,
      model: input.model,
      modelId: input.modelId,
    });
    if (result) return result;
    // The reservation lived in Redis, not in the DB, so never fall back to
    // settleReservedCredit here: that would refund DB credit that was never reserved.
    return { balanceNanos: 0, paygBalanceNanos: 0, codingPlanTokens: 0, chargedNanos: 0, tokensDeducted: 0 };
  }
  if (walletGroup === "token_plan") {
    const result = await settlePartnerTokenPlanCredit({
      userId: input.userId,
      requestId: input.requestId,
      usedTokens: input.usedTokens,
      model: input.model,
      modelId: input.modelId,
    });
    if (result) return result;
    return { balanceNanos: 0, paygBalanceNanos: 0, codingPlanTokens: 0, chargedNanos: 0, tokensDeducted: 0 };
  }
  return settleReservedCredit(input);
}

let flushing = false;
let workerStarted = false;
let workerTick = 0;

export async function flushPartnerWalletSettlements(): Promise<void> {
  if (flushing) return;
  flushing = true;
  const redis = getRedisClient();
  if (!redis) {
    flushing = false;
    return;
  }
  const lockValue = randomUUID();
  let locked = false;
  try {
    const lockResult = await redis.set(FLUSH_LOCK_KEY, lockValue, "PX", 15_000, "NX");
    locked = lockResult === "OK";
    if (!locked) return;
    const rawEntries = await redis.lrange(SETTLEMENTS_KEY, 0, 199);
    if (rawEntries.length > 0) {
      const entries: WalletEntry[] = [];
      for (const raw of rawEntries) {
        try {
          const parsed = JSON.parse(raw) as WalletEntry;
          if (parsed && Number.isInteger(parsed.userId) && parsed.userId > 0 && typeof parsed.requestId === "string" && parsed.requestId) {
            const kind = parsed.kind === "token_plan" ? "token_plan" : "payg";
            entries.push({
              kind,
              userId: parsed.userId,
              requestId: parsed.requestId,
              chargeNanos: Math.max(0, Math.trunc(Number(parsed.chargeNanos) || 0)),
              tokensDeducted: Math.max(0, Math.trunc(Number(parsed.tokensDeducted) || 0)),
              modelId: typeof parsed.modelId === "string" ? parsed.modelId : undefined,
              usedTokens: Math.max(0, Math.trunc(Number(parsed.usedTokens) || 0)),
              multiplier: Number(parsed.multiplier) > 0 ? Number(parsed.multiplier) : 1,
            });
          }
        } catch {
          // skip malformed entry
        }
      }
      const db = await getDb();
      if (!db) return;
      const totalsNanosByUser = new Map<number, number>();
      const totalsTokensByUser = new Map<number, number>();
      const entriesByUser = new Map<number, WalletEntry[]>();
      for (const entry of entries) {
        if (entry.kind === "token_plan") {
          totalsTokensByUser.set(entry.userId, (totalsTokensByUser.get(entry.userId) ?? 0) + (entry.tokensDeducted ?? 0));
        } else {
          totalsNanosByUser.set(entry.userId, (totalsNanosByUser.get(entry.userId) ?? 0) + (entry.chargeNanos ?? 0));
        }
        const list = entriesByUser.get(entry.userId) ?? [];
        list.push(entry);
        entriesByUser.set(entry.userId, list);
      }
      if (entriesByUser.size > 0) {
        await db.transaction(async tx => {
          for (const [userId, userEntries] of entriesByUser) {
            const referenceFor = (entry: WalletEntry) => entry.kind === "token_plan"
              ? `coding_plan_debit:${entry.requestId}`
              : `partner_wallet:${entry.requestId}`;
            const references = userEntries.map(referenceFor);
            const existingRows = await tx
              .select({ referenceId: creditLedger.referenceId })
              .from(creditLedger)
              .where(and(eq(creditLedger.userId, userId), inArray(creditLedger.referenceId, references)));
            const existing = new Set(existingRows.map(row => row.referenceId));
            const fresh = userEntries.filter(entry => !existing.has(referenceFor(entry)));
            const account = (await tx.select().from(creditAccounts).where(eq(creditAccounts.userId, userId)).limit(1))[0];
            if (!account) continue;
            let balance = Number(account.paygBalanceNanos ?? 0);
            let tokens = Number(account.codingPlanTokens ?? 0);
            let usedPayg = false;
            let freshTokens = 0;
            const rows = [];
            for (const entry of fresh) {
              if (entry.kind === "token_plan") {
                const deduct = Math.max(0, Math.trunc(entry.tokensDeducted ?? 0));
                if (deduct <= 0) continue;
                const nextTokens = Math.max(0, tokens - deduct);
                rows.push({
                  userId,
                  kind: "usage_debit" as const,
                  amountNanos: 0,
                  balanceAfterNanos: nextTokens,
                  referenceId: `coding_plan_debit:${entry.requestId}`,
                  note: tokenLedgerNote(entry.multiplier || 1, deduct, entry.usedTokens || 0, entry.modelId, nextTokens),
                });
                tokens = nextTokens;
                freshTokens += deduct;
              } else {
                const charge = Math.max(0, Math.trunc(entry.chargeNanos ?? 0));
                const next = Math.max(0, balance - charge);
                rows.push({
                  userId,
                  kind: "usage_debit" as const,
                  amountNanos: -charge,
                  balanceAfterNanos: next,
                  referenceId: `partner_wallet:${entry.requestId}`,
                  note: `Partner PAYG usage (${entry.modelId || "model"})`,
                });
                balance = next;
                usedPayg = true;
              }
            }
            if (rows.length > 0) {
              await tx.insert(creditLedger).values(rows);
            }
            if (usedPayg) {
              await tx.update(creditAccounts).set({ paygBalanceNanos: balance }).where(eq(creditAccounts.userId, userId));
            }
            if (freshTokens > 0) {
              await tx.update(creditAccounts).set({ codingPlanTokens: tokens }).where(eq(creditAccounts.userId, userId));
              await drainInviteMilestoneGrantsTx(tx, userId, freshTokens);
            }
          }
        });
        const totalsNanos: Record<string, number> = {};
        for (const [userId, total] of totalsNanosByUser) totalsNanos[String(userId)] = total;
        const totalsTokens: Record<string, number> = {};
        for (const [userId, total] of totalsTokensByUser) totalsTokens[String(userId)] = total;
        await redis.eval(
          ACK_FLUSH_SCRIPT,
          1,
          SETTLEMENTS_KEY,
          String(rawEntries.length),
          JSON.stringify(totalsNanos),
          JSON.stringify(totalsTokens),
          KEY_PREFIX,
        );
      }
    }
    if (workerTick % 5 === 0) {
      await reconcileWalletBalances();
    }
  } catch (error: any) {
    console.warn("[partner-wallet] flush failed:", error?.message || String(error));
  } finally {
    if (locked) {
      await redis.del(FLUSH_LOCK_KEY).catch(() => undefined);
    }
    flushing = false;
  }
}

async function reconcileSingleWallet(userId: number) {
  const redis = getRedisClient();
  if (!redis) return;
  const db = await getDb();
  if (!db) return;
  try {
    const rows = await db
      .select({ paygBalanceNanos: creditAccounts.paygBalanceNanos, codingPlanTokens: creditAccounts.codingPlanTokens })
      .from(creditAccounts)
      .where(eq(creditAccounts.userId, userId))
      .limit(1);
    if (!rows[0]) return;
    await redis.eval(
      RECONCILE_SCRIPT,
      1,
      walletKey(userId),
      String(Number(rows[0].paygBalanceNanos ?? 0)),
      String(Number(rows[0].codingPlanTokens ?? 0)),
    );
  } catch (error: any) {
    console.warn("[partner-wallet] single reconcile failed:", error?.message || String(error));
  }
}

async function reconcileWalletBalances() {
  const redis = getRedisClient();
  if (!redis) return;
  const db = await getDb();
  if (!db) return;
  try {
    const userIdsRaw = await redis.smembers(USERS_KEY);
    const userIds = userIdsRaw.map(Number).filter(id => Number.isInteger(id) && id > 0);
    if (!userIds.length) return;
    const rows = await db
      .select({ userId: creditAccounts.userId, paygBalanceNanos: creditAccounts.paygBalanceNanos, codingPlanTokens: creditAccounts.codingPlanTokens })
      .from(creditAccounts)
      .where(inArray(creditAccounts.userId, userIds));
    for (const row of rows) {
      await redis.eval(
        RECONCILE_SCRIPT,
        1,
        walletKey(row.userId),
        String(Number(row.paygBalanceNanos ?? 0)),
        String(Number(row.codingPlanTokens ?? 0)),
      );
    }
  } catch (error: any) {
    console.warn("[partner-wallet] reconcile failed:", error?.message || String(error));
  }
}

export function startPartnerWalletWorker(): void {
  if (workerStarted) return;
  if (!getRedisClient()) return;
  workerStarted = true;
  const timer = setInterval(() => {
    workerTick += 1;
    void flushPartnerWalletSettlements();
  }, 1000);
  timer.unref?.();
}

export function resetPartnerWalletWorkerForTests() {
  workerStarted = false;
}
