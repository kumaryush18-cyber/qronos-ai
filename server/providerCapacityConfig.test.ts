import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const dbState: { value: string | null; updatedByUserId: number | null } = {
  value: null,
  updatedByUserId: null,
};

vi.mock("./db", () => ({
  getDb: async () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => (dbState.value ? [{ value: dbState.value }] : []),
        }),
      }),
    }),
    insert: () => ({
      values: (row: { value: string; updatedByUserId: number }) => ({
        onDuplicateKeyUpdate: async () => {
          dbState.value = row.value;
          dbState.updatedByUserId = row.updatedByUserId;
        },
      }),
    }),
  }),
}));

vi.mock("./redisSharedState", () => ({
  getRedisClient: () => null,
}));

import {
  getProviderCapacityConfig,
  getProviderCapacityFor,
  resetProviderCapacityConfigCacheForTests,
  updateProviderCapacityConfig,
} from "./providerCapacityConfig";

describe("provider capacity config", () => {
  beforeEach(() => {
    dbState.value = null;
    dbState.updatedByUserId = null;
    vi.stubEnv("QRONOS_PROVIDER_KEY_MAX_CONCURRENT", "7");
    vi.stubEnv("QRONOS_PROVIDER_QUEUE_WAIT_MS", "1234");
    resetProviderCapacityConfigCacheForTests();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    resetProviderCapacityConfigCacheForTests();
  });

  it("uses environment defaults when no saved config exists", async () => {
    const view = await getProviderCapacityConfig();
    expect(view.defaults).toEqual({ maxConcurrentPerKey: 7, queueWaitMs: 1234 });
    expect(view.effective).toEqual({ maxConcurrentPerKey: 7, queueWaitMs: 1234 });
    expect(await getProviderCapacityFor("tokenrouter")).toEqual({ maxConcurrentPerKey: 7, queueWaitMs: 1234 });
  });

  it("saves global and provider override values", async () => {
    await getProviderCapacityConfig();
    const updated = await updateProviderCapacityConfig(
      {
        maxConcurrentPerKey: 30,
        queueWaitMs: 4000,
        providers: [{ providerSlug: "tokenrouter", maxConcurrentPerKey: 5, queueWaitMs: 900 }],
      },
      42
    );
    expect(dbState.updatedByUserId).toBe(42);
    expect(updated.effective).toEqual({ maxConcurrentPerKey: 30, queueWaitMs: 4000 });
    expect(await getProviderCapacityFor("tokenrouter")).toEqual({ maxConcurrentPerKey: 5, queueWaitMs: 900 });
    expect(await getProviderCapacityFor("other")).toEqual({ maxConcurrentPerKey: 30, queueWaitMs: 4000 });
  });

  it("clearing values falls back to env defaults and removes empty overrides", async () => {
    await getProviderCapacityConfig();
    await updateProviderCapacityConfig(
      {
        maxConcurrentPerKey: null,
        queueWaitMs: null,
        providers: [{ providerSlug: "tokenrouter", maxConcurrentPerKey: null, queueWaitMs: null }],
      },
      1
    );
    expect(await getProviderCapacityFor("tokenrouter")).toEqual({ maxConcurrentPerKey: 7, queueWaitMs: 1234 });
  });
});
