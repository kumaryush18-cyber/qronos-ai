// Procedural frost textures for the Winter Rime dashboard card.
// Adapted from the supplied Rime reference design into a browser-safe module.

function mulberry32(a: number) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(x: number, y: number) {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

function smoothstep(a: number, b: number, x: number) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function valueNoise(x: number, y: number) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy);
  const b = hash2(ix + 1, iy);
  const c = hash2(ix, iy + 1);
  const d = hash2(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

function fbm(x: number, y: number) {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  for (let i = 0; i < 4; i++) {
    sum += amp * valueNoise(x * freq, y * freq);
    freq *= 2.03;
    amp *= 0.5;
  }
  return sum;
}

function buildVeinTexture(W: number, H: number) {
  const src = document.createElement("canvas");
  src.width = W;
  src.height = H;
  const ctx = src.getContext("2d")!;
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, W, H);
  ctx.globalCompositeOperation = "lighter";
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  const rnd = mulberry32(0x51ce77);

  function strokePath(pts: number[][], width: number, alpha: number) {
    ctx.strokeStyle = `rgba(255,255,255,${alpha.toFixed(3)})`;
    ctx.lineWidth = Math.max(0.35, width);
    ctx.beginPath();
    ctx.moveTo(pts[0]![0]!, pts[0]![1]!);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i]![0]!, pts[i]![1]!);
    ctx.stroke();
  }

  function growPinna(x: number, y: number, angle: number, len: number, width: number, alpha: number) {
    const steps = Math.max(3, Math.min(8, Math.round(len / 11)));
    const pts: number[][] = [];
    let px = x;
    let py = y;
    let a = angle;
    const curve = (rnd() - 0.5) * 0.6;
    const phase = rnd() * Math.PI * 2;
    for (let i = 0; i <= steps; i++) {
      pts.push([px, py, a]);
      if (i < steps) {
        a += curve / steps + Math.sin(i * 1.1 + phase) * 0.08 + (rnd() - 0.5) * 0.1;
        px += Math.cos(a) * (len / steps);
        py += Math.sin(a) * (len / steps);
      }
    }
    const mid = Math.max(1, Math.floor(pts.length * 0.55));
    strokePath(pts.slice(0, mid + 1), width, alpha);
    strokePath(pts.slice(mid), width * 0.62, alpha * 0.78);
    if (len > 9) {
      const barbs = Math.max(1, Math.min(4, Math.round(len / 16)));
      for (let k = 0; k < barbs; k++) {
        const idx = Math.max(1, Math.min(pts.length - 1, Math.round(((k + 0.6) / (barbs + 0.4)) * (pts.length - 1))));
        const p = pts[idx]!;
        const frac = idx / (pts.length - 1);
        const bl = Math.max(2.2, len * 0.13 * (1 - frac * 0.55));
        for (let side = -1; side <= 1; side += 2) {
          if (rnd() < 0.22) continue;
          const ba = p[2]! + side * (0.9 + rnd() * 0.25);
          ctx.strokeStyle = `rgba(255,255,255,${(alpha * 0.62).toFixed(3)})`;
          ctx.lineWidth = Math.max(0.3, width * 0.45);
          ctx.beginPath();
          ctx.moveTo(p[0]!, p[1]!);
          ctx.lineTo(p[0]! + Math.cos(ba) * bl, p[1]! + Math.sin(ba) * bl);
          ctx.stroke();
        }
      }
    }
  }

  function growFern(x: number, y: number, angle: number, length: number, width: number, alpha: number) {
    const steps = Math.max(8, Math.min(24, Math.round(length / 19)));
    const pts: number[][] = [];
    let px = x;
    let py = y;
    let a = angle;
    const curve = (rnd() - 0.5) * 0.5;
    const phase = rnd() * Math.PI * 2;
    for (let i = 0; i <= steps; i++) {
      pts.push([px, py, a]);
      if (i < steps) {
        a += curve / steps + Math.sin(i * 0.85 + phase) * 0.045 + (rnd() - 0.5) * 0.1;
        px += Math.cos(a) * (length / steps);
        py += Math.sin(a) * (length / steps);
      }
    }
    const c1 = Math.max(1, Math.floor(pts.length * 0.35));
    const c2 = Math.max(c1 + 1, Math.floor(pts.length * 0.7));
    strokePath(pts.slice(0, c1 + 1), width, alpha);
    strokePath(pts.slice(c1, c2 + 1), width * 0.78, alpha * 0.88);
    strokePath(pts.slice(c2), width * 0.55, alpha * 0.7);
    for (let i = 2; i < steps - 1; i++) {
      const frac = i / steps;
      const p = pts[i]!;
      const lenPin = length * (0.31 * (1 - frac * 0.72) + 0.055) * (0.82 + rnd() * 0.36);
      for (let side = -1; side <= 1; side += 2) {
        if (rnd() < 0.12) continue;
        const ang = p[2]! + side * (0.88 + rnd() * 0.24 - frac * 0.16);
        growPinna(p[0]!, p[1]!, ang, lenPin * (side === 1 ? 1 : 0.88), width * 0.62, alpha * (0.78 - frac * 0.2));
      }
    }
    const end = pts[pts.length - 1]!;
    for (let side = -1; side <= 1; side += 2) {
      const ta = end[2]! + side * (0.42 + rnd() * 0.25);
      const tl = 7 + rnd() * 9;
      ctx.strokeStyle = `rgba(255,255,255,${(alpha * 0.55).toFixed(3)})`;
      ctx.lineWidth = Math.max(0.32, width * 0.42);
      ctx.beginPath();
      ctx.moveTo(end[0]!, end[1]!);
      ctx.lineTo(end[0]! + Math.cos(ta) * tl, end[1]! + Math.sin(ta) * tl);
      ctx.stroke();
    }
  }

  const topCount = Math.max(10, Math.round(W / 85));
  for (let i = 0; i < topCount; i++) {
    const x = W * ((i + 0.3 + rnd() * 0.55) / topCount);
    growFern(x, -10 + rnd() * 7, Math.PI / 2 + (rnd() - 0.5) * 0.85, 180 + rnd() * 190, 1.25 + rnd() * 0.6, 0.26 + rnd() * 0.1);
  }
  const bottomCount = Math.max(8, Math.round(W / 100));
  for (let i = 0; i < bottomCount; i++) {
    const x = W * ((i + 0.25 + rnd() * 0.55) / bottomCount);
    growFern(x, H + 10 - rnd() * 7, -Math.PI / 2 + (rnd() - 0.5) * 0.85, 170 + rnd() * 180, 1.15 + rnd() * 0.55, 0.22 + rnd() * 0.09);
  }
  const sideCount = Math.max(5, Math.round(H / 110));
  for (let i = 0; i < sideCount; i++) {
    const y = H * ((i + 0.3 + rnd() * 0.5) / sideCount);
    growFern(-10 + rnd() * 7, y, (rnd() - 0.5) * 0.85, 180 + rnd() * 190, 1.15 + rnd() * 0.55, 0.24 + rnd() * 0.09);
    const y2 = H * ((i + 0.45 + rnd() * 0.5) / sideCount);
    growFern(W + 10 - rnd() * 7, y2, Math.PI + (rnd() - 0.5) * 0.85, 180 + rnd() * 190, 1.15 + rnd() * 0.55, 0.24 + rnd() * 0.09);
  }
  const corners = [
    [0, 0, Math.PI * 0.25],
    [W, 0, Math.PI * 0.75],
    [0, H, -Math.PI * 0.25],
    [W, H, -Math.PI * 0.75],
  ] as const;
  for (const [cx, cy, base] of corners) {
    for (let i = 0; i < 4; i++) {
      const ang = base + (rnd() - 0.5) * 1.15;
      growFern(cx + (rnd() - 0.5) * 14, cy + (rnd() - 0.5) * 14, ang, 210 + rnd() * 170, 1.35 + rnd() * 0.55, 0.3 + rnd() * 0.1);
    }
  }
  const gx = Math.max(5, Math.round(W / 180));
  const gy = Math.max(3, Math.round(H / 180));
  for (let iy = 0; iy < gy; iy++) {
    for (let ix = 0; ix < gx; ix++) {
      if (rnd() < 0.28) continue;
      const x = W * ((ix + 0.12 + rnd() * 0.76) / gx);
      const y = H * ((iy + 0.12 + rnd() * 0.76) / gy);
      growFern(x, y, rnd() * Math.PI * 2, 75 + rnd() * 100, 0.78 + rnd() * 0.4, 0.12 + rnd() * 0.08);
    }
  }
  for (let i = 0; i < 150; i++) {
    const x = rnd() * W;
    const y = rnd() * H;
    const a = rnd() * Math.PI * 2;
    const l = 4 + rnd() * 14;
    ctx.strokeStyle = `rgba(255,255,255,${(0.05 + rnd() * 0.12).toFixed(3)})`;
    ctx.lineWidth = 0.4 + rnd() * 0.4;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l);
    ctx.stroke();
  }
  for (let i = 0; i < 20; i++) {
    const x = rnd() * W;
    const y = rnd() * H;
    const r = 4 + rnd() * 8;
    ctx.strokeStyle = `rgba(255,255,255,${(0.08 + rnd() * 0.13).toFixed(3)})`;
    ctx.lineWidth = 0.48;
    ctx.beginPath();
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2 + rnd() * 0.2;
      ctx.moveTo(x, y);
      ctx.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
    }
    ctx.stroke();
  }

  const out = document.createElement("canvas");
  out.width = W;
  out.height = H;
  const o = out.getContext("2d")!;
  o.fillStyle = "#000";
  o.fillRect(0, 0, W, H);
  o.globalCompositeOperation = "lighter";
  o.filter = "blur(10px)";
  o.globalAlpha = 0.5;
  o.drawImage(src, 0, 0);
  o.filter = "blur(3px)";
  o.globalAlpha = 0.42;
  o.drawImage(src, 0, 0);
  o.filter = "none";
  o.globalAlpha = 0.58;
  o.drawImage(src, 0, 0);
  return out;
}

