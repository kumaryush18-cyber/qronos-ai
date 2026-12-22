import React, { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { KeyRound, Plus, RefreshCw, ShieldCheck, Trash2, Users } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import type { ManagedModelOverviewItem } from "../types";

type PartnerView = {
  id: number;
  userId: number;
  name: string;
  email: string | null;
  userName: string | null;
  status: "active" | "paused" | "blocked";
  billingKeyGroup: "payg" | "token_plan" | "coding_plan";
  allowedModels: string[];
  requireSignature: boolean;
  hasSigningSecret: boolean;
  requestsPerMinute: number;
  maxConcurrent: number;
  perUserRequestsPerMinute: number;
  perUserMaxConcurrent: number;
  queueMaxSize: number;
  queueMaxWaitMs: number;
  notes: string | null;
  activeApiKeys: number;
  createdAt: string | Date;
  updatedAt: string | Date;
};

type KeyView = {
  id: number;
  partnerId: number;
  label: string;
  keyPrefix: string;
  billingKeyGroup: "payg" | "token_plan" | "coding_plan";
  billingKeyGroupOverride: "payg" | "token_plan" | "coding_plan" | null;
  status: "active" | "revoked";
  lastUsedAt: string | Date | null;
  revokedAt: string | Date | null;
  createdAt: string | Date;
};

const emptyForm = {
  name: "",
  status: "active" as PartnerView["status"],
  billingKeyGroup: "payg" as PartnerView["billingKeyGroup"],
  allowedModels: [] as string[],
  requestsPerMinute: 6000,
  maxConcurrent: 200,
  perUserRequestsPerMinute: 60,
  perUserMaxConcurrent: 3,
  queueMaxSize: 500,
  queueMaxWaitMs: 10000,
  notes: "",
};

export function PartnerSection({ models }: { models: ManagedModelOverviewItem[] }) {
  const utils = trpc.useUtils();
  const partnersQuery = trpc.admin.partnerAccounts.useQuery(undefined, { refetchInterval: 30_000 });
  const partners = (partnersQuery.data ?? []) as PartnerView[];
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [createEmail, setCreateEmail] = useState("");
  const [createName, setCreateName] = useState("");
  const [form, setForm] = useState(emptyForm);
  const [keyLabel, setKeyLabel] = useState("Server key");
  const [keyBillingGroup, setKeyBillingGroup] = useState<"payg" | "token_plan">("payg");
  const [createdKey, setCreatedKey] = useState<{ label: string; key: string; billingKeyGroup?: string; copied?: boolean } | null>(null);
  const [createdSigningSecret, setCreatedSigningSecret] = useState<{ secret: string; copied?: boolean } | null>(null);

  useEffect(() => {
    if (selectedId === null && partners.length > 0) setSelectedId(partners[0]!.id);
  }, [partners, selectedId]);

  const selected = useMemo(() => partners.find(p => p.id === selectedId) ?? null, [partners, selectedId]);

  useEffect(() => {
    if (!selected) return;
    setKeyBillingGroup(selected.billingKeyGroup === "payg" ? "payg" : "token_plan");
    setForm({
      name: selected.name,
      status: selected.status,
      billingKeyGroup: selected.billingKeyGroup,
      allowedModels: selected.allowedModels,
      requestsPerMinute: selected.requestsPerMinute,
      maxConcurrent: selected.maxConcurrent,
      perUserRequestsPerMinute: selected.perUserRequestsPerMinute,
      perUserMaxConcurrent: selected.perUserMaxConcurrent,
      queueMaxSize: selected.queueMaxSize,
      queueMaxWaitMs: selected.queueMaxWaitMs,
      notes: selected.notes ?? "",
    });
  }, [selected?.id, selected?.updatedAt ? new Date(selected.updatedAt).getTime() : 0]);

  const keysQuery = trpc.admin.partnerApiKeys.useQuery(
    { partnerId: selectedId ?? 0 },
    { enabled: selectedId !== null, refetchInterval: 30_000 },
  );
  const usageQuery = trpc.admin.partnerUsage.useQuery(
    { partnerId: selectedId ?? 0, days: 30 },
    { enabled: selectedId !== null, refetchInterval: 60_000 },
  );
  const keys = (keysQuery.data ?? []) as KeyView[];
  const usage = usageQuery.data;

  const refresh = () => {
    void utils.admin.partnerAccounts.invalidate();
    if (selectedId !== null) {
      void utils.admin.partnerApiKeys.invalidate({ partnerId: selectedId });
      void utils.admin.partnerUsage.invalidate({ partnerId: selectedId, days: 30 });
    }
  };

  const createMutation = trpc.admin.createPartnerAccount.useMutation({
    onSuccess: (partner: any) => {
      toast.success(`Partner account created: ${partner.name}`);
      setCreateEmail("");
      setCreateName("");
      setSelectedId(partner.id);
      refresh();
    },
    onError: (err: any) => toast.error(err.message || "Could not create partner"),
  });

  const updateMutation = trpc.admin.updatePartnerAccount.useMutation({
    onSuccess: () => {
      toast.success("Partner settings saved");
      refresh();
    },
    onError: (err: any) => toast.error(err.message || "Could not save partner settings"),
  });

  const createKeyMutation = trpc.admin.createPartnerApiKey.useMutation({
    onSuccess: (result: any) => {
      setCreatedKey({
        label: result.record?.label || keyLabel,
        key: result.key,
        billingKeyGroup: result.record?.billingKeyGroup,
      });
      toast.success("Partner API key created. Copy it now; it will not be shown again.");
      setKeyLabel("Server key");
      refresh();
    },
    onError: (err: any) => toast.error(err.message || "Could not create partner key"),
  });

  const revokeKeyMutation = trpc.admin.revokePartnerApiKey.useMutation({
    onSuccess: () => {
      toast.success("Partner API key revoked");
      refresh();
    },
    onError: (err: any) => toast.error(err.message || "Could not revoke partner key"),
  });

  const generateSignatureMutation = trpc.admin.generatePartnerSigningSecret.useMutation({
    onSuccess: (result: any) => {
      setCreatedSigningSecret({ secret: result.secret });
      toast.success("Signing secret generated. Copy it now; it will not be shown again.");
      refresh();
    },
    onError: (err: any) => toast.error(err.message || "Could not generate signing secret"),
  });

  const disableSignatureMutation = trpc.admin.disablePartnerSignature.useMutation({
    onSuccess: () => {
      toast.success("Partner signature requirement turned off");
      refresh();
    },
    onError: (err: any) => toast.error(err.message || "Could not disable signature"),
  });

  const copySigningSecret = async () => {
    if (!createdSigningSecret) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(createdSigningSecret.secret);
      } else {
        const textarea = document.createElement("textarea");
        textarea.value = createdSigningSecret.secret;
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand("copy");
        document.body.removeChild(textarea);
      }
      setCreatedSigningSecret(current => current ? { ...current, copied: true } : current);
      toast.success("Signing secret copied.");
    } catch {
      toast.error("Could not copy automatically. Select the secret text and copy it manually.");
    }
  };

  const toggleModel = (modelId: string) => {
    setForm(prev => ({
      ...prev,
      allowedModels: prev.allowedModels.includes(modelId)
        ? prev.allowedModels.filter(id => id !== modelId)
        : [...prev.allowedModels, modelId],
    }));
  };

  const copyCreatedKey = async () => {
    if (!createdKey) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(createdKey.key);
      } else {
        const textarea = document.createElement("textarea");
        textarea.value = createdKey.key;
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand("copy");
        document.body.removeChild(textarea);
      }
      setCreatedKey(current => current ? { ...current, copied: true } : current);
      toast.success("Partner key copied. Click 'I copied it' when you are done.");
    } catch {
      toast.error("Could not copy automatically. Select the key text and copy it manually.");
    }
  };

  const save = () => {
    if (!selected) return;
    updateMutation.mutate({
      partnerId: selected.id,
      name: form.name,
      status: form.status,
      billingKeyGroup: form.billingKeyGroup,
      allowedModels: form.allowedModels,
      requestsPerMinute: Number(form.requestsPerMinute),
      maxConcurrent: Number(form.maxConcurrent),
      perUserRequestsPerMinute: Number(form.perUserRequestsPerMinute),
      perUserMaxConcurrent: Number(form.perUserMaxConcurrent),
      queueMaxSize: Number(form.queueMaxSize),
      queueMaxWaitMs: Number(form.queueMaxWaitMs),
      notes: form.notes || null,
    });
  };

  return (
    <div className="space-y-5">
      <section className="dashboard-card">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-sm font-bold text-white">Partner accounts</p>
            <p className="mt-1 text-xs leading-5 text-[#9495a7]">
              One partner company can have one API key and many external end users. Limits here apply to partner traffic only.
            </p>
          </div>
          <Button size="sm" variant="outline" onClick={refresh} className="border-white/10 bg-white/[0.03] text-xs">
            <RefreshCw size={13} className="mr-1" /> Refresh
          </Button>
        </div>

        <div className="mt-4 grid gap-3 rounded-xl border border-white/8 bg-black/20 p-4 md:grid-cols-[1fr_1fr_auto]">
          <Input
            value={createEmail}
            onChange={event => setCreateEmail(event.target.value)}
            placeholder="Existing Qronos account email, e.g. jingxo148@gmail.com"
          />
          <Input
            value={createName}
            onChange={event => setCreateName(event.target.value)}
            placeholder="Company name, e.g. Altare AI"
          />
          <Button
            onClick={() => createMutation.mutate({ email: createEmail.trim(), name: createName.trim() })}
            disabled={!createEmail.trim() || !createName.trim() || createMutation.isPending}
          >
            <Plus size={14} className="mr-1" /> Create partner
          </Button>
        </div>

        <div className="mt-4 flex flex-wrap gap-2">
          {partners.map(partner => (
            <button
              key={partner.id}
              type="button"
              onClick={() => setSelectedId(partner.id)}
              className={`rounded-xl border px-3 py-2 text-left text-xs transition ${
                selectedId === partner.id
                  ? "border-[#c9ff73]/50 bg-[#c9ff73]/10 text-white"
                  : "border-white/8 bg-black/20 text-[#c4c5d3] hover:border-white/20"
              }`}
            >
              <div className="flex items-center gap-2 font-semibold">
                <Users size={13} />
                {partner.name}
                <Badge className="border-0 bg-white/10 text-[9px]">{partner.status}</Badge>
              </div>
              <p className="mt-1 font-mono text-[10px] text-[#858697]">{partner.email || partner.userName || `userId ${partner.userId}`}</p>
            </button>
          ))}
          {partners.length === 0 && !partnersQuery.isLoading && (
            <p className="text-xs text-[#858697]">No partner accounts yet.</p>
          )}
        </div>
      </section>

      {selected && (
        <>
          <section className="dashboard-card">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-sm font-bold text-white">Limits and model access — {selected.name}</p>
                <p className="mt-1 text-xs text-[#9495a7]">Changes apply after saving. Partner traffic uses these limits instead of the normal IP limit.</p>
              </div>
              <Badge className="border-0 bg-[#c9ff73]/10 text-[10px] text-[#c9ff73]">{selected.activeApiKeys} active key(s)</Badge>
            </div>

            <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
              <label className="space-y-1 text-xs text-[#b7b8c7]">
                <span>Company name</span>
                <Input value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} />
              </label>
              <label className="space-y-1 text-xs text-[#b7b8c7]">
                <span>Status</span>
                <select
                  value={form.status}
                  onChange={event => setForm({ ...form, status: event.target.value as PartnerView["status"] })}
                  className="h-9 w-full rounded-md border border-white/10 bg-black/40 px-2 text-xs text-white"
                >
                  <option value="active">active</option>
                  <option value="paused">paused</option>
                  <option value="blocked">blocked</option>
                </select>
              </label>
              <label className="space-y-1 text-xs text-[#b7b8c7]">
                <span>Default billing source</span>
                <select
                  value={form.billingKeyGroup}
                  onChange={event => setForm({ ...form, billingKeyGroup: event.target.value as PartnerView["billingKeyGroup"] })}
                  className="h-9 w-full rounded-md border border-white/10 bg-black/40 px-2 text-xs text-white"
                >
                  <option value="payg">PAYG balance</option>
                  <option value="token_plan">Token Plan</option>
                  <option value="coding_plan">Coding tokens</option>
                </select>
              </label>
              <label className="space-y-1 text-xs text-[#b7b8c7]">
                <span>Partner requests / minute</span>
                <Input type="number" min={1} value={form.requestsPerMinute} onChange={event => setForm({ ...form, requestsPerMinute: Number(event.target.value) })} />
              </label>
              <label className="space-y-1 text-xs text-[#b7b8c7]">
                <span>Partner max concurrent</span>
                <Input type="number" min={1} value={form.maxConcurrent} onChange={event => setForm({ ...form, maxConcurrent: Number(event.target.value) })} />
              </label>
              <label className="space-y-1 text-xs text-[#b7b8c7]">
                <span>Per-user requests / minute</span>
                <Input type="number" min={1} value={form.perUserRequestsPerMinute} onChange={event => setForm({ ...form, perUserRequestsPerMinute: Number(event.target.value) })} />
              </label>
              <label className="space-y-1 text-xs text-[#b7b8c7]">
                <span>Per-user max concurrent</span>
                <Input type="number" min={1} value={form.perUserMaxConcurrent} onChange={event => setForm({ ...form, perUserMaxConcurrent: Number(event.target.value) })} />
              </label>
              <label className="space-y-1 text-xs text-[#b7b8c7]">
                <span>Queue max size</span>
                <Input type="number" min={0} value={form.queueMaxSize} onChange={event => setForm({ ...form, queueMaxSize: Number(event.target.value) })} />
              </label>
              <label className="space-y-1 text-xs text-[#b7b8c7]">
                <span>Queue max wait (ms)</span>
                <Input type="number" min={0} value={form.queueMaxWaitMs} onChange={event => setForm({ ...form, queueMaxWaitMs: Number(event.target.value) })} />
              </label>
              <label className="space-y-1 text-xs text-[#b7b8c7] md:col-span-2 xl:col-span-3">
                <span>Notes</span>
                <Input value={form.notes} onChange={event => setForm({ ...form, notes: event.target.value })} placeholder="Internal notes" />
              </label>
            </div>

            <div className="mt-5">
              <p className="text-xs font-semibold text-[#dedfe7]">Allowed models</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {models.map(model => {
                  const active = form.allowedModels.includes(model.modelId);
                  return (
                    <button
                      key={model.modelId}
                      type="button"
                      onClick={() => toggleModel(model.modelId)}
                      className={`rounded-lg border px-2.5 py-1.5 text-[11px] transition ${
                        active
                          ? "border-[#c9ff73]/50 bg-[#c9ff73]/10 text-[#d9ff9e]"
                          : "border-white/10 bg-black/20 text-[#9c9daf] hover:border-white/25"
                      }`}
                    >
                      {model.displayName} <span className="font-mono text-[9px] opacity-60">{model.modelId}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="mt-5 rounded-xl border border-white/8 bg-black/20 p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-semibold text-white">End-user signature</p>
                  <p className="mt-1 text-[11px] leading-5 text-[#9495a7]">
                    When enabled, the partner must send x-partner-timestamp and x-partner-signature = HMAC-SHA256(secret, timestamp + "." + end-user-id). Timestamp must be within 5 minutes.
                  </p>
                  <p className="mt-1 text-[11px] text-[#b7b8c7]">
                    Status: <span className={selected.requireSignature ? "text-emerald-300" : "text-[#9495a7]"}>{selected.requireSignature ? "required" : "off"}</span>
                    {" · "}secret: {selected.hasSigningSecret ? "saved" : "not set"}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      if (selected.hasSigningSecret && !confirm("Replace the current signing secret? Requests using the old secret will fail until the partner updates.")) return;
                      generateSignatureMutation.mutate({ partnerId: selected.id });
                    }}
                    disabled={generateSignatureMutation.isPending}
                    className="border-white/15 text-xs"
                  >
                    {selected.hasSigningSecret ? "Rotate signing secret" : "Generate signing secret"}
                  </Button>
                  {selected.requireSignature && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => disableSignatureMutation.mutate({ partnerId: selected.id })}
                      disabled={disableSignatureMutation.isPending}
                      className="border-rose-400/20 text-xs text-rose-300 hover:bg-rose-500/10"
                    >
                      Turn off signature
                    </Button>
                  )}
                </div>
              </div>
            </div>

            <div className="mt-5 flex justify-end">
              <Button onClick={save} disabled={updateMutation.isPending}>
                <ShieldCheck size={14} className="mr-1" /> {updateMutation.isPending ? "Saving…" : "Save partner settings"}
              </Button>
            </div>
          </section>

          <section className="dashboard-card">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-sm font-bold text-white">Partner API keys</p>
                <p className="mt-1 text-xs text-[#9495a7]">
                  The partner sends this key as Bearer token and sends each end user in <code>x-partner-user-id</code>.
                  Each key chooses its own billing source: create one PAYG key and one Token Plan key to use both balances.
                </p>
              </div>
            </div>

            <div className="mt-4 flex flex-wrap gap-2">
              <Input value={keyLabel} onChange={event => setKeyLabel(event.target.value)} placeholder="Key label" className="max-w-xs" />
              <select
                value={keyBillingGroup}
                onChange={event => setKeyBillingGroup(event.target.value as "payg" | "token_plan")}
                className="h-9 rounded-md border border-white/10 bg-black/40 px-2 text-xs text-white"
                aria-label="Partner key billing source"
              >
                <option value="payg">PAYG balance</option>
                <option value="token_plan">Token Plan (coding tokens)</option>
              </select>
              <Button
                onClick={() => createKeyMutation.mutate({ partnerId: selected.id, label: keyLabel.trim() || "Partner key", billingKeyGroup: keyBillingGroup })}
                disabled={createKeyMutation.isPending}
              >
                <KeyRound size={14} className="mr-1" /> Create key
              </Button>
            </div>


            <div className="mt-4 overflow-x-auto rounded-xl border border-white/8">
              <table className="w-full text-left text-xs">
                <thead className="bg-white/[0.03] text-[10px] uppercase tracking-wide text-[#858697]">
                  <tr>
                    <th className="px-3 py-2">Label</th>
                    <th className="px-3 py-2">Billing</th>
                    <th className="px-3 py-2">Prefix</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2">Last used</th>
                    <th className="px-3 py-2">Created</th>
                    <th className="px-3 py-2"></th>
                  </tr>
                </thead>
                <tbody>
                  {keys.map(key => (
                    <tr key={key.id} className="border-t border-white/5">
                      <td className="px-3 py-2 text-white">{key.label}</td>
                      <td className="px-3 py-2">
                        <Badge className={key.billingKeyGroup === "payg" ? "border-0 bg-sky-500/15 text-sky-300" : "border-0 bg-violet-500/15 text-violet-300"}>
                          {key.billingKeyGroup === "payg" ? "PAYG" : "Token Plan"}
                          {!key.billingKeyGroupOverride ? " · default" : ""}
                        </Badge>
                      </td>
                      <td className="px-3 py-2 font-mono text-[11px] text-[#b7b8c7]">{key.keyPrefix}</td>
                      <td className="px-3 py-2">
                        <Badge className={key.status === "active" ? "border-0 bg-emerald-500/15 text-emerald-300" : "border-0 bg-rose-500/15 text-rose-300"}>
                          {key.status}
                        </Badge>
                      </td>
                      <td className="px-3 py-2 text-[#858697]">{key.lastUsedAt ? new Date(key.lastUsedAt).toLocaleString() : "never"}</td>
                      <td className="px-3 py-2 text-[#858697]">{new Date(key.createdAt).toLocaleString()}</td>
                      <td className="px-3 py-2 text-right">
                        {key.status === "active" && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              if (confirm(`Revoke key "${key.label}"? Partner requests using it will fail.`)) {
                                revokeKeyMutation.mutate({ partnerId: selected.id, keyId: key.id });
                              }
                            }}
                            className="border-rose-400/20 text-rose-300 hover:bg-rose-500/10"
                          >
                            <Trash2 size={12} />
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                  {keys.length === 0 && (
                    <tr><td colSpan={7} className="px-3 py-6 text-center text-[#858697]">No partner API keys yet.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>

          <section className="dashboard-card">
            <p className="text-sm font-bold text-white">Partner usage — last 30 days</p>
            {usage ? (
              <>
                <div className="mt-4 grid gap-3 sm:grid-cols-4">
                  <div className="rounded-xl border border-white/8 bg-black/20 p-3">
                    <p className="text-[10px] uppercase tracking-wide text-[#858697]">Requests</p>
                    <p className="mt-1 font-mono text-lg font-bold text-white">{usage.totals.requests.toLocaleString()}</p>
                  </div>
                  <div className="rounded-xl border border-white/8 bg-black/20 p-3">
                    <p className="text-[10px] uppercase tracking-wide text-[#858697]">Tokens</p>
                    <p className="mt-1 font-mono text-lg font-bold text-white">{Number(usage.totals.totalTokens).toLocaleString()}</p>
                  </div>
                  <div className="rounded-xl border border-white/8 bg-black/20 p-3">
                    <p className="text-[10px] uppercase tracking-wide text-[#858697]">Charge (USD)</p>
                    <p className="mt-1 font-mono text-lg font-bold text-white">${(Number(usage.totals.chargeNanos) / 1e9).toFixed(4)}</p>
                  </div>
                  <div className="rounded-xl border border-white/8 bg-black/20 p-3">
                    <p className="text-[10px] uppercase tracking-wide text-[#858697]">Provider errors</p>
                    <p className="mt-1 font-mono text-lg font-bold text-white">{usage.totals.errors.toLocaleString()}</p>
                  </div>
                </div>
                <div className="mt-4 overflow-x-auto rounded-xl border border-white/8">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-white/[0.03] text-[10px] uppercase tracking-wide text-[#858697]">
                      <tr>
                        <th className="px-3 py-2">End user</th>
                        <th className="px-3 py-2">Requests</th>
                        <th className="px-3 py-2">Tokens</th>
                        <th className="px-3 py-2">Charge</th>
                      </tr>
                    </thead>
                    <tbody>
                      {usage.topUsers.map((user: any) => (
                        <tr key={user.endUserId} className="border-t border-white/5">
                          <td className="px-3 py-2 font-mono text-[11px] text-white">{user.endUserId}</td>
                          <td className="px-3 py-2 text-[#c4c5d3]">{Number(user.requests).toLocaleString()}</td>
                          <td className="px-3 py-2 text-[#c4c5d3]">{Number(user.totalTokens).toLocaleString()}</td>
                          <td className="px-3 py-2 text-[#c4c5d3]">${(Number(user.chargeNanos) / 1e9).toFixed(4)}</td>
                        </tr>
                      ))}
                      {usage.topUsers.length === 0 && (
                        <tr><td colSpan={4} className="px-3 py-6 text-center text-[#858697]">No partner requests recorded yet.</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <p className="mt-3 text-xs text-[#858697]">Loading usage…</p>
            )}
          </section>
        </>
      )}

      {createdSigningSecret && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4" role="dialog" aria-modal="true" aria-label="Partner signing secret">
          <div className="w-full max-w-xl rounded-2xl border border-[#c9ff73]/35 bg-[#10120f] p-5 shadow-2xl">
            <p className="text-base font-bold text-white">Partner signing secret</p>
            <p className="mt-1 text-xs leading-5 text-[#b7b8c7]">
              This secret is shown only once. Send it to the partner securely. This dialog stays open until you confirm you copied it.
            </p>
            <textarea
              readOnly
              value={createdSigningSecret.secret}
              onFocus={event => event.currentTarget.select()}
              className="mt-4 h-20 w-full resize-none break-all rounded-lg border border-white/10 bg-black/60 p-2 font-mono text-[11px] text-white outline-none"
            />
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
              <Button size="sm" variant="outline" onClick={() => void copySigningSecret()} className="border-[#c9ff73]/40 text-[#d9ff9e] hover:bg-[#c9ff73]/10">
                Copy secret
              </Button>
              <Button size="sm" onClick={() => setCreatedSigningSecret(null)} disabled={!createdSigningSecret.copied} title={createdSigningSecret.copied ? "Close this dialog" : "Copy the secret first"}>
                I copied it — close
              </Button>
            </div>
          </div>
        </div>
      )}

      {createdKey && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4" role="dialog" aria-modal="true" aria-label="Partner API key created">
          <div className="w-full max-w-xl rounded-2xl border border-[#c9ff73]/35 bg-[#10120f] p-5 shadow-2xl">
            <p className="text-base font-bold text-white">Partner API key created</p>
            <p className="mt-1 text-xs leading-5 text-[#b7b8c7]">
              This key is shown only once. Copy it and keep it safe. This dialog stays open until you confirm you copied it.
            </p>
            <div className="mt-4 rounded-xl border border-white/10 bg-black/50 p-3">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-[#858697]">
                {createdKey.label} · {createdKey.billingKeyGroup === "payg" ? "PAYG" : "Token Plan"}
              </p>
              <textarea
                readOnly
                value={createdKey.key}
                onFocus={event => event.currentTarget.select()}
                className="mt-2 h-20 w-full resize-none break-all rounded-lg border border-white/10 bg-black/60 p-2 font-mono text-[11px] text-white outline-none"
              />
            </div>
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
              <Button size="sm" variant="outline" onClick={() => void copyCreatedKey()} className="border-[#c9ff73]/40 text-[#d9ff9e] hover:bg-[#c9ff73]/10">
                Copy key
              </Button>
              <Button size="sm" onClick={() => setCreatedKey(null)} disabled={!createdKey.copied} title={createdKey.copied ? "Close this dialog" : "Copy the key first"}>
                I copied it — close
              </Button>
            </div>
            {!createdKey.copied && (
              <p className="mt-2 text-right text-[10px] text-[#858697]">Click “Copy key” first. You can also select the key text manually.</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
