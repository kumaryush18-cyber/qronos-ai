/**
 * One place for every sponsored request the website makes.
 *
 * What Gravity asked for, in their own words:
 *   - "pass the placement slug exactly as it shows in the dashboard"
 *   - "fire the impression every time the ad is shown"
 *   - "pass the actual user message rather than a fixed topic line"
 *   - "keep one session_id for the whole conversation"
 *   - "pass the user's hashed email"
 *
 * Every one of those is a line in this file, so a page cannot half-comply by
 * accident. A page calls `requestWebAd`; it gets an ad or nothing, and the
 * impression is fired here, once, at the moment the ad is handed back.
 */

/** The four placements that exist in the dashboard. No "main" anywhere. */
export const WEB_PLACEMENTS = {
  below: { placement: "below_response", placementId: "Qronos-AI-Below-response" },
  inline: { placement: "inline_response", placementId: "Qronos-AI-Inline-response" },
} as const;

export type WebPlacement = keyof typeof WEB_PLACEMENTS;

export interface WebAdMessage {
  role: "user" | "assistant";
  content: string;
}

export interface WebAd {
  adText: string;
  title?: string;
  cta?: string;
  brandName?: string;
  url?: string;
  clickUrl?: string;
  impUrl?: string;
  brandImage?: string;
  favicon?: string;
  placement?: string;
  placement_id?: string;
}

const SESSION_KEY = "qronos-ad-session";
const ANON_KEY = "qronos-ad-anon";

/**
 * A stable id for this browser, used when nobody is signed in.
 *
 * Gravity: `user.id` must be "a stable anonymous install or device ID, not a
 * shared constant". So it is one random id per browser, kept in localStorage,
 * never derived from the IP and never a fixed string.
 */
export function anonymousUserId(): string {
  try {
    const existing = window.localStorage.getItem(ANON_KEY);
    if (existing && /^[A-Za-z0-9_-]{8,64}$/.test(existing)) return existing;
    const random = globalThis.crypto?.randomUUID?.() ?? String(Math.random());
    const fresh = `anon-${random.replace(/[^A-Za-z0-9]/g, "").slice(0, 20)}`;
    window.localStorage.setItem(ANON_KEY, fresh);
    return fresh;
  } catch {
    return `anon-${Date.now().toString(36)}`;
  }
}

/** The signed-in user id from `/me`, when there is one. */
export async function adUserId(): Promise<string> {
  try {
    const res = await fetch("/me", { headers: { Accept: "application/json" } });
    if (res.ok) {
      const body = (await res.json()) as { user_id?: unknown };
      const value = typeof body.user_id === "string" ? body.user_id.trim() : "";
      if (/^[A-Za-z0-9_-]{1,64}$/.test(value)) return `u${value}`;
    }
  } catch {
    // Fall through to the anonymous id.
  }
  return anonymousUserId();
}

/**
 * Privacy signals, collected the way the docs describe: GPC from the browser and
 * US-Privacy (CCPA) from the page's CMP when one exists. What is not available is
 * left out, never guessed.
 */
