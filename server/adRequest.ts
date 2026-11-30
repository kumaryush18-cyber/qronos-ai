// Everything the ad request needs to look like a real conversation to Gravity.
//
// Why this file exists: the first version of our ad call sent a single topic
// string ("Coding and AI tools") and a hard-coded user agent. Gravity's ops
// team called both out, and both cost us fill: their auction prices real
// conversation and real clients. So the honest facts (messages, device, email
// hash, placement id) are built here, in one place, with no I/O — the routes
// stay thin and these rules are unit-tested on their own.

import { createHash } from "node:crypto";

/**
 * How many messages we keep. Gravity asks for the whole conversation ("send every
 * user request"), so this is a guard against abuse, not a budget. The SDK itself
 * forwards the last two turns, which is why a smaller number used to be enough.
 */
export const AD_MAX_MESSAGES = 400;
/**
 * A guard against an absurd paste (a whole repository in one message), not a
 * budget. 200 000 characters is far past any real turn.
 */
export const AD_MESSAGE_MAX_CHARS = 200_000;
/** The header that carries the conversation from the CLI, base64url JSON. */
export const AD_MESSAGES_HEADER = "x-ad-messages";
/** The header that carries a pre-hashed email. Never the email itself. */
export const AD_USER_HASH_HEADER = "x-ad-user-hash";

export type AdSurface = "cli" | "web";
export type AdSlot = "banner" | "inline";

export interface FakeMessage {
  role: "user" | "assistant";
  content: string;
}

interface PlacementRule {
  env: string;
  fallback: string;
  placement: "below_response" | "inline_response";
  maxChars?: number;
}

/**
 * The four placements that exist in the Gravity dashboard. The fallbacks are
 * the ids as registered, so a missing env var still asks for the right slot;
 * only a dashboard rename needs the env override.
 */
export const PLACEMENT_RULES: Record<string, PlacementRule> = {
  "cli:banner": {
    env: "GRAVITY_PLACEMENT_CLI_BANNER",
    fallback: "Qronos-CLI-Banner",
    placement: "below_response",
    // One line in a terminal cannot hold a paragraph.
    maxChars: 160,
  },
  "cli:inline": {
    env: "GRAVITY_PLACEMENT_CLI_INLINE",
    fallback: "Qronos-CLI-Inline-card",
    placement: "inline_response",
    maxChars: 220,
  },
  "web:banner": {
    env: "GRAVITY_PLACEMENT_WEB_BELOW",
    fallback: "Qronos-AI-Below-response",
    placement: "below_response",
  },
  "web:inline": {
    env: "GRAVITY_PLACEMENT_WEB_INLINE",
    fallback: "Qronos-AI-Inline-response",
    placement: "inline_response",
  },
};

export interface PlacementConfig {
  placement: "below_response" | "inline_response";
  placement_id: string;
  max_ad_text_chars?: number;
}

/** The placement object the SDK expects. Unknown surface/slot falls back to CLI banner. */
export function placementConfig(
  surface: AdSurface | string | undefined,
  slot: AdSlot | string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): PlacementConfig {
  const key = `${surface === "web" ? "web" : "cli"}:${slot === "inline" ? "inline" : "banner"}`;
  const rule = PLACEMENT_RULES[key]!;
  const id = (env[rule.env] || "").trim() || rule.fallback;
  const config: PlacementConfig = { placement: rule.placement, placement_id: id };
  if (rule.maxChars) config.max_ad_text_chars = rule.maxChars;
  return config;
}

/**
 * A placement id we are willing to ask for: a real slug, never the old `main`
 * placeholder. Gravity said plainly: "almost all your live traffic still sends
 * placement_id main" — a placeholder is not a placement, so nothing can fill.
 */
export function placementIdFrom(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/.test(trimmed)) return undefined;
  if (trimmed.toLowerCase() === "main") return undefined;
  return trimmed;
}

/**
 * A session id we are willing to reuse: one per conversation, plain characters.
 * An unusable value is dropped rather than half-sent.
 */
export function sessionIdFrom(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return /^[A-Za-z0-9_-]{4,64}$/.test(trimmed) ? trimmed : undefined;
}

