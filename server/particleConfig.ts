import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { fallbackPlatformSettings, getDb } from "./db";
import { platformSettings, users } from "../drizzle/schema";
import { decryptProviderRuntimeConfig, encryptProviderRuntimeConfig } from "./providerRuntimeConfigVault";
import { bustCache, cached } from "./memoryCache";
import { PARTICLE_DEFAULT_AUTH_ANON_KEY } from "./particleDefaults";
import { PARTICLE_DISPLAY_NAME, PARTICLE_MODEL_ID, PARTICLE_OVERLOADED_MESSAGE, redactParticleErrorText } from "./particleErrors";

export const PARTICLE_SETTING_KEY = "particle_provider_config_v1";
export const PARTICLE_CONFIG_CACHE_KEY = "particle_provider_config";
export const PARTICLE_DEFAULT_BASE_URL = "https://api.agentastic.ai/v1";
export const PARTICLE_DEFAULT_UPSTREAM_MODEL = "agentastic:particle";
export const PARTICLE_DEFAULT_AUTH_URL = "https://auth.agentastic.ai/auth/v1";
export const PARTICLE_TOKEN_EXPIRING_WINDOW_MS = 15 * 60 * 1_000;

export type ParticleProviderConfig = {
  enabled: boolean;
  baseUrl: string;
  upstreamModel: string;
  authUrl: string;
  authAnonKey: string;
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresAt: number | null;
  installationId: string;
  originator: string;
  clientVersion: string;
  userAgent: string;
  extraHeaders: Record<string, string>;
  lastRefreshedAt: string | null;
  lastRefreshError: string | null;
};

export type ParticleStoredConfig = {
  config: ParticleProviderConfig;
  source: "database" | "default";
  updatedAt: string | null;
  updatedByUserId: number | null;
};

export type ParticleConfigPatch = {
  enabled?: boolean;
  baseUrl?: string;
  upstreamModel?: string;
  authUrl?: string;
  authAnonKey?: string;
  resetAuthAnonKey?: boolean;
  accessToken?: string;
  refreshToken?: string;
  installationId?: string;
  originator?: string;
  clientVersion?: string;
  userAgent?: string;
  extraHeaders?: Record<string, string>;
};

export type ParticleTokenStatus = "missing" | "unknown" | "valid" | "expiring" | "expired";

export type ParticleConfigView = {
  enabled: boolean;
  qronosModelId: string;
  displayName: string;
  baseUrl: string;
  upstreamModel: string;
  authUrl: string;
  hasAccessToken: boolean;
  accessTokenMasked: string | null;
  accessTokenFingerprint: string | null;
  accessTokenExpiresAt: number | null;
  accessTokenExpiresInSeconds: number | null;
  tokenStatus: ParticleTokenStatus;
  hasRefreshToken: boolean;
  refreshTokenMasked: string | null;
  refreshTokenFingerprint: string | null;
  usingDefaultAuthAnonKey: boolean;
  hasCustomAuthAnonKey: boolean;
  installationId: string;
  originator: string;
  clientVersion: string;
  userAgent: string;
  extraHeaders: Record<string, string>;
  lastRefreshedAt: string | null;
  lastRefreshError: string | null;
  overloadedUserMessage: string;
  source: "database" | "default";
  updatedAt: string | null;
  updatedByUserId: number | null;
};

const FORBIDDEN_EXTRA_HEADER_NAMES = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "host",
  "content-length",
  "connection",
  "transfer-encoding",
  "content-type",
  "accept",
  "apikey",
  "x-api-key",
  "api-key",
  "conversation_id",
  "session_id",
  "thread-id",
  "x-codex-window-id",
  "x-codex-turn-metadata",
  "x-client-request-id",
]);

export function defaultParticleConfig(): ParticleProviderConfig {
  return {
    enabled: true,
    baseUrl: PARTICLE_DEFAULT_BASE_URL,
    upstreamModel: PARTICLE_DEFAULT_UPSTREAM_MODEL,
    authUrl: PARTICLE_DEFAULT_AUTH_URL,
    authAnonKey: "",
    accessToken: "",
    refreshToken: "",
    accessTokenExpiresAt: null,
    installationId: "",
    originator: "",
    clientVersion: "",
    userAgent: "",
    extraHeaders: {},
    lastRefreshedAt: null,
    lastRefreshError: null,
  };
}

