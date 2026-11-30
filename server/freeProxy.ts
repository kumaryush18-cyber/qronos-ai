// The free-model proxy: the gateway becomes the only door to the upstream.
//
// Why: the published CLI used to name the upstream host in its own bundle and
// call it directly from every machine. That leaked the partner, and it made one
// account's token appear in many places at once, which the upstream treats as
// account sharing. Here the tokens stay on the server, every client sees one
// neutral catalogue, and one place decides which token serves which request.
//
// This module holds the parts worth testing on their own: the model alias map,
// the session id rule, the error mapping, and the lease ring. No I/O.

/** Turns the proxy on. Off by default, so a deploy changes nothing until we say so. */
export function proxyEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.QRONOS_FREE_PROXY === "1";
}

export interface FreeModel {
  /** Neutral id the client sees and asks for. */
  id: string;
  /** Human label. */
  label: string;
  /** The upstream id. Server-side only: it never leaves this repo's server code. */
  upstream: string;
}

/**
 * The catalogue a client sees. The real ids live here and nowhere else, so the
 * CLI can be published without naming the partner.
 */
export const FREE_MODELS: readonly FreeModel[] = [
  { id: "standard-1", label: "Standard 1 · fastest", upstream: "particle" },
  { id: "standard-2", label: "Standard 2 · quick", upstream: "deepseek-v4-flash" },
  { id: "standard-3", label: "Standard 3 · long context", upstream: "deepseek-v4.1-flash" },
  { id: "standard-4", label: "Standard 4 · balanced", upstream: "glm-5.3-flash" },
];

/**
 * Which upstream model an incoming id means.
 *
 * The neutral alias is the supported form; the raw upstream id is accepted too,
 * so an older client keeps working during the switch and a saved model choice
 * does not break.
 */
export function resolveFreeModel(id: unknown): FreeModel | undefined {
  if (typeof id !== "string") return undefined;
  const wanted = id.trim().toLowerCase();
  if (!wanted) return undefined;
  return FREE_MODELS.find((model) => model.id === wanted || model.upstream.toLowerCase() === wanted);
}

/** What the client is told about the catalogue: no upstream ids. */
export function publicModelList(): Array<{ id: string; label: string }> {
  return FREE_MODELS.map((model) => ({ id: model.id, label: model.label }));
}

/**
 * The session id a request is announced with.
 *
 * The upstream binds one session id to one account and objects when the same id
 * appears twice. A pool token serves many machines, so the id is per
 * (token, machine): stable for that machine, different for any other.
 */
export function sessionFor(rowSessionId: string, deviceId: string | undefined): string {
  const base = (rowSessionId || "qronos").trim().slice(0, 32);
  const device = (deviceId ?? "").trim();
  if (!/^[A-Za-z0-9_-]{4,40}$/.test(device)) return base;
  // A short, stable digest of the device id: enough to separate machines, short
  // enough for the upstream's own limits.
  let hash = 0;
  for (let index = 0; index < device.length; index += 1) {
    hash = (hash * 31 + device.charCodeAt(index)) >>> 0;
  }
  return `${base}-${hash.toString(36).slice(0, 8)}`;
}

/** The masked sentence and the reason for an upstream status. */
export function mapUpstreamError(status: number, body: string): { status: number; code: string; message: string } {
  const text = body.slice(0, 2000);
  if (status === 426 || /upgrade_required/i.test(text)) {
    return {
      status: 426,
      code: "upgrade_required",
      message: "The free models need a newer client. Update with: npx qronos-cli@latest",
    };
  }
  if (status === 429 || /concurrent|rate[_ ]limit/i.test(text)) {
    return {
      status: 429,
      code: "busy",
      message: "The selected model is busy right now. Please retry shortly.",
    };
  }
  if (/another .*account|rotating accounts|sharing/i.test(text)) {
    return {
      status: 409,
      code: "account_conflict",
      message: "This model key is in use on another machine. Nothing was sent twice. Please retry shortly.",
    };
  }
  if (status === 401 || status === 403) {
    return { status: 401, code: "unauthorized", message: "This model is unavailable right now. Please retry shortly." };
  }
  return {
    status: status >= 500 ? 503 : 400,
    code: "upstream_error",
    message: "The selected model is at high usage right now and is unavailable. Please retry shortly.",
  };
}

export interface Lease {
  slot: number;
  token: string;
  sessionId: string;
}

/**
 * One live request per token, round-robin, with a cool-down after a busy answer.
 * The same rule the CLI pool kept, moved to the one place that now holds tokens.
 */
export class FreeLeases {
  private readonly busy = new Set<number>();
  private readonly coolDown = new Map<number, number>();
  private cursor = 0;

  constructor(
    private readonly tokens: readonly { slot: number; token: string; sessionId: string }[],
    private readonly now: () => number = Date.now,
  ) {}

  get size(): number {
    return this.tokens.length;
  }

  acquire(deviceId?: string): Lease | undefined {
    const now = this.now();
    for (let step = 0; step < this.tokens.length; step += 1) {
      const index = (this.cursor + step) % this.tokens.length;
      const row = this.tokens[index]!;
      if (this.busy.has(row.slot)) continue;
      if ((this.coolDown.get(row.slot) ?? 0) > now) continue;
      this.busy.add(row.slot);
      this.cursor = (index + 1) % this.tokens.length;
      return { slot: row.slot, token: row.token, sessionId: sessionFor(row.sessionId, deviceId) };
    }
    return undefined;
  }

  release(slot: number, status?: number): void {
    this.busy.delete(slot);
    if (status === 429 || status === 409 || status === 426) {
      const wait = status === 429 ? 60_000 : 5 * 60_000;
      this.coolDown.set(slot, this.now() + wait);
      return;
    }
    this.coolDown.delete(slot);
  }
}

/**
 * Hides the upstream model name inside a body we pass through.
 *
 * The proxy streams the upstream's own chunks, and those chunks carry
 * `"model":"<upstream id>"`. A client reading them would learn the partner's
 * name, which is the one thing this proxy exists to prevent. The field is
 * rewritten to the neutral id the client asked for; everything else is passed
 * through untouched, so token counts and finish reasons stay honest.
 */
export function sanitizeModelName(text: string, neutralId: string): string {
  return text.replace(/"model"\s*:\s*"[^"]*"/g, `"model":"${neutralId}"`);
}

/** True when the path the browser was handed belongs to an upstream we trust. */
export function isUpstreamTrackingUrl(raw: unknown): raw is string {
  if (typeof raw !== "string" || !raw.trim()) return false;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:") return false;
    if (url.pathname === "/" && !url.search) return false;
    return /(^|\.)trygravity\.(ai|com)$/.test(url.hostname) || /(^|\.)thrad\.ai$/.test(url.hostname);
  } catch {
    return false;
  }
}

/** Wraps an upstream tracking URL so the client calls our domain instead. */
export function proxiedTrackingUrl(kind: "imp" | "click", raw: string | undefined): string | undefined {
  if (!isUpstreamTrackingUrl(raw)) return undefined;
  const encoded = Buffer.from(raw, "utf8").toString("base64url");
  return `/api/cli/free/ads/${kind}?u=${encoded}`;
}
