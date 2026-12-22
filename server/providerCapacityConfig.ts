import { eq } from "drizzle-orm";
import { platformSettings } from "../drizzle/schema";
import { bustCache, cached, getCachedSync } from "./memoryCache";
import { getRedisClient } from "./redisSharedState";

// Admin-controlled provider concurrency and queue settings.
// Stored in platform_settings and mirrored to Redis so multiple app replicas
// pick up changes quickly. Environment variables stay as safe defaults.

export const PROVIDER_CAPACITY_SETTING_KEY = "provider_capacity_config_v1";
const REDIS_CONFIG_KEY = "qronos:v1:provider_capacity:v1";
const CONFIG_CACHE_KEY = "provider_capacity_config_v1";
const CONFIG_CACHE_TTL_MS = 3000;

export type ProviderCapacityOverride = {
  maxConcurrentPerKey?: number;
  queueWaitMs?: number;
};

export type StoredProviderCapacityConfig = {
  maxConcurrentPerKey: number | null;
  queueWaitMs: number | null;
  providers: Record<string, ProviderCapacityOverride>;
  updatedAt: string | null;
};

export type ProviderCapacityConfigView = {
  defaults: { maxConcurrentPerKey: number; queueWaitMs: number };
  effective: { maxConcurrentPerKey: number; queueWaitMs: number };
  config: StoredProviderCapacityConfig;
};

export type EffectiveProviderCapacity = {
  maxConcurrentPerKey: number;
  queueWaitMs: number;
};

export function envProviderKeyMaxConcurrent(): number {
  const value = Number(process.env.QRONOS_PROVIDER_KEY_MAX_CONCURRENT ?? 50);
  return Number.isFinite(value) && value >= 1 ? Math.trunc(value) : 50;
}

export function envProviderQueueWaitMs(): number {
  const value = Number(process.env.QRONOS_PROVIDER_QUEUE_WAIT_MS ?? 10_000);
  return Number.isFinite(value) && value >= 0 ? Math.trunc(value) : 10_000;
}

function emptyStoredConfig(): StoredProviderCapacityConfig {
  return { maxConcurrentPerKey: null, queueWaitMs: null, providers: {}, updatedAt: null };
}

function clampLimit(value: unknown, min: number, max: number): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function normalizeStored(raw: unknown): StoredProviderCapacityConfig {
  if (!raw || typeof raw !== "object") return emptyStoredConfig();
  const source = raw as Record<string, unknown>;
  const providers: Record<string, ProviderCapacityOverride> = {};
  if (source.providers && typeof source.providers === "object") {
    for (const [rawSlug, rawOverride] of Object.entries(source.providers as Record<string, unknown>)) {
      const slug = rawSlug.trim();
      if (!slug || !rawOverride || typeof rawOverride !== "object") continue;
      const item = rawOverride as Record<string, unknown>;
      const override: ProviderCapacityOverride = {};
      const max = clampLimit(item.maxConcurrentPerKey, 1, 2000);
      const wait = clampLimit(item.queueWaitMs, 0, 120_000);
      if (max !== null) override.maxConcurrentPerKey = max;
      if (wait !== null) override.queueWaitMs = wait;
      if (Object.keys(override).length > 0) providers[slug] = override;
    }
  }
  return {
    maxConcurrentPerKey: clampLimit(source.maxConcurrentPerKey, 1, 2000),
    queueWaitMs: clampLimit(source.queueWaitMs, 0, 120_000),
    providers,
    updatedAt: typeof source.updatedAt === "string" ? source.updatedAt : null,
  };
}

async function loadStoredConfig(): Promise<StoredProviderCapacityConfig> {
  return await cached(CONFIG_CACHE_KEY, CONFIG_CACHE_TTL_MS, async () => {
    const redis = getRedisClient();
    if (redis) {
      try {
        const raw = await redis.get(REDIS_CONFIG_KEY);
        if (raw) return normalizeStored(JSON.parse(raw));
      } catch {
        // fall through to DB
      }
    }
    try {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) return emptyStoredConfig();
      const row = (await db
        .select({ value: platformSettings.value })
        .from(platformSettings)
        .where(eq(platformSettings.settingKey, PROVIDER_CAPACITY_SETTING_KEY))
        .limit(1))[0];
      if (!row?.value) return emptyStoredConfig();
      const parsed = normalizeStored(JSON.parse(row.value));
      if (redis) {
        void redis.set(REDIS_CONFIG_KEY, JSON.stringify(parsed), "EX", 60).catch(() => undefined);
      }
      return parsed;
    } catch {
      return emptyStoredConfig();
    }
  });
}

