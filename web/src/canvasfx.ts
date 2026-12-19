/**
 * HTML-in-Canvas effects (WICG proposal: <canvas content="drawable"> + drawElementImage).
 *
 * The real HTML stays in the DOM inside the canvas: it is laid out, focusable, hit-testable
 * and read by screen readers. The canvas only decides how its pixels are shown.
 *
 * Strictly progressive: if the browser lacks the API, nothing here runs and the page is the
 * normal DOM. If painting ever fails (or never starts), the canvas is removed and the
 * original element is put back where it was.
 */

import { reduced } from './fx';

type DrawOpts = { preserveElementGeometry?: boolean };
type HicCtx = CanvasRenderingContext2D & {
  drawElementImage(el: Element, dx: number, dy: number, opts?: DrawOpts): void;
  drawElementImage(el: Element, dx: number, dy: number, dw: number, dh: number, opts?: DrawOpts): void;
};
type HicCanvas = HTMLCanvasElement & { requestPaint(): void; onpaint: ((e: Event) => void) | null };

const GOLD = '#f0b90b';
const RED = '#ff6b5b';
const GLYPHS = '▚▞▙▟▛▜░▒0123456789abcdef';

let support: boolean | undefined;
/** True when this browser can draw live HTML into a 2D canvas. */
export function hicSupported(): boolean {
  if (support !== undefined) return support;
  try {
    const c = document.createElement('canvas') as HicCanvas;
    const x = c.getContext('2d') as HicCtx | null;
    support =
      !!x &&
      typeof x.drawElementImage === 'function' &&
      typeof c.requestPaint === 'function' &&
      'content' in c &&
      'onpaint' in c;
  } catch {
    support = false;
  }
  return support;
}

const dpr = () => Math.max(1, Math.min(3, window.devicePixelRatio || 1));
const ease = (t: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3);
const mono = () => getComputedStyle(document.body).getPropertyValue('--mono').trim() || 'ui-monospace, monospace';

/** Wraps `el` in a drawable canvas. Returns undefined if unsupported. */
function wrap(el: HTMLElement, cls: string) {
  if (!hicSupported()) return;
  const canvas = document.createElement('canvas') as HicCanvas;
  canvas.setAttribute('content', 'drawable');
  canvas.className = `hic ${cls}`;
  el.replaceWith(canvas);
  el.setAttribute('drawable', '');
  canvas.append(el);
  const ctx = canvas.getContext('2d') as HicCtx;
  let alive = true;
  const unwrap = () => {
    if (!alive) return;
    alive = false;
    canvas.onpaint = null;
    el.removeAttribute('drawable');
    canvas.replaceWith(el);
  };
  return { canvas, ctx, unwrap, alive: () => alive };
}

// ------------------------------------------------------------------ ledger lens

export type Glass = {
  /** Call before the DOM switches mode: keeps the current pixels for the wipe. */
  before(): void;
  /** Call after the DOM switched mode. */
  switched(mode: 'public' | 'ghost'): void;
  /** The twin (what the chain stores) changed. */
  twin(html: string): void;
};

/**
 * The home demo ledger, drawn through a lens.
 * - Normal chain: the pointer is a bot's magnifier. Every order is readable, up close.
 * - Ghost Agent: the pointer is an X-ray. Under each bar is ciphertext; only your row decrypts.
 * - Switching modes runs an encryption wipe across the live HTML.
 */
