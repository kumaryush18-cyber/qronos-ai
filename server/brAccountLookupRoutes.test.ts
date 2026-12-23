import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";

const mocks = vi.hoisted(() => ({
  getUserByEmail: vi.fn(),
  getCreditProfile: vi.fn(),
  getUserTier: vi.fn(),
  isDiscordVerified: vi.fn(),
}));

vi.mock("./db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./db")>();
  return {
    ...actual,
    getUserByEmail: mocks.getUserByEmail,
    getCreditProfile: mocks.getCreditProfile,
    getUserTier: mocks.getUserTier,
    isDiscordVerified: mocks.isDiscordVerified,
  };
});

import { registerBrAccountLookupRoutes } from "./brAccountLookupRoutes";

function capture() {
  let handler: ((req: Request, res: Response) => Promise<unknown>) | null = null;
  const app = { post(path: string, fn: (req: Request, res: Response) => Promise<unknown>) { if (path === "/api/br/account-lookup") handler = fn; } };
  registerBrAccountLookupRoutes(app as never);
  return handler!;
}

function fakeRes() {
  const state = { status: 200, body: undefined as unknown };
  const res = {
    status(code: number) { state.status = code; return res; },
    json(payload: unknown) { state.body = payload; return res; },
  };
  return { res: res as unknown as Response, state };
}

function lookupRequest(body: unknown, headers: Record<string, string> = {}) {
  return { body, headers } as unknown as Request;
}

describe("br.qronos.me account lookup", () => {
  const oldSecret = process.env.BR_QRONOS_LOOKUP_SECRET;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.BR_QRONOS_LOOKUP_SECRET = "br-test-secret";
    mocks.getUserByEmail.mockResolvedValue(undefined);
    mocks.getCreditProfile.mockResolvedValue(null);
    mocks.getUserTier.mockResolvedValue("free");
    mocks.isDiscordVerified.mockResolvedValue(false);
  });

  afterEach(() => {
    if (oldSecret === undefined) delete process.env.BR_QRONOS_LOOKUP_SECRET;
    else process.env.BR_QRONOS_LOOKUP_SECRET = oldSecret;
  });

  it("rejects requests without the shared secret", async () => {
    const handler = capture();
    const { res, state } = fakeRes();
    await handler(lookupRequest({ email: "a@example.com" }), res);
    expect(state.status).toBe(401);
  });

  it("returns 503 when the shared secret is not configured", async () => {
    delete process.env.BR_QRONOS_LOOKUP_SECRET;
    const handler = capture();
    const { res, state } = fakeRes();
    await handler(lookupRequest({ email: "a@example.com" }, { "x-br-lookup-secret": "x" }), res);
    expect(state.status).toBe(503);
  });

  it("returns found false when the Qronos account does not exist", async () => {
    const handler = capture();
    const { res, state } = fakeRes();
    await handler(lookupRequest({ email: "missing@example.com" }, { "x-br-lookup-secret": "br-test-secret" }), res);
    expect(state.status).toBe(200);
    expect(state.body).toEqual({ found: false, account: null });
  });

  it("returns plan, PAYG, and token balances for an existing account", async () => {
    mocks.getUserByEmail.mockResolvedValue({
      id: 960003,
      name: "Daniel Ferraz",
      email: "danielferrazmm@hotmail.com",
      isSuspended: false,
    });
    mocks.getCreditProfile.mockResolvedValue({
      balanceNanos: 710_908_211_365,
      paygBalanceNanos: 9_063_388_600,
      codingPlanTokens: 8_500_000,
      creditsEnabled: true,
    });
    mocks.getUserTier.mockResolvedValue("pro");
    mocks.isDiscordVerified.mockResolvedValue(true);
    const handler = capture();
    const { res, state } = fakeRes();
    await handler(lookupRequest(
      { email: " DanielFerrazMM@hotmail.com " },
      { authorization: "Bearer br-test-secret" },
    ), res);
    expect(state.status).toBe(200);
    expect(state.body).toMatchObject({
      found: true,
      account: {
        id: 960003,
        email: "danielferrazmm@hotmail.com",
        plan: "pro",
        planName: "Pro",
        paygBalanceNanos: 9_063_388_600,
        paygBalanceUsd: 9.0634,
        codingPlanTokens: 8_500_000,
        creditBalanceNanos: 710_908_211_365,
        creditBalanceUsd: 710.9082,
        creditsEnabled: true,
        discordVerified: true,
        suspended: false,
      },
    });
  });
});