export type ParticleJwtClaims = {
  expMs: number | null;
  email?: string;
  sub?: string;
  iss?: string;
  aud?: string | string[];
};

/** Reads non-secret JWT claims (expiry, email, subject, issuer) without trusting the token anywhere else. */
export function decodeParticleJwtClaims(token: string): ParticleJwtClaims {
  const trimmed = String(token || "").trim();
  const parts = trimmed.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1]) {
    throw new Error("Access token is not a valid JWT.");
  }
  let payload: Record<string, unknown>;
  try {
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    const decoded = JSON.parse(Buffer.from(padded, "base64").toString("utf8")) as unknown;
    if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) throw new Error("payload");
    payload = decoded as Record<string, unknown>;
  } catch {
    throw new Error("Access token payload could not be decoded.");
  }
  const expSeconds = typeof payload.exp === "number" && Number.isFinite(payload.exp) ? payload.exp : null;
  return {
    expMs: expSeconds !== null ? expSeconds * 1000 : null,
    email: typeof payload.email === "string" ? payload.email : undefined,
    sub: typeof payload.sub === "string" ? payload.sub : undefined,
    iss: typeof payload.iss === "string" ? payload.iss : undefined,
    aud: typeof payload.aud === "string" || Array.isArray(payload.aud)
      ? (payload.aud as string | string[])
      : undefined,
  };
}

function cleanText(value: unknown, max: number, field: string): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (text.length > max) throw new Error(`${field} is too long (maximum ${max} characters).`);
  if (/[\r\n]/.test(text)) throw new Error(`${field} cannot contain line breaks.`);
  return text;
}

function normalizeHttpsUrl(value: unknown, field: string, fallback: string): string {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) return fallback;
  if (raw.length > 512) throw new Error(`${field} is too long (maximum 512 characters).`);
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`${field} must be a valid URL.`);
  }
  if (parsed.protocol !== "https:") throw new Error(`${field} must start with https://`);
  return raw.replace(/\/+$/, "");
}

export function sanitizeParticleExtraHeaders(input: unknown): Record<string, string> {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  const entries = Object.entries(input as Record<string, unknown>);
  if (entries.length > 30) throw new Error("Extra headers can have at most 30 entries.");
  const result: Record<string, string> = {};
  for (const [rawKey, rawValue] of entries) {
    const key = String(rawKey || "").trim();
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,128}$/.test(key)) {
      throw new Error(`Extra header name '${key.slice(0, 40)}' is invalid.`);
    }
    const lower = key.toLowerCase();
    if (FORBIDDEN_EXTRA_HEADER_NAMES.has(lower)) {
      throw new Error(`Header '${key}' is reserved or sensitive and cannot be set as an extra header.`);
    }
    const value = typeof rawValue === "string" ? rawValue.trim() : "";
    if (value.length > 2_048) throw new Error(`Header '${key}' value is too long.`);
    if (/[\r\n]/.test(value)) throw new Error(`Header '${key}' value cannot contain line breaks.`);
    if (value) result[key] = value;
  }
  return result;
}

function safeStoredExtraHeaders(input: unknown): Record<string, string> {
  try {
    return sanitizeParticleExtraHeaders(input);
  } catch {
    return {};
  }
}

