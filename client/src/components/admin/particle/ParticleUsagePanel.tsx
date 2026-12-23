import React from "react";
import { BarChart3, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { trpc } from "@/lib/trpc";

type ParticleUsage = {
  periodDays: number;
  totalRequests: number;
  successfulRequests: number;
  failedRequests: number;
  totalTokensUsed: number;
  totalCost: number;
  totalImagesProcessed: number;
  modelsUsed: Record<string, number>;
  averageDailyRequests: number;
  averageDailyCost: number;
  fetchedAt: string;
};

function number(value: number) {
  return Number(value || 0).toLocaleString();
}

export function ParticleUsagePanel({ enabled }: { enabled: boolean }) {
  const utils = trpc.useUtils();
  const query = trpc.admin.particleUsage.useQuery(undefined, {
    enabled,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const usage = query.data as ParticleUsage | undefined;
  const models = Object.entries(usage?.modelsUsed ?? {});

  return (
    <section className="rounded-2xl border border-white/10 bg-black/25 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <BarChart3 size={17} className="text-cyan-300" />
            <h3 className="text-sm font-bold text-white">Agentastic usage</h3>
            {usage && <Badge className="border-white/10 bg-white/5 text-zinc-300">Last {usage.periodDays} days</Badge>}
          </div>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-zinc-400">
            Usage comes from <span className="font-mono text-zinc-300">GET /v1/usage</span>. Particle 1 is free and
            unlimited right now, so this shows requests, tokens, and estimated cost, not a remaining balance.
          </p>
        </div>
        <Button
          size="sm"
          variant="ghost"
          className="h-8 gap-1 text-xs text-zinc-300"
          disabled={!enabled || query.isFetching}
          onClick={() => utils.admin.particleUsage.invalidate()}
        >
          <RefreshCw size={13} className={query.isFetching ? "animate-spin" : ""} /> Check usage
        </Button>
      </div>

      {!enabled ? (
        <div className="mt-4 rounded-xl border border-dashed border-white/10 bg-black/20 p-4 text-xs text-zinc-500">
          Save the Agentastic access token first. Usage will load after the token is saved.
        </div>
      ) : query.isLoading ? (
        <div className="mt-4 rounded-xl border border-white/10 bg-black/20 p-4 text-xs text-zinc-400">
          Loading usage from Agentastic...
        </div>
      ) : query.error ? (
        <div className="mt-4 rounded-xl border border-amber-400/20 bg-amber-400/[0.06] p-4 text-xs text-amber-200">
          {query.error.message || "Could not load Agentastic usage."}
        </div>
      ) : usage ? (
        <>
          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-white/10 bg-black/20 p-3">
              <div className="text-[11px] text-zinc-500">Total requests</div>
              <div className="mt-1 text-xl font-bold text-white">{number(usage.totalRequests)}</div>
              <div className="mt-1 text-[11px] text-zinc-400">
                {number(usage.successfulRequests)} ok · {number(usage.failedRequests)} failed
              </div>
            </div>
            <div className="rounded-xl border border-white/10 bg-black/20 p-3">
              <div className="text-[11px] text-zinc-500">Tokens used</div>
              <div className="mt-1 text-xl font-bold text-white">{number(usage.totalTokensUsed)}</div>
              <div className="mt-1 text-[11px] text-zinc-400">{number(usage.totalImagesProcessed)} images processed</div>
            </div>
            <div className="rounded-xl border border-white/10 bg-black/20 p-3">
              <div className="text-[11px] text-zinc-500">Estimated cost</div>
              <div className="mt-1 text-xl font-bold text-white">${Number(usage.totalCost || 0).toFixed(6)}</div>
              <div className="mt-1 text-[11px] text-zinc-400">Daily avg ${Number(usage.averageDailyCost || 0).toFixed(6)}</div>
            </div>
            <div className="rounded-xl border border-white/10 bg-black/20 p-3">
              <div className="text-[11px] text-zinc-500">Daily requests</div>
              <div className="mt-1 text-xl font-bold text-white">{number(usage.averageDailyRequests)}</div>
              <div className="mt-1 text-[11px] text-zinc-400">Average per day</div>
            </div>
          </div>
          {models.length > 0 && (
            <div className="mt-4 flex flex-wrap gap-2">
              {models.map(([model, count]) => (
                <Badge key={model} className="border-white/10 bg-white/[0.04] font-mono text-[11px] font-normal text-zinc-300">
                  {model}: {number(count)}
                </Badge>
              ))}
            </div>
          )}
          <p className="mt-3 text-[11px] text-zinc-500">
            Fetched {new Date(usage.fetchedAt).toLocaleString()}. Cached for 60 seconds.
          </p>
        </>
      ) : null}
    </section>
  );
}
