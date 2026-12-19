// Home: what Ghost Agent is, shown rather than told.
// Built once and kept alive across the app's re-renders (render() re-mounts the same node),
// so animations and scroll state never restart. Only `update()` touches it afterwards,
// and only to reflect real wallet state in the "Get started" steps.
//
// The ledger in the hero is an illustration and says so on screen. Nothing here sends a
// transaction or claims one happened.

import { t } from './i18n';
import { reduced, revealOnScroll, scramble } from './fx';
import { TRACKS } from './tracks';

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

const INTRO_KEY = 'ghostagent:intro:v1';
const pick = <T>(a: readonly T[]) => a[(Math.random() * a.length) | 0];
const hex = (n: number) => Array.from({ length: n }, () => '0123456789abcdef'[(Math.random() * 16) | 0]).join('');
const addr = () => `0x${hex(4)}…${hex(4)}`;

type Row = { who: string; buy: boolean; amt: number; px: number; you?: boolean; bot?: boolean };

export function createHome(ctx: HomeCtx) {
  let root: HTMLElement | undefined;
  let mode: 'public' | 'ghost' = 'public';
  let rows: Row[] = [];
  let spot = 612.4;
  let streamTimer = 0;
  let heroVisible = true;
  let tick = 0;

  const newRow = (): Row => {
    spot += (Math.random() - 0.5) * 1.2;
    return { who: addr(), buy: Math.random() > 0.5, amt: +(0.2 + Math.random() * 9).toFixed(2), px: +spot.toFixed(1) };
  };
  let you: Row = { who: '', buy: true, amt: 2.5, px: 612.4, you: true };

  const fmtRow = (r: Row) => `${r.buy ? t('Buy') : t('Sell')} ${r.amt.toFixed(2)} BNB @ ${r.px.toFixed(1)}`;

  function rowHtml(r: Row, fresh = false) {
    const cls = ['lg-row', r.you ? 'you' : '', r.bot ? 'bot' : '', fresh ? 'fresh' : ''].join(' ');
    const who = r.bot ? t('MEV bot') : r.who;
    const open = mode === 'public' || (r.you && root?.querySelector('.ledger')?.classList.contains('lens'));
    const body = open
      ? `<span class="lg-val ${r.buy ? 'b' : 's'}">${fmtRow(r)}</span>`
      : `<span class="lg-seal" style="--w:${40 + ((r.amt * 7) % 45)}%"></span>`;
    const tag = r.bot
      ? `<span class="lg-tag warn">${t('front-ran the order below')}</span>`
      : r.you
        ? `<span class="lg-tag">${mode === 'ghost' ? t('only your key opens this') : t('your order')}</span>`
        : '';
    return `<li class="${cls}"${r.you ? ' tabindex="0"' : ''}><span class="lg-who mono">${who}</span>${body}${tag}</li>`;
  }

  function drawLedger(fresh = false) {
    const ul = root?.querySelector('.lg-rows');
    if (!ul) return;
    ul.innerHTML = rows.map((r, i) => rowHtml(r, fresh && i === 0)).join('');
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
        ? t('Everyone can read every order, so bots jump in front of the big ones.')
        : t('Strangers see that you traded, not what. Hover or tap your row to open it with your key.');
    drawLedger();
  }

  function setLens(on: boolean) {
    const l = root?.querySelector('.ledger');
    if (!l || mode !== 'ghost' || l.classList.contains('lens') === on) return;
    l.classList.toggle('lens', on);
    drawLedger();
    const v = root!.querySelector<HTMLElement>('.lg-row.you .lg-val');
    if (on && v) scramble(v, v.textContent ?? '', 500);
  }

  // ------------------------------------------------------------------ story

  const steps = () => [
    {
      h: t('You type an order'),
      p: t(
        'Say you want to buy 2.5 gBNB. On a normal exchange contract, this exact line would sit in public view until it fills.',
      ),
    },
    {
      h: t('Your browser encrypts it'),
      p: t(
        'Before anything is sent, the amount is turned into ciphertext on your own device, using Zama’s fully homomorphic encryption. The chain only ever receives the ciphertext.',
      ),
    },
    {
      h: t('The contract adds sealed orders together'),
      p: t(
        'Orders wait in a batch. The contract sums them while they are still encrypted: it can do math on numbers it cannot read.',
      ),
    },
    {
      h: t('One price comes out. Only you open your fill.'),
      p: t(
        'Only the batch totals are decrypted, which sets one fair price for everyone. Your own fill stays sealed until you sign to see it.',
      ),
    },
  ];

  function stage() {
    return `<div class="stage" data-step="0" aria-hidden="true">
      <div class="stg-dev"><span class="stg-dev-l mono">${t('your browser')}</span>
        <div class="stg-order"><span class="o-plain mono">${t('Buy')} 2.50 gBNB</span><span class="o-cipher mono">0x8c4f91e2…7be19a</span></div>
      </div>
      <div class="stg-wire"><i></i></div>
      <div class="stg-chain"><span class="stg-dev-l mono">${t('BNB Chain')}</span>
        <div class="stg-batch">
          <span class="chip c1"></span><span class="chip c2"></span><span class="chip c3 me"></span><span class="chip c4"></span>
          <span class="stg-sum mono">Σ ▚▞▙▟▛▜</span>
        </div>
        <div class="stg-out">
          <div><small>${t('Clearing price, public')}</small><b class="mono">612.40</b></div>
          <div class="mine"><small>${t('Your fill, only you')}</small><b class="mono">2.50 gBNB</b></div>
        </div>
      </div>
    </div>`;
  }

  function storyHtml() {
    return `<section class="story" id="how" aria-labelledby="how-h">
      <div class="story-head" data-rv>
        <h2 id="how-h">${t('How one order stays private')}</h2>
        <p>${t('Scroll, or pick a step. The picture on the right follows along.')}</p>
      </div>
      <div class="story-grid">
        <ol class="story-steps">${steps()
          .map(
            (s, i) =>
              `<li class="st ${i === 0 ? 'on' : ''}" data-st="${i}"><button class="st-btn" data-goto="${i}"><span class="st-n mono">${i + 1}</span><span><b>${s.h}</b><span class="st-p">${s.p}</span></span></button></li>`,
          )
          .join('')}</ol>
        <div class="story-pin">${stage()}
          <div class="stg-dots" role="tablist" aria-label="${t('Steps')}">${steps()
            .map(
              (s, i) =>
                `<button role="tab" aria-selected="${i === 0}" data-goto="${i}" aria-label="${s.h}" class="${i === 0 ? 'on' : ''}"></button>`,
            )
            .join('')}</div>
        </div>
      </div>
    </section>`;
  }

  let curStep = 0;
  function setStep(i: number) {
    if (!root || i === curStep) return;
    curStep = i;
    const st = root.querySelector<HTMLElement>('.stage')!;
    st.dataset.step = String(i);
    root.querySelectorAll('.st').forEach((el, k) => el.classList.toggle('on', k === i));
    root.querySelectorAll<HTMLElement>('.stg-dots button').forEach((b, k) => {
      b.classList.toggle('on', k === i);
      b.setAttribute('aria-selected', String(k === i));
    });
    if (i === 1) {
      const c = root.querySelector<HTMLElement>('.o-cipher');
      if (c) scramble(c, '0x8c4f91e2…7be19a', 700);
    }
  }

  // ------------------------------------------------------------------ modules

  const MOD_ART: Record<string, string> = {
    swap: `<svg viewBox="0 0 160 90" class="art art-swap"><rect class="a1" x="14" y="24" width="44" height="10" rx="2"/><rect class="a2" x="14" y="44" width="30" height="10" rx="2"/><rect class="a3" x="14" y="64" width="52" height="10" rx="2"/><path class="ln" d="M70 49h24"/><rect class="tot" x="100" y="36" width="46" height="26" rx="4"/><text x="123" y="53" text-anchor="middle">1 price</text></svg>`,
    launch: `<svg viewBox="0 0 160 90" class="art art-launch"><rect class="b b1" x="18" y="50" width="14" height="28" rx="2"/><rect class="b b2" x="40" y="36" width="14" height="42" rx="2"/><rect class="b b3" x="62" y="58" width="14" height="20" rx="2"/><rect class="b b4" x="84" y="28" width="14" height="50" rx="2"/><path class="ln" d="M10 26h140" stroke-dasharray="4 4"/><text x="150" y="20" text-anchor="end">same price</text></svg>`,
    route: `<svg viewBox="0 0 160 90" class="art art-route"><circle class="coin" cx="20" cy="45" r="8"/><circle class="b" cx="62" cy="24" r="6"/><circle class="b" cx="62" cy="66" r="6"/><circle class="b" cx="100" cy="45" r="6"/><circle class="coin2" cx="140" cy="45" r="8"/><path class="ln" d="M28 45L56 26M68 26l26 16M68 64l26-16M106 45h26M28 45l28 19"/></svg>`,
    pay: `<svg viewBox="0 0 160 90" class="art art-pay"><circle class="coin" cx="24" cy="46" r="10"/><path class="shield" d="M80 18l22 8v18c0 14-10 24-22 28-12-4-22-14-22-28V26z"/><circle class="coin2" cx="136" cy="46" r="10"/><path class="ln" d="M36 46h20M104 46h20"/></svg>`,
  };

  function modulesHtml() {
    const live = TRACKS.filter((x) => x.live);
    return `<section class="mods" aria-labelledby="mods-h">
      <h2 id="mods-h" data-rv>${t('Pick what you want to keep private')}</h2>
      <div class="mod-grid">${live
        .map(
          (m) => `<a class="mod" href="#${m.id}" data-rv>
            ${MOD_ART[m.id] ?? ''}
            <b>${m.module}</b>
            <span>${t(m.pitch)}</span>
            <span class="mod-net ${m.mainnet ? 'main' : ''}">${m.id === 'route' ? t('Hides your IP address, on every module') : m.mainnet ? t('Real tokens on BNB Chain') : t('Free test tokens on BSC Testnet')}</span>
            <span class="mod-go">${t('Open {m}', { m: m.module })}</span>
          </a>`,
        )
        .join('')}</div>
    </section>`;
  }

  // ------------------------------------------------------------------ get started

  function startHtml() {
    return `<section class="start" aria-labelledby="start-h" data-rv>
      <h2 id="start-h">${t('Try it in three steps')}</h2>
      <p>${t('Ghost Swap runs on BSC Testnet, so everything here is free. These steps tick off from your real wallet state.')}</p>
      <div class="start-bar"><i></i></div>
      <ol class="start-steps"></ol>
    </section>`;
  }

  function startSteps() {
    const acct = ctx.account();
    const gasOk = ctx.isLocal || ctx.gas() >= 2_000_000_000_000_000n;
    const ordered = ctx.orders() > 0;
    const steps = [
      {
        done: !!acct,
        h: t('Connect a wallet'),
        p: acct ? t('Connected.') : t('MetaMask, Binance Wallet, OKX and others work. Nothing is sent by connecting.'),
        a: acct ? '' : `<button class="btn sm" data-hact="connect">${t('Connect wallet')}</button>`,
      },
      {
        done: !!acct && gasOk,
        h: t('Get free test gas'),
        p: t('Testnet BNB pays the network fee. The Telegram bot has no requirements.'),
        a: `<a class="btn ghost sm" href="${ctx.bot}" target="_blank" rel="noopener">@faucet_trade_bot ↗</a><a class="btn ghost sm" href="${ctx.faucet}" target="_blank" rel="noopener">${t('BNB Chain faucet')} ↗</a>`,
      },
      {
        done: ordered,
        h: t('Place a sealed order'),
        p: ordered
          ? t('You have sealed orders. Open Ghost Swap to follow them.')
          : t('Claim test tokens there in one click, then trade. Everyone else sees a gold bar.'),
        a: `<a class="btn sm" href="#swap">${t('Open Ghost Swap')}</a>`,
      },
    ];
    return steps;
  }

  function update() {
    if (!root) return;
    const steps = startSteps();
    const ol = root.querySelector('.start-steps')!;
    const firstOpen = steps.findIndex((s) => !s.done);
    ol.innerHTML = steps
      .map(
        (s, i) =>
          `<li class="${s.done ? 'done' : i === firstOpen ? 'now' : ''}"><span class="ss-mark" aria-hidden="true">${s.done ? '✓' : i + 1}</span><div><b>${s.h}</b><span>${s.p}</span>${s.done && i < 2 ? '' : `<div class="ss-act">${s.a}</div>`}</div><span class="sr">${s.done ? t('Done') : t('Not done yet')}</span></li>`,
      )
      .join('');
    const n = steps.filter((s) => s.done).length;
    root.querySelector<HTMLElement>('.start-bar i')!.style.width = `${(n / steps.length) * 100}%`;
    ol.querySelectorAll<HTMLElement>('[data-hact="connect"]').forEach((b) => b.addEventListener('click', ctx.connect));
  }

  // ------------------------------------------------------------------ FAQ

  function faqHtml() {
    const qs: [string, string][] = [
      [
        t('What is Ghost Agent?'),
        t(
          'A set of apps on BNB Chain that keep your numbers private: how much you trade, bid or pay. Each one is a real smart contract flow, not a demo.',
        ),
      ],
      [
        t('What can other people still see?'),
        t(
          'Your wallet address and that you did something (placed an order, sent a payment). Not the amount, not the direction, not the price you asked for.',
        ),
      ],
      [
        t('Who can decrypt my numbers?'),
        t(
          'Only you, by signing a request with your wallet. Batch totals are decrypted publicly by Zama’s network so anyone can check the settlement.',
        ),
      ],
      [
        t('Do I need real money?'),
        t(
          'No for Ghost Swap and Ghost Launch: they use free test tokens on BSC Testnet. Ghost Pay is different: it moves real tokens on BNB Chain through AnomaPay.',
        ),
      ],
      [
        t('Is it audited?'),
        t(
          'No. It is new software. Start with test tokens, and with small amounts on Ghost Pay. The docs list what is private and where the limits are.',
        ),
      ],
    ];
    return `<section class="faq" aria-labelledby="faq-h"><h2 id="faq-h" data-rv>${t('Questions people ask first')}</h2>
      ${qs.map(([q, a]) => `<details data-rv><summary>${q}</summary><p>${a}</p></details>`).join('')}
      <p class="faq-more"><a href="#docs">${t('Read the docs')}</a></p>
    </section>`;
  }

  // ------------------------------------------------------------------ build

  function build() {
    you = { who: t('you'), buy: true, amt: 2.5, px: 612.4, you: true };
    rows = Array.from({ length: 4 }, newRow);
    rows.splice(2, 0, you);
    mode = 'public';
    curStep = 0;
    const el = document.createElement('div');
    el.className = 'home';
    el.innerHTML = `
      <section class="hero2">
        <div class="h2-copy">
          <h1>${t('Trade, launch and pay on BNB Chain without showing your hand.')}</h1>
          <p>${t('On a normal blockchain anyone can read your trade size, your bid and who you paid. Ghost Agent encrypts those numbers in your browser first. The chain can still do the math, but nobody can read them.')}</p>
          <div class="h2-cta"><a class="btn" href="#start">${t('Get started')}</a><button class="btn ghost" data-hact="how">${t('See how it works')}</button></div>
        </div>
        <figure class="h2-demo">
          <div class="mode-seg" role="group" aria-label="${t('Compare')}">
            <button data-mode="public" class="on" aria-pressed="true">${t('Public chain')}</button>
            <button data-mode="ghost" aria-pressed="false">${t('With Ghost Agent')}</button>
          </div>
          <div class="ledger public"><div class="lg-head mono"><span>${t('Order feed')}</span><span class="lg-live"><i></i>${t('illustration')}</span></div><ul class="lg-rows"></ul></div>
          <figcaption class="lg-cap"></figcaption>
          <div class="sides">
            <button class="side-x on" data-side="public" data-mode="public"><b>${t('Public chain')}</b>
              <span>${t('Bots read your order and trade ahead of it.')}</span><span>${t('Anyone can copy your strategy.')}</span><span>${t('Every payment you make is public forever.')}</span></button>
            <button class="side-x" data-side="ghost" data-mode="ghost"><b>${t('With Ghost Agent')}</b>
              <span>${t('Amounts are encrypted before they leave your browser.')}</span><span>${t('Contracts compute on the encrypted numbers.')}</span><span>${t('Only your wallet can open your results.')}</span></button>
          </div>
        </figure>
      </section>
      ${storyHtml()}
      ${modulesHtml()}
      ${startHtml()}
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
    el.querySelector('[data-hact="how"]')!.addEventListener('click', () =>
      el.querySelector('#how')!.scrollIntoView({ behavior: reduced() ? 'auto' : 'smooth' }),
    );
    el.querySelectorAll<HTMLElement>('[data-goto]').forEach((b) =>
      b.addEventListener('click', () => {
        const i = Number(b.dataset.goto);
        setStep(i);
        const target = el.querySelector(`.st[data-st="${i}"]`);
        target?.scrollIntoView({ behavior: reduced() ? 'auto' : 'smooth', block: 'center' });
      }),
    );

    setMode('public');
    update();
    return el;
  }

  let observers: IntersectionObserver[] = [];
  function watch() {
    observers.forEach((o) => o.disconnect());
    observers = [];
    if (!root || !('IntersectionObserver' in window)) return;
    const hero = new IntersectionObserver(([e]) => (heroVisible = e.isIntersecting));
    hero.observe(root.querySelector('.h2-demo')!);
    // The step whose middle crosses the centre band of the screen drives the stage.
    const st = new IntersectionObserver(
      (es) =>
        es.forEach((e) => {
          if (e.isIntersecting) setStep(Number((e.target as HTMLElement).dataset.st));
        }),
      { rootMargin: '-45% 0px -45% 0px' },
    );
    root.querySelectorAll('.st').forEach((s) => st.observe(s));
    observers.push(hero, st);
  }

  return {
    /** The live home node. Mount it wherever render() leaves the slot. */
    mount(slot: Element) {
      const first = !root;
      if (first) build();
      slot.replaceWith(root!);
      if (first) {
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
    },
  };
}

/** First-visit intro: a public trade line turns into ciphertext and the ghost appears. Skippable; never shown under reduced motion. */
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
      <p class="in-sub">${t('This is what a normal blockchain shows everyone.')}</p>
      <div class="in-brand"><img src="./logo.svg" alt="" width="72" height="72"/><b>GHOST AGENT</b><span>${t('Your numbers, sealed.')}</span><a class="btn in-go" href="#start">${t('Get started')}</a></div>
    </div>
    <button class="in-skip">${t('Skip intro')}</button>`;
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
  timers.push(
    window.setTimeout(() => {
      el.classList.add('p2');
      const seal = Array.from(line, (c) => (c === ' ' ? ' ' : '▚▞▙▟▛▜'[(Math.random() * 6) | 0])).join('');
      scramble(ln, seal, 900);
    }, 1300),
    window.setTimeout(() => el.classList.add('p3'), 2600),
    window.setTimeout(close, 6500),
  );
}