function normalizeParticleConfig(raw: Partial<ParticleProviderConfig> | null | undefined): ParticleProviderConfig {
  const defaults = defaultParticleConfig();
  const source = raw && typeof raw === "object" ? raw : {};
  const accessToken = typeof source.accessToken === "string" ? source.accessToken.trim() : "";
  let accessTokenExpiresAt =
    typeof source.accessTokenExpiresAt === "number" && Number.isFinite(source.accessTokenExpiresAt)
      ? Math.trunc(source.accessTokenExpiresAt)
      : null;
  if (accessToken && accessTokenExpiresAt === null) {
    try {
      accessTokenExpiresAt = decodeParticleJwtClaims(accessToken).expMs;
    } catch {
      accessTokenExpiresAt = null;
    }
  }
  let baseUrl = defaults.baseUrl;
  let authUrl = defaults.authUrl;
  try { baseUrl = normalizeHttpsUrl(source.baseUrl, "Base URL", defaults.baseUrl); } catch {}
  try { authUrl = normalizeHttpsUrl(source.authUrl, "Auth URL", defaults.authUrl); } catch {}
  const upstreamModel = typeof source.upstreamModel === "string" && source.upstreamModel.trim()
    ? source.upstreamModel.trim().slice(0, 128)
    : defaults.upstreamModel;
  return {
    enabled: source.enabled !== false,
    baseUrl,
    upstreamModel,
    authUrl,
    authAnonKey: typeof source.authAnonKey === "string" ? source.authAnonKey.trim() : "",
    accessToken,
    refreshToken: typeof source.refreshToken === "string" ? source.refreshToken.trim() : "",
    accessTokenExpiresAt,
    installationId: typeof source.installationId === "string" ? source.installationId.trim().slice(0, 256) : "",
    originator: typeof source.originator === "string" ? source.originator.trim().slice(0, 128) : "",
    clientVersion: typeof source.clientVersion === "string" ? source.clientVersion.trim().slice(0, 64) : "",
    userAgent: typeof source.userAgent === "string" ? source.userAgent.trim().slice(0, 512) : "",
    extraHeaders: safeStoredExtraHeaders(source.extraHeaders),
    lastRefreshedAt: typeof source.lastRefreshedAt === "string" ? source.lastRefreshedAt : null,
    lastRefreshError: typeof source.lastRefreshError === "string" ? source.lastRefreshError : null,
  };
}

/** Applies an admin form patch to stored config. Blank token fields keep the saved token. */
export function applyParticleConfigPatch(
  current: ParticleProviderConfig,
  patch: ParticleConfigPatch,
): ParticleProviderConfig {
  const next: ParticleProviderConfig = {
    ...current,
    extraHeaders: { ...current.extraHeaders },
  };
  if (patch.enabled !== undefined) next.enabled = Boolean(patch.enabled);
  if (patch.baseUrl !== undefined) next.baseUrl = normalizeHttpsUrl(patch.baseUrl, "Base URL", current.baseUrl);
  if (patch.authUrl !== undefined) next.authUrl = normalizeHttpsUrl(patch.authUrl, "Auth URL", current.authUrl);
  if (patch.upstreamModel !== undefined) {
    const model = cleanText(patch.upstreamModel, 128, "Upstream model");
    if (!model) throw new Error("Upstream model cannot be empty.");
    if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(model)) throw new Error("Upstream model contains unsupported characters.");
    next.upstreamModel = model;
  }
  if (patch.resetAuthAnonKey) {
    next.authAnonKey = "";
  } else if (typeof patch.authAnonKey === "string" && patch.authAnonKey.trim()) {
    next.authAnonKey = cleanText(patch.authAnonKey, 4096, "Auth anon key");
  }
  if (typeof patch.accessToken === "string" && patch.accessToken.trim()) {
    const token = cleanText(patch.accessToken, 16_384, "Access token");
    const claims = decodeParticleJwtClaims(token);
    next.accessToken = token;
    next.accessTokenExpiresAt = claims.expMs;
    next.lastRefreshError = null;
  }
  if (typeof patch.refreshToken === "string" && patch.refreshToken.trim()) {
    next.refreshToken = cleanText(patch.refreshToken, 16_384, "Refresh token");
  }
  if (patch.installationId !== undefined) next.installationId = cleanText(patch.installationId, 256, "Installation ID");
  if (patch.originator !== undefined) next.originator = cleanText(patch.originator, 128, "Originator");
  if (patch.clientVersion !== undefined) next.clientVersion = cleanText(patch.clientVersion, 64, "Client version");
  if (patch.userAgent !== undefined) next.userAgent = cleanText(patch.userAgent, 512, "User-Agent");
  if (patch.extraHeaders !== undefined) next.extraHeaders = sanitizeParticleExtraHeaders(patch.extraHeaders);
  return next;
}

