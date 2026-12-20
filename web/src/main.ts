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
  MIN_GAS_TEXT,
  MIN_GAS_WEI,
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
    <a class="btn ghost sm" href="${TBNB_BOT}" target="_blank" rel="noopener">${t('Telegram bot')} ↗</a>
    <a class="btn ghost sm" href="${TBNB_FAUCET}" target="_blank" rel="noopener">${t('BNB faucet')} ↗</a>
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
  drawer: false, // wallet panel open
  drawerTab: 'tokens' as 'tokens' | 'activity',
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
  // A feature that failed to load because a deploy replaced its file: the new version fixes it.
  if (kind === 'err' && STALE_CHUNK.test(html) && reloadOnce()) html = t('A new version of Ghost Agent is out.');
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
let current: { provider: EIP1193Provider; id: string; icon?: string; name?: string } | undefined;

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
    current = { provider, id: o.id, icon: o.icon, name: o.name };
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

let busySince = 0;
async function busy(tag: string, fn: () => Promise<unknown>) {
  if (S.busy) return;
  S.busy = tag;
  busySince = Date.now();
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

/** Not enough tBNB to pay a claim's fee (known only once the balance was read for this account). */
const gasShort = () => !IS_LOCAL && !!S.account && S.gasFor === S.account && S.gas < MIN_GAS_WEI;
const tbnbLeft = () => Number(formatUnits(S.gas, 18)).toFixed(4);

const faucet = () => {
  if (gasShort())
    return toast(
      t('Hold at least {n} tBNB to claim. It pays the network fee. You have {b}.', { n: MIN_GAS_TEXT, b: tbnbLeft() }),
      'err',
      9000,
    );
  return claimFaucet();
};

const claimFaucet = () =>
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

/** `contracts`: the lowercase addresses this signature lets the owner read. */
type Permit = { keyPair: unknown; permit: unknown; expires: number; contracts: string[] };
let permit: Permit | undefined;
/** The SDK accepts at most 10 contracts in one decryption signature. */
const MAX_PERMIT_CONTRACTS = 10;
const swapContracts = () => [pool(), tok(0), tok(1)].map((a) => a.toLowerCase());
const permitKey = () => `ghostswap:permit:${CHAIN_ID}:${S.dep?.pool}:${S.account?.toLowerCase()}`;

async function loadPermit() {
  try {
    const raw = localStorage.getItem(permitKey());
    if (!raw) return;
    const p = JSON.parse(raw) as { keyPair: unknown; permit: unknown; expires: number; contracts?: string[] };
    if (p.expires * 1000 < Date.now()) return;
    const fhe = await getFhevm(S.dep!);
    const keyPair = await fhe.parseTransportKeyPair(p.keyPair as never);
    permit = {
      keyPair,
      permit: await fhe.parseSignedDecryptionPermit({ serializedPermit: p.permit, transportKeyPair: keyPair } as never),
      expires: p.expires,
      // Permits saved before this field existed covered the pool and its two tokens.
      contracts: p.contracts ?? swapContracts(),
    };
    render();
  } catch {
    permit = undefined;
  }
}

/** One signature for the pool, its tokens and any `extra` contracts (your Launch tokens). Signs again only when something new is needed. */
async function unlock(extra: Address[] = []): Promise<boolean> {
  const need = [...new Set([...swapContracts(), ...extra.map((a) => a.toLowerCase())])];
  if (permit && permit.expires * 1000 > Date.now() && need.every((c) => permit!.contracts.includes(c))) return true;
  // About to ask for a signature: cover the Launch tokens you hold too, so the wallet panel needs no second one.
  try {
    await Launch.refreshHoldings();
  } catch {
    /* holdings are optional here */
  }
  const held = Launch.holdings().map((h) => h.token.toLowerCase());
  const want = [...new Set([...need, ...held])].slice(0, MAX_PERMIT_CONTRACTS);
  const fhe = await getFhevm(S.dep!);
  const keyPair = await fhe.generateTransportKeyPair();
  const start = Math.floor(Date.now() / 1000) - 60;
  const duration = 7 * 86400;
  toast(t('Sign the message in your wallet. It is free and lets only you read your encrypted values for 7 days.'));
  const signed = await fhe.signDecryptionPermit({
    contractAddresses: want as Address[],
    startTimestamp: start,
    durationSeconds: duration,
    signerAddress: S.account!,
    signer: S.wallet!,
    transportKeyPair: keyPair,
  });
  permit = { keyPair, permit: signed, expires: start + duration, contracts: want };
  try {
    const store = {
      keyPair: await fhe.serializeTransportKeyPair({ transportKeyPair: keyPair }),
      permit: await fhe.serializeSignedDecryptionPermit({ signedPermit: signed }),
      expires: permit.expires,
      contracts: want,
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

async function reveal(groups: { contract: Address; handles: Hex[] }[], extra: Address[] = []) {
  await busy('reveal', async () => {
    try {
      await unlock(extra);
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

function swapGroups() {
  const orderHandles = S.myOrders.flatMap((o) => [o.amount0, o.amount1]);
  const ghostHandles = S.myGhosts.flatMap((g) => [g.remaining0, g.remaining1, g.trigger, g.above]);
  return [
    { contract: tok(0), handles: [S.bal0] },
    { contract: tok(1), handles: [S.bal1] },
    { contract: pool(), handles: [...orderHandles, ...ghostHandles] },
  ];
}

function revealAll() {
  return reveal(swapGroups());
}

/** The wallet panel's eye: swap balances, orders and your Launch tokens, under one signature. */
async function revealWallet() {
  const held = Launch.holdings();
  const room = MAX_PERMIT_CONTRACTS - swapContracts().length;
  const covered = held.slice(0, room);
  await reveal(
    [...swapGroups(), ...covered.map((h) => ({ contract: h.token, handles: [h.handle] }))],
    covered.map((h) => h.token),
  );
  // More tokens than one signature can cover: the rest get a second one.
  if (held.length <= room) return;
  await busy('dreveal', async () => {
    try {
      await Launch.revealHoldings();
    } catch (e) {
      toast(t("Couldn't decrypt: {e}", { e: esc(errMsg(e)) }), 'err', 9000);
    }
  });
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
          : track.id === 'swap' && track.live
            ? swapView()
            : `${moduleHero(track)}${track.live ? liveModule(track) : buildingModule(track)}`;
  app.innerHTML = `<div class="app-shell">
    <div class="page">${header()}<div class="page-body ${S.home ? 'is-home' : ''}">${body}${footer()}</div></div>
    ${S.drawer && S.account ? drawer() : ''}
    ${netNote()}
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

/** Top bar: logo, one link per live module, then network, language and wallet. */
// Which network a page runs on, as a small floating note instead of a header badge. Shown on pages that send
// transactions (testnet modules and Pay on mainnet); dismissable, and stays dismissed for the browser session.
const NET_NOTE_KEY = 'ghostagent:netnote:';
const netSeen = new Set<string>();
function netHidden(kind: string) {
  try {
    return sessionStorage.getItem(NET_NOTE_KEY + kind) === '1';
  } catch {
    return false;
  }
}
const OCTOPUS = `<svg class="nn-octo" viewBox="0 0 40 36" width="30" height="27" aria-hidden="true"><g class="nn-tent" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M9 20c-3 4-6 5-7 10"/><path d="M15 22c-1 4-3 7-4 11"/><path d="M25 22c1 4 3 7 4 11"/><path d="M31 20c3 4 6 5 7 10"/></g><path d="M20 3c-8 0-13 6-13 12 0 5 4 8 13 8s13-3 13-8C33 9 28 3 20 3z" fill="currentColor"/><circle cx="15.5" cy="13.5" r="2.6" fill="#0a0a0a"/><circle cx="24.5" cy="13.5" r="2.6" fill="#0a0a0a"/><circle cx="16.3" cy="12.7" r="0.9" fill="#fff"/><circle cx="25.3" cy="12.7" r="0.9" fill="#fff"/></svg>`;

function netNote() {
  const tr = trackById(S.track);
  if (!inModule() || S.error || !tr?.live || tr.id === 'route') return '';
  const kind = onPay() ? 'main' : IS_LOCAL ? 'local' : 'test';
  if (netHidden(kind)) return '';
  const first = !netSeen.has(kind);
  netSeen.add(kind);
  const name = kind === 'main' ? t('BNB Chain') : kind === 'local' ? t('Local node') : t('BSC Testnet');
  const note =
    kind === 'main' ? t('Real tokens. Start with a small amount.') : t('Test tokens. They have no real value.');
  return `<aside class="net-note ${kind} ${first ? 'in' : ''}" role="status"><span class="nn-text">${kind === 'main' ? `<b>${name}</b>` : `<span class="nn-track"><span class="nn-badge"><span class="nn-swim">${OCTOPUS}<b>${name}</b></span></span></span>`}<small>${note}</small></span><button class="x" data-act="netclose" data-net="${kind}" aria-label="${t('Close')}">${icon(ICON_X, 14)}</button></aside>`;
}

function header() {
  const acct = S.account
    ? `<button class="pill mono acct" data-act="drawer" aria-haspopup="dialog" aria-expanded="${S.drawer}" title="${S.account}">${walletIcon(18)}${short(S.account)}</button>`
    : `<button class="btn" data-act="connect">${t('Connect wallet')}</button>`;
  const link = (href: string, label: string, on: boolean) =>
    `<a href="${href}" class="${on ? 'on' : ''}" ${on ? 'aria-current="page"' : ''}>${label}</a>`;
  const mods = TRACKS.filter((x) => x.live)
    .map((tr) => link(`#${tr.id}`, esc(tr.module.replace(/^Ghost /, '')), inModule() && tr.id === S.track))
    .join('');
  return `<header class="top">
    <a class="logo" href="#home" aria-label="Ghost Agent"><img src="./logo.svg" alt="" width="30" height="30" /><span class="logo-text">Ghost Agent</span></a>
    <nav class="topnav" aria-label="${t('Modules')}">${mods}${link('#docs', t('Docs'), S.docs)}</nav>
    <span class="spacer"></span>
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

/** Docs page: the whitepaper, rendered in the app. */
function docsView() {
  return `<section class="module-hero">
    <h1>${t('Docs')}</h1>
    <p>${t('How each module works, what stays hidden, and the limits.')}</p>
  </section>
  <article class="card doc">${docsHtml()}</article>`;
}

/** Short title for a module page: name, one line, and where it runs. */
function moduleHero(tr: Track) {
  const cta =
    !tr.live || !S.account || (tr.id !== 'launch' && tr.id !== 'raise')
      ? ''
      : `<button class="btn ghost sm" data-act="cta">${tr.id === 'launch' ? t('Create a launch') : t('Create a raise')}</button>`;
  return `<section class="module-hero">
    <h1>${esc(tr.module)}</h1>
    <p>${t(tr.pitch)}</p>
    <div class="mh-meta"><span class="tr-status ${tr.live ? 'live' : ''}">${!tr.live ? t('Building') : tr.id === 'route' ? t('Runs in your browser') : tr.mainnet ? t('Real tokens') : t('Free test tokens')}</span>${cta}</div>
  </section>`;
}

function liveModule(tr: Track) {
  if (tr.id === 'launch') return Launch.appView();
  if (tr.id === 'raise') return Raise.appView();
  if (tr.id === 'pay') return Pay.appView();
  return Route.appView();
}

/** A module that isn't built yet: how it will work, plainly marked as not live. */
function buildingModule(tr: Track) {
  return `<section class="card"><h2>${t('How it will work')}</h2><ol class="steps">${tr.plan.map((x) => `<li><span>${t(x)}</span></li>`).join('')}</ol></section>
    <p class="notice">${t('Not live yet. When this module ships, it will run here as a real flow, not a simulation.')} <a href="#swap">${t('Try Ghost Swap, which is live')}</a></p>`;
}

// ---------------------------------------------------------------- wallet panel

function walletIcon(size: number) {
  const src = current?.icon;
  return src && /^data:image\/|^https:\/\/|^\/wallets\//.test(src)
    ? `<img class="w-ico" src="${esc(src)}" alt="" width="${size}" height="${size}" />`
    : `<img class="w-ico" src="./logo.svg" alt="" width="${size}" height="${size}" />`;
}

const ICON_COPY = '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a1 1 0 0 1 1-1h10"/>';
const ICON_POWER = '<path d="M12 3v9"/><path d="M6.3 6.3a8 8 0 1 0 11.4 0"/>';
const ICON_EYE = '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>';
const ICON_X = '<path d="M6 6l12 12M18 6L6 18"/>';

/** Your wallet, like a wallet app: address, total, tokens and activity. Amounts stay hidden until you show them. */
function drawer() {
  const b0 = S.revealed.get(S.bal0);
  const b1 = S.revealed.get(S.bal1);
  const shown = typeof b0 === 'bigint' && typeof b1 === 'bigint';
  // Total in gUSD at the pool's current price. Test tokens: no dollar value is claimed.
  const total = shown && S.spot ? (b0 * S.spot) / 10n ** BigInt(DEC) + b1 : undefined;
  const valueOf = (k: 0 | 1) => {
    const v = k === 0 ? b0 : b1;
    if (typeof v !== 'bigint') return '';
    return k === 0 && S.spot ? `≈ ${fmt((v * S.spot) / 10n ** BigInt(DEC), 2)} gUSD` : '';
  };
  const dis = S.busy ? 'disabled' : '';
  const tokenRow = (k: 0 | 1) => `<li class="dr-tok">
      <span class="token ${k === 1 ? 'usd' : ''}"><i></i></span>
      <span class="dr-name"><b>${sym(k)}</b><small>${t('BSC Testnet · hidden')}</small></span>
      <span class="dr-amt"><b>${sealed(k === 0 ? S.bal0 : S.bal1, 70)}</b><small>${valueOf(k)}</small></span>
      <span class="dr-act"><button class="btn ghost sm" data-trade="sell${k}">${t('Sell')}</button><button class="btn ghost sm" data-trade="buy${k}">${t('Buy')}</button></span>
    </li>`;
  const gasRow = IS_LOCAL
    ? ''
    : `<li class="dr-tok">
      <span class="dr-coin" aria-hidden="true">t</span>
      <span class="dr-name"><b>tBNB</b><small>${t('BSC Testnet · public, pays fees')}</small></span>
      <span class="dr-amt"><b>${Number(formatUnits(S.gas, 18)).toFixed(4)}</b><small></small></span>
      <span class="dr-act"><a class="btn ghost sm" href="${TBNB_BOT}" target="_blank" rel="noopener">${t('Get more')} ↗</a></span>
    </li>`;
  const launchRows = Launch.holdings()
    .map(
      (h) => `<li class="dr-tok">
      <span class="dr-coin" aria-hidden="true">${esc(h.symbol.slice(0, 1))}</span>
      <span class="dr-name"><b>${esc(h.symbol)}</b><small>${t('Ghost Launch · hidden')}</small></span>
      <span class="dr-amt"><b>${sealed(h.handle, 70)}</b><small>${esc(h.name)}</small></span>
      <span class="dr-act"><button class="btn ghost sm" data-lview="${h.id}">${t('View launch')}</button></span>
    </li>`,
    )
    .join('');
  const activity = S.myOrders
    .slice(0, 20)
    .map((o) => {
      const st = batchStatus(o);
      return `<li class="dr-ev"><span class="dr-name"><b>${o.ghostId ? t('Limit check') : t('Hidden swap')}</b><small>${t('Order #{id} · batch #{b}', { id: o.id, b: o.batchId })}</small></span>
        <span class="dr-amt"><b>${orderLabel(o)}</b>${
          st.key === 'Ready to claim'
            ? `<button class="btn sm" data-claim="${o.id}" ${dis}>${t('Claim')}</button>`
            : `<small>${st.label}</small>`
        }</span></li>`;
    })
    .join('');
  return `<div class="scrim dr-scrim" data-act="drawer"></div>
  <aside class="drawer" role="dialog" aria-modal="true" aria-label="${t('Your wallet')}">
    <div class="dr-top">
      <button class="dr-addr" data-act="copyacct" title="${t('Copy address')}">${walletIcon(22)}<span class="mono">${short(S.account!)}</span>${icon(ICON_COPY, 16)}</button>
      <span class="spacer"></span>
      <button class="icon-btn round" data-act="disconnect" aria-label="${t('Disconnect')}" title="${t('Disconnect')}">${icon(ICON_POWER, 18)}</button>
      <button class="icon-btn round" data-act="drawer" aria-label="${t('Close')}">${icon(ICON_X, 18)}</button>
    </div>
    <div class="dr-total">
      <b>${total !== undefined ? `${fmt(total, 2)} <span>gUSD</span>` : sealed(undefined, 150)}</b>
      <button class="icon-btn round" data-act="dreveal" ${dis} aria-label="${t('Show amounts')}" title="${t('Show amounts')}">${S.busy === 'reveal' || S.busy === 'dreveal' ? '<span class="spin"></span>' : icon(ICON_EYE, 18)}</button>
    </div>
    <p class="dr-cap">${shown ? t('gBNB and gUSD at today’s pool price. Only you can see this.') : t('Hidden. Tap the eye to see it. Nobody else can.')}</p>
    ${onPay() ? `<p class="dr-cap">${t('Ghost Pay balances are on the Pay page.')}</p>` : ''}
    <div class="dr-tabs" role="tablist">
      <button role="tab" data-dtab="tokens" aria-selected="${S.drawerTab === 'tokens'}">${t('Tokens')}</button>
      <button role="tab" data-dtab="activity" aria-selected="${S.drawerTab === 'activity'}">${t('Activity')}</button>
    </div>
    <div class="dr-body">${
      S.drawerTab === 'tokens'
        ? `<ul class="dr-list">${tokenRow(0)}${tokenRow(1)}${launchRows}${gasRow}</ul>
           <button class="btn ghost dr-faucet" data-act="faucet" ${dis} ${gasShort() ? 'aria-disabled="true"' : ''}>${S.busy === 'faucet' ? '<span class="spin"></span>' : ''}${t('Get 10 gBNB + 6,000 gUSD')}</button>
           <p class="dr-note ${gasShort() ? 'warn' : ''}">${t('Hold at least {n} tBNB to claim. You have {b}.', { n: MIN_GAS_TEXT, b: tbnbLeft() })}${gasShort() ? ` <a href="${TBNB_BOT}" target="_blank" rel="noopener">${t('Get tBNB')} ↗</a>` : ''}</p>`
        : activity
          ? `<ul class="dr-list">${activity}</ul>`
          : `<p class="empty">${historyReady ? t('No activity yet. Your swaps show up here.') : t('Loading orders…')}</p>`
    }</div>
  </aside>`;
}

// ---------------------------------------------------------------- Ghost Swap

/** One column, like a wallet: the swap card, your orders, then what the public sees. */
function swapView() {
  return `<div class="sw-col">${tradeCard()}${myCard()}${ledgerCard()}</div>`;
}

type Next = { act: string; label: string; disabled?: boolean };

/** The single thing to do next, from real wallet and chain state. Shown as the card's one button. */
function nextStep(): Next {
  const isGhost = S.tab === 'ghost';
  if (!S.account) return { act: 'connect', label: t('Connect wallet') };
  if (gasShort()) return { act: '', label: t('Add test BNB to continue'), disabled: true };
  if (S.loaded && isZero(S.bal0) && isZero(S.bal1)) return { act: 'faucet', label: t('Get free test tokens') };
  if (!S.operatorOk) return { act: 'enable', label: t('Enable trading') };
  const amt = parsedAmount();
  if (!amt) return { act: '', label: t('Enter an amount'), disabled: true };
  const bal = S.revealed.get(S.sellToken === 0 ? S.bal0 : S.bal1);
  if (typeof bal === 'bigint' && amt > bal)
    return { act: '', label: t('Not enough {s}', { s: sym(S.sellToken) }), disabled: true };
  if (isGhost) {
    let trig = 0n;
    try {
      trig = parseUnits(S.trigger.trim() || '0', DEC);
    } catch {
      /* not a number yet */
    }
    if (trig <= 0n) return { act: '', label: t('Enter a price'), disabled: true };
    return { act: 'ghost', label: t('Place hidden limit order') };
  }
  return { act: 'order', label: t('Swap privately') };
}

function actionButton() {
  const n = nextStep();
  const spin = S.busy && S.busy === n.act ? '<span class="spin"></span>' : '';
  return `<button class="btn big" id="sw-go" ${n.act ? `data-act="${n.act}"` : ''} ${n.disabled || S.busy ? 'disabled' : ''}>${spin}${n.label}</button>`;
}

/** Fill in the button and estimate as the amount changes, without re-rendering the input. */
function syncTrade() {
  const go = document.getElementById('sw-go');
  if (go) go.outerHTML = actionButton();
  const fresh = document.getElementById('sw-go');
  fresh?.addEventListener('click', () => {
    const a = fresh.dataset.act;
    if (a === 'connect') connect();
    else if (a === 'faucet') faucet();
    else if (a === 'enable') enable();
    else if (a === 'order') placeOrder();
    else if (a === 'ghost') placeGhost();
  });
  const est = document.getElementById('sw-est');
  if (est) est.textContent = estimateNum();
}

function estimateNum(): string {
  const amt = parsedAmount();
  if (!amt || !S.reserve0) return '0';
  const out = S.sellToken === 0 ? (amt * S.reserve1) / S.reserve0 : (amt * S.reserve0) / S.reserve1;
  return `≈ ${fmt(out)}`;
}

function tradeCard() {
  const connected = !!S.account;
  const from = S.sellToken;
  const to = from === 0 ? 1 : 0;
  const isGhost = S.tab === 'ghost';
  const tokenChip = (k: 0 | 1) => `<span class="token ${k === 1 ? 'usd' : ''}"><i></i>${sym(k)}</span>`;
  const balOf = (k: 0 | 1) => (k === 0 ? S.bal0 : S.bal1);
  const bal = S.revealed.get(balOf(from));
  const balRow = connected
    ? `<div class="sw-sub"><span>${t('Balance')} ${sealed(balOf(from), 54)}</span>${
        typeof bal === 'bigint'
          ? bal > 0n
            ? `<button class="sw-max" data-max="1">${t('Max')}</button>`
            : ''
          : `<button class="sw-max" data-act="reveal" ${S.busy ? 'disabled' : ''}>${t('Show')}</button>`
      }</div>`
    : '';

  const noGas = connected && gasShort();
  const gas = noGas
    ? `<div class="sw-gas">
        <b>${t('You need a little test BNB for fees')}</b>
        <small>${t('Hold at least {n} tBNB to claim. You have {b}.', { n: MIN_GAS_TEXT, b: tbnbLeft() })}</small>
        <span>${t('It’s free. Send it to your address, then come back. This page updates by itself.')}</span>
        <div class="sw-gas-act">
          <button class="btn ghost sm" data-act="copyaddr">${t('Copy my address')}</button>
          <a class="btn ghost sm" href="${TBNB_BOT}" target="_blank" rel="noopener">${t('Telegram bot')} ↗</a>
          <a class="btn ghost sm" href="${TBNB_FAUCET}" target="_blank" rel="noopener">${t('BNB faucet')} ↗</a>
        </div>
      </div>`
    : '';

  const second = isGhost
    ? `<div class="sw-field">
        <label for="trigger">${S.above ? t('Sell when the price rises to') : t('Sell when the price drops to')}</label>
        <div class="sw-row"><input id="trigger" class="sw-amt" inputmode="decimal" autocomplete="off" placeholder="0" value="${esc(S.trigger)}" /><span class="sw-unit">gUSD</span></div>
        <div class="sw-sub"><span>${t('Now {p}', { p: price(S.spot) })}</span>
          <span class="seg sm" role="group" aria-label="${t('Direction')}">
            <button data-above="0" aria-pressed="${!S.above}">${t('Drops to')}</button>
            <button data-above="1" aria-pressed="${S.above}">${t('Rises to')}</button>
          </span></div>
      </div>
      <div class="sw-line"><span>${t('Expires in')}</span><span class="seg sm">${[1, 3, 7].map((d) => `<button data-days="${d}" aria-pressed="${S.days === d}">${d > 1 ? t('{d} days', { d }) : t('1 day')}</button>`).join('')}</span></div>`
    : `<div class="sw-field">
        <label>${t('Buy')}</label>
        <div class="sw-row"><output class="sw-amt dim" id="sw-est">${estimateNum()}</output>${tokenChip(to)}</div>
        <div class="sw-sub"><span>${t('Fills at the batch price')}</span></div>
      </div>`;

  return `<section class="card sw-card" id="c-trade" aria-label="${t('Trade')}">
    <div class="sw-tabs" role="tablist">
      <button role="tab" data-tab="swap" aria-selected="${!isGhost}">${t('Swap')}</button>
      <button role="tab" data-tab="ghost" aria-selected="${isGhost}">${t('Limit')}</button>
    </div>
    <div class="sw-field">
      <label for="amount">${t('Sell')}</label>
      <div class="sw-row"><input id="amount" class="sw-amt" inputmode="decimal" autocomplete="off" placeholder="0" value="${esc(S.amount)}" />${tokenChip(from)}</div>
      ${balRow}
    </div>
    <button class="flip" data-act="flip" aria-label="${t('Switch direction')}">↓</button>
    ${second}
    ${gas}
    ${actionButton()}
    ${batchStrip()}
  </section>`;
}

/** When your order fills: the open batch, in one line. */
function batchStrip() {
  const b = S.batch;
  if (!b) return `<div class="sw-batch batch-head"><span>${t('Loading…')}</span></div>`;
  const { secsLeft, ready } = batchCountdown();
  const n = b.marketOrders;
  const need = Math.max(0, S.minOrders - n);
  const mm = Math.floor(secsLeft / 60);
  const ss = String(secsLeft % 60).padStart(2, '0');
  const when = ready
    ? t('Ready to close')
    : need
      ? need > 1
        ? t('Needs {n} more orders', { n: need })
        : t('Needs 1 more order')
      : t('Closes in {t}', { t: `${mm}:${ss}` });
  const pending = S.pending
    .map(
      (p) =>
        `<div class="sw-line"><span>${t('Batch #{id} is closed. Anyone can settle it.', { id: p.id })}</span><button class="btn sm" data-settle="${p.id}" ${S.busy ? 'disabled' : ''}>${S.busy === `settle${p.id}` ? '<span class="spin"></span>' : ''}${t('Settle')}</button></div>`,
    )
    .join('');
  return `<div class="sw-batch batch-head" aria-live="polite">
      <span>${t('Batch #{id}', { id: S.currentBatch })} · ${n === 1 ? t('1 hidden order') : t('{n} hidden orders', { n })}</span>
      <span class="stamp ${ready ? 'ok' : ''}">${when}</span>
      ${S.account && ready ? `<button class="btn sm" data-act="close" ${S.busy ? 'disabled' : ''}>${S.busy === 'close' ? '<span class="spin"></span>' : ''}${t('Close batch')}</button>` : ''}
    </div>
    ${pending}
    <details class="sw-more"><summary>${t('1 gBNB = {p} gUSD', { p: price(S.spot) })}<span>${t('Details')}</span></summary>
      <div class="sw-line"><span>${t('How it works')}</span><span>${t('Orders wait in a batch, then all fill at one price.')}</span></div>
      <div class="sw-line"><span>${t('Batch closes')}</span><span>${t('After {s}s and {n} orders. Anyone can close it.', { s: S.dep?.batchSeconds ?? 60, n: S.minOrders })}</span></div>
      <div class="sw-line"><span>${t('Pool')}</span><span>${fmt(S.reserve0, 2)} gBNB · ${fmt(S.reserve1, 0)} gUSD</span></div>
      <div class="sw-line"><span>${t('Hidden limit orders')}</span><span>${t('{used} of {max} slots used', { used: S.liveGhosts, max: S.maxGhosts })}</span></div>
    </details>`;
}

/** Your balances and orders. Shown once a wallet is connected. */
function myCard() {
  if (!S.account) return '';
  const claimable = S.myOrders.filter((o) => batchStatus(o).key === 'Ready to claim');
  // A limit order's check is worth claiming only if it fired. Once revealed, skip the zero ones.
  const worthClaiming = claimable.filter(
    (o) => !(S.revealed.get(o.amount0) === 0n && S.revealed.get(o.amount1) === 0n),
  );
  const orders = S.myOrders
    // Limit checks that were claimed, or are revealed as zero, are noise: show only the newest one.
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
      return `<div class="item"><div><div class="what">${orderLabel(o)}</div><div class="sub">${t('Order #{id} · batch #{b}', { id: o.id, b: o.batchId })}${o.ghostId ? t(' · from limit #{g}', { g: o.ghostId }) : ''}</div></div>${btn}</div>`;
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
      return `<div class="item"><div><div class="what">${t('Limit #{id}: sell when price {dir} {trig}', { id: g.id, dir, trig })}</div><div class="sub">${left} · ${expired ? t('expired') : t('expires {date}', { date: new Date(Number(g.expiresAt) * 1000).toLocaleDateString() })}</div></div>
        <button class="btn ghost sm" data-cancelghost="${g.id}" ${S.busy ? 'disabled' : ''}>${expired ? t('Withdraw') : t('Cancel')}</button></div>`;
    })
    .join('');
  const lowGas = !IS_LOCAL && S.gas > 0n && S.gas < 2_000_000_000_000_000n;
  if (!S.myOrders.length && !S.myGhosts.length && historyReady) return '';
  return `<section class="card sw-mine" id="c-mine">
    ${
      S.myOrders.length || S.myGhosts.length || !historyReady
        ? `<div class="sw-head"><h2>${t('Your orders')}</h2>${
            worthClaiming.length > 1
              ? `<button class="btn sm" data-claimall="${worthClaiming.map((o) => o.id).join(',')}" ${S.busy ? 'disabled' : ''}>${t('Claim all ({n})', { n: worthClaiming.length })}</button>`
              : ''
          }</div>
          ${ghosts ? `<div class="list" style="margin-bottom:10px">${ghosts}</div>` : ''}
          <div class="list">${orders || `<p class="empty">${historyReady ? t('No orders yet.') : t('Loading orders…')}</p>`}</div>`
        : ''
    }
  </section>`;
}

/** What everyone else sees: the same orders, with every amount hidden. */
function ledgerCard() {
  const rows = S.feed
    .slice(0, 8)
    .map((o) => {
      const mine = same(o.trader, S.account);
      return `<tr class="${mine ? 'mine' : ''}">
        <td class="num">#${o.id}</td>
        <td class="num">${mine ? t('you') : short(o.trader)}</td>
        <td>${o.ghostId ? t('limit check') : t('swap')}</td>
        <td>${sealed(o.amount0, 56)}</td>
        <td>${sealed(o.amount1, 56)}</td>
      </tr>`;
    })
    .join('');
  const latest = S.recent[0];
  const settled = latest
    ? `<details class="sw-more"><summary>${t('Last batch result')}<span>#${latest.id}</span></summary>
        <div class="split">
          <div><h3>${t('Public')}</h3>
            <div class="line"><span class="muted">${t('gBNB sold in')}</span><span class="mono">${fmt(latest.batch.total0)}</span></div>
            <div class="line"><span class="muted">${t('gUSD sold in')}</span><span class="mono">${fmt(latest.batch.total1)}</span></div>
            <div class="line"><span class="muted">${t('Price after')}</span><span class="mono">${price(latest.batch.priceAfter)}</span></div></div>
          <div><h3>${t('Still hidden')}</h3>
            <div class="line"><span class="muted">${t('Who sold what')}</span>${sealed(undefined, 60)}</div>
            <div class="line"><span class="muted">${t("Each order's size")}</span>${sealed(undefined, 60)}</div>
            <div class="line"><span class="muted">${t('Limit prices')}</span>${sealed(undefined, 60)}</div></div>
        </div>
      </details>`
    : '';
  return `<section class="card sw-public" id="c-ledger">
    <div class="sw-head"><h2>${t('What everyone else sees')}</h2></div>
    ${
      rows
        ? `<table class="ledger"><thead><tr><th>${t('Order')}</th><th>${t('Wallet')}</th><th>${t('Type')}</th><th>gBNB</th><th>gUSD</th></tr></thead><tbody>${rows}</tbody></table>`
        : historyReady
          ? `<p class="empty">${t('No orders yet. Yours will show here as a gold bar.')}</p>`
          : `<p class="empty">${t('Loading orders…')}</p>`
    }
    ${settled}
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
      else if (a === 'dreveal') revealWallet();
      else if (a === 'cta') {
        if (S.track === 'launch') return Launch.scrollToCreate();
        if (S.track === 'raise') return Raise.scrollToCreate();
        document
          .querySelector('[aria-label="' + t('Trade') + '"]')
          ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        document.getElementById('amount')?.focus({ preventScroll: true });
      } else if (a === 'drawer') {
        S.drawer = !S.drawer;
        render();
        if (S.drawer) {
          document.querySelector<HTMLElement>('.drawer .dr-addr')?.focus();
          Launch.refreshHoldings().then(
            () => S.drawer && render(),
            () => {},
          );
        }
      } else if (a === 'netclose') {
        try {
          sessionStorage.setItem(NET_NOTE_KEY + (el.dataset.net ?? ''), '1');
        } catch {
          /* storage unavailable: it stays closed until the next render */
        }
        el.closest('.net-note')?.remove();
      } else if (a === 'disconnect') {
        S.drawer = false;
        disconnect();
      } else if (a === 'copyacct' && S.account) {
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
  app.querySelectorAll<HTMLElement>('[data-dtab]').forEach((el) =>
    el.addEventListener('click', () => {
      S.drawerTab = el.dataset.dtab as 'tokens' | 'activity';
      render();
    }),
  );
  app.querySelectorAll<HTMLElement>('[data-lview]').forEach((el) =>
    el.addEventListener('click', () => {
      Launch.select(BigInt(el.dataset.lview!));
      S.drawer = false;
      if (location.hash !== '#launch') location.hash = '#launch';
      else render();
    }),
  );
  app.querySelectorAll<HTMLElement>('[data-trade]').forEach((el) =>
    el.addEventListener('click', () => {
      const v = el.dataset.trade!;
      const k = Number(v.slice(-1)) as 0 | 1;
      S.sellToken = v.startsWith('sell') ? k : k === 0 ? 1 : 0;
      S.tab = 'swap';
      S.drawer = false;
      if (location.hash !== '#swap') location.hash = '#swap';
      else render();
      document.getElementById('amount')?.focus();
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
    syncTrade();
  });
  app.querySelectorAll<HTMLElement>('[data-max]').forEach((el) =>
    el.addEventListener('click', () => {
      const v = S.revealed.get(S.sellToken === 0 ? S.bal0 : S.bal1);
      if (typeof v === 'bigint') S.amount = formatUnits(v, DEC);
      render();
    }),
  );
  const trigger = document.getElementById('trigger') as HTMLInputElement | null;
  trigger?.addEventListener('input', () => {
    S.trigger = trigger.value.replace(/[^0-9.]/g, '');
    syncTrade();
  });
}

// ================================================================ boot

const routeFromHash = (): TrackId => trackById(location.hash.slice(1).split('?')[0])?.id ?? S.track;
const docsFromHash = () => location.hash === '#docs';
const startFromHash = () => location.hash === '#start';
const homeFromHash = () => !location.hash || location.hash === '#' || location.hash === '#home';

async function boot() {
  await ready;
  keepFresh();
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
    // Ghost Raise is listed as live only where its factory is deployed and Flap's Portal accepts it.
    trackById('raise')!.live = !!S.dep.raiseFactory && S.dep.raiseEnabled === true;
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
    if ((S.menu || S.langMenu || S.drawer) && e.key === 'Escape') {
      S.menu = false;
      S.drawer = false;
      S.langMenu = false;
      render();
    }
  });
  setInterval(() => {
    S.now = Math.floor(Date.now() / 1000);
    S.chainTime = S.chainTime ? S.chainTime + 1 : 0;
    if (inModule() && S.track === 'launch') Launch.tick();
    if (inModule() && S.track === 'raise') Raise.tick();
    const el = document.querySelector('.sw-batch .stamp');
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
      if (!S.busy && document.visibilityState === 'visible' && !typing()) refresh().catch(() => {});
    },
    IS_LOCAL ? 3000 : 8000,
  );
  // Timers first: a wallet that never answers must not stop the page from updating.
  await reconnect();
}

// ---------------------------------------------------------------- staying fresh in a tab left open
// Updates pause only while someone is typing, catch up the moment the tab is back, and a tab that
// outlived a deploy picks up the new version instead of failing to load the parts it hasn't opened yet.

let lastTyped = 0;
const typing = () => document.activeElement instanceof HTMLInputElement && Date.now() - lastTyped < 10_000;

/** The hashed entry script this tab runs (production builds only). */
const runningBuild = () =>
  document
    .querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/index-"]')
    ?.src.match(/index-[\w-]+\.js/)?.[0];

async function newBuildOut(): Promise<boolean> {
  const mine = runningBuild();
  if (!mine) return false;
  try {
    const html = await (await fetch(`${import.meta.env.BASE_URL}?v=${Date.now()}`, { cache: 'no-store' })).text();
    const live = html.match(/assets\/(index-[\w-]+\.js)/)?.[1];
    return !!live && live !== mine;
  } catch {
    return false;
  }
}

const STALE_CHUNK = /dynamically imported module|Importing a module script failed|error loading dynamically imported/i;
const RELOAD_KEY = 'ghostagent:reloaded';
/** Reload once to pick up a new version; never loop if the reload didn't help. */
function reloadOnce(): boolean {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY) ?? 0);
    if (Date.now() - last < 60_000) return false;
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch {
    /* storage unavailable: still reload */
  }
  location.reload();
  return true;
}

let updateOffered = false;
async function checkForUpdate() {
  if (updateOffered || !(await newBuildOut())) return;
  // Reload quietly when nothing would be lost; otherwise let the person choose the moment.
  if (!S.busy && !typing() && !Pay.isOpen() && reloadOnce()) return;
  updateOffered = true;
  const el = toast(
    `${t('A new version of Ghost Agent is out.')} <button class="btn sm" data-reload>${t('Reload')}</button>`,
    '',
    0,
  );
  el.querySelector('[data-reload]')?.addEventListener('click', () => location.reload());
}

function keepFresh() {
  document.addEventListener('input', () => (lastTyped = Date.now()), true);
  let hiddenAt = 0;
  const wake = () => {
    if (document.visibilityState !== 'visible') return;
    // A wallet request that never answered while the tab slept would keep every button disabled.
    if (S.busy && busySince && Date.now() - busySince > 2 * 60_000) {
      S.busy = '';
      toast(t('Your wallet did not answer. Try again.'), 'err', 8000);
    }
    // The site's settings never loaded (offline at start): a fresh start is the only fix.
    if (!S.dep && S.error) reloadOnce();
    if (S.dep && !S.busy) refresh().catch(() => {});
    if (onPay() && Pay.isOpen()) void Pay.refresh();
    if (hiddenAt && Date.now() - hiddenAt > 60_000) void checkForUpdate();
    hiddenAt = 0;
    render();
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') hiddenAt = Date.now();
    else wake();
  });
  window.addEventListener('online', wake);
  window.addEventListener('pageshow', (e) => (e as PageTransitionEvent).persisted && wake());
  setInterval(() => document.visibilityState === 'visible' && void checkForUpdate(), 5 * 60_000);
  // A part of the app opened for the first time after a deploy no longer exists under its old name.
  window.addEventListener('vite:preloadError', (e) => {
    if (reloadOnce()) e.preventDefault();
  });
  window.addEventListener('unhandledrejection', (e) => {
    const m = String((e.reason as Error)?.message ?? e.reason);
    if (STALE_CHUNK.test(m)) reloadOnce();
  });
}

boot();
