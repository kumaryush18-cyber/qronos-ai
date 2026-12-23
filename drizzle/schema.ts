import {
  bigint,
  boolean,
  date,
  decimal,
  index,
  int,
  json,
  mediumtext,
  mysqlEnum,
  mysqlTable,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from "drizzle-orm/mysql-core";

/**
 * Core user table backing auth flow.
 * Extend this file with additional tables as your product grows.
 * Columns use camelCase to match both database fields and generated types.
 */
export const users = mysqlTable("users", {
  /**
   * Surrogate primary key. Auto-incremented numeric value managed by the database.
   * Use this for relations between tables.
   */
  id: int("id").autoincrement().primaryKey(),
  /** Manus OAuth identifier (openId) returned from the OAuth callback. Unique per user. */
  openId: varchar("openId", { length: 64 }).notNull().unique(),
  name: text("name"),
  email: varchar("email", { length: 320 }),
  loginMethod: varchar("loginMethod", { length: 64 }),
  role: mysqlEnum("role", ["user", "admin"]).default("user").notNull(),
  tier: mysqlEnum("tier", ["free", "plus", "pro", "ultra", "enterprise", "starter", "max", "power"]).default("free").notNull(),
  creditsEnabled: boolean("creditsEnabled").default(false).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  lastSignedIn: timestamp("lastSignedIn").defaultNow().notNull(),
}, table => [uniqueIndex("users_email_unique_idx").on(table.email)]);

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;
export type UserTier = "free" | "plus" | "pro" | "ultra" | "enterprise" | "starter" | "max" | "power";

/**
 * Administrator-created account reservations. A reservation is activated only after GitHub OAuth
 * returns the exact same verified email address; no OAuth subject or credential is stored here.
 */
export const preProvisionedAccounts = mysqlTable(
  "pre_provisioned_accounts",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    email: varchar("email", { length: 320 }).notNull(),
    introductoryCreditNanos: bigint("introductoryCreditNanos", { mode: "number" }).notNull(),
    provisionedByUserId: int("provisionedByUserId").references(() => users.id, { onDelete: "set null" }),
    activatedUserId: int("activatedUserId").unique().references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    activatedAt: timestamp("activatedAt"),
  },
  table => [
    uniqueIndex("pre_provisioned_accounts_email_unique_idx").on(table.email),
    index("pre_provisioned_accounts_activation_idx").on(table.activatedAt, table.createdAt),
  ],
);

/** One compact shareable affiliate code per account. The user relationship and code are both unique. */
export const referralCodes = mysqlTable(
  "referral_codes",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    userId: int("userId").notNull().unique().references(() => users.id, { onDelete: "cascade" }),
    code: varchar("code", { length: 4 }).notNull().unique(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [index("referral_codes_code_idx").on(table.code)],
);

/** A referred account can be rewarded once, preventing duplicate or self-referral credit grants. */
export const referralAttributions = mysqlTable(
  "referral_attributions",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    referrerUserId: int("referrerUserId").notNull().references(() => users.id, { onDelete: "cascade" }),
    referredUserId: int("referredUserId").notNull().unique().references(() => users.id, { onDelete: "cascade" }),
    rewardNanos: bigint("rewardNanos", { mode: "number" }).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    index("referral_attributions_referrer_time_idx").on(table.referrerUserId, table.createdAt),
    index("referral_attributions_time_idx").on(table.createdAt),
  ],
);

/** A durable reservation and receipt for the reusable 150-member special referral campaign. */
export const specialReferralClaims = mysqlTable(
  "special_referral_claims",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    campaignKey: varchar("campaignKey", { length: 64 }).notNull(),
    slotNumber: int("slotNumber").notNull(),
    userId: int("userId").notNull().unique().references(() => users.id, { onDelete: "cascade" }),
    reservedAt: timestamp("reservedAt").defaultNow().notNull(),
    verifiedAt: timestamp("verifiedAt"),
    awardedAt: timestamp("awardedAt"),
    giftViewedAt: timestamp("giftViewedAt"),
  },
  table => [
    uniqueIndex("special_referral_claims_campaign_slot_unique_idx").on(table.campaignKey, table.slotNumber),
    index("special_referral_claims_campaign_verified_idx").on(table.campaignKey, table.verifiedAt, table.awardedAt),
  ],
);

/** Automated Invite Milestone Rewards & Expiring Packs */
export const inviteMilestoneGrants = mysqlTable(
  "invite_milestone_grants",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    userId: int("userId").notNull().references(() => users.id, { onDelete: "cascade" }),
    milestoneCycle: int("milestoneCycle").notNull(),
    invitesCountAtGrant: int("invitesCountAtGrant").notNull(),
    grantedTokens: bigint("grantedTokens", { mode: "number" }).notNull(),
    grantedPaygNanos: bigint("grantedPaygNanos", { mode: "number" }).default(0).notNull(),
    remainingTokens: bigint("remainingTokens", { mode: "number" }).notNull(),
    remainingPaygNanos: bigint("remainingPaygNanos", { mode: "number" }).default(0).notNull(),
    expiresAt: timestamp("expiresAt").notNull(),
    status: mysqlEnum("status", ["active", "consumed", "expired"]).default("active").notNull(),
    expiredAt: timestamp("expiredAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    index("idx_milestone_user_status_expires").on(table.userId, table.status, table.expiresAt),
    index("idx_milestone_status_expires").on(table.status, table.expiresAt),
  ],
);

export type InviteMilestoneGrant = typeof inviteMilestoneGrants.$inferSelect;

/** Durable record of Twitter (X) Share-to-Earn rewards and 12-hour ephemeral balance tracking. */
export const twitterShareRewards = mysqlTable(
  "twitter_share_rewards",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    userId: int("userId").notNull().references(() => users.id, { onDelete: "cascade" }),
    twitterUserId: varchar("twitterUserId", { length: 64 }).notNull(),
    twitterUsername: varchar("twitterUsername", { length: 128 }).notNull(),
    tweetId: varchar("tweetId", { length: 64 }).notNull(),
    tweetText: text("tweetText").notNull(),
    slotIndex: int("slotIndex").default(0).notNull(),
    grantedTokens: bigint("grantedTokens", { mode: "number" }).default(0).notNull(),
    grantedPaygNanos: bigint("grantedPaygNanos", { mode: "number" }).default(0).notNull(),
    status: mysqlEnum("status", ["active", "expired", "revoked"]).default("active").notNull(),
    postedAt: timestamp("postedAt").defaultNow().notNull(),
    expiresAt: timestamp("expiresAt").notNull(),
    expiredAt: timestamp("expiredAt"),
  },
  table => [
    index("twitter_rewards_user_status_idx").on(table.userId, table.status, table.expiresAt),
    index("twitter_rewards_expires_idx").on(table.status, table.expiresAt),
    index("twitter_rewards_posted_at_idx").on(table.postedAt),
    index("twitter_rewards_twitter_user_idx").on(table.twitterUserId),
  ],
);

