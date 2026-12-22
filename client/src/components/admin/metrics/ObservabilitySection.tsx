import React from "react";
import { Activity, AlertTriangle, Clock, Database, Gauge, RefreshCw, Timer, Zap } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

type Histogram = {
  count: number;
  min: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  avg: number;
};

type MetricsData = {
  timestamp: string;
  uptimeSeconds: number;
  windowMs: number;
  inference: {
    requestsTotal: number;
    rateLimited: number;
    statusCounts: Record<string, number>;
    latencyMs: Histogram;
  };
  ttftMs: Histogram;
  providerQueueWaitMs: Histogram;
  partnerQueueWaitMs: Histogram;
  provider: {
    performanceObservations: number;
    httpErrorsTotal: number;
    http429Total: number;
    error429Share: number;
    rate429PerInference: number;
  };
  partner: { limitRejections: number };
  redis: { errorsTotal: number; configured?: boolean; ready?: boolean };
  dbPool: {
    enqueueTotal: number;
    currentWaiting: number;
    waitMs: Histogram;
    configured?: boolean;
    total?: number;
    idle?: number;
    active?: number;
    waiting?: number;
  };
};

function formatDuration(seconds: number) {
  const s = Math.max(0, Math.floor(seconds));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${sec}s`;
  return `${sec}s`;
}

function StatCard({
  title,
  value,
  detail,
  icon,
  tone = "default",
}: {
  title: string;
  value: string;
  detail?: string;
  icon: React.ReactNode;
  tone?: "default" | "good" | "warn" | "danger";
}) {
  const toneClass =
    tone === "good"
      ? "border-emerald-400/25 bg-emerald-400/[0.06]"
      : tone === "warn"
      ? "border-amber-400/25 bg-amber-400/[0.06]"
      : tone === "danger"
      ? "border-rose-400/25 bg-rose-400/[0.06]"
      : "border-white/10 bg-black/25";
  return (
    <div className={`rounded-2xl border p-4 ${toneClass}`}>
      <div className="flex items-center justify-between gap-2 text-xs text-zinc-400">
        <span>{title}</span>
        <span className="text-zinc-500">{icon}</span>
      </div>
      <div className="mt-2 text-2xl font-bold tracking-tight text-white">{value}</div>
      {detail && <div className="mt-1 text-[11px] leading-relaxed text-zinc-400">{detail}</div>}
    </div>
  );
}

function HistogramCard({ title, hist, icon }: { title: string; hist: Histogram; icon: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-white/10 bg-black/25 p-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-bold text-white">
          {icon}
          {title}
        </h3>
        <Badge className="border-white/10 bg-white/5 text-zinc-300">{hist.count} samples</Badge>
      </div>
      <div className="mt-3 grid grid-cols-3 gap-2 text-center">
        {[
          ["p50", hist.p50],
          ["p95", hist.p95],
          ["p99", hist.p99],
        ].map(([label, value]) => (
          <div key={label} className="rounded-xl border border-white/8 bg-black/20 p-2">
            <div className="text-[10px] uppercase tracking-wide text-zinc-500">{label}</div>
            <div className="mt-0.5 text-lg font-bold text-white">{Number(value).toFixed(1)}<span className="ml-0.5 text-[10px] font-normal text-zinc-500">ms</span></div>
          </div>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-zinc-500">
        <span>avg {hist.avg.toFixed(1)} ms</span>
        <span>max {hist.max.toFixed(1)} ms</span>
        <span>min {hist.min.toFixed(1)} ms</span>
      </div>
    </section>
  );
}

export function ObservabilitySection() {
  const utils = trpc.useUtils();
  const metricsQuery = trpc.admin.runtimeMetrics.useQuery(undefined, { refetchInterval: 5000 });
  const data = metricsQuery.data as MetricsData | undefined;

  if (metricsQuery.isLoading || !data) {
    return (
      <div className="rounded-2xl border border-white/10 bg-black/20 p-6 text-sm text-zinc-400">
        Loading live runtime metrics...
      </div>
    );
  }

  const latency = data.inference.latencyMs;
  const ttft = data.ttftMs;
  const providerQueue = data.providerQueueWaitMs;
  const partnerQueue = data.partnerQueueWaitMs;
  const dbWait = data.dbPool.waitMs;
  const redisReady = Boolean(data.redis.ready);
  const dbWaiting = data.dbPool.waiting ?? data.dbPool.currentWaiting;
  const windowMinutes = Math.round(data.windowMs / 60000);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-2xl border border-white/10 bg-black/25 p-5">
        <div>
          <div className="flex items-center gap-2">
            <Activity size={18} className="text-[#c8f169]" />
            <h2 className="text-lg font-bold text-white">Runtime observability</h2>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-zinc-400">
            Live process metrics for the last {windowMinutes} minutes, max {Number(latency.count).toLocaleString()} samples per histogram.
            Prometheus scrape endpoint: <span className="font-mono text-zinc-300">/metrics</span> (private network or optional METRICS_TOKEN).
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge className={redisReady ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-200" : "border-amber-400/30 bg-amber-400/10 text-amber-100"}>
            Redis {redisReady ? "ready" : "not ready"}
          </Badge>
          <Badge className={data.dbPool.configured ? "border-sky-400/30 bg-sky-400/10 text-sky-200" : "border-amber-400/30 bg-amber-400/10 text-amber-100"}>
            DB pool {data.dbPool.configured ? "active" : "not configured"}
          </Badge>
          <Button size="sm" variant="ghost" onClick={() => utils.admin.runtimeMetrics.invalidate()} className="h-8 gap-1 text-xs text-zinc-300">
            <RefreshCw size={13} /> Refresh
          </Button>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          title="Inference requests"
          value={Number(data.inference.requestsTotal).toLocaleString()}
          detail={`${Number(data.inference.rateLimited).toLocaleString()} rate-limited (429) · up ${formatDuration(data.uptimeSeconds)}`}
          icon={<Zap size={15} />}
        />
        <StatCard
          title="Latency p95 / p99"
          value={`${latency.p95.toFixed(0)} / ${latency.p99.toFixed(0)} ms`}
          detail={`p50 ${latency.p50.toFixed(0)} ms · avg ${latency.avg.toFixed(1)} ms · max ${latency.max.toFixed(0)} ms`}
          icon={<Clock size={15} />}
          tone={latency.p99 > 10000 ? "warn" : "default"}
        />
        <StatCard
          title="TTFT p95"
          value={`${ttft.p95.toFixed(0)} ms`}
          detail={`p50 ${ttft.p50.toFixed(0)} ms · p99 ${ttft.p99.toFixed(0)} ms · ${ttft.count} stream samples`}
          icon={<Timer size={15} />}
          tone={ttft.p99 > 8000 ? "warn" : "default"}
        />
        <StatCard
          title="Provider 429 share"
          value={`${(data.provider.error429Share * 100).toFixed(1)}%`}
          detail={`${data.provider.http429Total} 429s / ${data.provider.httpErrorsTotal} provider HTTP errors · ${data.provider.rate429PerInference} per inference`}
          icon={<AlertTriangle size={15} />}
          tone={data.provider.error429Share > 0.2 ? "danger" : data.provider.http429Total > 0 ? "warn" : "good"}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <HistogramCard title="Request latency" hist={latency} icon={<Clock size={15} className="text-sky-300" />} />
        <HistogramCard title="Streaming TTFT" hist={ttft} icon={<Timer size={15} className="text-emerald-300" />} />
        <HistogramCard title="Provider concurrency queue wait" hist={providerQueue} icon={<Gauge size={15} className="text-amber-300" />} />
        <HistogramCard title="Partner limiter queue wait" hist={partnerQueue} icon={<Gauge size={15} className="text-fuchsia-300" />} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <HistogramCard title="DB pool acquire wait" hist={dbWait} icon={<Database size={15} className="text-sky-300" />} />

        <section className="rounded-2xl border border-white/10 bg-black/25 p-4">
          <h3 className="text-sm font-bold text-white">Pool, Redis and queue health</h3>
          <div className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
            <div className="rounded-xl border border-white/8 bg-black/20 p-3">
              <div className="text-[10px] uppercase text-zinc-500">Pool total</div>
              <div className="mt-1 text-lg font-bold text-white">{data.dbPool.total ?? 0}</div>
            </div>
            <div className="rounded-xl border border-white/8 bg-black/20 p-3">
              <div className="text-[10px] uppercase text-zinc-500">Pool active</div>
              <div className="mt-1 text-lg font-bold text-white">{data.dbPool.active ?? 0}</div>
            </div>
            <div className="rounded-xl border border-white/8 bg-black/20 p-3">
              <div className="text-[10px] uppercase text-zinc-500">Pool idle</div>
              <div className="mt-1 text-lg font-bold text-white">{data.dbPool.idle ?? 0}</div>
            </div>
            <div className="rounded-xl border border-white/8 bg-black/20 p-3">
              <div className="text-[10px] uppercase text-zinc-500">Pool waiting</div>
              <div className={`mt-1 text-lg font-bold ${dbWaiting > 0 ? "text-amber-200" : "text-white"}`}>{dbWaiting}</div>
            </div>
          </div>
          <div className="mt-3 space-y-1 text-xs text-zinc-400">
            <div>DB pool enqueue total: <span className="font-mono text-zinc-200">{data.dbPool.enqueueTotal}</span></div>
            <div>Redis errors total: <span className={`font-mono ${data.redis.errorsTotal > 0 ? "text-rose-300" : "text-zinc-200"}`}>{data.redis.errorsTotal}</span></div>
            <div>Partner limiter rejections: <span className="font-mono text-zinc-200">{data.partner.limitRejections}</span></div>
            <div>Provider performance observations: <span className="font-mono text-zinc-200">{data.provider.performanceObservations}</span></div>
            <div>Metrics timestamp: <span className="font-mono text-zinc-200">{new Date(data.timestamp).toLocaleTimeString()}</span></div>
          </div>
        </section>
      </div>

      <section className="rounded-2xl border border-white/10 bg-black/25 p-4">
        <h3 className="text-sm font-bold text-white">Inference HTTP status counts</h3>
        <div className="mt-3 flex flex-wrap gap-2">
          {Object.keys(data.inference.statusCounts).length === 0 ? (
            <span className="text-xs text-zinc-500">No inference requests recorded in the current window.</span>
          ) : (
            Object.entries(data.inference.statusCounts)
              .sort(([a], [b]) => Number(a) - Number(b))
              .map(([status, count]) => (
                <Badge key={status} className="border-white/10 bg-white/5 font-mono text-zinc-200">
                  {status}: {count}
                </Badge>
              ))
          )}
        </div>
      </section>
    </div>
  );
}
