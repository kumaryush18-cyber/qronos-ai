import { Gravity } from "@gravity-ai/api";
import { adsDebugEnabled, cleanUpstreamMessage, logAdMiss } from "./adsDiagnostics";
import {
  countryFrom,
  placementConfig,
  realDevice,
  requestSummary,
  sanitizeMessages,
  type AdSlot,
  type AdSurface,
  type FakeMessage,
} from "./adRequest";

export interface GravityAdItem {
  adText: string;
  title?: string;
  cta?: string;
  brandName?: string;
  url?: string;
  favicon?: string;
  brandImage?: string;
  impUrl?: string;
  clickUrl?: string;
  placement?: string;
  isTest?: boolean;
}

const DEFAULT_SANDBOX_AD: GravityAdItem = {
  brandName: "Neon Serverless Postgres",
  title: "Serverless Postgres with Instant Branching",
  adText: "Scale to zero and branch your database like code. Built for modern AI applications.",
  cta: "Try Free",
  url: "https://neon.tech",
  favicon: "https://neon.tech/favicon/favicon.png",
  brandImage: "https://neon.tech/favicon/favicon.png",
  clickUrl: "https://neon.tech",
  impUrl: "https://trygravity.ai",
  isTest: true,
};

function getGravityClients() {
  const apiKey = process.env.GRAVITY_API_KEY || "";
  const live = new Gravity({
    apiKey,
    production: true,
    timeoutMs: 4000,
    relevancy: 0.2,
  });
  return { live };
}

export interface GravityAdOptions {
  /** Which product asked: the terminal client or the website. */
  surface?: AdSurface;
  /** The request headers, so the device block can be the real one. */
  headers?: Record<string, unknown>;
  /** A pre-hashed email (64 hex). The raw address never reaches this file. */
  emailHash?: string;
  /** Our stable id for the signed-in user, or a stable anonymous id when signed out. */
  userId?: string;
  /** Privacy signals the client collected (TCF / GPP / US-Privacy / GPC). */
  consent?: Record<string, unknown>;
  /** Overrides the env placement id, when a caller already resolved it. */
  placementId?: string;
  /**
   * One id for the whole conversation. The network asks for this plainly: a new
   * id per request looks like a new visitor every time, which costs attribution
   * and price.
   */
  sessionId?: string;
}

export interface GravityAdResult {
  /** The creative, or null when the slot stayed empty. */
  ad: GravityAdItem | null;
  /** HTTP status the Gravity API answered with. 0 = never reached. */
  upstream: number;
  /** Gravity's own words when it refused us. Never a key. */
  error?: string;
  /** Which placement id we asked for. */
  placementId: string;
  /** How many ads came back. */
  fill: number;
}

/** The old shape, kept for a caller that only wants the creative. */
export async function fetchGravityAd(
  messages: Array<{ role: string; content: string }>,
  clientIp?: string,
  incomingGravityContext?: any,
  slot: "inline" | "banner" | string = "inline",
  options: GravityAdOptions = {},
): Promise<GravityAdItem | null> {
  const result = await fetchGravityAdResult(messages, clientIp, incomingGravityContext, slot, options);
  return result.ad;
}

/**
 * The same lookup, but it also reports what Gravity answered — the difference
 * between "the network has nothing to sell" and "the network refused this
 * key", and the only way to say either without guessing.
 */
