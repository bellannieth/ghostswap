/**
 * Motion layer. Everything here is decoration on top of real state:
 * nothing in this file decides whether an action worked.
 *
 * - Respects prefers-reduced-motion (checked live, so toggling the OS setting applies at once).
 * - The background field pauses when the tab is hidden and draws once, statically, under reduced motion.
 * - The app re-renders by replacing innerHTML, so anything that should animate once
 *   (a decrypted value) is tracked by key in `played`.
 */

const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
export const reduced = () => mq.matches;

const GLYPHS = '0123456789abcdef';
const CIPHER = '▚▞▙▟▛▜░▒';

/** Scrambles an element's text through ciphertext glyphs, then settles on `text`. */
export function scramble(el: HTMLElement, text = el.textContent ?? '', ms = 650) {
  if (reduced()) {
    el.textContent = text;
    return;
  }
  const start = performance.now();
  const step = (now: number) => {
    // rAF timestamps can be a little earlier than performance.now() at the call: clamp to 0..1.
    const p = Math.max(0, Math.min(1, (now - start) / ms));
    const fixed = Math.floor(text.length * p);
    let out = text.slice(0, fixed);
    for (let i = fixed; i < text.length; i++) {
      const c = text[i];
      out += c === ' ' || c === ',' || c === '.' ? c : (p < 0.5 ? CIPHER : GLYPHS)[(Math.random() * 8) | 0];
    }
    el.textContent = out;
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

const played = new Set<string>();
/** Plays the decrypt animation once per revealed value (keyed by data-h). */
export function scrambleNew(root: ParentNode) {
  root.querySelectorAll<HTMLElement>('.revealed[data-h]').forEach((el) => {
    const k = el.dataset.h!;
    if (played.has(k)) return;
    played.add(k);
    scramble(el, el.textContent ?? '');
  });
}

/** Adds `.in` to [data-rv] elements as they scroll into view, once. */
let io: IntersectionObserver | undefined;
export function revealOnScroll(root: ParentNode) {
  const els = root.querySelectorAll<HTMLElement>('[data-rv]:not(.in)');
  if (reduced() || !('IntersectionObserver' in window)) {
    els.forEach((el) => el.classList.add('in'));
    return;
  }
  io ??= new IntersectionObserver(
    (entries) =>
      entries.forEach((e) => {
        if (e.isIntersecting) {
          e.target.classList.add('in');
          io!.unobserve(e.target);
        }
      }),
    { rootMargin: '0px 0px -12% 0px' },
  );
  els.forEach((el) => io!.observe(el));
}

/** Brief gold pulse on a target (used when a guide step scrolls to a card). */
export function spotlight(el: Element | null) {
  if (!el) return;
  el.scrollIntoView({ behavior: reduced() ? 'auto' : 'smooth', block: 'center' });
  el.classList.remove('spot');
  void (el as HTMLElement).offsetWidth;
  el.classList.add('spot');
  setTimeout(() => el.classList.remove('spot'), 1800);
}

/** Press ripple on buttons; delegated, so it survives re-renders. */
function ripples() {
  document.addEventListener('pointerdown', (e) => {
    if (reduced()) return;
    const b = (e.target as HTMLElement).closest<HTMLElement>('.btn, .icon-btn, .chip-btn');
    if (!b || (b as HTMLButtonElement).disabled) return;
    const r = b.getBoundingClientRect();
    const s = document.createElement('span');
    s.className = 'ripple';
    const d = Math.max(r.width, r.height) * 2;
    s.style.cssText = `width:${d}px;height:${d}px;left:${e.clientX - r.left - d / 2}px;top:${e.clientY - r.top - d / 2}px`;
    b.append(s);
    setTimeout(() => s.remove(), 600);
  });
}

/**
 * Background: a sparse field of hex glyphs drifting upward. Near the pointer they
 * turn gold and settle into readable digits, everywhere else they stay dim ciphertext.
 * About 90 glyphs at 30fps; costs well under 1ms a frame.
 */
function field() {
  const c = document.createElement('canvas');
  c.className = 'bg-field';
  c.setAttribute('aria-hidden', 'true');
  document.body.prepend(c);
  const g = c.getContext('2d');
  if (!g) return;
  let w = 0,
    h = 0,
    dpr = 1;
  let mx = -999,
    my = -999;
  type P = { x: number; y: number; v: number; ch: string; a: number };
  let ps: P[] = [];
  const seed = () => {
    const n = Math.round(Math.min(110, (w * h) / 14000));
    ps = Array.from({ length: n }, () => ({
      x: Math.random() * w,
      y: Math.random() * h,
      v: 0.15 + Math.random() * 0.35,
      ch: CIPHER[(Math.random() * 8) | 0],
      a: 0.05 + Math.random() * 0.08,
    }));
  };
  const size = () => {
    dpr = Math.min(2, window.devicePixelRatio || 1);
    w = window.innerWidth;
    h = window.innerHeight;
    c.width = w * dpr;
    c.height = h * dpr;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    seed();
    draw(false);
  };
  const draw = (move: boolean) => {
    g.clearRect(0, 0, w, h);
    g.font = '13px "IBM Plex Mono", monospace';
    for (const p of ps) {
      if (move) {
        p.y -= p.v;
        if (p.y < -10) {
          p.y = h + 10;
          p.x = Math.random() * w;
        }
        if (Math.random() < 0.004) p.ch = CIPHER[(Math.random() * 8) | 0];
      }
      const d = Math.hypot(p.x - mx, p.y - my);
      const near = d < 140 ? 1 - d / 140 : 0;
      g.fillStyle = near ? `rgba(240,185,11,${(p.a + near * 0.55).toFixed(3)})` : `rgba(240,185,11,${p.a.toFixed(3)})`;
      g.fillText(near > 0.35 ? GLYPHS[(p.x | 0) % 16] : p.ch, p.x, p.y);
    }
  };
  let last = 0;
  let raf = 0;
  const loop = (t: number) => {
    raf = requestAnimationFrame(loop);
    if (t - last < 33) return;
    last = t;
    draw(true);
  };
  const start = () => {
    cancelAnimationFrame(raf);
    if (!reduced() && document.visibilityState === 'visible') raf = requestAnimationFrame(loop);
    else draw(false);
  };
  window.addEventListener('resize', size);
  window.addEventListener(
    'pointermove',
    (e) => {
      mx = e.clientX;
      my = e.clientY;
    },
    { passive: true },
  );
  document.addEventListener('visibilitychange', start);
  mq.addEventListener?.('change', start);
  size();
  start();
}

export function initFx() {
  ripples();
  field();
}
