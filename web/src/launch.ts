// Ghost Launch: fair meme launches with sealed, encrypted bids.
// main.ts owns the page, the wallet and the shared helpers; it hands them in through LaunchCtx.
import { type Address, type Hex, type WalletClient, parseUnits } from 'viem';

import { GhostLaunchAbi } from './abi/GhostLaunch';
import { GhostPoolAbi } from './abi/GhostPool';
import { GhostTokenAbi } from './abi/GhostToken';
import { type Deployment, getFhevm, MIN_GAS_TEXT, MIN_GAS_WEI, publicClient } from './chain';
import { t } from './i18n';
import { createPermits } from './permits';

export type LaunchCtx = {
  dep(): Deployment | undefined;
  account(): Address | undefined;
  wallet(): WalletClient | undefined;
  busyTag(): string;
  gas(): bigint;
  gusdHandle(): Hex;
  loaded(): boolean;
  chainTime(): number;
  isLocal: boolean;
  explorer: string;
  revealed: Map<string, bigint | boolean>;
  render(): void;
  toast(html: string, kind?: '' | 'err', ms?: number): HTMLElement;
  send(label: string, fn: () => Promise<Hex>): Promise<boolean>;
  write(fn: string, address: Address, abi: unknown, args: unknown[]): Promise<Hex>;
  busy(tag: string, fn: () => Promise<unknown>): Promise<void>;
  errMsg(e: unknown): string;
  encryptingMsg(what: string): string;
  sealed(handle: Hex | undefined, width?: number): string;
  fmt(v: bigint, dp?: number): string;
  esc(s: string): string;
  short(a: string): string;
  gasOptions(): string;
};

type Launch = {
  id: bigint;
  creator: Address;
  token: Address;
  saleSupply: bigint;
  creatorSupply: bigint;
  softCap: bigint;
  walletCap: bigint;
  endsAt: bigint;
  bidders: number;
  state: number; // 0 Open, 1 Closing, 2 Succeeded, 3 Failed
  raised: Hex;
  totalRaised: bigint;
  liquidityBps: number; // share of the raise that seeds a Ghost Swap pool, basis points
  pool: Address; // that pool, once the launch succeeded (zero address if none)
  name: string;
  symbol: string;
};

const U = 1_000_000n;
const DEC = 6;
const DURATIONS = [5, 60, 1440, 4320] as const; // minutes
const MAX_LIQUIDITY_PCT = 50; // GhostLaunch.MAX_LIQUIDITY_BPS / 100
const hasPool = (l: Launch) => l.state === 2 && !/^0x0*$/.test(l.pool);
const names = new Map<string, { name: string; symbol: string }>(); // token -> metadata (immutable)

