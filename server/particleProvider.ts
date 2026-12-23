import {
  acquireProviderSlotLease,
  recordCredentialFailure,
  recordCredentialSuccess,
  recordProviderPerformance,
} from "./providerCredentialTelemetry";
import { recordProviderHttpStatus } from "./observability";
import {
  ensureParticleAccessToken,
  generateParticleRequestIdentity,
  particleAuthSecrets,
  refreshParticleToken,
} from "./particleAuth";
import { getParticleRuntimeConfig, type ParticleProviderConfig } from "./particleConfig";
import {
  PARTICLE_MODEL_ID,
  PARTICLE_OVERLOADED_MESSAGE,
  ParticleProviderError,
  extractParticleUpstreamError,
  redactParticleErrorText,
  type ParticleFailureKind,
} from "./particleErrors";
import { recordParticleFailure } from "./particleFailures";
import {
  ParticleStreamTranslator,
  buildParticleResponsesBody,
  translateParticleResponseToOpenAi,
} from "./particleTranslation";
import { buildParticleRequestHeaders } from "./particleAuth";

const PARTICLE_TELEMETRY_SLUG = "particle";
const PARTICLE_TELEMETRY_SLOT = 0;
const PARTICLE_PROVIDER_LABEL = "Particle 1 (Agentastic)";

export type ParticleRequestContext = {
  userId?: number;
  providerLabel?: string;
  credentialSlot?: number;
  rawErrorMessage?: string;
  isMultimodal?: boolean;
  multimodalTag?: string;
};

type ParticleInputLike = {
  model?: string;
  messages?: unknown;
  tools?: unknown;
  tool_choice?: unknown;
  max_tokens?: unknown;
  max_completion_tokens?: unknown;
  temperature?: unknown;
  stream?: boolean;
  [key: string]: unknown;
};

type ParticleFailDetails = {
  rawMessage: string;
  httpStatus?: number;
  failureKind: ParticleFailureKind;
  retryable?: boolean;
  sourceId?: string;
  accessToken?: string;
};

function setParticleContext(context: ParticleRequestContext | undefined, rawError?: string): void {
  if (!context) return;
  context.providerLabel = PARTICLE_PROVIDER_LABEL;
  context.credentialSlot = PARTICLE_TELEMETRY_SLOT + 1;
  if (rawError) context.rawErrorMessage = rawError;
}

async function failParticle(
  context: ParticleRequestContext | undefined,
  config: ParticleProviderConfig,
  details: ParticleFailDetails,
): Promise<ParticleProviderError> {
  const redactions = particleAuthSecrets(config, [details.accessToken || ""]);
  const raw = redactParticleErrorText(details.rawMessage, redactions);
  setParticleContext(context, raw);
  await recordParticleFailure({
    sourceId: details.sourceId || "agentastic:request",
    sourceLabel: "Particle 1 (Agentastic)",
    credentialSlot: PARTICLE_TELEMETRY_SLOT + 1,
    httpStatus: details.httpStatus,
    failureKind: details.failureKind,
    retryable: details.retryable !== false,
    message: raw,
    secrets: redactions,
  }).catch(() => undefined);
  return new ParticleProviderError({
    rawMessage: raw,
    httpStatus: details.httpStatus,
    failureKind: details.failureKind,
    retryable: details.retryable !== false,
  });
}

function isRetryableStatus(status: number): boolean {
  return status === 401 || status === 403 || status === 408 || status === 429 || status >= 500;
}

function classifyStreamFailure(message: string): ParticleFailureKind {
  if (/no assistant output|no output|empty/i.test(message)) return "empty_output";
  return "stream";
}

function particleResponsesUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/responses`;
}

/** Sends one Qronos chat request to Agentastic Responses and returns an OpenAI-shaped response. */
export async function forwardParticleRequest(
  input: ParticleInputLike,
  signal: AbortSignal,
  context?: ParticleRequestContext,
): Promise<globalThis.Response> {
  setParticleContext(context);
  const stored = await getParticleRuntimeConfig();
  let config = stored.config;

  if (!config.enabled) {
    throw await failParticle(context, config, {
      rawMessage: "Particle provider is disabled in Particle admin settings.",
      failureKind: "http",
      retryable: false,
      sourceId: "agentastic:config",
    });
  }
  if (!config.baseUrl || !config.upstreamModel) {
    throw await failParticle(context, config, {
      rawMessage: "Particle base URL or upstream model is not configured.",
      failureKind: "http",
      retryable: false,
      sourceId: "agentastic:config",
    });
  }

  let releaseConcurrency: (() => void) | null = null;
  try {
    releaseConcurrency = await acquireProviderSlotLease(PARTICLE_TELEMETRY_SLUG, PARTICLE_TELEMETRY_SLOT);
  } catch (error) {
    throw await failParticle(context, config, {
      rawMessage: error instanceof Error ? error.message : "Particle provider queue wait timed out.",
      failureKind: "timeout",
      retryable: true,
      sourceId: "agentastic:queue",
    });
  }
  let released = false;
  const releaseOnce = () => {
    if (released) return;
    released = true;
    releaseConcurrency?.();
  };

  let accessToken = "";
  const startedAt = Date.now();
  try {
    let tokenResult: Awaited<ReturnType<typeof ensureParticleAccessToken>>;
    try {
      tokenResult = await ensureParticleAccessToken();
    } catch (error) {
      releaseOnce();
      throw await failParticle(context, config, {
        rawMessage: error instanceof Error ? error.message : "Agentastic token is unavailable.",
        failureKind: "token_refresh",
        retryable: true,
        sourceId: "agentastic:token",
      });
    }
    config = tokenResult.config;
    accessToken = tokenResult.token;
    if (!accessToken) {
      releaseOnce();
      throw await failParticle(context, config, {
        rawMessage: "Agentastic access token is empty.",
        failureKind: "token_refresh",
        retryable: true,
        sourceId: "agentastic:token",
      });
    }

    let upstream: globalThis.Response | null = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const identity = generateParticleRequestIdentity();
      let body: Record<string, unknown>;
      try {
        body = buildParticleResponsesBody(input, config.upstreamModel, identity.turnId);
      } catch (error) {
        releaseOnce();
        throw await failParticle(context, config, {
          rawMessage: error instanceof Error ? error.message : "Could not build Particle request.",
          failureKind: "http",
          retryable: false,
          sourceId: "agentastic:translation",
          accessToken,
        });
      }
      const headers = buildParticleRequestHeaders(
        config,
        accessToken,
        identity,
        input.stream ? "text/event-stream" : "application/json",
      );
      let response: globalThis.Response;
      try {
        response = await fetch(particleResponsesUrl(config.baseUrl), {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal,
        });
      } catch (error) {
        if (signal.aborted) {
          releaseOnce();
          throw await failParticle(context, config, {
            rawMessage: "Agentastic request was aborted before a response arrived.",
            failureKind: "timeout",
            retryable: true,
            sourceId: "agentastic:request",
            accessToken,
          });
        }
        releaseOnce();
        recordCredentialFailure(PARTICLE_TELEMETRY_SLUG, PARTICLE_TELEMETRY_SLOT);
        throw await failParticle(context, config, {
          rawMessage: `Agentastic network error: ${error instanceof Error ? error.message : String(error)}`,
          failureKind: "network",
          retryable: true,
          sourceId: "agentastic:request",
          accessToken,
        });
      }

      if (response.status === 401 && attempt === 0) {
        await response.body?.cancel().catch(() => undefined);
        recordProviderHttpStatus(401);
        try {
          const refreshed = await refreshParticleToken({ force: true, userId: context?.userId });
          config = refreshed.config;
          accessToken = refreshed.config.accessToken;        } catch (refreshError) {
          releaseOnce();
          throw await failParticle(context, config, {
            rawMessage: refreshError instanceof Error ? refreshError.message : "Agentastic token refresh failed after 401.",
            httpStatus: 401,
            failureKind: "token_refresh",
            retryable: true,
            sourceId: "agentastic:token",
            accessToken,
          });
        }
        continue;
      }

      if (!response.ok) {
        const rawBody = await response.text().catch(() => "");
        recordProviderHttpStatus(response.status);
        recordCredentialFailure(PARTICLE_TELEMETRY_SLUG, PARTICLE_TELEMETRY_SLOT);
        releaseOnce();
        throw await failParticle(context, config, {
          rawMessage: extractParticleUpstreamError(response.status, rawBody),
          httpStatus: response.status,
          failureKind: "http",
          retryable: isRetryableStatus(response.status),
          sourceId: "agentastic:request",
          accessToken,
        });
      }
      upstream = response;
      break;
    }

    if (!upstream) {
      releaseOnce();
      throw await failParticle(context, config, {
        rawMessage: "Agentastic did not return a response.",
        failureKind: "http",
        retryable: true,
        sourceId: "agentastic:request",
        accessToken,
      });
    }
    recordCredentialSuccess(PARTICLE_TELEMETRY_SLUG, PARTICLE_TELEMETRY_SLOT);

    if (!input.stream) {
      const rawText = await upstream.text().catch(() => "");
      let payload: unknown = null;
      let parseError: Error | null = null;
      try {
        payload = JSON.parse(rawText);
      } catch {
        parseError = new Error(`Agentastic returned invalid JSON: ${rawText.slice(0, 500)}`);
      }
      let translated: Record<string, unknown>;
      try {
        if (parseError) throw parseError;
        translated = translateParticleResponseToOpenAi(payload, String(input.model || PARTICLE_MODEL_ID));
      } catch (error) {
        releaseOnce();
        recordCredentialFailure(PARTICLE_TELEMETRY_SLUG, PARTICLE_TELEMETRY_SLOT);
        const message = error instanceof Error ? error.message : "Agentastic response could not be translated.";
        throw await failParticle(context, config, {
          rawMessage: message,
          httpStatus: upstream.status,
          failureKind: /no assistant output|empty/i.test(message) ? "empty_output" : "http",
          retryable: true,
          sourceId: "agentastic:response",
          accessToken,
        });
      }
      const latencyMs = Date.now() - startedAt;
      const usage = translated.usage && typeof translated.usage === "object"
        ? (translated.usage as Record<string, unknown>)
        : {};
      recordProviderPerformance(PARTICLE_TELEMETRY_SLUG, PARTICLE_TELEMETRY_SLOT, {
        latencyMs,
        ttftMs: latencyMs,
        outputTokens: typeof usage.completion_tokens === "number" ? usage.completion_tokens : undefined,
        totalTokens: typeof usage.total_tokens === "number" ? usage.total_tokens : undefined,
      });
      releaseOnce();
      return new Response(JSON.stringify(translated), {
        status: 200,
        headers: { "content-type": "application/json; charset=utf-8" },
      });
    }

    if (!upstream.body) {
      releaseOnce();
      recordCredentialFailure(PARTICLE_TELEMETRY_SLUG, PARTICLE_TELEMETRY_SLOT);
      throw await failParticle(context, config, {
        rawMessage: "Agentastic returned HTTP 200 with an empty stream.",
        httpStatus: upstream.status,
        failureKind: "empty_output",
        retryable: true,
        sourceId: "agentastic:stream",
        accessToken,
      });
    }

    const reader = upstream.body.getReader();
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    const translator = new ParticleStreamTranslator(String(input.model || PARTICLE_MODEL_ID));
    let firstTokenAt: number | null = null;

    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          while (true) {
            const next = await reader.read();
            if (next.done) {
              const finalLines = translator.finish();
              if (firstTokenAt === null) firstTokenAt = Date.now();
              for (const line of finalLines) controller.enqueue(encoder.encode(line));
              const usage = translator.usageSnapshot();
              const latencyMs = Date.now() - startedAt;
              recordProviderPerformance(PARTICLE_TELEMETRY_SLUG, PARTICLE_TELEMETRY_SLOT, {
                latencyMs,
                ttftMs: Math.max(0, firstTokenAt - startedAt),
                outputTokens: typeof usage?.completion_tokens === "number" ? usage.completion_tokens : undefined,
                totalTokens: typeof usage?.total_tokens === "number" ? usage.total_tokens : undefined,
              });
              releaseOnce();
              controller.close();
              return;
            }
            const lines = translator.pushChunk(decoder.decode(next.value, { stream: true }));
            if (!lines.length) continue;
            if (firstTokenAt === null) firstTokenAt = Date.now();
            for (const line of lines) controller.enqueue(encoder.encode(line));
            return;
          }
        } catch (error) {
          releaseOnce();
          if (signal.aborted) {
            try { controller.error(error); } catch {}
            return;
          }
          const rawMessage = error instanceof Error ? error.message : String(error);
          recordCredentialFailure(PARTICLE_TELEMETRY_SLUG, PARTICLE_TELEMETRY_SLOT);
          const failure = await failParticle(context, config, {
            rawMessage,
            failureKind: classifyStreamFailure(rawMessage),
            retryable: true,
            sourceId: "agentastic:stream",
            accessToken,
          });
          try { controller.error(failure); } catch {}
        }
      },
      cancel(reason) {
        releaseOnce();
        try { void reader.cancel(reason).catch(() => undefined); } catch {}
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        "x-accel-buffering": "no",
      },
    });
  } catch (error) {
    releaseOnce();
    if (error instanceof ParticleProviderError) throw error;
    throw await failParticle(context, config, {
      rawMessage: error instanceof Error ? error.message : String(error),
      failureKind: signal.aborted ? "timeout" : "http",
      retryable: true,
      sourceId: "agentastic:request",
      accessToken,
    });
  }
}
