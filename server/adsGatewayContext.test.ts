import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";

const mocks = vi.hoisted(() => ({
  authenticatedUser: null as { id: number } | null,
  authenticateRequest: vi.fn(),
  fetchGravityAdResult: vi.fn(),
}));

vi.mock("./_core/sdk", () => ({
  sdk: {
    authenticateRequest: mocks.authenticateRequest,
  },
}));

vi.mock("./gravityAds", () => ({
  fetchGravityAdResult: mocks.fetchGravityAdResult,
}));

import { registerAdsGateway } from "./adsGateway";
import { recordAdUserContext, resetAdUserContextForTests } from "./adUserContext";

type Handler = (req: Request, res: Response) => Promise<unknown>;

function capture() {
  const handlers: Record<string, Handler> = {};
  const app = {
    get(path: string, handler: Handler) {
      handlers[path] = handler;
    },
    post(path: string, handler: Handler) {
      handlers[path] = handler;
    },
  };
  registerAdsGateway(app as never);
  return handlers;
}

function fakeRes() {
  const state = { status: 200, headers: {} as Record<string, string>, body: undefined as unknown };
  const res = {
    setHeader(name: string, value: string) {
      state.headers[name.toLowerCase()] = value;
    },
    status(code: number) {
      state.status = code;
      return res;
    },
    json(payload: unknown) {
      state.body = payload;
      return res;
    },
    end() {
      return res;
    },
  };
  return { res: res as unknown as Response, state };
}

function gravityRequest(messages: unknown[] = [], headers: Record<string, string> = {}) {
  return {
    body: {
      messages,
      placement: "below_response",
      placement_id: "Qronos-AI-Below-response",
      surface: "web",
    },
    headers: { cookie: "session=test", ...headers },
    socket: { remoteAddress: "203.0.113.9" },
  } as unknown as Request;
}

describe("dashboard Gravity ad context", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAdUserContextForTests();
    delete process.env.REDIS_URL;
    mocks.authenticatedUser = { id: 42 };
    mocks.authenticateRequest.mockImplementation(async () => mocks.authenticatedUser);
    mocks.fetchGravityAdResult.mockResolvedValue({
      ad: null,
      upstream: 204,
      placementId: "Qronos-AI-Below-response",
      fill: 0,
    });
  });

  afterEach(() => {
    resetAdUserContextForTests();
  });

  it("uses the signed-in user's own latest pair when the dashboard sends no messages", async () => {
    await recordAdUserContext(42, {
      userMessage: "real API user prompt",
      assistantMessage: "real API assistant reply",
    });
    const handlers = capture();
    const { res } = fakeRes();
    await handlers["/api/ads/gravity"]!(gravityRequest(), res);
    const passed = mocks.fetchGravityAdResult.mock.calls[0][0] as unknown[];
    expect(passed).toEqual([
      { role: "user", content: "real API user prompt" },
      { role: "assistant", content: "real API assistant reply" },
    ]);
  });

  it("keeps the existing fallback path when the user has no context", async () => {
    const handlers = capture();
    const { res } = fakeRes();
    await handlers["/api/ads/gravity"]!(gravityRequest(), res);
    const passed = mocks.fetchGravityAdResult.mock.calls[0][0] as unknown[];
    expect(passed).toEqual([]);
  });

  it("never reads another user's context, even if x-ad-user-id names them", async () => {
    await recordAdUserContext(42, {
      userMessage: "private prompt from account 42",
      assistantMessage: "private reply from account 42",
    });
    mocks.authenticatedUser = { id: 99 };
    const handlers = capture();
    const { res } = fakeRes();
    await handlers["/api/ads/gravity"]!(gravityRequest([], { "x-ad-user-id": "u42" }), res);
    const passed = mocks.fetchGravityAdResult.mock.calls[0][0] as unknown[];
    expect(passed).toEqual([]);
  });

  it("keeps client-provided Playground messages instead of loading context", async () => {
    await recordAdUserContext(42, {
      userMessage: "stored API prompt",
      assistantMessage: "stored API reply",
    });
    const handlers = capture();
    const { res } = fakeRes();
    await handlers["/api/ads/gravity"]!(
      gravityRequest([
        { role: "user", content: "playground query" },
        { role: "assistant", content: "playground answer" },
      ]),
      res,
    );
    const passed = mocks.fetchGravityAdResult.mock.calls[0][0] as unknown[];
    expect(passed).toEqual([
      { role: "user", content: "playground query" },
      { role: "assistant", content: "playground answer" },
    ]);
    expect(mocks.authenticateRequest).not.toHaveBeenCalled();
  });
});