export function ledgerGlass(host: HTMLElement, mode: () => 'public' | 'ghost'): Glass | undefined {
  const w = wrap(host, 'hic-ledger');
  if (!w) return;
  const { canvas, ctx, unwrap } = w;
  const twin = document.createElement('div');
  twin.className = 'ledger ghost lg-twin';
  twin.setAttribute('drawable', '');
  twin.setAttribute('aria-hidden', 'true');
  twin.inert = true;
  canvas.append(twin);

  let painted = false;
  const lens = { x: 0, y: 0, tx: 0, ty: 0, r: 0, on: false };
  let prev: HTMLCanvasElement | undefined;
  let wipe: { start: number; to: 'public' | 'ghost' } | undefined;

  const size = () => {
    const d = dpr();
    const h = host.offsetHeight;
    canvas.style.height = `${h}px`;
    const W = Math.round(canvas.clientWidth * d);
    const H = Math.round(h * d);
    if (canvas.width !== W || canvas.height !== H) {
      canvas.width = W;
      canvas.height = H;
    }
    canvas.requestPaint();
  };
  const ro = new ResizeObserver(size);
  ro.observe(canvas);
  ro.observe(host);

  const fail = () => {
    ro.disconnect();
    unwrap();
  };
  // If the browser claims support but never paints, put the DOM back.
  setTimeout(() => {
    if (!painted && document.visibilityState === 'visible') fail();
  }, 2500);

  const at = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    const d = dpr();
    lens.tx = (e.clientX - r.left) * d;
    lens.ty = (e.clientY - r.top) * d;
  };
  canvas.addEventListener('pointerenter', (e) => {
    if (e.pointerType === 'touch') return;
    at(e);
    if (!lens.on) {
      lens.x = lens.tx;
      lens.y = lens.ty;
    }
    lens.on = true;
    canvas.requestPaint();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') return;
    at(e);
    lens.on = true;
    canvas.requestPaint();
  });
  canvas.addEventListener('pointerleave', () => {
    lens.on = false;
    canvas.requestPaint();
  });

  function drawLens() {
    const d = dpr();
    const k = reduced() ? 1 : 0.28;
    lens.x += (lens.tx - lens.x) * k;
    lens.y += (lens.ty - lens.y) * k;
    const R = 62 * d;
    lens.r += ((lens.on ? R : 0) - lens.r) * (reduced() ? 1 : 0.22);
    if (lens.r < 0.5) {
      lens.r = 0;
      return false;
    }
    const ghost = mode() === 'ghost';
    const { x, y, r } = lens;
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.clip();
    if (ghost) {
      // X-ray: what the chain actually stores.
      ctx.fillStyle = '#070707';
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
      ctx.drawElementImage(twin, 0, 0, { preserveElementGeometry: true });
      ctx.fillStyle = 'rgba(240,185,11,0.07)';
      for (let yy = Math.floor((y - r) / (3 * d)) * 3 * d; yy < y + r; yy += 3 * d) ctx.fillRect(x - r, yy, r * 2, d);
    } else {
      // A bot's magnifier: anyone can zoom into anyone's order.
      ctx.fillStyle = '#121212';
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
      ctx.translate(x, y);
      ctx.scale(1.7, 1.7);
      ctx.translate(-x, -y);
      ctx.drawElementImage(host, 0, 0, { preserveElementGeometry: true });
    }
    ctx.restore();
    const c = ghost ? GOLD : RED;
    ctx.save();
    ctx.strokeStyle = c;
    ctx.lineWidth = 1.5 * d;
    ctx.shadowColor = c;
    ctx.shadowBlur = 16 * d;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.shadowBlur = 0;
    // Ticks: a crosshair for the bot, four marks for the X-ray.
    ctx.beginPath();
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2 + (ghost ? Math.PI / 4 : 0);
      ctx.moveTo(x + Math.cos(a) * (r + 3 * d), y + Math.sin(a) * (r + 3 * d));
      ctx.lineTo(x + Math.cos(a) * (r + (ghost ? 9 : 12) * d), y + Math.sin(a) * (r + (ghost ? 9 : 12) * d));
    }
    ctx.stroke();
    ctx.restore();
    return (
      Math.abs(lens.tx - lens.x) > 0.5 || Math.abs(lens.ty - lens.y) > 0.5 || Math.abs(lens.r - (lens.on ? R : 0)) > 0.5
    );
  }

  function drawWipe(now: number) {
    if (!wipe || !prev) return false;
    const d = dpr();
    const W = canvas.width;
    const H = canvas.height;
    const p = ease((now - wipe.start) / 750);
    const toGhost = wipe.to === 'ghost';
    // Ghost sweeps in from the left; the public view comes back from the right.
    const sx = toGhost ? p * W : (1 - p) * W;
    ctx.save();
    ctx.beginPath();
    if (toGhost) ctx.rect(sx, 0, W - sx, H);
    else ctx.rect(0, 0, sx, H);
    ctx.clip();
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(prev, 0, 0);
    ctx.restore();
    // The seam: a band of cipher glyphs riding a bright line.
    const c = toGhost ? GOLD : RED;
    const band = 26 * d;
    const fs = 11 * d;
    ctx.save();
    ctx.font = `${fs}px ${mono()}`;
    ctx.textBaseline = 'middle';
    for (let y = fs; y < H; y += fs * 1.25) {
      for (let i = 0; i < 3; i++) {
        const gx = sx + (toGhost ? -1 : 1) * (Math.random() * band);
        ctx.globalAlpha = 0.35 + Math.random() * 0.55;
        ctx.fillStyle = Math.random() > 0.3 ? c : '#fff';
        ctx.fillText(GLYPHS[(Math.random() * GLYPHS.length) | 0], gx, y);
      }
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = c;
    ctx.shadowColor = c;
    ctx.shadowBlur = 14 * d;
    ctx.fillRect(sx - d, 0, 2 * d, H);
    ctx.restore();
    if (p >= 1) {
      wipe = undefined;
      prev = undefined;
      return false;
    }
    return true;
  }

  canvas.onpaint = () => {
    try {
      if (!canvas.width || !canvas.height) return size();
      const now = performance.now();
      ctx.reset();
      ctx.drawElementImage(host, 0, 0);
      painted = true;
      const a = drawWipe(now);
      const b = drawLens();
      if (a || b) canvas.requestPaint();
    } catch {
      fail();
    }
  };
  size();

  return {
    before() {
      if (!painted || reduced() || !canvas.width) return;
      prev = document.createElement('canvas');
      prev.width = canvas.width;
      prev.height = canvas.height;
      prev.getContext('2d')!.drawImage(canvas, 0, 0);
    },
    switched(m) {
      if (prev) wipe = { start: performance.now(), to: m };
      canvas.requestPaint();
    },
    twin(html) {
      twin.innerHTML = html;
      // Same layout as the live ledger, so the X-ray lines up row for row.
      twin.classList.toggle('lens', host.classList.contains('lens'));
    },
  };
}

