import React from "react";
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  Boxes,
  ChartNoAxesCombined,
  CheckCircle2,
  Code2,
  CreditCard,
  Gift,
  KeyRound,
  LayoutDashboard,
  Settings2,
  ShieldCheck,
  Snowflake,
  Terminal,
  Trophy,
  UserRound,
  ArrowLeftRight,
  Zap,
} from "lucide-react";
import { WinterBalanceCard } from "@/components/dashboard/WinterBalanceCard";
import type { WinterRimeDailyPoint } from "@/components/dashboard/WinterRimeCard";
import "./winter-preview.css";

const MOCK_DAILY: WinterRimeDailyPoint[] = [
  { day: "2026-12-09", tokens: 384_200, requests: 48 },
  { day: "2026-12-10", tokens: 452_800, requests: 56 },
  { day: "2026-12-11", tokens: 418_400, requests: 51 },
  { day: "2026-12-12", tokens: 615_600, requests: 78 },
  { day: "2026-12-13", tokens: 702_300, requests: 92 },
  { day: "2026-12-14", tokens: 668_900, requests: 84 },
  { day: "2026-12-15", tokens: 744_100, requests: 108 },
  { day: "2026-12-16", tokens: 812_500, requests: 121 },
  { day: "2026-12-17", tokens: 698_200, requests: 97 },
  { day: "2026-12-18", tokens: 885_400, requests: 133 },
  { day: "2026-12-19", tokens: 921_800, requests: 142 },
  { day: "2026-12-20", tokens: 856_300, requests: 128 },
  { day: "2026-12-21", tokens: 948_700, requests: 146 },
  { day: "2026-12-22", tokens: 1_019_900, requests: 158 },
];

const NAV = [
  { icon: LayoutDashboard, label: "Overview", active: true },
  { icon: Trophy, label: "Events" },
  { icon: Terminal, label: "Playground" },
  { icon: Boxes, label: "Models" },
  { icon: CreditCard, label: "Pricing" },
  { icon: KeyRound, label: "API keys" },
  { icon: Gift, label: "Referrals" },
  { icon: ChartNoAxesCombined, label: "Usage logs" },
  { icon: ArrowLeftRight, label: "Transactions" },
  { icon: UserRound, label: "Profile" },
  { icon: Settings2, label: "Settings" },
];

