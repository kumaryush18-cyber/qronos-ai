import React, { useEffect, useMemo, useRef, useState } from "react";
import { Snowflake, RotateCcw } from "lucide-react";
import { buildFrostTextures } from "@/lib/rimeFrostTextures";
import "./winter-rime-card.css";

export type WinterRimeDailyPoint = {
  day: string;
  tokens: number;
  requests: number;
};

type WinterRimeCardProps = {
  tokens?: number;
  requests?: number;
  paygUsd?: number;
  codingTokens?: number;
  daily?: WinterRimeDailyPoint[];
  className?: string;
};

const FALLBACK_FLOW = [0.18, 0.19, 0.2, 0.2, 0.26, 0.36, 0.52, 0.68, 0.78, 0.84, 0.88, 0.9];

function compactNumber(value: number) {
  const n = Math.max(0, Number(value) || 0);
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
}

function compactCodingTokens(tokens: number) {
  const n = Math.max(0, Number(tokens) || 0);
  if (n >= 1_000_000) return `${(n / 1_000_000).toLocaleString(undefined, { maximumFractionDigits: 1 })}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
}

export function buildWinterChartGeometry(
  daily: WinterRimeDailyPoint[],
  field: "tokens" | "requests" = "tokens",
) {
  const values = daily
    .slice(-14)
    .map(point => Math.max(0, Number(point[field]) || 0));
  const samples = values.length >= 2 ? values : FALLBACK_FLOW;
  const max = Math.max(...samples, 1);
  const min = Math.min(...samples);
  const span = Math.max(max - min, max * 0.35, 1);
  const points = samples.map((value, index) => {
    const x = samples.length === 1 ? 468 : (index / (samples.length - 1)) * 468;
    const ratio = (value - min) / span;
    const y = 88 - ratio * 68;
    return { x, y };
  });
  let line = `M ${points[0]!.x.toFixed(2)} ${points[0]!.y.toFixed(2)}`;
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1]!;
    const curr = points[i]!;
    const cx = (prev.x + curr.x) / 2;
    line += ` C ${cx.toFixed(2)} ${prev.y.toFixed(2)}, ${cx.toFixed(2)} ${curr.y.toFixed(2)}, ${curr.x.toFixed(2)} ${curr.y.toFixed(2)}`;
  }
  const last = points[points.length - 1]!;
  const first = points[0]!;
  const area = `${line} L ${last.x.toFixed(2)} 108 L ${first.x.toFixed(2)} 108 Z`;
  return { line, area, last };
}

export function setupRimeFrostEngine(
  canvas: HTMLCanvasElement,
  glass: HTMLElement,
  demoCursor: HTMLElement | null,
  onReplayReady?: (replay: () => void) => void,
) {
  const reducedMotion =
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  const textures = buildFrostTextures(1200, 520);
  const FW = textures.W;
  const FH = textures.H;
  const MW = 300;
  const MH = 130;
  const MELT_RADIUS = 24;
  canvas.width = FW;
  canvas.height = FH;

  const gl = canvas.getContext("webgl", {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: false,
  }) as WebGLRenderingContext;

  let raf = 0;
  let disposed = false;
  let cleanupPointer = () => {};
  let replay = () => {};

  if (!gl) {
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.clearRect(0, 0, FW, FH);
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 0.42;
      ctx.drawImage(textures.milk, 0, 0, FW, FH);
      ctx.globalCompositeOperation = "lighter";
      ctx.globalAlpha = 0.58;
      ctx.drawImage(textures.vein, 0, 0, FW, FH);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";
    }
    return () => undefined;
  }

  const VERT = `
    attribute vec2 aPos;
    varying vec2 vUv;
    void main() {
      vUv = aPos * 0.5 + 0.5;
      gl_Position = vec4(aPos, 0.0, 1.0);
    }
  `;
  const FRAG = `
    precision highp float;
    varying vec2 vUv;
    uniform sampler2D uVein;
    uniform sampler2D uMilk;
    uniform sampler2D uMelt;
    uniform float uTime;

    float hash21(vec2 p) {
      p = fract(p * vec2(123.34, 456.21));
      p += dot(p, p + 45.32);
      return fract(p.x * p.y);
    }
    vec2 hash22(vec2 p) {
      float n = hash21(p);
      return vec2(n, hash21(p + n + 17.13));
    }
    vec4 dropLayer(vec2 p, float cell, float seed, float density) {
      vec2 g = p / cell;
      vec2 id = floor(g);
      vec2 f = fract(g);
      vec2 rnd = hash22(id + seed);
      if (rnd.x > density) return vec4(0.0);
      vec2 center = vec2(0.26 + 0.48 * hash21(id + seed + 3.3), 0.26 + 0.48 * hash21(id + seed + 7.9));
      float r = cell * mix(0.055, 0.235, pow(hash21(id + seed + 12.1), 1.45));
      vec2 q = (f - center) * cell;
      float dist = length(q);
      if (dist > r) return vec4(0.0);
      float aa = smoothstep(r, max(r - 1.5, 0.0), dist);
      vec2 n = q / max(r, 0.0001);
      float hl1 = exp(-pow(length(n - vec2(-0.33, -0.37)) * 3.0, 2.0));
      float hl2 = exp(-pow(length(n - vec2(-0.16, -0.20)) * 5.2, 2.0)) * 0.55;
      float dark = smoothstep(-0.20, 0.98, dot(n, normalize(vec2(0.62, 0.80))));
      float rim = smoothstep(0.68, 1.0, length(n));
      vec3 c = vec3(0.58, 0.76, 0.93);
      c = mix(c, vec3(0.07, 0.12, 0.20), clamp(dark * 0.62 + rim * 0.46, 0.0, 0.90));
      c = mix(c, vec3(1.0), clamp(hl1 * 0.95 + hl2 * 0.8, 0.0, 1.0));
      float a = aa * (0.38 + 0.32 * max(hl1, hl2) + 0.15 * rim + 0.10 * dark);
      return vec4(c, a);
    }
    vec4 overStraight(vec4 top, vec4 bottom) {
      float a = top.a + bottom.a * (1.0 - top.a);
      vec3 c = (top.rgb * top.a + bottom.rgb * bottom.a * (1.0 - top.a)) / max(a, 0.0001);
      return vec4(c, a);
    }
    void main() {
      vec2 uv = vec2(vUv.x, 1.0 - vUv.y);
      float vein = texture2D(uVein, uv).r;
      float milk = texture2D(uMilk, uv).r;
      float rawM = texture2D(uMelt, uv).r;
      float edge = smoothstep(0.0, 0.32, rawM) * (1.0 - smoothstep(0.34, 0.94, rawM));
      float m = clamp(rawM + (vein * 0.45 + milk * 0.34 - 0.22) * edge, 0.0, 1.0);
      float veinVis = 1.0 - smoothstep(0.30, 0.90, m);
      float milkVis = 1.0 - smoothstep(0.02, 0.78, m);
      float frostA = clamp(milk * milkVis * 0.66 + vein * veinVis * 0.82, 0.0, 0.95);
      vec3 frostCol = mix(vec3(0.68, 0.82, 0.97), vec3(0.94, 0.98, 1.0), clamp(vein * veinVis * 1.45, 0.0, 1.0));
      vec2 p = uv * vec2(600.0, 260.0);
      float dropVis = smoothstep(0.26, 0.72, m);
      vec4 drops = vec4(0.0);
      if (dropVis > 0.001) {
        vec4 d1 = dropLayer(p, 30.0, 1.7, 0.46);
        vec4 d2 = dropLayer(p + vec2(7.0, 9.0), 18.0, 8.3, 0.36);
        vec4 d3 = dropLayer(p + vec2(15.0, 3.0), 11.0, 15.1, 0.22);
        drops = overStraight(overStraight(d1, d2), d3);
        drops.a *= dropVis * (1.0 - vein * veinVis * 0.30);
      }
      float rim = smoothstep(0.10, 0.24, m) * (1.0 - smoothstep(0.24, 0.44, m));
      vec4 rimLayer = vec4(vec3(0.78, 0.90, 1.0), rim * 0.08);
      drops = overStraight(drops, rimLayer);
      float outA = drops.a + frostA * (1.0 - drops.a);
      vec3 outRGB = drops.rgb * drops.a + frostCol * frostA * (1.0 - drops.a);
      gl_FragColor = vec4(outRGB, outA);
    }
  `;

  function compile(type: number, source: string) {
    const sh = gl.createShader(type)!;
    gl.shaderSource(sh, source);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }

  function makeTexture(source: TexImageSource) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    return tex;
  }

  const vs = compile(gl.VERTEX_SHADER, VERT);
  const fs = compile(gl.FRAGMENT_SHADER, FRAG);
  if (!vs || !fs) return () => undefined;
  const program = gl.createProgram()!;
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return () => undefined;
  gl.useProgram(program);

  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
  const aPos = gl.getAttribLocation(program, "aPos");
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

  const uniforms = {
    uVein: gl.getUniformLocation(program, "uVein"),
    uMilk: gl.getUniformLocation(program, "uMilk"),
    uMelt: gl.getUniformLocation(program, "uMelt"),
    uTime: gl.getUniformLocation(program, "uTime"),
  };
  const veinTex = makeTexture(textures.vein);
  const milkTex = makeTexture(textures.milk);
  const meltCanvas = document.createElement("canvas");
  meltCanvas.width = MW;
  meltCanvas.height = MH;
  const meltCtx = meltCanvas.getContext("2d")!;
  meltCtx.fillStyle = "#000";
  meltCtx.fillRect(0, 0, MW, MH);
  const meltTex = makeTexture(meltCanvas);
  gl.clearColor(0, 0, 0, 0);
  gl.disable(gl.DEPTH_TEST);
  gl.disable(gl.BLEND);

  function uploadMelt() {
    gl.bindTexture(gl.TEXTURE_2D, meltTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, meltCanvas);
  }

  function meltAt(nx: number, ny: number, alpha = 0.8) {
    const x = nx * MW;
    const y = ny * MH;
    const g = meltCtx.createRadialGradient(x, y, 0, x, y, MELT_RADIUS);
    g.addColorStop(0, `rgba(255,255,255,${alpha})`);
    g.addColorStop(0.3, `rgba(255,255,255,${alpha * 0.88})`);
    g.addColorStop(0.58, `rgba(255,255,255,${alpha * 0.56})`);
    g.addColorStop(0.82, `rgba(255,255,255,${alpha * 0.18})`);
    g.addColorStop(1, "rgba(255,255,255,0)");
    meltCtx.fillStyle = g;
    meltCtx.beginPath();
    meltCtx.arc(x, y, MELT_RADIUS, 0, Math.PI * 2);
    meltCtx.fill();
  }

  // A soft pre-melted window near the upper right, like the reference preview.
  meltAt(0.72, 0.28, 0.76);
  uploadMelt();

  let pointerActive = false;
  let pointerX = 0;
  let pointerY = 0;
  let demoActive = !reducedMotion;
  let demoStartedAt = 0;
  let demoDuration = 6500;
  let lastTime = performance.now();

  replay = () => {
    demoActive = true;
    demoStartedAt = performance.now();
    demoDuration = 6500;
    pointerActive = false;
    meltCtx.globalCompositeOperation = "source-over";
    meltCtx.fillStyle = "#000";
    meltCtx.fillRect(0, 0, MW, MH);
    uploadMelt();
  };
  onReplayReady?.(replay);

  function toNormalized(event: PointerEvent) {
    const rect = glass.getBoundingClientRect();
    const x = (event.clientX - rect.left) / Math.max(1, rect.width);
    const y = (event.clientY - rect.top) / Math.max(1, rect.height);
    return { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
  }

  const onPointerMove = (event: PointerEvent) => {
    const p = toNormalized(event);
    demoActive = false;
    if (demoCursor) demoCursor.classList.remove("is-visible");
    pointerX = p.x;
    pointerY = p.y;
    pointerActive = true;
  };
  const onPointerEnter = (event: PointerEvent) => {
    const p = toNormalized(event);
    demoActive = false;
    if (demoCursor) demoCursor.classList.remove("is-visible");
    pointerX = p.x;
    pointerY = p.y;
    pointerActive = true;
  };
  const onPointerLeave = () => {
    pointerActive = false;
  };
  glass.addEventListener("pointermove", onPointerMove);
  glass.addEventListener("pointerenter", onPointerEnter);
  glass.addEventListener("pointerleave", onPointerLeave);
  glass.addEventListener("pointercancel", onPointerLeave);
  cleanupPointer = () => {
    glass.removeEventListener("pointermove", onPointerMove);
    glass.removeEventListener("pointerenter", onPointerEnter);
    glass.removeEventListener("pointerleave", onPointerLeave);
    glass.removeEventListener("pointercancel", onPointerLeave);
  };

  function draw(now: number) {
    gl.viewport(0, 0, FW, FH);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, veinTex);
    gl.uniform1i(uniforms.uVein, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, milkTex);
    gl.uniform1i(uniforms.uMilk, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, meltTex);
    gl.uniform1i(uniforms.uMelt, 2);
    gl.uniform1f(uniforms.uTime, now / 1000);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  function tick(now: number) {
    if (disposed) return;
    const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
    lastTime = now;
    if (!document.hidden) {
      const fade = 1 - Math.exp(-dt * 0.42);
      meltCtx.globalCompositeOperation = "source-over";
      meltCtx.fillStyle = `rgba(0,0,0,${fade.toFixed(4)})`;
      meltCtx.fillRect(0, 0, MW, MH);
      let active = false;
      let nx = 0;
      let ny = 0;
      if (pointerActive) {
        active = true;
        nx = pointerX;
        ny = pointerY;
      } else if (demoActive && !reducedMotion) {
        if (!demoStartedAt) demoStartedAt = now;
        const elapsed = now - demoStartedAt;
        if (elapsed > demoDuration) {
          demoActive = false;
          if (demoCursor) demoCursor.classList.remove("is-visible");
        } else {
          const t = elapsed / 1000;
          nx = 0.5 + 0.32 * Math.sin(t * 1.15 - 0.5);
          ny = 0.48 + 0.26 * Math.sin(t * 1.85 + 0.8);
          active = true;
          if (demoCursor) {
            demoCursor.style.left = `${(nx * 100).toFixed(2)}%`;
            demoCursor.style.top = `${(ny * 100).toFixed(2)}%`;
            demoCursor.classList.add("is-visible");
          }
        }
      }
      if (active) meltAt(nx, ny, 0.82);
      uploadMelt();
      draw(now);
    }
    raf = requestAnimationFrame(tick);
  }

  raf = requestAnimationFrame(tick);
  return () => {
    disposed = true;
    cancelAnimationFrame(raf);
    cleanupPointer();
    gl.deleteTexture(veinTex);
    gl.deleteTexture(milkTex);
    gl.deleteTexture(meltTex);
    gl.deleteProgram(program);
    gl.deleteBuffer(buffer);
  };
}

export function WinterRimeCard({
  tokens = 0,
  requests = 0,
  paygUsd = 0,
  codingTokens = 0,
  daily = [],
  className = "",
}: WinterRimeCardProps) {
  const glassRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cursorRef = useRef<HTMLDivElement>(null);
  const [replay, setReplay] = useState<(() => void) | null>(null);

  const geometry = useMemo(() => buildWinterChartGeometry(daily, "tokens"), [daily]);
  const primaryValue = compactNumber(tokens);
  const currentCondition = tokens > 0 ? "Clear winter routing" : "Waiting for first snow";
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
    return formatCleanup(cleanup);
  }, []);

  return (
    <section className={`winter-rime ${className}`} aria-label="Winter Rime gateway overview card">
      <div className="winter-rime__scene" aria-hidden="true" />
      <div className="winter-rime__vignette" aria-hidden="true" />
      <div className="winter-rime__glass" ref={glassRef}>
        <div className="winter-rime__glass-tint" aria-hidden="true" />
        <canvas ref={canvasRef} className="winter-rime__canvas" aria-hidden="true" />
        <div className="winter-rime__demo-cursor" ref={cursorRef} aria-hidden="true">
          <svg viewBox="0 0 22 28" width="18" height="23">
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
              Rime watch <span className="winter-rime__edition">Winter edition</span>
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
              <RotateCcw size={12} />
              Replay frost
            </button>
          </div>

          <div className="winter-rime__body">
            <div className="winter-rime__head">
              <div className="winter-rime__metric-row">
                <div className="winter-rime__metric" aria-label={`${tokens.toLocaleString()} tokens routed`}>
                  {primaryValue}
                </div>
                <div className="winter-rime__metric-unit">
                  <span>Tokens routed</span>
                  <small>winter window</small>
                </div>
              </div>
              <div className="winter-rime__condition">{currentCondition}</div>

              <div className="winter-rime__meta-lines">
                <div className="winter-rime__meta-line">
                  <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path d="M8 2.2v7.1" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                    <circle cx="8" cy="11.3" r="2.1" stroke="currentColor" strokeWidth="1.4" />
                    <circle cx="8" cy="11.3" r="0.9" fill="currentColor" />
                  </svg>
                  <span>Requests settled &middot; {requests.toLocaleString()}</span>
                </div>
                <div className="winter-rime__meta-line">
                  <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path
                      d="M4.4 2.6 6.9 8 4.6 13.4M11.6 2.6 9.1 8l2.3 5.4M8 2.2v2.1M8 7.1v1.8M8 11.8v2"
                      stroke="currentColor"
                      strokeWidth="1.25"
                      strokeLinecap="round"
                    />
                  </svg>
                  <span>
                    PAYG ${paygUsd.toFixed(2)} &middot; Token Plan {compactCodingTokens(codingTokens)}
                  </span>
                </div>
              </div>
            </div>

            <div className="winter-rime__chart-block">
              <div className="winter-rime__chart-label">Token flow &middot; last 14 days</div>
              <div className="winter-rime__chart-wrap">
                <svg className="winter-rime__chart" viewBox="0 0 468 108" preserveAspectRatio="none" aria-hidden="true">
                  <defs>
                    <linearGradient id="winterRimeAreaFill" x1="0" y1="0" x2="1" y2="0">
                      <stop offset="0" stopColor="#b8c9d8" stopOpacity="0.32" />
                      <stop offset="0.6" stopColor="#b8c9d8" stopOpacity="0.18" />
                      <stop offset="1" stopColor="#b8c9d8" stopOpacity="0.02" />
                    </linearGradient>
                    <linearGradient id="winterRimeLineGrad" x1="0" y1="0" x2="1" y2="0">
                      <stop offset="0" stopColor="#cfdce8" stopOpacity="0.8" />
                      <stop offset="1" stopColor="#f2f8ff" stopOpacity="0.96" />
                    </linearGradient>
                    <radialGradient id="winterRimeDotGlow" cx="50%" cy="50%" r="50%">
                      <stop offset="0" stopColor="#cfeaff" stopOpacity="0.55" />
                      <stop offset="0.55" stopColor="#9dd4ff" stopOpacity="0.22" />
                      <stop offset="1" stopColor="#9dd4ff" stopOpacity="0" />
                    </radialGradient>
                  </defs>
                  <line x1="0" y1="30" x2="468" y2="30" stroke="#b6c7d6" strokeOpacity="0.28" strokeWidth="1" strokeDasharray="4 5" />
                  <path d={geometry.area} fill="url(#winterRimeAreaFill)" opacity="0.55" />
                  <path d={geometry.line} fill="none" stroke="url(#winterRimeLineGrad)" strokeWidth="2.1" strokeLinecap="round" />
                  <line
                    x1={geometry.last.x}
                    y1="10"
                    x2={geometry.last.x}
                    y2="92"
                    stroke="#c6e2f8"
                    strokeOpacity="0.22"
                    strokeWidth="1"
                  />
                  <circle cx={geometry.last.x} cy={geometry.last.y} r="16" fill="url(#winterRimeDotGlow)" />
                  <circle
                    cx={geometry.last.x}
                    cy={geometry.last.y}
                    r="5.4"
                    fill="#1b3549"
                    fillOpacity="0.55"
                    stroke="#b9e1fb"
                    strokeWidth="1.2"
                  />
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

          <div className="winter-rime__alert-block">
            <div className="winter-rime__alert-line">
              <Snowflake className="winter-rime__snowflake" size={16} strokeWidth={1.6} />
              <span>Black ice on the mesh? None detected.</span>
            </div>
            <div className="winter-rime__alert-sub">
              Shared Redis limits and provider queues stay warm all season.
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

// Guard against a setup function returning a promise in a future edit.
function formatCleanup(cleanup: unknown) {
  return typeof cleanup === "function" ? (cleanup as () => void) : undefined;
}
