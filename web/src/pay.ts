// Ghost Pay: private payments on BNB Chain through AnomaPay.
// Tokens are shielded into AnomaPay's pool, then sent to AnomaPay addresses or withdrawn to a wallet.
// Proofs are made by AnomaPay's prover; this page builds and signs every request in the browser.
// main.ts owns the page and the wallet; it hands them in through PayCtx.
import type { AppResource, SupportedChainConfig, TokenRegistry, UserKeyring } from '@anomaorg/anoma-app-sdk';
import bs58 from 'bs58';
import {
  type Address,
  type EIP1193Provider,
  type Hex,
  type WalletClient,
  bytesToBigInt,
  bytesToHex,
  formatUnits,
  getAddress,
  hexToBytes,
  isAddress,
  parseUnits,
  sha256,
} from 'viem';

import { bscMainnet, ensureChain } from './chain';
import { t } from './i18n';

export type PayCtx = {
  account(): Address | undefined;
  wallet(): WalletClient | undefined;
  provider(): EIP1193Provider | undefined;
  busyTag(): string;
  render(): void;
  toast(html: string, kind?: '' | 'err', ms?: number): HTMLElement;
  busy(tag: string, fn: () => Promise<unknown>): Promise<void>;
  esc(s: string): string;
  short(a: string): string;
};

type Sdk = typeof import('@anomaorg/anoma-app-sdk');

/** AnomaPay's production services, as used by anomapay.app. */
const BACKEND = 'https://pay.v2.prod.heliax.app';
const INDEXER = 'https://galileo.v2.prod.heliax.app';
const PERMIT2: Address = '0x000000000022D473030F116dDEE9F6B43aC78BA3';
const CHAIN_ID = bscMainnet.id;
const EXPLORER = 'https://bscscan.com';
/** Domain separation for the keyring derived from the wallet signature. Never change it: funds follow it. */
const KEYRING_SALT = 'ghost-agent:ghost-pay:keyring:v1';
const MAX_RECIPIENTS = 10;
const PERMIT_SECONDS = 30 * 60;
/**
 * Private swap goes public only after a real swap has been seen to land on BNB Chain.
 * Until then it opens with #pay?swap=1 (and closes with #pay?swap=0) on this browser only.
 */
const SWAP_LIVE = false;
const SWAP_FLAG = 'ghostagent:pay:swap';

type Tab = 'send' | 'shield' | 'withdraw' | 'request' | 'swap';
type Recipient = { to: string; amount: string };
type Review = {
  kind: 'send' | 'withdraw' | 'swap';
  fee: bigint;
  total: bigint;
  params: unknown;
  token: TokenRegistry;
  swap?: { buy: TokenRegistry; min: bigint; expected: bigint; expiry?: number };
};
/** One quote from AnomaPay's swap endpoint (Bebop RFQ), as anomapay.app reads it. */
type SwapQuote = {
  provider?: string;
  buyAmount: string;
  minBuyAmount: string;
  approvalTarget?: Address;
  expiry?: number;
  tx?: { to: Address; data: Hex; value?: string };
  error?: { message?: string };
};
type Activity = {
  id: string;
  kind: 'shield' | 'send' | 'withdraw' | 'swap';
  amount: string;
  symbol: string;
  status: string;
  hash?: string;
  at: number;
  note?: string;
};

class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

// ---------------------------------------------------------------- AnomaPay HTTP API

async function api<T>(base: string, path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(base + path, init);
  const text = await r.text();
  if (!r.ok) {
    let msg = `${r.status} ${r.statusText}`;
    try {
      const j = JSON.parse(text) as { message?: string; error?: string; errors?: { detail?: string } };
      msg = j.message ?? j.error ?? j.errors?.detail ?? msg;
    } catch {
      /* not JSON */
    }
    throw new ApiError(msg, r.status);
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    return text as T;
  }
}

const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
});

