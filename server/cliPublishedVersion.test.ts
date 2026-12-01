import { beforeEach, describe, expect, it } from "vitest";

import {
  describeVersionSource,
  fetchPublishedCliVersion,
  NPM_LATEST_URL,
  resetPublishedVersionCache,
  resolveLiveCliVersionInfo,
  versionFromPackument,
} from "./cliPublishedVersion";
import { CLI_LATEST_VERSION } from "./cliVersionGate";

/** A fetch that answers once with a chosen payload and counts its calls. */
function fakeFetch(payload: unknown, options: { ok?: boolean; fail?: boolean } = {}) {
  const calls: string[] = [];
  const impl = (async (url: string) => {
    calls.push(String(url));
    if (options.fail) throw new Error("offline");
    return {
      ok: options.ok ?? true,
      json: async () => payload,
    } as unknown as Response;
  }) as unknown as typeof fetch;
  return { calls, impl };
}

beforeEach(() => {
  resetPublishedVersionCache();
});

describe("reading the published version", () => {
  it("takes the version field of the packument", async () => {
    const { impl, calls } = fakeFetch({ version: "9.9.9" });
    await expect(fetchPublishedCliVersion({ fetchImpl: impl })).resolves.toBe("9.9.9");
    expect(calls[0]).toBe(NPM_LATEST_URL);
  });

  it("ignores a value that is not a release number", () => {
    expect(versionFromPackument({ version: "1.2" })).toBeUndefined();
    expect(versionFromPackument({ version: "latest" })).toBeUndefined();
    expect(versionFromPackument({ tag: "x" })).toBeUndefined();
    expect(versionFromPackument(null)).toBeUndefined();
    expect(versionFromPackument({ version: "1.0.37" })).toBe("1.0.37");
  });

  it("reads once and then answers from the cache", async () => {
    let now = 0;
    const { impl, calls } = fakeFetch({ version: "1.0.40" });
    await fetchPublishedCliVersion({ fetchImpl: impl, now: () => now });
    await fetchPublishedCliVersion({ fetchImpl: impl, now: () => now });
    expect(calls).toHaveLength(1);
    // Ten minutes later it asks again, so a release is noticed promptly.
    now = 11 * 60 * 1000;
    await fetchPublishedCliVersion({ fetchImpl: impl, now: () => now });
    expect(calls).toHaveLength(2);
  });

  it("keeps the last known version when the registry fails", async () => {
    const good = fakeFetch({ version: "1.0.41" });
    await fetchPublishedCliVersion({ fetchImpl: good.impl });
    const bad = fakeFetch({}, { fail: true });
    await expect(fetchPublishedCliVersion({ fetchImpl: bad.impl })).resolves.toBe("1.0.41");
  });

  it("answers nothing when it never knew and the registry is down", async () => {
    const { impl } = fakeFetch({}, { fail: true });
    await expect(fetchPublishedCliVersion({ fetchImpl: impl })).resolves.toBeUndefined();
  });
});

describe("the gate the CLI is served", () => {
  it("makes the newest publish the minimum as well", async () => {
    const { impl } = fakeFetch({ version: "1.0.38" });
    await expect(resolveLiveCliVersionInfo({}, { fetchImpl: impl })).resolves.toEqual({
      min: "1.0.38",
      latest: "1.0.38",
    });
  });

  it("falls back to the constant, never to a broken gate", async () => {
    const { impl } = fakeFetch({}, { fail: true });
    const info = await resolveLiveCliVersionInfo({}, { fetchImpl: impl });
    expect(info.min).toBe(CLI_LATEST_VERSION);
    expect(info.latest).toBe(CLI_LATEST_VERSION);
  });

  it("an explicit env override wins, in both directions", async () => {
    const { impl, calls } = fakeFetch({ version: "1.0.38" });
    const info = await resolveLiveCliVersionInfo(
      { QRONOS_CLI_LATEST_VERSION: "1.0.20", QRONOS_CLI_MIN_VERSION: "1.0.30" },
      { fetchImpl: impl },
    );
    expect(info).toEqual({ min: "1.0.30", latest: "1.0.20" });
    // The registry is not even asked.
    expect(calls).toHaveLength(0);
  });

  it("reports where the number came from", async () => {
    expect(describeVersionSource({})).toBe("constant");
    const { impl } = fakeFetch({ version: "1.0.39" });
    await fetchPublishedCliVersion({ fetchImpl: impl });
    expect(describeVersionSource({})).toBe("npm");
    expect(describeVersionSource({ QRONOS_CLI_LATEST_VERSION: "1.0.39" })).toBe("override");
  });
});
