// Home: what Ghost Agent is, shown rather than told.
// Built once and kept alive across the app's re-renders (render() re-mounts the same node),
// so the demo never restarts.
//
// The ledger in the hero is an illustration and says so on screen. Nothing here sends a
// transaction or claims one happened.

import { t } from './i18n';
import { reduced, revealOnScroll, scramble } from './fx';
import { TRACKS } from './tracks';
import { ledgerGlass, shatterLine, type Glass } from './canvasfx';

export type HomeCtx = {
  account: () => string | undefined;
  /** tBNB balance in wei; undefined until known. */
  gas: () => bigint;
  orders: () => number;
  isLocal: boolean;
  faucet: string;
  bot: string;
  connect: () => void;
};

const INTRO_KEY = 'ghostagent:intro:v2';
const pick = <T>(a: readonly T[]) => a[(Math.random() * a.length) | 0];
const hex = (n: number) => Array.from({ length: n }, () => '0123456789abcdef'[(Math.random() * 16) | 0]).join('');
const addr = () => `0x${hex(4)}…${hex(4)}`;

/** `ct` is a made-up ciphertext handle, shown by the X-ray lens where the chain would hold one. */
type Row = { who: string; buy: boolean; amt: number; px: number; ct: string; you?: boolean; bot?: boolean };

