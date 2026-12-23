import React from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { trpc } from "@/lib/trpc";

type ParticleFailureRow = {
  id: number;
  modelId: string;
  sourceType: string;
  sourceId: string;
  sourceLabel: string;
  credentialSlot: number | null;
  httpStatus: number | null;
  failureKind: string;
  retryable: boolean;
  callerMessage: string;
  publicMessage: string;
  occurredAt: string | Date;
};

function formatTime(value: string | Date | null | undefined) {
  if (!value) return "—";
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}

export function ParticleErrorLog() {
  const utils = trpc.useUtils();
  const query = trpc.admin.particleFailureLogs.useQuery(undefined, {
    refetchInterval: 5_000,
    retry: false,
  });
  const rows = (query.data ?? []) as ParticleFailureRow[];

  return (
    <section className="rounded-2xl border border-white/10 bg-black/25 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <AlertTriangle size={17} className="text-amber-300" />
            <h3 className="text-sm font-bold text-white">Particle error log</h3>
            <Badge className="border-white/10 bg-white/5 text-zinc-300">{rows.length} recent</Badge>
          </div>
          <p className="mt-1 max-w-3xl text-xs leading-relaxed text-zinc-400">
            Real Agentastic errors are visible only here for administrators. Users always receive the masked
            Qronos error shown in the second message column. Tokens and auth headers are redacted before saving.
          </p>
        </div>
        <Button
          size="sm"
          variant="ghost"
          className="h-8 gap-1 text-xs text-zinc-300"
          onClick={() => utils.admin.particleFailureLogs.invalidate()}
        >
          <RefreshCw size={13} /> Refresh
        </Button>
      </div>

      {query.isLoading ? (
        <div className="mt-4 rounded-xl border border-white/10 bg-black/20 p-4 text-xs text-zinc-400">
          Loading Particle errors...
        </div>
      ) : query.error ? (
        <div className="mt-4 rounded-xl border border-amber-400/20 bg-amber-400/[0.06] p-4 text-xs text-amber-200">
          {query.error.message || "Could not load Particle errors."}
        </div>
      ) : rows.length === 0 ? (
        <div className="mt-4 rounded-xl border border-dashed border-white/10 bg-black/20 p-4 text-xs text-zinc-500">
          No Particle errors recorded yet.
        </div>
      ) : (
        <div className="mt-4 overflow-x-auto rounded-xl border border-white/10">
          <table className="w-full min-w-[1050px] text-left text-xs">
            <thead className="border-b border-white/10 bg-white/[0.03] text-[11px] uppercase tracking-wide text-zinc-500">
              <tr>
                <th className="px-3 py-2">Time</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2">Source</th>
                <th className="px-3 py-2">Real Agentastic error</th>
                <th className="px-3 py-2">Masked Qronos error shown to user</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/8">
              {rows.map((row) => (
                <tr key={row.id} className="align-top">
                  <td className="whitespace-nowrap px-3 py-2 text-zinc-400">{formatTime(row.occurredAt)}</td>
                  <td className="whitespace-nowrap px-3 py-2">
                    <div className="flex flex-col gap-1">
                      <Badge className="w-fit border-amber-400/25 bg-amber-400/10 text-amber-200">
                        {row.failureKind.replace(/_/g, " ")}
                      </Badge>
                      <span className="text-[11px] text-zinc-500">
                        {row.httpStatus ? `HTTP ${row.httpStatus}` : "no HTTP status"}
                        {row.retryable ? " · retryable" : ""}
                      </span>
                    </div>
                  </td>
                  <td className="px-3 py-2 text-zinc-300">
                    <div className="font-medium text-zinc-200">{row.sourceLabel}</div>
                    <div className="mt-0.5 font-mono text-[10px] text-zinc-500">{row.sourceId}</div>
                  </td>
                  <td className="px-3 py-2">
                    <div className="max-h-28 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-rose-400/15 bg-rose-500/[0.04] p-2 font-mono text-[11px] leading-relaxed text-rose-100">
                      {row.callerMessage || "—"}
                    </div>
                  </td>
                  <td className="px-3 py-2">
                    <div className="max-h-28 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-white/10 bg-white/[0.03] p-2 text-[11px] leading-relaxed text-zinc-200">
                      {row.publicMessage}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
