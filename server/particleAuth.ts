import { randomUUID } from "node:crypto";
import { getRedisClient } from "./redisSharedState";
import { getCachedSync, setCached } from "./memoryCache";
import {
  PARTICLE_TOKEN_EXPIRING_WINDOW_MS,
  decodeParticleJwtClaims,
  getParticleRuntimeConfig,
  particleTokenStatus,
  resolveParticleAuthAnonKey,
  setStoredParticleRefreshError,
  updateStoredParticleTokens,
  type ParticleProviderConfig,
  type ParticleStoredConfig,
} from "./particleConfig";
import { extractParticleUpstreamError, redactParticleErrorText } from "./particleErrors";
import { recordParticleFailure } from "./particleFailures";

const PARTICLE_REFRESH_LOCK_KEY = "qronos:v1:particle:token-refresh-lock";
const PARTICLE_REFRESH_LOCK_TTL_MS = 25_000;
const PARTICLE_REFRESH_TIMEOUT_MS = 20_000;
const PARTICLE_TEST_TIMEOUT_MS = 45_000;
const PARTICLE_USAGE_CACHE_KEY = "particle_usage_cache";
const PARTICLE_USAGE_CACHE_TTL_MS = 60_000;

export type ParticleRequestIdentity = {
  conversationId: string;
  sessionId: string;
  threadId: string;
  windowId: string;
  turnId: string;
};

export type ParticleTokenRefreshResult = {
  accessToken: string;
  refreshToken: string;
  expiresAt: number | null;
};

export type ParticleUsageSummary = {
  periodDays: number;
  totalRequests: number;
  successfulRequests: number;
  failedRequests: number;
  totalTokensUsed: number;
  totalCost: number;
  totalImagesProcessed: number;
  modelsUsed: Record<string, number>;
  averageDailyRequests: number;
  averageDailyCost: number;
  fetchedAt: string;
};

export type ParticleConnectionTestResult = {
  ok: boolean;
  status: number;
  httpStatus: number | null;
  latencyMs: number;
  model: string;
  text?: string;
  error?: string;
};

export function generateParticleRequestIdentity(): ParticleRequestIdentity {
  return {
    conversationId: randomUUID(),
    sessionId: randomUUID(),
    threadId: randomUUID(),
    windowId: randomUUID(),
    turnId: randomUUID(),
  };
}

