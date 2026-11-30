import { describe, expect, it } from "vitest";

import {
  FREE_MODELS,
  FreeLeases,
  isUpstreamTrackingUrl,
  mapUpstreamError,
  proxiedTrackingUrl,
  sanitizeModelName,
  proxyEnabled,
  publicModelList,
  resolveFreeModel,
  sessionFor,
} from "./freeProxy";

describe("the switch", () => {
  it("is off unless the env says on", () => {
    expect(proxyEnabled({})).toBe(false);
    expect(proxyEnabled({ QRONOS_FREE_PROXY: "0" })).toBe(false);
    expect(proxyEnabled({ QRONOS_FREE_PROXY: "1" })).toBe(true);
  });
});

describe("the catalogue a client sees", () => {
  it("never names an upstream model", () => {
    const ids = publicModelList().flatMap((model) => [model.id, model.label.toLowerCase()]);
    expect(ids.join(" ")).not.toMatch(/particle|deepseek|glm/);
  });

  it("keeps the real ids on the server", () => {
    expect(FREE_MODELS.map((model) => model.upstream)).toContain("particle");
  });

  it("resolves the neutral alias", () => {
    expect(resolveFreeModel("standard-1")?.upstream).toBe("particle");
    expect(resolveFreeModel("STANDARD-2")?.upstream).toBe("deepseek-v4-flash");
  });

  it("still accepts an old client's raw id", () => {
    expect(resolveFreeModel("glm-5.3-flash")?.id).toBe("standard-4");
  });

  it("refuses anything else", () => {
    expect(resolveFreeModel("gpt-9")).toBeUndefined();
    expect(resolveFreeModel("")).toBeUndefined();
    expect(resolveFreeModel(undefined)).toBeUndefined();
  });
});

describe("the session id", () => {
  it("is the same for one machine and one token, every time", () => {
    const a = sessionFor("711f43b7-0000-4000-8000-000000000000", "device-aaaa");
    const b = sessionFor("711f43b7-0000-4000-8000-000000000000", "device-aaaa");
    expect(a).toBe(b);
    expect(a.startsWith("711f43b7-0000-4000-8000-0000")).toBe(true);
  });

  it("differs for a second machine, which is the whole point", () => {
    const same = "711f43b7-0000-4000-8000-000000000000";
    expect(sessionFor(same, "device-aaaa")).not.toBe(sessionFor(same, "device-bbbb"));
  });

  it("falls back to the stored id when no device is known", () => {
    expect(sessionFor("sess-1", undefined)).toBe("sess-1");
    expect(sessionFor("sess-1", "no spaces allowed")).toBe("sess-1");
  });
});

describe("the sentences a user reads", () => {
  it("asks for an update on 426", () => {
    expect(mapUpstreamError(426, "upgrade_required").message).toContain("npx qronos-cli@latest");
  });

  it("says busy on 429", () => {
    expect(mapUpstreamError(429, "").code).toBe("busy");
  });

  it("names a key used elsewhere without blaming the user", () => {
    const mapped = mapUpstreamError(403, "This conversation belongs to another free-pi account");
    expect(mapped.code).toBe("account_conflict");
    expect(mapped.message).not.toMatch(/free-pi|account/i);
  });

  it("hides a refused key behind one plain line", () => {
    expect(mapUpstreamError(401, "unauthorized").message).toBe(
      "This model is unavailable right now. Please retry shortly.",
    );
  });
});

describe("the lease ring", () => {
  const tokens = [
    { slot: 0, token: "t0", sessionId: "s0" },
    { slot: 1, token: "t1", sessionId: "s1" },
  ];

  it("hands out one request per token, round-robin", () => {
    const ring = new FreeLeases(tokens);
    const first = ring.acquire("dev-a")!;
    const second = ring.acquire("dev-a")!;
    expect([first.slot, second.slot]).toEqual([0, 1]);
    expect(ring.acquire("dev-a")).toBeUndefined();
    ring.release(first.slot);
    expect(ring.acquire("dev-a")!.slot).toBe(0);
  });

  it("parks a busy token instead of handing it out again", () => {
    let now = 0;
    const ring = new FreeLeases(tokens, () => now);
    const lease = ring.acquire("dev-a")!;
    ring.release(lease.slot, 429);
    expect(ring.acquire("dev-a")!.slot).toBe(1);
    now = 61_000;
    expect(ring.acquire("dev-a")!.slot).toBe(0);
  });
});

describe("the upstream's own name", () => {
  it("is rewritten wherever it appears in a body we pass through", () => {
    const chunk = 'data: {"id":"x","model":"particle-ai/particle-1","choices":[]}\n\n';
    const clean = sanitizeModelName(chunk, "standard-1");
    expect(clean).toContain('"model":"standard-1"');
    expect(clean).not.toMatch(/particle|deepseek|glm/i);
    // Everything else stays as it was.
    expect(clean).toContain('"id":"x"');
    expect(clean).toContain("choices");
  });

  it("is harmless when the body has no model field", () => {
    expect(sanitizeModelName('data: {"choices":[]}', "standard-1")).toBe('data: {"choices":[]}');
  });
});

describe("the tracking proxy", () => {
  it("wraps a real upstream pixel on our own path", () => {
    const url = proxiedTrackingUrl("imp", "https://api.trygravity.ai/imp?x=1");
    expect(url?.startsWith("/api/cli/free/ads/imp?u=")).toBe(true);
  });

  it("refuses a made-up or unsafe URL", () => {
    expect(proxiedTrackingUrl("imp", "https://trygravity.ai")).toBeUndefined();
    expect(proxiedTrackingUrl("imp", "http://api.trygravity.ai/imp")).toBeUndefined();
    expect(proxiedTrackingUrl("click", "https://evil.example/click")).toBeUndefined();
    expect(isUpstreamTrackingUrl("https://api.trygravity.ai/imp?x=1")).toBe(true);
  });
});
