
import { beforeEach, describe, expect, it, vi } from "vitest";

import { WEB_PLACEMENTS, adSessionId, recordWebImpression, requestWebAd, resetWebAdIdentity } from "./web-ads";

/**
 * A tiny sessionStorage: this repo's vitest runs in the node environment, and
 * this module only needs the browser API it actually uses.
 */
function stubWindow(): { clear: () => void } {
  const store = new Map<string, string>();
  const sessionStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
  };
  (globalThis as unknown as { window: unknown }).window = { sessionStorage };
  return { clear: () => store.clear() };
}

describe("the placements the website asks for", () => {
  it("names the four slugs that exist in the dashboard, and never main", () => {
    const ids = Object.values(WEB_PLACEMENTS).map((entry) => entry.placementId);
    expect(ids).toEqual(["Qronos-AI-Below-response", "Qronos-AI-Inline-response"]);
    expect(ids).not.toContain("main");
  });

  it("pairs each slug with the placement type it holds", () => {
    expect(WEB_PLACEMENTS.below.placement).toBe("below_response");
    expect(WEB_PLACEMENTS.inline.placement).toBe("inline_response");
  });
});

describe("one session id per visit", () => {
  beforeEach(() => stubWindow().clear());

  it("is the same on every call, which is what the network asked for", () => {
    const first = adSessionId();
    expect(adSessionId()).toBe(first);
    expect(first.length).toBeGreaterThan(4);
  });

  it("starts a new one in a new tab, because storage is per session", () => {
    const first = adSessionId();
    stubWindow().clear();
    expect(adSessionId()).not.toBe(first);
  });
});

describe("the impressions that were missing", () => {
  it("fires the pixel and reports it, for an ad that really exists", async () => {
    const posts: unknown[] = [];
    vi.stubGlobal("fetch", (async (url: string, init?: RequestInit) => {
      if (String(url).includes("/ads/impression")) posts.push(JSON.parse(String(init?.body)));
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch);
    const images: string[] = [];
    vi.stubGlobal("Image", class {
      referrerPolicy = "";
      set src(value: string) {
        images.push(value);
      }
    });

    recordWebImpression({
      adText: "an ad",
      impUrl: "https://api.trygravity.ai/imp?x=1",
      placement: "below_response",
      placement_id: "Qronos-AI-Below-response",
      clickUrl: "https://example.com",
    });

    expect(images).toEqual(["https://api.trygravity.ai/imp?x=1"]);
    expect(posts).toHaveLength(1);
    expect((posts[0] as { imp_fired?: boolean }).imp_fired).toBe(true);
    vi.unstubAllGlobals();
  });

  it("never fires a made-up pixel", () => {
    const images: string[] = [];
    vi.stubGlobal("Image", class {
      referrerPolicy = "";
      set src(value: string) {
        images.push(value);
      }
    });
    vi.stubGlobal("fetch", (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch);
    recordWebImpression({ adText: "x", impUrl: "https://trygravity.ai", placement: "below_response" });
    recordWebImpression({ adText: "x", impUrl: "http://api.trygravity.ai/imp", placement: "below_response" });
    expect(images).toEqual([]);
    vi.unstubAllGlobals();
  });
});

describe("a request from the website", () => {
  beforeEach(() => {
    resetWebAdIdentity();
    stubWindow().clear();
  });

  it("sends the session id, the hashed email and its placement slug", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal("fetch", (async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      if (String(url) === "/me") {
        return new Response(JSON.stringify({ email_hash: "a".repeat(64) }), { status: 200 });
      }
      if (String(url).includes("/api/ads/gravity")) {
        return new Response(JSON.stringify({ ads: [{ adText: "sponsor", impUrl: "https://api.trygravity.ai/imp?z=1" }] }), {
          status: 200,
        });
      }
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch);
    vi.stubGlobal("Image", class {
      referrerPolicy = "";
      set src(_value: string) {}
    });

    const ad = await requestWebAd({ slot: "below", messages: [{ role: "user", content: "how do I ship faster" }] });
    expect(ad?.adText).toBe("sponsor");

    const post = calls.find((call) => call.url.includes("/api/ads/gravity"))!;
    const headers = post.init?.headers as Record<string, string>;
    expect(headers["x-ad-user-hash"]).toBe("a".repeat(64));
    expect(headers["x-session-id"]).toMatch(/^web-/);
    const body = JSON.parse(String(post.init?.body));
    expect(body.placement_id).toBe("Qronos-AI-Below-response");
    expect(body.placement).toBe("below_response");
    expect(body.messages[0].content).toBe("how do I ship faster");
    vi.unstubAllGlobals();
  });

  it("sends no conversation for a page that has none, instead of a topic line", async () => {
    let sent: { messages?: unknown[] } = {};
    vi.stubGlobal("fetch", (async (url: string, init?: RequestInit) => {
      if (String(url).includes("/api/ads/gravity")) sent = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ ads: [] }), { status: 200 });
    }) as unknown as typeof fetch);
    await requestWebAd({ slot: "inline" });
    expect(sent.messages).toEqual([]);
    vi.unstubAllGlobals();
  });
});
