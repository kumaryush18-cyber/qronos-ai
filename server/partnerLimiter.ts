// Per-partner and per-end-user limits for partner traffic.
//
// Partner traffic is one shared API key but many external users. IP limits and
// the normal per-user 60/min limit do not fit that shape, so partner requests
// use this limiter instead. It is in-memory for Phase 1 (single app process);
// Redis is used when REDIS_URL is set; otherwise it falls back to memory.
import { randomUUID } from "node:crypto";
import {
  getRedisClient,
  redisAcquirePartnerConcurrency,
  redisDecrWaiting,
  redisIncrWaiting,
  redisReleasePartnerConcurrency,
  redisSlidingWindow,
} from "./redisSharedState";

export type PartnerLimitConfig = {
  partnerId: number;
  requestsPerMinute: number;
  maxConcurrent: number;
  perUserRequestsPerMinute: number;
  perUserMaxConcurrent: number;
  queueMaxSize: number;
  queueMaxWaitMs: number;
};

export type PartnerLimitResult =
  | { ok: true; release: () => void; waitedMs: number }
  | { ok: false; status: 429 | 503; code: string; message: string; retryAfterSeconds: number };

type UserState = {
  active: number;
  windowStarts: number[];
  lastSeen: number;
};

type PartnerState = {
  active: number;
  windowStarts: number[];
  users: Map<string, UserState>;
  waiters: Waiter[];
};

type Waiter = {
  endUserId: string;
  enqueuedAt: number;
  settled: boolean;
  resolve: (result: PartnerLimitResult) => void;
  timer: NodeJS.Timeout;
};

const WINDOW_MS = 60_000;
const MAX_USER_STATES_PER_PARTNER = 100_000;

function pruneStarts(list: number[], now: number) {
  while (list.length > 0 && now - list[0]! >= WINDOW_MS) list.shift();
}

export class PartnerLimiter {
  private readonly partners = new Map<number, PartnerState>();

  private partnerState(partnerId: number): PartnerState {
    let state = this.partners.get(partnerId);
    if (!state) {
      state = { active: 0, windowStarts: [], users: new Map(), waiters: [] };
      this.partners.set(partnerId, state);
    }
    return state;
  }

  private userState(state: PartnerState, endUserId: string, now: number): UserState {
    let user = state.users.get(endUserId);
    if (!user) {
      user = { active: 0, windowStarts: [], lastSeen: now };
      state.users.set(endUserId, user);
    }
    user.lastSeen = now;
    return user;
  }

  private cleanupUsers(state: PartnerState, now: number) {
    if (state.users.size <= MAX_USER_STATES_PER_PARTNER) return;
    for (const [id, user] of state.users) {
      pruneStarts(user.windowStarts, now);
      if (user.active === 0 && user.windowStarts.length === 0 && now - user.lastSeen > 10 * 60_000) {
        state.users.delete(id);
      }
      if (state.users.size <= MAX_USER_STATES_PER_PARTNER / 2) break;
    }
  }

  private retryAfter(windowStarts: number[], now: number) {
    const oldest = windowStarts[0] ?? now;
    return Math.max(1, Math.ceil((WINDOW_MS - (now - oldest)) / 1000));
  }

  private rateCheck(config: PartnerLimitConfig, state: PartnerState, endUserId: string, now: number): PartnerLimitResult | null {
    pruneStarts(state.windowStarts, now);
    const user = this.userState(state, endUserId, now);
    pruneStarts(user.windowStarts, now);
    if (state.windowStarts.length >= config.requestsPerMinute) {
      return {
        ok: false,
        status: 429,
        code: "partner_rate_limit_exceeded",
        message: "Partner request limit reached. Please retry shortly.",
        retryAfterSeconds: this.retryAfter(state.windowStarts, now),
      };
    }
    if (user.windowStarts.length >= config.perUserRequestsPerMinute) {
      return {
        ok: false,
        status: 429,
        code: "partner_user_rate_limit_exceeded",
        message: "End-user request limit reached. Please retry shortly.",
        retryAfterSeconds: this.retryAfter(user.windowStarts, now),
      };
    }
    return null;
  }

  private grant(config: PartnerLimitConfig, state: PartnerState, endUserId: string, now: number): PartnerLimitResult {
    pruneStarts(state.windowStarts, now);
    const user = this.userState(state, endUserId, now);
    pruneStarts(user.windowStarts, now);
    state.windowStarts.push(now);
    user.windowStarts.push(now);
    state.active += 1;
    user.active += 1;
    this.cleanupUsers(state, now);
    let released = false;
    return {
      ok: true,
      waitedMs: 0,
      release: () => {
        if (released) return;
        released = true;
        state.active = Math.max(0, state.active - 1);
        user.active = Math.max(0, user.active - 1);
        this.drain(config, state);
      },
    };
  }

  private settle(waiter: Waiter, result: PartnerLimitResult) {
    if (waiter.settled) return;
    waiter.settled = true;
    clearTimeout(waiter.timer);
    waiter.resolve(result);
  }