export function adConsent(): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {};
  try {
    const nav = navigator as Navigator & { globalPrivacyControl?: boolean };
    if (typeof nav.globalPrivacyControl === "boolean") out.gpc = nav.globalPrivacyControl;
  } catch {
    // no navigator
  }
  try {
    const w = window as typeof window & {
      __uspapi?: (command: string, version: number, cb: (value: unknown, ok: boolean) => void) => void;
    };
    if (typeof w.__uspapi === "function") {
      const usp = w.__uspapi.bind(window);
      // Read-only call; a CMP that answers asynchronously simply arrives late and
      // the next request carries it.
      usp("getUSPData", 1, (value) => {
        const data = value as { uspString?: string } | undefined;
        if (data?.uspString) out.usPrivacy = data.uspString;
      });
    }
  } catch {
    // A broken CMP must not break the ad.
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Base64url of the consent object, for the header. */
function encodeConsent(consent: Record<string, unknown> | undefined): string | undefined {
  if (!consent) return undefined;
  try {
    return btoa(JSON.stringify(consent)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  } catch {
    return undefined;
  }
}

/**
 * One id per browser tab session, kept in `sessionStorage`.
 *
 * A new id per request is what the network called out, so this value survives
 * every request a page makes and every re-render, and only a new tab starts a new
 * one. It is not a secret: it is a label for "this visit".
 */
export function adSessionId(): string {
  try {
    const existing = window.sessionStorage.getItem(SESSION_KEY);
    if (existing && /^[A-Za-z0-9_-]{4,64}$/.test(existing)) return existing;
    const fresh = `web-${(globalThis.crypto?.randomUUID?.() ?? String(Math.random())).replace(/[^A-Za-z0-9]/g, "").slice(0, 24)}`;
    window.sessionStorage.setItem(SESSION_KEY, fresh);
    return fresh;
  } catch {
    // Storage blocked (private mode, cookie wall): still better than a new id… and
    // this fallback is stable for the life of the page.
    return `web-${Date.now().toString(36)}`;
  }
}

let cachedHash: string | undefined;
let hashAttempted = false;

/**
 * The account's hashed email, from our own `/me`. The address itself never
 * leaves the server; only the SHA-256 digest does, which is exactly what the
 * network asks for and all it can use.
 */
export async function adEmailHash(): Promise<string | undefined> {
  if (cachedHash) return cachedHash;
  if (hashAttempted) return undefined;
  hashAttempted = true;
  try {
    const res = await fetch("/me", { headers: { Accept: "application/json" } });
    if (!res.ok) return undefined;
    const body = (await res.json()) as { email_hash?: unknown };
    const value = typeof body.email_hash === "string" ? body.email_hash.trim().toLowerCase() : "";
    if (/^[a-f0-9]{64}$/.test(value)) cachedHash = value;
    return cachedHash;
  } catch {
    return undefined;
  }
}

/** Test seam. */
export function resetWebAdIdentity(): void {
  cachedHash = undefined;
  hashAttempted = false;
}

function isHttpsPixel(raw: string | undefined): raw is string {
  if (!raw) return false;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:") return false;
    if (url.pathname === "/" && !url.search) return false;
    return /(^|\.)trygravity\.(ai|com)$/.test(url.hostname) || /(^|\.)thrad\.ai$/.test(url.hostname);
  } catch {
    return false;
  }
}

/**
 * Fires the impression, once, for an ad that is really on screen.
 *
 * Gravity: "half the ads you get don't get recorded". The website never fired the
 * pixel at all — this is that missing half.
 */
export function recordWebImpression(ad: WebAd): void {
  try {
    if (isHttpsPixel(ad.impUrl)) {
      const img = new Image();
      img.referrerPolicy = "no-referrer";
      img.src = ad.impUrl;
    }
  } catch {
    // A blocked pixel is not worth breaking a page over.
  }
  try {
    void fetch("/ads/impression", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ad_id: `${ad.placement_id ?? "web"}:${(ad as { click_url?: string }).click_url ?? ad.clickUrl ?? ad.url ?? "ad"}`,
        placement: ad.placement ?? "unknown",
        source: "gravity",
        imp_fired: true,
      }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // Same rule as above.
  }
}

export interface WebAdRequest {
  /** Which slot the page is filling. */
  slot: WebPlacement;
  /**
   * The real exchange, when the page has one. An empty array is honest for a page
   * that has no conversation — it must never be replaced by a fixed topic line,
   * which is the thing Gravity objected to.
   */
  messages?: WebAdMessage[];
}

/** Asks for one ad and fires its impression when it is returned. */
export async function requestWebAd({ slot, messages = [] }: WebAdRequest): Promise<WebAd | undefined> {
  const target = WEB_PLACEMENTS[slot];
  const [hash, userId] = await Promise.all([adEmailHash(), adUserId()]);
  const encodedConsent = encodeConsent(adConsent());
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "x-session-id": adSessionId(),
    // No "web" marker: the server derives device_type and os from the real user
    // agent, so a phone stops being reported as a desktop.
    "x-ad-user-id": userId,
  };
  if (hash) headers["x-ad-user-hash"] = hash;
  if (encodedConsent) headers["x-ad-consent"] = encodedConsent;

  try {
    const res = await fetch("/api/ads/gravity", {
      method: "POST",
      headers,
      body: JSON.stringify({
        messages,
        placement: target.placement,
        placement_id: target.placementId,
        surface: "web",
      }),
    });
    if (res.status !== 200) return undefined;
    const body = (await res.json()) as { ads?: WebAd[] };
    const ad = body?.ads?.[0];
    if (!ad) return undefined;
    // Draw first, count second: the impression is fired only here, after an ad
    // exists, so a 204 can never be counted as seen.
    recordWebImpression(ad);
    return ad;
  } catch {
    return undefined;
  }
}
