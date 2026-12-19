import './style.css';
// Ghost Route must load first: it wraps fetch before anything else can talk to the network.
import { createRouteModule } from './route';

import {
  type Address,
  type EIP1193Provider,
  type Hex,
  type WalletClient,
  BaseError,
  formatUnits,
  getAbiItem,
  parseUnits,
} from 'viem';

import { GhostPoolAbi } from './abi/GhostPool';
import { GhostTokenAbi } from './abi/GhostToken';
import {
  CHAIN_ID,
  IS_LOCAL,
  type Deployment,
  authorizedAccount,
  bscMainnet,
  chain,
  connectWallet,
  ensureChain,
  findProvider,
  getFhevm,
  loadDeployment,
  publicClient,
} from './chain';
import { LANGS, lang, ready, setLang, t, type Lang } from './i18n';
import { initFx, scrambleNew, spotlight } from './fx';
import { createHome, intro } from './home';
import { createStart } from './start';
import { TRACKS, type Track, type TrackId, trackById } from './tracks';
import { bindDocs, docsHtml } from './docs';
import { createLaunchModule } from './launch';
import { createRaiseModule } from './raise';
import { createPayModule } from './pay';
import { BINANCE_ICON, type WalletOption, restoreBinanceQr, walletOptions } from './wallets';

// ================================================================ state

const DEC = 6;
const ZERO_HANDLE = `0x${'0'.repeat(64)}`;
const BATCH_STATE = ['Open', 'Closing', 'Settled'] as const; // translated at render time
const EXPLORER = IS_LOCAL ? '' : 'https://testnet.bscscan.com';
const TBNB_FAUCET = 'https://www.bnbchain.org/en/testnet-faucet';
const TBNB_BOT = 'https://t.me/faucet_trade_bot';

/** The two ways to get test BNB for gas. */
function gasOptions(): string {
  return `<div class="gas-options">
    <a class="btn ghost" href="${TBNB_FAUCET}" target="_blank" rel="noopener"><span>${t('<b>Option 1</b> · BNB Chain faucet ↗')}<small>${t('Official. Needs a small BNB balance on mainnet.')}</small></span></a>
    <a class="btn ghost" href="${TBNB_BOT}" target="_blank" rel="noopener"><span>${t('<b>Option 2</b> · @faucet_trade_bot on Telegram ↗')}<small>${t('No requirements. Third-party: only ever give it your address.')}</small></span></a>
  </div>`;
}

type Order = {
  id: bigint;
  trader: Address;
  batchId: bigint;
  claimed: boolean;
  cancelled: boolean;
  ghostId: bigint;
  amount0: Hex;
  amount1: Hex;
};
type Ghost = {
  id: bigint;
  trader: Address;
  expiresAt: bigint;
  closed: boolean;
  remaining0: Hex;
  remaining1: Hex;
  trigger: Hex;
  above: Hex;
};
type Batch = {
  state: number;
  openedAt: bigint;
  marketOrders: number;
  in0: Hex;
  in1: Hex;
  total0: bigint;
  total1: bigint;
  num0: bigint;
  den0: bigint;
  num1: bigint;
  den1: bigint;
  priceAfter: bigint;
};

const S = {
  dep: undefined as Deployment | undefined,
  error: '',
  account: undefined as Address | undefined,
  wallet: undefined as WalletClient | undefined,
  tab: 'swap' as 'swap' | 'ghost',
  sellToken: 0 as 0 | 1, // 0 = sell gBNB, 1 = sell gUSD
  amount: '',
  trigger: '',
  above: false,
  days: 3,
  reserve0: 0n,
  reserve1: 0n,
  spot: 0n,
  currentBatch: 0n,
  batch: undefined as Batch | undefined,
  pending: [] as { id: bigint; batch: Batch }[], // closed but not settled
  minOrders: 3,
  maxGhosts: 10,
  liveGhosts: 0,
  bal0: ZERO_HANDLE as Hex,
  bal1: ZERO_HANDLE as Hex,
  operatorOk: false,
  gas: 0n,
  gasFor: undefined as Address | undefined, // the account `gas` was read for
  feed: [] as Order[],
  myOrders: [] as Order[],
  myGhosts: [] as Ghost[],
  recent: [] as { id: bigint; batch: Batch }[],
  revealed: new Map<string, bigint | boolean>(), // handle -> clear value
  busy: '' as string,
  now: Math.floor(Date.now() / 1000),
  chainTime: 0,
  loaded: false,
  menu: false, // account menu open
  langMenu: false, // language menu open
  track: 'swap' as TrackId, // selected module (from the URL hash)
  docs: false, // the Docs page is open (#docs)
  home: false, // the Home page is open (no hash, or #home)
  start: false, // the Get started page is open (#start)
  nav: false, // mobile menu open
};

const app = document.getElementById('app')!;

// ================================================================ helpers

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const sym = (t: 0 | 1) => (t === 0 ? 'gBNB' : 'gUSD');
function fmt(v: bigint, dp = 4): string {
  const s = formatUnits(v, DEC);
  const [i, f = ''] = s.split('.');
  const fi = Number(i).toLocaleString('en-US');
  const ff = f.slice(0, dp).replace(/0+$/, '');
  return ff ? `${fi}.${ff}` : fi;
}
const price = (p: bigint) => fmt(p, 2);
const same = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
const isZero = (h: Hex) => !h || /^0x0*$/.test(h);

function sealed(handle: Hex | undefined, width = 72, render?: (v: bigint | boolean) => string): string {
  if (handle && S.revealed.has(handle)) {
    const v = S.revealed.get(handle)!;
    return `<span class="revealed" data-h="${handle}">${render ? render(v) : typeof v === 'bigint' ? fmt(v) : String(v)}</span>`;
  }
  return `<span class="sealed" style="width:${width}px" title="Encrypted: ${handle ?? ''}"></span>`;
}

function toast(html: string, kind: '' | 'err' | 'tx' = '', ms = 6000) {
  let box = document.querySelector('.toasts');
  if (!box) {
    box = document.createElement('div');
    box.className = 'toasts';
    box.setAttribute('role', 'status');
    document.body.append(box);
  }
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.innerHTML = `<div>${html}</div><button class="x" aria-label="Dismiss">✕</button>`;
  el.querySelector('.x')!.addEventListener('click', () => el.remove());
  box.append(el);
  if (ms) setTimeout(() => el.remove(), ms);
  return el;
}

function errMsg(e: unknown): string {
  if ((e as { code?: number })?.code === 4100)
    return t(
      'Your wallet has not authorized this site for this account. Open your wallet, connect this site, then try again.',
    );
  if (e instanceof BaseError) {
    const name = (
      e.walk((x) => !!(x as { data?: { errorName?: string } }).data?.errorName) as {
        data?: { errorName?: string; args?: readonly unknown[] };
      } | null
    )?.data;
    if (name?.errorName) return explain(name.errorName, name.args);
    if (/rejected|denied/i.test(e.shortMessage)) return t('You rejected the request in your wallet.');
    if ((e.walk((x) => (x as { code?: number }).code === 4100) as { code?: number } | null)?.code === 4100)
      return t(
        'Your wallet has not authorized this site for this account. Open your wallet, connect this site, then try again.',
      );
    if (/insufficient funds/i.test(e.message)) return t('Not enough tBNB for gas. Get free tBNB from a faucet.');
    return e.shortMessage;
  }
  return e instanceof Error ? e.message : String(e);
}

function explain(name: string, args?: readonly unknown[]): string {
  switch (name) {
    case 'BatchNotReady':
      return t("This batch can't close yet. It needs {n} orders and at least {s} seconds open.", {
        n: S.minOrders,
        s: S.dep?.batchSeconds ?? 60,
      });
    case 'FaucetCooldown':
      return t('Faucet already used. Try again after {time}.', {
        time: new Date(Number(args?.[0] ?? 0) * 1000).toLocaleTimeString(),
      });
    case 'TooManyGhosts':
      return t('Ghost order slots are full (2 per address, 10 in total). Cancel one first.');
    case 'NotOperator':
      return t('Enable trading first, so the pool can take your sealed order.');
    case 'WrongBatchState':
      return t('That batch is not in the right state for this action. Refreshing.');
    case 'AlreadyDone':
      return t('Already done.');
    case 'BatchFull':
      return t('This batch is full. Wait for it to close.');
    default:
      return name;
  }
}

function encryptingMsg(what: string): string {
  const first = !encryptedOnce;
  encryptedOnce = true;
  return `${t('<b>Encrypting {what} in this browser…</b>', { what })}<br>${
    first
      ? t(
          'Building a zero-knowledge proof takes about 20 seconds the first time, while the encryption key downloads. Keep this tab open.',
        )
      : t('Building a zero-knowledge proof takes about 15 seconds. Keep this tab open.')
  }`;
}
let encryptedOnce = false;

// ================================================================ chain reads

const pool = () => S.dep!.pool;
const tok = (t: 0 | 1) => (t === 0 ? S.dep!.token0 : S.dep!.token1);

async function readBatch(id: bigint): Promise<Batch> {
  return (await publicClient.readContract({
    address: pool(),
    abi: GhostPoolAbi,
    functionName: 'getBatch',
    args: [id],
  })) as Batch;
}