export type TwitterShareReward = typeof twitterShareRewards.$inferSelect;

/** First-party credentials. Passwords are stored only as salted scrypt derivations. */
export const passwordCredentials = mysqlTable(
  "password_credentials",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    userId: int("userId").notNull().unique().references(() => users.id, { onDelete: "cascade" }),
    passwordHash: varchar("passwordHash", { length: 255 }).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [index("password_credentials_user_idx").on(table.userId)],
);

/** Stable external identities used for sign-in. Tokens are deliberately never stored here. */
export const oauthIdentities = mysqlTable(
  "oauth_identities",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    userId: int("userId").notNull().references(() => users.id, { onDelete: "cascade" }),
    provider: varchar("provider", { length: 32 }).notNull(),
    providerUserId: varchar("providerUserId", { length: 128 }).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    uniqueIndex("oauth_identities_provider_subject_idx").on(table.provider, table.providerUserId),
    uniqueIndex("oauth_identities_user_provider_idx").on(table.userId, table.provider),
  ],
);

/** Hashed identity tombstones prevent a deliberately deleted account from being recreated by the same sign-in identity. */
export const deletedIdentityTombstones = mysqlTable(
  "deleted_identity_tombstones",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    kind: varchar("kind", { length: 32 }).notNull(),
    identifierHash: varchar("identifierHash", { length: 128 }).notNull(),
    deletedAt: timestamp("deletedAt").defaultNow().notNull(),
  },
  table => [
    uniqueIndex("deleted_identity_kind_hash_unique_idx").on(table.kind, table.identifierHash),
  ],
);

/** Hashed login identifiers with bounded counters for first-party sign-in throttling. */
export const loginAttempts = mysqlTable(
  "login_attempts",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    identifierHash: varchar("identifierHash", { length: 128 }).notNull().unique(),
    failureCount: int("failureCount").default(0).notNull(),
    windowStartedAt: timestamp("windowStartedAt").defaultNow().notNull(),
    blockedUntil: timestamp("blockedUntil"),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [index("login_attempts_blocked_idx").on(table.blockedUntil)],
);

export const apiKeys = mysqlTable(
  "api_keys",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    userId: int("userId").notNull().references(() => users.id, { onDelete: "cascade" }),
    keyPrefix: varchar("keyPrefix", { length: 24 }).notNull(),
    keyHash: varchar("keyHash", { length: 128 }).notNull().unique(),
    label: varchar("label", { length: 100 }).notNull(),
    keyGroup: varchar("keyGroup", { length: 32 }).default("payg").notNull(),
    status: mysqlEnum("status", ["active", "revoked"]).default("active").notNull(),
    expiresAt: timestamp("expiresAt"),
    spendLimitTokens: bigint("spendLimitTokens", { mode: "number" }),
    spendLimitNanos: bigint("spendLimitNanos", { mode: "number" }),
    lastUsedAt: timestamp("lastUsedAt"),
    revokedAt: timestamp("revokedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    index("api_keys_user_status_idx").on(table.userId, table.status),
    uniqueIndex("api_keys_user_label_idx").on(table.userId, table.label),
  ],
);

/**
 * One company workspace (partner) linked to one Qronos account.
 * Partner traffic is identified by a partner API key plus an external end-user id.
 */
export const partnerAccounts = mysqlTable(
  "partner_accounts",
  {
    id: int("id").autoincrement().primaryKey(),
    userId: int("userId").notNull().references(() => users.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 160 }).notNull(),
    status: mysqlEnum("status", ["active", "paused", "blocked"]).default("active").notNull(),
    billingKeyGroup: varchar("billingKeyGroup", { length: 32 }).default("payg").notNull(),
    allowedModels: text("allowedModels").notNull(),
    requireSignature: boolean("requireSignature").default(false).notNull(),
    signingSecretEncrypted: text("signingSecretEncrypted"),
    requestsPerMinute: int("requestsPerMinute").default(6000).notNull(),
    maxConcurrent: int("maxConcurrent").default(200).notNull(),
    perUserRequestsPerMinute: int("perUserRequestsPerMinute").default(60).notNull(),
    perUserMaxConcurrent: int("perUserMaxConcurrent").default(3).notNull(),
    queueMaxSize: int("queueMaxSize").default(500).notNull(),
    queueMaxWaitMs: int("queueMaxWaitMs").default(10000).notNull(),
    notes: varchar("notes", { length: 512 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    uniqueIndex("partner_accounts_user_unique_idx").on(table.userId),
    index("partner_accounts_status_idx").on(table.status),
  ],
);

export type PartnerAccount = typeof partnerAccounts.$inferSelect;
export type InsertPartnerAccount = typeof partnerAccounts.$inferInsert;

export const partnerApiKeys = mysqlTable(
  "partner_api_keys",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    partnerId: int("partnerId").notNull().references(() => partnerAccounts.id, { onDelete: "cascade" }),
    label: varchar("label", { length: 100 }).notNull(),
    keyPrefix: varchar("keyPrefix", { length: 32 }).notNull(),
    keyHash: varchar("keyHash", { length: 128 }).notNull().unique(),
    /** Per-key billing source. Null on legacy keys = inherit partner_accounts.billingKeyGroup. */
    billingKeyGroup: varchar("billingKeyGroup", { length: 32 }),
    status: mysqlEnum("status", ["active", "revoked"]).default("active").notNull(),
    lastUsedAt: timestamp("lastUsedAt"),
    revokedAt: timestamp("revokedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    index("partner_api_keys_partner_status_idx").on(table.partnerId, table.status),
  ],
);

export type PartnerApiKey = typeof partnerApiKeys.$inferSelect;
export type InsertPartnerApiKey = typeof partnerApiKeys.$inferInsert;

/** Durable partner usage rollup. Kept after short-lived usage_events are pruned. */
export const partnerUsageDaily = mysqlTable(
  "partner_usage_daily",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    partnerId: int("partnerId").notNull(),
    /** UTC calendar day, YYYY-MM-DD. */
    day: varchar("day", { length: 10 }).notNull(),
    modelId: varchar("modelId", { length: 128 }).notNull(),
    /** Partner API key id, or 0 when unknown. */
    apiKeyId: bigint("apiKeyId", { mode: "number" }).default(0).notNull(),
    billingSource: varchar("billingSource", { length: 32 }).default("payg").notNull(),
    requestCount: bigint("requestCount", { mode: "number" }).default(0).notNull(),
    errorCount: bigint("errorCount", { mode: "number" }).default(0).notNull(),
    inputTokens: bigint("inputTokens", { mode: "number" }).default(0).notNull(),
    outputTokens: bigint("outputTokens", { mode: "number" }).default(0).notNull(),
    totalTokens: bigint("totalTokens", { mode: "number" }).default(0).notNull(),
    paygChargeNanos: bigint("paygChargeNanos", { mode: "number" }).default(0).notNull(),
    tokenPlanTokensDeducted: bigint("tokenPlanTokensDeducted", { mode: "number" }).default(0).notNull(),
    paygEquivalentNanos: bigint("paygEquivalentNanos", { mode: "number" }).default(0).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    uniqueIndex("partner_usage_daily_unique_idx").on(
      table.partnerId,
      table.day,
      table.modelId,
      table.apiKeyId,
      table.billingSource,
    ),
    index("partner_usage_daily_partner_day_idx").on(table.partnerId, table.day),
  ],
);

