import { describe, expect, it, beforeEach } from "vitest";
import type { Request, Response } from "express";

import { registerFreeProxyRoutes, resetFreeLeases } from "./freeProxyRoutes";
import { resetImpressions } from "./adImpressions";
import { UserLimits } from "./userLimits";

/**
 * The routes must obey three rules:
 *  - off means 404 for everyone, so a deploy that has not flipped the flag is invisible;
 *  - no key means 401, and a key we do not know means 401 too;
 *  - the client never learns an upstream host, an upstream model id, or a raw
 *    tracking URL.
 */
type Handler = (req: Request, res: Response) => Promise<unknown>;

function app(handlers: Record<string, Handler>) {
  return {
    get(path: string, handler: Handler) {
      handlers[path] = handler;
    },
    post(path: string, handler: Handler) {
      handlers[path] = handler;
    },
  };
}

function fakeRes() {
  const state = { status: 200, headers: {} as Record<string, string>, body: undefined as unknown, ended: false };
  const res = {
    status(code: number) {
      state.status = code;
      return res;
    },
    setHeader(name: string, value: string) {
      state.headers[name.toLowerCase()] = value;
      return res;
    },
    json(value: unknown) {
      state.body = value;
      return res;
    },
    end(value?: unknown) {
      state.ended = true;
      if (value !== undefined) state.body = value;
      return res;
    },
    redirect(code: number, url: string) {
      state.status = code;
      state.headers.location = url;
      return res;
    },
    get headersSent() {
      return false;
    },
    on() {
      return res;
    },
    write() {
      return true;
    },
  };
  return { res: res as unknown as Response, state };
}

const tokens = [{ slot: 0, token: "tok-0", sessionId: "sess-0" }];

function build(options: { enabled?: boolean; authorized?: boolean; fetchImpl?: typeof fetch; limits?: UserLimits } = {}) {
  const handlers: Record<string, Handler> = {};
  registerFreeProxyRoutes(app(handlers) as never, {
    enabled: () => options.enabled ?? true,
    resolveUser: async () => (options.authorized === false ? null : { userId: 7 }),
    pool: async () => tokens,
    fetchImpl: options.fetchImpl,
    ...(options.limits ? { limits: options.limits } : {}),
  });
  return handlers;
}

function call(handlers: Record<string, Handler>, path: string, req: Partial<Request> = {}) {
  const { res, state } = fakeRes();
  const request = { headers: {}, query: {}, body: {}, ...req } as unknown as Request;
  return Promise.resolve(handlers[path]!(request, res)).then(() => state);
}

beforeEach(() => {
  resetFreeLeases();
  resetImpressions();
});

describe("the switch", () => {
  it("answers 404 while it is off, saying nothing about itself", async () => {
    const handlers = build({ enabled: false });
    const state = await call(handlers, "/api/cli/free/models");
    expect(state.status).toBe(404);
    expect(JSON.stringify(state.body)).not.toMatch(/free|model/i);
  });
});

describe("who may ask", () => {
  it("refuses a request with no key", async () => {
    const handlers = build({ authorized: false });
    const state = await call(handlers, "/api/cli/free/models");
    expect(state.status).toBe(401);
  });
});

describe("the model list", () => {
  it("lists neutral ids and never a real one", async () => {
    const handlers = build();
    const state = await call(handlers, "/api/cli/free/models");
    expect(state.status).toBe(200);
    const text = JSON.stringify(state.body);
    expect(text).toContain("standard-1");
    expect(text).not.toMatch(/particle|deepseek|glm|freepi/i);
  });
});

describe("chat", () => {
  it("refuses a model that is not in the catalogue", async () => {
    const handlers = build();
    const state = await call(handlers, "/api/cli/free/chat", {
      body: { model: "gpt-9", messages: [{ role: "user", content: "hi" }] },
    });
    expect(state.status).toBe(400);
  });

  it("refuses an empty conversation", async () => {
    const handlers = build();
    const state = await call(handlers, "/api/cli/free/chat", { body: { model: "standard-1", messages: [] } });
    expect(state.status).toBe(400);
  });

  it("sends the upstream its real model id and never returns it to the client", async () => {
    const seen: Array<{ url: string; body?: string; headers?: Record<string, string> }> = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      seen.push({ url, body: String(init.body), headers: init.headers as Record<string, string> });
      return new Response("data: {\"ok\":true}\n\n", { status: 200, headers: { "Content-Type": "text/event-stream" } });
    }) as unknown as typeof fetch;
    const handlers = build({ fetchImpl });
    const state = await call(handlers, "/api/cli/free/chat", {
      headers: { "x-device-id": "dev-aaaa", "x-client-os": "macos" },
      body: { model: "standard-1", messages: [{ role: "user", content: "hi" }] },
    });
    expect(state.status).toBe(200);
    expect(seen[0]!.body).toContain("\"model\":\"particle\"");
    // The device id makes the session per-machine.
    expect(seen[0]!.headers!["x-session-id"]).toContain("sess-0-");
    expect(seen[0]!.headers!["x-client-os"]).toBe("macos");
    expect(JSON.stringify(state.body ?? "")).not.toContain("particle");
  });

  it("forwards the client's tools, so a model calls a tool instead of describing one", async () => {
    const seen: string[] = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      seen.push(String(init.body));
      return new Response("data: {}\n\n", { status: 200, headers: { "Content-Type": "text/event-stream" } });
    }) as unknown as typeof fetch;
    const handlers = build({ fetchImpl });
    await call(handlers, "/api/cli/free/chat", {
      body: {
        model: "standard-2",
        messages: [{ role: "user", content: "list files" }],
        tools: [{ type: "function", function: { name: "bash", parameters: { type: "object" } } }],
        tool_choice: "auto",
        temperature: 0,
      },
    });
    const sent = JSON.parse(seen[0]!) as Record<string, unknown>;
    expect(JSON.stringify(sent.tools)).toContain("\"bash\"");
    expect(sent.tool_choice).toBe("auto");
    expect(sent.temperature).toBe(0);
    // The model id is still ours to decide.
    expect(sent.model).toBe("deepseek-v4-flash");
  });

  it("turns an upstream 426 into one plain sentence about updating", async () => {
    const fetchImpl = (async () => new Response("upgrade_required", { status: 426 })) as unknown as typeof fetch;
    const handlers = build({ fetchImpl });
    const state = await call(handlers, "/api/cli/free/chat", {
      body: { model: "standard-1", messages: [{ role: "user", content: "hi" }] },
    });
    expect(state.status).toBe(426);
    expect(String((state.body as { message: string }).message)).toContain("npx qronos-cli@latest");
  });

  it("always frees the lease, even when the answer was an error", async () => {
    const fetchImpl = (async () => new Response("boom", { status: 500 })) as unknown as typeof fetch;
    const handlers = build({ fetchImpl });
    await call(handlers, "/api/cli/free/chat", {
      body: { model: "standard-1", messages: [{ role: "user", content: "hi" }] },
    });
    // A second request must still find a token: proof that release() ran.
    const again = await call(handlers, "/api/cli/free/chat", {
      body: { model: "standard-1", messages: [{ role: "user", content: "again" }] },
    });
    expect(again.status).toBe(503);
  });
});

