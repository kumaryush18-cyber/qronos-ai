// The routes of the free-model proxy.
//
// The client asks our gateway for a model, a chat answer, or an ad. The gateway
// leases a token, talks to the upstream, and streams the answer back. Nothing in
// a client bundle, and nothing on the wire from a user's machine, names the
// upstream.
//
// Off unless QRONOS_FREE_PROXY=1. A deploy is therefore a no-op until we flip it,
// and flipping it back is the rollback.

import type { Express, Request, Response } from "express";

import {
  FreeLeases,
  mapUpstreamError,
  proxiedTrackingUrl,
  proxyEnabled,
  publicModelList,
  resolveFreeModel,
  sanitizeModelName,
} from "./freeProxy";
import { getFreepiCredentialPool } from "./freepiCredentials";
import { recordImpression } from "./adImpressions";
import { UserLimits } from "./userLimits";

/** The upstream base. One const, in the server, never in a client. */
const UPSTREAM_BASE = process.env.QRONOS_FREE_UPSTREAM || "https://api.freepi.ai";
/** The client version the upstream accepts (their own released number). */
const UPSTREAM_CLIENT_VERSION = "0.6.28";
const CHAT_TIMEOUT_MS = 120_000;
const ADS_TIMEOUT_MS = 20_000;
const MAX_BODY_CHARS = 1_000_000;

export interface FreeProxyDeps {
  /** Seam for tests: replaces the real pool read. */
  pool?: () => Promise<Array<{ slot: number; token: string; sessionId: string }>>;
  /** Seam for tests: replaces the real fetch. */
  fetchImpl?: typeof fetch;
  /** Seam for tests. */
  enabled?: () => boolean;
  /** Seam for tests: the authenticated user. */
  resolveUser?: (req: Request) => Promise<{ userId: number } | null>;
  /** Seam for tests: the per-user ceilings. */
  limits?: UserLimits;
}

async function defaultResolveUser(req: Request): Promise<{ userId: number } | null> {
  const header = req.headers.authorization || "";
  const raw = header.startsWith("Bearer ") ? header.slice(7).trim() : String(req.headers["x-api-key"] ?? "").trim();
  if (!raw) return null;
  const { findActiveApiKey } = await import("./db");
  const record = await findActiveApiKey(raw);
  return record ? { userId: record.userId } : null;
}

function deviceIdFrom(req: Request): string | undefined {
  const raw = req.headers["x-device-id"];
  return typeof raw === "string" ? raw : undefined;
}

function upstreamHeaders(token: string, sessionId: string, device: Record<string, string>): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    Accept: "text/event-stream",
    // The upstream's own client number: it refuses ours with 426.
    "x-client-version": UPSTREAM_CLIENT_VERSION,
    "x-session-id": sessionId,
    "x-client-os": device.os || "linux",
    "x-client-arch": device.arch || "x64",
  };
}

/** One shared lease ring per process: one live request per token, everywhere. */
let leases: FreeLeases | undefined;
let leasesAt = 0;

async function currentLeases(deps: FreeProxyDeps): Promise<FreeLeases> {
  const read = deps.pool ?? (async () => {
    const entries = await getFreepiCredentialPool();
    return entries.map((entry) => ({ slot: entry.slot, token: entry.token, sessionId: entry.sessionId }));
  });
  // Rebuild every minute, so a token added or removed in the panel is picked up.
  if (!leases || Date.now() - leasesAt > 60_000) {
    leases = new FreeLeases(await read());
    leasesAt = Date.now();
  }
  return leases;
}

/** Test seam. */
export function resetFreeLeases(): void {
  leases = undefined;
  leasesAt = 0;
}

