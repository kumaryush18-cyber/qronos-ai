import type { NextFunction, Request, Response } from "express";

// Lightweight in-process observability for the inference hot path.
// Histograms use bounded rolling windows so memory stays small even under load.
// Prometheus scrapes each app instance, and the admin panel reads a JSON snapshot.

const WINDOW_MS = 5 * 60_000;
const MAX_SAMPLES = 5000;

type TimedSample = { t: number; v: number };

const latencySamples: TimedSample[] = [];
const ttftSamples: TimedSample[] = [];
const providerQueueWaitSamples: TimedSample[] = [];
const partnerQueueWaitSamples: TimedSample[] = [];
const dbPoolWaitSamples: TimedSample[] = [];

const startedAt = Date.now();
let inferenceRequestsTotal = 0;
let inferenceRequests429 = 0;
const statusCounts = new Map<string, number>();
let providerHttpErrorsTotal = 0;
let providerHttp429Total = 0;
let providerPerformanceCount = 0;
let redisErrorsTotal = 0;
let partnerLimitRejections = 0;
let dbPoolEnqueueCount = 0;

function finiteNonNegative(value: unknown): number | null {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return n;
}

function pushSample(samples: TimedSample[], value: number | null | undefined) {
  const v = finiteNonNegative(value);
  if (v === null) return;
  const now = Date.now();
  samples.push({ t: now, v });
  if (samples.length > MAX_SAMPLES) samples.splice(0, samples.length - MAX_SAMPLES);
}

function activeValues(samples: TimedSample[], now = Date.now()): number[] {
  const cutoff = now - WINDOW_MS;
  let start = 0;
  while (start < samples.length && samples[start]!.t < cutoff) start += 1;
  if (start > 0) samples.splice(0, start);
  return samples.map(sample => sample.v);
}

function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export type HistogramSummary = {
  count: number;
  min: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  avg: number;
};

