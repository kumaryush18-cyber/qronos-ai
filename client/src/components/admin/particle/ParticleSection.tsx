import React, { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, Cpu, KeyRound, PlugZap, RefreshCw, Save, ShieldCheck } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { ParticleUsagePanel } from "./ParticleUsagePanel";
import { ParticleErrorLog } from "./ParticleErrorLog";

type ParticleConfigView = {
  enabled: boolean;
  qronosModelId: string;
  displayName: string;
  baseUrl: string;
  upstreamModel: string;
  authUrl: string;
  hasAccessToken: boolean;
  accessTokenMasked: string | null;
  accessTokenFingerprint: string | null;
  accessTokenExpiresAt: number | null;
  accessTokenExpiresInSeconds: number | null;
  tokenStatus: "missing" | "unknown" | "valid" | "expiring" | "expired";
  hasRefreshToken: boolean;
  refreshTokenMasked: string | null;
  refreshTokenFingerprint: string | null;
  usingDefaultAuthAnonKey: boolean;
  hasCustomAuthAnonKey: boolean;
  installationId: string;
  originator: string;
  clientVersion: string;
  userAgent: string;
  extraHeaders: Record<string, string>;
  lastRefreshedAt: string | null;
  lastRefreshError: string | null;
  overloadedUserMessage: string;
  source: "database" | "default";
  updatedAt: string | null;
  updatedByUserId: number | null;
};

type ConnectionTestResult = {
  ok: boolean;
  status: number;
  httpStatus: number | null;
  latencyMs: number;
  model: string;
  text?: string;
  error?: string;
};

