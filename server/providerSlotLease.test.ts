import { afterEach, describe, expect, it } from "vitest";
import { acquireProviderSlotLease, getProviderSlotConcurrency, resetProviderCredentialTelemetry } from "./providerCredentialTelemetry";

const originalMax = process.env.QRONOS_PROVIDER_KEY_MAX_CONCURRENT;
const originalWait = process.env.QRONOS_PROVIDER_QUEUE_WAIT_MS;

afterEach(() => {
  resetProviderCredentialTelemetry();
  if (originalMax === undefined) delete process.env.QRONOS_PROVIDER_KEY_MAX_CONCURRENT;
  else process.env.QRONOS_PROVIDER_KEY_MAX_CONCURRENT = originalMax;
  if (originalWait === undefined) delete process.env.QRONOS_PROVIDER_QUEUE_WAIT_MS;
  else process.env.QRONOS_PROVIDER_QUEUE_WAIT_MS = originalWait;
});

describe("provider slot concurrency lease", () => {
  it("caps a key slot and wakes a queued request when released", async () => {
    process.env.QRONOS_PROVIDER_KEY_MAX_CONCURRENT = "1";
    process.env.QRONOS_PROVIDER_QUEUE_WAIT_MS = "200";
    const release = await acquireProviderSlotLease("tokenrouter", 0);
    expect(getProviderSlotConcurrency("tokenrouter", 0)).toBe(1);
    const waiting = acquireProviderSlotLease("tokenrouter", 0);
    release();
    const secondRelease = await waiting;
    expect(getProviderSlotConcurrency("tokenrouter", 0)).toBe(1);
    secondRelease();
    expect(getProviderSlotConcurrency("tokenrouter", 0)).toBe(0);
  });

  it("rejects a queued request when the wait expires", async () => {
    process.env.QRONOS_PROVIDER_KEY_MAX_CONCURRENT = "1";
    process.env.QRONOS_PROVIDER_QUEUE_WAIT_MS = "10";
    const release = await acquireProviderSlotLease("tokenrouter", 1);
    await expect(acquireProviderSlotLease("tokenrouter", 1)).rejects.toThrow(/queue wait timed out/i);
    release();
  });
});
