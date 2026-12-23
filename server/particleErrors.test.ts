import { describe, expect, it } from "vitest";
import {
  PARTICLE_OVERLOADED_CODE,
  PARTICLE_OVERLOADED_MESSAGE,
  ParticleProviderError,
  extractParticleUpstreamError,
  redactParticleErrorText,
} from "./particleErrors";

describe("Particle error masking and redaction", () => {
  it("always exposes the fixed overloaded message and code", () => {
    const error = new ParticleProviderError({
      rawMessage: "HTTP 401 invalid token",
      httpStatus: 401,
      failureKind: "http",
    });
    expect(error.message).toBe(PARTICLE_OVERLOADED_MESSAGE);
    expect(error.code).toBe(PARTICLE_OVERLOADED_CODE);
    expect(error.rawMessage).toBe("HTTP 401 invalid token");
    expect(error.status).toBe(503);
  });

  it("redacts bearer tokens, JWTs, token fields and query secrets", () => {
    const secret = "refresh-secret-value";
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJleHAiOjQxMDI0NDQ4MDB9.signaturevalue";
    const raw = `failed Authorization: Bearer ${jwt} access_token=${jwt} refresh_token="${secret}" https://x/?apikey=abc123`;
    const redacted = redactParticleErrorText(raw, [secret]);
    expect(redacted).not.toContain(jwt);
    expect(redacted).not.toContain(secret);
    expect(redacted).not.toContain("abc123");
    expect(redacted).toContain("[redacted");
  });

  it("extracts useful real error text from common Agentastic error envelopes", () => {
    expect(extractParticleUpstreamError(400, JSON.stringify({ error: { message: "bad input" } }))).toContain("bad input");
    expect(extractParticleUpstreamError(401, JSON.stringify({ detail: "Invalid token" }))).toContain("Invalid token");
    expect(extractParticleUpstreamError(502, "plain failure")).toContain("plain failure");
  });
});
