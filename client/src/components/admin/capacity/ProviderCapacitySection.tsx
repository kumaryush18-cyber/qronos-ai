import React, { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Gauge, Plus, RefreshCw, Trash2 } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";

type OverrideRow = {
  providerSlug: string;
  maxConcurrentPerKey: string;
  queueWaitMs: string;
};

function numberOrNull(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

export function ProviderCapacitySection() {
  const utils = trpc.useUtils();
  const capacityQuery = trpc.admin.providerCapacity.useQuery(undefined, { refetchInterval: 30_000 });
  const data = capacityQuery.data as
    | {
        defaults: { maxConcurrentPerKey: number; queueWaitMs: number };
        effective: { maxConcurrentPerKey: number; queueWaitMs: number };
        config: {
          maxConcurrentPerKey: number | null;
          queueWaitMs: number | null;
          providers: Record<string, { maxConcurrentPerKey?: number; queueWaitMs?: number }>;
          updatedAt: string | null;
        };
        knownProviders: string[];
        redis: { configured: boolean; ready: boolean };
      }
    | undefined;

  const [globalMax, setGlobalMax] = useState("");
  const [globalWait, setGlobalWait] = useState("");
  const [rows, setRows] = useState<OverrideRow[]>([]);

  useEffect(() => {
    if (!data) return;
    setGlobalMax(data.config.maxConcurrentPerKey === null ? "" : String(data.config.maxConcurrentPerKey));
    setGlobalWait(data.config.queueWaitMs === null ? "" : String(data.config.queueWaitMs));
    setRows(
      Object.entries(data.config.providers).map(([providerSlug, override]) => ({
        providerSlug,
        maxConcurrentPerKey: override.maxConcurrentPerKey === undefined ? "" : String(override.maxConcurrentPerKey),
        queueWaitMs: override.queueWaitMs === undefined ? "" : String(override.queueWaitMs),
      }))
    );
  }, [data?.config.updatedAt, capacityQuery.dataUpdatedAt]);

  const known = useMemo(() => data?.knownProviders ?? [], [data?.knownProviders]);

  const saveMutation = trpc.admin.updateProviderCapacity.useMutation({
    onSuccess: () => {
      toast.success("Provider capacity settings saved");
      void utils.admin.providerCapacity.invalidate();
    },
    onError: (err: any) => toast.error(err.message || "Could not save provider capacity settings"),
  });

  const save = () => {
    saveMutation.mutate({
      maxConcurrentPerKey: numberOrNull(globalMax),
      queueWaitMs: numberOrNull(globalWait),
      providers: rows
        .filter(row => row.providerSlug.trim())
        .map(row => ({
          providerSlug: row.providerSlug.trim(),
          maxConcurrentPerKey: numberOrNull(row.maxConcurrentPerKey),
          queueWaitMs: numberOrNull(row.queueWaitMs),
        })),
    });
  };

  const resetDefaults = () => {
    setGlobalMax("");
    setGlobalWait("");
    setRows([]);
    saveMutation.mutate({ maxConcurrentPerKey: null, queueWaitMs: null, providers: [] });
  };

  const updateRow = (index: number, patch: Partial<OverrideRow>) => {
    setRows(current => current.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  };

  if (capacityQuery.isLoading) {
    return (
      <div className="rounded-2xl border border-white/10 bg-black/20 p-6 text-sm text-zinc-400">
        Loading provider capacity settings...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4 rounded-2xl border border-white/10 bg-black/25 p-5">
        <div>
          <div className="flex items-center gap-2">
            <Gauge size={18} className="text-[#c8f169]" />
            <h2 className="text-lg font-bold text-white">Provider capacity</h2>
          </div>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-zinc-400">
            Set how many requests each provider key can run at once, and how long extra requests may wait in the queue.
            Provider overrides use the provider slug shown in telemetry. Clear a value to use the environment default.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge className={data?.redis?.ready ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-200" : "border-amber-400/30 bg-amber-400/10 text-amber-100"}>
            Redis {data?.redis?.ready ? "ready" : "not ready"}
          </Badge>
          <Button size="sm" variant="ghost" onClick={() => utils.admin.providerCapacity.invalidate()} className="h-8 gap-1 text-xs text-zinc-300">
            <RefreshCw size={13} /> Refresh
          </Button>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <section className="rounded-2xl border border-white/10 bg-black/25 p-5">
          <h3 className="text-sm font-bold text-white">Global defaults</h3>
          <p className="mt-1 text-xs text-zinc-400">
            Env defaults: {data?.defaults.maxConcurrentPerKey ?? 50} concurrent per key, {data?.defaults.queueWaitMs ?? 10000} ms queue wait.
            Active global values: {data?.effective.maxConcurrentPerKey ?? 50} concurrent, {data?.effective.queueWaitMs ?? 10000} ms wait.
          </p>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-xs text-zinc-300">
              <span>Max concurrent per provider key</span>
              <Input
                type="number"
                min={1}
                max={2000}
                value={globalMax}
                onChange={event => setGlobalMax(event.target.value)}
                placeholder={`Env default (${data?.defaults.maxConcurrentPerKey ?? 50})`}
              />
            </label>
            <label className="space-y-1 text-xs text-zinc-300">
              <span>Queue wait limit (ms)</span>
              <Input
                type="number"
                min={0}
                max={120000}
                value={globalWait}
                onChange={event => setGlobalWait(event.target.value)}
                placeholder={`Env default (${data?.defaults.queueWaitMs ?? 10000})`}
              />
            </label>
          </div>
        </section>

        <section className="rounded-2xl border border-white/10 bg-black/25 p-5">
          <h3 className="text-sm font-bold text-white">Save behavior</h3>
          <ul className="mt-2 space-y-2 text-xs leading-relaxed text-zinc-400">
            <li>Settings are stored in the database and shared through Redis with other app containers.</li>
            <li>A provider override replaces only the fields you fill in; blank fields use the global value.</li>
            <li>Lowering a limit stops new requests from taking extra slots. Requests already running finish normally.</li>
            <li>A waiting request gets “Provider concurrency queue wait timed out” when its wait limit expires.</li>
          </ul>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button size="sm" onClick={save} disabled={saveMutation.isPending} className="gap-1">
              {saveMutation.isPending ? "Saving..." : "Save capacity settings"}
            </Button>
            <Button size="sm" variant="outline" onClick={resetDefaults} disabled={saveMutation.isPending} className="gap-1">
              Use env defaults
            </Button>
          </div>
        </section>
      </div>

      <section className="rounded-2xl border border-white/10 bg-black/25 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-white">Per-provider overrides</h3>
            <p className="mt-1 text-xs text-zinc-400">Add a row for a provider slug. Leave a field blank to inherit the global value.</p>
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setRows(current => [...current, { providerSlug: "", maxConcurrentPerKey: "", queueWaitMs: "" }])}
            className="gap-1"
          >
            <Plus size={14} /> Add override
          </Button>
        </div>

        {rows.length === 0 ? (
          <p className="mt-4 rounded-xl border border-dashed border-white/10 p-4 text-xs text-zinc-500">
            No provider overrides. All providers use the global limits.
          </p>
        ) : (
          <div className="mt-4 space-y-3">
            {rows.map((row, index) => (
              <div key={index} className="grid gap-3 rounded-xl border border-white/10 bg-black/20 p-3 md:grid-cols-[1.4fr_1fr_1fr_auto] md:items-end">
                <label className="space-y-1 text-xs text-zinc-300">
                  <span>Provider slug</span>
                  <Input
                    list="qronos-known-provider-slugs"
                    value={row.providerSlug}
                    onChange={event => updateRow(index, { providerSlug: event.target.value })}
                    placeholder="e.g. tokenrouter"
                  />
                </label>
                <label className="space-y-1 text-xs text-zinc-300">
                  <span>Max concurrent per key</span>
                  <Input
                    type="number"
                    min={1}
                    max={2000}
                    value={row.maxConcurrentPerKey}
                    onChange={event => updateRow(index, { maxConcurrentPerKey: event.target.value })}
                    placeholder={`Global (${data?.effective.maxConcurrentPerKey ?? 50})`}
                  />
                </label>
                <label className="space-y-1 text-xs text-zinc-300">
                  <span>Queue wait (ms)</span>
                  <Input
                    type="number"
                    min={0}
                    max={120000}
                    value={row.queueWaitMs}
                    onChange={event => updateRow(index, { queueWaitMs: event.target.value })}
                    placeholder={`Global (${data?.effective.queueWaitMs ?? 10000})`}
                  />
                </label>
                <Button
                  size="icon"
                  variant="ghost"
                  onClick={() => setRows(current => current.filter((_, i) => i !== index))}
                  className="text-rose-300 hover:text-rose-200"
                  aria-label="Remove provider override"
                >
                  <Trash2 size={15} />
                </Button>
              </div>
            ))}
          </div>
        )}

        <datalist id="qronos-known-provider-slugs">
          {known.map(slug => (
            <option key={slug} value={slug} />
          ))}
        </datalist>

        {known.length > 0 && (
          <div className="mt-4 flex flex-wrap items-center gap-2 text-xs text-zinc-500">
            <span>Known provider slugs:</span>
            {known.slice(0, 16).map(slug => (
              <button
                key={slug}
                type="button"
                onClick={() => setRows(current => [...current, { providerSlug: slug, maxConcurrentPerKey: "", queueWaitMs: "" }])}
                className="rounded-full border border-white/10 px-2 py-0.5 font-mono text-[11px] text-zinc-300 hover:border-white/30 hover:text-white"
              >
                {slug}
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
