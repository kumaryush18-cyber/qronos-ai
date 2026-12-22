import React, { useEffect, useMemo, useRef, useState } from "react";
import { RotateCcw, Snowflake } from "lucide-react";
import {
  buildWinterChartGeometry,
  setupRimeFrostEngine,
  type WinterRimeDailyPoint,
} from "./WinterRimeCard";
import "./winter-balance-card.css";

type WinterBalanceCardProps = {
  eyebrow: string;
  edition: string;
  metric: string;
  unit: string;
  condition: string;
  metaLines: Array<{ icon: React.ReactNode; text: React.ReactNode }>;
  chartLabel: string;
  daily: WinterRimeDailyPoint[];
  chartField?: "tokens" | "requests";
  alertTitle: React.ReactNode;
  alertSub: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
};

export function WinterBalanceCard({
  eyebrow,
  edition,
  metric,
  unit,
  condition,
  metaLines,
  chartLabel,
  daily,
  chartField = "tokens",
  alertTitle,
  alertSub,
  actions,
  className = "",
}: WinterBalanceCardProps) {
  const glassRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cursorRef = useRef<HTMLDivElement>(null);
  const [replay, setReplay] = useState<(() => void) | null>(null);

  const geometry = useMemo(() => buildWinterChartGeometry(daily, chartField), [daily, chartField]);
  const xLabels = useMemo(() => {
    const points = daily.slice(-14);
    if (points.length < 2) return ["14d", "10d", "5d", "Now"];
    const pick = (ratio: number) => points[Math.min(points.length - 1, Math.max(0, Math.round((points.length - 1) * ratio)))]!.day.slice(5);
    return [pick(0), pick(0.33), pick(0.66), "Now"];
  }, [daily]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const glass = glassRef.current;
    if (!canvas || !glass) return;
    const cleanup = setupRimeFrostEngine(canvas, glass, cursorRef.current, fn => setReplay(() => fn));
    return typeof cleanup === "function" ? cleanup : undefined;
  }, []);

  return (
    <section className={`winter-rime winter-rime--balance ${className}`} aria-label={`${eyebrow} winter glass card`}>
      <div className="winter-rime__scene" aria-hidden="true" />
      <div className="winter-rime__vignette" aria-hidden="true" />
      <div className="winter-rime__glass" ref={glassRef}>
        <div className="winter-rime__glass-tint" aria-hidden="true" />
        <canvas ref={canvasRef} className="winter-rime__canvas" aria-hidden="true" />
        <div className="winter-rime__demo-cursor" ref={cursorRef} aria-hidden="true">
          <svg viewBox="0 0 22 28" width="16" height="20">
            <path
              d="M2.3 2.2 2.3 22.1 7.9 17.3 11.7 25.9 15.1 24.3 11.3 15.9 18.4 15.5 Z"
              fill="#ffffff"
              stroke="#111111"
              strokeWidth="1.3"
              strokeLinejoin="round"
            />
          </svg>
        </div>

        <div className="winter-rime__content">
          <div className="winter-rime__top">
            <div className="winter-rime__kicker">
              <span className="winter-rime__kicker-dot" />
              {eyebrow}
              <span className="winter-rime__edition">{edition}</span>
            </div>
            <button
              type="button"
              className="winter-rime__replay"
              onPointerDown={event => event.stopPropagation()}
              onPointerMove={event => event.stopPropagation()}
              onClick={event => {
                event.stopPropagation();
                replay?.();
              }}
            >
              <RotateCcw size={11} />
              Replay frost
            </button>
          </div>

          <div className="winter-rime__body">
            <div className="winter-rime__head">
              <div className="winter-rime__metric-row">
                <div className="winter-rime__metric">{metric}</div>
                <div className="winter-rime__metric-unit">
                  <span>{unit}</span>
                  <small>winter balance</small>
                </div>
              </div>
              <div className="winter-rime__condition">{condition}</div>

              <div className="winter-rime__meta-lines">
                {metaLines.map((line, index) => (
                  <div className="winter-rime__meta-line" key={index}>
                    {line.icon}
                    <span>{line.text}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="winter-rime__chart-block">
              <div className="winter-rime__chart-label">{chartLabel}</div>
              <div className="winter-rime__chart-wrap">
                <svg className="winter-rime__chart" viewBox="0 0 468 108" preserveAspectRatio="none" aria-hidden="true">
                  <defs>
                    <linearGradient id={`winterBalanceArea-${eyebrow.replace(/\W+/g, "")}`} x1="0" y1="0" x2="1" y2="0">
                      <stop offset="0" stopColor="#b8c9d8" stopOpacity="0.34" />
                      <stop offset="0.6" stopColor="#b8c9d8" stopOpacity="0.2" />
                      <stop offset="1" stopColor="#b8c9d8" stopOpacity="0.02" />
                    </linearGradient>
                    <linearGradient id={`winterBalanceLine-${eyebrow.replace(/\W+/g, "")}`} x1="0" y1="0" x2="1" y2="0">
                      <stop offset="0" stopColor="#cfdce8" stopOpacity="0.82" />
                      <stop offset="1" stopColor="#f2f8ff" stopOpacity="0.98" />
                    </linearGradient>
                    <radialGradient id={`winterBalanceGlow-${eyebrow.replace(/\W+/g, "")}`} cx="50%" cy="50%" r="50%">
                      <stop offset="0" stopColor="#cfeaff" stopOpacity="0.55" />
                      <stop offset="0.55" stopColor="#9dd4ff" stopOpacity="0.22" />
                      <stop offset="1" stopColor="#9dd4ff" stopOpacity="0" />
                    </radialGradient>
                  </defs>
                  <line x1="0" y1="30" x2="468" y2="30" stroke="#b6c7d6" strokeOpacity="0.28" strokeWidth="1" strokeDasharray="4 5" />
                  <path d={geometry.area} fill={`url(#winterBalanceArea-${eyebrow.replace(/\W+/g, "")})`} opacity="0.5" />
                  <path d={geometry.line} fill="none" stroke={`url(#winterBalanceLine-${eyebrow.replace(/\W+/g, "")})`} strokeWidth="2.1" strokeLinecap="round" />
                  <line x1={geometry.last.x} y1="10" x2={geometry.last.x} y2="92" stroke="#c6e2f8" strokeOpacity="0.22" strokeWidth="1" />
                  <circle cx={geometry.last.x} cy={geometry.last.y} r="16" fill={`url(#winterBalanceGlow-${eyebrow.replace(/\W+/g, "")})`} />
                  <circle cx={geometry.last.x} cy={geometry.last.y} r="5.4" fill="#1b3549" fillOpacity="0.55" stroke="#b9e1fb" strokeWidth="1.2" />
                  <circle cx={geometry.last.x} cy={geometry.last.y} r="3.4" fill="#c8eaff" />
                </svg>
                <div className="winter-rime__x-labels" aria-hidden="true">
                  {xLabels.map((label, index) => (
                    <span key={`${label}-${index}`}>{label}</span>
                  ))}
                </div>
              </div>
            </div>
          </div>

          <div className="winter-rime__balance-footer">
            <div className="winter-rime__alert-block">
              <div className="winter-rime__alert-line">
                <Snowflake className="winter-rime__snowflake" size={15} strokeWidth={1.6} />
                <span>{alertTitle}</span>
              </div>
              <div className="winter-rime__alert-sub">{alertSub}</div>
            </div>
            {actions && <div className="winter-rime__actions">{actions}</div>}
          </div>
        </div>
      </div>
    </section>
  );
}
