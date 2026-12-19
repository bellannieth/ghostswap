// Get started (#start): a one-question-per-screen onboarding with a ghost who watches the cursor.
// Each step advances only on real state (a connected account, a real tBNB balance); the
// mascot celebrates those, never anything it can't see. Built once and kept alive across
// re-renders, like Home.

import { t } from './i18n';
import { reduced } from './fx';

export type StartCtx = {
  account: () => string | undefined;
  gas: () => bigint;
  gasKnown: () => boolean;
  isLocal: boolean;
  faucet: string;
  bot: string;
  connect: () => void;
  short: (a: string) => string;
};

type Goal = 'swap' | 'launch' | 'pay';
const GOAL_KEY = 'ghostagent:start:goal';

const GHOST = `<svg class="gh" viewBox="0 0 120 130" aria-hidden="true">
  <path class="gh-body" d="M60 6C31 6 12 28 12 58v58c0 5 6 7 9 3l8-9 9 10c2 2 5 2 7 0l8-10 7 10c2 2 5 2 7 0l8-10 8 10c2 2 5 2 7 0l9-10 8 9c3 4 9 2 9-3V58C108 28 89 6 60 6z"/>
  <g class="gh-eye" transform="translate(44 54)"><ellipse rx="9" ry="11" fill="#0a0a0a"/><circle class="gh-pupil" r="4" fill="#f2f2f2"/></g>
  <g class="gh-eye" transform="translate(76 54)"><ellipse rx="9" ry="11" fill="#0a0a0a"/><circle class="gh-pupil" r="4" fill="#f2f2f2"/></g>
  <path class="gh-mouth" d="M52 80q8 7 16 0" fill="none" stroke="#0a0a0a" stroke-width="3.5" stroke-linecap="round"/>
</svg>`;