export function createLaunchModule(ctx: LaunchCtx) {
  const L = {
    launches: [] as Launch[],
    sel: undefined as bigint | undefined,
    bidders: [] as Address[],
    hasBid: false,
    claimed: false,
    contribution: undefined as Hex | undefined,
    tokenBal: undefined as Hex | undefined,
    operatorOk: false,
    minBidders: 3,
    loaded: false,
    bid: '',
    form: { name: '', symbol: '', supply: '1000000', creator: '0', soft: '1000', cap: '2000', liq: '20', mins: 60 },
    pool: undefined as { reserve0: bigint; reserve1: bigint; batch: bigint } | undefined,
  };

  const lp = () => ctx.dep()?.launchpad;
  const gusd = () => ctx.dep()!.token1;
  const selected = () => L.launches.find((x) => x.id === L.sel);
  const { esc, fmt } = ctx;

  // ------------------------------------------------------------ reads

  async function readLaunch(id: bigint): Promise<Launch> {
    const raw = (await publicClient.readContract({
      address: lp()!,
      abi: GhostLaunchAbi,
      functionName: 'getLaunch',
      args: [id],
    })) as Omit<Launch, 'id' | 'name' | 'symbol'>;
    let meta = names.get(raw.token);
    if (!meta) {
      const [name, symbol] = await Promise.all([
        publicClient.readContract({ address: raw.token, abi: GhostTokenAbi, functionName: 'name' }),
        publicClient.readContract({ address: raw.token, abi: GhostTokenAbi, functionName: 'symbol' }),
      ]);
      meta = { name, symbol };
      names.set(raw.token, meta);
    }
    return {
      id,
      ...raw,
      bidders: Number(raw.bidders),
      state: Number(raw.state),
      liquidityBps: Number(raw.liquidityBps),
      ...meta,
    };
  }

  async function refresh() {
    const pad = lp();
    if (!pad) return;
    const [count, minB] = await Promise.all([
      publicClient.readContract({ address: pad, abi: GhostLaunchAbi, functionName: 'launchCount' }),
      publicClient.readContract({ address: pad, abi: GhostLaunchAbi, functionName: 'MIN_BIDDERS' }),
    ]);
    L.minBidders = Number(minB);
    const ids: bigint[] = [];
    for (let i = count - 1n; i >= 0n && ids.length < 20; i--) ids.push(i);
    L.launches = await Promise.all(ids.map(readLaunch));
    if (L.sel === undefined || !L.launches.some((x) => x.id === L.sel)) L.sel = L.launches[0]?.id;

    const l = selected();
    const me = ctx.account();
    L.bidders = l
      ? [
          ...((await publicClient.readContract({
            address: pad,
            abi: GhostLaunchAbi,
            functionName: 'biddersOf',
            args: [l.id],
          })) as Address[]),
        ]
      : [];
    if (me) {
      const [op, hasBid, claimed, contribution, tokenBal] = await Promise.all([
        publicClient.readContract({ address: gusd(), abi: GhostTokenAbi, functionName: 'isOperator', args: [me, pad] }),
        l
          ? publicClient.readContract({ address: pad, abi: GhostLaunchAbi, functionName: 'hasBid', args: [l.id, me] })
          : false,
        l
          ? publicClient.readContract({ address: pad, abi: GhostLaunchAbi, functionName: 'claimed', args: [l.id, me] })
          : false,
        l
          ? publicClient.readContract({
              address: pad,
              abi: GhostLaunchAbi,
              functionName: 'contributionOf',
              args: [l.id, me],
            })
          : undefined,
        l && l.state === 2
          ? publicClient.readContract({
              address: l.token,
              abi: GhostTokenAbi,
              functionName: 'confidentialBalanceOf',
              args: [me],
            })
          : undefined,
      ]);
      Object.assign(L, { operatorOk: op, hasBid, claimed, contribution, tokenBal });
    } else Object.assign(L, { operatorOk: false, hasBid: false, claimed: false, contribution: undefined });
    L.pool = l && hasPool(l) ? await readPool(l.pool) : undefined;
    L.loaded = true;
  }

  // ------------------------------------------------------------ holdings (for the wallet panel)

  type Holding = { id: bigint; token: Address; symbol: string; name: string; handle: Hex };
  let holdings: Holding[] = [];
  let holdingsFor: string | undefined;

  /** Tokens from launches that succeeded and that this wallet holds an encrypted balance of. */
  async function refreshHoldings() {
    const pad = lp();
    const me = ctx.account();
    if (!pad || !me) return;
    if (!L.launches.length) {
      const count = await publicClient.readContract({ address: pad, abi: GhostLaunchAbi, functionName: 'launchCount' });
      const ids: bigint[] = [];
      for (let i = count - 1n; i >= 0n && ids.length < 20; i--) ids.push(i);
      L.launches = await Promise.all(ids.map(readLaunch));
    }
    const done = L.launches.filter((l) => l.state === 2);
    const handles = await Promise.all(
      done.map(
        (l) =>
          publicClient.readContract({
            address: l.token,
            abi: GhostTokenAbi,
            functionName: 'confidentialBalanceOf',
            args: [me],
          }) as Promise<Hex>,
      ),
    );
    holdings = done
      .map((l, i) => ({ id: l.id, token: l.token, symbol: l.symbol, name: l.name, handle: handles[i] }))
      .filter((h) => !isZero(h.handle));
    holdingsFor = me.toLowerCase();
  }

  /** Decrypt every held launch token for the owner. One signature covers them for 7 days. */
  async function revealHoldings() {
    const todo = holdings.filter((h) => !ctx.revealed.has(h.handle));
    if (!todo.length) return;
    const p = await permitFor(todo.map((h) => h.token));
    const fhe = await getFhevm(ctx.dep()!);
    for (const h of todo) {
      const vals = await fhe.decryptValues({
        encryptedValues: [h.handle],
        contractAddress: h.token,
        transportKeyPair: p.keyPair,
        signedPermit: p.permit,
      });
      ctx.revealed.set(h.handle, BigInt(vals[0]?.value as bigint | number | string));
    }
  }

  async function readPool(pool: Address) {
    const [reserve0, reserve1, batch] = await Promise.all([
      publicClient.readContract({ address: pool, abi: GhostPoolAbi, functionName: 'reserve0' }),
      publicClient.readContract({ address: pool, abi: GhostPoolAbi, functionName: 'reserve1' }),
      publicClient.readContract({ address: pool, abi: GhostPoolAbi, functionName: 'currentBatch' }),
    ]);
    return { reserve0, reserve1, batch };
  }

  // ------------------------------------------------------------ actions

  function units(s: string): bigint | undefined {
    try {
      const v = parseUnits(s.trim() || '0', DEC);
      return v > 0n && v < 2n ** 64n ? v : undefined;
    } catch {
      return undefined;
    }
  }

  const create = () =>
    ctx.busy('lcreate', async () => {
      const f = L.form;
      const name = f.name.trim();
      const symbol = f.symbol.trim().toUpperCase();
      const supply = units(f.supply);
      const soft = units(f.soft);
      const cap = units(f.cap);
      let creator = 0n;
      try {
        creator = parseUnits(f.creator.trim() || '0', DEC);
      } catch {
        creator = -1n;
      }
      if (!name || name.length > 32) return ctx.toast(t('Give the token a name (up to 32 characters).'), 'err');
      if (!/^[A-Z0-9]{1,10}$/.test(symbol)) return ctx.toast(t('The symbol must be 1 to 10 letters or digits.'), 'err');
      if (!supply || !soft || !cap || creator < 0n || creator + supply + supply / 2n >= 2n ** 64n)
        return ctx.toast(t('Check the numbers: supply, soft cap and wallet cap must be above zero.'), 'err');
      const liqPct = Number(f.liq.trim() || '0');
      if (!Number.isFinite(liqPct) || liqPct < 0 || liqPct > MAX_LIQUIDITY_PCT)
        return ctx.toast(
          t('Pool liquidity must be between 0% and {max}% of the raise.', { max: MAX_LIQUIDITY_PCT }),
          'err',
        );
      const liquidityBps = Math.round(liqPct * 100);
      const ok = await ctx.send(t('Create launch {sym}', { sym: symbol }), () =>
        ctx.write('createLaunch', lp()!, GhostLaunchAbi, [
          name,
          symbol,
          supply,
          creator,
          soft,
          cap,
          BigInt(f.mins * 60),
          liquidityBps,
        ]),
      );
      if (ok) {
        L.form = { ...L.form, name: '', symbol: '' };
        L.sel = undefined; // jump to the newest launch on refresh
        ctx.toast(t('Launch created. Share this page: bids are sealed until the launch ends.'));
      }
    });

  const enable = () =>
    ctx.busy('lenable', () =>
      ctx.send(t('Allow Ghost Launch to move your gUSD (30 days)'), () =>
        ctx.write('setOperator', gusd(), GhostTokenAbi, [lp()!, Math.floor(Date.now() / 1000) + 30 * 86400]),
      ),
    );

  const faucet = () => {
    if (!ctx.isLocal && ctx.gas() < MIN_GAS_WEI)
      return ctx.toast(t('Hold at least {n} tBNB to claim. It pays the network fee.', { n: MIN_GAS_TEXT }), 'err');
    return ctx.busy('lfaucet', () =>
      ctx.send(t('Claim 6,000 gUSD'), () => ctx.write('faucet', gusd(), GhostTokenAbi, [])),
    );
  };

  const placeBid = () =>
    ctx.busy('lbid', async () => {
      const l = selected();
      const amt = units(L.bid);
      if (!l) return;
      if (!amt) return ctx.toast(t('Enter an amount.'), 'err');
      const tt = ctx.toast(ctx.encryptingMsg(t('your bid')), '', 0);
      let enc;
      try {
        const fhe = await getFhevm(ctx.dep()!);
        enc = await fhe.encryptValues({
          values: [{ type: 'euint64', value: amt }],
          contractAddress: lp()!,
          userAddress: ctx.account()!,
        });
      } catch (e) {
        tt.remove();
        return ctx.toast(t('Encryption failed: {e}', { e: esc(ctx.errMsg(e)) }), 'err', 10000);
      }
      tt.remove();
      const ok = await ctx.send(t('Place sealed bid'), () =>
        ctx.write('bid', lp()!, GhostLaunchAbi, [l.id, enc.encryptedValues[0], enc.inputProof]),
      );
      if (ok) {
        L.bid = '';
        ctx.toast(t('Bid sealed. Only you can see its size. Anything above the wallet cap comes straight back.'));
      }
    });

  async function finalize(l: Launch) {
    const fresh = await readLaunch(l.id);
    if (fresh.state !== 1) return true;
    const tt = ctx.toast(t('Decrypting the total raised through the Zama network…'), '', 0);
    let res;
    try {
      const fhe = await getFhevm(ctx.dep()!);
      res = await fhe.decryptPublicValuesWithSignatures({ encryptedValues: [fresh.raised] });
    } catch (e) {
      tt.remove();
      ctx.toast(
        t("Couldn't get the decryption yet: {e}. Press Finalize again in a moment.", { e: esc(ctx.errMsg(e)) }),
        'err',
        10000,
      );
      return false;
    }
    tt.remove();
    return ctx.send(t('Finalize launch'), () =>
      ctx.write('finalize', lp()!, GhostLaunchAbi, [
        l.id,
        res.checkSignaturesArgs.abiEncodedCleartexts,
        res.checkSignaturesArgs.decryptionProof,
      ]),
    );
  }

  const closeLaunch = () =>
    ctx.busy('lclose', async () => {
      const l = selected();
      if (!l) return;
      if (
        l.state === 0 &&
        !(await ctx.send(t('Close launch'), () => ctx.write('close', lp()!, GhostLaunchAbi, [l.id])))
      )
        return;
      await finalize(l);
    });

  const claim = () =>
    ctx.busy('lclaim', async () => {
      const l = selected();
      if (!l) return;
      const ok = await ctx.send(l.state === 2 ? t('Claim tokens') : t('Claim refund'), () =>
        ctx.write('claim', lp()!, GhostLaunchAbi, [l.id, ctx.account()!]),
      );
      if (ok)
        ctx.toast(
          l.state === 2
            ? t('Tokens sent as an encrypted balance. Press Reveal to see how many.')
            : t('Refund sent to your encrypted gUSD balance.'),
        );
    });

  // ------------------------------------------------------------ private view

  const permitFor = createPermits({
    prefix: 'ghostagent:launchpermit',
    dep: ctx.dep,
    account: ctx.account,
    wallet: ctx.wallet,
    toast: (m) => ctx.toast(m),
  });

  const isZero = (h?: Hex) => !h || /^0x0*$/.test(h);

  const reveal = () =>
    ctx.busy('lreveal', async () => {
      const l = selected();
      const groups: { contract: Address; handles: Hex[] }[] = [{ contract: gusd(), handles: [ctx.gusdHandle()] }];
      if (l && L.contribution) groups.push({ contract: lp()!, handles: [L.contribution] });
      if (l && L.tokenBal) groups.push({ contract: l.token, handles: [L.tokenBal] });
      for (const g of groups) for (const h of g.handles) if (isZero(h)) ctx.revealed.set(h, 0n);
      const todo = groups
        .map((g) => ({ ...g, handles: g.handles.filter((h) => !isZero(h) && !ctx.revealed.has(h)) }))
        .filter((g) => g.handles.length);
      if (!todo.length) return;
      try {
        const p = await permitFor(groups.map((g) => g.contract));
        const fhe = await getFhevm(ctx.dep()!);
        for (const g of todo) {
          const vals = await fhe.decryptValues({
            encryptedValues: g.handles,
            contractAddress: g.contract,
            transportKeyPair: p.keyPair,
            signedPermit: p.permit,
          });
          g.handles.forEach((h, i) => ctx.revealed.set(h, BigInt(vals[i]?.value as bigint | number | string)));
        }
      } catch (e) {
        ctx.toast(t("Couldn't decrypt: {e}", { e: esc(ctx.errMsg(e)) }), 'err', 9000);
      }
    });

  // ------------------------------------------------------------ rendering

  const spin = (tag: string) => (ctx.busyTag() === tag ? '<span class="spin"></span>' : '');
  const dis = () => (ctx.busyTag() ? 'disabled' : '');
  const clock = (secs: number) => {
    const d = Math.floor(secs / 86400);
    const h = Math.floor((secs % 86400) / 3600);
    const m = Math.floor((secs % 3600) / 60);
    const s = secs % 60;
    return d > 0
      ? `${d}d ${h}h`
      : h > 0
        ? `${h}h ${String(m).padStart(2, '0')}m`
        : `${m}:${String(s).padStart(2, '0')}`;
  };
  const secsLeft = (l: Launch) => Math.max(0, Number(l.endsAt) - ctx.chainTime());

  function stateLabel(l: Launch): { text: string; cls: string } {
    if (l.state === 0)
      return secsLeft(l) > 0
        ? { text: t('Ends in {t}', { t: clock(secsLeft(l)) }), cls: '' }
        : { text: t('Ready to close'), cls: 'ok' };
    if (l.state === 1) return { text: t('Decrypting total'), cls: '' };
    if (l.state === 2) return { text: t('Launched'), cls: 'ok' };
    return { text: t('Refunding'), cls: 'err' };
  }

  /** A status stamp. Open launches with time left carry their deadline so tick() can count down. */
  function stamp(l: Launch): string {
    const st = stateLabel(l);
    const live = l.state === 0 && secsLeft(l) > 0;
    return `<span class="stamp ${st.cls}" ${live ? `data-ends="${String(l.endsAt)}"` : ''}>${st.text}</span>`;
  }

  function price(l: Launch): string {
    // gUSD per token, from public numbers only.
    const p = (l.totalRaised * U) / l.saleSupply;
    return p >= U ? fmt(p, 2) : fmt(p, 6);
  }

  function actionArea(l: Launch): string {
    const me = ctx.account();
    if (!me) return `<button class="btn big" data-act="connect">${t('Connect wallet')}</button>`;
    const left = secsLeft(l);

    if (l.state === 0 && left > 0) {
      if (!ctx.isLocal && ctx.loaded() && ctx.gas() < MIN_GAS_WEI)
        return `<div class="step-title">${t('You need a little test BNB for fees')}</div>${ctx.gasOptions()}`;
      if (ctx.loaded() && isZero(ctx.gusdHandle()))
        return `<button class="btn big" data-lact="faucet" ${dis()}>${spin('lfaucet')}${t('Get free test tokens')}</button>`;
      if (!L.operatorOk)
        return `<button class="btn big" data-lact="enable" ${dis()}>${spin('lenable')}${t('Enable bidding')}</button>
          <p class="hint">${t('One-time approval.')}</p>`;
      return `<div class="field">
          <label for="lbid"><span>${t('Your hidden bid (gUSD)')}</span><span>${t('balance {b}', { b: ctx.sealed(ctx.gusdHandle(), 56) })}</span></label>
          <div class="row"><input id="lbid" inputmode="decimal" autocomplete="off" placeholder="0.0" value="${esc(L.bid)}" /><span class="token usd"><i></i>gUSD</span></div>
        </div>
        <button class="btn big" data-lact="bid" ${dis()}>${spin('lbid')}${t('Encrypt &amp; place sealed bid')}</button>
        <p class="hint">${t('Max {cap} gUSD per wallet. Bids can’t be withdrawn.', { cap: fmt(l.walletCap, 0) })}</p>`;
    }
    if (l.state === 0 || l.state === 1)
      return `<button class="btn big" data-lact="close" ${dis()}>${spin('lclose')}${l.state === 0 ? t('Close &amp; finalize launch') : t('Finalize with decryption proof')}</button>
        <p class="hint">${t('Anyone can do this after the deadline.')}</p>`;
    if (L.hasBid && !L.claimed)
      return `<button class="btn big" data-lact="claim" ${dis()}>${spin('lclaim')}${l.state === 2 ? t('Claim your tokens') : t('Claim your refund')}</button>`;
    if (L.hasBid)
      return `<p class="hint">${l.state === 2 ? t('Claimed. Your tokens are in your wallet as an encrypted balance.') : t('Refund claimed.')}</p>`;
    return `<p class="hint">${t('This launch has ended. You did not bid in it.')}</p>`;
  }

  function detailCard(): string {
    if (!lp())
      return `<section class="card"><h2>${t('Ghost Launch')}</h2><p class="empty">${t('Ghost Launch is not deployed on this network yet.')}</p></section>`;
    if (!L.loaded)
      return `<section class="card"><h2>${t('Launch')}</h2><p class="empty">${t('Loading…')}</p></section>`;
    const l = selected();
    if (!l)
      return `<section class="card" aria-label="${t('Launch')}"><h2>${t('No launches yet')}</h2><p class="empty">${t('Create the first one.')}</p></section>`;
    const result =
      l.state >= 2 && l.totalRaised > 0n
        ? `<div><small>${t('Total raised')}</small><b>${fmt(l.totalRaised, 0)}</b></div><div><small>${t('Price per token')}</small><b>${l.state === 2 ? price(l) : '—'}</b></div>`
        : `<div><small>${t('Total raised')}</small><b>${ctx.sealed(undefined, 70)}</b></div>`;
    const me = ctx.account();
    const isCreator = !!me && me.toLowerCase() === l.creator.toLowerCase();
    const mine =
      me && (L.hasBid || (l.state === 2 && isCreator))
        ? `<div class="balances" style="margin-top:14px">
            ${L.hasBid ? `<div class="b"><small>${t('Your bid')}</small><b>${ctx.sealed(L.contribution, 80)}</b></div>` : ''}
            ${l.state === 2 ? `<div class="b"><small>${t('Your {sym}', { sym: esc(l.symbol) })}</small><b>${ctx.sealed(L.tokenBal, 80)}</b></div>` : ''}
          </div>
          <button class="btn ghost sm" style="margin-top:10px" data-lact="reveal" ${dis()}>${spin('lreveal')}${t('Show amounts')}</button>`
        : '';
    return `<section class="card" aria-label="${t('Launch')}" aria-live="polite">
      <h2>${esc(l.name)} <span class="muted mono">$${esc(l.symbol)}</span> <span class="right">${stamp(l)}</span></h2>
      <div class="kv kv3">
        <div><small>${t('For sale')}</small><b>${fmt(l.saleSupply, 0)}</b></div>
        <div><small>${t('Soft cap')}</small><b>${fmt(l.softCap, 0)}</b></div>
        <div><small>${t('Wallet cap')}</small><b>${fmt(l.walletCap, 0)}</b></div>
        <div><small>${t('Bidders')}</small><b>${l.bidders} <span class="muted">/ ${t('min {n}', { n: L.minBidders })}</span></b></div>
        ${result}
        <div><small>${t('To Ghost Swap pool')}</small><b>${l.liquidityBps ? `${l.liquidityBps / 100}%` : t('none')}</b></div>
      </div>
      ${poolNote(l)}
      ${mine}
      <div style="margin-top:16px">${actionArea(l)}</div>
    </section>`;
  }

  /** After a successful launch: the sealed-batch pool it opened, seeded at the sale price. */
  function poolNote(l: Launch): string {
    if (!hasPool(l) || !L.pool) return '';
    const p = L.pool;
    const spot = p.reserve0 ? (p.reserve1 * U) / p.reserve0 : 0n;
    const addr = ctx.explorer
      ? `<a href="${ctx.explorer}/address/${l.pool}" target="_blank" rel="noopener">${ctx.short(l.pool)}</a>`
      : ctx.short(l.pool);
    return `<div style="margin-top:14px">
      <div class="step-title">${t('Trading in sealed batches')}</div>
      <p class="hint">${t(
        'This launch opened a Ghost Swap pool at the sale price: {tok} {sym} and {usd} gUSD, locked for good. Pool {addr} · spot {p} gUSD · batch #{b}.',
        {
          tok: fmt(p.reserve0, 0),
          sym: esc(l.symbol),
          usd: fmt(p.reserve1, 0),
          addr,
          p: spot >= U ? fmt(spot, 2) : fmt(spot, 6),
          b: String(p.batch),
        },
      )}</p>
    </div>`;
  }

  function listCard(): string {
    if (!lp() || !L.launches.length) return '';
    const rows = L.launches
      .map((l) => {
        return `<button class="launch-row ${l.id === L.sel ? 'on' : ''}" data-lsel="${l.id}" aria-pressed="${l.id === L.sel}">
          <span class="lr-name"><b>${esc(l.symbol)}</b><span class="muted">${esc(l.name)}</span></span>
          <span class="lr-meta muted">${l.bidders === 1 ? t('1 bidder') : t('{n} bidders', { n: l.bidders })}</span>
          ${stamp(l)}
        </button>`;
      })
      .join('');
    return `<section class="card"><h2>${t('Launches')} <span class="right muted">${t('newest first')}</span></h2><div class="launch-list">${rows}</div></section>`;
  }

  function chainCard(): string {
    const l = selected();
    if (!l) return '';
    const me = ctx.account();
    const rows = L.bidders
      .map((b, i) => {
        const mine = !!me && b.toLowerCase() === me.toLowerCase();
        return `<tr class="${mine ? 'mine' : ''}"><td class="num">${i + 1}</td><td class="num">${ctx.short(b)}${mine ? ` <span class="muted">${t('(you)')}</span>` : ''}</td><td>${mine && L.contribution ? ctx.sealed(L.contribution, 64) : ctx.sealed(undefined, 64)}</td><td>${l.state === 2 ? (mine && L.tokenBal ? ctx.sealed(L.tokenBal, 64) : ctx.sealed(undefined, 64)) : '<span class="muted">—</span>'}</td></tr>`;
      })
      .join('');
    return `<section class="card">
      <h2>${t('What the chain sees')} <span class="right muted">${t('launch #{id}', { id: l.id })}</span></h2>
      ${
        rows
          ? `<div style="overflow-x:auto"><table class="ledger"><thead><tr><th>#</th><th>${t('Bidder')}</th><th>${t('Bid (gUSD)')}</th><th>${t('Tokens')}</th></tr></thead><tbody>${rows}</tbody></table></div>`
          : `<p class="empty">${t('No bids yet. Everyone will see that you bid, never how much.')}</p>`
      }
      <p class="hint mono">${t('Token')} ${ctx.explorer ? `<a href="${ctx.explorer}/address/${l.token}" target="_blank" rel="noopener">${ctx.short(l.token)}</a>` : ctx.short(l.token)} · ${t('Creator')} ${ctx.short(l.creator)}</p>
    </section>`;
  }

  function createCard(): string {
    if (!lp()) return '';
    const f = L.form;
    const field = (id: string, label: string, value: string, hint = '', mode = 'decimal') =>
      `<div class="field"><label for="${id}"><span>${label}</span><span class="muted">${hint}</span></label><div class="row"><input id="${id}" data-lform="${id.slice(2)}" inputmode="${mode}" autocomplete="off" value="${esc(value)}" /></div></div>`;
    const dur = DURATIONS.map(
      (m) =>
        `<button data-lmins="${m}" aria-pressed="${f.mins === m}">${m < 60 ? t('{n} min', { n: m }) : m < 1440 ? t('1 hour') : m === 1440 ? t('1 day') : t('{d} days', { d: m / 1440 })}</button>`,
    ).join('');
    const action = !ctx.account()
      ? `<button class="btn big" data-act="connect">${t('Connect wallet')}</button>`
      : `<button class="btn big" data-lact="create" ${dis()}>${spin('lcreate')}${t('Create launch')}</button>`;
    return `<section class="card" id="lcreate" aria-label="${t('Create a launch')}">
      <h2>${t('Create a launch')}</h2>
      <div class="form-2">
        ${field('l-name', t('Token name'), f.name, t('up to 32'), 'text')}
        ${field('l-symbol', t('Symbol'), f.symbol, t('up to 10'), 'text')}
        ${field('l-supply', t('Tokens for sale'), f.supply)}
        ${field('l-creator', t('Creator tokens'), f.creator, t('public'))}
        ${field('l-soft', t('Soft cap (gUSD)'), f.soft)}
        ${field('l-cap', t('Wallet cap (gUSD)'), f.cap)}
        ${field('l-liq', t('Ghost Swap pool (% of raise)'), f.liq, t('0 to {max}', { max: MAX_LIQUIDITY_PCT }))}
      </div>
      <div class="field"><label><span>${t('Bidding stays open for')}</span></label><div class="seg">${dur}</div></div>
      ${action}
      <details class="sw-more"><summary>${t('What happens next')}<span>${t('Details')}</span></summary>
        <p class="hint">${t('Creating costs only gas. The token is minted only if the launch succeeds: tokens for sale go to bidders, creator tokens to you, and the gUSD raised to you.')}</p>
        <p class="hint">${t('On success, that share of the raise and matching new tokens open a Ghost Swap pool at the sale price, so your token trades in sealed batches from the first block. This liquidity is locked: nobody can withdraw it, you included.')}</p>
      </details>
    </section>`;
  }

  function appView(): string {
    return `<div class="grid">
      <div class="stack">${detailCard()}${chainCard()}</div>
      <div class="stack">${listCard()}${createCard()}</div>
    </div>`;
  }

  // ------------------------------------------------------------ events

  function bind(root: HTMLElement) {
    root.querySelectorAll<HTMLElement>('[data-lact]').forEach((el) =>
      el.addEventListener('click', () => {
        const a = el.dataset.lact;
        if (a === 'create') void create();
        else if (a === 'enable') void enable();
        else if (a === 'faucet') void faucet();
        else if (a === 'bid') void placeBid();
        else if (a === 'close') void closeLaunch();
        else if (a === 'claim') void claim();
        else if (a === 'reveal') void reveal();
      }),
    );
    root.querySelectorAll<HTMLElement>('[data-lsel]').forEach((el) =>
      el.addEventListener('click', () => {
        L.sel = BigInt(el.dataset.lsel!);
        L.contribution = L.tokenBal = undefined;
        L.hasBid = L.claimed = false;
        ctx.render();
        refresh()
          .then(ctx.render)
          .catch(() => {});
      }),
    );
    root.querySelectorAll<HTMLElement>('[data-lmins]').forEach((el) =>
      el.addEventListener('click', () => {
        L.form.mins = Number(el.dataset.lmins);
        ctx.render();
      }),
    );
    root.querySelectorAll<HTMLInputElement>('[data-lform]').forEach((el) =>
      el.addEventListener('input', () => {
        const k = el.dataset.lform as keyof typeof L.form;
        if (k === 'mins') return;
        L.form[k] = k === 'name' || k === 'symbol' ? el.value : el.value.replace(/[^0-9.]/g, '');
      }),
    );
    const bidInput = root.querySelector<HTMLInputElement>('#lbid');
    bidInput?.addEventListener('input', () => (L.bid = bidInput.value.replace(/[^0-9.]/g, '')));
  }

  /** Called every second: keep countdowns live, and re-render once a launch can be closed. */
  function tick() {
    let crossed = false;
    document.querySelectorAll<HTMLElement>('.stamp[data-ends]').forEach((el) => {
      const ends = Number(el.dataset.ends || 0);
      if (!ends) return;
      const left = Math.max(0, ends - ctx.chainTime());
      if (left > 0) el.textContent = t('Ends in {t}', { t: clock(left) });
      else crossed = true;
    });
    if (crossed && !ctx.busyTag()) ctx.render();
  }

  function scrollToCreate() {
    document.getElementById('lcreate')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    document.getElementById('l-name')?.focus({ preventScroll: true });
  }

  return {
    refresh,
    appView,
    bind,
    tick,
    scrollToCreate,
    refreshHoldings,
    revealHoldings,
    holdings: () => (holdingsFor === ctx.account()?.toLowerCase() ? holdings : []),
    /** Open this launch on the Launch page. */
    select(id: bigint) {
      L.sel = id;
    },
  };
}