function buildMilkTexture(W: number, H: number) {
  const mw = Math.max(160, Math.round(W / 2));
  const mh = Math.max(100, Math.round(H / 2));
  const c = document.createElement("canvas");
  c.width = mw;
  c.height = mh;
  const ctx = c.getContext("2d")!;
  const img = ctx.createImageData(mw, mh);
  const d = img.data;
  for (let y = 0; y < mh; y++) {
    const ny = (y + 0.5) / mh;
    for (let x = 0; x < mw; x++) {
      const nx = (x + 0.5) / mw;
      const ed = Math.min(nx, 1 - nx, ny, 1 - ny);
      const edge = 1 - smoothstep(0, 0.25, ed);
      const dx = Math.min(nx, 1 - nx);
      const dy = Math.min(ny, 1 - ny);
      const corner = Math.exp(-(dx * dx + dy * dy) / (2 * 0.105 * 0.105));
      const n = fbm(nx * 5.5 + 2.1, ny * 7.5 + 8.4);
      const n2 = valueNoise(nx * 28 + 3, ny * 38 + 9);
      const fine = valueNoise(nx * 112, ny * 152);
      let v = 0.23 + 0.33 * edge + 0.3 * corner;
      v *= 0.62 + 0.66 * n;
      v += Math.pow(Math.max(0, fine - 0.66), 2) * 0.75;
      v += Math.max(0, n2 - 0.74) * 0.35;
      v = Math.min(1, Math.max(0, v));
      const val = Math.round(v * 255);
      const i = (y * mw + x) * 4;
      d[i] = val;
      d[i + 1] = val;
      d[i + 2] = val;
      d[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const rnd = mulberry32(0x9e3779);
  ctx.globalCompositeOperation = "lighter";
  ctx.lineCap = "round";
  for (let i = 0; i < 110; i++) {
    const x = rnd() * mw;
    const y = rnd() * mh;
    const a = rnd() * Math.PI * 2;
    const l = 5 + rnd() * 18;
    ctx.strokeStyle = `rgba(255,255,255,${(0.04 + rnd() * 0.1).toFixed(3)})`;
    ctx.lineWidth = 0.7 + rnd() * 0.7;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l);
    ctx.stroke();
  }
  return c;
}

export type FrostTextures = {
  W: number;
  H: number;
  vein: HTMLCanvasElement;
  milk: HTMLCanvasElement;
};

const textureCache = new Map<string, FrostTextures>();

export function buildFrostTextures(W = 1200, H = 520): FrostTextures {
  const key = `${W}x${H}`;
  const cached = textureCache.get(key);
  if (cached) return cached;
  const textures = {
    W,
    H,
    vein: buildVeinTexture(W, H),
    milk: buildMilkTexture(W, H),
  };
  textureCache.set(key, textures);
  return textures;
}
