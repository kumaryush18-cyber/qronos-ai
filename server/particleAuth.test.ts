import { describe, expect, it, vi } from "vitest";
import { defaultParticleConfig } from "./particleConfig";
import {
  buildParticleRequestHeaders,
  fetchParticleTokenRefresh,
  generateParticleRequestIdentity,
  particleTokenEndpoint,
} from "./particleAuth";

function fakeJwt(payload: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value), "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode(payload)}.sig`;
}

describe("Particle auth helpers", () => {
  it("builds the refresh token endpoint safely", () => {
    expect(particleTokenEndpoint("https://auth.agentastic.ai/auth/v1/")).toBe(
      "https://auth.agentastic.ai/auth/v1/token?grant_type=refresh_token",
    );
  });

  it("builds required per-request headers and fresh UUID identities", () => {
    const config = {
      ...defaultParticleConfig(),
      installationId: "install-1",
      originator: "agentastic_cli",
      clientVersion: "0.28.0",
      userAgent: "ParticleTest/1.0",
      extraHeaders: { "x-codex-beta-features": "responses=1" },
    };
    const first = generateParticleRequestIdentity();
    const second = generateParticleRequestIdentity();
    expect(first.conversationId).not.toBe(second.conversationId);
    expect(first.turnId).not.toBe(second.turnId);
    const headers = buildParticleRequestHeaders(config, "access-token-value", first);
    expect(headers.Authorization).toBe("Bearer access-token-value");
    expect(headers.conversation_id).toBe(first.conversationId);
    expect(headers.session_id).toBe(first.sessionId);
    expect(headers["thread-id"]).toBe(first.threadId);
    expect(headers["x-codex-window-id"]).toBe(first.windowId);
    expect(headers["x-codex-installation-id"]).toBe("install-1");
    expect(headers.originator).toBe("agentastic_cli");
    expect(headers.version).toBe("0.28.0");
    expect(headers["User-Agent"]).toBe("ParticleTest/1.0");
    expect(headers["x-codex-beta-features"]).toBe("responses=1");
  });

  it("exchanges a refresh token through Agentastic auth endpoint", async () => {
    const accessToken = fakeJwt({ exp: 2_100_000_000, email: "a@example.com" });
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      expect(String(_url)).toContain("/token?grant_type=refresh_token");
      const body = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>;
      expect(body.refresh_token).toBe("refresh-input");
      const headers = init?.headers as Record<string, string>;
      expect(headers.apikey).toBeTruthy();
      expect(headers.Authorization).toMatch(/^Bearer /);
      return new Response(
        JSON.stringify({ access_token: accessToken, refresh_token: "refresh-output", expires_in: 3600 }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const config = {
      ...defaultParticleConfig(),
      refreshToken: "refresh-input",
    };
    const refreshed = await fetchParticleTokenRefresh(config, fetchImpl);
    expect(refreshed.accessToken).toBe(accessToken);
    expect(refreshed.refreshToken).toBe("refresh-output");
    expect(refreshed.expiresAt).toBe(2_100_000_000_000);
  });

  it("reports the real Agentastic error when refresh fails", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ error_description: "refresh_token_already_used" }), { status: 400 }),
    ) as unknown as typeof fetch;
    const config = { ...defaultParticleConfig(), refreshToken: "used-token" };
    await expect(fetchParticleTokenRefresh(config, fetchImpl)).rejects.toThrow("refresh_token_already_used");
  });

  it("rejects refresh without a saved refresh token", async () => {
    const config = defaultParticleConfig();
    await expect(fetchParticleTokenRefresh(config)).rejects.toThrow("refresh token is not saved");
  });
});
