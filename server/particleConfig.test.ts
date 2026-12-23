import { describe, expect, it } from "vitest";
import {
  applyParticleConfigPatch,
  decodeParticleJwtClaims,
  defaultParticleConfig,
  maskParticleConfig,
  particleTokenStatus,
  sanitizeParticleExtraHeaders,
  type ParticleProviderConfig,
} from "./particleConfig";
import { PARTICLE_OVERLOADED_MESSAGE } from "./particleErrors";

function fakeJwt(payload: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value), "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode(payload)}.signature`;
}

describe("Particle config helpers", () => {
  it("decodes JWT claims and rejects malformed tokens", () => {
    const token = fakeJwt({ exp: 1_900_000_000, email: "a@example.com", sub: "user-1" });
    const claims = decodeParticleJwtClaims(token);
    expect(claims.expMs).toBe(1_900_000_000_000);
    expect(claims.email).toBe("a@example.com");
    expect(claims.sub).toBe("user-1");
    expect(() => decodeParticleJwtClaims("not-a-jwt")).toThrow("valid JWT");
  });

  it("applies admin patches, keeps blank tokens, and derives token expiry", () => {
    const current = defaultParticleConfig();
    const token = fakeJwt({ exp: 2_000_000_000, email: "a@example.com" });
    const next = applyParticleConfigPatch(current, {
      baseUrl: "https://api.agentastic.ai/v1/",
      upstreamModel: "agentastic:code-free",
      accessToken: token,
      refreshToken: "refresh-secret",
      authAnonKey: "anon-key-value",
      installationId: "install-1",
      originator: "agentastic_cli",
      extraHeaders: { "x-codex-beta-features": "responses=1" },
    });
    expect(next.baseUrl).toBe("https://api.agentastic.ai/v1");
    expect(next.upstreamModel).toBe("agentastic:code-free");
    expect(next.accessToken).toBe(token);
    expect(next.refreshToken).toBe("refresh-secret");
    expect(next.accessTokenExpiresAt).toBe(2_000_000_000_000);
    expect(next.extraHeaders).toEqual({ "x-codex-beta-features": "responses=1" });

    const kept = applyParticleConfigPatch(next, { accessToken: "", refreshToken: "", enabled: false });
    expect(kept.accessToken).toBe(token);
    expect(kept.refreshToken).toBe("refresh-secret");
    expect(kept.enabled).toBe(false);

    const reset = applyParticleConfigPatch(next, { resetAuthAnonKey: true });
    expect(reset.authAnonKey).toBe("");
  });

  it("rejects unsafe URLs, headers, line breaks and bad tokens", () => {
    const current = defaultParticleConfig();
    expect(() => applyParticleConfigPatch(current, { baseUrl: "http://api.agentastic.ai/v1" })).toThrow("https://");
    expect(() => applyParticleConfigPatch(current, { authUrl: "ftp://auth.example" })).toThrow("https://");
    expect(() => applyParticleConfigPatch(current, { upstreamModel: "bad model name" })).toThrow("unsupported characters");
    expect(() => applyParticleConfigPatch(current, { accessToken: "not-a-jwt" })).toThrow("valid JWT");
    expect(() => applyParticleConfigPatch(current, { installationId: "line1\nline2" })).toThrow("line breaks");
    expect(() => sanitizeParticleExtraHeaders({ authorization: "Bearer x" })).toThrow("reserved or sensitive");
    expect(() => sanitizeParticleExtraHeaders({ "x-custom": "ok\r\nbad" })).toThrow("line breaks");
  });

  it("masks tokens and fingerprints without leaking the token", () => {
    const token = fakeJwt({ exp: Math.floor(Date.now() / 1000) + 3600, email: "a@example.com" });
    const stateConfig: ParticleProviderConfig = {
      ...defaultParticleConfig(),
      accessToken: token,
      refreshToken: "refresh-secret",
      accessTokenExpiresAt: Date.now() + 3600_000,
      authAnonKey: "custom-anon-key",
    };
    const view = maskParticleConfig({
      config: stateConfig,
      source: "database",
      updatedAt: new Date().toISOString(),
      updatedByUserId: 7,
    });
    const serialized = JSON.stringify(view);
    expect(serialized).not.toContain(token);
    expect(serialized).not.toContain("refresh-secret");
    expect(view.hasAccessToken).toBe(true);
    expect(view.hasRefreshToken).toBe(true);
    expect(view.tokenStatus).toBe("valid");
    expect(view.overloadedUserMessage).toBe(PARTICLE_OVERLOADED_MESSAGE);
    expect(view.usingDefaultAuthAnonKey).toBe(false);
  });

  it("classifies token status as valid, expiring, expired and missing", () => {
    const base = defaultParticleConfig();
    const now = Date.now();
    expect(particleTokenStatus(base, now)).toBe("missing");
    expect(particleTokenStatus({ ...base, accessToken: "x", accessTokenExpiresAt: null }, now)).toBe("unknown");
    expect(particleTokenStatus({ ...base, accessToken: "x", accessTokenExpiresAt: now + 60_000_000 }, now)).toBe("valid");
    expect(particleTokenStatus({ ...base, accessToken: "x", accessTokenExpiresAt: now + 60_000 }, now)).toBe("expiring");
    expect(particleTokenStatus({ ...base, accessToken: "x", accessTokenExpiresAt: now - 1 }, now)).toBe("expired");
  });
});