async function refresh() {
  if (!S.dep) return;
  const p = pool();
  const [r0, r1, spot, cur, minOrders, maxGhosts, live, block] = await Promise.all([
    publicClient.readContract({ address: p, abi: GhostPoolAbi, functionName: 'reserve0' }),
    publicClient.readContract({ address: p, abi: GhostPoolAbi, functionName: 'reserve1' }),
    publicClient.readContract({ address: p, abi: GhostPoolAbi, functionName: 'spotPrice' }),
    publicClient.readContract({ address: p, abi: GhostPoolAbi, functionName: 'currentBatch' }),
    publicClient.readContract({ address: p, abi: GhostPoolAbi, functionName: 'MIN_ORDERS' }),
    publicClient.readContract({ address: p, abi: GhostPoolAbi, functionName: 'MAX_GHOSTS' }),
    publicClient.readContract({ address: p, abi: GhostPoolAbi, functionName: 'liveGhosts' }),
    publicClient.getBlock(),
  ]);
  Object.assign(S, {
    reserve0: r0,
    reserve1: r1,
    spot,
    currentBatch: cur,
    minOrders: Number(minOrders),
    maxGhosts: Number(maxGhosts),
    liveGhosts: live.length,
    chainTime: Number(block.timestamp),
  });
  S.batch = await readBatch(cur);

  // Earlier batches: anything still waiting for settlement, plus the latest settled results.
  const ids: bigint[] = [];
  for (let i = cur - 1n; i >= 0n && ids.length < 6; i--) ids.push(i);
  const batches = await Promise.all(ids.map(async (id) => ({ id, batch: await readBatch(id) })));
  S.pending = batches.filter((b) => b.batch.state === 1);
  S.recent = batches.filter((b) => b.batch.state === 2).slice(0, 4);

  // Launch and Raise read their own contracts: a slow or failing order-history scan must not hold them up.
  const swapData = Promise.all([refreshFeed(), refreshMine()]).then(
    () => undefined,
    (e: unknown) => e,
  );
  if (S.track === 'launch' || S.track === 'raise') {
    await (S.track === 'launch' ? Launch.refresh() : Raise.refresh());
    render(); // show the module now, while the order history may still be loading
  }
  const swapError = await swapData;
  // "Loaded" gates the no-gas and no-tokens hints, so it only turns on once balances actually loaded.
  if (swapError === undefined) S.loaded = true;
  render();
  if (swapError !== undefined) {
    if (S.track !== 'launch' && S.track !== 'raise') throw swapError;
    console.warn('Order history not refreshed', swapError);
  }
}

// Order events, scanned in chunks (public RPCs cap the block range of a log query).
let scannedTo = -1n;
// Nodes differ in how many blocks one log query may cover. Start large; halve whenever a node says the range is too big.
const LOG_STEP_KEY = 'ghostagent:logstep';
let logStep = IS_LOCAL ? 100_000n : 4_000n;
try {
  const saved = BigInt(localStorage.getItem(LOG_STEP_KEY) ?? '0');
  if (!IS_LOCAL && saved >= 50n && saved < logStep) logStep = saved; // a size that worked here before
} catch {
  /* storage unavailable or not a number */
}
const MIN_LOG_STEP = 50n;
const LOG_PAGES_AT_ONCE = 3;
/** True once the order history has been read up to the chain head at least once. */
let historyReady = false;
const rangeTooBig = (e: unknown) =>
  /exceed|limit|range|too many|too large|max(imum)? (block|results)/i.test(
    `${(e as { details?: string }).details ?? ''} ${(e as Error)?.message ?? ''}`,
  );
const orderEvents: { orderId: bigint; trader: Address; batchId: bigint; ghostId: bigint; block: bigint }[] = [];
const ghostEvents: { ghostId: bigint; trader: Address }[] = [];

async function scanEvents() {
  const head = await publicClient.getBlockNumber();
  let from = scannedTo < 0n ? BigInt(S.dep!.startBlock) : scannedTo + 1n;
  const placed = getAbiItem({ abi: GhostPoolAbi, name: 'OrderPlaced' });
  const ghostPlaced = getAbiItem({ abi: GhostPoolAbi, name: 'GhostPlaced' });
  while (from <= head) {
    // A few pages at a time: fast enough for long histories without hammering a public node.
    const ranges: [bigint, bigint][] = [];
    for (let f = from; f <= head && ranges.length < LOG_PAGES_AT_ONCE;) {
      const to = f + logStep - 1n > head ? head : f + logStep - 1n;
      ranges.push([f, to]);
      f = to + 1n;
    }
    let pages;
    try {
      pages = await Promise.all(
        ranges.map(([fromBlock, toBlock]) =>
          Promise.all([
            publicClient.getLogs({ address: pool(), event: placed, fromBlock, toBlock }),
            publicClient.getLogs({ address: pool(), event: ghostPlaced, fromBlock, toBlock }),
          ]),
        ),
      );
    } catch (e) {
      if (!rangeTooBig(e) || logStep <= MIN_LOG_STEP) throw e;
      logStep /= 2n; // retry the same blocks in smaller queries
      try {
        localStorage.setItem(LOG_STEP_KEY, logStep.toString());
      } catch {
        /* storage unavailable */
      }
      continue;
    }
    for (const [a, b] of pages) {
      for (const l of a)
        orderEvents.push({
          orderId: l.args.orderId!,
          trader: l.args.trader!,
          batchId: l.args.batchId!,
          ghostId: l.args.ghostId!,
          block: l.blockNumber!,
        });
      for (const l of b) ghostEvents.push({ ghostId: l.args.ghostId!, trader: l.args.trader! });
    }
    scannedTo = ranges[ranges.length - 1][1];
    from = scannedTo + 1n;
  }
  historyReady = true;
}

async function getOrders(ids: bigint[]): Promise<Order[]> {
  return Promise.all(
    ids.map(async (id) => ({
      id,
      ...((await publicClient.readContract({
        address: pool(),
        abi: GhostPoolAbi,
        functionName: 'getOrder',
        args: [id],
      })) as Omit<Order, 'id'>),
    })),
  );
}

async function refreshFeed() {
  await scanEvents();
  const latest = orderEvents
    .slice(-10)
    .reverse()
    .map((e) => e.orderId);
  S.feed = await getOrders(latest);
}

async function refreshMine() {
  if (!S.account) return;
  const me = S.account;
  const [b0, b1, op0, op1, gas] = await Promise.all([
    publicClient.readContract({
      address: tok(0),
      abi: GhostTokenAbi,
      functionName: 'confidentialBalanceOf',
      args: [me],
    }),
    publicClient.readContract({
      address: tok(1),
      abi: GhostTokenAbi,
      functionName: 'confidentialBalanceOf',
      args: [me],
    }),
    publicClient.readContract({ address: tok(0), abi: GhostTokenAbi, functionName: 'isOperator', args: [me, pool()] }),
    publicClient.readContract({ address: tok(1), abi: GhostTokenAbi, functionName: 'isOperator', args: [me, pool()] }),
    publicClient.getBalance({ address: me }),
  ]);
  Object.assign(S, { bal0: b0, bal1: b1, operatorOk: op0 && op1, gas, gasFor: S.account });

  const mine = orderEvents.filter((e) => same(e.trader, me)).map((e) => e.orderId);
  S.myOrders = (await getOrders(mine.slice(-30))).reverse();
  const ghostIds = ghostEvents.filter((e) => same(e.trader, me)).map((e) => e.ghostId);
  S.myGhosts = (
    await Promise.all(
      ghostIds.map(async (id) => ({
        id,
        ...((await publicClient.readContract({
          address: pool(),
          abi: GhostPoolAbi,
          functionName: 'getGhost',
          args: [id],
        })) as Omit<Ghost, 'id'>),
      })),
    )
  ).reverse();
}

// ================================================================ wallet actions

const WALLET_KEY = 'ghostswap:wallet';
let current: { provider: EIP1193Provider; id: string } | undefined;

/**
 * Disconnect: end the Binance QR session, ask wallets that support it (MetaMask and others)
 * to revoke this site's access, forget the private-view signature, and stop auto-reconnect.
 * Wallets that don't support revoking still list the site; this page just stops using them.
 */
async function disconnect() {
  const c = current;
  current = undefined;
  try {
    localStorage.setItem(WALLET_KEY, 'none');
    localStorage.removeItem(permitKey());
  } catch {
    /* storage unavailable */
  }
  if (c) {
    await c.provider
      .request({ method: 'wallet_revokePermissions', params: [{ eth_accounts: {} }] } as never)
      .catch(() => {});
    try {
      (c.provider as unknown as { disconnect?: () => void }).disconnect?.();
    } catch {
      /* not supported */
    }
  }
  location.reload(); // drops listeners, decrypted values and the permit held in memory
}