  private drain(config: PartnerLimitConfig, state: PartnerState) {
    const now = Date.now();
    for (let index = 0; index < state.waiters.length; index += 1) {
      const waiter = state.waiters[index]!;
      if (waiter.settled) {
        state.waiters.splice(index, 1);
        index -= 1;
        continue;
      }
      if (state.active >= config.maxConcurrent) break;
      const user = this.userState(state, waiter.endUserId, now);
      if (user.active >= config.perUserMaxConcurrent) continue;
      if (now - waiter.enqueuedAt > config.queueMaxWaitMs) {
        state.waiters.splice(index, 1);
        index -= 1;
        this.settle(waiter, {
          ok: false,
          status: 503,
          code: "partner_queue_timeout",
          message: "Partner request queue wait timed out. Please retry shortly.",
          retryAfterSeconds: 1,
        });
        continue;
      }
      const rateError = this.rateCheck(config, state, waiter.endUserId, now);
      if (rateError) {
        state.waiters.splice(index, 1);
        index -= 1;
        this.settle(waiter, rateError);
        continue;
      }
      state.waiters.splice(index, 1);
      index -= 1;
      const granted = this.grant(config, state, waiter.endUserId, now);
      if (granted.ok) granted.waitedMs = now - waiter.enqueuedAt;
      this.settle(waiter, granted);
    }
  }

  private sleep(ms: number) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  private async acquireRedis(config: PartnerLimitConfig, endUserId: string): Promise<PartnerLimitResult | null> {
    if (!getRedisClient()) return null;
    const start = Date.now();
    const windowMs = 60_000;
    const partnerRate = await redisSlidingWindow(
      `partner:${config.partnerId}:rpm`,
      windowMs,
      config.requestsPerMinute,
      randomUUID(),
      start,
    );
    if (partnerRate === null) return null;
    if (!partnerRate.allowed) {
      return {
        ok: false,
        status: 429,
        code: "partner_rate_limit_exceeded",
        message: "Partner request limit reached. Please retry shortly.",
        retryAfterSeconds: partnerRate.retryAfterSeconds,
      };
    }
    const userRate = await redisSlidingWindow(
      `partner:${config.partnerId}:user:${endUserId}:rpm`,
      windowMs,
      config.perUserRequestsPerMinute,
      randomUUID(),
      start,
    );
    if (userRate === null) return null;
    if (!userRate.allowed) {
      return {
        ok: false,
        status: 429,
        code: "partner_user_rate_limit_exceeded",
        message: "End-user request limit reached. Please retry shortly.",
        retryAfterSeconds: userRate.retryAfterSeconds,
      };
    }

    const waitingKey = `partner:${config.partnerId}:waiting`;
    const waiting = await redisIncrWaiting(waitingKey);
    if (waiting === null) return null;
    if (waiting > config.queueMaxSize) {
      await redisDecrWaiting(waitingKey);
      return {
        ok: false,
        status: 429,
        code: "partner_queue_full",
        message: "Partner request queue is full. Please retry shortly.",
        retryAfterSeconds: 1,
      };
    }

    const member = randomUUID();
    const deadline = start + config.queueMaxWaitMs;
    let granted = false;
    let redisFailed = false;
    while (true) {
      const result = await redisAcquirePartnerConcurrency(
        config.partnerId,
        endUserId,
        config.maxConcurrent,
        config.perUserMaxConcurrent,
        member,
      );
      if (result === null) {
        redisFailed = true;
        break;
      }
      if (result) {
        granted = true;
        break;
      }
      if (Date.now() >= deadline) break;
      await this.sleep(60 + Math.floor(Math.random() * 40));
    }
    await redisDecrWaiting(waitingKey);
    if (redisFailed) return null;
    if (!granted) {
      return {
        ok: false,
        status: 503,
        code: "partner_queue_timeout",
        message: "Partner request queue wait timed out. Please retry shortly.",
        retryAfterSeconds: 1,
      };
    }
    let released = false;
    return {
      ok: true,
      waitedMs: Date.now() - start,
      release: () => {
        if (released) return;
        released = true;
        void redisReleasePartnerConcurrency(config.partnerId, endUserId, member);
      },
    };
  }

  async acquire(config: PartnerLimitConfig, endUserId: string): Promise<PartnerLimitResult> {
    if (getRedisClient()) {
      const shared = await this.acquireRedis(config, endUserId);
      if (shared) return shared;
    }
    const now = Date.now();
    const state = this.partnerState(config.partnerId);
    const rateError = this.rateCheck(config, state, endUserId, now);
    if (rateError) return rateError;

    const user = this.userState(state, endUserId, now);
    if (state.active < config.maxConcurrent && user.active < config.perUserMaxConcurrent) {
      return this.grant(config, state, endUserId, now);
    }

    if (state.waiters.length >= config.queueMaxSize) {
      return {
        ok: false,
        status: 429,
        code: "partner_queue_full",
        message: "Partner request queue is full. Please retry shortly.",
        retryAfterSeconds: 1,
      };
    }

    return await new Promise<PartnerLimitResult>((resolve) => {
      const waiter: Waiter = {
        endUserId,
        enqueuedAt: now,
        settled: false,
        resolve,
        timer: setTimeout(() => {
          const index = state.waiters.indexOf(waiter);
          if (index >= 0) state.waiters.splice(index, 1);
          this.settle(waiter, {
            ok: false,
            status: 503,
            code: "partner_queue_timeout",
            message: "Partner request queue wait timed out. Please retry shortly.",
            retryAfterSeconds: 1,
          });
        }, Math.max(1, config.queueMaxWaitMs)),
      };
      state.waiters.push(waiter);
    });
  }

  snapshot(partnerId: number) {
    const state = this.partners.get(partnerId);
    if (!state) return { active: 0, queued: 0, usersTracked: 0 };
    return { active: state.active, queued: state.waiters.length, usersTracked: state.users.size };
  }

  reset() {
    for (const state of this.partners.values()) {
      for (const waiter of state.waiters) {
        clearTimeout(waiter.timer);
      }
    }
    this.partners.clear();
  }
}

export const partnerLimiter = new PartnerLimiter();