export function buildParticleRequestHeaders(
  config: ParticleProviderConfig,
  accessToken: string,
  identity: ParticleRequestIdentity,
  accept = "application/json",
): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken.replace(/[\r\n]+/g, "").trim()}`,
    "Content-Type": "application/json",
    Accept: accept,
    conversation_id: identity.conversationId,
    session_id: identity.sessionId,
    "thread-id": identity.threadId,
    "x-codex-window-id": identity.windowId,
    ...config.extraHeaders,
  };
  if (config.installationId) headers["x-codex-installation-id"] = config.installationId;
  if (config.originator) headers.originator = config.originator;
  if (config.clientVersion) headers.version = config.clientVersion;
  if (config.userAgent) headers["User-Agent"] = config.userAgent;
  return headers;
}

export function particleAuthSecrets(config: ParticleProviderConfig, extra: (string | null | undefined)[] = []): string[] {
  return [config.accessToken, config.refreshToken, config.authAnonKey, resolveParticleAuthAnonKey(config), ...extra]
    .filter((value): value is string => typeof value === "string" && value.length >= 4);
}

export function particleTokenEndpoint(authUrl: string): string {
  return `${authUrl.replace(/\/+$/, "")}/token?grant_type=refresh_token`;
}

async function readJsonSafely(response: Response): Promise<unknown> {
  const text = await response.text().catch(() => "");
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function finiteNumber(value: unknown, fallback = 0): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/** Performs the Supabase refresh-token exchange using Agentastic's public client flow. */
export async function fetchParticleTokenRefresh(
  config: ParticleProviderConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<ParticleTokenRefreshResult> {
  if (!config.refreshToken.trim()) throw new Error("Agentastic refresh token is not saved.");
  const anonKey = resolveParticleAuthAnonKey(config);
  if (!anonKey) throw new Error("Agentastic auth API key is not configured.");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PARTICLE_REFRESH_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetchImpl(particleTokenEndpoint(config.authUrl), {
      method: "POST",
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${anonKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": "Mozilla/5.0",
      },
      body: JSON.stringify({ refresh_token: config.refreshToken }),
      signal: controller.signal,
    });
  } catch (error) {
    if (controller.signal.aborted) throw new Error("Agentastic token refresh timed out.");
    throw new Error(`Agentastic token refresh network error: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    clearTimeout(timer);
  }
  const text = await response.text().catch(() => "");
  if (!response.ok) {
    throw new Error(extractParticleUpstreamError(response.status, text));
  }
  let data: Record<string, unknown>;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not object");
    data = parsed as Record<string, unknown>;
  } catch {
    throw new Error("Agentastic token refresh returned invalid JSON.");
  }
  const accessToken = typeof data.access_token === "string" ? data.access_token.trim() : "";
  if (!accessToken) throw new Error("Agentastic token refresh returned no access token.");
  const nextRefreshToken = typeof data.refresh_token === "string" && data.refresh_token.trim()
    ? data.refresh_token.trim()
    : config.refreshToken;
  let expiresAt: number | null = null;
  try {
    expiresAt = decodeParticleJwtClaims(accessToken).expMs;
  } catch {
    expiresAt = null;
  }
  if (expiresAt === null) {
    const expiresIn = finiteNumber(data.expires_in, 0);
    if (expiresIn > 0) expiresAt = Date.now() + expiresIn * 1000;
  }
  return { accessToken, refreshToken: nextRefreshToken, expiresAt };
}

async function acquireRedisRefreshLock(member: string): Promise<boolean | null> {
  const redis = getRedisClient();
  if (!redis) return null;
  try {
    const result = await redis.set(PARTICLE_REFRESH_LOCK_KEY, member, "PX", PARTICLE_REFRESH_LOCK_TTL_MS, "NX");
    return result === "OK";
  } catch {
    return null;
  }
}

async function releaseRedisRefreshLock(member: string): Promise<void> {
  const redis = getRedisClient();
  if (!redis) return;
  try {
    await redis.eval(
      'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end',
      1,
      PARTICLE_REFRESH_LOCK_KEY,
      member,
    );
  } catch {
    // Lock expires naturally after its TTL.
  }
}

async function waitForRefreshedToken(previous: ParticleProviderConfig): Promise<ParticleStoredConfig> {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 500));
    const latest = await getParticleRuntimeConfig({ fresh: true });
    if (
      latest.config.accessToken !== previous.accessToken &&
      latest.config.accessTokenExpiresAt !== previous.accessTokenExpiresAt
    ) {
      return latest;
    }
    if (latest.config.lastRefreshError) {
      throw new Error(latest.config.lastRefreshError);
    }
  }
  throw new Error("Another Particle token refresh is already running. Please retry shortly.");
}

let inflightParticleRefresh: Promise<ParticleStoredConfig> | null = null;

