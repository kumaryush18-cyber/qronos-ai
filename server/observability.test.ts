import { beforeEach, describe, expect, it } from "vitest";
import {
  getObservabilitySnapshot,
  recordInferenceRequest,
  recordPartnerLimitRejection,
  recordPartnerQueueWaitMs,
  recordProviderHttpStatus,
  recordProviderPerformanceObserved,
  recordProviderQueueWaitMs,
  recordRedisError,
  recordTtftMs,
  renderPrometheusMetrics,
  resetObservabilityForTests,
} from "./observability";

describe("observability metrics", () => {
  beforeEach(() => {
    resetObservabilityForTests();
  });

  it("computes latency percentiles and status counts", () => {
    for (let value = 1; value <= 100; value += 1) {
      recordInferenceRequest({ statusCode: value === 100 ? 429 : 200, durationMs: value });
    }
    const snapshot = getObservabilitySnapshot();
    expect(snapshot.inference.requestsTotal).toBe(100);
    expect(snapshot.inference.rateLimited).toBe(1);
    expect(snapshot.inference.statusCounts).toEqual({ "200": 99, "429": 1 });
    expect(snapshot.inference.latencyMs.count).toBe(100);
    expect(snapshot.inference.latencyMs.p50).toBe(50);
    expect(snapshot.inference.latencyMs.p95).toBe(95);
    expect(snapshot.inference.latencyMs.p99).toBe(99);
    expect(snapshot.inference.latencyMs.max).toBe(100);
  });

  it("records TTFT, queue waits, provider 429 share and counters", () => {
    recordInferenceRequest({ statusCode: 200, durationMs: 1000 });
    recordInferenceRequest({ statusCode: 200, durationMs: 2000 });
    recordTtftMs(120);
    recordTtftMs(280);
    recordProviderQueueWaitMs(0);
    recordProviderQueueWaitMs(50);
    recordPartnerQueueWaitMs(10);
    recordProviderPerformanceObserved();
    recordProviderHttpStatus(503);
    recordProviderHttpStatus(429);
    recordRedisError();
    recordPartnerLimitRejection();

    const snapshot = getObservabilitySnapshot();
    expect(snapshot.ttftMs.p50).toBe(120);
    expect(snapshot.ttftMs.p95).toBe(280);
    expect(snapshot.providerQueueWaitMs.p95).toBe(50);
    expect(snapshot.partnerQueueWaitMs.p95).toBe(10);
    expect(snapshot.provider.httpErrorsTotal).toBe(2);
    expect(snapshot.provider.http429Total).toBe(1);
    expect(snapshot.provider.error429Share).toBe(0.5);
    expect(snapshot.provider.rate429PerInference).toBe(0.5);
    expect(snapshot.redis.errorsTotal).toBe(1);
    expect(snapshot.partner.limitRejections).toBe(1);
  });

  it("renders Prometheus exposition text", () => {
    recordInferenceRequest({ statusCode: 200, durationMs: 250 });
    recordTtftMs(80);
    const text = renderPrometheusMetrics({ configured: true, total: 4, idle: 2, active: 2, waiting: 1 });
    expect(text).toContain("qronos_up 1");
    expect(text).toContain("qronos_inference_requests_total 1");
    expect(text).toContain("qronos_inference_request_duration_ms{quantile=\"0.95\"}");
    expect(text).toContain("qronos_inference_ttft_ms_count 1");
    expect(text).toContain("qronos_provider_queue_wait_ms");
    expect(text).toContain("qronos_db_pool_waiting 1");
    expect(text).toContain("qronos_db_pool_active 2");
  });
});