function fingerprintSecret(value: string): string | null {
  const trimmed = String(value || "").trim();
  if (!trimmed) return null;
  return createHash("sha256").update(trimmed).digest("hex").slice(0, 12);
}

function maskedFingerprint(value: string): string | null {
  const fp = fingerprintSecret(value);
  return fp ? `••••••••${fp.slice(0, 6)}` : null;
}

export function particleTokenStatus(config: ParticleProviderConfig, now = Date.now()): ParticleTokenStatus {
  if (!config.accessToken) return "missing";
  if (config.accessTokenExpiresAt === null) return "unknown";
  if (config.accessTokenExpiresAt <= now) return "expired";
  if (config.accessTokenExpiresAt - now <= PARTICLE_TOKEN_EXPIRING_WINDOW_MS) return "expiring";
  return "valid";
}

export function resolveParticleAuthAnonKey(config: ParticleProviderConfig): string {
  return config.authAnonKey.trim() || PARTICLE_DEFAULT_AUTH_ANON_KEY;
}

async function readParticleConfigFromStore(): Promise<ParticleStoredConfig> {
  const db = await getDb();
  let record: { value: string; updatedAt?: Date | string | null; updatedByUserId?: number | null } | undefined;
  if (db) {
    try {
      record = (await db
        .select({
          value: platformSettings.value,
          updatedAt: platformSettings.updatedAt,
          updatedByUserId: platformSettings.updatedByUserId,
        })
        .from(platformSettings)
        .where(eq(platformSettings.settingKey, PARTICLE_SETTING_KEY))
        .limit(1))[0];
    } catch {
      record = undefined;
    }
  }
  if (!record) {
    record = fallbackPlatformSettings.get(PARTICLE_SETTING_KEY) as typeof record;
  }
  if (!record) {
    return { config: defaultParticleConfig(), source: "default", updatedAt: null, updatedByUserId: null };
  }
  try {
    const encrypted = JSON.parse(record.value) as { ciphertext?: string; iv?: string; authTag?: string };
    const decrypted = decryptProviderRuntimeConfig({
      ciphertext: String(encrypted.ciphertext ?? ""),
      iv: String(encrypted.iv ?? ""),
      authTag: String(encrypted.authTag ?? ""),
    });
    const updatedAt = record.updatedAt ? new Date(record.updatedAt).toISOString() : null;
    return {
      config: normalizeParticleConfig((decrypted || {}) as Partial<ParticleProviderConfig>),
      source: "database",
      updatedAt,
      updatedByUserId: typeof record.updatedByUserId === "number" ? record.updatedByUserId : null,
    };
  } catch (error) {
    console.warn("[Particle] Stored config could not be decrypted; using defaults:", error instanceof Error ? error.message : String(error));
    return { config: defaultParticleConfig(), source: "default", updatedAt: null, updatedByUserId: null };
  }
}

export async function loadParticleStoredConfig(options?: { fresh?: boolean }): Promise<ParticleStoredConfig> {
  if (options?.fresh) return readParticleConfigFromStore();
  return cached(PARTICLE_CONFIG_CACHE_KEY, 3_000, readParticleConfigFromStore);
}

export function invalidateParticleConfigCache(): void {
  bustCache(PARTICLE_CONFIG_CACHE_KEY);
}

async function writeParticleStoredConfig(
  next: ParticleProviderConfig,
  userId: number | null,
): Promise<ParticleStoredConfig> {
  const encrypted = encryptProviderRuntimeConfig(next);
  const value = JSON.stringify(encrypted);
  const now = new Date();
  fallbackPlatformSettings.set(PARTICLE_SETTING_KEY, {
    value,
    updatedAt: now,
    updatedByUserId: userId ?? null,
  });
  let storedUserId: number | null = null;
  try {
    const db = await getDb();
    if (db) {
      await db.transaction(async tx => {
        if (typeof userId === "number" && userId > 0) {
          const found = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).limit(1).catch(() => []);
          if (found.length) storedUserId = userId;
        }
        await tx
          .insert(platformSettings)
          .values({
            settingKey: PARTICLE_SETTING_KEY,
            value,
            updatedByUserId: storedUserId,
          })
          .onDuplicateKeyUpdate({
            set: { value, updatedByUserId: storedUserId, updatedAt: now },
          });
      });
    }
  } catch (error) {
    console.warn("[Particle] Config write to database failed; in-memory fallback updated:", error instanceof Error ? error.message : String(error));
  }
  invalidateParticleConfigCache();
  return {
    config: next,
    source: "database",
    updatedAt: now.toISOString(),
    updatedByUserId: storedUserId ?? (userId ?? null),
  };
}