/** "Connect wallet": a list of wallets with Binance Wallet first. */
async function connect() {
  await findProvider(600); // give in-app wallets a moment to inject before listing
  const options = walletOptions();
  if (!options.length) return noWallet();
  document.querySelector('.modal-backdrop')?.remove();
  const icon = (o: WalletOption) =>
    o.icon && /^data:image\/|^https:\/\/|^\/wallets\//.test(o.icon)
      ? `<img src="${esc(o.icon)}" alt="" width="32" height="32" />`
      : `<span class="mono-icon" style="background:${o.mono?.bg ?? '#141414'};color:${o.mono?.fg ?? '#fff'}">${esc(o.mono?.letter ?? o.name[0])}</span>`;
  const row = (o: WalletOption, i: number) => {
    const inner = `<span class="w-icon">${icon(o)}</span><span class="w-text"><span class="w-name">${esc(o.name)}${
      o.recommended ? ` <span class="w-tag">${t('Recommended')}</span>` : ''
    }</span><small>${esc(o.note)}</small></span>`;
    return o.href
      ? `<a class="wallet" href="${esc(o.href)}" target="_blank" rel="noopener" data-w="${i}">${inner}</a>`
      : `<button class="wallet" data-w="${i}">${inner}</button>`;
  };
  const el = document.createElement('div');
  el.className = 'modal-backdrop';
  el.innerHTML = `<div class="modal card" role="dialog" aria-modal="true" aria-labelledby="wm-title">
    <h2 id="wm-title">${t('Connect a wallet')}<button class="x" aria-label="${t('Close')}">✕</button></h2>
    <div class="wallets">${options.map(row).join('')}</div>
    <p class="hint">${t('Ghost Agent never asks for your seed phrase or private key.')}</p>
  </div>`;
  const close = () => {
    el.remove();
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
  document.addEventListener('keydown', onKey);
  el.addEventListener('click', (e) => e.target === el && close());
  el.querySelector('.x')!.addEventListener('click', close);
  el.querySelectorAll<HTMLElement>('[data-w]').forEach((b) =>
    b.addEventListener('click', () => {
      const o = options[Number(b.dataset.w)];
      if (o.href) return close(); // the link opens the wallet app or install page
      close();
      connectWith(o);
    }),
  );
  document.body.append(el);
  el.querySelector<HTMLElement>('.wallet')?.focus();
}

async function connectWith(o: WalletOption, silent = false) {
  let waiting: HTMLElement | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const provider = await o.provider!();
    if (o.id === 'binance-qr' && !silent) {
      // Binance's connector draws its QR code once its relay answers. Say so, and fail loudly if it never does.
      waiting = toast(t('Connecting to Binance… a QR code will appear.'), '', 0);
      (provider as unknown as { on(e: string, f: () => void): void }).on('uri_ready', () => waiting?.remove());
      timer = setTimeout(() => {
        if (!waiting?.isConnected) return;
        waiting.remove();
        toast(
          t("Couldn't reach Binance's connection service. Try again, or open this page in the Binance app."),
          'err',
          12000,
        );
      }, 15000);
    }
    if (silent) {
      const accounts = (await provider.request({ method: 'eth_accounts' })) as Address[];
      if (!accounts?.length) return;
    }
    const { wallet, account } = await connectWallet(provider, onPay() ? bscMainnet : chain);
    S.wallet = wallet;
    current = { provider, id: o.id };
    S.account = account;
    try {
      localStorage.setItem(WALLET_KEY, o.id);
    } catch {
      /* storage unavailable */
    }
    provider.on?.('accountsChanged', (a: readonly string[]) => {
      if (!a?.[0] || !same(a[0], S.account)) location.reload();
    });
    // Ghost Pay runs on BNB Chain mainnet and the other modules on BSC Testnet, so the wallet may
    // move between the two. Each action puts it back on the network it needs before it runs.
    provider.on?.('chainChanged', (c: string) => {
      if (Number(c) !== chain.id && Number(c) !== bscMainnet.id) location.reload();
      else render();
    });
    loadPermit();
    render();
    // Warm up the encryption engine in the background so the first order is faster.
    getFhevm(S.dep!).catch(() => {});
    await refresh();
  } catch (e) {
    if (!silent) toast(esc(errMsg(e)), 'err', 9000);
  } finally {
    clearTimeout(timer);
    waiting?.remove();
  }
}

/** Reconnect without prompting to the wallet used last time, if it still trusts this site. */
async function reconnect() {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(WALLET_KEY);
  } catch {
    /* storage unavailable */
  }
  await findProvider(1500);
  if (saved === 'none') return; // the user disconnected: wait for them to connect again
  if (saved === 'binance-qr') {
    const p = await restoreBinanceQr().catch(() => undefined);
    if (p) await connectWith({ id: saved, name: 'Binance Wallet', note: '', provider: () => Promise.resolve(p) }, true);
    return;
  }
  const options = walletOptions().filter((o) => o.provider && o.id !== 'binance-qr');
  const pick = options.find((o) => o.id === saved) ?? options[0];
  if (pick) await connectWith(pick, true);
}

/** No injected wallet: explain how to open the site inside a wallet app, with a one-tap copy. */
function noWallet() {
  const el = toast(
    `<b>${t('No wallet found in this browser.')}</b><span class="nw-bin"><img src="${BINANCE_ICON}" alt="" width="28" height="28" /><span>${t('Binance Wallet works best: open this page in its browser.')}</span></span>${t(
      'On a phone, copy this link and open it in the browser inside Binance Wallet, MetaMask or OKX Wallet. On a computer, install a wallet extension.',
    )}<br><button class="btn sm" data-copylink style="margin-top:8px">${t('Copy link')}</button>`,
    'err',
    20000,
  );
  el.querySelector('[data-copylink]')?.addEventListener('click', () => {
    const url = location.href;
    navigator.clipboard.writeText(url).then(
      () => toast(t('Link copied. Paste it into your wallet app’s browser.')),
      () => toast(esc(url), '', 20000),
    );
  });
}

/** Sends a transaction, shows progress, waits for it to be mined, then refreshes. */
/** A transaction toast that moves through its real stages: sign, wait for the block, confirmed. */
function txSteps(label: string, stage: 0 | 1 | 2, link = '') {
  const names = [t('Confirm in your wallet…'), t('Waiting for the block…'), t('Confirmed')];
  return `<b>${esc(label)}</b><ol class="tx-steps">${names
    .map((n, i) => `<li class="${i < stage || stage === 2 ? 'done' : i === stage ? 'now' : ''}">${n}</li>`)
    .join('')}</ol>${link}`;
}

async function send(label: string, fn: () => Promise<Hex>): Promise<boolean> {
  const tt = toast(txSteps(label, 0), 'tx', 0);
  const body = tt.querySelector('div')!;
  try {
    const hash = await fn();
    const link = EXPLORER ? `<a href="${EXPLORER}/tx/${hash}" target="_blank" rel="noopener">${t('view')}</a>` : '';
    body.innerHTML = txSteps(label, 1, link);
    const r = await publicClient.waitForTransactionReceipt({ hash, timeout: 120_000 });
    if (r.status !== 'success') {
      tt.remove();
      toast(t('{label} failed on-chain.', { label: esc(label) }), 'err');
      return false;
    }
    // Only now, with a successful receipt in hand, does the toast say Confirmed.
    body.innerHTML = txSteps(label, 2, link);
    tt.classList.add('ok');
    setTimeout(() => tt.remove(), 3500);
    return true;
  } catch (e) {
    tt.remove();
    toast(esc(errMsg(e)), 'err', 9000);
    return false;
  } finally {
    refresh().catch(() => {});
  }
}

function write(fn: string, address: Address, abi: unknown, args: unknown[], value?: bigint) {
  return S.wallet!.writeContract({
    address,
    abi: abi as typeof GhostPoolAbi,
    functionName: fn as 'closeBatch',
    args: args as [],
    account: S.account!,
    chain,
    ...(value ? { value } : {}),
  } as Parameters<WalletClient['writeContract']>[0]);
}

async function busy(tag: string, fn: () => Promise<unknown>) {
  if (S.busy) return;
  S.busy = tag;
  render();
  try {
    if (current && S.account) {
      try {
        const moved = await authorizedAccount(current.provider, S.account);
        if (moved) {
          // The wallet now uses another account for this site. Reload so every module reads that one.
          toast(t('Your wallet switched to {a}. Reloading with that account.', { a: short(moved) }), '', 0);
          setTimeout(() => location.reload(), 1500);
          return;
        }
        if (!onPay()) await ensureChain(current.provider, chain);
      } catch (e) {
        toast(esc(errMsg(e)), 'err', 9000);
        return;
      }
    }
    await fn();
  } finally {
    S.busy = '';
    render();
  }
}

const faucet = () =>
  busy('faucet', async () => {
    if ((await send(t('Claim 10 gBNB'), () => write('faucet', tok(0), GhostTokenAbi, []))) === false) return;
    await send(t('Claim 6,000 gUSD'), () => write('faucet', tok(1), GhostTokenAbi, []));
  });

const enable = () =>
  busy('enable', async () => {
    const until = Math.floor(Date.now() / 1000) + 30 * 86400;
    for (const k of [0, 1] as const) {
      const ok = await publicClient.readContract({
        address: tok(k),
        abi: GhostTokenAbi,
        functionName: 'isOperator',
        args: [S.account!, pool()],
      });
      if (ok) continue;
      if (
        !(await send(t('Allow the pool to move your {sym} (30 days)', { sym: sym(k) }), () =>
          write('setOperator', tok(k), GhostTokenAbi, [pool(), until]),
        ))
      )
        return;
    }
  });

function parsedAmount(): bigint | undefined {
  try {
    const v = parseUnits(S.amount.trim() || '0', DEC);
    return v > 0n && v < 2n ** 64n ? v : undefined;
  } catch {
    return undefined;
  }
}

const placeOrder = () =>
  busy('order', async () => {
    const amt = parsedAmount();
    if (!amt) return toast(t('Enter an amount.'), 'err');
    const tt = toast(encryptingMsg(t('your order')), '', 0);
    let enc;
    try {
      const fhe = await getFhevm(S.dep!);
      enc = await fhe.encryptValues({
        values: [
          { type: 'euint64', value: S.sellToken === 0 ? amt : 0n },
          { type: 'euint64', value: S.sellToken === 1 ? amt : 0n },
        ],
        contractAddress: pool(),
        userAddress: S.account!,
      });
    } catch (e) {
      tt.remove();
      return toast(t('Encryption failed: {e}', { e: esc(errMsg(e)) }), 'err', 10000);
    }
    tt.remove();
    const ok = await send(t('Place sealed order'), () =>
      write('placeOrder', pool(), GhostPoolAbi, [enc.encryptedValues[0], enc.encryptedValues[1], enc.inputProof]),
    );
    if (ok) {
      S.amount = '';
      toast(t('Order sealed. Only you can see what it is. It settles when the batch closes.'));
    }
  });