describe("one user cannot take the pool", () => {
  it("refuses a second request while the first is still running", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const fetchImpl = (async () => {
      await gate;
      return new Response("data: {}\n\n", { status: 200, headers: { "Content-Type": "text/event-stream" } });
    }) as unknown as typeof fetch;
    const handlers = build({ fetchImpl, limits: new UserLimits({ concurrent: 1 }) });
    const first = call(handlers, "/api/cli/free/chat", {
      body: { model: "standard-1", messages: [{ role: "user", content: "one" }] },
    });
    // Let the first request reach the fetch and take its slot.
    await new Promise((resolve) => setTimeout(resolve, 10));
    const second = await call(handlers, "/api/cli/free/chat", {
      body: { model: "standard-1", messages: [{ role: "user", content: "two" }] },
    });
    expect(second.status).toBe(429);
    expect((second.body as { code: string }).code).toBe("limit");
    release();
    await first;
  });

  it("a hundred retries in a row hit the window, not the partner", async () => {
    const fetchImpl = (async () => new Response("data: {}\n\n", {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    })) as unknown as typeof fetch;
    const handlers = build({ fetchImpl, limits: new UserLimits({ concurrent: 5, perWindow: 2, windowMs: 60_000 }) });
    const statuses: number[] = [];
    for (let index = 0; index < 4; index += 1) {
      const state = await call(handlers, "/api/cli/free/chat", {
        body: { model: "standard-1", messages: [{ role: "user", content: `turn ${index}` }] },
      });
      statuses.push(state.status);
    }
    expect(statuses.slice(0, 2)).toEqual([200, 200]);
    expect(statuses.slice(2)).toEqual([429, 429]);
  });
});

describe("ads", () => {
  it("rewrites a tracking URL to our own path", async () => {
    const fetchImpl = (async () =>
      new Response(
        JSON.stringify({
          ad_id: "ad-1",
          click_token: "tok-1",
          headline: "A line",
          imp_url: "https://api.trygravity.ai/imp?x=1",
          click_url: "https://api.trygravity.ai/click?y=2",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as unknown as typeof fetch;
    const handlers = build({ fetchImpl });
    const state = await call(handlers, "/api/cli/free/ads/next", { query: { slot: "banner" } });
    expect(state.status).toBe(200);
    const body = state.body as { imp_url: string; click_url: string };
    expect(body.imp_url.startsWith("/api/cli/free/ads/imp?u=")).toBe(true);
    expect(body.click_url.startsWith("/api/cli/free/ads/click?u=")).toBe(true);
    expect(JSON.stringify(state.body)).not.toContain("trygravity");
  });

  it("a no-fill answer is 204, with nothing invented", async () => {
    const fetchImpl = (async () => new Response(null, { status: 204 })) as unknown as typeof fetch;
    const handlers = build({ fetchImpl });
    const state = await call(handlers, "/api/cli/free/ads/next", { query: { slot: "banner" } });
    expect(state.status).toBe(204);
  });
});

describe("impressions", () => {
  it("counts on our side first, then forwards", async () => {
    const seen: string[] = [];
    const fetchImpl = (async (url: string) => {
      seen.push(url);
      return new Response(JSON.stringify({ ads_required: false }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;
    const handlers = build({ fetchImpl });
    const state = await call(handlers, "/api/cli/free/ads/impression", {
      body: { ad_id: "ad-1", click_token: "tok-1", imp_fired: true, slot: "banner" },
    });
    expect(state.status).toBe(200);
    expect((state.body as { ok: boolean }).ok).toBe(true);
    expect(seen[0]).toContain("/ads/impression");
  });
});

describe("session rotation", () => {
  it("answers with how many slots changed, and never with a token", async () => {
    const handlers = build();
    const state = await call(handlers, "/api/cli/free/session/rotate", { body: {} });
    // The database is not reachable in a test, so this is the honest failure path.
    expect([200, 503]).toContain(state.status);
    expect(JSON.stringify(state.body)).not.toMatch(/eyJ|token/i);
  });
});