const ANSI = /[\u001B\u009B][[\]()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g;

function cleanText(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .replace(ANSI, "")
    .replace(/\r/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Keeps only real conversation turns, in order, capped. An empty result is
 * normal (a brand-new session) — the caller decides what to do about it.
 */
export function sanitizeMessages(raw: unknown): FakeMessage[] {
  if (!Array.isArray(raw)) return [];
  const out: FakeMessage[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const role = (entry as { role?: unknown }).role;
    if (role !== "user" && role !== "assistant") continue;
    let content = cleanText((entry as { content?: unknown }).content);
    if (!content) continue;
    if (content.length > AD_MESSAGE_MAX_CHARS) content = `${content.slice(0, AD_MESSAGE_MAX_CHARS - 1)}…`;
    out.push({ role, content });
  }
  return out.slice(-AD_MAX_MESSAGES);
}

/** Reads the base64url conversation header. Any malformed value is simply empty. */
export function decodeMessagesHeader(value: unknown): FakeMessage[] {
  if (typeof value !== "string" || !value) return [];
  try {
    return sanitizeMessages(JSON.parse(Buffer.from(value, "base64url").toString("utf8")));
  } catch {
    return [];
  }
}

/** The inverse, used by the CLI and by tests. */
export function encodeMessagesHeader(messages: FakeMessage[]): string {
  return Buffer.from(JSON.stringify(messages), "utf8").toString("base64url");
}

/** A hashed email is 64 hex characters, nothing else. */
export function emailHashOf(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().toLowerCase();
  return /^[a-f0-9]{64}$/.test(trimmed) ? trimmed : undefined;
}

/** Gravity's own normalisation: trim + lowercase, then SHA-256 hex. */
export function hashEmail(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const value = raw.trim().toLowerCase();
  if (!value || !value.includes("@")) return undefined;
  return createHash("sha256").update(value).digest("hex");
}

function header(headers: Record<string, unknown> | undefined, name: string): string | undefined {
  const value = headers?.[name];
  if (typeof value === "string" && value.trim()) return value.trim();
  if (Array.isArray(value) && typeof value[0] === "string" && value[0].trim()) return value[0].trim();
  return undefined;
}

/** Only a country we truly know: the edge header. Never a guessed "US". */
export function countryFrom(headers: Record<string, unknown> | undefined): string | undefined {
  const raw = header(headers, "cf-ipcountry");
  if (!raw) return undefined;
  const code = raw.toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : undefined;
}

/** The OS names Gravity accepts. Anything else is ignored and warned about. */
export const DEVICE_OS_VALUES = ["ios", "android", "macos", "windows", "linux", "chromeos", "other"] as const;
export type DeviceOs = (typeof DEVICE_OS_VALUES)[number];

/**
 * The real device class and OS, read from the user agent.
 *
 * Gravity's docs are blunt about this: `device_type` and `os` must describe the
 * end user, and a hardcoded "desktop" is a lie on every phone. Guessing from the
 * UA ends on 1 December 2026, so the value has to be declared — but it must be
 * the declared truth, not a constant.
 */
export function deviceFacts(userAgent: string | undefined, declaredOs?: string): { deviceType: string; os: DeviceOs } {
  const ua = (userAgent ?? "").toLowerCase();
  const declaredRaw = (declaredOs ?? "").trim().toLowerCase();
  // A node app reports `process.platform`, which says darwin/win32; Gravity's list
  // says macos/windows. Translate instead of sending a word it ignores.
  const declared =
    declaredRaw === "darwin" ? "macos" : declaredRaw === "win32" ? "windows" : declaredRaw;
  const os = (DEVICE_OS_VALUES as readonly string[]).includes(declared)
    ? (declared as DeviceOs)
    : /android/.test(ua)
      ? "android"
      : /iphone|ipad|ipod/.test(ua)
        ? "ios"
        : /mac os x|macintosh/.test(ua)
          ? "macos"
          : /windows/.test(ua)
            ? "windows"
            : /cros/.test(ua)
              ? "chromeos"
              : /linux|x11/.test(ua)
                ? "linux"
                : "other";
  const deviceType = /ipad|tablet/.test(ua) ? "tablet" : /mobi|iphone|android.*mobile/.test(ua) ? "mobile" : "desktop";
  return { deviceType, os };
}

/**
 * The device block Gravity reads. `os` and `device_type` are derived from the
 * real user agent unless the client declared them; the user agent itself is
 * always the client's own.
 */
export function realDevice(
  headers: Record<string, unknown> | undefined,
  ip: string | undefined,
): { ua: string; ip?: string; device_type: string; os: string; arch?: string } {
  const osHeader = header(headers, "x-client-os");
  const arch = header(headers, "x-client-arch");
  const version = header(headers, "x-client-version");
  const rawUa = header(headers, "user-agent");
  // A terminal client reports its own version and platform; a browser reports a UA.
  const built = version && osHeader && osHeader !== "web" ? `qronos-cli/${version} (${osHeader}${arch ? `; ${arch}` : ""})` : undefined;
  const ua = (built || rawUa || "qronos-cli").slice(0, 200);
  const facts = deviceFacts(ua, osHeader === "web" ? undefined : osHeader);
  const device: { ua: string; ip?: string; device_type: string; os: string; arch?: string } = {
    ua,
    device_type: facts.deviceType,
    os: facts.os,
  };
  if (ip) device.ip = ip;
  if (arch) device.arch = arch;
  return device;
}

/** A stable user id: the account id when signed in, never a shared constant. */
export function userIdFrom(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return /^[A-Za-z0-9_-]{4,64}$/.test(trimmed) ? trimmed : undefined;
}

/**
 * Privacy signals, forwarded exactly as the client sent them (base64url JSON).
 * Gravity requires TCF for the EU/EEA/UK and GPP/US-Privacy plus GPC for the US;
 * a request without them loses bidders, so this travels with every ad call.
 */
export function consentFrom(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "string" || !value) return undefined;
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return undefined;
    const out: Record<string, unknown> = {};
    if (typeof parsed.gdprApplies === "boolean") out.gdprApplies = parsed.gdprApplies;
    for (const key of ["tcfString", "gpp", "gppSid", "usPrivacy"] as const) {
      if (typeof parsed[key] === "string" && (parsed[key] as string).length < 4096) out[key] = parsed[key];
    }
    if (typeof parsed.gpc === "boolean") out.gpc = parsed.gpc;
    return Object.keys(out).length > 0 ? out : undefined;
  } catch {
    return undefined;
  }
}


export function clientIpFrom(headers: Record<string, unknown> | undefined, socketIp?: string): string | undefined {
  const forwarded = header(headers, "x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0]?.trim();
  return socketIp || undefined;
}

/** One short line about the request, for the miss log. Counts, never content. */
export function requestSummary(messages: FakeMessage[], placementId: string): string {
  return `msgs=${messages.length} placement=${placementId}`;
}
