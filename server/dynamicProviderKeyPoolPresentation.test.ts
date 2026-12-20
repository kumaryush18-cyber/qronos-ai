import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const projectRoot = path.resolve(import.meta.dirname, "..");
const read = (relativePath: string) => readFileSync(path.join(projectRoot, relativePath), "utf8");

const adminDashboardSource = read("client/src/pages/AdminDashboard.tsx");
const qwenSource = read("client/src/pages/Qwen38MaxProviderSettings.tsx");
const dynamicKeyPoolSource = read("client/src/components/admin/providers/DynamicProviderKeyPool.tsx");
const providersSectionSource = read("client/src/components/admin/providers/ProvidersSection.tsx");
const selectorSource = read("client/src/components/admin/providers/ManagedProviderSelector.tsx");
const failureHistorySource = read("client/src/components/admin/diagnostics/FailureHistory.tsx");
const accountsSource = read("client/src/components/admin/accounts/AccountsSection.tsx");
const typesSource = read("client/src/components/admin/types.ts");

describe("dynamic managed provider API-key pool controls", () => {
  it("provides masked add and remove controls for the current managed provider pools", () => {
    expect(dynamicKeyPoolSource).toContain("export function DynamicProviderKeyPool");
    expect(providersSectionSource).toContain("export function ManagedProviderSettingsPanel");
    expect(providersSectionSource).toContain("export function ClaudeOpus5ProviderBalancerPanel");
    expect(providersSectionSource).toContain("Add provider");
    expect(providersSectionSource).toContain("Save load balancer");
    expect(providersSectionSource).toContain("excluded from new calls and failover");
    expect(providersSectionSource).toContain("enabled: provider.enabled");
    expect(providersSectionSource).toContain("enabled: true, baseUrl");
    expect(providersSectionSource).toContain('providerName="Claude Fable 5.1"');
    expect(providersSectionSource).toContain('providerName="GLM 5.3"');
    expect(providersSectionSource).toContain('providerName="DeepSeek V4 Pro"');
    expect(providersSectionSource).toContain('providerName="Qwen 3.8 Max"');
    expect(providersSectionSource).toContain('providerName="GPT-6 Astra"');
    expect(providersSectionSource).toContain('providerName="Kimi K3"');
    expect(providersSectionSource).toContain("onRemove={(index) =>");
    expect(providersSectionSource).toContain("removeSlots: draft.removedSlots");
    expect(providersSectionSource).toContain("apiKeyEnabled: keyStates.map");
  });

  it("provides protected per-key enablement controls that keep disabled credentials out of routing", () => {
    expect(dynamicKeyPoolSource).toContain("Turn off a key to preserve it securely while excluding it from new calls and failover");
    expect(dynamicKeyPoolSource).toContain("enabledStates");
    expect(dynamicKeyPoolSource).toContain("qronos-key-routing-state");
    expect(providersSectionSource).toContain("apiKeyEnabled: keyStates.map");
    expect(providersSectionSource).toContain("apiKeyEnabled: item.apiKeyMasks.map");
  });

  it("uses a tabbed one-model-at-a-time selector instead of rendering the legacy paired panels", () => {
    expect(selectorSource).toContain('useState<ManagedProviderTabId>("opus")');
    expect(selectorSource).toContain('activeTab === "deepseek-v4-pro"');
    expect(selectorSource).toContain('activeTab === "glm"');
    expect(selectorSource).toContain('activeTab === "qwen38max"');
    expect(selectorSource).toContain('activeTab === "gpt6astra"');
    expect(selectorSource).toContain('activeTab === "kimi"');
    expect(selectorSource).toContain('ClaudeFable5ProviderBalancerPanel metrics={metricFor("claude-fable-5.1")}');
    expect(selectorSource).toContain('Qwen38MaxProviderBalancerPanel metrics={metricFor("qwen3.8-max")}');
    expect(selectorSource).toContain('DeepseekV4ProProviderBalancerPanel metrics={metricFor("deepseek-v4-pro")}');
    expect(selectorSource).toContain("AllProviderKeyMetricsOverviewPanel");
  });

  it("shows only masked, model-specific per-key request and health metrics in the selected panel", () => {
    expect(dynamicKeyPoolSource).toContain("export function ManagedProviderKeyMetrics");
    expect(dynamicKeyPoolSource).toContain("Provider & key metrics");
    expect(dynamicKeyPoolSource).toContain("Per-key request & health");
    expect(dynamicKeyPoolSource).toContain("Raw API keys never leave the server");
    expect(dynamicKeyPoolSource).toContain("{masks[index]?.activeRequests ?? 0}/{capacity} active");
    expect(dynamicKeyPoolSource).toContain("{masks[index]?.remainingRequests ?? capacity} left");
    expect(qwenSource).toContain('item.modelId === "qwen3.8-max"');
    expect(selectorSource).toContain('metricFor("claude-opus-5")');
    expect(selectorSource).toContain('metricFor("glm-5.3")');
    expect(selectorSource).toContain('metricFor("kimi-k3")');
  });

  it("keeps equal-share provider-group controls and administrator-only failure history for the managed models", () => {
    expect(providersSectionSource).toContain("export function ClaudeFable5ProviderBalancerPanel");
    expect(providersSectionSource).toContain("export function Sonnet46ProviderBalancerPanel");
    expect(providersSectionSource).toContain("export function Qwen38MaxProviderBalancerPanel");
    expect(providersSectionSource).toContain("export function Gpt6AstraProviderBalancerPanel");
    expect(providersSectionSource).toContain("export function KimiK3ProviderBalancerPanel");
    expect(providersSectionSource).toContain("export function DeepseekV4ProProviderBalancerPanel");
    expect(providersSectionSource).toContain("Every new request rotates evenly across enabled provider groups");
    expect(failureHistorySource).toContain("Caller-visible Qronos AI message");
    expect(failureHistorySource).toContain("Credential-redacted upstream diagnostic");
    expect(failureHistorySource).toContain("Occurred:");
    expect(failureHistorySource).toContain('title="Claude Fable 5.1"');
    expect(failureHistorySource).toContain('model === "glm-5.3"');
    expect(failureHistorySource).toContain('model === "qwen3.8-max"');
    expect(providersSectionSource).toContain('<ManagedModelFailureHistory model="deepseek-v4-pro" title="DeepSeek V4 Pro" />');
  });

  it("adds Qwen 3.8 Max as a protected equal-share provider editor with administrator-only history", () => {
    expect(qwenSource).toContain("Administrator access required");
    expect(qwenSource).toContain("Back to provider settings");
    expect(qwenSource).toContain("Qwen38MaxProviderBalancerPanel");
    expect(providersSectionSource).toContain('providerName="Qwen 3.8 Max"');
    expect(failureHistorySource).toContain('model === "qwen3.8-max"');
  });

  it("uses named keyboard-accessible provider tabs instead of requiring long vertical group scrolling", () => {
    expect(providersSectionSource).toContain('role="tablist"');
    expect(providersSectionSource).toContain('role="tab"');
    expect(providersSectionSource).toContain('role="tabpanel"');
    expect(providersSectionSource).toContain("onKeyDown");
  });

  it("adds an administrator-only Qwen model pool to Claude Opus with editable quotas and live retirement progress", () => {
    expect(providersSectionSource).toContain("export function ClaudeOpus5ModelPoolPanel");
    expect(providersSectionSource).toContain("Claude Opus 5 · ${label} model-pool provider");
    expect(providersSectionSource).toContain("Rotating model IDs");
    expect(providersSectionSource).toContain("Retired at quota");
    expect(providersSectionSource).toContain("Save ${label} model pool");
    expect(providersSectionSource).toContain("Two active server-side API keys are required");
    expect(providersSectionSource).toContain("are never returned by Playground, OpenAI-compatible, or Anthropic-compatible responses");
    expect(providersSectionSource).toContain("return [...mergedSaved, ...unsavedDrafts]");
    expect(providersSectionSource).toContain("Add model ID");
    expect(providersSectionSource).toContain("Maximum output tokens");
    expect(providersSectionSource).toContain("Current saved limit:");
    expect(providersSectionSource).toContain('id="opus-qwen-max-output-tokens"');
    expect(providersSectionSource).toContain("Maximum permitted value: 32,768");
  });

  it("preserves intentional Qwen model deletions through live settings refreshes", () => {
    expect(providersSectionSource).toContain("const [removedModelIds, setRemovedModelIds] = useState<string[]>([]);");
    expect(providersSectionSource).toContain("const removedIds = new Set(removedModelIds);");
    expect(providersSectionSource).toContain("const unsavedDrafts = previous.filter(");
    expect(providersSectionSource).toContain("return [...mergedSaved, ...unsavedDrafts];");
  });

  it("routes saved Qwen trash actions through direct durable-deletion mutations", () => {
    expect(providersSectionSource).toContain("trpc.admin.deleteClaudeOpus5QwenModel.useMutation");
    expect(providersSectionSource).toContain("trpc.admin.deleteClaudeOpus5QwenApiKey.useMutation");
    expect(providersSectionSource).toContain("Qwen model ID permanently deleted");
    expect(providersSectionSource).toContain("Qwen API key permanently deleted");
    expect(dynamicKeyPoolSource).toContain('providerName === "Claude Opus Qwen" ? Math.max(2, minKeys) : minKeys');
    expect(providersSectionSource).toContain("deleteSavedModel.mutate({ providerId: provider.id, modelEntryId: id })");
    expect(providersSectionSource).toContain("deleteSavedApiKey.mutate({ providerId: provider.id, slot })");
  });

  it("keeps a locally deleted provider key removed after the successful save response", () => {
    expect(providersSectionSource).toContain("removedSlots.includes(removedSlot)");
    expect(providersSectionSource).toContain("removeSlots: draft.removedSlots");
  });

  it("provides a Bailu-only administrator-managed Webshare direct-proxy pool without browser-visible credentials", () => {
    expect(providersSectionSource).toContain("export function BailuWebshareProxyPoolPanel");
    expect(providersSectionSource).toContain("Add Bailu Direct proxy by URL");
    expect(providersSectionSource).toContain("Complete Direct proxy URL");
    expect(providersSectionSource).toContain("Parse & add proxy");
    expect(providersSectionSource).toContain("proxyUrl: directProxyUrl");
    expect(providersSectionSource).toContain("Bailu Webshare egress pool");
    expect(providersSectionSource).toContain("trpc.admin.bailuWebshareProxyPoolSettings.useQuery");
    expect(providersSectionSource).toContain("updateBailuWebshareProxyPoolSettings.useMutation");
  });

  it("separates every managed model’s error history into configured provider-name tabs and exposes diagnostics only to administrators", () => {
    expect(failureHistorySource).toContain("export function ProviderScopedFailureHistory");
    expect(failureHistorySource).toContain('role="tablist"');
    expect(failureHistorySource).toContain("export function BaiDiagnosticViewer");
    expect(failureHistorySource).toContain("b.ai diagnostic viewer");
  });

  it("shows live, protected per-key active and remaining request capacity without rendering any lease identifiers", () => {
    expect(typesSource).toContain("activeRequests?: number;");
    expect(typesSource).toContain("remainingRequests?: number;");
    expect(dynamicKeyPoolSource).toContain("{masks[index]?.activeRequests ?? 0}/{capacity} active");
    expect(dynamicKeyPoolSource).toContain("{masks[index]?.remainingRequests ?? capacity} left");
    expect(dynamicKeyPoolSource).not.toContain("leaseId");
    expect(providersSectionSource).not.toContain("leaseId");
  });

  it("shows each protected account’s referral count and supports most-referrals sorting", () => {
    expect(accountsSource).toContain("Referrals made");
    expect(accountsSource).toContain("account.referralCount.toLocaleString()");
    expect(accountsSource).toContain('value="mostReferrals">Most referrals made</option>');
  });

  it("keeps the admin dashboard shell wired to the current provider selector and failure diagnostics", () => {
    expect(adminDashboardSource).toContain("ManagedProviderSelector");
    expect(adminDashboardSource).toContain("ProvidersSection");
  });
});
