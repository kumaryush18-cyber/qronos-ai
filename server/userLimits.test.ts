import { describe, expect, it } from "vitest";

import { LIMIT_MESSAGES, UserLimits } from "./userLimits";

describe("how many requests one account may run", () => {
  it("grants up to the ceiling, then says to wait", () => {
    const limits = new UserLimits({ concurrent: 2 });
    const first = limits.acquire(7);
    const second = limits.acquire(7);
    const third = limits.acquire(7);
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(third.ok).toBe(false);
    if (!third.ok) {
      expect(third.reason).toBe("concurrent");
      expect(third.message).toBe(LIMIT_MESSAGES.concurrent);
    }
  });

  it("a finished request frees its slot", () => {
    const limits = new UserLimits({ concurrent: 1 });
    const first = limits.acquire(7);
    expect(first.ok).toBe(true);
    if (first.ok) first.release();
    expect(limits.acquire(7).ok).toBe(true);
  });

  it("releasing twice does not create a free slot out of nothing", () => {
    const limits = new UserLimits({ concurrent: 1 });
    const first = limits.acquire(7);
    if (first.ok) {
      first.release();
      first.release();
    }
    limits.acquire(7);
    // Still exactly one running: the double release must not push the count down.
    expect(limits.snapshot(7).running).toBe(1);
  });

  it("counts each account on its own", () => {
    const limits = new UserLimits({ concurrent: 1 });
    expect(limits.acquire(7).ok).toBe(true);
    expect(limits.acquire(8).ok).toBe(true);
  });
});

describe("how many requests one account may start", () => {
  it("stops a retry loop that respects no pause", () => {
    const limits = new UserLimits({ concurrent: 5, perWindow: 3, windowMs: 60_000 });
    for (let index = 0; index < 3; index += 1) {
      const verdict = limits.acquire(7);
      expect(verdict.ok).toBe(true);
      if (verdict.ok) verdict.release();
    }
    const blocked = limits.acquire(7);
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.reason).toBe("rate");
      expect(blocked.message).toBe(LIMIT_MESSAGES.rate);
    }
  });

  it("lets the account back in when the window passes", () => {
    let now = 0;
    const limits = new UserLimits({ concurrent: 5, perWindow: 2, windowMs: 60_000, now: () => now });
    limits.acquire(7);
    limits.acquire(7);
    expect(limits.acquire(7).ok).toBe(false);
    now = 61_000;
    expect(limits.acquire(7).ok).toBe(true);
  });
});

describe("what the user reads", () => {
  it("never mentions a token, a key or a partner", () => {
    const text = `${LIMIT_MESSAGES.concurrent} ${LIMIT_MESSAGES.rate}`.toLowerCase();
    expect(text).not.toMatch(/token|key|freepi|particle|upstream/);
  });
});