export async function fetchGravityAdResult(
  messages: Array<{ role: string; content: string }>,
  clientIp?: string,
  incomingGravityContext?: any,
  slot: "inline" | "banner" | string = "inline",
  options: GravityAdOptions = {},
): Promise<GravityAdResult> {
  try {
    // The real turns, capped for size only. The SDK itself forwards the last two
    // turns, so there is no reason to pre-chew the conversation into one line.
    const realMessages: FakeMessage[] = sanitizeMessages(messages);
    const formattedMessages =
      realMessages.length > 0
        ? realMessages
        : [{ role: "user" as const, content: "AI application development, developer tools, and database infrastructure" }];

    const placement = placementConfig(options.surface, slot as AdSlot);
    if (options.placementId) placement.placement_id = options.placementId;

    // Forward the real CLI terminal pixel context; build an honest fallback from
    // the client's own headers when there is none.
    const country = countryFrom(options.headers);
    const device = realDevice(options.headers, clientIp);
    const gravityContext = incomingGravityContext || {
      sessionId: options.sessionId || `gr_sess_${Date.now()}`,
      user: {
        // A real id per user, never one shared constant: Gravity uses it for
        // frequency caps and attribution, and a shared value poisons both.
        userId: options.userId || `qronos_user_${(clientIp || "anon").replace(/[^a-zA-Z0-9]/g, "").slice(0, 32)}`,
      },
      device,
      ...(country ? { country } : {}),
    };
    // A pixel context arrives without a device block and without identity. The
    // two facts Gravity asked for are merged in, never overwritten.
    if (incomingGravityContext && typeof incomingGravityContext === "object") {
      if (!gravityContext.device) gravityContext.device = device;
      else if (!gravityContext.device.ua) gravityContext.device.ua = device.ua;
      if (!gravityContext.device.ip && device.ip) gravityContext.device.ip = device.ip;
      if (country && !gravityContext.country) gravityContext.country = country;
      if (options.emailHash) {
        gravityContext.user = { ...(gravityContext.user || {}), hashed_email: options.emailHash };
      }
    }

    const rawUserAgent = options.headers?.["user-agent"];
    const reqMock = {
      headers: {
        ...(clientIp ? { "x-forwarded-for": clientIp, "x-real-ip": clientIp } : {}),
        ...(typeof rawUserAgent === "string" ? { "user-agent": rawUserAgent } : {}),
      },
      body: {
        gravity_context: gravityContext,
        // Privacy signals are required per the docs; without them bidders drop out.
        ...(options.consent ? { consent: options.consent } : {}),
      },
    };

    const placementConfigList = [placement];
    const { live } = getGravityClients();

    // 1. Attempt Live Monetized Auction Only
    let fill = 0;
    let upstreamError: unknown;
    let upstreamStatus = 0;
    try {
      const liveRes = await live.getAds(reqMock, formattedMessages, placementConfigList);
      // The SDK hands back the upstream status and any error text; both are the
      // difference between "the network has nothing" and "the network refused us".
      upstreamStatus = liveRes?.status ?? 0;
      if (liveRes?.error) upstreamError = liveRes.error;
      const liveAds = liveRes?.ads || [];
      fill = liveAds.length;
      if (liveAds.length > 0) {
        if (adsDebugEnabled()) {
          console.warn(`[ads] filled slot=${slot} source=gravity fill=${fill} ${requestSummary(formattedMessages, placement.placement_id)}`);
        }
        const ad = liveAds[0] as any;
        return {
          ad: {
            adText: ad.adText || ad.text || "",
            title: ad.title || ad.brandName || "Featured Partner",
            cta: ad.cta || "Learn More",
            brandName: ad.brandName || ad.brand || "Sponsored Partner",
            url: ad.clickUrl || ad.url,
            favicon: ad.favicon,
            brandImage: ad.brandImage || ad.image,
            impUrl: ad.impUrl,
            clickUrl: ad.clickUrl || ad.url,
            placement: ad.placement || placement.placement_id,
            isTest: false,
          },
          upstream: upstreamStatus,
          placementId: placement.placement_id,
          fill,
        };
      }
    } catch (liveErr) {
      upstreamError = liveErr;
      console.warn("[Gravity Ads] Live auction attempt error:", cleanUpstreamMessage(liveErr));
    }

    // An empty placement is the normal state of a healthy network, so it is one
    // line, and only when `QRONOS_DEBUG_ADS=1`. A real error is always logged,
    // because a rejected key looks exactly like an empty network otherwise.
    logAdMiss({
      slot,
      source: "gravity",
      fill,
      keyPresent: Boolean(process.env.GRAVITY_API_KEY),
      error: upstreamError,
      loud: Boolean(upstreamError),
      extra: {
        placement: placement.placement_id,
        upstream: String(upstreamStatus),
        msgs: String(formattedMessages.length),
        ...(country ? { country } : {}),
        emailHash: options.emailHash ? "yes" : "no",
      },
    });

    // No live billable sponsor returned: return null so no fake test ad is shown
    return {
      ad: null,
      upstream: upstreamStatus,
      ...(upstreamError ? { error: cleanUpstreamMessage(upstreamError) } : {}),
      placementId: placement.placement_id,
      fill,
    };
  } catch (err) {
    console.warn("[Gravity Ads] Fetching ad error:", err);
    return { ad: null, upstream: 0, error: cleanUpstreamMessage(err), placementId: "unknown", fill: 0 };
  }
}