export function createHome(ctx: HomeCtx) {
  let root: HTMLElement | undefined;
  let mode: 'public' | 'ghost' = 'public';
  let rows: Row[] = [];
  let spot = 612.4;
  let streamTimer = 0;
  let heroVisible = true;
  let tick = 0;
  let glass: Glass | undefined;

  const newRow = (): Row => {
    spot += (Math.random() - 0.5) * 1.2;
    return {
      who: addr(),
      buy: Math.random() > 0.5,
      amt: +(0.2 + Math.random() * 9).toFixed(2),
      px: +spot.toFixed(1),
      ct: hex(24),
    };
  };
  let you: Row = { who: '', buy: true, amt: 2.5, px: 612.4, ct: hex(24), you: true };

  const fmtRow = (r: Row) => `${r.buy ? t('Buy') : t('Sell')} ${r.amt.toFixed(2)} BNB @ ${r.px.toFixed(1)}`;

  function rowHtml(r: Row, fresh = false) {
    const cls = ['lg-row', r.you ? 'you' : '', r.bot ? 'bot' : '', fresh ? 'fresh' : ''].join(' ');
    const who = r.bot ? t('MEV bot') : r.who;
    const open = mode === 'public' || (r.you && root?.querySelector('.ledger')?.classList.contains('lens'));
    const body = open
      ? `<span class="lg-val ${r.buy ? 'b' : 's'}">${fmtRow(r)}</span>`
      : `<span class="lg-seal" style="--w:${40 + ((r.amt * 7) % 45)}%"></span>`;
    const tag = r.bot
      ? `<span class="lg-tag warn">${t('jumped ahead of the order below')}</span>`
      : r.you
        ? `<span class="lg-tag">${mode === 'ghost' ? t('only you can see this') : t('your order')}</span>`
        : '';
    return `<li class="${cls}"${r.you ? ' tabindex="0"' : ''}><span class="lg-who mono">${who}</span>${body}${tag}</li>`;
  }

  function drawLedger(fresh = false) {
    const ul = root?.querySelector('.lg-rows');
    if (!ul) return;
    ul.innerHTML = rows.map((r, i) => rowHtml(r, fresh && i === 0)).join('');
    glass?.twin(twinHtml());
  }

  /** What the chain stores, for the X-ray lens: ciphertext for everyone, plaintext for you. */
  function twinHtml() {
    const head = root?.querySelector('.lg-head')?.outerHTML ?? '';
    const li = rows
      .map((r) =>
        r.you
          ? `<li class="lg-row you"><span class="lg-who mono">${r.who}</span><span class="lg-val ${r.buy ? 'b' : 's'}">${fmtRow(r)}</span><span class="lg-tag">${t('only you can see this')}</span></li>`
          : `<li class="lg-row"><span class="lg-who mono">${r.who}</span><span class="lg-val lg-ct">0x${r.ct}</span></li>`,
      )
      .join('');
    return `${head}<ul class="lg-rows">${li}</ul>`;
  }

  function push() {
    tick++;
    const r = newRow();
    // On a public chain a large order is visible in the mempool, so a bot can jump in front of it.
    if (mode === 'public' && tick % 3 === 0) {
      r.amt = +(12 + Math.random() * 20).toFixed(2);
      rows.unshift(r);
      rows.unshift({ ...newRow(), buy: r.buy, amt: +(r.amt * 0.6).toFixed(2), bot: true });
    } else rows.unshift(r);
    rows = rows.filter((x) => !x.you).slice(0, 5);
    rows.splice(2, 0, you);
    drawLedger(true);
  }

  function stream() {
    clearInterval(streamTimer);
    if (reduced()) return;
    streamTimer = window.setInterval(() => {
      if (heroVisible && document.visibilityState === 'visible') push();
    }, 2200);
  }

  function setMode(m: 'public' | 'ghost') {
    const was = mode;
    if (was !== m) glass?.before();
    mode = m;
    if (!root) return;
    if (m === 'ghost') rows = rows.filter((r) => !r.bot);
    root.querySelector('.ledger')!.className = `ledger ${m}`;
    root.querySelectorAll<HTMLElement>('[data-mode]').forEach((b) => {
      const on = b.dataset.mode === m;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    });
    root.querySelectorAll<HTMLElement>('[data-side]').forEach((s) => s.classList.toggle('on', s.dataset.side === m));
    const cap = root.querySelector('.lg-cap')!;
    cap.textContent =
      m === 'public'
        ? t('Anyone can read every order. Bots jump ahead of the big ones.')
        : t('Others see that you traded, not how much. Tap your row to see it.');
    drawLedger();
    if (was !== m) glass?.switched(m);
  }

  function setLens(on: boolean) {
    const l = root?.querySelector('.ledger');
    if (!l || mode !== 'ghost' || l.classList.contains('lens') === on) return;
    l.classList.toggle('lens', on);
    drawLedger();
    const v = root!.querySelector<HTMLElement>('.lg-row.you .lg-val');
    if (on && v) scramble(v, v.textContent ?? '', 500);
  }

  // ------------------------------------------------------------------ modules

  const MOD_ART: Record<string, string> = {
    swap: `<svg viewBox="0 0 160 90" class="art art-swap"><rect class="a1" x="14" y="24" width="44" height="10" rx="2"/><rect class="a2" x="14" y="44" width="30" height="10" rx="2"/><rect class="a3" x="14" y="64" width="52" height="10" rx="2"/><path class="ln" d="M70 49h24"/><rect class="tot" x="100" y="36" width="46" height="26" rx="4"/><text x="123" y="53" text-anchor="middle">1 price</text></svg>`,
    launch: `<svg viewBox="0 0 160 90" class="art art-launch"><rect class="b b1" x="18" y="50" width="14" height="28" rx="2"/><rect class="b b2" x="40" y="36" width="14" height="42" rx="2"/><rect class="b b3" x="62" y="58" width="14" height="20" rx="2"/><rect class="b b4" x="84" y="28" width="14" height="50" rx="2"/><path class="ln" d="M10 26h140" stroke-dasharray="4 4"/><text x="150" y="20" text-anchor="end">same price</text></svg>`,
    route: `<svg viewBox="0 0 160 90" class="art art-route"><circle class="coin" cx="20" cy="45" r="8"/><circle class="b" cx="62" cy="24" r="6"/><circle class="b" cx="62" cy="66" r="6"/><circle class="b" cx="100" cy="45" r="6"/><circle class="coin2" cx="140" cy="45" r="8"/><path class="ln" d="M28 45L56 26M68 26l26 16M68 64l26-16M106 45h26M28 45l28 19"/></svg>`,
    pay: `<svg viewBox="0 0 160 90" class="art art-pay"><circle class="coin" cx="24" cy="46" r="10"/><path class="shield" d="M80 18l22 8v18c0 14-10 24-22 28-12-4-22-14-22-28V26z"/><circle class="coin2" cx="136" cy="46" r="10"/><path class="ln" d="M36 46h20M104 46h20"/></svg>`,
  };

  const SHORT: Record<string, string> = {
    swap: t('Swap tokens. Nobody sees how much.'),
    launch: t('Launch a token with hidden bids. Everyone pays one price.'),
    pay: t('Pay anyone. Amounts and who paid whom stay hidden.'),
    route: t('Hide your IP address while you use the app.'),
    raise: t('Raise funds. Contributions stay hidden until the end.'),
  };

  function modulesHtml() {
    const live = TRACKS.filter((x) => x.live);
    return `<section class="mods" aria-labelledby="mods-h">
      <h2 id="mods-h">${t('What you can do')}</h2>
      <div class="mod-grid">${live
        .map(
          (m) => `<a class="mod" href="#${m.id}">
            ${MOD_ART[m.id] ?? ''}
            <b>${m.module}</b>
            <span>${SHORT[m.id] ?? t(m.pitch)}</span>
            <span class="mod-net ${m.mainnet ? 'main' : ''}">${m.id === 'route' ? t('Works with every module') : m.mainnet ? t('Real tokens') : t('Free test tokens')}</span>
          </a>`,
        )
        .join('')}</div>
    </section>`;
  }

  /** Three real steps, in order. */
  function howHtml() {
    const st = [
      [t('Type an amount'), t('Like any swap.')],
      [t('Your browser hides it'), t('It is encrypted before it leaves your device.')],
      [t('Only you can see the result'), t('The chain does the math without reading it.')],
    ];
    return `<section class="how" id="how" aria-labelledby="how-h">
      <h2 id="how-h">${t('How it works')}</h2>
      <ol>${st.map(([h, p]) => `<li><b>${h}</b><span>${p}</span></li>`).join('')}</ol>
    </section>`;
  }

  // ------------------------------------------------------------------ FAQ

  function faqHtml() {
    const qs: [string, string][] = [
      [
        t('What can other people see?'),
        t('Your wallet address and that you made a transaction. Not the amount, not the price, not who you paid.'),
      ],
      [
        t('Do I need real money?'),
        t('No for Swap and Launch: they use free test tokens. Pay moves real tokens, so start small.'),
      ],
      [t('Is it audited?'), t('Not yet. It is new software. The docs list what is hidden and the limits.')],
    ];
    return `<section class="faq" aria-labelledby="faq-h"><h2 id="faq-h">${t('Questions')}</h2>
      ${qs.map(([q, a]) => `<details><summary>${q}</summary><p>${a}</p></details>`).join('')}
      <p class="faq-more"><a href="#docs">${t('Read the docs')}</a></p>
    </section>`;
  }

  // ------------------------------------------------------------------ build

  function build() {
    you = { who: t('you'), buy: true, amt: 2.5, px: 612.4, ct: hex(24), you: true };
    rows = Array.from({ length: 4 }, newRow);
    rows.splice(2, 0, you);
    mode = 'public';
    const el = document.createElement('div');
    el.className = 'home';
    el.innerHTML = `
      <section class="hero2">
        <div class="h2-copy">
          <h1>${t('Hidden transactions on BNB Chain.')}</h1>
          <p>${t('Swap, launch and pay without anyone seeing how much.')}</p>
          <div class="h2-cta"><a class="btn" href="#swap">${t('Start trading')}</a><a class="btn ghost" href="#start">${t('Set up a wallet')}</a></div>
        </div>
        <figure class="h2-demo">
          <div class="mode-seg" role="group" aria-label="${t('Compare')}">
            <button data-mode="public" class="on" aria-pressed="true">${t('Normal chain')}</button>
            <button data-mode="ghost" aria-pressed="false">${t('Ghost Agent')}</button>
          </div>
          <div class="ledger public"><div class="lg-head"><span>${t('Live orders')}</span><span class="lg-live"><i></i>${t('example')}</span></div><ul class="lg-rows"></ul></div>
          <figcaption class="lg-cap"></figcaption>
        </figure>
      </section>
      ${howHtml()}
      ${modulesHtml()}
      ${faqHtml()}`;
    root = el;

    el.querySelectorAll<HTMLElement>('[data-mode]').forEach((b) =>
      b.addEventListener('click', () => setMode(b.dataset.mode as 'public' | 'ghost')),
    );
    const lg = el.querySelector<HTMLElement>('.ledger')!;
    lg.addEventListener('pointerover', (e) => setLens(!!(e.target as HTMLElement).closest('.lg-row.you')));
    lg.addEventListener('pointerleave', () => setLens(false));
    lg.addEventListener('focusin', (e) => setLens(!!(e.target as HTMLElement).closest('.lg-row.you')));
    lg.addEventListener('focusout', () => setLens(false));
    lg.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('.lg-row.you')) setLens(!lg.classList.contains('lens'));
    });
    setMode('public');
    return el;
  }

  /** Needs the node in the document (it measures), so it runs after the first mount. */
  function enhance() {
    const lg = root?.querySelector<HTMLElement>('.ledger');
    if (!lg || glass) return;
    glass = ledgerGlass(lg, () => mode);
    glass?.twin(twinHtml());
  }

  let observers: IntersectionObserver[] = [];
  function watch() {
    observers.forEach((o) => o.disconnect());
    observers = [];
    if (!root || !('IntersectionObserver' in window)) return;
    const hero = new IntersectionObserver(([e]) => (heroVisible = e.isIntersecting));
    hero.observe(root.querySelector('.h2-demo')!);
    observers.push(hero);
  }

  /** Nothing on Home depends on wallet state any more; kept so callers stay simple. */
  function update() {}

  return {
    /** The live home node. Mount it wherever render() leaves the slot. */
    mount(slot: Element) {
      const first = !root;
      if (first) build();
      slot.replaceWith(root!);
      if (first) {
        glass = undefined;
        enhance();
        watch();
        stream();
        revealOnScroll(root!);
      }
      update();
    },
    update,
    /** Language changed: build again next mount. */
    reset() {
      clearInterval(streamTimer);
      observers.forEach((o) => o.disconnect());
      root = undefined;
      glass = undefined;
    },
  };
}