export async function getProviderCapacityConfig(): Promise<ProviderCapacityConfigView> {
  const config = await loadStoredConfig();
  const defaults = {
    maxConcurrentPerKey: envProviderKeyMaxConcurrent(),
    queueWaitMs: envProviderQueueWaitMs(),
  };
  return {
    defaults,
    effective: {
      maxConcurrentPerKey: config.maxConcurrentPerKey ?? defaults.maxConcurrentPerKey,
      queueWaitMs: config.queueWaitMs ?? defaults.queueWaitMs,
    },
    config,
  };
}

export async function getProviderCapacityFor(providerSlug: string): Promise<EffectiveProviderCapacity> {
  // Never block an inference request on a settings DB/Redis read. Use the
  // cached config when present, otherwise use env defaults and refresh in the
  // background for the next request.
  let stored = getCachedSync<StoredProviderCapacityConfig>(CONFIG_CACHE_KEY);
  if (!stored) {
    void loadStoredConfig().catch(() => undefined);
    stored = emptyStoredConfig();
  }
  const defaults = {
    maxConcurrentPerKey: envProviderKeyMaxConcurrent(),
    queueWaitMs: envProviderQueueWaitMs(),
  };
  const slug = String(providerSlug || "").trim();
  const override = stored.providers[slug];
  return {
    maxConcurrentPerKey: override?.maxConcurrentPerKey ?? stored.maxConcurrentPerKey ?? defaults.maxConcurrentPerKey,
    queueWaitMs: override?.queueWaitMs ?? stored.queueWaitMs ?? defaults.queueWaitMs,
  };
}

export async function updateProviderCapacityConfig(input: {
  maxConcurrentPerKey?: number | null;
  queueWaitMs?: number | null;
  providers?: Array<{
    providerSlug: string;
    maxConcurrentPerKey?: number | null;
    queueWaitMs?: number | null;
  }>;
}, actorUserId: number): Promise<ProviderCapacityConfigView> {
  const providers: Record<string, ProviderCapacityOverride> = {};
  for (const entry of input.providers ?? []) {
    const slug = String(entry.providerSlug || "").trim();
    if (!slug) continue;
    const override: ProviderCapacityOverride = {};
    const max = clampLimit(entry.maxConcurrentPerKey, 1, 2000);
    const wait = clampLimit(entry.queueWaitMs, 0, 120_000);
    if (max !== null) override.maxConcurrentPerKey = max;
    if (wait !== null) override.queueWaitMs = wait;
    if (Object.keys(override).length > 0) providers[slug] = override;
  }
  const stored: StoredProviderCapacityConfig = {
    maxConcurrentPerKey: clampLimit(input.maxConcurrentPerKey, 1, 2000),
    queueWaitMs: clampLimit(input.queueWaitMs, 0, 120_000),
    providers,
    updatedAt: new Date().toISOString(),
  };
  const { getDb } = await import("./db");
  const db = await getDb();
  if (!db) throw new Error("Database is unavailable, so provider capacity settings were not saved.");
  const now = new Date();
  const value = JSON.stringify(stored);
  await db.insert(platformSettings).values({
    settingKey: PROVIDER_CAPACITY_SETTING_KEY,
    value,
    updatedByUserId: actorUserId,
  }).onDuplicateKeyUpdate({
    set: { value, updatedByUserId: actorUserId, updatedAt: now },
  });
  const redis = getRedisClient();
  if (redis) {
    await redis.set(REDIS_CONFIG_KEY, value, "EX", 60).catch(() => undefined);
  }
  bustCache(CONFIG_CACHE_KEY);
  return await getProviderCapacityConfig();
}

export function resetProviderCapacityConfigCacheForTests(): void {
  bustCache(CONFIG_CACHE_KEY);
}
