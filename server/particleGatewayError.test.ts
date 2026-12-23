import { describe, expect, it } from "vitest";
import { PUBLIC_PROVIDER_ERROR_MESSAGE, publicProviderErrorInfo } from "./openaiGateway";
import { PARTICLE_OVERLOADED_CODE, PARTICLE_OVERLOADED_MESSAGE, ParticleProviderError } from "./particleErrors";

describe("Particle gateway error envelope", () => {
  it("maps particle-free errors to the fixed overloaded message and code", () => {
    expect(publicProviderErrorInfo("particle-free")).toEqual({
      status: 503,
      message: PARTICLE_OVERLOADED_MESSAGE,
      code: PARTICLE_OVERLOADED_CODE,
    });
    expect(publicProviderErrorInfo("other-model", new ParticleProviderError({ rawMessage: "secret raw error" }))).toEqual({
      status: 503,
      message: PARTICLE_OVERLOADED_MESSAGE,
      code: PARTICLE_OVERLOADED_CODE,
    });
  });

  it("keeps the existing neutral error for other models", () => {
    expect(publicProviderErrorInfo("claude-haiku-5.5")).toEqual({
      status: 503,
      message: PUBLIC_PROVIDER_ERROR_MESSAGE,
      code: "provider_unavailable",
    });
  });
});