/** First-visit intro: a public trade turns into a hidden one. Skippable; never shown under reduced motion. */
export function intro() {
  try {
    if (localStorage.getItem(INTRO_KEY) || reduced()) return;
    localStorage.setItem(INTRO_KEY, '1');
  } catch {
    return;
  }
  const line = `${addr()} ${t('bought')} 4,200 BNB @ 611.8`;
  const el = document.createElement('div');
  el.className = 'intro';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'Ghost Agent');
  el.innerHTML = `<div class="in-stage">
      <p class="in-line mono">${line}</p>
      <p class="in-sub"><span class="a">${t('Everyone can see this.')}</span><span class="b">${t('Now nobody can.')}</span></p>
      <div class="in-brand"><img src="./logo.svg" alt="" width="64" height="64"/><b>Ghost Agent</b><span>${t('Hidden transactions on BNB Chain.')}</span><a class="btn in-go" href="#swap">${t('Start trading')}</a></div>
    </div>
    <button class="in-skip">${t('Skip')}</button>`;
  document.body.append(el);
  let done = false;
  const timers: number[] = [];
  const close = () => {
    if (done) return;
    done = true;
    timers.forEach(clearTimeout);
    el.classList.add('out');
    setTimeout(() => el.remove(), 450);
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
  document.addEventListener('keydown', onKey);
  el.addEventListener('click', close);
  el.querySelector('.in-go')!.addEventListener('click', close);
  el.querySelector<HTMLButtonElement>('.in-skip')!.focus();
  const ln = el.querySelector<HTMLElement>('.in-line')!;
  // Where the browser can draw HTML into a canvas, the line's real pixels shatter into the seal.
  const shatter = shatterLine(ln);
  timers.push(
    window.setTimeout(() => {
      const seal = Array.from(line, (c) => (c === ' ' ? ' ' : '▚▞▙▟▛▜'[(Math.random() * 6) | 0])).join('');
      const shattered = shatter?.seal(seal);
      el.classList.add('p2');
      if (!shattered) scramble(ln, seal, 800);
    }, 1400),
    window.setTimeout(() => el.classList.add('p3'), 2900),
    window.setTimeout(close, 7000),
  );
}
