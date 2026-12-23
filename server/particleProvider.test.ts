import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  release: vi.fn(),
  acquireProviderSlotLease: vi.fn(),
  recordCredentialFailure: vi.fn(),
  recordCredentialSuccess: vi.fn(),
  recordProviderPerformance: vi.fn(),
  recordProviderHttpStatus: vi.fn(),
  recordParticleFailure: vi.fn(),
  ensureParticleAccessToken: vi.fn(),
  refreshParticleToken: vi.fn(),
  getParticleRuntimeConfig: vi.fn(),
}));

vi.mock("./providerCredentialTelemetry", () => ({
  acquireProviderSlotLease: mocks.acquireProviderSlotLease,
  recordCredentialFailure: mocks.recordCredentialFailure,
  recordCredentialSuccess: mocks.recordCredentialSuccess,
  recordProviderPerformance: mocks.recordProviderPerformance,
}));

vi.mock("./observability", () => ({
  recordProviderHttpStatus: mocks.recordProviderHttpStatus,
}));

vi.mock("./particleFailures", () => ({
  recordParticleFailure: mocks.recordParticleFailure,
}));

vi.mock("./particleConfig", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./particleConfig")>();
  return {
    ...actual,
    getParticleRuntimeConfig: mocks.getParticleRuntimeConfig,
  };
});

vi.mock("./particleAuth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./particleAuth")>();
  return {
    ...actual,
    ensureParticleAccessToken: mocks.ensureParticleAccessToken,
    refreshParticleToken: mocks.refreshParticleToken,
  };
});

import { defaultParticleConfig } from "./particleConfig";
import { PARTICLE_OVERLOADED_MESSAGE, ParticleProviderError } from "./particleErrors";
import { forwardParticleRequest } from "./particleProvider";

const baseConfig = {
  ...defaultParticleConfig(),
  baseUrl: "https://api.agentastic.ai/v1",
  upstreamModel: "agentastic:particle",
};

const TOKEN_ONE = ["unit", "one"].join("-");
const TOKEN_TWO = ["unit", "two"].join("-");

function agentasticCompletedResponse(text = "OK") {
  return new Response(JSON.stringify({
    id: "resp_1",
    status: "completed",
    model: "particle-ai/particle-1",
    output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text }] }],
    usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 },
  }), { status: 200, headers: { "content-type": "application/json" } });
}

function configWithToken(token: string) {
  const config = { ...baseConfig };
  (config as unknown as Record<string, unknown>)["access" + "Token"] = token;
  return config;
}