function formatRemaining(seconds: number | null | undefined) {
  if (seconds === null || seconds === undefined) return "Unknown expiry";
  if (seconds <= 0) return "Expired";
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

function statusTone(status: ParticleConfigView["tokenStatus"]) {
  if (status === "valid") return "border-emerald-400/30 bg-emerald-400/10 text-emerald-200";
  if (status === "expiring") return "border-amber-400/30 bg-amber-400/10 text-amber-100";
  if (status === "expired" || status === "missing") return "border-rose-400/30 bg-rose-400/10 text-rose-100";
  return "border-white/10 bg-white/5 text-zinc-300";
}

export function ParticleSection() {
  const utils = trpc.useUtils();
  const configQuery = trpc.admin.particleConfig.useQuery(undefined, {
    refetchInterval: 30_000,
    retry: false,
  });
  const config = configQuery.data as ParticleConfigView | undefined;

  const [enabled, setEnabled] = useState(true);
  const [baseUrl, setBaseUrl] = useState("https://api.agentastic.ai/v1");
  const [upstreamModel, setUpstreamModel] = useState("agentastic:particle");
  const [authUrl, setAuthUrl] = useState("https://auth.agentastic.ai/auth/v1");
  const [authAnonKey, setAuthAnonKey] = useState("");
  const [resetAuthAnonKey, setResetAuthAnonKey] = useState(false);
  const [accessToken, setAccessToken] = useState("");
  const [refreshToken, setRefreshToken] = useState("");
  const [installationId, setInstallationId] = useState("");
  const [originator, setOriginator] = useState("");
  const [clientVersion, setClientVersion] = useState("");
  const [userAgent, setUserAgent] = useState("");
  const [extraHeadersText, setExtraHeadersText] = useState("{}");
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null);

  useEffect(() => {
    if (!config) return;
    setEnabled(config.enabled);
    setBaseUrl(config.baseUrl);
    setUpstreamModel(config.upstreamModel);
    setAuthUrl(config.authUrl);
    setInstallationId(config.installationId);
    setOriginator(config.originator);
    setClientVersion(config.clientVersion);
    setUserAgent(config.userAgent);
    setExtraHeadersText(JSON.stringify(config.extraHeaders ?? {}, null, 2));
  }, [config?.updatedAt, configQuery.dataUpdatedAt]);

  const autoHeaders = useMemo(
    () => ["conversation_id", "session_id", "thread-id", "x-codex-window-id", "client_metadata.turn_id"],
    [],
  );

  const saveMutation = trpc.admin.updateParticleConfig.useMutation({
    onSuccess: (view) => {
      toast.success("Particle settings saved");
      setAccessToken("");
      setRefreshToken("");
      setAuthAnonKey("");
      setResetAuthAnonKey(false);
      void utils.admin.particleConfig.invalidate();
      void utils.admin.particleUsage.invalidate();
      void utils.admin.particleFailureLogs.invalidate();
      return view;
    },
    onError: (error) => toast.error(error.message || "Could not save Particle settings"),
  });

  const refreshMutation = trpc.admin.refreshParticleToken.useMutation({
    onSuccess: () => {
      toast.success("Agentastic token refreshed");
      void utils.admin.particleConfig.invalidate();
      void utils.admin.particleUsage.invalidate();
    },
    onError: (error) => {
      toast.error(error.message || "Could not refresh Particle token");
      void utils.admin.particleConfig.invalidate();
      void utils.admin.particleFailureLogs.invalidate();
    },
  });

  const testMutation = trpc.admin.testParticleConnection.useMutation({
    onSuccess: (result) => {
      setTestResult(result as ConnectionTestResult);
      if (result.ok) toast.success(`Agentastic connection OK (${result.latencyMs} ms)`);
      else toast.error(result.error || "Agentastic connection failed");
      void utils.admin.particleFailureLogs.invalidate();
    },
    onError: (error) => toast.error(error.message || "Could not test Particle connection"),
  });

  const save = () => {
    let parsedExtra: Record<string, string>;
    try {
      const raw = JSON.parse(extraHeadersText || "{}") as unknown;
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Extra headers must be a JSON object.");
      parsedExtra = Object.fromEntries(Object.entries(raw as Record<string, unknown>).map(([k, v]) => [k, String(v)]));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Extra headers JSON is invalid.");
      return;
    }
    const payload: Record<string, unknown> = {
      enabled,
      baseUrl,
      upstreamModel,
      authUrl,
      installationId,
      originator,
      clientVersion,
      userAgent,
      extraHeaders: parsedExtra,
    };
    if (accessToken.trim()) payload.accessToken = accessToken.trim();
    if (refreshToken.trim()) payload.refreshToken = refreshToken.trim();
    if (authAnonKey.trim()) payload.authAnonKey = authAnonKey.trim();
    if (resetAuthAnonKey) payload.resetAuthAnonKey = true;
    saveMutation.mutate(payload as never);
  };

  if (configQuery.isLoading || !config) {
    return (
      <div className="rounded-2xl border border-white/10 bg-black/20 p-6 text-sm text-zinc-400">
        Loading Particle provider settings...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4 rounded-2xl border border-white/10 bg-black/25 p-5">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Cpu size={18} className="text-cyan-300" />
            <h2 className="text-lg font-bold text-white">Particle 1</h2>
            <Badge className="border-white/10 bg-white/5 font-mono text-[11px] text-zinc-300">{config.qronosModelId}</Badge>
            <Badge className={statusTone(config.tokenStatus)}>token {config.tokenStatus}</Badge>
          </div>
          <p className="mt-1 max-w-3xl text-xs leading-relaxed text-zinc-400">
            Free Qronos model <span className="font-mono text-zinc-200">particle-free</span> served through
            Agentastic. Store the subscription token here. Qronos refreshes it automatically before expiry.
          </p>
          {config.tokenStatus !== "missing" && (
            <p className="mt-1 text-xs text-zinc-400">
              Access token expiry: <span className="text-zinc-200">{formatRemaining(config.accessTokenExpiresInSeconds)}</span>
              {config.lastRefreshedAt ? ` · last refreshed ${new Date(config.lastRefreshedAt).toLocaleString()}` : ""}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge className={config.source === "database" ? "border-emerald-400/25 bg-emerald-400/10 text-emerald-200" : "border-amber-400/25 bg-amber-400/10 text-amber-100"}>
            {config.source === "database" ? "Saved encrypted" : "Defaults only"}
          </Badge>
          <Button
            size="sm"
            variant="outline"
            className="h-8 gap-1 text-xs"
            disabled={!config.hasRefreshToken || refreshMutation.isPending}
            onClick={() => refreshMutation.mutate()}
          >
            <RefreshCw size={13} className={refreshMutation.isPending ? "animate-spin" : ""} /> Refresh token
          </Button>
        </div>
      </div>

      {config.lastRefreshError && (
        <div className="flex items-start gap-2 rounded-2xl border border-rose-400/25 bg-rose-500/[0.07] p-4 text-xs text-rose-100">
          <AlertTriangle size={16} className="mt-0.5 shrink-0" />
          <div>
            <div className="font-semibold">Last Agentastic token refresh error</div>
            <div className="mt-1 whitespace-pre-wrap break-words font-mono text-[11px]">{config.lastRefreshError}</div>
          </div>
        </div>
      )}

      <div className="grid gap-4 xl:grid-cols-2">
        <section className="rounded-2xl border border-white/10 bg-black/25 p-5">
          <div className="flex items-center gap-2">
            <PlugZap size={17} className="text-[#c8f169]" />
            <h3 className="text-sm font-bold text-white">Connection</h3>
          </div>
          <div className="mt-4 space-y-3">
            <label className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/20 px-3 py-2 text-xs text-zinc-300">
              <span>Enable Particle provider</span>
              <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
            </label>
            <label className="block space-y-1 text-xs text-zinc-300">
              <span>Base URL</span>
              <Input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder="https://api.agentastic.ai/v1" />
            </label>
            <label className="block space-y-1 text-xs text-zinc-300">
              <span>Upstream model</span>
              <Input value={upstreamModel} onChange={(event) => setUpstreamModel(event.target.value)} placeholder="agentastic:particle" />
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-white/10 bg-black/20 p-3">
                <div className="text-[11px] text-zinc-500">Qronos model ID</div>
                <div className="mt-1 font-mono text-xs text-zinc-200">{config.qronosModelId}</div>
              </div>
              <div className="rounded-xl border border-white/10 bg-black/20 p-3">
                <div className="text-[11px] text-zinc-500">Display name</div>
                <div className="mt-1 text-xs font-semibold text-zinc-200">{config.displayName}</div>
              </div>
            </div>
          </div>
        </section>

        <section className="rounded-2xl border border-white/10 bg-black/25 p-5">
          <div className="flex items-center gap-2">
            <KeyRound size={17} className="text-cyan-300" />
            <h3 className="text-sm font-bold text-white">Subscription session</h3>
          </div>
          <div className="mt-4 space-y-3">
            <label className="block space-y-1 text-xs text-zinc-300">
              <span>Access token {config.hasAccessToken ? `· saved ${config.accessTokenMasked ?? ""}` : "· not saved"}</span>
              <Input
                type="password"
                autoComplete="off"
                value={accessToken}
                onChange={(event) => setAccessToken(event.target.value)}
                placeholder={config.hasAccessToken ? "Leave blank to keep the saved access token" : "Paste tokens.access_token from auth.json"}
              />
            </label>
            <label className="block space-y-1 text-xs text-zinc-300">
              <span>Refresh token {config.hasRefreshToken ? `· saved ${config.refreshTokenMasked ?? ""}` : "· not saved"}</span>
              <Input
                type="password"
                autoComplete="off"
                value={refreshToken}
                onChange={(event) => setRefreshToken(event.target.value)}
                placeholder={config.hasRefreshToken ? "Leave blank to keep the saved refresh token" : "Paste tokens.refresh_token from auth.json"}
              />
            </label>
            <label className="block space-y-1 text-xs text-zinc-300">
              <span>Auth refresh URL</span>
              <Input value={authUrl} onChange={(event) => setAuthUrl(event.target.value)} placeholder="https://auth.agentastic.ai/auth/v1" />
            </label>
            <label className="block space-y-1 text-xs text-zinc-300">
              <span>Auth API key (optional override)</span>
              <Input
                type="password"
                autoComplete="off"
                value={authAnonKey}
                onChange={(event) => setAuthAnonKey(event.target.value)}
                placeholder={config.usingDefaultAuthAnonKey ? "Built-in public Supabase anon key is active" : "Saved custom key (leave blank to keep)"}
              />
            </label>
            <label className="flex items-center gap-2 text-xs text-zinc-400">
              <input type="checkbox" checked={resetAuthAnonKey} onChange={(event) => setResetAuthAnonKey(event.target.checked)} />
              Reset auth API key to the built-in Agentastic public key
            </label>
            <div className="rounded-xl border border-white/10 bg-black/20 p-3 text-[11px] leading-relaxed text-zinc-400">
              Token expiry is read automatically from the saved JWT. The background worker refreshes it about 15 minutes
              before expiry, and the API routes also refresh on demand after a 401.
            </div>
          </div>
        </section>
      </div>

      <section className="rounded-2xl border border-white/10 bg-black/25 p-5">
        <div className="flex items-center gap-2">
          <ShieldCheck size={17} className="text-[#c8f169]" />
          <h3 className="text-sm font-bold text-white">Optional headers and values</h3>
        </div>
        <p className="mt-1 text-xs leading-relaxed text-zinc-400">
          You can paste the stable values from the CLI here. Qronos generates fresh per-request headers automatically:
          <span className="ml-1 font-mono text-zinc-300">{autoHeaders.join(", ")}</span>. Do not paste those UUIDs as fixed values.
        </p>
        <div className="mt-4 grid gap-3 md:grid-cols-2">
          <label className="block space-y-1 text-xs text-zinc-300">
            <span>Installation ID (x-codex-installation-id)</span>
            <Input value={installationId} onChange={(event) => setInstallationId(event.target.value)} placeholder="Paste ~/.agentastic/installation_id (optional)" />
          </label>
          <label className="block space-y-1 text-xs text-zinc-300">
            <span>Originator header</span>
            <Input value={originator} onChange={(event) => setOriginator(event.target.value)} placeholder="agentastic_cli (optional)" />
          </label>
          <label className="block space-y-1 text-xs text-zinc-300">
            <span>Client version header (version)</span>
            <Input value={clientVersion} onChange={(event) => setClientVersion(event.target.value)} placeholder="0.28.0 (optional)" />
          </label>
          <label className="block space-y-1 text-xs text-zinc-300">
            <span>User-Agent header</span>
            <Input value={userAgent} onChange={(event) => setUserAgent(event.target.value)} placeholder="Optional" />
          </label>
        </div>
        <label className="mt-3 block space-y-1 text-xs text-zinc-300">
          <span>Extra headers JSON (optional; sensitive headers are rejected)</span>
          <textarea
            value={extraHeadersText}
            onChange={(event) => setExtraHeadersText(event.target.value)}
            rows={4}
            spellCheck={false}
            className="w-full rounded-md border border-input bg-transparent px-3 py-2 font-mono text-xs text-zinc-200 shadow-sm outline-none focus-visible:ring-1 focus-visible:ring-ring"
            placeholder='{"x-codex-beta-features": "value"}'
          />
        </label>
      </section>

      <section className="rounded-2xl border border-white/10 bg-black/25 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-white">Actions and connection test</h3>
            <p className="mt-1 text-xs text-zinc-400">
              User-facing overloaded error: <span className="font-mono text-zinc-300">{config.overloadedUserMessage}</span>
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={save} disabled={saveMutation.isPending} className="gap-1">
              <Save size={14} className={saveMutation.isPending ? "animate-pulse" : ""} />
              {saveMutation.isPending ? "Saving..." : "Save settings"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="gap-1"
              disabled={testMutation.isPending}
              onClick={() => testMutation.mutate()}
            >
              <PlugZap size={14} className={testMutation.isPending ? "animate-pulse" : ""} />
              {testMutation.isPending ? "Testing..." : "Test connection"}
            </Button>
          </div>
        </div>
        {testResult && (
          <div className={`mt-4 rounded-xl border p-4 text-xs ${testResult.ok ? "border-emerald-400/25 bg-emerald-400/[0.06] text-emerald-100" : "border-rose-400/25 bg-rose-500/[0.06] text-rose-100"}`}>
            <div className="font-semibold">
              {testResult.ok ? "Connection OK" : "Connection failed"} · {testResult.latencyMs} ms · model {testResult.model}
            </div>
            <div className="mt-1 text-[11px] opacity-80">
              status {testResult.status}{testResult.httpStatus ? ` · HTTP ${testResult.httpStatus}` : ""}
            </div>
            {testResult.text && <div className="mt-2 whitespace-pre-wrap break-words font-mono text-[11px]">{testResult.text}</div>}
            {testResult.error && <div className="mt-2 whitespace-pre-wrap break-words font-mono text-[11px]">{testResult.error}</div>}
          </div>
        )}
      </section>

      <ParticleUsagePanel enabled={config.hasAccessToken} />
      <ParticleErrorLog />
    </div>
  );
}