export function createStart(ctx: StartCtx) {
  let root: HTMLElement | undefined;
  let goal: Goal | undefined;
  let step = 0;
  let lastDone = -1;
  try {
    goal = (localStorage.getItem(GOAL_KEY) as Goal) || undefined;
  } catch {
    /* storage unavailable */
  }

  const goals = (): { id: Goal; h: string; p: string; icon: string }[] => [
    { id: 'swap', h: t('My trades'), p: t('Swap without showing your size or direction.'), icon: '⇄' },
    {
      id: 'launch',
      h: t('My bids in a token launch'),
      p: t('Bid in a fair launch where nobody sees your bid.'),
      icon: '▲',
    },
    { id: 'pay', h: t('My payments'), p: t('Pay people without the world seeing who or how much.'), icon: '◎' },
  ];
  const appName = () => (goal === 'launch' ? 'Ghost Launch' : goal === 'pay' ? 'Ghost Pay' : 'Ghost Swap');
  const gasOk = () => ctx.isLocal || ctx.gas() >= 2_000_000_000_000_000n;

  /** How far real state lets you go: 0 choose, 1 connect, 2 gas, 3 ready. */
  function reachable() {
    if (!goal) return 0;
    if (!ctx.account()) return 1;
    if (goal !== 'pay' && !gasOk()) return 2;
    return 3;
  }

  function screen(i: number) {
    const acct = ctx.account();
    if (i === 0)
      return `<h1>${t('What do you want to keep private?')}</h1>
        <p class="sg-sub">${t('Pick one. You can try the others any time.')}</p>
        <div class="sg-goals">${goals()
          .map(
            (g) =>
              `<button class="sg-goal ${goal === g.id ? 'on' : ''}" data-goal="${g.id}"><span class="sg-ic" aria-hidden="true">${g.icon}</span><b>${g.h}</b><span>${g.p}</span></button>`,
          )
          .join('')}</div>`;
    if (i === 1)
      return `<h1>${acct ? t('Wallet connected') : t('Connect your wallet')}</h1>
        <p class="sg-sub">${
          acct
            ? t('Signed in as {a}. Nothing was sent.', { a: `<span class="mono">${ctx.short(acct)}</span>` })
            : t(
                'Your wallet is your login. Connecting only shares your address: it cannot move funds without your approval.',
              )
        }</p>
        ${acct ? `<button class="btn sg-big" data-snext>${t('Continue')}</button>` : `<button class="btn sg-big" data-sconnect>${t('Connect wallet')}</button>`}
        <p class="sg-tip">${t('Never type your seed phrase into any website, including this one.')}</p>`;
    if (i === 2) {
      if (goal === 'pay')
        return `<h1>${t('Ghost Pay uses real tokens')}</h1>
          <p class="sg-sub">${t('It runs on BNB Chain mainnet through AnomaPay, which is in beta. Start with a small amount of USDT or USDC you can afford to test with.')}</p>
          <button class="btn sg-big" data-snext>${t('I understand')}</button>`;
      const known = ctx.gasKnown();
      const n = Number(ctx.gas()) / 1e18;
      return `<h1>${gasOk() ? t('You have test gas') : t('Grab some free test gas')}</h1>
        <p class="sg-sub">${t('{m} runs on BSC Testnet. Network fees are paid in tBNB, which is free and worth nothing.', { m: appName() })}</p>
        <div class="sg-gas"><small>${t('Your tBNB')}</small><b class="mono">${known ? n.toFixed(4) : '…'}</b><span class="sg-gas-bar"><i style="width:${Math.min(100, (n / 0.002) * 100)}%"></i></span></div>
        ${
          gasOk()
            ? `<button class="btn sg-big" data-snext>${t('Continue')}</button>`
            : `<div class="sg-row"><a class="btn" href="${ctx.bot}" target="_blank" rel="noopener">@faucet_trade_bot ↗</a><a class="btn ghost" href="${ctx.faucet}" target="_blank" rel="noopener">${t('BNB Chain faucet')} ↗</a></div>
              <p class="sg-tip">${t('This screen checks your balance every few seconds and moves on by itself.')}</p>`
        }`;
    }
    return `<h1>${t('You’re ready')}</h1>
      <p class="sg-sub">${
        goal === 'pay'
          ? t('Open Ghost Pay and sign once to unlock your private account.')
          : goal === 'launch'
            ? t('Open Ghost Launch, claim test gUSD, and place a sealed bid.')
            : t('Open Ghost Swap, claim test tokens in one click, and place a sealed order.')
      }</p>
      <a class="btn sg-big" href="#${goal ?? 'swap'}">${t('Open {m}', { m: appName() })}</a>
      <p class="sg-tip">${t('A guide at the top of the app shows your next step.')}</p>`;
  }

  function draw(dir: 1 | -1 = 1) {
    if (!root) return;
    const max = reachable();
    if (step > max) step = max;
    const body = root.querySelector<HTMLElement>('.sg-card')!;
    body.innerHTML = screen(step);
    body.classList.remove('in-l', 'in-r');
    void body.offsetWidth;
    if (!reduced()) body.classList.add(dir > 0 ? 'in-r' : 'in-l');
    root.querySelectorAll<HTMLButtonElement>('.sg-dots button').forEach((b, i) => {
      b.classList.toggle('on', i === step);
      b.classList.toggle('done', i < max || (i === 3 && max === 3));
      b.disabled = i > max;
      b.setAttribute('aria-current', i === step ? 'step' : 'false');
    });
    root.querySelector<HTMLButtonElement>('[data-sback]')!.hidden = step === 0;
    bindCard();
  }

  function go(i: number) {
    const dir = i >= step ? 1 : -1;
    step = Math.max(0, Math.min(i, reachable()));
    draw(dir as 1 | -1);
    if (step > lastDone) {
      lastDone = step;
      if (step > 0) happy();
    }
  }

  function happy() {
    const g = root?.querySelector('.gh');
    if (!g || reduced()) return;
    g.classList.remove('hop');
    void (g as unknown as HTMLElement).getBoundingClientRect();
    g.classList.add('hop');
  }

  function bindCard() {
    const c = root!.querySelector('.sg-card')!;
    c.querySelectorAll<HTMLElement>('[data-goal]').forEach((b) =>
      b.addEventListener('click', () => {
        goal = b.dataset.goal as Goal;
        try {
          localStorage.setItem(GOAL_KEY, goal);
        } catch {
          /* storage unavailable */
        }
        go(1);
      }),
    );
    c.querySelector('[data-sconnect]')?.addEventListener('click', ctx.connect);
    c.querySelector('[data-snext]')?.addEventListener('click', () => go(step + 1));
  }

  function build() {
    const el = document.createElement('div');
    el.className = 'sg';
    el.innerHTML = `<div class="sg-mascot">${GHOST}<span class="gh-shadow"></span></div>
      <div class="sg-panel">
        <div class="sg-top"><button class="sg-back" data-sback hidden>← ${t('Back')}</button>
          <div class="sg-dots" aria-label="${t('Steps')}">${[t('Choose'), t('Connect'), t('Gas'), t('Go')]
            .map((n, i) => `<button data-sstep="${i}" aria-label="${n}"><i></i><span>${n}</span></button>`)
            .join('')}</div></div>
        <div class="sg-card" aria-live="polite"></div>
      </div>`;
    root = el;
    el.querySelector('[data-sback]')!.addEventListener('click', () => go(step - 1));
    el.querySelectorAll<HTMLElement>('[data-sstep]').forEach((b) =>
      b.addEventListener('click', () => go(Number(b.dataset.sstep))),
    );
    // Eyes follow the pointer.
    window.addEventListener(
      'pointermove',
      (e) => {
        if (!root?.isConnected || reduced()) return;
        root.querySelectorAll<SVGGElement>('.gh-eye').forEach((eye) => {
          const r = eye.getBoundingClientRect();
          const dx = e.clientX - (r.left + r.width / 2);
          const dy = e.clientY - (r.top + r.height / 2);
          const d = Math.hypot(dx, dy) || 1;
          const k = Math.min(4, d / 40);
          eye.querySelector('.gh-pupil')!.setAttribute('transform', `translate(${(dx / d) * k} ${(dy / d) * k})`);
        });
      },
      { passive: true },
    );
    step = goal ? reachable() : 0;
    lastDone = step;
    draw();
  }

  return {
    mount(slot: Element) {
      if (!root) build();
      slot.replaceWith(root!);
      update();
    },
    /** Real state changed (wallet connected, balance refreshed): move forward if it unlocks the next screen. */
    update() {
      update();
    },
    reset() {
      root = undefined;
    },
  };

  function update() {
    if (!root) return;
    const max = reachable();
    // Auto-advance from Connect or Gas when the real condition is met.
    if ((step === 1 || (step === 2 && goal !== 'pay')) && max > step) return go(step === 1 ? 2 : max);
    if (step > max) return go(max);
    // Keep the gas readout live without re-animating the card.
    if (step === 2 && goal !== 'pay') {
      const b = root.querySelector('.sg-gas b');
      if (b && ctx.gasKnown()) b.textContent = (Number(ctx.gas()) / 1e18).toFixed(4);
    }
    root.querySelectorAll<HTMLButtonElement>('.sg-dots button').forEach((b, i) => (b.disabled = i > max));
  }
}