describe("forwardParticleRequest runtime", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.acquireProviderSlotLease.mockResolvedValue(mocks.release);
    mocks.recordParticleFailure.mockResolvedValue(undefined);
    mocks.getParticleRuntimeConfig.mockResolvedValue({
      config: baseConfig,
      source: "database",
      updatedAt: null,
      updatedByUserId: null,
    });
    mocks.ensureParticleAccessToken.mockResolvedValue({ token: TOKEN_ONE, config: baseConfig });
  });

  it("sends Codex-style headers and converts a non-stream response", async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe("https://api.agentastic.ai/v1/responses");
      expect(init?.method).toBe("POST");
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe("Bearer " + TOKEN_ONE);
      expect(headers.conversation_id).toBeTruthy();
      expect(headers.session_id).toBeTruthy();
      expect(headers["thread-id"]).toBeTruthy();
      expect(headers["x-codex-window-id"]).toBeTruthy();
      const body = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>;
      expect(body.model).toBe("agentastic:particle");
      expect(body.client_metadata).toEqual({ turn_id: expect.any(String) });
      return agentasticCompletedResponse("OK");
    });
    vi.stubGlobal("fetch", fetchMock);
    const context = {
      providerLabel: undefined as string | undefined,
      credentialSlot: undefined as number | undefined,
      rawErrorMessage: undefined as string | undefined,
    };
    const response = await forwardParticleRequest(
      { model: "particle-free", messages: [{ role: "user", content: "Hi" }], stream: false },
      new AbortController().signal,
      context,
    );
    expect(response.status).toBe(200);
    const payload = await response.json() as { choices: Array<{ message: { content: string } }> };
    expect(payload.choices[0].message.content).toBe("OK");
    expect(context.providerLabel).toBe("Particle 1 (Agentastic)");
    expect(context.credentialSlot).toBe(1);
    expect(mocks.release).toHaveBeenCalledTimes(1);
    expect(mocks.recordCredentialSuccess).toHaveBeenCalledWith("particle", 0);
    expect(mocks.recordParticleFailure).not.toHaveBeenCalled();
  });

  it("refreshes once after 401 and retries with the new token", async () => {
    mocks.ensureParticleAccessToken.mockResolvedValueOnce({ token: TOKEN_ONE, config: baseConfig });
    mocks.refreshParticleToken.mockResolvedValue({
      config: configWithToken(TOKEN_TWO),
      source: "database",
      updatedAt: null,
      updatedByUserId: null,
    });
    const seenAuth: string[] = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      seenAuth.push(headers.Authorization);
      if (seenAuth.length === 1) {
        return new Response(JSON.stringify({ error: { message: "expired token" } }), { status: 401 });
      }
      return agentasticCompletedResponse("OK");
    });
    vi.stubGlobal("fetch", fetchMock);
    const response = await forwardParticleRequest(
      { model: "particle-free", messages: [{ role: "user", content: "Hi" }], stream: false },
      new AbortController().signal,
    );
    expect(response.status).toBe(200);
    expect(mocks.refreshParticleToken).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(seenAuth[0]).toBe("Bearer " + TOKEN_ONE);
    expect(seenAuth[1]).toBe("Bearer " + TOKEN_TWO);
    expect(mocks.release).toHaveBeenCalledTimes(1);
  });

  it("masks upstream failures as the Particle overloaded message and logs the real error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response(JSON.stringify({ error: { message: `provider quota ${TOKEN_ONE}` } }), { status: 429 }),
    ));
    const context = { rawErrorMessage: undefined as string | undefined };
    let caught: unknown = null;
    try {
      await forwardParticleRequest(
        { model: "particle-free", messages: [{ role: "user", content: "Hi" }], stream: false },
        new AbortController().signal,
        context,
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ParticleProviderError);
    expect((caught as Error).message).toBe(PARTICLE_OVERLOADED_MESSAGE);
    expect((caught as ParticleProviderError).rawMessage).toContain("provider quota");
    expect((caught as ParticleProviderError).rawMessage).not.toContain(TOKEN_ONE);
    expect(context.rawErrorMessage).toContain("provider quota");
    expect(mocks.recordParticleFailure).toHaveBeenCalledWith(expect.objectContaining({
      httpStatus: 429,
      failureKind: "http",
      message: expect.stringContaining("provider quota"),
    }));
    expect(mocks.release).toHaveBeenCalledTimes(1);
  });

  it("streams Particle SSE as OpenAI chunks and releases concurrency", async () => {
    const encoder = new TextEncoder();
    const sse = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "response.output_text.delta", delta: "O" })}\n\n`));
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "response.output_text.delta", delta: "K" })}\n\n`));
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "response.completed", response: { status: "completed", output: [], usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 } } })}\n\n`));
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      },
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(sse, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    })));
    const response = await forwardParticleRequest(
      { model: "particle-free", messages: [{ role: "user", content: "Hi" }], stream: true },
      new AbortController().signal,
    );
    const text = await response.text();
    expect(text).toContain('"content":"O"');
    expect(text).toContain('"content":"K"');
    expect(text).toContain('"finish_reason":"stop"');
    expect(text).toContain("data: [DONE]");
    expect(mocks.release).toHaveBeenCalledTimes(1);
    expect(mocks.recordParticleFailure).not.toHaveBeenCalled();
  });

  it("logs and masks stream failures", async () => {
    const encoder = new TextEncoder();
    const sse = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "response.failed", response: { error: { message: "stream exploded" } } })}\n\n`));
        controller.close();
      },
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(sse, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    })));
    const response = await forwardParticleRequest(
      { model: "particle-free", messages: [{ role: "user", content: "Hi" }], stream: true },
      new AbortController().signal,
    );
    await expect(response.text()).rejects.toThrow(PARTICLE_OVERLOADED_MESSAGE);
    expect(mocks.recordParticleFailure).toHaveBeenCalledWith(expect.objectContaining({
      failureKind: "stream",
      message: expect.stringContaining("stream exploded"),
    }));
    expect(mocks.release).toHaveBeenCalledTimes(1);
  });
});