export type PartnerUsageDaily = typeof partnerUsageDaily.$inferSelect;
export type InsertPartnerUsageDaily = typeof partnerUsageDaily.$inferInsert;

export const accountControls = mysqlTable(
  "account_controls",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    userId: int("userId").notNull().unique().references(() => users.id, { onDelete: "cascade" }),
    dailyRequestLimit: int("dailyRequestLimit").default(100).notNull(),
    dailyTokenLimit: int("dailyTokenLimit").default(100_000).notNull(),
    maxConcurrentRequests: int("maxConcurrentRequests").default(2).notNull(),
    isSuspended: boolean("isSuspended").default(false).notNull(),
    isSuspicious: boolean("isSuspicious").default(false).notNull(),
    suspensionReason: varchar("suspensionReason", { length: 512 }),
    logUserMessages: boolean("logUserMessages").default(false).notNull(),
    /** Timestamp only: Discord identity and OAuth tokens are intentionally not retained. */
    discordVerifiedAt: timestamp("discordVerifiedAt"),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [index("account_controls_safety_idx").on(table.isSuspended, table.isSuspicious)],
);

export const usageEvents = mysqlTable(
  "usage_events",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    requestId: varchar("requestId", { length: 64 }).notNull().unique(),
    userId: int("userId").notNull().references(() => users.id, { onDelete: "cascade" }),
    apiKeyId: bigint("apiKeyId", { mode: "number" }).references(() => apiKeys.id, { onDelete: "set null" }),
    /** Partner workspace and external user id, when the call came through a partner key. */
    partnerId: int("partnerId"),
    partnerEndUserId: varchar("partnerEndUserId", { length: 128 }),
    partnerApiKeyId: bigint("partnerApiKeyId", { mode: "number" }),
    modelId: varchar("modelId", { length: 128 }).notNull(),
    status: mysqlEnum("status", ["success", "rejected", "provider_error", "cancelled"]).notNull(),
    source: mysqlEnum("source", ["api", "playground"]).default("api").notNull(),
    /**
     * Which client sent the call: "code" (the VS Code extension), "cli"
     * (the terminal CLI) or "api" (scripts and SDKs). Resolved from the
     * x-qronos-client header, so the admin live-request panel can label the
     * source column without guessing from the API key.
     */
    client: varchar("client", { length: 16 }),
    stream: boolean("stream").default(false).notNull(),
    inputTokens: int("inputTokens").default(0).notNull(),
    outputTokens: int("outputTokens").default(0).notNull(),
    totalTokens: int("totalTokens").default(0).notNull(),
    chargeNanos: bigint("chargeNanos", { mode: "number" }).default(0).notNull(),
    sourceIpHash: varchar("sourceIpHash", { length: 128 }),
    /** Request round-trip latency in milliseconds, recorded when the request settles. */
    latencyMs: int("latencyMs"),
    /** Neutral caller-visible error message when the request failed; null on success. */
    errorMessage: text("errorMessage"),
    /** Raw upstream/internal error message and diagnostic before client sanitization. */
    rawErrorMessage: text("rawErrorMessage"),
    /** Provider group label that served the request (e.g. "Kktoken", "B.ai"); null when unknown. */
    provider: varchar("provider", { length: 96 }),
    /** 1-based index or slot number of the provider credential used for routing. */
    credentialSlot: int("credentialSlot"),
    /** Request outcome: "success" | "truncated" | "client_disconnected" | "upstream_error" | "rejected" */
    outcome: varchar("outcome", { length: 32 }).default("success"),
    /** Finish reason sent to client: "end_turn" | "tool_use" | "max_tokens" | "refusal" | "stop" | "tool_calls" | "length" | "none" */
    stopReason: varchar("stopReason", { length: 32 }),
    /** Time To First Token in milliseconds from request receipt to first flushed token. */
    ttftMs: int("ttftMs"),
    /** Total wall-clock duration in milliseconds from connection open to completion. */
    durationMs: int("durationMs"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    index("usage_events_user_time_idx").on(table.userId, table.createdAt),
    index("usage_events_key_time_idx").on(table.apiKeyId, table.createdAt),
    index("usage_events_model_time_idx").on(table.modelId, table.createdAt),
    index("usage_events_user_status_time_idx").on(table.userId, table.status, table.createdAt),
    index("usage_events_partner_time_idx").on(table.partnerId, table.createdAt),
    index("usage_events_partner_end_user_time_idx").on(table.partnerId, table.partnerEndUserId, table.createdAt),
    index("usage_events_request_id_idx").on(table.requestId),
  ],
);

/** A non-withdrawable promotional balance, stored in nanodollars to avoid fractional-cent rounding. */
export const creditAccounts = mysqlTable(
  "credit_accounts",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    userId: int("userId").notNull().unique().references(() => users.id, { onDelete: "cascade" }),
    balanceNanos: bigint("balanceNanos", { mode: "number" }).default(0).notNull(),
    paygBalanceNanos: bigint("paygBalanceNanos", { mode: "number" }).default(0).notNull(),
    codingPlanTokens: bigint("codingPlanTokens", { mode: "number" }).default(0).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [index("credit_accounts_balance_idx").on(table.balanceNanos)],
);

