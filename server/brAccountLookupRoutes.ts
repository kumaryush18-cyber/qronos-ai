import { timingSafeEqual } from "node:crypto";
import type { Express, Request, Response } from "express";
import { getCreditProfile, getUserByEmail, getUserTier, isDiscordVerified, USER_TIER_DISPLAY_NAMES } from "./db";
import { NANODOLLARS_PER_DOLLAR } from "./creditPricing";
import type { UserTier } from "../drizzle/schema";

const LOOKUP_SECRET_ENV = "BR_QRONOS_LOOKUP_SECRET";
const LOOKUP_SECRET_HEADER = "x-br-lookup-secret";

function secretsMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function providedLookupSecret(req: Request): string {
  const header = req.headers[LOOKUP_SECRET_HEADER];
  if (typeof header === "string" && header.trim()) return header.trim();
  const authorization = req.headers.authorization;
  if (typeof authorization === "string" && authorization.startsWith("Bearer ")) {
    return authorization.slice(7).trim();
  }
  return "";
}

export type BrAccountLookupDetails = {
  id: number;
  name: string | null;
  email: string;
  plan: UserTier;
  planName: string;
  paygBalanceNanos: number;
  paygBalanceUsd: number;
  codingPlanTokens: number;
  creditBalanceNanos: number;
  creditBalanceUsd: number;
  creditsEnabled: boolean;
  discordVerified: boolean;
  suspended: boolean;
};

export async function lookupBrAccount(emailInput: string): Promise<BrAccountLookupDetails | null> {
  const email = emailInput.trim().toLowerCase();
  const user = await getUserByEmail(email);
  if (!user) return null;
  const [profile, tier, discordVerified] = await Promise.all([
    getCreditProfile(user.id),
    getUserTier(user.id),
    isDiscordVerified(user.id),
  ]);
  if (!profile) return null;
  const paygBalanceNanos = Number(profile.paygBalanceNanos ?? 0);
  const creditBalanceNanos = Number(profile.balanceNanos ?? 0);
  return {
    id: user.id,
    name: user.name ?? null,
    email: user.email ?? email,
    plan: tier,
    planName: USER_TIER_DISPLAY_NAMES[tier] ?? tier,
    paygBalanceNanos,
    paygBalanceUsd: Number((paygBalanceNanos / NANODOLLARS_PER_DOLLAR).toFixed(4)),
    codingPlanTokens: Number(profile.codingPlanTokens ?? 0),
    creditBalanceNanos,
    creditBalanceUsd: Number((creditBalanceNanos / NANODOLLARS_PER_DOLLAR).toFixed(4)),
    creditsEnabled: Boolean(profile.creditsEnabled),
    discordVerified,
    suspended: Boolean((user as { isSuspended?: unknown }).isSuspended),
  };
}

export function registerBrAccountLookupRoutes(app: Express): void {
  app.post("/api/br/account-lookup", async (req: Request, res: Response) => {
    const expected = process.env[LOOKUP_SECRET_ENV]?.trim() || "";
    if (!expected) {
      return res.status(503).json({ error: "Account lookup is not configured." });
    }
    const provided = providedLookupSecret(req);
    if (!provided || !secretsMatch(provided, expected)) {
      return res.status(401).json({ error: "Invalid lookup secret." });
    }
    const email = typeof (req.body as { email?: unknown } | undefined)?.email === "string"
      ? String((req.body as { email: string }).email).trim().toLowerCase()
      : "";
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 320) {
      return res.status(400).json({ error: "A valid email is required." });
    }
    try {
      const account = await lookupBrAccount(email);
      return res.status(200).json({ found: Boolean(account), account });
    } catch (error) {
      console.warn("[BR Account Lookup] lookup failed:", error instanceof Error ? error.message : String(error));
      return res.status(500).json({ error: "Account lookup failed." });
    }
  });
}