/** The backend wants each resource's own fields in snake_case; everything around them stays as built. */
function wire(params: unknown): unknown {
  const snake = (k: string) => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`).replace(/^_/, '');
  const fix = ({ resource, ...rest }: { resource: Record<string, unknown> }) => ({
    ...rest,
    resource: Object.fromEntries(Object.entries(resource).map(([k, v]) => [snake(k), v])),
  });
  const p = params as { resources: ({ consumed: never } | { created: never })[] };
  return {
    resources: p.resources.map((r) => ('consumed' in r ? { consumed: fix(r.consumed) } : { created: fix(r.created) })),
  };
}

type ChainConfigWire = Omit<SupportedChainConfig, 'network' | 'feePublicKeys' | 'tokens'> & {
  chain: string;
  tokens: Omit<TokenRegistry, 'network'>[];
  feeAuthorityPk: string;
  feeDiscoveryPk: string;
  feeEncryptionPk: string;
  feeNullifierKeyCommitment: string;
};

const hex0x = (s: string) => (s.startsWith('0x') ? s : `0x${s}`) as Hex;
const bare = (s: string) => s.toLowerCase().replace(/^0x/, '');
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Shortens long pay addresses for display. */
const shortPay = (p: string) => `${p.slice(0, 10)}…${p.slice(-8)}`;

function fmtAmount(v: bigint, decimals: number, dp = 6): string {
  const s = formatUnits(v, decimals);
  const [i, f = ''] = s.split('.');
  const frac = f.slice(0, dp).replace(/0+$/, '');
  return `${i.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${frac ? `.${frac}` : ''}`;
}

function parseAmount(s: string, decimals: number): bigint | undefined {
  const v = s.trim().replace(/,/g, '');
  if (!/^\d*\.?\d*$/.test(v) || v === '' || v === '.') return undefined;
  const [, f = ''] = v.split('.');
  if (f.length > decimals) return undefined;
  try {
    const n = parseUnits(v, decimals);
    return n > 0n ? n : undefined;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------- payment request links
// Same encoding as AnomaPay's own request links: base58(pay address bytes ‖ "network:SYMBOL|amount").

function encodeRequest(payAddress: string, token: TokenRegistry, amount: string): string {
  const addr = bs58.decode(payAddress);
  const tail = new TextEncoder().encode(`${token.network}:${token.symbol}|${amount}`);
  const out = new Uint8Array(addr.length + tail.length);
  out.set(addr);
  out.set(tail, addr.length);
  return bs58.encode(out);
}

function decodeRequest(code: string): { payAddress: string; tokenId: string; amount: string } | undefined {
  try {
    const raw = bs58.decode(code);
    if (raw.length <= 135) return undefined;
    const payAddress = bs58.encode(raw.slice(0, 135));
    const [tokenId, amount] = new TextDecoder().decode(raw.slice(135)).split('|');
    if (!tokenId || !amount) return undefined;
    return { payAddress, tokenId, amount };
  } catch {
    return undefined;
  }
}

const hashParam = (k: string): string | undefined => {
  const q = location.hash.split('?')[1];
  return q ? (new URLSearchParams(q).get(k) ?? undefined) : undefined;
};
/** The request code in the URL, if the page was opened from a Ghost Pay request link (#pay?r=…). */
const requestFromUrl = () => hashParam('r');

/** Whether the Swap tab is open on this browser (see SWAP_LIVE). */
function swapOpened(): boolean {
  if (SWAP_LIVE) return true;
  try {
    const q = hashParam('swap');
    if (q === '1') localStorage.setItem(SWAP_FLAG, '1');
    else if (q === '0') localStorage.removeItem(SWAP_FLAG);
    return localStorage.getItem(SWAP_FLAG) === '1';
  } catch {
    return false;
  }
}

export function createPayModule(ctx: PayCtx) {
  const P = {
    sdk: undefined as Sdk | undefined,
    cfg: undefined as SupportedChainConfig | undefined,
    cfgErr: '',
    cfgStatus: 0,
    cfgLoading: false,
    keyring: undefined as UserKeyring | undefined,
    payAddress: '',
    owner: undefined as Address | undefined, // wallet the keyring was unlocked with
    resources: [] as AppResource[],
    balances: new Map<string, bigint>(), // token address (lower) -> shielded amount
    balLoaded: false,
    balErr: '',
    synced: undefined as boolean | undefined,
    wallet: new Map<string, bigint>(), // token address (lower) -> public wallet balance
    tab: 'send' as Tab,
    token: '' as string, // selected token address (lower)
    recipients: [{ to: '', amount: '' }] as Recipient[],
    shieldAmt: '',
    withdrawAmt: '',
    withdrawTo: '',
    requestAmt: '',
    requestLink: '',
    swapSell: '' as string, // token address (lower)
    swapBuy: '' as string,
    swapAmt: '',
    swapOpen: swapOpened(),
    review: undefined as Review | undefined,
    activity: [] as Activity[],
    copied: '',
    incoming: undefined as { payAddress: string; tokenId: string; amount: string } | undefined,
  };

  // ------------------------------------------------------------ setup

  async function sdk(): Promise<Sdk> {
    if (!P.sdk) {
      const m = await import('@anomaorg/anoma-app-sdk');
      await m.initSdk();
      P.sdk = m;
    }
    return P.sdk;
  }

  async function loadConfig() {
    if (P.cfg || P.cfgLoading) return;
    P.cfgLoading = true;
    try {
      const { configurations } = await api<{ configurations: ChainConfigWire[] }>(BACKEND, '/configuration/all');
      const c = configurations.find((x) => x.chainId === CHAIN_ID && x.enabled && !x.testnet);
      if (!c) throw new Error(t('AnomaPay does not support BNB Chain right now.'));
      const { chain, feeAuthorityPk, feeDiscoveryPk, feeEncryptionPk, feeNullifierKeyCommitment, ...rest } = c;
      P.cfg = {
        ...rest,
        network: chain,
        networkName: 'BNB Chain',
        tokens: c.tokens.map((tk) => ({ ...tk, network: chain })),
        feePublicKeys: {
          authorityPublicKey: hexToBytes(hex0x(feeAuthorityPk)),
          discoveryPublicKey: hexToBytes(hex0x(feeDiscoveryPk)),
          encryptionPublicKey: hexToBytes(hex0x(feeEncryptionPk)),
          nullifierKeyCommitment: hexToBytes(hex0x(feeNullifierKeyCommitment)),
        },
        explorerUrl: EXPLORER,
        explorerName: 'BscScan',
      } as SupportedChainConfig;
      P.cfgErr = '';
      if (!P.token)
        P.token = (P.cfg.tokens.find((x) => /^USDT$/i.test(x.symbol)) ?? P.cfg.tokens[0])?.address.toLowerCase() ?? '';
      applyIncoming();
    } catch (e) {
      P.cfgErr = e instanceof Error ? e.message : String(e);
      P.cfgStatus = e instanceof ApiError ? e.status : 0;
    } finally {
      P.cfgLoading = false;
    }
  }

  const tokens = () => P.cfg?.tokens ?? [];
  const tokenOf = (addr: string) => tokens().find((x) => same(x.address, addr));
  const selected = () => tokenOf(P.token);

  // ------------------------------------------------------------ swap availability
  // AnomaPay tags the tokens its swap venue can trade; a swap needs two of them on BNB Chain
  // and the generic-call forwarder that executes the trade.
  const swappable = () => tokens().filter((x) => x.swapProviders?.length);
  const swapReady = () =>
    P.swapOpen &&
    !!P.cfg?.genericCallForwarderAddress &&
    !!P.cfg?.genericCallLogicVerifyingKey &&
    swappable().length >= 2;
  const sellToken = () => swappable().find((x) => same(x.address, P.swapSell));
  const buyOptions = (sell?: TokenRegistry) =>
    swappable().filter(
      (x) => sell && !same(x.address, sell.address) && x.swapProviders!.some((p) => sell.swapProviders!.includes(p)),
    );
  const buyToken = () => buyOptions(sellToken()).find((x) => same(x.address, P.swapBuy));

  /** Keeps the sell/buy picks valid: prefer a sell token you hold, and any buy token that trades with it. */
  function fixSwapPicks() {
    const list = swappable();
    if (!sellToken()) {
      const held = list.find((x) => (P.balances.get(x.address.toLowerCase()) ?? 0n) > 0n);
      P.swapSell = (held ?? list[0])?.address.toLowerCase() ?? '';
    }
    const opts = buyOptions(sellToken());
    if (!buyToken()) P.swapBuy = (opts.find((x) => /^USD/i.test(x.symbol)) ?? opts[0])?.address.toLowerCase() ?? '';
  }

  /** A request link prefills the Send tab once the token list is known. */
  function applyIncoming() {
    const code = requestFromUrl();
    if (!code) return;
    const req = decodeRequest(code);
    if (!req || !P.cfg) return;
    const [, symbol] = req.tokenId.split(':');
    const tk = tokens().find((x) => same(x.symbol, symbol ?? ''));
    P.incoming = req;
    P.tab = 'send';
    if (tk) P.token = tk.address.toLowerCase();
    P.recipients = [{ to: req.payAddress, amount: req.amount }];
    P.review = undefined;
  }

  // ------------------------------------------------------------ keyring

  const unlockMessage = (account: Address) =>
    [
      'Ghost Agent · Ghost Pay',
      '',
      'Sign to open your private Ghost Pay account on AnomaPay.',
      'This is free and sends no transaction.',
      '',
      'Only sign this on Ghost Agent. This signature unlocks your Ghost Pay balance.',
      '',
      `Wallet: ${account.toLowerCase()}`,
      'Version: 1',
    ].join('\n');

  const storeKey = (account: Address) => `ghostagent:pay:address:${account.toLowerCase()}`;

  async function unlock() {
    const account = ctx.account();
    const wallet = ctx.wallet();
    if (!account || !wallet) return;
    await ctx.busy('pay-unlock', async () => {
      try {
        const m = await sdk();
        const message = unlockMessage(account);
        let known: string | null = null;
        try {
          known = localStorage.getItem(storeKey(account));
        } catch {
          /* storage unavailable */
        }
        const sig = await wallet.signMessage({ account, message });
        if (!known) {
          // First time on this device: the account must come back identical next time, so check
          // that this wallet signs deterministically before anyone shields money into it.
          ctx.toast(t('Sign once more to confirm your wallet gives the same signature every time.'), '', 6000);
          const again = await wallet.signMessage({ account, message });
          if (again !== sig)
            throw new Error(
              t(
                'Your wallet gives a different signature each time, so it cannot reopen the same Ghost Pay account. Use another wallet, or use the AnomaPay app.',
              ),
            );
        }
        const ikm = hexToBytes(sha256(hexToBytes(sig)));
        const keyring = m.createUserKeyringFromIkm(ikm as Uint8Array<ArrayBuffer>, KEYRING_SALT);
        const payAddress = m.encodePayAddress(m.extractUserPublicKeys(keyring));
        if (known && known !== payAddress)
          throw new Error(
            t(
              'This signature opened a different Ghost Pay account than last time on this device. Nothing was changed. Check that you are using the same wallet and account.',
            ),
          );
        try {
          localStorage.setItem(storeKey(account), payAddress);
        } catch {
          /* storage unavailable */
        }
        P.keyring = keyring;
        P.payAddress = payAddress;
        P.owner = account;
        P.withdrawTo = P.withdrawTo || account;
        P.activity = loadActivity();
        void refresh();
      } catch (e) {
        ctx.toast(ctx.esc(msg(e)), 'err', 10000);
      }
    });
  }

  function lock() {
    P.keyring = undefined;
    P.payAddress = '';
    P.owner = undefined;
    P.resources = [];
    P.balances.clear();
    P.balLoaded = false;
    P.review = undefined;
    P.requestLink = '';
    ctx.render();
  }

  // ------------------------------------------------------------ balances

  async function fetchTags(discovery: Hex) {
    type Tags = {
      resources: {
        chain: number;
        resources: { resource_payload: { blob: string }; transaction_hash: string; transaction_timestamp: number }[];
      }[];
    };
    const get = () => api<Tags>(INDEXER, '/tags', { headers: { 'x-discovery-key': discovery } });
    try {
      return await get();
    } catch (e) {
      if (!(e instanceof ApiError) || (e.status !== 401 && e.status !== 404)) throw e;
      // The indexer only scans for discovery keys it has been given.
      const kr = P.keyring!;
      await api(
        INDEXER,
        '/add_key',
        json({ public_key: bytesToHex(kr.discoveryKeyPair.publicKey), secret_key: discovery }),
      );
      return get();
    }
  }

  async function loadBalances() {
    const kr = P.keyring;
    const cfg = P.cfg;
    if (!kr || !cfg) return;
    const m = await sdk();
    const discovery = bytesToHex(kr.discoveryKeyPair.privateKey);
    const tags = await fetchTags(discovery);
    const encrypted = tags.resources
      .filter((g) => g.chain === CHAIN_ID)
      .flatMap((g) =>
        g.resources.map((r) => ({
          payload: `0x${bare(r.resource_payload.blob)}` as Hex,
          transactionHash: r.transaction_hash,
          transactionTimestamp: r.transaction_timestamp,
          chainId: g.chain,
        })),
      );
    const decrypted = await m.deserializeResourcesPayload(kr.encryptionKeyPair.privateKey, encrypted);
    const owned = m.attachNullifiers(
      m.pickNonEphemeralResources(decrypted),
      new m.NullifierKey(kr.nullifierKeyPair.nk),
    );
    const spent = new Set<string>();
    for (let i = 0; i < owned.length; i += 50) {
      const chunk = owned.slice(i, i + 50).map((r) => r.nullifierHex);
      const res = await api<{ chain_id: number; nullifiers: { tag: string }[] }[]>(
        INDEXER,
        '/nullifying-transactions',
        json({ nullifiers: chunk }),
      );
      for (const c of res) for (const n of c.nullifiers) spent.add(bare(n.tag));
    }
    const live: AppResource[] = owned
      .filter((r) => !spent.has(bare(r.nullifierHex)) && tokenOf(r.erc20TokenAddress))
      .map((r) => ({
        ...r.encoded,
        chainId: r.chainId,
        network: cfg.network,
        erc20TokenAddress: r.erc20TokenAddress,
        forwarder: r.forwarder,
      }));
    const bal = new Map<string, bigint>();
    for (const r of live) {
      const k = r.erc20TokenAddress.toLowerCase();
      bal.set(k, (bal.get(k) ?? 0n) + r.quantity);
    }
    P.resources = live;
    P.balances = bal;
    P.balLoaded = true;
    P.balErr = '';
    const sync = await api<{ synced: boolean; chain_id: number }[]>(INDEXER, '/sync-status', {
      headers: { 'x-discovery-key': discovery },
    }).catch(() => undefined);
    P.synced = sync?.find((s) => s.chain_id === CHAIN_ID)?.synced;
  }

  async function loadWallet() {
    const me = ctx.account();
    const cfg = P.cfg;
    if (!me || !cfg) return;
    const list = await api<{ address: Address; value: string }[]>(BACKEND, `/tokens/${cfg.network}/${me}/balances`);
    P.wallet = new Map(list.map((b) => [b.address.toLowerCase(), BigInt(b.value)]));
  }

  let refreshing = false;
  async function refresh() {
    if (refreshing) return;
    refreshing = true;
    try {
      await loadConfig();
      if (!P.cfg) return;
      await Promise.all([
        loadBalances().catch((e) => {
          P.balErr = msg(e);
        }),
        loadWallet().catch(() => {}),
      ]);
    } finally {
      refreshing = false;
      ctx.render();
    }
  }

  // ------------------------------------------------------------ transactions

  async function estimateFee(params: unknown, token: TokenRegistry): Promise<bigint> {
    const r = await api<{ baseFee: string; percentageFee: string }>(
      BACKEND,
      `/transactions/${P.cfg!.network}/estimate-fee`,
      json({ feeToken: token.address, transaction: wire(params) }),
    );
    const base = BigInt(r.baseFee);
    const pct = BigInt(r.percentageFee);
    return base > pct ? base : pct;
  }

  /**
   * Builds a transfer from the shielded balance, with AnomaPay's fee paid to its fee address in the
   * same token. The fee depends on the transaction, so rebuild until it settles (within 5%), as anomapay.app does.
   */
  async function buildPaid(
    token: TokenRegistry,
    receivers: ({ type: 'AnomaAddress'; payAddress: string } | { type: 'EvmAddress'; address: Address })[],
    amounts: bigint[],
  ) {
    const m = await sdk();
    const cfg = P.cfg!;
    const kr = P.keyring!;
    if (!P.resources.some((r) => same(r.erc20TokenAddress, token.address)))
      throw new Error(t('You have no shielded {s} yet. Shield some first.', { s: token.symbol }));
    const builder = await m.TransferBuilder.init(cfg.transferLogicVerifyingKey);
    return converge(token, (fee: bigint) => {
      const r = new m.ParametersDraftResolver(builder, m.extractUserPublicKeys(kr), kr.nullifierKeyPair.nk, cfg);
      receivers.forEach((rc, i) =>
        r.addReceiver(
          rc.type === 'AnomaAddress'
            ? { type: 'AnomaAddress', userPublicKeys: m.decodePayAddress(rc.payAddress), quantity: amounts[i], token }
            : { type: 'EvmAddress', address: rc.address, quantity: amounts[i], token },
        ),
      );
      r.addReceiver({ type: 'AnomaAddress', userPublicKeys: cfg.feePublicKeys, quantity: fee, token });
      try {
        return new m.PayloadBuilder(r.build(P.resources)).withAuthorization(kr.authorityKeyPair.privateKey).build();
      } catch (e) {
        if (e instanceof m.InsufficientResourcesError)
          throw new Error(
            fee === 0n
              ? t('Not enough shielded {s} for this payment.', { s: token.symbol })
              : t('Not enough shielded {s} to cover the payment plus the {f} {s} fee.', {
                  s: token.symbol,
                  f: fmtAmount(fee, token.decimals),
                }),
          );
        throw e;
      }
    });
  }

  /** The fee depends on the transaction, so rebuild until it settles within 5%, as anomapay.app does. */
  async function converge(token: TokenRegistry, build: (fee: bigint) => unknown) {
    let fee = 0n;
    let params = build(fee);
    for (let i = 0; i < 6; i++) {
      const quote = await estimateFee(params, token);
      if (fee * 100n >= quote * 95n) break;
      fee = quote;
      params = build(fee);
    }
    return { params, fee };
  }

  /** Best quote for selling `amount` of `sell` (fee excluded), from AnomaPay's swap venue. */
  async function fetchQuote(sell: TokenRegistry, buy: TokenRegistry, amount: bigint) {
    const cfg = P.cfg!;
    const q = new URLSearchParams({
      sell_token: sell.address,
      buy_token: buy.address,
      sell_amount: amount.toString(),
      taker_address: getAddress(cfg.genericCallForwarderAddress),
    });
    let quotes: SwapQuote[];
    try {
      ({ quotes } = await api<{ quotes: SwapQuote[] }>(BACKEND, `/swap/${cfg.network}/quote?${q}`));
    } catch (e) {
      if (/InsufficientLiquidity/i.test(msg(e)))
        throw new Error(t('Not enough liquidity for this swap right now. Try a smaller amount.'));
      throw e;
    }
    const usable = quotes.filter((x) => x.tx);
    if (!usable.length)
      throw new Error(
        !quotes.length || quotes.some((x) => /InsufficientLiquidity/i.test(x.error?.message ?? ''))
          ? t('Not enough liquidity for this swap right now. Try a smaller amount.')
          : t('No price is available for this pair right now. Try again in a moment.'),
      );
    return usable.reduce((a, b) => (BigInt(b.buyAmount) > BigInt(a.buyAmount) ? b : a));
  }

  /**
   * A private swap: token A leaves the shielded balance into AnomaPay's forwarder, the forwarder trades it
   * on the venue, and token B is shielded back to you, all in one transaction. If any step fails, nothing moves.
   */
  async function reviewSwap() {
    const sell = sellToken();
    const buy = buyToken();
    if (!sell || !buy || !P.keyring) return;
    const amount = parseAmount(P.swapAmt, sell.decimals);
    if (!amount) return ctx.toast(t('Enter a valid amount.'), 'err');
    const mine = P.resources.filter((r) => same(r.erc20TokenAddress, sell.address));
    if (!mine.length)
      return ctx.toast(t('You have no shielded {s} yet. Shield some first.', { s: sell.symbol }), 'err');
    await ctx.busy('pay-review', async () => {
      try {
        const m = await sdk();
        const cfg = P.cfg!;
        const kr = P.keyring!;
        const quote = await fetchQuote(sell, buy, amount);
        const min = BigInt(quote.minBuyAmount);
        const calls = m.buildSwapCalls({
          tokenA: sell.address,
          tokenB: buy.address,
          sellAmount: amount,
          minBuyAmount: min,
          txData: quote.tx!.data,
          destinationAddress: quote.tx!.to,
          txAmount: BigInt(quote.tx!.value || '0'),
          approvalTarget: quote.approvalTarget,
        });
        const resolver = new m.SwapResolver(await m.TransferBuilder.init(cfg.transferLogicVerifyingKey), kr, cfg);
        const { params, fee } = await converge(sell, (fee) => {
          try {
            return new m.PayloadBuilder(
              resolver.resolve({
                senderResources: mine,
                tokenA: sell,
                tokenB: buy,
                swapAmount: amount,
                minBuyAmount: min,
                calls,
                fee,
              }),
            )
              .withAuthorization(kr.authorityKeyPair.privateKey)
              .build();
          } catch (e) {
            if (e instanceof m.InsufficientResourcesError)
              throw new Error(
                t('Not enough shielded {s} to swap {a} plus the fee.', {
                  s: sell.symbol,
                  a: fmtAmount(amount, sell.decimals),
                }),
              );
            throw e;
          }
        });
        const exp = quote.expiry ? (quote.expiry > 1e12 ? quote.expiry : quote.expiry * 1000) : undefined;
        P.review = {
          kind: 'swap',
          fee,
          total: amount,
          params,
          token: sell,
          swap: { buy, min, expected: BigInt(quote.buyAmount), expiry: exp },
        };
      } catch (e) {
        ctx.toast(ctx.esc(msg(e)), 'err', 9000);
      }
    });
  }

  /** Submits signed parameters to AnomaPay's prover and follows them until they land on-chain. */
  async function submit(params: unknown, act: Omit<Activity, 'id' | 'status' | 'at'>) {
    const { requestId } = await api<{ requestId: string }>(
      BACKEND,
      `/transactions/${P.cfg!.network}`,
      json(wire(params)),
    );
    const entry: Activity = { ...act, id: requestId, status: 'submitted', at: Date.now() };
    P.activity.unshift(entry);
    saveActivity();
    ctx.render();
    void follow(entry);
  }

  async function follow(entry: Activity) {
    const until = Date.now() + 15 * 60_000;
    while (Date.now() < until) {
      try {
        const r = await api<{ status: string; transactionHash?: string; error?: string }>(
          BACKEND,
          `/transactions/${entry.id}`,
        );
        entry.status = r.status;
        if (r.transactionHash) entry.hash = hex0x(bare(r.transactionHash));
        if (r.status === 'completed' || r.status === 'failed') {
          if (r.error) entry.note = r.error;
          saveActivity();
          if (r.status === 'completed') {
            ctx.toast(t('{k} confirmed on BNB Chain.', { k: kindLabel(entry.kind) }));
            setTimeout(() => void refresh(), 4000);
          } else ctx.toast(t('{k} failed: {e}', { k: kindLabel(entry.kind), e: ctx.esc(r.error ?? '') }), 'err', 12000);
          ctx.render();
          return;
        }
        saveActivity();
        ctx.render();
      } catch {
        /* keep polling through transient errors */
      }
      await new Promise((r) => setTimeout(r, 3000));
    }
  }

  async function reviewSend() {
    const token = selected();
    if (!token || !P.keyring) return;
    const m = await sdk();
    const rows = P.recipients.filter((r) => r.to.trim() || r.amount.trim());
    if (!rows.length) return ctx.toast(t('Add at least one recipient.'), 'err');
    const amounts: bigint[] = [];
    for (const r of rows) {
      const to = r.to.trim();
      if (isAddress(to))
        return ctx.toast(
          t('That is a wallet address. Ghost Pay sends to AnomaPay addresses; use Withdraw to pay a wallet.'),
          'err',
          9000,
        );
      if (!m.isValidPayAddress(to))
        return ctx.toast(t('{a} is not a valid AnomaPay address.', { a: ctx.esc(shortPay(to)) }), 'err');
      if (to === P.payAddress) return ctx.toast(t('You cannot send to your own Ghost Pay address.'), 'err');
      const a = parseAmount(r.amount, token.decimals);
      if (!a) return ctx.toast(t('Enter a valid amount for every recipient.'), 'err');
      amounts.push(a);
    }
    await ctx.busy('pay-review', async () => {
      try {
        const { params, fee } = await buildPaid(
          token,
          rows.map((r) => ({ type: 'AnomaAddress' as const, payAddress: r.to.trim() })),
          amounts,
        );
        P.review = { kind: 'send', fee, total: amounts.reduce((a, b) => a + b, 0n), params, token };
      } catch (e) {
        ctx.toast(ctx.esc(msg(e)), 'err', 9000);
      }
    });
  }

  async function reviewWithdraw() {
    const token = selected();
    if (!token || !P.keyring) return;
    const to = P.withdrawTo.trim();
    if (!isAddress(to)) return ctx.toast(t('Enter a valid wallet address (0x…).'), 'err');
    const a = parseAmount(P.withdrawAmt, token.decimals);
    if (!a) return ctx.toast(t('Enter a valid amount.'), 'err');
    await ctx.busy('pay-review', async () => {
      try {
        const { params, fee } = await buildPaid(token, [{ type: 'EvmAddress', address: to as Address }], [a]);
        P.review = { kind: 'withdraw', fee, total: a, params, token };
      } catch (e) {
        ctx.toast(ctx.esc(msg(e)), 'err', 9000);
      }
    });
  }

  async function confirm() {
    const rv = P.review;
    if (!rv) return;
    if (rv.swap?.expiry && Date.now() > rv.swap.expiry - 5000) {
      // The venue's price is only good until its expiry: get a fresh one and let the user look again.
      P.review = undefined;
      ctx.toast(t('The price expired. Check the new amounts, then confirm.'), '', 7000);
      return void reviewSwap();
    }
    if (rv.kind === 'swap') return confirmSwap(rv);
    await ctx.busy('pay-confirm', async () => {
      try {
        const n = rv.kind === 'send' ? P.recipients.filter((r) => r.to.trim()).length : 1;
        await submit(rv.params, {
          kind: rv.kind,
          amount: fmtAmount(rv.total, rv.token.decimals),
          symbol: rv.token.symbol,
          note:
            rv.kind === 'withdraw'
              ? t('to {a}', { a: ctx.short(P.withdrawTo.trim()) })
              : n > 1
                ? t('to {n} people', { n })
                : t('to {a}', { a: shortPay(P.recipients[0].to.trim()) }),
        });
        P.review = undefined;
        if (rv.kind === 'send') {
          P.recipients = [{ to: '', amount: '' }];
          if (P.incoming) {
            // The request is paid: drop it from the URL so it isn't offered again.
            P.incoming = undefined;
            history.replaceState(null, '', '#pay');
          }
        } else P.withdrawAmt = '';
        ctx.toast(t('Sent to the AnomaPay prover. Proving takes about a minute.'), '', 8000);
      } catch (e) {
        ctx.toast(ctx.esc(msg(e)), 'err', 10000);
      }
    });
  }

  async function confirmSwap(rv: Review) {
    const sw = rv.swap!;
    await ctx.busy('pay-confirm', async () => {
      try {
        await submit(rv.params, {
          kind: 'swap',
          amount: fmtAmount(rv.total, rv.token.decimals),
          symbol: rv.token.symbol,
          note: t('for at least {a} {s}', { a: fmtAmount(sw.min, sw.buy.decimals), s: sw.buy.symbol }),
        });
        P.review = undefined;
        P.swapAmt = '';
        ctx.toast(t('Swap sent to the AnomaPay prover. Proving takes about a minute.'), '', 8000);
      } catch (e) {
        if (/SWAP_QUOTE_EXPIRED|quote.*expired/i.test(msg(e))) {
          P.review = undefined;
          ctx.toast(t('The price expired. Check the new amounts, then confirm.'), '', 7000);
          setTimeout(() => void reviewSwap(), 0);
          return;
        }
        ctx.toast(ctx.esc(msg(e)), 'err', 10000);
      }
    });
  }

  async function shield() {
    const token = selected();
    const me = ctx.account();
    const wallet = ctx.wallet();
    const provider = ctx.provider();
    if (!token || !P.keyring || !me || !wallet || !provider) return;
    const amount = parseAmount(P.shieldAmt, token.decimals);
    if (!amount) return ctx.toast(t('Enter a valid amount.'), 'err');
    const have = P.wallet.get(token.address.toLowerCase());
    if (have !== undefined && have < amount)
      return ctx.toast(
        t('Your wallet holds only {a} {s}.', { a: fmtAmount(have, token.decimals), s: token.symbol }),
        'err',
      );
    await ctx.busy('pay-shield', async () => {
      try {
        const m = await sdk();
        const cfg = P.cfg!;
        await ensureChain(provider, bscMainnet);
        // 1. Permit2 must be allowed to move this token. Approve exactly this deposit, never an unlimited amount.
        const { erc20Allowance } = await api<{ erc20Allowance: string }>(
          BACKEND,
          `/tokens/${cfg.network}/${me}/permit2/${token.address}/allowance`,
        );
        if (BigInt(erc20Allowance) < amount) {
          ctx.toast(
            t('Approval for this deposit only: lets Permit2 move exactly {a} {s}, nothing more.', {
              a: fmtAmount(amount, token.decimals),
              s: token.symbol,
            }),
            '',
            8000,
          );
          const hash = await wallet.writeContract({
            account: me,
            chain: bscMainnet,
            address: token.address,
            abi: [
              {
                type: 'function',
                name: 'approve',
                stateMutability: 'nonpayable',
                inputs: [
                  { name: 'spender', type: 'address' },
                  { name: 'amount', type: 'uint256' },
                ],
                outputs: [{ type: 'bool' }],
              },
            ] as const,
            functionName: 'approve',
            args: [PERMIT2, amount],
          });
          await waitReceipt(hash);
        }
        // 2. Sign a Permit2 transfer bound to this exact deposit (its action tree root).
        const builder = await m.TransferBuilder.init(cfg.transferLogicVerifyingKey);
        const mint = builder.client.createMintResources({
          userAddress: me,
          forwarderAddress: cfg.forwarderAddress,
          token: token.address,
          quantity: amount,
          keyring: P.keyring!,
        });
        const nonce = crypto.getRandomValues(new Uint8Array(32));
        const deadline = Math.floor(Date.now() / 1000) + PERMIT_SECONDS;
        const sig = await wallet.signTypedData({
          account: me,
          domain: { name: 'Permit2', chainId: CHAIN_ID, verifyingContract: PERMIT2 },
          primaryType: 'PermitWitnessTransferFrom',
          types: {
            PermitWitnessTransferFrom: [
              { name: 'permitted', type: 'TokenPermissions' },
              { name: 'spender', type: 'address' },
              { name: 'nonce', type: 'uint256' },
              { name: 'deadline', type: 'uint256' },
              { name: 'witness', type: 'Witness' },
            ],
            TokenPermissions: [
              { name: 'token', type: 'address' },
              { name: 'amount', type: 'uint256' },
            ],
            Witness: [{ name: 'actionTreeRoot', type: 'bytes32' }],
          },
          message: {
            permitted: { token: token.address, amount },
            spender: cfg.forwarderAddress,
            nonce: bytesToBigInt(nonce),
            deadline: BigInt(deadline),
            witness: { actionTreeRoot: hex0x(mint.actionTree.toWitness()) },
          },
        });
        const params = builder.buildMintParameters(
          { createdResource: mint.createdResource, consumedResource: mint.consumedResource },
          { nonce: b64(nonce), deadline, signature: b64(hexToBytes(sig)) },
          me,
          token.address,
          P.keyring!,
        );
        // 3. AnomaPay proves and submits it; the tokens leave the wallet when it lands.
        await submit(params, { kind: 'shield', amount: fmtAmount(amount, token.decimals), symbol: token.symbol });
        P.shieldAmt = '';
        ctx.toast(t('Deposit signed. AnomaPay is proving it; this takes about a minute.'), '', 8000);
      } catch (e) {
        ctx.toast(ctx.esc(msg(e)), 'err', 10000);
      }
    });
  }

  async function waitReceipt(hash: Hex) {
    const until = Date.now() + 3 * 60_000;
    while (Date.now() < until) {
      const r = await api<{ status?: string } | null>(BACKEND, `/transactions/receipt/${P.cfg!.network}/${hash}`).catch(
        () => null,
      );
      if (r) {
        if (r.status && !/success|0x1|^1$/i.test(String(r.status))) throw new Error(t('The approval failed on-chain.'));
        return;
      }
      await new Promise((res) => setTimeout(res, 2500));
    }
    throw new Error(t('Timed out waiting for the approval. If it confirms, try again.'));
  }

  function makeRequest() {
    const token = selected();
    if (!token || !P.payAddress) return;
    const a = parseAmount(P.requestAmt, token.decimals);
    if (!a) return void ctx.toast(t('Enter a valid amount.'), 'err');
    const code = encodeRequest(P.payAddress, token, formatUnits(a, token.decimals));
    P.requestLink = `${location.origin}${location.pathname}#pay?r=${code}`;
    ctx.render();
  }

  // ------------------------------------------------------------ activity (this device only)

  const activityKey = () => `ghostagent:pay:activity:${P.payAddress.slice(0, 24)}`;
  function loadActivity(): Activity[] {
    try {
      const list = JSON.parse(localStorage.getItem(activityKey()) ?? '[]') as Activity[];
      for (const a of list)
        if (a.status !== 'completed' && a.status !== 'failed' && Date.now() - a.at < 15 * 60_000) void follow(a);
      return list;
    } catch {
      return [];
    }
  }
  function saveActivity() {
    try {
      localStorage.setItem(activityKey(), JSON.stringify(P.activity.slice(0, 30)));
    } catch {
      /* storage unavailable */
    }
  }

  // ------------------------------------------------------------ helpers

  function msg(e: unknown): string {
    const s = e instanceof Error ? e.message : String(e);
    const short = (e as { shortMessage?: string }).shortMessage;
    if (/rejected|denied|4001/i.test(s)) return t('You rejected the request in your wallet.');
    if (/insufficient funds/i.test(s)) return t('Not enough BNB for gas on BNB Chain.');
    if (/has not been authorized|4100/i.test(s) || (e as { code?: number }).code === 4100)
      return t(
        'Your wallet has not authorized this site for this account. Open your wallet, connect this site, then try again.',
      );
    return short ?? s;
  }

  const kindLabel = (k: Activity['kind']) =>
    k === 'shield'
      ? t('Deposit')
      : k === 'send'
        ? t('Private payment')
        : k === 'swap'
          ? t('Private swap')
          : t('Withdrawal');

  const statusLabel = (s: string) =>
    s === 'completed' ? t('Done') : s === 'failed' ? t('Failed') : s === 'submitted' ? t('Submitted') : t('Proving…');

  // ------------------------------------------------------------ views

  const esc = ctx.esc;

  function tokenSeg(onlyShielded: boolean): string {
    const list = tokens().filter((tk) => !onlyShielded || (P.balances.get(tk.address.toLowerCase()) ?? 0n) > 0n);
    const shown = list.length ? list : tokens();
    return `<div class="seg pay-tokens" role="group" aria-label="${t('Token')}">${shown
      .map(
        (tk) =>
          `<button data-ptok="${tk.address.toLowerCase()}" aria-pressed="${same(tk.address, P.token)}">${esc(tk.symbol)}</button>`,
      )
      .join('')}</div>`;
  }

  function accountCard(): string {
    const rows = tokens()
      .map((tk) => {
        const v = P.balances.get(tk.address.toLowerCase()) ?? 0n;
        return `<div class="pay-bal"><span>${esc(tk.symbol)}</span><b class="mono">${P.balLoaded ? fmtAmount(v, tk.decimals) : '…'}</b></div>`;
      })
      .join('');
    const sync =
      P.synced === false
        ? `<p class="hint">${t('AnomaPay is still scanning BNB Chain for this account. New balances can take a few minutes to appear.')}</p>`
        : '';
    return `<section class="card">
      <h2>${t('Your Ghost Pay account')}<button class="right link-btn" data-pact="lock">${t('Lock')}</button></h2>
      <div class="field pay-addr">
        <label><span>${t('Your AnomaPay address')}</span><span class="muted">${t('Share it to get paid')}</span></label>
        <div class="row"><code class="mono">${esc(shortPay(P.payAddress))}</code><button class="btn ghost sm" data-pact="copy-addr">${P.copied === 'addr' ? t('Copied') : t('Copy')}</button></div>
      </div>
      <h2 style="margin-top:16px">${t('Shielded balance')}<button class="right link-btn" data-pact="refresh">${t('Refresh')}</button></h2>
      <div class="pay-bals">${rows}</div>
      ${P.balErr ? `<p class="hint err">${esc(P.balErr)}</p>` : ''}${sync}
      <p class="hint">${t('Only you can see this balance. On-chain, the pool shows a total, not who owns it.')}</p>
    </section>`;
  }

  function sendForm(): string {
    const tk = selected();
    if (!tk) return '';
    const bal = P.balances.get(tk.address.toLowerCase()) ?? 0n;
    const rows = P.recipients
      .map(
        (r, i) => `<div class="pay-rcpt">
        <div class="field"><label for="p-to-${i}"><span>${t('AnomaPay address')}</span>${P.recipients.length > 1 ? `<button class="link-btn" data-pdel="${i}" aria-label="${t('Remove recipient')}">✕</button>` : ''}</label>
          <div class="row"><input id="p-to-${i}" data-pto="${i}" class="small" autocomplete="off" spellcheck="false" placeholder="${t('Paste their address')}" value="${esc(r.to)}" /></div></div>
        <div class="field"><label for="p-amt-${i}"><span>${t('Amount')}</span><span class="muted">${esc(tk.symbol)}</span></label>
          <div class="row"><input id="p-amt-${i}" data-pamt="${i}" inputmode="decimal" autocomplete="off" placeholder="0.00" value="${esc(r.amount)}" /></div></div>
      </div>`,
      )
      .join('');
    const incoming = P.incoming
      ? `<p class="hint pay-note">${t('Payment request: {a} {s}. Check the address with the person who sent you the link.', { a: esc(P.incoming.amount), s: esc(P.incoming.tokenId.split(':')[1] ?? '') })}</p>`
      : '';
    return `${incoming}${tokenSeg(true)}
      <p class="hint">${t('Shielded: {a} {s}', { a: fmtAmount(bal, tk.decimals), s: esc(tk.symbol) })}</p>
      ${rows}
      ${P.recipients.length < MAX_RECIPIENTS ? `<button class="link-btn" data-pact="add-rcpt" style="margin-top:10px">+ ${t('Add recipient')}</button>` : ''}
      ${reviewBlock('send')}`;
  }

  function withdrawForm(): string {
    const tk = selected();
    if (!tk) return '';
    const bal = P.balances.get(tk.address.toLowerCase()) ?? 0n;
    return `${tokenSeg(true)}
      <p class="hint">${t('Shielded: {a} {s}', { a: fmtAmount(bal, tk.decimals), s: esc(tk.symbol) })}</p>
      <div class="field" style="margin-top:10px"><label for="p-wamt"><span>${t('Amount')}</span><span class="muted">${esc(tk.symbol)}</span></label>
        <div class="row"><input id="p-wamt" data-pf="withdrawAmt" inputmode="decimal" autocomplete="off" placeholder="0.00" value="${esc(P.withdrawAmt)}" /></div></div>
      <div class="field"><label for="p-wto"><span>${t('To wallet')}</span><span class="muted">${t('Any BNB Chain address')}</span></label>
        <div class="row"><input id="p-wto" data-pf="withdrawTo" class="small" autocomplete="off" spellcheck="false" placeholder="0x…" value="${esc(P.withdrawTo)}" /></div></div>
      <p class="hint">${t('A withdrawal is public: the receiving wallet and amount show on-chain. Where the money came from does not.')}</p>
      ${reviewBlock('withdraw')}`;
  }

  function swapForm(): string {
    fixSwapPicks();
    const sell = sellToken();
    const buy = buyToken();
    if (!sell) return '';
    const bal = P.balances.get(sell.address.toLowerCase()) ?? 0n;
    const seg = (which: 'sell' | 'buy', list: TokenRegistry[], pick?: TokenRegistry) =>
      `<div class="seg pay-tokens" role="group" aria-label="${which === 'sell' ? t('Swap from') : t('Swap to')}">${list
        .map(
          (tk) =>
            `<button data-pswap="${which}" data-addr="${tk.address.toLowerCase()}" aria-pressed="${!!pick && same(tk.address, pick.address)}">${esc(tk.symbol)}</button>`,
        )
        .join('')}</div>`;
    const b = ctx.busyTag();
    const rv = P.review?.kind === 'swap' ? P.review : undefined;
    const sw = rv?.swap;
    const review =
      rv && sw
        ? `<div class="kv pay-review swap">
        <div><small>${t('You swap')}</small><b class="mono">${fmtAmount(rv.total, sell.decimals)} ${esc(sell.symbol)}</b></div>
        <div><small>${t('AnomaPay fee')}</small><b class="mono">${fmtAmount(rv.fee, sell.decimals)} ${esc(sell.symbol)}</b></div>
        <div><small>${t('You get about')}</small><b class="mono">${fmtAmount(sw.expected, sw.buy.decimals)} ${esc(sw.buy.symbol)}</b></div>
        <div><small>${t('At least')}</small><b class="mono">${fmtAmount(sw.min, sw.buy.decimals)} ${esc(sw.buy.symbol)}</b></div>
      </div>
      <p class="hint">${t('If the trade would give less than the minimum, it does not happen and your {s} stays shielded.', { s: esc(sell.symbol) })}</p>
      <div class="pay-actions"><button class="btn ghost" data-pact="edit" ${b ? 'disabled' : ''}>${t('Edit')}</button><button class="btn big" data-pact="confirm" ${b ? 'disabled' : ''}>${b === 'pay-confirm' ? t('Sending…') : t('Confirm swap')}</button></div>`
        : `<button class="btn big" data-pact="review-swap" ${b || !buy ? 'disabled' : ''}>${b === 'pay-review' ? t('Getting a price…') : t('Get a price')}</button>`;
    return `<div class="field"><label><span>${t('Swap from')}</span><span class="muted">${t('Shielded: {a} {s}', { a: fmtAmount(bal, sell.decimals), s: esc(sell.symbol) })}</span></label></div>
      ${seg('sell', swappable(), sell)}
      <div class="field" style="margin-top:10px"><label for="p-xamt"><span>${t('Amount')}</span><span class="muted">${esc(sell.symbol)}</span></label>
        <div class="row"><input id="p-xamt" data-pf="swapAmt" inputmode="decimal" autocomplete="off" placeholder="0.00" value="${esc(P.swapAmt)}" />${bal ? `<button class="btn ghost sm" data-pact="swap-max">${t('Max')}</button>` : ''}</div></div>
      <div class="field" style="margin-top:10px"><label><span>${t('Swap to')}</span></label></div>
      ${seg('buy', buyOptions(sell), buy)}
      <p class="hint">${t('Swaps inside your shielded balance. Nobody can see who swapped. The trade itself (tokens and amounts) is public on BNB Chain.')}</p>
      ${review}`;
  }

  function reviewBlock(kind: 'send' | 'withdraw'): string {
    const rv = P.review?.kind === kind ? P.review : undefined;
    const b = ctx.busyTag();
    if (!rv)
      return `<button class="btn big" data-pact="review-${kind}" ${b ? 'disabled' : ''}>${b === 'pay-review' ? t('Getting the fee…') : t('Review')}</button>`;
    const d = rv.token.decimals;
    return `<div class="kv pay-review">
        <div><small>${kind === 'send' ? t('Payment') : t('Withdraw')}</small><b class="mono">${fmtAmount(rv.total, d)} ${esc(rv.token.symbol)}</b></div>
        <div><small>${t('AnomaPay fee')}</small><b class="mono">${fmtAmount(rv.fee, d)} ${esc(rv.token.symbol)}</b></div>
        <div><small>${t('Total from shielded')}</small><b class="mono">${fmtAmount(rv.total + rv.fee, d)} ${esc(rv.token.symbol)}</b></div>
      </div>
      <div class="pay-actions"><button class="btn ghost" data-pact="edit" ${b ? 'disabled' : ''}>${t('Edit')}</button><button class="btn big" data-pact="confirm" ${b ? 'disabled' : ''}>${b === 'pay-confirm' ? t('Sending…') : kind === 'send' ? t('Confirm payment') : t('Confirm withdrawal')}</button></div>`;
  }

  function shieldForm(): string {
    const tk = selected();
    if (!tk) return '';
    const w = P.wallet.get(tk.address.toLowerCase());
    const b = ctx.busyTag();
    return `${tokenSeg(false)}
      <div class="field" style="margin-top:10px"><label for="p-samt"><span>${t('Amount')}</span><span class="muted">${w === undefined ? '' : t('Wallet: {a} {s}', { a: fmtAmount(w, tk.decimals), s: esc(tk.symbol) })}</span></label>
        <div class="row"><input id="p-samt" data-pf="shieldAmt" inputmode="decimal" autocomplete="off" placeholder="0.00" value="${esc(P.shieldAmt)}" />${w ? `<button class="btn ghost sm" data-pact="max">${t('Max')}</button>` : ''}</div></div>
      <p class="hint">${t('Moves {s} from your wallet into the AnomaPay pool on BNB Chain. The deposit itself is public; what you do with it after is not.', { s: esc(tk.symbol) })}</p>
      <button class="btn big" data-pact="shield" ${b ? 'disabled' : ''}>${b === 'pay-shield' ? t('Check your wallet…') : t('Shield {s}', { s: esc(tk.symbol) })}</button>`;
  }

  function requestForm(): string {
    const tk = selected();
    if (!tk) return '';
    return `${tokenSeg(false)}
      <div class="field" style="margin-top:10px"><label for="p-ramt"><span>${t('Amount to ask for')}</span><span class="muted">${esc(tk.symbol)}</span></label>
        <div class="row"><input id="p-ramt" data-pf="requestAmt" inputmode="decimal" autocomplete="off" placeholder="0.00" value="${esc(P.requestAmt)}" /></div></div>
      <button class="btn big" data-pact="make-request">${t('Create link')}</button>
      ${
        P.requestLink
          ? `<div class="field pay-link"><label><span>${t('Payment link')}</span></label><div class="row"><code class="mono">${esc(P.requestLink.slice(0, 48))}…</code><button class="btn ghost sm" data-pact="copy-link">${P.copied === 'link' ? t('Copied') : t('Copy')}</button></div></div>
             <p class="hint">${t('Whoever opens it gets a prefilled private payment to you. The link holds your AnomaPay address and the amount, so share it only with the payer.')}</p>`
          : ''
      }`;
  }

  function actionCard(): string {
    const tabs: [Tab, string][] = [
      ['send', t('Send')],
      ['shield', t('Shield')],
      ['withdraw', t('Withdraw')],
      ['request', t('Request')],
    ];
    if (swapReady()) tabs.splice(1, 0, ['swap', t('Swap')]);
    if (P.tab === 'swap' && !swapReady()) P.tab = 'send';
    const body =
      P.tab === 'send'
        ? sendForm()
        : P.tab === 'shield'
          ? shieldForm()
          : P.tab === 'withdraw'
            ? withdrawForm()
            : P.tab === 'swap'
              ? swapForm()
              : requestForm();
    return `<section class="card">
      <div class="tabs pay-tabs" role="tablist">${tabs
        .map(([id, label]) => `<button role="tab" data-ptab="${id}" aria-selected="${P.tab === id}">${label}</button>`)
        .join('')}</div>
      ${body}
    </section>`;
  }

  function activityCard(): string {
    if (!P.activity.length) return '';
    const rows = P.activity
      .slice(0, 10)
      .map(
        (a) => `<div class="pay-act">
        <div><b>${kindLabel(a.kind)}</b> <span class="mono">${esc(a.amount)} ${esc(a.symbol)}</span>${a.note ? ` <span class="muted">${esc(a.note)}</span>` : ''}</div>
        <div class="muted">${a.hash ? `<a href="${EXPLORER}/tx/${esc(a.hash)}" target="_blank" rel="noopener">${statusLabel(a.status)}</a>` : statusLabel(a.status)}</div>
      </div>`,
      )
      .join('');
    return `<section class="card"><h2>${t('Activity on this device')}</h2>${rows}</section>`;
  }

  function lockedCard(): string {
    const me = ctx.account();
    const b = ctx.busyTag();
    if (!me)
      return `<section class="card pay-intro"><h2>${t('Private payments')}</h2>
        <p>${t('Connect a wallet to open your Ghost Pay account. You will need BNB Chain tokens to shield.')}</p>
        <button class="btn big" data-act="connect">${t('Connect wallet')}</button></section>`;
    return `<section class="card pay-intro"><h2>${t('Open Ghost Pay')}</h2>
      <p>${t('Your Ghost Pay account is an AnomaPay account made from a signature by this wallet. Signing is free and sends nothing.')}</p>
      <ul class="pay-steps">
        <li>${t('The same wallet always opens the same account, on any device.')}</li>
        <li>${t('It is separate from an account you made on anomapay.app, but the two can pay each other.')}</li>
        <li>${t('Never sign this message on another site: it unlocks your balance.')}</li>
      </ul>
      <button class="btn big" data-pact="unlock" ${b ? 'disabled' : ''}>${b === 'pay-unlock' ? t('Check your wallet…') : t('Open with a signature')}</button>
    </section>`;
  }

  function appView(): string {
    if (P.cfgErr)
      return `<section class="card"><h2>${t('AnomaPay unavailable')}</h2>
        <p>${t('AnomaPay’s server answered:')} <code>${P.cfgStatus ? `HTTP ${P.cfgStatus} · ` : ''}${esc(P.cfgErr)}</code></p>
        ${
          P.cfgStatus === 451
            ? `<p class="hint">${t('AnomaPay decides this from the network your browser connects through, not from this website: it answers the same way for every site. If anomapay.app works for you, open this page in that same browser and network, then try again.')}</p>`
            : ''
        }<button class="btn ghost" data-pact="retry">${t('Try again')}</button></section>`;
    if (!P.cfg) return `<section class="card"><p class="muted">${t('Loading AnomaPay…')}</p></section>`;
    if (!P.keyring || !P.owner || !same(P.owner, ctx.account() ?? ''))
      return `<div class="pay-narrow">${lockedCard()}</div>`;
    return `<div class="grid">
      <div class="stack">${actionCard()}${activityCard()}</div>
      <div class="stack">${accountCard()}</div>
    </div>`;
  }

  // ------------------------------------------------------------ events

  async function copy(text: string, what: string) {
    try {
      await navigator.clipboard.writeText(text);
      P.copied = what;
      ctx.render();
      setTimeout(() => {
        P.copied = '';
        ctx.render();
      }, 1500);
    } catch {
      ctx.toast(t('Could not copy. Select the text and copy it by hand.'), 'err');
    }
  }

  function bind(root: HTMLElement) {
    root.querySelectorAll<HTMLElement>('[data-pact]').forEach((el) =>
      el.addEventListener('click', () => {
        const a = el.dataset.pact;
        if (a === 'unlock') void unlock();
        else if (a === 'lock') lock();
        else if (a === 'refresh') void refresh();
        else if (a === 'retry') {
          P.cfgErr = '';
          ctx.render();
          void refresh();
        } else if (a === 'copy-addr') void copy(P.payAddress, 'addr');
        else if (a === 'copy-link') void copy(P.requestLink, 'link');
        else if (a === 'add-rcpt') {
          P.recipients.push({ to: '', amount: '' });
          P.review = undefined;
          ctx.render();
        } else if (a === 'review-send') void reviewSend();
        else if (a === 'review-withdraw') void reviewWithdraw();
        else if (a === 'review-swap') void reviewSwap();
        else if (a === 'swap-max') {
          // Leave room for the fee, which is paid in the same token.
          const tk = sellToken();
          const v = tk && P.balances.get(tk.address.toLowerCase());
          if (tk && v) P.swapAmt = formatUnits((v * 98n) / 100n, tk.decimals);
          P.review = undefined;
          ctx.render();
        } else if (a === 'edit') {
          P.review = undefined;
          ctx.render();
        } else if (a === 'confirm') void confirm();
        else if (a === 'shield') void shield();
        else if (a === 'make-request') makeRequest();
        else if (a === 'max') {
          const tk = selected();
          const w = tk && P.wallet.get(tk.address.toLowerCase());
          if (tk && w) P.shieldAmt = formatUnits(w, tk.decimals);
          ctx.render();
        }
      }),
    );
    root.querySelectorAll<HTMLElement>('[data-ptab]').forEach((el) =>
      el.addEventListener('click', () => {
        P.tab = el.dataset.ptab as Tab;
        P.review = undefined;
        ctx.render();
      }),
    );
    root.querySelectorAll<HTMLElement>('[data-ptok]').forEach((el) =>
      el.addEventListener('click', () => {
        P.token = el.dataset.ptok!;
        P.review = undefined;
        P.requestLink = '';
        ctx.render();
      }),
    );
    root.querySelectorAll<HTMLElement>('[data-pswap]').forEach((el) =>
      el.addEventListener('click', () => {
        if (el.dataset.pswap === 'sell') P.swapSell = el.dataset.addr!;
        else P.swapBuy = el.dataset.addr!;
        P.review = undefined;
        ctx.render();
      }),
    );
    root.querySelectorAll<HTMLElement>('[data-pdel]').forEach((el) =>
      el.addEventListener('click', () => {
        P.recipients.splice(Number(el.dataset.pdel), 1);
        P.review = undefined;
        ctx.render();
      }),
    );
    // Typing updates state without re-rendering, so the caret stays put.
    root.querySelectorAll<HTMLInputElement>('[data-pto]').forEach((el) =>
      el.addEventListener('input', () => {
        P.recipients[Number(el.dataset.pto)].to = el.value;
        dropReview();
      }),
    );
    root.querySelectorAll<HTMLInputElement>('[data-pamt]').forEach((el) =>
      el.addEventListener('input', () => {
        P.recipients[Number(el.dataset.pamt)].amount = el.value;
        dropReview();
      }),
    );
    root.querySelectorAll<HTMLInputElement>('[data-pf]').forEach((el) =>
      el.addEventListener('input', () => {
        const f = el.dataset.pf as 'shieldAmt' | 'withdrawAmt' | 'withdrawTo' | 'requestAmt' | 'swapAmt';
        P[f] = el.value;
        if (f === 'requestAmt') P.requestLink = '';
        if (f === 'withdrawAmt' || f === 'withdrawTo' || f === 'swapAmt') dropReview();
      }),
    );
  }

  /** A quote is only valid for the exact inputs it was built from. */
  function dropReview() {
    if (!P.review) return;
    P.review = undefined;
    ctx.render();
  }

  // Local development only (stripped from production builds): lets the browser test place notes it built
  // with the SDK, since the indexer's encrypted notes can only come from AnomaPay's prover.
  if (import.meta.env.DEV) (window as unknown as { __ghostPay?: unknown }).__ghostPay = { P, sdk, render: ctx.render };

  /** Called when the user lands on #pay (or a request link). */
  function enter() {
    P.swapOpen = swapOpened();
    applyIncoming();
    void refresh();
  }

  return { appView, bind, refresh, enter, isOpen: () => !!P.keyring };
}