/** Append-only record of Qronos promotional-credit grants and usage debits. */
export const creditLedger = mysqlTable(
  "credit_ledger",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    userId: int("userId").notNull().references(() => users.id, { onDelete: "cascade" }),
    kind: mysqlEnum("kind", ["introductory_grant", "daily_checkin", "usage_debit", "manual_adjustment", "referral_reward", "special_referral_bonus"]).notNull(),
    amountNanos: bigint("amountNanos", { mode: "number" }).notNull(),
    balanceAfterNanos: bigint("balanceAfterNanos", { mode: "number" }).notNull(),
    referenceId: varchar("referenceId", { length: 128 }),
    note: varchar("note", { length: 256 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    index("credit_ledger_user_time_idx").on(table.userId, table.createdAt),
    uniqueIndex("credit_ledger_user_reference_unique_idx").on(table.userId, table.referenceId),
  ],
);

/** One immutable aggregate record for each administrator giveaway, paired with per-recipient ledger entries. */
export const creditGiveaways = mysqlTable(
  "credit_giveaways",
  {
    id: varchar("id", { length: 32 }).primaryKey(),
    actorUserId: int("actorUserId").references(() => users.id, { onDelete: "set null" }),
    amountNanos: bigint("amountNanos", { mode: "number" }).notNull(),
    recipientCount: int("recipientCount").notNull(),
    totalAmountNanos: bigint("totalAmountNanos", { mode: "number" }).notNull(),
    announcementNote: varchar("announcementNote", { length: 256 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [index("credit_giveaways_created_idx").on(table.createdAt)],
);

/** One recipient receipt per giveaway allows the dashboard to surface and dismiss a personal credit announcement. */
export const creditGiveawayNotifications = mysqlTable(
  "credit_giveaway_notifications",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    giveawayId: varchar("giveawayId", { length: 32 }).notNull().references(() => creditGiveaways.id, { onDelete: "cascade" }),
    userId: int("userId").notNull().references(() => users.id, { onDelete: "cascade" }),
    dismissedAt: timestamp("dismissedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    uniqueIndex("credit_giveaway_notifications_giveaway_user_unique_idx").on(table.giveawayId, table.userId),
    index("credit_giveaway_notifications_user_dismissed_created_idx").on(table.userId, table.dismissedAt, table.createdAt),
  ],
);

/** A unique UTC-day record prevents concurrent requests from receiving more than one daily check-in reward. */
export const dailyCheckins = mysqlTable(
  "daily_checkins",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    userId: int("userId").notNull().references(() => users.id, { onDelete: "cascade" }),
    checkinDate: date("checkinDate").notNull(),
    rewardNanos: bigint("rewardNanos", { mode: "number" }).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    uniqueIndex("daily_checkins_user_date_unique_idx").on(table.userId, table.checkinDate),
    index("daily_checkins_user_date_idx").on(table.userId, table.checkinDate),
  ],
);

export const dailyUsage = mysqlTable(
  "daily_usage",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    userId: int("userId").notNull().references(() => users.id, { onDelete: "cascade" }),
    apiKeyId: bigint("apiKeyId", { mode: "number" }).references(() => apiKeys.id, { onDelete: "set null" }),
    usageDate: date("usageDate").notNull(),
    modelId: varchar("modelId", { length: 128 }).notNull(),
    requestCount: int("requestCount").default(0).notNull(),
    inputTokens: int("inputTokens").default(0).notNull(),
    outputTokens: int("outputTokens").default(0).notNull(),
    totalTokens: int("totalTokens").default(0).notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    uniqueIndex("daily_usage_unique_idx").on(table.userId, table.apiKeyId, table.usageDate, table.modelId),
    index("daily_usage_user_date_idx").on(table.userId, table.usageDate),
  ],
);

/** Provider-only GLM 5.3 tool-call state, encrypted and automatically expired. */
export const glmToolContinuationStates = mysqlTable(
  "glm_tool_continuation_states",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    userId: int("userId").notNull().references(() => users.id, { onDelete: "cascade" }),
    toolCallId: varchar("toolCallId", { length: 128 }).notNull(),
    ciphertext: text("ciphertext").notNull(),
    iv: varchar("iv", { length: 32 }).notNull(),
    authTag: varchar("authTag", { length: 32 }).notNull(),
    expiresAt: timestamp("expiresAt").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    uniqueIndex("glm_tool_continuation_user_tool_unique_idx").on(table.userId, table.toolCallId),
    index("glm_tool_continuation_expires_idx").on(table.expiresAt),
  ],
);

/**
 * Provider-private b.ai thinking state. It is encrypted, account-bound, and expires
 * quickly so a later visible assistant turn can be safely rehydrated only for b.ai.
 */
export const baiReasoningContinuations = mysqlTable(
  "bai_reasoning_continuations",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    userId: int("userId").notNull().references(() => users.id, { onDelete: "cascade" }),
    modelId: varchar("modelId", { length: 64 }).notNull(),
    assistantFingerprint: varchar("assistantFingerprint", { length: 64 }).notNull(),
    ciphertext: text("ciphertext").notNull(),
    iv: varchar("iv", { length: 32 }).notNull(),
    authTag: varchar("authTag", { length: 32 }).notNull(),
    expiresAt: timestamp("expiresAt").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    uniqueIndex("bai_reasoning_continuation_user_model_message_unique_idx").on(table.userId, table.modelId, table.assistantFingerprint),
    index("bai_reasoning_continuation_expires_idx").on(table.expiresAt),
  ],
);

