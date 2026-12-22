import Redis from "ioredis";
import { recordRedisError } from "./observability";

let client: Redis | null = null;
let lastErrorLogAt = 0;

const KEY_PREFIX = "qronos:v1:";
const COMMAND_TIMEOUT_MS = 1500;

function logRedisError(message: string) {
  recordRedisError();
  const now = Date.now();
  if (now - lastErrorLogAt < 30_000) return;
  lastErrorLogAt = now;
  console.warn(`[redis] ${message}`);
}

export function isRedisConfigured(): boolean {
  return Boolean(process.env.REDIS_URL?.trim());
}

export function getRedisClient(): Redis | null {
  const url = process.env.REDIS_URL?.trim();
  if (!url) return null;
  if (!client) {
    client = new Redis(url, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      connectTimeout: 1500,
      commandTimeout: COMMAND_TIMEOUT_MS,
      enableReadyCheck: false,
      retryStrategy: times => Math.min(200 * Math.max(1, times), 2000),
    });
    client.on("error", err => logRedisError(err?.message || "connection error"));
  }
  return client;
}

export function getRedisStatus(): { configured: boolean; ready: boolean } {
  return {
    configured: isRedisConfigured(),
    ready: Boolean(client && client.status === "ready"),
  };
}

export async function closeRedisClient(): Promise<void> {
  if (!client) return;
  const current = client;
  client = null;
  try {
    await current.quit();
  } catch {
    try { current.disconnect(); } catch {}
  }
}

async function redisCommand<T>(run: (redis: Redis) => Promise<T>): Promise<T | null> {
  const redis = getRedisClient();
  if (!redis) return null;
  try {
    return await run(redis);
  } catch (error: any) {
    logRedisError(error?.message || "command failed");
    return null;
  }
}

const SLIDING_WINDOW_SCRIPT = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]
redis.call("ZREMRANGEBYSCORE", key, "-inf", now - windowMs)
local count = redis.call("ZCARD", key)
if count >= limit then
  local oldest = redis.call("ZRANGE", key, 0, 0, "WITHSCORES")
  local oldestScore = now
  if #oldest >= 2 then oldestScore = tonumber(oldest[2]) end
  return {0, count, oldestScore}
end
redis.call("ZADD", key, now, member)
redis.call("PEXPIRE", key, windowMs + 1000)
return {1, count + 1, 0}
`;

const ACQUIRE_PARTNER_CONCURRENCY_SCRIPT = `
local partnerKey = KEYS[1]
local userKey = KEYS[2]
local now = tonumber(ARGV[1])
local leaseMs = tonumber(ARGV[2])
local partnerLimit = tonumber(ARGV[3])
local userLimit = tonumber(ARGV[4])
local member = ARGV[5]
redis.call("ZREMRANGEBYSCORE", partnerKey, "-inf", now)
redis.call("ZREMRANGEBYSCORE", userKey, "-inf", now)
if redis.call("ZCARD", partnerKey) >= partnerLimit then return 0 end
if redis.call("ZCARD", userKey) >= userLimit then return 0 end
local expiresAt = now + leaseMs
redis.call("ZADD", partnerKey, expiresAt, member)
redis.call("ZADD", userKey, expiresAt, member)
redis.call("PEXPIRE", partnerKey, leaseMs + 1000)
redis.call("PEXPIRE", userKey, leaseMs + 1000)
return 1
`;

const RELEASE_PARTNER_CONCURRENCY_SCRIPT = `
redis.call("ZREM", KEYS[1], ARGV[1])
redis.call("ZREM", KEYS[2], ARGV[1])
return 1
`;

const ACQUIRE_PROVIDER_SLOT_SCRIPT = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local leaseMs = tonumber(ARGV[2])
local max = tonumber(ARGV[3])
local member = ARGV[4]
redis.call("ZREMRANGEBYSCORE", key, "-inf", now)
if redis.call("ZCARD", key) >= max then return 0 end
redis.call("ZADD", key, now + leaseMs, member)
redis.call("PEXPIRE", key, leaseMs + 1000)
return 1
`;

