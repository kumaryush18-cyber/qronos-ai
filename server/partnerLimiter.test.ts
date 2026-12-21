import { afterEach, describe, expect, it } from "vitest";
import { PartnerLimiter } from "./partnerLimiter";

const baseConfig = {
  partnerId: 1,
  requestsPerMinute: 5,
  maxConcurrent: 2,
  perUserRequestsPerMinute: 3,
  perUserMaxConcurrent: 1,
  queueMaxSize: 2,
  queueMaxWaitMs: 100,
};

afterEach(() => {
  // each test creates its own limiter
});

describe("partner limiter", () => {
  it("enforces partner and per-user request windows", async () => {
    const limiter = new PartnerLimiter();
    const config = { ...baseConfig, maxConcurrent: 3 };
    const a = await limiter.acquire(config, "user-a");
    const b = await limiter.acquire(config, "user-b");
    const c = await limiter.acquire(config, "user-c");
    expect(a.ok && b.ok && c.ok).toBe(true);
    if (a.ok) a.release();
    if (b.ok) b.release();
    if (c.ok) c.release();

    const fourth = await limiter.acquire({ ...baseConfig, perUserRequestsPerMinute: 1 }, "user-a");
    expect(fourth.ok).toBe(false);
    if (!fourth.ok) expect(fourth.status).toBe(429);
  });

  it("queues for a concurrency slot and wakes the next request on release", async () => {
    const limiter = new PartnerLimiter();
    const config = { ...baseConfig, maxConcurrent: 1 };
    const first = await limiter.acquire(config, "user-a");
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const waiting = limiter.acquire(config, "user-b");
    expect(limiter.snapshot(1).queued).toBe(1);
    first.release();
    const second = await waiting;
    expect(second.ok).toBe(true);
    if (second.ok) second.release();
  });

  it("rejects when the queue is full", async () => {
    const limiter = new PartnerLimiter();
    const first = await limiter.acquire({ ...baseConfig, maxConcurrent: 1, queueMaxSize: 0 }, "user-a");
    expect(first.ok).toBe(true);
    const second = await limiter.acquire({ ...baseConfig, maxConcurrent: 1, queueMaxSize: 0 }, "user-b");
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.status).toBe(429);
      expect(second.code).toBe("partner_queue_full");
    }
  });

  it("times out queued requests and keeps counts clean", async () => {
    const limiter = new PartnerLimiter();
    const first = await limiter.acquire({ ...baseConfig, maxConcurrent: 1, queueMaxWaitMs: 20 }, "user-a");
    expect(first.ok).toBe(true);
    const timedOut = await limiter.acquire({ ...baseConfig, maxConcurrent: 1, queueMaxWaitMs: 20 }, "user-b");
    expect(timedOut.ok).toBe(false);
    if (!timedOut.ok) expect(timedOut.code).toBe("partner_queue_timeout");
    if (first.ok) first.release();
    expect(limiter.snapshot(1).active).toBe(0);
  });
});