export function registerFreeProxyRoutes(app: Express, deps: FreeProxyDeps = {}): void {
  const enabled = deps.enabled ?? (() => proxyEnabled());
  const resolveUser = deps.resolveUser ?? defaultResolveUser;
  const doFetch = deps.fetchImpl ?? fetch;
  // One user cannot take the whole pool, and a retry loop cannot hammer it.
  const limits = deps.limits ?? new UserLimits();

  /** Shared guard: off, unauthenticated, or no token all answer plainly. */
  const guard = async (req: Request, res: Response): Promise<{ userId: number } | null> => {
    res.setHeader("Cache-Control", "no-store");
    if (!enabled()) {
      res.status(404).json({ error: "Not available" });
      return null;
    }
    const user = await resolveUser(req).catch(() => null);
    if (!user) {
      res.status(401).json({ error: "Unauthorized" });
      return null;
    }
    return user;
  };

  app.get("/api/cli/free/models", async (req, res) => {
    if (!(await guard(req, res))) return;
    return res.status(200).json({ models: publicModelList() });
  });

  // The path an OpenAI-compatible client builds is "<base>/chat/completions", so
  // the same handler answers both: the plain one for our own code, this one for
  // the standard adapter, without the client needing a rewrite.
  const chatHandler = async (req: Request, res: Response) => {
    const user = await guard(req, res);
    if (!user) return;
    // Per-user ceilings: a handful running at once, a handful started per minute.
    const slot = limits.acquire(user.userId);
    if (!slot.ok) return res.status(429).json({ code: "limit", message: slot.message });
    try {
      return await handleChat(req, res);
    } finally {
      slot.release();
    }
  };

  const handleChat = async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown> & { model?: unknown; messages?: unknown; stream?: unknown };
    const model = resolveFreeModel(body.model);
    if (!model) {
      return res.status(400).json({ error: "Unknown model" });
    }
    const messages = Array.isArray(body.messages) ? body.messages.slice(-400) : [];
    if (messages.length === 0) {
      return res.status(400).json({ error: "A conversation is required" });
    }
    // The whole body is checked, not just the messages: tool schemas are large, and
    // a request we refuse should be refused for its real size.
    if (JSON.stringify(body).length > MAX_BODY_CHARS) {
      return res.status(413).json({ error: "That conversation is too large" });
    }

    const ring = await currentLeases(deps);
    const lease = ring.acquire(deviceIdFrom(req));
    if (!lease) {
      return res.status(429).json({ error: "The selected model is busy right now. Please retry shortly." });
    }

    let status = 0;
    try {
      const upstream = await doFetch(`${UPSTREAM_BASE}/v1/chat/completions`, {
        method: "POST",
        headers: upstreamHeaders(lease.token, lease.sessionId, {
          os: String(req.headers["x-client-os"] ?? ""),
          arch: String(req.headers["x-client-arch"] ?? ""),
        }),
        // Everything the client sent goes through untouched — `tools` most of all.
        // Dropping `tools` here made a model write its call as plain text instead of
        // calling a tool, which looks like a broken client to the user. Only the
        // model id and the message list are ours to decide.
        body: JSON.stringify({
          ...body,
          model: model.upstream,
          messages,
          stream: body.stream !== false,
        }),
        signal: AbortSignal.timeout(CHAT_TIMEOUT_MS),
      });
      status = upstream.status;

      if (!upstream.ok) {
        const text = await upstream.text().catch(() => "");
        const mapped = mapUpstreamError(upstream.status, text);
        return res.status(mapped.status).json({ code: mapped.code, message: mapped.message });
      }

      // Stream it straight through: the client sees tokens as the model writes
      // them, and the gateway never buffers a whole answer in memory.
      res.status(200);
      res.setHeader("Content-Type", upstream.headers.get("content-type") || "text/event-stream");
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Connection", "keep-alive");
      if (!upstream.body) {
        res.end();
        return;
      }
      const reader = upstream.body.getReader();
      // A client that hangs up must stop the upstream request too.
      res.on("close", () => void reader.cancel().catch(() => {}));
      // Chunks arrive split anywhere, so a decoder stream keeps a multi-byte
      // character (and a split `"model":"..."` field) intact across boundaries.
      const decoder = new TextDecoder();
      const encoder = new TextEncoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const text = sanitizeModelName(decoder.decode(value, { stream: true }), model.id);
        res.write(Buffer.from(encoder.encode(text)));
      }
      const tail = decoder.decode();
      if (tail) res.write(Buffer.from(encoder.encode(sanitizeModelName(tail, model.id))));
      res.end();
      return;
    } catch (error) {
      const mapped = mapUpstreamError(status || 503, String((error as Error)?.message ?? ""));
      if (!res.headersSent) return res.status(mapped.status).json({ code: mapped.code, message: mapped.message });
      res.end();
      return;
    } finally {
      ring.release(lease.slot, status);
    }
  };

  app.post("/api/cli/free/chat", chatHandler);
  app.post("/api/cli/free/chat/completions", chatHandler);

  app.get("/api/cli/free/ads/next", async (req, res) => {
    if (!(await guard(req, res))) return;
    const slot = String(req.query.slot ?? "banner");
    const context = typeof req.query.prompt === "string" ? req.query.prompt.slice(0, 200) : undefined;
    const ring = await currentLeases(deps);
    const lease = ring.acquire(deviceIdFrom(req));
    if (!lease) {
      res.setHeader("x-ad-miss", "[ads] no free token available");
      return res.status(204).end();
    }
    let status = 0;
    try {
      const params = new URLSearchParams();
      params.set("slot", slot);
      if (context) params.set("context", context);
      const upstream = await doFetch(`${UPSTREAM_BASE}/ads/next?${params.toString()}`, {
        headers: upstreamHeaders(lease.token, lease.sessionId, {
          os: String(req.headers["x-client-os"] ?? ""),
          arch: String(req.headers["x-client-arch"] ?? ""),
        }),
        signal: AbortSignal.timeout(ADS_TIMEOUT_MS),
      });
      status = upstream.status;
      if (upstream.status === 204) return res.status(204).end();
      if (!upstream.ok) {
        const mapped = mapUpstreamError(upstream.status, await upstream.text().catch(() => ""));
        return res.status(mapped.status).json({ code: mapped.code, message: mapped.message });
      }
      const body = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
      // The creative may name the upstream model, so the same rewrite applies here.
      const sanitized = JSON.parse(sanitizeModelName(JSON.stringify(body), slot)) as Record<string, unknown>;
      // Rewrite the tracking URLs so the client only ever calls our domain.
      const imp = proxiedTrackingUrl("imp", typeof sanitized.imp_url === "string" ? sanitized.imp_url : undefined);
      const click = proxiedTrackingUrl("click", typeof sanitized.click_url === "string" ? sanitized.click_url : undefined);
      return res.status(200).json({
        ...sanitized,
        ...(imp ? { imp_url: imp } : {}),
        ...(click ? { click_url: click } : {}),
        placement: slot,
      });
    } catch (error) {
      const mapped = mapUpstreamError(status || 503, String((error as Error)?.message ?? ""));
      return res.status(mapped.status).json({ code: mapped.code, message: mapped.message });
    } finally {
      ring.release(lease.slot, status);
    }
  });

  // The tracking proxy: log the event, then forward it upstream. The client only
  // sees our domain, and we can count what we actually showed.
  app.post("/api/cli/free/ads/impression", async (req, res) => {
    if (!(await guard(req, res))) return;
    const body = (req.body ?? {}) as { ad_id?: unknown; click_token?: unknown; slot?: unknown; imp_fired?: unknown };
    const adId = typeof body.ad_id === "string" ? body.ad_id : "";
    // Counted here first, so our own number never depends on the upstream's reply.
    const counted = recordImpression({
      adId,
      slot: typeof body.slot === "string" ? body.slot : undefined,
      source: "free",
      pixelFired: body.imp_fired === true,
    });
    const ring = await currentLeases(deps);
    const lease = ring.acquire(deviceIdFrom(req));
    if (!lease) return res.status(200).json({ ok: counted, ads_required: false });
    let status = 0;
    try {
      const upstream = await doFetch(`${UPSTREAM_BASE}/ads/impression`, {
        method: "POST",
        headers: { ...upstreamHeaders(lease.token, lease.sessionId, {}), "Content-Type": "application/json" },
        body: JSON.stringify({
          ad_id: adId,
          click_token: typeof body.click_token === "string" ? body.click_token : undefined,
          imp_fired: body.imp_fired === true,
        }),
        signal: AbortSignal.timeout(ADS_TIMEOUT_MS),
      });
      status = upstream.status;
      const payload = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
      return res.status(200).json({ ok: counted && upstream.ok, ...payload });
    } catch {
      // A tracking call that fails must not fail the turn.
      return res.status(200).json({ ok: counted });
    } finally {
      ring.release(lease.slot, status);
    }
  });

  /**
   * Heals a flagged slot: a new session id for this token without touching the
   * token itself. The print it fixes is "this account is in two places".
   */
  app.post("/api/cli/free/session/rotate", async (req, res) => {
    if (!(await guard(req, res))) return;
    const raw = (req.body ?? {}) as { slot?: unknown };
    const slot = typeof raw.slot === "number" && Number.isInteger(raw.slot) ? raw.slot : undefined;
    try {
      const { rotateFreepiCredentialSessions } = await import("./db");
      const { invalidateFreepiCredentialPool } = await import("./freepiCredentials");
      const changed = await rotateFreepiCredentialSessions(slot);
      invalidateFreepiCredentialPool();
      // New ids mean the ring's copy is stale on purpose.
      resetFreeLeases();
      return res.status(200).json({ rotated: changed });
    } catch {
      return res.status(503).json({ error: "Could not rotate the session right now. Please retry shortly." });
    }
  });

  for (const kind of ["imp", "click"] as const) {
    app.get(`/api/cli/free/ads/${kind}`, async (req, res) => {
      const raw = typeof req.query.u === "string" ? Buffer.from(req.query.u, "base64url").toString("utf8") : "";
      let target: URL;
      try {
        target = new URL(raw);
        if (target.protocol !== "https:") throw new Error("not https");
      } catch {
        return res.status(204).end();
      }
      try {
        void doFetch(target.toString(), { method: "GET", signal: AbortSignal.timeout(5_000) }).catch(() => {});
      } catch {
        // A dropped tracking call must never show an error to a user.
      }
      if (kind === "click") return res.redirect(302, target.toString());
      // An impression is answered with a 1x1 gif.
      res.setHeader("Content-Type", "image/gif");
      return res.status(200).end(Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64"));
    });
  }
}
