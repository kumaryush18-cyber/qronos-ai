import { randomUUID } from "node:crypto";

export const COMMAND_CODE_SESSION_HEADER = "CommandCode-Session-Id";

const ACCEPTED_SESSION_HEADERS = [
  "commandcode-session-id",
  "x-claude-code-session-id",
  "session-id",
  "session_id",
  "x-session-affinity",
  "x-deepseek-harness-session-id",
  "agent-session-id",
  "x-session-id",
] as const;

export function isCommandCodeEndpoint(url?: string | null): boolean {
  if (!url) return false;
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "commandcode.ai" || host.endsWith(".commandcode.ai");
  } catch {
    return false;
  }
}

export function validCommandCodeSessionId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 256) return null;
  // Command Code accepts printable ASCII only.
  if (!/^[\x20-\x7E]+$/.test(trimmed)) return null;
  return trimmed;
}

export function extractCommandCodeSessionId(headers?: Record<string, unknown> | Headers | null): string | null {
  if (!headers) return null;
  const getHeader = (name: string): unknown => {
    if (typeof (headers as Headers).get === "function") {
      return (headers as Headers).get(name);
    }
    const record = headers as Record<string, unknown>;
    const key = Object.keys(record).find(k => k.toLowerCase() === name);
    return key ? record[key] : undefined;
  };
  for (const name of ACCEPTED_SESSION_HEADERS) {
    const value = getHeader(name);
    const single = Array.isArray(value) ? value[0] : value;
    const valid = validCommandCodeSessionId(single);
    if (valid) return valid;
  }
  return null;
}

export function resolveCommandCodeSessionId(options: {
  headers?: Record<string, unknown> | Headers | null;
  fallback?: string | null;
} = {}): string {
  return extractCommandCodeSessionId(options.headers)
    ?? validCommandCodeSessionId(options.fallback)
    ?? randomUUID();
}

export function commandCodeSessionHeaders(url?: string | null, options: {
  headers?: Record<string, unknown> | Headers | null;
  fallback?: string | null;
} = {}): Record<string, string> {
  if (!isCommandCodeEndpoint(url)) return {};
  return { [COMMAND_CODE_SESSION_HEADER]: resolveCommandCodeSessionId(options) };
}