// ------------------------------------------------------------------ intro shatter

/**
 * Wraps the intro's public trade line. `seal()` reads the line's real pixels and turns them
 * into particles that fly up and settle as sealed bars, one bar per word.
 * Returns undefined when unsupported, so the caller keeps its text scramble.
 */
export function shatterLine(line: HTMLElement) {
  const w = wrap(line, 'hic-intro');
  if (!w) return;
  const { canvas, ctx, unwrap } = w;
  const PAD = 70;
  let painted = false;
  type P = { x: number; y: number; mx: number; my: number; tx: number; ty: number; c: string; delay: number };
  let parts: P[] | undefined;
  let bars: { x: number; w: number }[] = [];
  let start = 0;

  const size = () => {
    const d = dpr();
    const h = line.offsetHeight + PAD * 2;
    canvas.style.height = `${h}px`;
    canvas.style.margin = `${-PAD}px 0`;
    canvas.width = Math.round(canvas.clientWidth * d);
    canvas.height = Math.round(h * d);
    canvas.requestPaint();
  };
  const ro = new ResizeObserver(() => !parts && size());
  ro.observe(canvas);
  setTimeout(() => !painted && (ro.disconnect(), unwrap()), 1200);

  canvas.onpaint = () => {
    try {
      if (!canvas.width) return size();
      const d = dpr();
      if (!parts) {
        ctx.reset();
        ctx.drawElementImage(line, 0, PAD * d);
        painted = true;
        return;
      }
      const t = performance.now() - start;
      ctx.reset();
      let moving = false;
      const cy = (PAD + line.offsetHeight / 2) * d;
      for (const p of parts) {
        const k = Math.min(1, Math.max(0, (t - p.delay) / 800));
        if (k < 1) moving = true;
        const e = ease(k);
        // Quadratic path: start → lifted midpoint → bar.
        const u = 1 - e;
        const x = u * u * p.x + 2 * u * e * p.mx + e * e * p.tx;
        const y = u * u * p.y + 2 * u * e * p.my + e * e * p.ty;
        ctx.fillStyle = k > 0.35 ? GOLD : p.c;
        ctx.globalAlpha = 0.55 + 0.45 * e;
        ctx.fillRect(x, y, 1.6 * d, 1.6 * d);
      }
      // Once settled, the bars firm up.
      const settle = Math.min(1, Math.max(0, (t - 950) / 300));
      if (settle > 0) {
        ctx.globalAlpha = settle;
        ctx.fillStyle = GOLD;
        for (const b of bars) {
          ctx.beginPath();
          ctx.roundRect(b.x, cy - 6 * d, b.w, 12 * d, 2 * d);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
      if (moving || settle < 1) canvas.requestPaint();
    } catch {
      ro.disconnect();
      unwrap();
    }
  };
  size();

  return {
    /** Starts the shatter. Returns false if the pixels can't be read (the caller falls back). */
    seal(text: string): boolean {
      if (!painted) return false;
      let img: ImageData;
      try {
        img = ctx.getImageData(0, 0, canvas.width, canvas.height);
      } catch {
        return false;
      }
      const d = dpr();
      const W = canvas.width;
      const H = canvas.height;
      let step = Math.max(1, Math.round(d * 1.5));
      const pick = (s: number) => {
        const out: P[] = [];
        for (let y = 0; y < H; y += s)
          for (let x = 0; x < W; x += s) {
            const i = (y * W + x) * 4;
            if (img.data[i + 3] > 90 && img.data[i] + img.data[i + 1] + img.data[i + 2] > 180)
              out.push({
                x,
                y,
                mx: 0,
                my: 0,
                tx: 0,
                ty: 0,
                c: `rgb(${img.data[i]},${img.data[i + 1]},${img.data[i + 2]})`,
                delay: 0,
              });
          }
        return out;
      };
      let ps = pick(step);
      while (ps.length > 7000) ps = pick(++step);
      if (!ps.length) return false;
      // Bars follow the words: columns of ink separated by gaps wider than a space.
      const cols = new Set(ps.map((p) => Math.round(p.x / (4 * d))));
      const gap = Math.max(2, Math.round((parseFloat(getComputedStyle(line).fontSize) * 0.4) / 4));
      const sorted = [...cols].sort((a, b) => a - b);
      bars = [];
      let s0 = sorted[0];
      let last = s0;
      for (const c of sorted.slice(1).concat([Infinity])) {
        if (c - last > gap) {
          bars.push({ x: s0 * 4 * d, w: (last - s0 + 1) * 4 * d });
          s0 = c;
        }
        last = c;
      }
      const cy = (PAD + line.offsetHeight / 2) * d;
      for (const p of ps) {
        p.tx = p.x + (Math.random() - 0.5) * 2 * d;
        p.ty = cy + (Math.random() - 0.5) * 11 * d;
        p.mx = p.x + (Math.random() - 0.5) * 60 * d;
        p.my = p.y - (25 + Math.random() * 45) * d;
        p.delay = (p.x / W) * 320 + Math.random() * 100;
      }
      parts = ps;
      start = performance.now();
      // The DOM says what the canvas shows: the trade is sealed now.
      line.textContent = text;
      canvas.requestPaint();
      return true;
    },
  };
}
