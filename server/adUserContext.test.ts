import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AD_USER_CONTEXT_MAX_CHARS,
  adUserContextKey,
  clearAdUserContext,
  getAdUserContext,
  latestUserMessageText,
  recordAdUserContext,
  resetAdUserContextForTests,
  sanitizeAdMessageText,
} from "./adUserContext";

describe("per-user ad context store", () => {
  const originalRedisUrl = process.env.REDIS_URL;

  beforeEach(() => {
    delete process.env.REDIS_URL;
    resetAdUserContextForTests();
  });

  afterEach(() => {
    resetAdUserContextForTests();
    if (originalRedisUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = originalRedisUrl;
  });

  it("extracts the newest user message text from string and array content", () => {
    expect(latestUserMessageText([
      { role: "user", content: "old" },
      { role: "assistant", content: "reply" },
      { role: "user", content: [{ type: "text", text: "newest" }] },
    ])).toBe("newest");
    expect(latestUserMessageText([{ role: "assistant", content: "only assistant" }])).toBe("");
  });

  it("uses a per-user Redis key", () => {
    expect(adUserContextKey(42)).toBe("qronos:v1:ads:user-context:42");
    expect(adUserContextKey(42)).not.toBe(adUserContextKey(43));
  });

  it("sanitizes control bytes, secrets and limits length", () => {
    const huge = `\u001B[31mhello\u001B[0m Bearer secret-token sk-abcdefghijklmnop ${"x".repeat(AD_USER_CONTEXT_MAX_CHARS + 100)}`;
    const cleaned = sanitizeAdMessageText(huge);
    expect(cleaned).not.toContain("\u001B");
    expect(cleaned).not.toContain("secret-token");
    expect(cleaned).not.toContain("sk-abcdefghijklmnop");
    expect(cleaned).toContain("[redacted");
    expect(cleaned.length).toBeLessThanOrEqual(AD_USER_CONTEXT_MAX_CHARS);
  });

  it("stores exactly the latest user + assistant pair and replaces the old one", async () => {
    expect(await recordAdUserContext(7, { userMessage: "first prompt", assistantMessage: "first reply" })).toBe(true);
    await recordAdUserContext(7, { userMessage: "second prompt", assistantMessage: "second reply" });
    const context = await getAdUserContext(7);
    expect(context?.messages).toEqual([
      { role: "user", content: "second prompt" },
      { role: "assistant", content: "second reply" },
    ]);
    expect(await getAdUserContext(8)).toBeNull();
  });

  it("does not store a pair when either side is empty", async () => {
    expect(await recordAdUserContext(9, { userMessage: "prompt", assistantMessage: "" })).toBe(false);
    expect(await recordAdUserContext(9, { userMessage: "", assistantMessage: "reply" })).toBe(false);
    expect(await getAdUserContext(9)).toBeNull();
  });

  it("clears one user's context without touching another user", async () => {
    await recordAdUserContext(1, { userMessage: "u1", assistantMessage: "a1" });
    await recordAdUserContext(2, { userMessage: "u2", assistantMessage: "a2" });
    await clearAdUserContext(1);
    expect(await getAdUserContext(1)).toBeNull();
    expect((await getAdUserContext(2))?.messages[0].content).toBe("u2");
  });

  it("expires the memory context after the 30-minute TTL", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-23T12:00:00Z"));
      await recordAdUserContext(5, { userMessage: "expiring prompt", assistantMessage: "expiring reply" });
      expect(await getAdUserContext(5)).not.toBeNull();
      vi.setSystemTime(new Date("2026-12-23T12:30:01Z"));
      expect(await getAdUserContext(5)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not overwrite a good context with an invalid or failed turn", async () => {
    await recordAdUserContext(6, { userMessage: "good prompt", assistantMessage: "good reply" });
    expect(await recordAdUserContext(6, { userMessage: "", assistantMessage: "failed" })).toBe(false);
    expect(await recordAdUserContext(6, { userMessage: "failed", assistantMessage: "" })).toBe(false);
    expect((await getAdUserContext(6))?.messages).toEqual([
      { role: "user", content: "good prompt" },
      { role: "assistant", content: "good reply" },
    ]);
  });
});