export function maskParticleConfig(state: ParticleStoredConfig, now = Date.now()): ParticleConfigView {
  const config = state.config;
  const expiresIn = config.accessToken && config.accessTokenExpiresAt !== null
    ? Math.floor((config.accessTokenExpiresAt - now) / 1000)
    : null;
  return {
    enabled: config.enabled,
    qronosModelId: PARTICLE_MODEL_ID,
    displayName: PARTICLE_DISPLAY_NAME,
    baseUrl: config.baseUrl,
    upstreamModel: config.upstreamModel,
    authUrl: config.authUrl,
    hasAccessToken: Boolean(config.accessToken),
    accessTokenMasked: maskedFingerprint(config.accessToken),
    accessTokenFingerprint: fingerprintSecret(config.accessToken),
    accessTokenExpiresAt: config.accessTokenExpiresAt,
    accessTokenExpiresInSeconds: expiresIn,
    tokenStatus: particleTokenStatus(config, now),
    hasRefreshToken: Boolean(config.refreshToken),
    refreshTokenMasked: maskedFingerprint(config.refreshToken),
    refreshTokenFingerprint: fingerprintSecret(config.refreshToken),
    usingDefaultAuthAnonKey: !config.authAnonKey.trim(),
    hasCustomAuthAnonKey: Boolean(config.authAnonKey.trim()),
    installationId: config.installationId,
    originator: config.originator,
    clientVersion: config.clientVersion,
    userAgent: config.userAgent,
    extraHeaders: { ...config.extraHeaders },
    lastRefreshedAt: config.lastRefreshedAt,
    lastRefreshError: config.lastRefreshError,
    overloadedUserMessage: PARTICLE_OVERLOADED_MESSAGE,
    source: state.source,
    updatedAt: state.updatedAt,
    updatedByUserId: state.updatedByUserId,
  };
}

export async function getParticleConfigView(): Promise<ParticleConfigView> {
  return maskParticleConfig(await loadParticleStoredConfig());
}

export async function getParticleRuntimeConfig(options?: { fresh?: boolean }): Promise<ParticleStoredConfig> {
  return loadParticleStoredConfig(options);
}

export async function saveParticleConfig(
  patch: ParticleConfigPatch,
  userId: number | null,
): Promise<ParticleConfigView> {
  const current = await loadParticleStoredConfig({ fresh: true });
  const next = applyParticleConfigPatch(current.config, patch);
  const saved = await writeParticleStoredConfig(next, userId);
  return maskParticleConfig(saved);
}

export async function updateStoredParticleTokens(
  update: { accessToken: string; refreshToken: string; expiresAt: number | null },
  userId: number | null,
): Promise<ParticleStoredConfig> {
  const current = await loadParticleStoredConfig({ fresh: true });
  const next: ParticleProviderConfig = {
    ...current.config,
    accessToken: update.accessToken,
    refreshToken: update.refreshToken || current.config.refreshToken,
    accessTokenExpiresAt: update.expiresAt,
    lastRefreshedAt: new Date().toISOString(),
    lastRefreshError: null,
  };
  return writeParticleStoredConfig(next, userId ?? current.updatedByUserId);
}

export async function setStoredParticleRefreshError(message: string): Promise<void> {
  const current = await loadParticleStoredConfig({ fresh: true });
  const secrets = [current.config.accessToken, current.config.refreshToken, current.config.authAnonKey];
  const next: ParticleProviderConfig = {
    ...current.config,
    lastRefreshError: redactParticleErrorText(message, secrets).slice(0, 500),
  };
  await writeParticleStoredConfig(next, current.updatedByUserId);
}