const RELEASE_PROVIDER_SLOT_SCRIPT = `
redis.call("ZREM", KEYS[1], ARGV[1])
return 1
`;

export async function redisSlidingWindow(
  key: string,
  windowMs: number,
  limit: number,
  member: string,
  now = Date.now(),
): Promise<{ allowed: boolean; count: number; retryAfterSeconds: number } | null> {
  const result = await redisCommand(redis =>
    redis.eval(
      SLIDING_WINDOW_SCRIPT,
      1,
      KEY_PREFIX + key,
      String(now),
      String(windowMs),
      String(limit),
      member,
    ) as Promise<unknown>,
  );
  if (!result || !Array.isArray(result)) return null;
  const allowed = Number(result[0]) === 1;
  const count = Number(result[1]) || 0;
  const oldest = Number(result[2]) || now;
  return {
    allowed,
    count,
    retryAfterSeconds: allowed ? 0 : Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000)),
  };
}

export async function redisAcquirePartnerConcurrency(
  partnerId: number,
  endUserId: string,
  partnerLimit: number,
  userLimit: number,
  member: string,
  leaseMs = 30 * 60_000,
  now = Date.now(),
): Promise<boolean | null> {
  const partnerKey = `${KEY_PREFIX}partner:${partnerId}:active`;
  const userKey = `${KEY_PREFIX}partner:${partnerId}:user:${endUserId}:active`;
  const result = await redisCommand(redis =>
    redis.eval(
      ACQUIRE_PARTNER_CONCURRENCY_SCRIPT,
      2,
      partnerKey,
      userKey,
      String(now),
      String(leaseMs),
      String(partnerLimit),
      String(userLimit),
      member,
    ) as Promise<unknown>,
  );
  if (result === null || result === undefined) return null;
  return Number(result) === 1;
}

export async function redisReleasePartnerConcurrency(partnerId: number, endUserId: string, member: string): Promise<void> {
  const partnerKey = `${KEY_PREFIX}partner:${partnerId}:active`;
  const userKey = `${KEY_PREFIX}partner:${partnerId}:user:${endUserId}:active`;
  await redisCommand(redis =>
    redis.eval(RELEASE_PARTNER_CONCURRENCY_SCRIPT, 2, partnerKey, userKey, member) as Promise<unknown>,
  );
}

export async function redisIncrWaiting(key: string, ttlMs = 120_000): Promise<number | null> {
  const redisKey = `${KEY_PREFIX}${key}`;
  const result = await redisCommand(async redis => {
    const value = await redis.incr(redisKey);
    await redis.pexpire(redisKey, ttlMs);
    return value;
  });
  return result === null ? null : Number(result);
}

export async function redisDecrWaiting(key: string): Promise<void> {
  const redisKey = `${KEY_PREFIX}${key}`;
  await redisCommand(async redis => {
    const value = await redis.decr(redisKey);
    if (value <= 0) await redis.del(redisKey);
    return value;
  });
}

export async function redisAcquireProviderSlot(
  providerSlug: string,
  slot: number,
  maxConcurrent: number,
  member: string,
  leaseMs = 30 * 60_000,
  now = Date.now(),
): Promise<boolean | null> {
  const key = `${KEY_PREFIX}provider:${providerSlug}:${slot}:active`;
  const result = await redisCommand(redis =>
    redis.eval(
      ACQUIRE_PROVIDER_SLOT_SCRIPT,
      1,
      key,
      String(now),
      String(leaseMs),
      String(maxConcurrent),
      member,
    ) as Promise<unknown>,
  );
  if (result === null || result === undefined) return null;
  return Number(result) === 1;
}

export async function redisReleaseProviderSlot(providerSlug: string, slot: number, member: string): Promise<void> {
  const key = `${KEY_PREFIX}provider:${providerSlug}:${slot}:active`;
  await redisCommand(redis =>
    redis.eval(RELEASE_PROVIDER_SLOT_SCRIPT, 1, key, member) as Promise<unknown>,
  );
}