const placeGhost = () =>
  busy('ghost', async () => {
    const amt = parsedAmount();
    if (!amt) return toast(t('Enter an amount.'), 'err');
    let trig: bigint;
    try {
      trig = parseUnits(S.trigger.trim() || '0', DEC);
    } catch {
      trig = 0n;
    }
    if (trig <= 0n) return toast(t('Enter a trigger price.'), 'err');
    const tt = toast(encryptingMsg(t('amount, trigger price and direction')), '', 0);
    let enc;
    try {
      const fhe = await getFhevm(S.dep!);
      enc = await fhe.encryptValues({
        values: [
          { type: 'euint64', value: S.sellToken === 0 ? amt : 0n },
          { type: 'euint64', value: S.sellToken === 1 ? amt : 0n },
          { type: 'euint64', value: trig },
          { type: 'ebool', value: S.above },
        ],
        contractAddress: pool(),
        userAddress: S.account!,
      });
    } catch (e) {
      tt.remove();
      return toast(t('Encryption failed: {e}', { e: esc(errMsg(e)) }), 'err', 10000);
    }
    tt.remove();
    const expires = BigInt(S.chainTime || Math.floor(Date.now() / 1000)) + BigInt(S.days * 86400);
    const ok = await send(t('Place ghost order'), () =>
      write('placeGhost', pool(), GhostPoolAbi, [
        enc.encryptedValues[0],
        enc.encryptedValues[1],
        enc.encryptedValues[2],
        enc.encryptedValues[3],
        enc.inputProof,
        expires,
      ]),
    );
    if (ok) {
      S.amount = '';
      S.trigger = '';
      toast(t('Ghost order placed. Its trigger price is encrypted. It is checked at every batch close.'));
    }
  });

async function settle(id: bigint) {
  const b = await readBatch(id);
  if (b.state !== 1) return true;
  const tt = toast(t('Decrypting batch #{id} totals through the Zama network…', { id }), '', 0);
  let res;
  try {
    const fhe = await getFhevm(S.dep!);
    res = await fhe.decryptPublicValuesWithSignatures({ encryptedValues: [b.in0, b.in1] });
  } catch (e) {
    tt.remove();
    toast(
      t("Couldn't get the decryption yet: {e}. Press Settle again in a moment.", { e: esc(errMsg(e)) }),
      'err',
      10000,
    );
    return false;
  }
  tt.remove();
  return send(t('Settle batch #{id}', { id }), () =>
    write('settleBatch', pool(), GhostPoolAbi, [
      id,
      res.checkSignaturesArgs.abiEncodedCleartexts,
      res.checkSignaturesArgs.decryptionProof,
    ]),
  );
}

const closeAndSettle = () =>
  busy('close', async () => {
    const id = S.currentBatch;
    const ok = await send(t('Close batch #{id}', { id }), () => write('closeBatch', pool(), GhostPoolAbi, []));
    if (ok) await settle(id);
  });

const settleOnly = (id: bigint) => busy(`settle${id}`, () => settle(id));

const claim = (ids: bigint[]) =>
  busy('claim', () =>
    send(ids.length > 1 ? t('Claim {n} payouts', { n: ids.length }) : t('Claim payout'), () =>
      write('claimMany', pool(), GhostPoolAbi, [ids]),
    ),
  );

const cancelOrder = (id: bigint) =>
  busy(`c${id}`, () => send(t('Cancel order'), () => write('cancelOrder', pool(), GhostPoolAbi, [id])));
const cancelGhost = (id: bigint) =>
  busy(`g${id}`, () => send(t('Cancel ghost order'), () => write('cancelGhost', pool(), GhostPoolAbi, [id])));

// ================================================================ private view (user decryption)

type Permit = { keyPair: unknown; permit: unknown; expires: number };
let permit: Permit | undefined;
const permitKey = () => `ghostswap:permit:${CHAIN_ID}:${S.dep?.pool}:${S.account?.toLowerCase()}`;

async function loadPermit() {
  try {
    const raw = localStorage.getItem(permitKey());
    if (!raw) return;
    const p = JSON.parse(raw) as { keyPair: unknown; permit: unknown; expires: number };
    if (p.expires * 1000 < Date.now()) return;
    const fhe = await getFhevm(S.dep!);
    permit = {
      keyPair: await fhe.parseTransportKeyPair(p.keyPair as never),
      permit: await fhe.parseSignedDecryptionPermit(p.permit as never),
      expires: p.expires,
    };
    render();
  } catch {
    permit = undefined;
  }
}

