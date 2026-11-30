// One user cannot take the whole pool.
//
// The gateway leases one request per token, which protects the partner. It does
// not protect the *other users*: a single account could start twenty requests and
// keep every token busy. This file adds the missing half — a per-user ceiling on
// how many requests may run at once, and how many may start in a short window.
//
// Two independent limits, because they catch different behaviour:
//   - concurrency: a client that opened tabs or a loop that forgot to wait;
//   - window: a client that retries as fast as it can, one request at a time.
//
// Everything is in memory on purpose. A restart forgets the counters, which is the
// friendly failure: nobody stays locked out because a container was replaced.

export interface UserLimitOptions {
  /** How many requests one account may have running at the same time. */
  concurrent?: number;
  /** The window the start-rate is measured over. */
  windowMs?: number;
  /** How many requests one account may start inside that window. */
  perWindow?: number;
  now?: () => number;
}

export type LimitVerdict =
  | { ok: true; release: () => void }
  | { ok: false; reason: "concurrent"; message: string }
  | { ok: false; reason: "rate"; message: string };

export const LIMIT_MESSAGES = {
  concurrent: "You already have a few free-model requests running. Please wait for one to finish.",
  rate: "That is a lot of free-model requests in a short time. Please wait a minute and try again.",
} as const;

interface UserState {
  running: number;
  starts: number[];
}

export class UserLimits {
  private readonly users = new Map<number, UserState>();
  private readonly concurrent: number;
  private readonly windowMs: number;
  private readonly perWindow: number;
  private readonly now: () => number;

  constructor(options: UserLimitOptions = {}) {
    this.concurrent = Math.max(1, options.concurrent ?? 3);
    this.windowMs = Math.max(1_000, options.windowMs ?? 5 * 60_000);
    this.perWindow = Math.max(1, options.perWindow ?? 60);
    this.now = options.now ?? Date.now;
  }

  /** Ask for a slot. A granted slot must be released, exactly once. */
  acquire(userId: number): LimitVerdict {
    const at = this.now();
    let state = this.users.get(userId);
    if (!state) {
      state = { running: 0, starts: [] };
      this.users.set(userId, state);
    }
    // Drop starts that fell out of the window, so the count means "recent".
    state.starts = state.starts.filter((start) => at - start < this.windowMs);

    if (state.running >= this.concurrent) {
      return { ok: false, reason: "concurrent", message: LIMIT_MESSAGES.concurrent };
    }
    if (state.starts.length >= this.perWindow) {
      return { ok: false, reason: "rate", message: LIMIT_MESSAGES.rate };
    }

    state.running += 1;
    state.starts.push(at);
    let released = false;
    return {
      ok: true,
      release: () => {
        if (released) return;
        released = true;
        const current = this.users.get(userId);
        if (!current) return;
        current.running = Math.max(0, current.running - 1);
        // Forget a quiet user entirely: an idle map should not grow all day.
        if (current.running === 0 && current.starts.length === 0) this.users.delete(userId);
      },
    };
  }

  /** For the admin panel and the tests. */
  snapshot(userId: number): { running: number; starts: number } {
    const state = this.users.get(userId);
    if (!state) return { running: 0, starts: 0 };
    const at = this.now();
    return { running: state.running, starts: state.starts.filter((start) => at - start < this.windowMs).length };
  }

  reset(): void {
    this.users.clear();
  }
}
