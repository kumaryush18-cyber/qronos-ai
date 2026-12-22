import React, { useEffect, useRef } from "react";
import "./fluted-glass-background.css";

// Reeded/fluted glass WebGL background adapted for the Qronos landing hero.
// The source image is sampled through 38 vertical cylindrical ribs that bend
// around the pointer and drift slowly when the visitor is idle.

type FlutedGlassBackgroundProps = {
  className?: string;
  ribs?: number;
};

const VIEW_W = 1586;
const VIEW_H = 992;
const TEX_ASPECT = VIEW_W / VIEW_H;
const BACKGROUND_SRC = "/fluted/fluted-bg-abstract.jpg";

export function FlutedGlassBackground({ className = "", ribs = 38 }: FlutedGlassBackgroundProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;

    canvas.width = VIEW_W;
    canvas.height = VIEW_H;
    const gl = canvas.getContext("webgl", {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
    }) as WebGLRenderingContext;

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
      uniform sampler2D uTex;
      uniform vec2 uPointer;
      uniform float uStrength;
      uniform float uTime;
      uniform float uRibs;
      uniform float uViewAspect;

      float hash(float n) {
        return fract(sin(n * 127.1 + 311.7) * 43758.5453);
      }

      vec2 coverUv(vec2 uv) {
        float viewAspect = max(uViewAspect, 0.0001);
        float texAspect = ${TEX_ASPECT.toFixed(5)};
        vec2 fitted = uv;
        if (viewAspect > texAspect) {
          fitted.y = 0.5 + (fitted.y - 0.5) * (texAspect / viewAspect);
        } else {
          fitted.x = 0.5 + (fitted.x - 0.5) * (viewAspect / texAspect);
        }
        return fitted;
      }

      void main() {
        // top-left image coordinates
        vec2 uv = vec2(vUv.x, 1.0 - vUv.y);

        float aspect = max(uViewAspect, 0.0001);
        vec2 p = vec2(uv.x * aspect, uv.y);
        vec2 pp = vec2(uPointer.x * aspect, uPointer.y);
        vec2 dp = p - pp;
        float dist2 = dot(dp, dp);

        // soft, wide area of bent glass around the pointer
        float infl = exp(-dist2 * 4.8) * uStrength;

        // Vertical ribs; near the pointer the ribs bow and squeeze harder
        float x = uv.x * uRibs + 0.27
                + infl * (dp.y * 2.05 + dp.x * 0.82);

        float ribId = floor(x);
        float local = fract(x);
        float l = local - 0.5;

        // Each rib is a lens holding a squeezed slice of the source image.
        float sliceW = (1.82 + 1.08 * infl) / uRibs;
        float lens = l + 0.21 * l * l * l;
        float centerX = (ribId + 0.5) / uRibs;
        float sx = centerX + lens * sliceW;
        sx += (hash(ribId + 1.7) - 0.5) * 0.012 / uRibs;

        // Vertical mapping: stagger, buckling and pointer bulge
        float sy = uv.y;
        sy += l * 0.020 * sin(ribId * 1.73 + 0.4);
        sy += infl * (l * 0.19 + sin(l * 3.14159265) * dp.y * 0.11);
        sy = mix(sy, (sy - pp.y) * 0.87 + pp.y, infl * 0.32);

        vec2 suv = coverUv(vec2(sx, sy));

        // Chromatic dispersion at rib edges and near pointer bend
        float ca = 0.00022 + 0.00062 * abs(l) * 2.0 + 0.00050 * infl;
        vec3 col;
        col.r = texture2D(uTex, suv + vec2(ca / aspect, 0.0)).r;
        col.g = texture2D(uTex, suv).g;
        col.b = texture2D(uTex, suv - vec2(ca / aspect, 0.0)).b;

        // Moody sage-green cinematic grade from the reference
        col = pow(max(col, 0.0), vec3(1.18)) * vec3(0.95, 0.98, 1.08) * 1.38;
        col *= mix(1.0, 0.82, smoothstep(0.64, 1.0, uv.y));

        // Rib glass shading: dark seam, cylindrical falloff, soft specular sheen
        float curve = sin(local * 3.14159265);
        float seam = smoothstep(0.0, 0.028, local) * (1.0 - smoothstep(0.972, 1.0, local));
        col *= mix(0.44, 1.0, seam);
        col *= 0.72 + 0.34 * curve;
        col += vec3(0.009, 0.012, 0.010) * curve;

        float spec = pow(max(0.0, sin((local - 0.12) * 3.14159265)), 24.0);
        col += vec3(0.086, 0.096, 0.086) * spec;

        col += vec3(0.030, 0.035, 0.031) * infl * pow(curve, 3.0) * 0.50;

        float vig = smoothstep(1.18, 0.36, length((uv - 0.5) * vec2(1.08, 1.0)));
        col *= mix(0.90, 1.0, vig);

        gl_FragColor = vec4(col, 1.0);
      }
    `;

    let disposed = false;
    let glReady = false;
    let texture: WebGLTexture | null = null;
    let program: WebGLProgram | null = null;
    let buffer: WebGLBuffer | null = null;
    let uniforms: {
      uTex: WebGLUniformLocation | null;
      uPointer: WebGLUniformLocation | null;
      uStrength: WebGLUniformLocation | null;
      uTime: WebGLUniformLocation | null;
      uRibs: WebGLUniformLocation | null;
      uViewAspect: WebGLUniformLocation | null;
    } | null = null;
    let raf = 0;
    let visible = true;
    let last = performance.now();
    let pointer = { x: 0.55, y: 0.38 };
    let pointerActive = false;
    let strength = 0.85;

    function compile(type: number, source: string) {
      const shader = gl.createShader(type);
      if (!shader) return null;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        gl.deleteShader(shader);
        return null;
      }
      return shader;
    }

    function initGL() {
      if (!gl) return false;
      const vs = compile(gl.VERTEX_SHADER, VERT);
      const fs = compile(gl.FRAGMENT_SHADER, FRAG);
      if (!vs || !fs) return false;
      program = gl.createProgram();
      if (!program) return false;
      gl.attachShader(program, vs);
      gl.attachShader(program, fs);
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        return false;
      }
      gl.useProgram(program);
      buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
      const aPos = gl.getAttribLocation(program, "aPos");
      gl.enableVertexAttribArray(aPos);
      gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
      uniforms = {
        uTex: gl.getUniformLocation(program, "uTex"),
        uPointer: gl.getUniformLocation(program, "uPointer"),
        uStrength: gl.getUniformLocation(program, "uStrength"),
        uTime: gl.getUniformLocation(program, "uTime"),
        uRibs: gl.getUniformLocation(program, "uRibs"),
        uViewAspect: gl.getUniformLocation(program, "uViewAspect"),
      };
      gl.viewport(0, 0, VIEW_W, VIEW_H);
      return true;
    }

    glReady = initGL();
    if (!glReady || !gl) {
      canvas.style.display = "none";
      return;
    }

    const img = new Image();
    img.decoding = "async";
    img.onload = () => {
      if (disposed || !glReady || !gl) return;
      texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      last = performance.now();
      raf = requestAnimationFrame(tick);
    };
    img.onerror = () => {
      canvas.style.display = "none";
    };
    img.src = BACKGROUND_SRC;

    function render(time: number, viewAspect: number) {
      if (!gl || !program || !texture || !uniforms) return;
      gl.viewport(0, 0, VIEW_W, VIEW_H);
      gl.useProgram(program);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.uniform1i(uniforms.uTex, 0);
      gl.uniform2f(uniforms.uPointer, pointer.x, pointer.y);
      gl.uniform1f(uniforms.uStrength, strength);
      gl.uniform1f(uniforms.uTime, time);
      gl.uniform1f(uniforms.uRibs, ribs);
      gl.uniform1f(uniforms.uViewAspect, viewAspect);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    }

    function toNorm(event: PointerEvent) {
      const rect = container!.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      const x = (event.clientX - rect.left) / rect.width;
      const y = (event.clientY - rect.top) / rect.height;
      if (x < 0 || x > 1 || y < 0 || y > 1) return null;
      return { x, y };
    }

    const onPointerMove = (event: PointerEvent) => {
      const p = toNorm(event);
      if (!p) {
        pointerActive = false;
        return;
      }
      pointer = p;
      pointerActive = true;
    };
    const onPointerLeave = () => {
      pointerActive = false;
    };
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("pointerleave", onPointerLeave, { passive: true });

    let observer: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver(entries => {
        visible = Boolean(entries[0]?.isIntersecting);
      }, { threshold: 0.01 });
      observer.observe(container);
    }

    function tick(now: number) {
      if (disposed) return;
      const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
      last = now;
      if (visible && !document.hidden) {
        const rect = container!.getBoundingClientRect();
        const viewAspect = rect.width > 0 && rect.height > 0 ? rect.width / rect.height : TEX_ASPECT;
        if (!pointerActive && !reducedMotion) {
          const t = now / 1000;
          pointer.x = 0.5 + 0.27 * Math.sin(t * 0.34);
          pointer.y = 0.46 + 0.22 * Math.sin(t * 0.52 + 1.1);
        }
        const target = pointerActive ? 1 : reducedMotion ? 0.55 : 0.82;
        strength += (target - strength) * Math.min(1, dt * 5.5);
        render(now / 1000, viewAspect);
      }
      raf = requestAnimationFrame(tick);
    }

    if (reducedMotion) {
      // Draw one static frame for reduced-motion users once the image loads.
      const originalOnLoad = img.onload;
      img.onload = () => {
        originalOnLoad?.call(img, new Event("load"));
        if (raf) cancelAnimationFrame(raf);
        const rect = container.getBoundingClientRect();
        const viewAspect = rect.width > 0 && rect.height > 0 ? rect.width / rect.height : TEX_ASPECT;
        render(0, viewAspect);
      };
    }

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerleave", onPointerLeave);
      observer?.disconnect();
      if (gl) {
        if (texture) gl.deleteTexture(texture);
        if (buffer) gl.deleteBuffer(buffer);
        if (program) gl.deleteProgram(program);
      }
    };
  }, [ribs]);

  return (
    <div ref={containerRef} className={`fluted-bg ${className}`} aria-hidden="true">
      <div className="fluted-bg__fallback" />
      <canvas ref={canvasRef} className="fluted-bg__canvas" />
    </div>
  );
}