async function unlock(): Promise<boolean> {
  if (permit) return true;
  const fhe = await getFhevm(S.dep!);
  const keyPair = await fhe.generateTransportKeyPair();
  const start = Math.floor(Date.now() / 1000) - 60;
  const duration = 7 * 86400;
  toast(t('Sign the message in your wallet. It is free and lets only you read your encrypted values for 7 days.'));
  const signed = await fhe.signDecryptionPermit({
    contractAddresses: [pool(), tok(0), tok(1)],
    startTimestamp: start,
    durationSeconds: duration,
    signerAddress: S.account!,
    signer: S.wallet!,
    transportKeyPair: keyPair,
  });
  permit = { keyPair, permit: signed, expires: start + duration };
  try {
    const store = {
      keyPair: await fhe.serializeTransportKeyPair({ transportKeyPair: keyPair }),
      permit: await fhe.serializeSignedDecryptionPermit({ signedPermit: signed }),
      expires: permit.expires,
    };
    localStorage.setItem(
      permitKey(),
      JSON.stringify(store, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
    );
  } catch {
    /* storage is a convenience only */
  }
  return true;
}

async function reveal(groups: { contract: Address; handles: Hex[] }[]) {
  await busy('reveal', async () => {
    try {
      await unlock();
      const fhe = await getFhevm(S.dep!);
      for (const g of groups) {
        const hs = [...new Set(g.handles.filter((h) => !isZero(h) && !S.revealed.has(h)))];
        if (!hs.length) continue;
        const vals = await fhe.decryptValues({
          encryptedValues: hs,
          contractAddress: g.contract,
          transportKeyPair: permit!.keyPair,
          signedPermit: permit!.permit,
        });
        hs.forEach((h, i) => {
          const v = vals[i]?.value;
          S.revealed.set(h, typeof v === 'boolean' ? v : BigInt(v as bigint | number | string));
        });
      }
      for (const h of [S.bal0, S.bal1]) if (isZero(h)) S.revealed.set(h, 0n);
    } catch (e) {
      toast(t("Couldn't decrypt: {e}", { e: esc(errMsg(e)) }), 'err', 9000);
    }
  });
}

function revealAll() {
  const orderHandles = S.myOrders.flatMap((o) => [o.amount0, o.amount1]);
  const ghostHandles = S.myGhosts.flatMap((g) => [g.remaining0, g.remaining1, g.trigger, g.above]);
  return reveal([
    { contract: tok(0), handles: [S.bal0] },
    { contract: tok(1), handles: [S.bal1] },
    { contract: pool(), handles: [...orderHandles, ...ghostHandles] },
  ]);
}

// ================================================================ Ghost Launch

const Launch = createLaunchModule({
  dep: () => S.dep,
  account: () => S.account,
  wallet: () => S.wallet,
  busyTag: () => S.busy,
  gas: () => S.gas,
  gusdHandle: () => S.bal1,
  loaded: () => S.loaded,
  chainTime: () => S.chainTime || Math.floor(Date.now() / 1000),
  isLocal: IS_LOCAL,
  explorer: EXPLORER,
  revealed: S.revealed,
  render: () => render(),
  toast,
  send,
  write,
  busy,
  errMsg,
  encryptingMsg,
  sealed: (h, w) => sealed(h, w),
  fmt,
  esc,
  short,
  gasOptions,
});

// ================================================================ Ghost Raise

const Raise = createRaiseModule({
  dep: () => S.dep,
  account: () => S.account,
  wallet: () => S.wallet,
  busyTag: () => S.busy,
  gas: () => S.gas,
  loaded: () => S.loaded,
  chainTime: () => S.chainTime || Math.floor(Date.now() / 1000),
  isLocal: IS_LOCAL,
  explorer: EXPLORER,
  revealed: S.revealed,
  render: () => render(),
  toast,
  send,
  write,
  busy,
  errMsg,
  encryptingMsg,
  sealed: (h, w) => sealed(h, w),
  fmt,
  esc,
  short,
  gasOptions,
});

// ================================================================ Ghost Pay

/** True on the Ghost Pay page, which runs on BNB Chain mainnet instead of BSC Testnet. */
const inModule = () => !S.docs && !S.home && !S.start;
const onPay = () => inModule() && S.track === 'pay';

const Pay = createPayModule({
  account: () => S.account,
  wallet: () => S.wallet,
  provider: () => current?.provider,
  busyTag: () => S.busy,
  render: () => render(),
  toast,
  busy,
  esc,
  short,
});

const Home = createHome({
  account: () => S.account,
  gas: () => S.gas,
  orders: () => S.myOrders.length,
  isLocal: IS_LOCAL,
  faucet: TBNB_FAUCET,
  bot: TBNB_BOT,
  connect: () => void connect(),
});

const Start = createStart({
  account: () => S.account,
  gas: () => S.gas,
  gasKnown: () => !!S.account && S.gasFor === S.account,
  isLocal: IS_LOCAL,
  faucet: TBNB_FAUCET,
  bot: TBNB_BOT,
  connect: () => void connect(),
  short,
});

// ================================================================ Ghost Route

const Route = createRouteModule({ render: () => render(), toast, esc });

// ================================================================ rendering

/**
 * Swap's step strip: where you are, from real state, and the one thing to do next.
 * Clicking a step scrolls to the card that handles it and pulses it.
 */
function swapGuide() {
  const gasOk = IS_LOCAL || S.gas >= 2_000_000_000_000_000n;
  const hasTokens = !isZero(S.bal0) || !isZero(S.bal1);
  const claimable = S.myOrders.some((o) => batchStatus(o).key === 'Ready to claim');
  const steps = [
    { done: !!S.account, label: t('Connect'), to: '#c-wallet' },
    { done: !!S.account && gasOk, label: t('Test gas'), to: '#c-wallet' },
    { done: !!S.account && hasTokens, label: t('Test tokens'), to: '#c-wallet' },
    { done: !!S.account && S.operatorOk, label: t('Enable trading'), to: '#c-trade' },
    { done: S.myOrders.length > 0, label: t('Sealed order'), to: '#c-trade' },
    { done: false, label: t('Claim'), to: S.account ? '#c-mine' : '#c-trade' },
  ];
  const now = steps.findIndex((x) => !x.done);
  const dis = S.busy ? 'disabled' : '';
  const coach = [
    [
      t('Connect a wallet to start. It switches to BSC Testnet for you.'),
      `<button class="btn sm" data-act="connect">${t('Connect wallet')}</button>`,
    ],
    [
      t('You need a little tBNB to pay gas. The Telegram bot has no requirements.'),
      `<a class="btn sm" href="${TBNB_BOT}" target="_blank" rel="noopener">@faucet_trade_bot ↗</a><button class="btn ghost sm" data-act="copyaddr">${t('Copy my address')}</button>`,
    ],
    [
      t('Claim free test tokens: 10 gBNB and 6,000 gUSD.'),
      `<button class="btn sm" data-act="faucet" ${dis}>${t('Get 10 gBNB + 6,000 gUSD')}</button>`,
    ],
    [
      t('Let the pool move your encrypted tokens. One approval for each token.'),
      `<button class="btn sm" data-act="enable" ${dis}>${t('Enable trading')}</button>`,
    ],
    [
      t('Place a sealed order. On the public ledger it shows up as a gold bar.'),
      `<button class="btn sm" data-act="cta">${t('Place a sealed order')}</button>`,
    ],
    claimable
      ? [
          t('Your batch is settled. Claim your fill.'),
          `<button class="btn sm" data-guide="#c-mine">${t('Go to your orders')}</button>`,
        ]
      : [
          t('Your order is sealed. When the batch has enough orders and its timer ends, anyone can close it.'),
          `<button class="btn ghost sm" data-guide="#c-batch">${t('Watch the batch')}</button>`,
        ],
  ][now];
  return `<nav class="guide" aria-label="${t('Steps')}">
    <ol>${steps
      .map(
        (x, i) =>
          `<li class="${x.done ? 'done' : i === now ? 'now' : ''}"><button data-guide="${x.to}" ${i === now ? 'aria-current="step"' : ''}><span class="g-m" aria-hidden="true">${x.done ? '✓' : i + 1}</span>${x.label}</button></li>`,
      )
      .join('')}</ol>
    <div class="coach"><span class="coach-dot" aria-hidden="true"></span><p>${coach[0]}</p><div class="coach-act">${coach[1]}</div></div>
  </nav>`;
}

function estimate(): string {
  const amt = parsedAmount();
  if (!amt || !S.reserve0) return '—';
  const out = S.sellToken === 0 ? (amt * S.reserve1) / S.reserve0 : (amt * S.reserve0) / S.reserve1;
  return `≈ ${fmt(out)} ${sym(S.sellToken === 0 ? 1 : 0)}`;
}

function batchCountdown(): { secsLeft: number; ready: boolean } {
  const b = S.batch;
  if (!b || !S.dep) return { secsLeft: 0, ready: false };
  const now = Math.max(S.now, S.chainTime);
  const secsLeft = Math.max(0, Number(b.openedAt) + S.dep.batchSeconds - now);
  return { secsLeft, ready: secsLeft === 0 && b.marketOrders >= S.minOrders };
}

function orderLabel(o: Order): string {
  const a0 = S.revealed.get(o.amount0) as bigint | undefined;
  const a1 = S.revealed.get(o.amount1) as bigint | undefined;
  if (a0 === undefined || a1 === undefined) return `${sealed(o.amount0, 110)}`;
  if (a0 === 0n && a1 === 0n)
    return o.ghostId
      ? `<span class="muted">${t('Not triggered (0)')}</span>`
      : `<span class="muted">${t('0 (balance too low)')}</span>`;
  const parts = [];
  if (a0) parts.push(t('Sell {amt} {sym}', { amt: fmt(a0), sym: 'gBNB' }));
  if (a1) parts.push(t('Sell {amt} {sym}', { amt: fmt(a1), sym: 'gUSD' }));
  return `<span class="revealed">${parts.join(' + ')}</span>`;
}

type StatusKey = 'Cancelled' | 'Claimed' | 'Sealed · waiting' | 'Settling' | 'Ready to claim';
function batchStatus(o: Order): { key: StatusKey; label: string; cls: string } {
  const st = (key: StatusKey, cls: string) => ({ key, label: t(key), cls });
  if (o.cancelled) return st('Cancelled', 'ink');
  if (o.claimed) return st('Claimed', 'ok');
  if (o.batchId === S.currentBatch) return st('Sealed · waiting', '');
  const pending = S.pending.some((p) => p.id === o.batchId);
  if (pending) return st('Settling', '');
  return st('Ready to claim', 'ok');
}

const icon = (d: string, size = 20) =>
  `<svg class="ico" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON_GLOBE = '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>';
const ICON_MENU =
  '<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/>';
const ICON_DOC =
  '<path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/>';
const ICON_HOME = '<path d="M4 11l8-7 8 7"/><path d="M6 10v10h12V10"/><path d="M10 20v-5h4v5"/>';
const ICON_START = '<path d="M5 21V4"/><path d="M5 4h11l-2 4 2 4H5"/>';
const ICON_LINK = '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>';

function render() {
  const focusId = document.activeElement?.id;
  const caret = (document.activeElement as HTMLInputElement | null)?.selectionStart ?? null;
  const track = trackById(S.track)!;
  Route.leave();
  const body = S.home
    ? '<div id="home-slot"></div>'
    : S.start
      ? '<div id="start-slot"></div>'
      : S.docs
        ? docsView()
        : S.error
          ? `<div class="card" style="margin-top:24px"><h2>${t('Not available')}</h2><p>${esc(S.error)}</p></div>`
          : `${moduleHero(track)}${track.id === 'swap' && track.live ? swapGuide() : ''}${track.live ? liveModule(track) : buildingModule(track)}`;
  app.innerHTML = `<div class="app-shell ${S.nav ? 'nav-open' : ''}">
    ${sidebar()}
    <div class="scrim" data-act="navclose"></div>
    <div class="page">${header()}<div class="page-body">${body}${footer()}</div></div>
  </div>`;
  bind();
  const slot = document.getElementById('home-slot');
  if (slot) Home.mount(slot);
  const sslot = document.getElementById('start-slot');
  if (sslot) Start.mount(sslot);
  scrambleNew(app);
  if (focusId) {
    const el = document.getElementById(focusId) as HTMLInputElement | null;
    if (el) {
      el.focus();
      if (caret !== null && 'setSelectionRange' in el) el.setSelectionRange(caret, caret);
    }
  }
}

/** Left menu: logo, then the modules grouped by status, then links. */
function sidebar() {
  const item = (tr: Track) =>
    `<a class="nav-item ${inModule() && tr.id === S.track ? 'on' : ''}" href="#${tr.id}" ${inModule() && tr.id === S.track ? 'aria-current="page"' : ''}>
      ${icon(tr.icon)}<span class="nav-text"><span class="nav-name">${esc(tr.module)}</span><span class="nav-sub">${t('Built with {p}', { p: esc(tr.partner) })}</span></span>
    </a>`;
  const group = (label: string, items: string) =>
    items ? `<div class="nav-group"><span>${label}</span></div>${items}` : '';
  const live = TRACKS.filter((x) => x.live)
    .map(item)
    .join('');
  const building = TRACKS.filter((x) => !x.live)
    .map(item)
    .join('');
  const links = `<a class="nav-item ${S.docs ? 'on' : ''}" href="#docs" ${S.docs ? 'aria-current="page"' : ''}>${icon(ICON_DOC)}<span class="nav-text"><span class="nav-name">${t('Docs')}</span><span class="nav-sub">${t('Whitepaper')}</span></span></a>${
    EXPLORER && S.dep && !onPay()
      ? `<a class="nav-item" href="${EXPLORER}/address/${S.dep.pool}#code" target="_blank" rel="noopener">${icon(ICON_LINK)}<span class="nav-text"><span class="nav-name">${t('Pool on BscScan')}</span></span></a>`
      : ''
  }`;
  const home = `<a class="nav-item ${S.home ? 'on' : ''}" href="#home" ${S.home ? 'aria-current="page"' : ''}>${icon(ICON_HOME)}<span class="nav-text"><span class="nav-name">${t('Home')}</span><span class="nav-sub">${t('What Ghost Agent does')}</span></span></a>`;
  return `<aside class="side" aria-label="${t('Modules')}">
    <a class="side-logo" href="#home"><img src="./logo.svg" alt="" width="30" height="30" />GHOST AGENT</a>
    <nav>${home}<a class="nav-item ${S.start ? 'on' : ''}" href="#start" ${S.start ? 'aria-current="page"' : ''}>${icon(ICON_START)}<span class="nav-text"><span class="nav-name">${t('Get started')}</span><span class="nav-sub">${t('Set up in a minute')}</span></span></a>${group(t('Live'), live)}${group(t('Building'), building)}${group(t('Links'), links)}</nav>
  </aside>`;
}

function header() {
  const acct = S.account
    ? `<span class="acct-wrap"><button class="pill mono acct" data-act="account" aria-haspopup="menu" aria-expanded="${S.menu}" title="${S.account}">${short(S.account)} <span aria-hidden="true">▾</span></button>${
        S.menu
          ? `<span class="acct-menu" role="menu">
              <button role="menuitem" data-act="copyacct">${t('Copy address')}</button>
              <button role="menuitem" class="danger" data-act="disconnect">${t('Disconnect')}</button>
            </span>`
          : ''
      }</span>`
    : `<button class="btn" data-act="connect">${t('Connect wallet')}</button>`;
  return `<header class="top">
    <button class="icon-btn menu-btn" data-act="nav" aria-label="${t('Menu')}">${icon(ICON_MENU)}</button>
    <a class="logo top-logo" href="#home"><img src="./logo.svg" alt="" width="28" height="28" /><span class="logo-text">GHOST AGENT</span></a>
    <span class="spacer"></span>
    ${Route.pill()}
    <span class="pill net ${onPay() ? 'main' : ''}"><span class="dot"></span>${onPay() ? t('BNB Chain') : IS_LOCAL ? t('Local node') : t('BSC Testnet')}</span>
    <span class="lang-wrap"><button class="icon-btn lang" data-act="lang" aria-label="${t('Switch language')}" aria-haspopup="menu" aria-expanded="${S.langMenu}">${icon(ICON_GLOBE)}<span class="lang-name">${LANGS.find((l) => l.id === lang)!.name}</span></button>${
      S.langMenu
        ? `<span class="lang-menu" role="menu">${LANGS.map(
            (l) =>
              `<button role="menuitemradio" aria-checked="${l.id === lang}" data-lang="${l.id}" lang="${l.html}" class="${l.id === lang ? 'on' : ''}"><span class="flag" aria-hidden="true">${l.flag}</span>${l.name}<span class="check" aria-hidden="true">${l.id === lang ? '✓' : ''}</span></button>`,
          ).join('')}</span>`
        : ''
    }</span>
    ${acct}
  </header>`;
}

/** Centered title block and gold call to action. */
/** Docs page: the whitepaper, rendered in the app. */
function docsView() {
  return `<section class="module-hero">
    <div class="mh-meta mono">${t('Docs')}</div>
    <h1>${t('Whitepaper')}</h1>
    <p>${t('How each module works, what stays private, and where the limits are.')}</p>
  </section>
  <article class="card doc">${docsHtml()}</article>`;
}

function moduleHero(tr: Track) {
  const cta =
    !tr.live || tr.id === 'pay' || tr.id === 'route'
      ? ''
      : S.account
        ? `<button class="btn cta" data-act="cta">${tr.id === 'launch' ? t('Create a launch') : tr.id === 'raise' ? t('Create a raise') : t('Place a sealed order')} →</button>`
        : `<button class="btn cta" data-act="connect">${t('Connect wallet')} →</button>`;
  return `<section class="module-hero">
    <div class="mh-meta mono">${t('Built with {p}', { p: esc(tr.partner) })} · <span class="tr-status ${tr.live ? 'live' : ''}">${!tr.live ? t('Building') : tr.id === 'route' ? t('Live in your browser') : tr.mainnet ? t('Live on BNB Chain') : t('Live on BSC Testnet')}</span></div>
    <h1>${esc(tr.module)}</h1>
    <p>${t(tr.pitch)}</p>
    ${cta}
  </section>`;
}

function liveModule(tr: Track) {
  if (tr.id === 'launch') return Launch.appView();
  if (tr.id === 'raise') return Raise.appView();
  if (tr.id === 'pay') return Pay.appView();
  if (tr.id === 'route') return Route.appView();
  return `<div class="grid">
      <div class="stack">${tradeCard()}${walletCard()}</div>
      <div class="stack">${batchCard()}${ledgerCard()}${myCard()}</div>
    </div>`;
}

/** A module that isn't built yet: how it will work, plainly marked as not live. */
function buildingModule(tr: Track) {
  return `<section class="card"><h2>${t('How it will work')}</h2><ol class="steps">${tr.plan.map((x) => `<li><span>${t(x)}</span></li>`).join('')}</ol></section>
    <p class="notice">${t('Not live yet. When this module ships, it will run here as a real flow, not a simulation.')} <a href="#swap">${t('Try Ghost Swap, which is live')} →</a></p>`;
}

function tradeCard() {
  const connected = !!S.account;
  const from = S.sellToken;
  const to = from === 0 ? 1 : 0;
  const tokenChip = (t: 0 | 1) => `<span class="token ${t === 1 ? 'usd' : ''}"><i></i>${sym(t)}</span>`;
  const isGhost = S.tab === 'ghost';

  let action: string;
  const noGas = connected && !IS_LOCAL && S.loaded && S.gas === 0n;
  const noTokens = connected && S.loaded && isZero(S.bal0) && isZero(S.bal1);
  if (!connected) action = `<button class="btn big" data-act="connect">${t('Connect wallet')}</button>`;
  else if (noGas)
    action = `<div class="step-title">${t('Step 1: get free tBNB for gas')}</div>
      <p class="hint" style="margin-top:4px">${t('Every action costs a tiny amount of test BNB (no real value). Copy your address, paste it into either faucet, then come back. This page updates by itself.')}</p>
      <button class="btn ghost sm" data-act="copyaddr" style="margin-top:10px;max-width:100%"><span class="mono" style="overflow:hidden;text-overflow:ellipsis">${S.account!}</span> ${t('Copy')}</button>
      ${gasOptions()}`;
  else if (noTokens)
    action = `<button class="btn big" data-act="faucet" ${S.busy ? 'disabled' : ''}>${S.busy === 'faucet' ? '<span class="spin"></span>' : ''}${t('Step 2: get free 10 gBNB + 6,000 gUSD')}</button>
      <p class="hint">${t('Test tokens from this site’s faucet. You can claim again every hour.')}</p>`;
  else if (!S.operatorOk)
    action = `<button class="btn big" data-act="enable" ${S.busy ? 'disabled' : ''}>${S.busy === 'enable' ? '<span class="spin"></span>' : ''}${t('Step 3: enable trading')}</button>
      <p class="hint">${t('One-time: lets the pool take the amount you encrypt.')}</p>`;
  else if (isGhost)
    action = `<button class="btn big" data-act="ghost" ${S.busy ? 'disabled' : ''}>${S.busy === 'ghost' ? '<span class="spin"></span>' : ''}${t('Encrypt &amp; place ghost order')}</button>`;
  else
    action = `<button class="btn big" data-act="order" ${S.busy ? 'disabled' : ''}>${S.busy === 'order' ? '<span class="spin"></span>' : ''}${t('Encrypt &amp; place order')}</button>`;

  const ghostFields = isGhost
    ? `<div class="field" style="margin-top:8px">
        <label for="trigger"><span>${t('Trigger price (gUSD per gBNB)')}</span><span>${t('spot {p}', { p: price(S.spot) })}</span></label>
        <div class="row"><input id="trigger" inputmode="decimal" autocomplete="off" placeholder="0.00" value="${esc(S.trigger)}" /></div>
        <div class="seg" style="margin-top:8px">
          <button data-above="0" aria-pressed="${!S.above}">${t('Fire when price ≤ trigger')}</button>
          <button data-above="1" aria-pressed="${S.above}">${t('Fire when price ≥ trigger')}</button>
        </div>
      </div>
      <div class="field" style="margin-top:8px">
        <label><span>${t('Expires after')}</span></label>
        <div class="seg">${[1, 3, 7].map((d) => `<button data-days="${d}" aria-pressed="${S.days === d}">${d > 1 ? t('{d} days', { d }) : t('1 day')}</button>`).join('')}</div>
      </div>
      <p class="hint">${t('Ghost order slots: {used}/{max}.', { used: S.liveGhosts, max: S.maxGhosts })}</p>`
    : '';

  return `<section class="card" id="c-trade" aria-label="${t('Trade')}">
    <div class="tabs" role="tablist">
      <button role="tab" data-tab="swap" aria-selected="${!isGhost}">${t('Sealed swap')}</button>
      <button role="tab" data-tab="ghost" aria-selected="${isGhost}">${t('Ghost order')}</button>
    </div>
    <div class="field">
      <label for="amount"><span>${isGhost ? t('If triggered, sell') : t('You sell')}</span><span>${connected ? t('balance {b}', { b: sealed(from === 0 ? S.bal0 : S.bal1, 56) }) : ''}</span></label>
      <div class="row"><input id="amount" inputmode="decimal" autocomplete="off" placeholder="0.0" value="${esc(S.amount)}" />${tokenChip(from)}</div>
    </div>
    <button class="flip" data-act="flip" aria-label="${t('Switch direction')}">↓</button>
    <div class="field">
      <label><span>${t('You receive')}</span><span class="mono">${isGhost ? '' : estimate()}</span></label>
      <div class="row"><input disabled value="${isGhost ? t('at trigger') : t('at batch price')}" style="font-size:16px;color:var(--ink-3)" />${tokenChip(to)}</div>
    </div>
    ${ghostFields}
    ${action}
  </section>`;
}

function walletCard() {
  if (!S.account) {
    return `<section class="card" id="c-wallet"><h2>${t('Get started')}</h2><ol class="steps">
      <li><span>${t('<b>Connect a wallet</b> (MetaMask, Binance Wallet, OKX…). It switches to BSC Testnet for you.')}</span></li>
      <li><span>${t(
        '<b>Get free test tokens</b>: tBNB for gas from the {faucet} (needs a small mainnet BNB balance) or {bot} on Telegram (no requirements), then gBNB and gUSD with one click here.',
        {
          faucet: `<a href="${TBNB_FAUCET}" target="_blank" rel="noopener">${t('BNB Chain faucet')}</a>`,
          bot: `<a href="${TBNB_BOT}" target="_blank" rel="noopener">@faucet_trade_bot</a>`,
        },
      )}</span></li>
      <li><span>${t('<b>Place a sealed order.</b> Watch the public ledger: everyone sees a gold bar. You see your trade.')}</span></li>
    </ol></section>`;
  }
  const lowGas = !IS_LOCAL && S.gas < 2_000_000_000_000_000n;
  return `<section class="card" id="c-wallet">
    <h2>${t('Your encrypted balances')} <span class="right"><button class="btn ghost sm" data-act="reveal" ${S.busy ? 'disabled' : ''}>${S.busy === 'reveal' ? '<span class="spin"></span>' : ''}${permit ? t('Refresh private view') : t('Reveal (only to you)')}</button></span></h2>
    <div class="balances">
      <div class="b"><small>gBNB</small><b>${sealed(S.bal0, 90)}</b></div>
      <div class="b"><small>gUSD</small><b>${sealed(S.bal1, 90)}</b></div>
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">
      <button class="btn ghost sm" data-act="faucet" ${S.busy ? 'disabled' : ''}>${t('Get 10 gBNB + 6,000 gUSD')}</button>
      ${!IS_LOCAL ? `<a class="btn ghost sm" href="${TBNB_FAUCET}" target="_blank" rel="noopener">${t('tBNB faucet ↗')}</a><a class="btn ghost sm" href="${TBNB_BOT}" target="_blank" rel="noopener">${t('tBNB on Telegram ↗')}</a>` : ''}
    </div>
    ${lowGas ? `<p class="hint" style="color:var(--warn)">${t('You have {n} tBNB. Get a little from the faucet to pay gas.', { n: Number(formatUnits(S.gas, 18)).toFixed(4) })}</p>` : ''}
  </section>`;
}

function batchCard() {
  const b = S.batch;
  if (!b)
    return `<section class="card" id="c-batch"><h2>${t('Current batch')}</h2><p class="empty">${t('Loading…')}</p></section>`;
  const { secsLeft, ready } = batchCountdown();
  const n = b.marketOrders;
  const meter = Array.from(
    { length: Math.max(S.minOrders, Math.min(n, 12)) },
    (_, i) => `<span class="${i < n ? 'on' : ''}"></span>`,
  ).join('');
  const need = Math.max(0, S.minOrders - n);
  const mm = String(Math.floor(secsLeft / 60)).padStart(1, '0');
  const ss = String(secsLeft % 60).padStart(2, '0');
  const status = ready
    ? `<span class="stamp ok">${t('Ready to close')}</span>`
    : need
      ? `<span class="stamp">${need > 1 ? t('Needs {n} more orders', { n: need }) : t('Needs 1 more order')}</span>`
      : `<span class="stamp">${t('Closes in {t}', { t: `${mm}:${ss}` })}</span>`;

  const pending = S.pending
    .map(
      (
        p,
      ) => `<div class="item" style="margin-top:10px"><div><div class="what">${t('Batch #{id} is sealed', { id: p.id })}</div><div class="sub">${t('Its totals are being decrypted. Anyone can submit the result.')}</div></div>
      <button class="btn sm" data-settle="${p.id}" ${S.busy ? 'disabled' : ''}>${S.busy === `settle${p.id}` ? '<span class="spin"></span>' : ''}${t('Settle')}</button></div>`,
    )
    .join('');

  return `<section class="card" id="c-batch" aria-live="polite">
    <h2>${t('Current batch')} <span class="right">${status}</span></h2>
    <div class="batch-head"><span class="num">#${S.currentBatch}</span><span class="muted">${n === 1 ? t('1 sealed order') : t('{n} sealed orders', { n })} · ${S.liveGhosts === 1 ? t('1 ghost order watching') : t('{n} ghost orders watching', { n: S.liveGhosts })}</span></div>
    <div class="meter" aria-hidden="true">${meter}</div>
    <div class="kv">
      <div><small>${t('Spot price')}</small><b>${price(S.spot)}</b></div>
      <div><small>${t('Pool gBNB')}</small><b>${fmt(S.reserve0, 2)}</b></div>
      <div><small>${t('Pool gUSD')}</small><b>${fmt(S.reserve1, 0)}</b></div>
    </div>
    ${
      S.account
        ? `<button class="btn ${ready ? '' : 'ghost'}" style="width:100%;margin-top:14px" data-act="close" ${!ready || S.busy ? 'disabled' : ''}>${S.busy === 'close' ? '<span class="spin"></span>' : ''}${t('Close &amp; settle batch #{id}', { id: S.currentBatch })}</button>
         <p class="hint">${t('Anyone can close a batch once it has {n} orders and {s}s have passed.', { n: S.minOrders, s: S.dep?.batchSeconds ?? 60 })}</p>`
        : ''
    }
    ${pending}
  </section>`;
}

function ledgerCard() {
  const rows = S.feed
    .map((o) => {
      const mine = same(o.trader, S.account);
      const st = t(BATCH_STATE[o.batchId === S.currentBatch ? 0 : S.pending.some((p) => p.id === o.batchId) ? 1 : 2]);
      return `<tr class="${mine ? 'mine' : ''}">
        <td class="num">#${o.id}</td>
        <td class="num hide-sm">${short(o.trader)}${mine ? ` <span class="muted">${t('(you)')}</span>` : ''}</td>
        <td>${o.ghostId ? `<span class="muted">${t('ghost check')}</span>` : t('order')}</td>
        <td>${sealed(o.amount0, 64)}</td>
        <td>${sealed(o.amount1, 64)}</td>
        <td class="num muted hide-sm">#${o.batchId} ${st}</td>
      </tr>`;
    })
    .join('');
  const latest = S.recent[0];
  const settled = latest
    ? `<div class="split" style="margin-top:14px">
        <div><h3>${t('Batch #{id} · public result', { id: latest.id })}</h3>
          <div class="line"><span class="muted">${t('gBNB sold in')}</span><span class="mono">${fmt(latest.batch.total0)}</span></div>
          <div class="line"><span class="muted">${t('gUSD sold in')}</span><span class="mono">${fmt(latest.batch.total1)}</span></div>
          <div class="line"><span class="muted">${t('Price after')}</span><span class="mono">${price(latest.batch.priceAfter)}</span></div></div>
        <div><h3>${t('Still secret')}</h3>
          <div class="line"><span class="muted">${t('Who sold what')}</span>${sealed(undefined, 60)}</div>
          <div class="line"><span class="muted">${t("Each order's size")}</span>${sealed(undefined, 60)}</div>
          <div class="line"><span class="muted">${t('Ghost trigger prices')}</span>${sealed(undefined, 60)}</div></div>
      </div>`
    : '';
  return `<section class="card" id="c-ledger">
    <h2>${t('What the chain sees')} <span class="right muted">${t('latest orders')}</span></h2>
    ${
      rows
        ? `<div style="overflow-x:auto"><table class="ledger"><thead><tr><th>${t('Order')}</th><th class="hide-sm">${t('Trader')}</th><th>${t('Type')}</th><th>${t('gBNB in')}</th><th>${t('gUSD in')}</th><th class="hide-sm">${t('Batch')}</th></tr></thead><tbody>${rows}</tbody></table></div>`
        : historyReady
          ? `<p class="empty">${t('No orders yet. Be the first: everyone will see a gold bar.')}</p>`
          : `<p class="empty">${t('Loading orders…')}</p>`
    }
    ${settled}
  </section>`;
}

function myCard() {
  if (!S.account) return '';
  const claimable = S.myOrders.filter((o) => batchStatus(o).key === 'Ready to claim');
  // A ghost's check is worth claiming only if it fired. Once revealed, skip the zero ones.
  const worthClaiming = claimable.filter(
    (o) => !(S.revealed.get(o.amount0) === 0n && S.revealed.get(o.amount1) === 0n),
  );
  const orders = S.myOrders
    // Ghost checks that were claimed, or are revealed as zero, are noise: show only the newest one.
    .filter((o, i, all) => {
      if (!o.ghostId) return true;
      const zero = S.revealed.get(o.amount0) === 0n && S.revealed.get(o.amount1) === 0n;
      if (!o.claimed && !zero) return true;
      return all.findIndex((x) => x.ghostId === o.ghostId) === i;
    })
    .slice(0, 12)
    .map((o) => {
      const st = batchStatus(o);
      const noFill = !!o.ghostId && S.revealed.get(o.amount0) === 0n && S.revealed.get(o.amount1) === 0n;
      const btn = noFill
        ? `<span class="stamp ink">${t('No fill')}</span>`
        : st.key === 'Sealed · waiting' && !o.ghostId
          ? `<button class="btn ghost sm" data-cancel="${o.id}" ${S.busy ? 'disabled' : ''}>${t('Cancel')}</button>`
          : st.key === 'Ready to claim'
            ? `<button class="btn sm" data-claim="${o.id}" ${S.busy ? 'disabled' : ''}>${t('Claim')}</button>`
            : `<span class="stamp ${st.cls}">${st.label}</span>`;
      return `<div class="item"><div><div class="what">${orderLabel(o)}</div><div class="sub">${t('Order #{id} · batch #{b}', { id: o.id, b: o.batchId })}${o.ghostId ? t(' · from ghost #{g}', { g: o.ghostId }) : ''} · ${st.label}</div></div>${btn}</div>`;
    })
    .join('');
  const ghosts = S.myGhosts
    .filter((g) => !g.closed)
    .map((g) => {
      const trig = sealed(g.trigger, 60, (v) => price(v as bigint));
      const dir = S.revealed.has(g.above) ? (S.revealed.get(g.above) ? '≥' : '≤') : sealed(g.above, 14);
      const r0 = S.revealed.get(g.remaining0) as bigint | undefined;
      const r1 = S.revealed.get(g.remaining1) as bigint | undefined;
      const left =
        r0 === undefined || r1 === undefined
          ? sealed(g.remaining0, 70)
          : r0 === 0n && r1 === 0n
            ? `<span class="muted">${t('fired (nothing left)')}</span>`
            : `<span class="revealed">${t('{amt} waiting', { amt: r0 ? `${fmt(r0)} gBNB` : `${fmt(r1)} gUSD` })}</span>`;
      const expired = Number(g.expiresAt) < Math.max(S.now, S.chainTime);
      return `<div class="item"><div><div class="what">${t('Ghost #{id}: fire when price {dir} {trig}', { id: g.id, dir, trig })}</div><div class="sub">${left} · ${expired ? t('expired') : t('expires {date}', { date: new Date(Number(g.expiresAt) * 1000).toLocaleString() })}</div></div>
        <button class="btn ghost sm" data-cancelghost="${g.id}" ${S.busy ? 'disabled' : ''}>${expired ? t('Withdraw') : t('Cancel')}</button></div>`;
    })
    .join('');
  return `<section class="card" id="c-mine">
    <h2>${t('Your orders')} <span class="right">${
      worthClaiming.length > 1
        ? `<button class="btn sm" data-claimall="${worthClaiming.map((o) => o.id).join(',')}" ${S.busy ? 'disabled' : ''}>${t('Claim all ({n})', { n: worthClaiming.length })}</button>`
        : ''
    }</span></h2>
    ${ghosts ? `<div class="list" style="margin-bottom:10px">${ghosts}</div>` : ''}
    <div class="list">${orders || `<p class="empty">${historyReady ? t('No orders yet.') : t('Loading orders…')}</p>`}</div>
    ${S.myOrders.length || S.myGhosts.length ? `<p class="hint">${t('Payouts arrive as encrypted balances. Press <b>Reveal</b> to see amounts; nobody else can.')}</p>` : ''}
  </section>`;
}

function footer() {
  const link = (a?: string) =>
    a && EXPLORER
      ? `<a href="${EXPLORER}/address/${a}#code" target="_blank" rel="noopener" class="mono">${short(a)}</a>`
      : a
        ? `<span class="mono">${short(a)}</span>`
        : '';
  if (onPay())
    return `<footer>
    <span>${t('Ghost Pay moves real tokens on BNB Chain through AnomaPay, which is in beta. Start with a small amount.')}</span>
    <a href="https://anomapay.app" target="_blank" rel="noopener">AnomaPay</a>
  </footer>`;
  return `<footer>
    <span>${t('Pool {a}', { a: link(S.dep?.pool) })}</span><span>gBNB ${link(S.dep?.token0)}</span><span>gUSD ${link(S.dep?.token1)}</span>${S.dep?.launchpad ? `<span>${t('Launchpad {a}', { a: link(S.dep.launchpad) })}</span>` : ''}${S.dep?.gwbnb ? `<span>gwBNB ${link(S.dep.gwbnb)}</span>` : ''}
    <span>${t('Test tokens only. No real value.')}</span>
  </footer>`;
}

// ================================================================ events

function bind() {
  app.querySelectorAll<HTMLElement>('[data-act]').forEach((el) =>
    el.addEventListener('click', (ev) => {
      const a = el.dataset.act;
      // Clicks inside the account menu re-render the header; don't let the outside-click handler see them.
      if (a === 'account' || a === 'copyacct' || a === 'lang') ev.stopPropagation();
      if (a === 'connect') connect();
      else if (a === 'enable') enable();
      else if (a === 'faucet') faucet();
      else if (a === 'order') placeOrder();
      else if (a === 'ghost') placeGhost();
      else if (a === 'close') closeAndSettle();
      else if (a === 'reveal') revealAll();
      else if (a === 'nav' || a === 'navclose') {
        S.nav = a === 'nav' ? !S.nav : false;
        render();
      } else if (a === 'cta') {
        if (S.track === 'launch') return Launch.scrollToCreate();
        if (S.track === 'raise') return Raise.scrollToCreate();
        document
          .querySelector('[aria-label="' + t('Trade') + '"]')
          ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        document.getElementById('amount')?.focus({ preventScroll: true });
      } else if (a === 'account') {
        S.menu = !S.menu;
        render();
      } else if (a === 'disconnect') disconnect();
      else if (a === 'copyacct' && S.account) {
        S.menu = false;
        render();
        navigator.clipboard.writeText(S.account).then(
          () => toast(t('Address copied.')),
          () => toast(t('Copy this address: {a}', { a: S.account! }), '', 15000),
        );
      } else if (a === 'lang') {
        S.langMenu = !S.langMenu;
        S.menu = false;
        render();
      } else if (a === 'copyaddr' && S.account)
        navigator.clipboard.writeText(S.account).then(
          () => toast(t('Address copied. Paste it into the faucet.')),
          () => toast(t('Copy this address: {a}', { a: S.account! }), '', 15000),
        );
      else if (a === 'flip') {
        S.sellToken = S.sellToken === 0 ? 1 : 0;
        render();
      }
    }),
  );
  app.querySelectorAll<HTMLElement>('[data-tab]').forEach((el) =>
    el.addEventListener('click', () => {
      S.tab = el.dataset.tab as 'swap' | 'ghost';
      render();
    }),
  );
  app.querySelectorAll<HTMLElement>('[data-above]').forEach((el) =>
    el.addEventListener('click', () => {
      S.above = el.dataset.above === '1';
      render();
    }),
  );
  app.querySelectorAll<HTMLElement>('[data-days]').forEach((el) =>
    el.addEventListener('click', () => {
      S.days = Number(el.dataset.days);
      render();
    }),
  );
  app
    .querySelectorAll<HTMLElement>('[data-settle]')
    .forEach((el) => el.addEventListener('click', () => settleOnly(BigInt(el.dataset.settle!))));
  app
    .querySelectorAll<HTMLElement>('[data-claim]')
    .forEach((el) => el.addEventListener('click', () => claim([BigInt(el.dataset.claim!)])));
  app
    .querySelectorAll<HTMLElement>('[data-claimall]')
    .forEach((el) => el.addEventListener('click', () => claim(el.dataset.claimall!.split(',').map(BigInt))));
  app
    .querySelectorAll<HTMLElement>('[data-cancel]')
    .forEach((el) => el.addEventListener('click', () => cancelOrder(BigInt(el.dataset.cancel!))));
  app
    .querySelectorAll<HTMLElement>('[data-cancelghost]')
    .forEach((el) => el.addEventListener('click', () => cancelGhost(BigInt(el.dataset.cancelghost!))));

  app.querySelectorAll<HTMLElement>('[data-lang]').forEach((el) =>
    el.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      S.langMenu = false;
      await setLang(el.dataset.lang as Lang);
      Home.reset();
      Start.reset();
      render();
    }),
  );
  app
    .querySelectorAll<HTMLElement>('[data-guide]')
    .forEach((el) => el.addEventListener('click', () => spotlight(document.querySelector(el.dataset.guide!))));

  Launch.bind(app);
  Raise.bind(app);
  Pay.bind(app);
  Route.bind(app);
  bindDocs(app);

  const amount = document.getElementById('amount') as HTMLInputElement | null;
  amount?.addEventListener('input', () => {
    S.amount = amount.value.replace(/[^0-9.]/g, '');
    const est = amount.closest('.card')?.querySelectorAll('.field label .mono')[0];
    if (est && S.tab === 'swap') est.textContent = estimate();
  });
  const trigger = document.getElementById('trigger') as HTMLInputElement | null;
  trigger?.addEventListener('input', () => (S.trigger = trigger.value.replace(/[^0-9.]/g, '')));
}

// ================================================================ boot

const routeFromHash = (): TrackId => trackById(location.hash.slice(1).split('?')[0])?.id ?? S.track;
const docsFromHash = () => location.hash === '#docs';
const startFromHash = () => location.hash === '#start';
const homeFromHash = () => !location.hash || location.hash === '#' || location.hash === '#home';

async function boot() {
  await ready;
  initFx();
  S.docs = docsFromHash();
  S.home = homeFromHash();
  S.start = startFromHash();
  S.track = S.docs || S.home || S.start ? 'swap' : routeFromHash();
  if (S.home) intro();
  window.addEventListener('hashchange', () => {
    S.docs = docsFromHash();
    S.home = homeFromHash();
    S.start = startFromHash();
    S.track = routeFromHash();
    S.menu = false;
    S.nav = false;
    render();
    window.scrollTo({ top: 0 });
    if (inModule() && (S.track === 'launch' || S.track === 'raise')) refresh().catch(() => {});
    if (onPay()) Pay.enter();
  });
  render();
  if (onPay()) Pay.enter();
  try {
    S.dep = await loadDeployment();
    // Ghost Raise is listed as live only where its contracts are deployed.
    trackById('raise')!.live = !!S.dep.raiseFactory;
  } catch (e) {
    S.error = errMsg(e);
    render();
    return;
  }
  render();
  try {
    await refresh();
  } catch (e) {
    toast(t("Couldn't reach BSC Testnet: {e}. Retrying…", { e: esc(errMsg(e)) }), 'err');
  }
  document.addEventListener('click', (e) => {
    if (S.menu && !(e.target as HTMLElement).closest('.acct-wrap')) {
      S.menu = false;
      render();
    }
    if (S.langMenu && !(e.target as HTMLElement).closest('.lang-wrap')) {
      S.langMenu = false;
      render();
    }
  });
  document.addEventListener('keydown', (e) => {
    if ((S.menu || S.langMenu) && e.key === 'Escape') {
      S.menu = false;
      S.langMenu = false;
      render();
    }
  });
  await reconnect();
  setInterval(() => {
    S.now = Math.floor(Date.now() / 1000);
    S.chainTime = S.chainTime ? S.chainTime + 1 : 0;
    if (inModule() && S.track === 'launch') Launch.tick();
    if (inModule() && S.track === 'raise') Raise.tick();
    const el = document.querySelector('.card[aria-live] .stamp');
    if (el && !S.busy) {
      const { secsLeft, ready } = batchCountdown();
      const need = Math.max(0, S.minOrders - (S.batch?.marketOrders ?? 0));
      if (!need && !ready && secsLeft > 0)
        el.textContent = t('Closes in {t}', {
          t: `${Math.floor(secsLeft / 60)}:${String(secsLeft % 60).padStart(2, '0')}`,
        });
      else if (ready && el.textContent !== t('Ready to close')) render();
    }
  }, 1000);
  setInterval(
    () => {
      if (!S.busy && document.visibilityState === 'visible' && !(document.activeElement instanceof HTMLInputElement))
        refresh().catch(() => {});
    },
    IS_LOCAL ? 3000 : 8000,
  );
}

boot();