/** Durable rate-limit circuit state for the Claude Opus provider group labelled b.ai. */
export const baiProviderCircuitStates = mysqlTable("bai_provider_circuit_states", {
  providerGroupId: varchar("providerGroupId", { length: 128 }).primaryKey(),
  rateLimitCount: int("rateLimitCount").default(0).notNull(),
  consecutiveRateLimits: int("consecutiveRateLimits").default(0).notNull(),
  cooldownUntil: timestamp("cooldownUntil"),
  lastRateLimitedAt: timestamp("lastRateLimitedAt"),
  lastSuccessAt: timestamp("lastSuccessAt"),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => [index("bai_provider_circuit_cooldown_idx").on(table.cooldownUntil)]);

/**
 * Ten opaque, atomically claimable request slots for each b.ai credential.
 * Credential material is never stored: the model/group-scoped fingerprint is
 * a server-derived identifier used only for protected capacity accounting.
 */
export const baiCredentialCapacitySlots = mysqlTable("bai_credential_capacity_slots", {
  id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
  providerModelId: varchar("providerModelId", { length: 64 }).notNull(),
  providerGroupId: varchar("providerGroupId", { length: 128 }).notNull(),
  credentialFingerprint: varchar("credentialFingerprint", { length: 128 }).notNull(),
  slot: int("slot").notNull(),
  leaseId: varchar("leaseId", { length: 64 }),
  leaseExpiresAt: timestamp("leaseExpiresAt"),
  acquiredAt: timestamp("acquiredAt"),
  releasedAt: timestamp("releasedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => [
  uniqueIndex("bai_credential_capacity_slot_unique_idx").on(table.providerModelId, table.providerGroupId, table.credentialFingerprint, table.slot),
  index("bai_credential_capacity_lookup_idx").on(table.providerModelId, table.providerGroupId, table.credentialFingerprint, table.leaseExpiresAt),
]);

export const providerConfigs = mysqlTable("provider_configs", {
  id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
  slug: varchar("slug", { length: 64 }).notNull().unique(),
  displayName: varchar("displayName", { length: 128 }).notNull(),
  baseUrl: varchar("baseUrl", { length: 512 }).notNull(),
  enabled: boolean("enabled").default(true).notNull(),
  supportsVision: boolean("supportsVision").default(false).notNull(),
  supportsDocuments: boolean("supportsDocuments").default(false).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

/**
 * Server-encrypted, administrator-managed OrcaRouter credentials. The actual key
 * material is never returned through tRPC, audit records, or telemetry.
 */
export const orcaRouterCredentialSlots = mysqlTable(
  "orcarouter_credential_slots",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    slot: int("slot").notNull(),
    ciphertext: text("ciphertext").notNull(),
    iv: varchar("iv", { length: 32 }).notNull(),
    authTag: varchar("authTag", { length: 32 }).notNull(),
    keyFingerprint: varchar("keyFingerprint", { length: 16 }).notNull(),
    lastValidatedAt: timestamp("lastValidatedAt").notNull(),
    updatedByUserId: int("updatedByUserId").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [uniqueIndex("orcarouter_credential_slots_slot_unique_idx").on(table.slot)],
);

/**
 * Server-encrypted, administrator-managed free-pi tokens.
 *
 * A free-pi token is the credential behind the four free models (Particle,
 * DeepSeek V4.1 Flash Latest, GLM 5.3 Flash). It is a secret: the
 * plaintext is only ever decrypted for a request the server itself makes, or
 * for an administrator's own CLI. The admin panel shows the last six
 * characters of a SHA-256 fingerprint and nothing else.
 */
export const freepiCredentialSlots = mysqlTable(
  "freepi_credential_slots",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    slot: int("slot").notNull(),
    label: varchar("label", { length: 64 }),
    ciphertext: text("ciphertext").notNull(),
    iv: varchar("iv", { length: 32 }).notNull(),
    authTag: varchar("authTag", { length: 32 }).notNull(),
    keyFingerprint: varchar("keyFingerprint", { length: 16 }).notNull(),
    /**
     * The session id this token is announced with upstream. x-session-id is bound
     * to an account, so it must be one stable value per token: a new random id
     * per launch is what collided.
     */
    sessionId: varchar("sessionId", { length: 64 }),
    /**
     * Off means the key stays saved and visible, but no request may lease it.
     * The panel switch writes this; the pool filter reads it. Nothing is deleted,
     * so turning a slot back on needs no re-typing of the key.
     */
    enabled: boolean("enabled").notNull().default(true),
    lastValidatedAt: timestamp("lastValidatedAt").notNull(),
    updatedByUserId: int("updatedByUserId").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [uniqueIndex("freepi_credential_slots_slot_unique_idx").on(table.slot)],
);

/** Singleton-like platform settings keyed by a stable, audited identifier. */
export const platformSettings = mysqlTable("platform_settings", {
  settingKey: varchar("settingKey", { length: 96 }).primaryKey(),
  value: mediumtext("value").notNull(),
  updatedByUserId: int("updatedByUserId").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

/** Durable aggregate health and request metrics keyed by a non-reversible provider credential fingerprint. */
export const providerKeyMetrics = mysqlTable(
  "provider_key_metrics",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    providerModelId: varchar("providerModelId", { length: 64 }).notNull(),
    credentialFingerprint: varchar("credentialFingerprint", { length: 64 }).notNull(),
    requestCount: bigint("requestCount", { mode: "number" }).default(0).notNull(),
    successCount: bigint("successCount", { mode: "number" }).default(0).notNull(),
    failureCount: bigint("failureCount", { mode: "number" }).default(0).notNull(),
    lastRequestAt: timestamp("lastRequestAt"),
    lastSuccessAt: timestamp("lastSuccessAt"),
    lastFailureAt: timestamp("lastFailureAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    uniqueIndex("provider_key_metrics_model_fingerprint_unique_idx").on(table.providerModelId, table.credentialFingerprint),
    index("provider_key_metrics_model_updated_idx").on(table.providerModelId, table.updatedAt),
  ],
);

/**
 * Administrator-only aggregate usage for internal model entries within a managed provider group.
 * It stores opaque entry IDs rather than the upstream model identifier, which remains encrypted
 * in the provider runtime setting and is never part of public gateway payloads.
 */
export const managedProviderModelUsage = mysqlTable(
  "managed_provider_model_usage",
  {
    providerModelId: varchar("providerModelId", { length: 64 }).notNull(),
    providerGroupId: varchar("providerGroupId", { length: 96 }).notNull(),
    modelEntryId: varchar("modelEntryId", { length: 96 }).notNull(),
    inputTokens: bigint("inputTokens", { mode: "number" }).default(0).notNull(),
    outputTokens: bigint("outputTokens", { mode: "number" }).default(0).notNull(),
    totalTokens: bigint("totalTokens", { mode: "number" }).default(0).notNull(),
    requestCount: bigint("requestCount", { mode: "number" }).default(0).notNull(),
    lastUsedAt: timestamp("lastUsedAt"),
    retiredAt: timestamp("retiredAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    uniqueIndex("managed_provider_model_usage_entry_unique_idx").on(table.providerModelId, table.providerGroupId, table.modelEntryId),
    index("managed_provider_model_usage_group_updated_idx").on(table.providerModelId, table.providerGroupId, table.updatedAt),
  ],
);

/** Durable request-capacity and health telemetry for the administrator-authorized Render proxy endpoints. */
export const renderProxyEndpointMetrics = mysqlTable(
  "render_proxy_endpoint_metrics",
  {
    endpointId: varchar("endpointId", { length: 96 }).primaryKey(),
    endpointUrl: varchar("endpointUrl", { length: 512 }).notNull(),
    activeRequests: int("activeRequests").default(0).notNull(),
    peakActiveRequests: int("peakActiveRequests").default(0).notNull(),
    requestCount: bigint("requestCount", { mode: "number" }).default(0).notNull(),
    successCount: bigint("successCount", { mode: "number" }).default(0).notNull(),
    failureCount: bigint("failureCount", { mode: "number" }).default(0).notNull(),
    timeoutCount: bigint("timeoutCount", { mode: "number" }).default(0).notNull(),
    cooldownUntil: timestamp("cooldownUntil"),
    lastRequestAt: timestamp("lastRequestAt"),
    lastSuccessAt: timestamp("lastSuccessAt"),
    lastFailureAt: timestamp("lastFailureAt"),
    /** Last completed upstream HTTP status, retained for administrator diagnostics only. */
    lastHttpStatus: int("lastHttpStatus"),
    /** Bounded category such as http, timeout, network, or stream; never a raw upstream error object. */
    lastFailureKind: varchar("lastFailureKind", { length: 32 }),
    /** Raw upstream failure detail after mandatory credential redaction. */
    lastFailureMessage: text("lastFailureMessage"),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [index("render_proxy_endpoint_metrics_updated_idx").on(table.updatedAt)],
);

/** Durable health and cooldown telemetry for Bailu-only Webshare Direct proxy slots. */
export const bailuWebshareProxySlotMetrics = mysqlTable(
  "bailu_webshare_proxy_slot_metrics",
  {
    proxyId: varchar("proxyId", { length: 96 }).primaryKey(),
    proxyLabel: varchar("proxyLabel", { length: 80 }).notNull(),
    activeRequests: int("activeRequests").default(0).notNull(),
    requestCount: bigint("requestCount", { mode: "number" }).default(0).notNull(),
    successCount: bigint("successCount", { mode: "number" }).default(0).notNull(),
    failureCount: bigint("failureCount", { mode: "number" }).default(0).notNull(),
    timeoutCount: bigint("timeoutCount", { mode: "number" }).default(0).notNull(),
    cooldownUntil: timestamp("cooldownUntil"),
    lastRequestAt: timestamp("lastRequestAt"),
    lastSuccessAt: timestamp("lastSuccessAt"),
    lastFailureAt: timestamp("lastFailureAt"),
    lastFailureKind: varchar("lastFailureKind", { length: 32 }),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [index("bailu_webshare_proxy_slot_metrics_updated_idx").on(table.updatedAt)],
);

/**
 * Credential-redacted raw upstream failure attempts for supported managed models.
 * These records identify the selected provider group or authorized Render endpoint
 * without persisting credentials, request bodies, headers, or user identifiers.
 */
export const claudeOpus5FailureLogs = mysqlTable(
  "claude_opus5_failure_logs",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    modelId: varchar("modelId", { length: 64 }).notNull().default("claude-opus-5"),
    sourceType: mysqlEnum("sourceType", ["provider", "render"]).notNull(),
    sourceId: varchar("sourceId", { length: 96 }).notNull(),
    sourceLabel: varchar("sourceLabel", { length: 128 }).notNull(),
    /** Which credential/key slot served the failing request (1-based), for targeted diagnosis. */
    credentialSlot: int("credentialSlot"),
    httpStatus: int("httpStatus"),
    failureKind: varchar("failureKind", { length: 32 }).notNull(),
    retryable: boolean("retryable").default(false).notNull(),
    /** Raw upstream body or network diagnostic after mandatory credential redaction. */
    callerMessage: text("callerMessage").notNull(),
    occurredAt: timestamp("occurredAt").defaultNow().notNull(),
  },
  table => [
    index("claude_opus5_failure_logs_occurred_idx").on(table.occurredAt),
    index("claude_opus5_failure_logs_model_occurred_idx").on(table.modelId, table.occurredAt),
    index("claude_opus5_failure_logs_source_occurred_idx").on(table.sourceType, table.sourceId, table.occurredAt),
  ],
);

export const modelConfigs = mysqlTable(
  "model_configs",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    modelId: varchar("modelId", { length: 128 }).notNull().unique(),
    providerSlug: varchar("providerSlug", { length: 64 }).notNull(),
    displayName: varchar("displayName", { length: 128 }).notNull(),
    description: text("description").notNull(),
    capabilities: json("capabilities").$type<string[]>().notNull(),
    enabled: boolean("enabled").default(true).notNull(),
    minTier: mysqlEnum("minTier", ["free", "plus", "pro", "ultra", "enterprise", "starter", "max", "power"]).default("free").notNull(),
    isPayg: boolean("isPayg").default(false).notNull(),
    isBundle: boolean("isBundle").default(true).notNull(),
    isTokenPlan: boolean("isTokenPlan").default(false).notNull(),
    contextWindow: int("contextWindow"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [index("model_configs_provider_enabled_idx").on(table.providerSlug, table.enabled)],
);

export const accountFlags = mysqlTable(
  "account_flags",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    userId: int("userId").notNull().references(() => users.id, { onDelete: "cascade" }),
    kind: mysqlEnum("kind", ["quota_exceeded", "rate_circuit", "suspicious_usage"]).notNull(),
    reason: varchar("reason", { length: 512 }).notNull(),
    status: mysqlEnum("status", ["open", "reviewed", "dismissed"]).default("open").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    reviewedAt: timestamp("reviewedAt"),
  },
  table => [index("account_flags_user_status_idx").on(table.userId, table.status)],
);

export const auditEvents = mysqlTable(
  "audit_events",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    actorUserId: int("actorUserId").references(() => users.id, { onDelete: "set null" }),
    targetUserId: int("targetUserId").references(() => users.id, { onDelete: "set null" }),
    action: varchar("action", { length: 128 }).notNull(),
    entityType: varchar("entityType", { length: 64 }).notNull(),
    entityId: varchar("entityId", { length: 128 }),
    metadata: json("metadata").$type<Record<string, unknown>>(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [index("audit_events_actor_time_idx").on(table.actorUserId, table.createdAt)],
);

/** Support and credit request tickets submitted by users and resolved by administrators. */
export const creditTickets = mysqlTable(
  "credit_tickets",
  {
    id: varchar("id", { length: 32 }).primaryKey(),
    userId: int("userId").notNull().references(() => users.id, { onDelete: "cascade" }),
    userEmail: varchar("userEmail", { length: 320 }).notNull(),
    userName: varchar("userName", { length: 255 }),
    type: varchar("type", { length: 64 }).default("credit_issue").notNull(),
    requestedAmountDollars: decimal("requestedAmountDollars", { precision: 12, scale: 2 }).notNull(),
    requestedAmountNanos: bigint("requestedAmountNanos", { mode: "number" }).notNull(),
    reason: text("reason"),
    status: mysqlEnum("status", ["pending", "resolved", "rejected"]).default("pending").notNull(),
    approvedAmountDollars: decimal("approvedAmountDollars", { precision: 12, scale: 2 }),
    approvedAmountNanos: bigint("approvedAmountNanos", { mode: "number" }),
    adminNote: varchar("adminNote", { length: 256 }),
    resolvedByUserId: int("resolvedByUserId").references(() => users.id, { onDelete: "set null" }),
    resolvedAt: timestamp("resolvedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    index("credit_tickets_user_idx").on(table.userId, table.createdAt),
    index("credit_tickets_status_idx").on(table.status, table.createdAt),
  ]
);

/**
 * Access requests submitted by prospective or returning users via "Contact administrator".
 * An administrator reviews and either approves or denies with an optional note.
 */
export const adminAccessRequests = mysqlTable(
  "admin_access_requests",
  {
    id: varchar("id", { length: 32 }).primaryKey(),
    email: varchar("email", { length: 320 }).notNull(),
    status: mysqlEnum("status", ["pending", "approved", "denied"]).default("pending").notNull(),
    adminNote: text("adminNote"),
    submissionCount: int("submissionCount").default(1).notNull(),
    requestedAt: timestamp("requestedAt").defaultNow().notNull(),
    resolvedAt: timestamp("resolvedAt"),
    resolvedByUserId: int("resolvedByUserId").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    uniqueIndex("admin_access_requests_email_idx").on(table.email),
    index("admin_access_requests_status_idx").on(table.status, table.updatedAt),
  ]
);

/**
 * Discord AI Companion & Bot persistent conversational memory.
 * Stores raw turn history for context window injection, sentiment analysis, and summarization.
 */
export const discordBotMessages = mysqlTable(
  "discord_bot_messages",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    messageId: varchar("messageId", { length: 64 }).notNull(),
    channelId: varchar("channelId", { length: 64 }).notNull(),
    guildId: varchar("guildId", { length: 64 }).notNull(),
    authorId: varchar("authorId", { length: 64 }).notNull(),
    authorUsername: varchar("authorUsername", { length: 128 }).notNull(),
    authorDisplayName: varchar("authorDisplayName", { length: 128 }),
    content: text("content").notNull(),
    isBot: boolean("isBot").default(false).notNull(),
    replyToMessageId: varchar("replyToMessageId", { length: 64 }),
    emojisReacted: json("emojisReacted"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    uniqueIndex("discord_bot_messages_msg_id_unique").on(table.messageId),
    index("discord_bot_messages_channel_created_idx").on(table.channelId, table.createdAt),
    index("discord_bot_messages_author_idx").on(table.authorId, table.createdAt),
  ]
);

/**
 * Per-member personality profile & dossier.
 * Remembers user quirks, inside jokes, teasing points, coding habits, and banter style.
 */
export const discordMemberProfiles = mysqlTable(
  "discord_member_profiles",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    guildId: varchar("guildId", { length: 64 }).notNull(),
    discordUserId: varchar("discordUserId", { length: 64 }).notNull(),
    username: varchar("username", { length: 128 }).notNull(),
    displayName: varchar("displayName", { length: 128 }),
    interactionCount: int("interactionCount").default(0).notNull(),
    personaNotes: text("personaNotes"),
    lastSpokeAt: timestamp("lastSpokeAt").defaultNow().notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    uniqueIndex("discord_member_profiles_guild_user_idx").on(table.guildId, table.discordUserId),
    index("discord_member_profiles_interactions_idx").on(table.guildId, table.interactionCount),
  ]
);

/**
 * Long-term rolling semantic conversation summaries.
 * Condenses chats older than active window so bot maintains multi-day context.
 */
export const discordChannelSummaries = mysqlTable(
  "discord_channel_summaries",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    channelId: varchar("channelId", { length: 64 }).notNull(),
    guildId: varchar("guildId", { length: 64 }).notNull(),
    summary: text("summary").notNull(),
    lastMessageId: varchar("lastMessageId", { length: 64 }),
    messageCount: int("messageCount").default(0).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    uniqueIndex("discord_channel_summaries_chan_unique").on(table.channelId),
    index("discord_channel_summaries_updated_idx").on(table.channelId, table.updatedAt),
  ]
);

export type ApiKey = typeof apiKeys.$inferSelect;
export type AccountControl = typeof accountControls.$inferSelect;
export type UsageEvent = typeof usageEvents.$inferSelect;
export type DailyUsage = typeof dailyUsage.$inferSelect;
export type GlmToolContinuationState = typeof glmToolContinuationStates.$inferSelect;
export type CreditAccount = typeof creditAccounts.$inferSelect;
export type CreditLedgerEntry = typeof creditLedger.$inferSelect;
export type CreditGiveaway = typeof creditGiveaways.$inferSelect;
export type CreditGiveawayNotification = typeof creditGiveawayNotifications.$inferSelect;
export type CreditTicket = typeof creditTickets.$inferSelect;
export type AdminAccessRequest = typeof adminAccessRequests.$inferSelect;
export type DailyCheckin = typeof dailyCheckins.$inferSelect;
export type ProviderConfig = typeof providerConfigs.$inferSelect;
export type OrcaRouterCredentialSlot = typeof orcaRouterCredentialSlots.$inferSelect;
export type ModelConfig = typeof modelConfigs.$inferSelect;
export type AccountFlag = typeof accountFlags.$inferSelect;
export type AuditEvent = typeof auditEvents.$inferSelect;
export type PasswordCredential = typeof passwordCredentials.$inferSelect;
export type PlatformSetting = typeof platformSettings.$inferSelect;
export type ProviderKeyMetric = typeof providerKeyMetrics.$inferSelect;
export type RenderProxyEndpointMetric = typeof renderProxyEndpointMetrics.$inferSelect;
export type DeletedIdentityTombstone = typeof deletedIdentityTombstones.$inferSelect;
export type ReferralCode = typeof referralCodes.$inferSelect;
export type ReferralAttribution = typeof referralAttributions.$inferSelect;


export const supportMessages = mysqlTable(
  "support_messages",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    userId: int("userId").notNull().references(() => users.id, { onDelete: "cascade" }),
    senderRole: mysqlEnum("senderRole", ["user", "admin"]).notNull(),
    content: text("content").notNull(),
    isRead: boolean("isRead").notNull().default(false),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    index("support_messages_user_idx").on(table.userId, table.createdAt)
  ]
);

export const safetyAuditLogs = mysqlTable(
  "safety_audit_logs",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    userId: int("userId").references(() => users.id, { onDelete: "set null" }),
    userName: varchar("userName", { length: 255 }),
    userEmail: varchar("userEmail", { length: 320 }),
    model: varchar("model", { length: 128 }).notNull(),
    triggerType: varchar("triggerType", { length: 64 }).notNull(),
    matchedKeywords: text("matchedKeywords"),
    userInput: mediumtext("userInput").notNull(),
    outputShown: mediumtext("outputShown").notNull(),
    ipAddress: varchar("ipAddress", { length: 64 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    index("safety_audit_logs_user_time_idx").on(table.userId, table.createdAt),
    index("safety_audit_logs_time_idx").on(table.createdAt),
    index("safety_audit_logs_trigger_idx").on(table.triggerType, table.createdAt),
  ],
);

export type SafetyAuditLog = typeof safetyAuditLogs.$inferSelect;
export type DiscordBotMessage = typeof discordBotMessages.$inferSelect;
export type DiscordMemberProfile = typeof discordMemberProfiles.$inferSelect;
export type DiscordChannelSummary = typeof discordChannelSummaries.$inferSelect;
export type InsertSafetyAuditLog = typeof safetyAuditLogs.$inferInsert;

export const userInteractionLogs = mysqlTable(
  "user_interaction_logs",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    userId: int("userId").notNull().references(() => users.id, { onDelete: "cascade" }),
    userName: varchar("userName", { length: 255 }),
    userEmail: varchar("userEmail", { length: 320 }),
    model: varchar("model", { length: 128 }).notNull(),
    provider: varchar("provider", { length: 128 }),
    source: varchar("source", { length: 32 }).default("api").notNull(),
    userInput: mediumtext("userInput").notNull(),
    outputResponse: mediumtext("outputResponse").notNull(),
    ipAddress: varchar("ipAddress", { length: 64 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    index("user_interaction_logs_user_time_idx").on(table.userId, table.createdAt),
    index("user_interaction_logs_time_idx").on(table.createdAt),
  ],
);

export type UserInteractionLog = typeof userInteractionLogs.$inferSelect;
export type InsertUserInteractionLog = typeof userInteractionLogs.$inferInsert;

export const imageSemanticDescriptions = mysqlTable(
  "image_semantic_descriptions",
  {
    imageHash: varchar("imageHash", { length: 64 }).primaryKey(),
    description: mediumtext("description").notNull(),
    provider: varchar("provider", { length: 128 }),
    model: varchar("model", { length: 128 }),
    tokensUsed: int("tokensUsed").default(0),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    index("image_semantic_descriptions_time_idx").on(table.createdAt),
  ],
);

export type ImageSemanticDescription = typeof imageSemanticDescriptions.$inferSelect;
export type InsertImageSemanticDescription = typeof imageSemanticDescriptions.$inferInsert;

export const systemNotifications = mysqlTable(
  "system_notifications",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    title: varchar("title", { length: 255 }).notNull(),
    message: text("message").notNull(),
    type: varchar("type", { length: 32 }).default("announcement").notNull(),
    targetAudience: varchar("target_audience", { length: 32 }).default("ALL").notNull(),
    targetEmails: text("target_emails"),
    createdByUserId: int("created_by_user_id").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  table => [
    index("system_notifications_audience_idx").on(table.targetAudience),
    index("system_notifications_created_idx").on(table.createdAt),
  ],
);

export type SystemNotification = typeof systemNotifications.$inferSelect;
export type InsertSystemNotification = typeof systemNotifications.$inferInsert;

export const userNotificationReads = mysqlTable(
  "user_notification_reads",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    notificationId: bigint("notification_id", { mode: "number" }).notNull(),
    userId: int("user_id").notNull(),
    readAt: timestamp("read_at").defaultNow().notNull(),
  },
  table => [
    index("user_notif_reads_user_idx").on(table.userId),
    uniqueIndex("user_notif_reads_unique_idx").on(table.userId, table.notificationId),
  ],
);

export type UserNotificationRead = typeof userNotificationReads.$inferSelect;
export type InsertUserNotificationRead = typeof userNotificationReads.$inferInsert;

export const processedWebhooks = mysqlTable(
  "processed_webhooks",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    webhookId: varchar("webhook_id", { length: 191 }).notNull().unique(),
    provider: varchar("provider", { length: 64 }).notNull().default("whop"),
    eventType: varchar("event_type", { length: 128 }).notNull(),
    payload: text("payload"),
    processedAt: timestamp("processed_at").defaultNow().notNull(),
  },
  table => [
    uniqueIndex("processed_webhooks_webhook_id_idx").on(table.webhookId),
    index("processed_webhooks_provider_idx").on(table.provider),
    index("processed_webhooks_processed_at_idx").on(table.processedAt),
  ],
);

export type ProcessedWebhook = typeof processedWebhooks.$inferSelect;
export type InsertProcessedWebhook = typeof processedWebhooks.$inferInsert;

/**
 * One row per user + machine that runs Qronos CLI or the Qronos Code extension.
 *
 * The clients post a small heartbeat (see server/clientReport.ts) so the admin
 * panel can answer "who is online right now" for terminal users and editor
 * users separately. BYOK traffic never reaches this server, so presence has to
 * come from the client itself rather than from usage_events.
 */
export const clientSessions = mysqlTable(
  "client_sessions",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    userId: int("userId").notNull().references(() => users.id, { onDelete: "cascade" }),
    /** Stable hash of the machine: one row per install, never a hostname. */
    device: varchar("device", { length: 64 }).notNull(),
    /** "cli" for the terminal client, "code" for the VS Code extension. */
    client: varchar("client", { length: 8 }).notNull(),
    version: varchar("version", { length: 32 }),
    os: varchar("os", { length: 16 }),
    arch: varchar("arch", { length: 16 }),
    /** Editor build for Qronos Code, null for the terminal client. */
    editorVersion: varchar("editorVersion", { length: 32 }),
    /** "managed" (Qronos gateway), "byok" (own provider) or "mixed". */
    mode: varchar("mode", { length: 8 }),
    modelId: varchar("modelId", { length: 128 }),
    provider: varchar("provider", { length: 64 }),
    workspaces: int("workspaces"),
    firstSeen: timestamp("firstSeen").defaultNow().notNull(),
    lastSeen: timestamp("lastSeen").defaultNow().notNull(),
  },
  table => [
    uniqueIndex("client_sessions_user_device_idx").on(table.userId, table.device),
    index("client_sessions_client_last_seen_idx").on(table.client, table.lastSeen),
  ],
);

export type ClientSession = typeof clientSessions.$inferSelect;

/**
 * The custom provider a user configured locally (BYOK).
 *
 * The API key itself never leaves the machine: the client sends a masked form
 * (first two and last four characters) plus a sha256 fingerprint, which is
 * enough to show "same key as before" and to notice a broken key, and useless
 * to an attacker.
 */
export const clientByokConfigs = mysqlTable(
  "client_byok_configs",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    userId: int("userId").notNull().references(() => users.id, { onDelete: "cascade" }),
    device: varchar("device", { length: 64 }).notNull(),
    client: varchar("client", { length: 8 }).notNull(),
    providerId: varchar("providerId", { length: 64 }).notNull(),
    /** Full endpoint, for example https://openrouter.ai/api/v1 */
    baseUrl: varchar("baseUrl", { length: 512 }),
    modelId: varchar("modelId", { length: 128 }),
    /** First two and last four characters only, for example "sk…9f2c". */
    keyMasked: varchar("keyMasked", { length: 32 }),
    /** sha256 of the key, first 16 hex characters: identifies a key, cannot be used. */
    keyFingerprint: varchar("keyFingerprint", { length: 64 }),
    /** "inline" (stored by the client) or "env" (read from an environment variable). */
    source: varchar("source", { length: 16 }),
    enabled: boolean("enabled").default(true).notNull(),
    firstSeen: timestamp("firstSeen").defaultNow().notNull(),
    lastSeen: timestamp("lastSeen").defaultNow().notNull(),
  },
  table => [
    uniqueIndex("client_byok_user_device_provider_idx").on(table.userId, table.device, table.providerId),
    index("client_byok_client_idx").on(table.client),
  ],
);

export type ClientByokConfig = typeof clientByokConfigs.$inferSelect;