export async function refreshParticleToken(options?: {
  force?: boolean;
  userId?: number | null;
}): Promise<ParticleStoredConfig> {
  if (inflightParticleRefresh) {
    const result = await inflightParticleRefresh;
    return result;
  }
  const current = await getParticleRuntimeConfig({ fresh: true });
  if (!options?.force && particleTokenStatus(current.config) === "valid") {
    return current;
  }
  if (!current.config.refreshToken.trim()) {
    throw new Error("Agentastic refresh token is not saved. Paste the refresh token in the Particle tab.");
  }
  const lockMember = randomUUID();
  const run = (async (): Promise<ParticleStoredConfig> => {
    const lockResult = await acquireRedisRefreshLock(lockMember);
    if (lockResult === false) {
      return waitForRefreshedToken(current.config);
    }
    try {
      const refreshed = await fetchParticleTokenRefresh(current.config);
      return await updateStoredParticleTokens(
        { accessToken: refreshed.accessToken, refreshToken: refreshed.refreshToken, expiresAt: refreshed.expiresAt },
        options?.userId ?? current.updatedByUserId,
      );
    } catch (error) {
      const secrets = particleAuthSecrets(current.config);
      const message = redactParticleErrorText(error instanceof Error ? error.message : String(error), secrets);
      await recordParticleFailure({
        sourceId: "agentastic:token-refresh",
        sourceLabel: "Particle token refresh",
        failureKind: "token_refresh",
        retryable: true,
        message,
        secrets,
      });
      await setStoredParticleRefreshError(message).catch(() => undefined);
      throw new Error(message);
    } finally {
      if (lockResult === true) await releaseRedisRefreshLock(lockMember);
    }
  })();
  inflightParticleRefresh = run;
  try {
    return await run;
  } finally {
    if (inflightParticleRefresh === run) inflightParticleRefresh = null;
  }
}

export async function ensureParticleAccessToken(options?: {
  forceRefresh?: boolean;
}): Promise<{ token: string; config: ParticleProviderConfig }> {
  let stored = await getParticleRuntimeConfig();
  if (options?.forceRefresh) {
    stored = await refreshParticleToken({ force: true });
  }
  let config = stored.config;
  if (!config.accessToken && !config.refreshToken) {
    throw new Error("Agentastic subscription token is not configured. Paste it in the Particle tab.");
  }
  const status = particleTokenStatus(config);
  const shouldRefresh =
    !config.accessToken ||
    status === "expired" ||
    status === "expiring" ||
    (status === "unknown" && Boolean(config.refreshToken));
  if (shouldRefresh && config.refreshToken) {
    try {
      const refreshed = await refreshParticleToken({ force: true });
      config = refreshed.config;
      stored = refreshed;
    } catch (error) {
      const stillValid = config.accessToken && config.accessTokenExpiresAt && config.accessTokenExpiresAt > Date.now() + 60_000;
      if (!stillValid) throw error;
    }
  }
  if (!config.accessToken) throw new Error("Agentastic access token is not configured.");
  if (config.accessTokenExpiresAt !== null && config.accessTokenExpiresAt <= Date.now()) {
    throw new Error("Agentastic access token has expired and refresh did not succeed.");
  }
  return { token: config.accessToken, config };
}

export async function getParticleUsage(): Promise<ParticleUsageSummary> {
  const cached = getCachedSync<ParticleUsageSummary>(PARTICLE_USAGE_CACHE_KEY);
  if (cached) return cached;
  const fetchUsage = async (token: string, config: ParticleProviderConfig): Promise<Response> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    try {
      return await fetch(`${config.baseUrl.replace(/\/+$/, "")}/usage`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
        },
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  };
  let { token, config } = await ensureParticleAccessToken();
  let response: Response;
  try {
    response = await fetchUsage(token, config);
    if (response.status === 401) {
      const refreshed = await refreshParticleToken({ force: true });
      token = refreshed.config.accessToken;
      config = refreshed.config;
      response = await fetchUsage(token, config);
    }
  } catch (error) {
    const secrets = particleAuthSecrets(config);
    const message = redactParticleErrorText(error instanceof Error ? error.message : String(error), secrets);
    await recordParticleFailure({
      sourceId: "agentastic:usage",
      sourceLabel: "Particle usage lookup",
      failureKind: "network",
      retryable: true,
      message,
      secrets,
    });
    throw new Error(message);
  }
  const text = await response.text().catch(() => "");
  if (!response.ok) {
    const message = extractParticleUpstreamError(response.status, text);
    await recordParticleFailure({
      sourceId: "agentastic:usage",
      sourceLabel: "Particle usage lookup",
      httpStatus: response.status,
      failureKind: "http",
      retryable: response.status === 429 || response.status >= 500,
      message,
      secrets: particleAuthSecrets(config),
    });
    throw new Error(message);
  }
  let payload: Record<string, unknown>;
  try {
    const parsed = JSON.parse(text) as unknown;
    payload = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    throw new Error("Agentastic usage endpoint returned invalid JSON.");
  }
  const modelsUsed: Record<string, number> = {};
  if (payload.models_used && typeof payload.models_used === "object" && !Array.isArray(payload.models_used)) {
    for (const [key, value] of Object.entries(payload.models_used as Record<string, unknown>)) {
      modelsUsed[key] = finiteNumber(value, 0);
    }
  }
  const summary: ParticleUsageSummary = {
    periodDays: finiteNumber(payload.period_days, 30),
    totalRequests: finiteNumber(payload.total_requests, 0),
    successfulRequests: finiteNumber(payload.successful_requests, 0),
    failedRequests: finiteNumber(payload.failed_requests, 0),
    totalTokensUsed: finiteNumber(payload.total_tokens_used, 0),
    totalCost: finiteNumber(payload.total_cost, 0),
    totalImagesProcessed: finiteNumber(payload.total_images_processed, 0),
    modelsUsed,
    averageDailyRequests: finiteNumber(payload.average_daily_requests, 0),
    averageDailyCost: finiteNumber(payload.average_daily_cost, 0),
    fetchedAt: new Date().toISOString(),
  };
  setCached(PARTICLE_USAGE_CACHE_KEY, summary, PARTICLE_USAGE_CACHE_TTL_MS);
  return summary;
}

