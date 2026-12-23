export const PARTICLE_MODEL_ID = "particle-free";
export const PARTICLE_DISPLAY_NAME = "Particle 1";
export const PARTICLE_OVERLOADED_MESSAGE = "Particle 1 is temporarily overloaded. Please try again shortly.";
export const PARTICLE_OVERLOADED_CODE = "model_overloaded";

export type ParticleFailureKind = "http" | "timeout" | "network" | "stream" | "empty_output" | "token_refresh";

/** Error thrown by the Particle provider adapter; gateways convert it to the masked overloaded response. */
export class ParticleProviderError extends Error {
  readonly status = 503;
  readonly code = PARTICLE_OVERLOADED_CODE;
  readonly httpStatus?: number;
  readonly failureKind: ParticleFailureKind;
  readonly retryable: boolean;
  readonly rawMessage: string;

  constructor(input: {
    message?: string;
    rawMessage?: string;
    httpStatus?: number;
    failureKind?: ParticleFailureKind;
    retryable?: boolean;
  }) {
    const raw = input.rawMessage || input.message || "Agentastic request failed";
    super(PARTICLE_OVERLOADED_MESSAGE);
    this.name = "ParticleProviderError";
    this.httpStatus = input.httpStatus;
    this.failureKind = input.failureKind || "http";
    this.retryable = input.retryable !== false;
    this.rawMessage = raw;
  }
}

/** Removes credentials and token-shaped text before storing an admin-only diagnostic. */
export function redactParticleErrorText(input: unknown, secrets: Array<string | null | undefined> = []): string {
  let text = typeof input === "string" ? input : input instanceof Error ? input.message : String(input ?? "");
  text = text.replace(/\r\n?/g, "\n").trim();
  for (const raw of secrets) {
    const secret = typeof raw === "string" ? raw.trim() : "";
    if (secret.length >= 4) {
      text = text.split(secret).join("[redacted]");
    }
  }
  text = text
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]")
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/g, "[redacted-jwt]")
    .replace(/("?(?:access_token|refresh_token|apikey|api_key|authorization)"?\s*[:=]\s*"?)[^"\s,}]+("?)/gi, "$1[redacted]$2")
    .replace(/([?&](?:apikey|api_key|access_token|refresh_token)=)[^&\s]+/gi, "$1[redacted]");
  return text.slice(0, 10_000);
}

/** Pulls the most useful real error message from an Agentastic JSON or text response. */
export function extractParticleUpstreamError(status: number, bodyText: string): string {
  const fallback = redactParticleErrorText(bodyText || `Agentastic returned HTTP ${status}`);
  try {
    const parsed = JSON.parse(bodyText) as unknown;
    if (parsed && typeof parsed === "object") {
      const record = parsed as Record<string, unknown>;
      const error = record.error;
      if (typeof error === "string" && error.trim()) return redactParticleErrorText(error);
      if (error && typeof error === "object") {
        const nested = error as Record<string, unknown>;
        for (const key of ["message", "detail", "code", "type"]) {
          if (typeof nested[key] === "string" && String(nested[key]).trim()) {
            return redactParticleErrorText(`HTTP ${status} — ${String(nested[key])}`);
          }
        }
      }
      for (const key of ["detail", "message", "error_description", "msg"]) {
        if (typeof record[key] === "string" && String(record[key]).trim()) {
          return redactParticleErrorText(`HTTP ${status} — ${String(record[key])}`);
        }
      }
    }
  } catch {
    // Plain text response.
  }
  return fallback.slice(0, 2_000);
}