function summarizeHistogram(samples: TimedSample[]): HistogramSummary {
  const values = activeValues(samples);
  if (values.length === 0) {
    return { count: 0, min: 0, p50: 0, p95: 0, p99: 0, max: 0, avg: 0 };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const percentile = (p: number) => {
    const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
    return sorted[index]!;
  };
  const sum = values.reduce((total, value) => total + value, 0);
  return {
    count: values.length,
    min: round(sorted[0]!),
    p50: round(percentile(50)),
    p95: round(percentile(95)),
    p99: round(percentile(99)),
    max: round(sorted[sorted.length - 1]!),
    avg: round(sum / values.length),
  };
}

export function recordInferenceRequest(input: { statusCode: number; durationMs: number }) {
  inferenceRequestsTotal += 1;
  const statusCode = Number(input.statusCode) || 0;
  if (statusCode === 429) inferenceRequests429 += 1;
  const key = String(statusCode);
  statusCounts.set(key, (statusCounts.get(key) ?? 0) + 1);
  pushSample(latencySamples, input.durationMs);
}

export function recordTtftMs(ms: number) {
  pushSample(ttftSamples, ms);
}

export function recordProviderQueueWaitMs(ms: number) {
  pushSample(providerQueueWaitSamples, ms);
}

export function recordPartnerQueueWaitMs(ms: number) {
  pushSample(partnerQueueWaitSamples, ms);
}

export function recordPartnerLimitRejection() {
  partnerLimitRejections += 1;
}

/** Records every non-OK upstream provider HTTP response reached by the gateway. */
export function recordProviderHttpStatus(status: number) {
  providerHttpErrorsTotal += 1;
  if (Number(status) === 429) providerHttp429Total += 1;
}

/** Records one completed provider performance observation (used as a provider attempt count). */
export function recordProviderPerformanceObserved() {
  providerPerformanceCount += 1;
}

export function recordRedisError() {
  redisErrorsTotal += 1;
}

export function recordDbPoolEnqueue() {
  dbPoolEnqueueCount += 1;
}

export function recordDbPoolWaitMs(ms: number) {
  pushSample(dbPoolWaitSamples, ms);
}

export type ObservabilitySnapshot = {
  timestamp: string;
  uptimeSeconds: number;
  windowMs: number;
  inference: {
    requestsTotal: number;
    rateLimited: number;
    statusCounts: Record<string, number>;
    latencyMs: HistogramSummary;
  };
  ttftMs: HistogramSummary;
  providerQueueWaitMs: HistogramSummary;
  partnerQueueWaitMs: HistogramSummary;
  provider: {
    performanceObservations: number;
    httpErrorsTotal: number;
    http429Total: number;
    /** Share of observed upstream provider HTTP errors that were 429. */
    error429Share: number;
    /** Provider 429 errors per completed inference HTTP request. */
    rate429PerInference: number;
  };
  partner: {
    limitRejections: number;
  };
  redis: {
    errorsTotal: number;
  };
  dbPool: {
    enqueueTotal: number;
    currentWaiting: number;
    waitMs: HistogramSummary;
  };
};

export function getObservabilitySnapshot(): ObservabilitySnapshot {
  const statuses: Record<string, number> = {};
  for (const [key, value] of statusCounts) statuses[key] = value;
  const httpErrorsTotal = providerHttpErrorsTotal;
  const http429Total = providerHttp429Total;
  return {
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
    windowMs: WINDOW_MS,
    inference: {
      requestsTotal: inferenceRequestsTotal,
      rateLimited: inferenceRequests429,
      statusCounts: statuses,
      latencyMs: summarizeHistogram(latencySamples),
    },
    ttftMs: summarizeHistogram(ttftSamples),
    providerQueueWaitMs: summarizeHistogram(providerQueueWaitSamples),
    partnerQueueWaitMs: summarizeHistogram(partnerQueueWaitSamples),
    provider: {
      performanceObservations: providerPerformanceCount,
      httpErrorsTotal,
      http429Total,
      error429Share: httpErrorsTotal > 0 ? round(http429Total / httpErrorsTotal, 4) : 0,
      rate429PerInference: inferenceRequestsTotal > 0 ? round(http429Total / inferenceRequestsTotal, 4) : 0,
    },
    partner: {
      limitRejections: partnerLimitRejections,
    },
    redis: {
      errorsTotal: redisErrorsTotal,
    },
    dbPool: {
      enqueueTotal: dbPoolEnqueueCount,
      currentWaiting: 0,
      waitMs: summarizeHistogram(dbPoolWaitSamples),
    },
  };
}

export function renderPrometheusMetrics(dbPool?: {
  configured: boolean;
  total: number;
  idle: number;
  active: number;
  waiting: number;
}): string {
  const snapshot = getObservabilitySnapshot();
  const lines: string[] = [];
  const add = (line: string) => lines.push(line);
  const addHistogram = (name: string, help: string, summary: HistogramSummary) => {
    add(`# HELP ${name} ${help}`);
    add(`# TYPE ${name} gauge`);
    for (const quantile of [0.5, 0.95, 0.99]) {
      const key = quantile === 0.5 ? "p50" : quantile === 0.95 ? "p95" : "p99";
      add(`${name}{quantile="${quantile}"} ${summary[key]}`);
    }
    add(`${name}_count ${summary.count}`);
    add(`${name}_max ${summary.max}`);
    add(`${name}_avg ${summary.avg}`);
  };

  add("# HELP qronos_up Whether the Qronos app process is up");
  add("# TYPE qronos_up gauge");
  add("qronos_up 1");
  add("# HELP qronos_uptime_seconds Process uptime in seconds");
  add("# TYPE qronos_uptime_seconds gauge");
  add(`qronos_uptime_seconds ${snapshot.uptimeSeconds}`);

  add("# HELP qronos_inference_requests_total Inference HTTP requests");
  add("# TYPE qronos_inference_requests_total counter");
  add(`qronos_inference_requests_total ${snapshot.inference.requestsTotal}`);
  add(`qronos_inference_requests_rate_limited_total ${snapshot.inference.rateLimited}`);
  add("# HELP qronos_inference_responses_total Inference HTTP responses by status code");
  add("# TYPE qronos_inference_responses_total counter");
  for (const [status, count] of Object.entries(snapshot.inference.statusCounts)) {
    add(`qronos_inference_responses_total{status="${status}"} ${count}`);
  }

  addHistogram("qronos_inference_request_duration_ms", "Inference request duration in milliseconds", snapshot.inference.latencyMs);
  addHistogram("qronos_inference_ttft_ms", "Inference time to first token in milliseconds", snapshot.ttftMs);
  addHistogram("qronos_provider_queue_wait_ms", "Provider concurrency queue wait in milliseconds", snapshot.providerQueueWaitMs);
  addHistogram("qronos_partner_queue_wait_ms", "Partner limiter queue wait in milliseconds", snapshot.partnerQueueWaitMs);

  add("# HELP qronos_provider_http_errors_total Non-OK upstream provider HTTP responses");
  add("# TYPE qronos_provider_http_errors_total counter");
  add(`qronos_provider_http_errors_total ${snapshot.provider.httpErrorsTotal}`);
  add("# HELP qronos_provider_http_429_total Upstream provider HTTP 429 responses");
  add("# TYPE qronos_provider_http_429_total counter");
  add(`qronos_provider_http_429_total ${snapshot.provider.http429Total}`);
  add("# HELP qronos_provider_429_share Share of provider HTTP errors that were 429");
  add("# TYPE qronos_provider_429_share gauge");
  add(`qronos_provider_429_share ${snapshot.provider.error429Share}`);
  add("# HELP qronos_provider_429_per_inference Provider 429 errors per inference request");
  add("# TYPE qronos_provider_429_per_inference gauge");
  add(`qronos_provider_429_per_inference ${snapshot.provider.rate429PerInference}`);
  add(`qronos_provider_performance_observations_total ${snapshot.provider.performanceObservations}`);

  add("# HELP qronos_partner_limit_rejections_total Partner rate/concurrency rejections");
  add("# TYPE qronos_partner_limit_rejections_total counter");
  add(`qronos_partner_limit_rejections_total ${snapshot.partner.limitRejections}`);

  add("# HELP qronos_redis_errors_total Redis client and command errors");
  add("# TYPE qronos_redis_errors_total counter");
  add(`qronos_redis_errors_total ${snapshot.redis.errorsTotal}`);

  addHistogram("qronos_db_pool_wait_ms", "MySQL pool queue wait in milliseconds", snapshot.dbPool.waitMs);
  add("# HELP qronos_db_pool_enqueue_total Pool connection requests queued");
  add("# TYPE qronos_db_pool_enqueue_total counter");
  add(`qronos_db_pool_enqueue_total ${snapshot.dbPool.enqueueTotal}`);
  add("# HELP qronos_db_pool_waiting Current requests waiting for a DB connection");
  add("# TYPE qronos_db_pool_waiting gauge");
  add(`qronos_db_pool_waiting ${dbPool?.waiting ?? snapshot.dbPool.currentWaiting}`);
  if (dbPool) {
    add(`qronos_db_pool_total ${dbPool.total}`);
    add(`qronos_db_pool_idle ${dbPool.idle}`);
    add(`qronos_db_pool_active ${dbPool.active}`);
  }
  return lines.join("\n") + "\n";
}

const INFERENCE_PATHS = new Set([
  "/v1/chat/completions",
  "/v1/messages",
  "/api/playground/chat/completions",
]);

/** Measures end-to-end inference HTTP duration and status. */
export function inferenceMetricsMiddleware(req: Request, res: Response, next: NextFunction) {
  if (!INFERENCE_PATHS.has(req.path)) return next();
  const started = Date.now();
  let recorded = false;
  const finish = () => {
    if (recorded) return;
    recorded = true;
    recordInferenceRequest({ statusCode: res.statusCode, durationMs: Date.now() - started });
  };
  res.once("finish", finish);
  res.once("close", finish);
  next();
}

export function resetObservabilityForTests() {
  latencySamples.length = 0;
  ttftSamples.length = 0;
  providerQueueWaitSamples.length = 0;
  partnerQueueWaitSamples.length = 0;
  dbPoolWaitSamples.length = 0;
  inferenceRequestsTotal = 0;
  inferenceRequests429 = 0;
  statusCounts.clear();
  providerHttpErrorsTotal = 0;
  providerHttp429Total = 0;
  providerPerformanceCount = 0;
  redisErrorsTotal = 0;
  partnerLimitRejections = 0;
  dbPoolEnqueueCount = 0;
}