function extractParticleResponseText(payload: unknown): string {
  if (!payload || typeof payload !== "object") return "";
  const output = (payload as { output?: unknown }).output;
  if (!Array.isArray(output)) return "";
  const parts: string[] = [];
  for (const item of output) {
    if (!item || typeof item !== "object") continue;
    const content = (item as { content?: unknown }).content;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if (part && typeof part === "object" && (part as { type?: unknown }).type === "output_text") {
        const text = (part as { text?: unknown }).text;
        if (typeof text === "string") parts.push(text);
      }
    }
  }
  return parts.join("");
}

export async function testParticleConnection(): Promise<ParticleConnectionTestResult> {
  const startedAt = Date.now();
  let config = (await getParticleRuntimeConfig({ fresh: true })).config;
  let accessToken = "";
  try {
    const ensured = await ensureParticleAccessToken();
    config = ensured.config;
    accessToken = ensured.token;
  } catch (error) {
    const secrets = particleAuthSecrets(config);
    const message = redactParticleErrorText(error instanceof Error ? error.message : String(error), secrets);
    await recordParticleFailure({
      sourceId: "agentastic:test",
      sourceLabel: "Particle connection test",
      failureKind: "token_refresh",
      retryable: true,
      message,
      secrets,
    });
    return {
      ok: false,
      status: 0,
      httpStatus: null,
      latencyMs: Date.now() - startedAt,
      model: config.upstreamModel,
      error: message,
    };
  }
  const identity = generateParticleRequestIdentity();
  const body = {
    model: config.upstreamModel,
    input: [
      {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "Reply with exactly OK." }],
      },
    ],
    max_output_tokens: 16,
    client_metadata: { turn_id: identity.turnId },
  };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PARTICLE_TEST_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(`${config.baseUrl.replace(/\/+$/, "")}/responses`, {
      method: "POST",
      headers: buildParticleRequestHeaders(config, accessToken, identity),
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (error) {
    clearTimeout(timer);
    const timedOut = controller.signal.aborted;
    const message = timedOut
      ? `Agentastic did not answer within ${Math.round(PARTICLE_TEST_TIMEOUT_MS / 1000)} seconds.`
      : `Agentastic network error: ${error instanceof Error ? error.message : String(error)}`;
    const secrets = particleAuthSecrets(config, [accessToken]);
    const redacted = redactParticleErrorText(message, secrets);
    await recordParticleFailure({
      sourceId: "agentastic:test",
      sourceLabel: "Particle connection test",
      failureKind: timedOut ? "timeout" : "network",
      retryable: true,
      message: redacted,
      secrets,
    });
    return {
      ok: false,
      status: 0,
      httpStatus: null,
      latencyMs: Date.now() - startedAt,
      model: config.upstreamModel,
      error: redacted,
    };
  }
  clearTimeout(timer);
  const text = await response.text().catch(() => "");
  if (!response.ok) {
    const message = extractParticleUpstreamError(response.status, text);
    const secrets = particleAuthSecrets(config, [accessToken]);
    await recordParticleFailure({
      sourceId: "agentastic:test",
      sourceLabel: "Particle connection test",
      httpStatus: response.status,
      failureKind: "http",
      retryable: response.status === 429 || response.status >= 500,
      message,
      secrets,
    });
    return {
      ok: false,
      status: response.status,
      httpStatus: response.status,
      latencyMs: Date.now() - startedAt,
      model: config.upstreamModel,
      error: redactParticleErrorText(message, secrets),
    };
  }
  let payload: unknown = null;
  try { payload = JSON.parse(text); } catch { payload = null; }
  const answer = extractParticleResponseText(payload);
  const latencyMs = Date.now() - startedAt;
  if (!answer.trim()) {
    const message = `Agentastic returned HTTP ${response.status} with no assistant text.`;
    const secrets = particleAuthSecrets(config, [accessToken]);
    await recordParticleFailure({
      sourceId: "agentastic:test",
      sourceLabel: "Particle connection test",
      httpStatus: response.status,
      failureKind: "empty_output",
      retryable: true,
      message,
      secrets,
    });
    return {
      ok: false,
      status: response.status,
      httpStatus: response.status,
      latencyMs,
      model: config.upstreamModel,
      error: message,
    };
  }
  const returnedModel = payload && typeof payload === "object" && typeof (payload as { model?: unknown }).model === "string"
    ? String((payload as { model?: unknown }).model)
    : config.upstreamModel;
  return {
    ok: true,
    status: response.status,
    httpStatus: response.status,
    latencyMs,
    model: returnedModel,
    text: answer.slice(0, 500),
  };
}

let particleWorkerTimer: ReturnType<typeof setInterval> | null = null;
let particleWorkerKickoff: ReturnType<typeof setTimeout> | null = null;
let particleWorkerStarted = false;

export async function maybeAutoRefreshParticleToken(): Promise<{ refreshed: boolean; reason: string }> {
  const stored = await getParticleRuntimeConfig({ fresh: true });
  const config = stored.config;
  if (!config.enabled) return { refreshed: false, reason: "disabled" };
  if (!config.refreshToken.trim()) return { refreshed: false, reason: "no_refresh_token" };
  const status = particleTokenStatus(config);
  const needsRefresh = !config.accessToken || status === "expired" || status === "expiring";
  if (!needsRefresh) return { refreshed: false, reason: `token_${status}` };
  await refreshParticleToken({ force: true });
  return { refreshed: true, reason: `refreshed_from_${status}` };
}

export function startParticleTokenWorker(): void {
  if (particleWorkerStarted) return;
  particleWorkerStarted = true;
  const tick = () => {
    void maybeAutoRefreshParticleToken().catch(error => {
      console.warn("[Particle] Auto token refresh failed:", error instanceof Error ? error.message : String(error));
    });
  };
  particleWorkerKickoff = setTimeout(tick, 15_000);
  particleWorkerTimer = setInterval(tick, 60_000);
  if (particleWorkerKickoff.unref) particleWorkerKickoff.unref();
  if (particleWorkerTimer.unref) particleWorkerTimer.unref();
}

export function stopParticleTokenWorkerForTests(): void {
  if (particleWorkerTimer) clearInterval(particleWorkerTimer);
  if (particleWorkerKickoff) clearTimeout(particleWorkerKickoff);
  particleWorkerTimer = null;
  particleWorkerKickoff = null;
  particleWorkerStarted = false;
}