export default function WinterPreview() {
  return (
    <div className="winter-preview">
      <aside className="winter-preview__sidebar">
        <div className="winter-preview__brand">
          <div className="winter-preview__brand-mark">
            <Activity size={17} />
          </div>
          <div>
            <strong>Qronos <span>AI</span></strong>
            <small>LLM Gateway</small>
          </div>
        </div>
        <nav className="winter-preview__nav">
          {NAV.map(item => (
            <div key={item.label} className={`winter-preview__nav-item ${item.active ? "is-active" : ""}`}>
              <item.icon size={15} />
              <span>{item.label}</span>
            </div>
          ))}
        </nav>
        <div className="winter-preview__sidebar-note">
          <span>Local preview</span>
          <p>Winter dashboard cards · not pushed</p>
        </div>
      </aside>

      <main className="winter-preview__main">
        <header className="winter-preview__topbar">
          <div>
            <span className="winter-preview__crumb">Dashboard</span>
            <span className="winter-preview__slash">/</span>
            <span>Overview</span>
          </div>
          <span className="winter-preview__local-pill">Local design preview · not pushed</span>
        </header>

        <div className="winter-preview__content">
          <div className="winter-preview__intro">
            <div>
              <p className="winter-preview__kicker">Developer workspace · winter edition</p>
              <h1>Winter dashboard cards</h1>
              <p className="winter-preview__sub">
                The Rime frost design is now applied to the real Qronos Overview cards: the welcome header,
                Token Plan quota, PAYG wallet, gateway telemetry, and usage surfaces.
                Move your pointer over a balance card to melt the frost; move away and it slowly refreezes.
              </p>
            </div>
            <div className="winter-preview__hint">
              <span className="winter-preview__hint-dot" />
              Interactive WebGL frost
            </div>
          </div>

          <div className="winter-hero winter-preview__mock-hero">
            <div className="winter-preview__mock-hero-content">
              <div className="winter-preview__mock-badges">
                <span className="winter-hero__badge">
                  <Snowflake size={11} />
                  Winter edition
                </span>
                <span className="winter-preview__mock-pill">Gateway operational</span>
                <span className="winter-preview__mock-pill">Zero artificial rate limits</span>
              </div>
              <h2>Welcome back, Developer <span>/</span> <em>Developer Workspace</em></h2>
              <p>Direct high-concurrency model routing mesh with live winter glass surfaces.</p>
            </div>
          </div>

          <section className="winter-portfolio-shell rounded-3xl border p-5 sm:p-7 shadow-2xl relative overflow-hidden mb-6 mt-0">
            <div className="relative z-10 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-6 border-b border-white/[0.08]">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="relative flex h-2 w-2">
                    <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
                  </span>
                  <p className="text-[10px] font-bold uppercase tracking-[.18em] font-mono text-zinc-400">
                    Compute &amp; Balance Portfolio
                  </p>
                  <span className="winter-pill">Winter edition</span>
                </div>
                <h2 className="mt-1 text-xl sm:text-2xl font-extrabold text-white tracking-tight">Active Available Quotas</h2>
                <p className="mt-1 text-xs text-zinc-400">Move your pointer over a card to melt the frost; move away and it slowly refreezes.</p>
              </div>
              <button type="button" className="winter-preview__mock-cta">
                <span>Add Balance &amp; Plans</span>
                <ArrowUpRight size={13} />
              </button>
            </div>

            <div className="relative z-10 mt-6 grid grid-cols-1 lg:grid-cols-2 gap-4">
              <WinterBalanceCard
                eyebrow="Token Plan Quota"
                edition="10M / $1"
                metric="29.99M"
                unit="Tokens Quota"
                condition="Dedicated token pool"
                metaLines={[
                  { icon: <Code2 size={15} />, text: "Opus 5 & GLM 5.3 quota" },
                  { icon: <Zap size={15} />, text: "Auto-deducted on requests" },
                ]}
                chartLabel="Token flow · last 14 days"
                daily={MOCK_DAILY}
                chartField="tokens"
                alertTitle="Frost-free coding pool"
                alertSub="High-throughput tokens for Cursor, Claude Code, and agent workloads."
                actions={
                  <a href="#" className="winter-rime__action-link" onClick={event => event.preventDefault()}>
                    <span>Get Tokens</span>
                    <ArrowRight size={11} />
                  </a>
                }
              />

              <WinterBalanceCard
                eyebrow="PAYG Compute Wallet"
                edition="Zero markup"
                metric="$18.42"
                unit="USD"
                condition="On-demand compute"
                metaLines={[
                  { icon: <Zap size={15} />, text: "Official provider settlement" },
                  { icon: <ShieldCheck size={15} />, text: "UPI & Solana rails online" },
                ]}
                chartLabel="Request flow · last 14 days"
                daily={MOCK_DAILY}
                chartField="requests"
                alertTitle="Warm standby for every call"
                alertSub="PAYG on-demand settlement with zero platform markup."
                actions={
                  <>
                    <span className="winter-rime__claimed">
                      <CheckCircle2 size={12} className="text-emerald-400" />
                      Reward claimed
                    </span>
                    <a href="#" className="winter-rime__action-link" onClick={event => event.preventDefault()}>
                      <span>Top Up Balance</span>
                      <ArrowRight size={11} />
                    </a>
                  </>
                }
              />
            </div>

            <div className="relative z-10 mt-5 pt-4 border-t border-white/[0.08] flex flex-col sm:flex-row items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2 text-zinc-400">
                <ShieldCheck size={14} className="text-zinc-300" />
                <span>Real-time multi-rail settlements via UPI &amp; Solana with zero transaction fees.</span>
              </div>
              <span className="inline-flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-[#cfeaff]/80">
                <Snowflake size={12} />
                Redis shared limits active
              </span>
            </div>
          </section>

          <div className="winter-preview__context-grid">
            <div className="winter-preview__context-card winter-surface-card">
              <div className="winter-preview__context-head">
                <span>Overview hero</span>
                <span className="winter-preview__chip">Updated</span>
              </div>
              <p>Snowy twilight photo, icy border glow, winter edition pill, same welcome and action buttons.</p>
            </div>
            <div className="winter-preview__context-card winter-surface-card">
              <div className="winter-preview__context-head">
                <span>Telemetry cards</span>
                <span className="winter-preview__chip">Updated</span>
              </div>
              <p>Gateway Telemetry, Global Mesh Volume, Integration Desk, Usage chart, and Launchpad now use cold glass surfaces.</p>
            </div>
            <div className="winter-preview__context-card winter-surface-card">
              <div className="winter-preview__context-head">
                <span>Frost layer</span>
                <span className="winter-preview__chip">Interactive</span>
              </div>
              <p>Each balance card has its own frost canvas: pointer melts it, leaving refreezes it, and Replay frost restarts the demo.</p>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
