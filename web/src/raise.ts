// Ghost Raise: sealed contributions that seed a Flap Pool Launch, or a sealed Ghost Swap market when Flap can't take it.
// main.ts owns the page, the wallet and the shared helpers; it hands them in through RaiseCtx.
import {
  type Address,
  type Hex,
  type WalletClient,
  bytesToHex,
  decodeAbiParameters,
  encodeAbiParameters,
  formatEther,
  hexToBytes,
  keccak256,
  parseAbi,
  parseUnits,
} from 'viem';

import { GhostBNBAbi } from './abi/GhostBNB';
import { GhostRaiseAbi } from './abi/GhostRaise';
import { GhostRaiseFactoryAbi } from './abi/GhostRaiseFactory';
import { GhostTokenAbi } from './abi/GhostToken';
import { type Deployment, getFhevm, publicClient } from './chain';
import { t } from './i18n';
import { createPermits } from './permits';

export type RaiseCtx = {
  dep(): Deployment | undefined;
  account(): Address | undefined;
  wallet(): WalletClient | undefined;
  busyTag(): string;
  gas(): bigint;
  loaded(): boolean;
  chainTime(): number;
  isLocal: boolean;
  explorer: string;
  revealed: Map<string, bigint | boolean>;
  render(): void;
  toast(html: string, kind?: '' | 'err', ms?: number): HTMLElement;
  send(label: string, fn: () => Promise<Hex>): Promise<boolean>;
  write(fn: string, address: Address, abi: unknown, args: unknown[], value?: bigint): Promise<Hex>;
  busy(tag: string, fn: () => Promise<unknown>): Promise<void>;
  errMsg(e: unknown): string;
  encryptingMsg(what: string): string;
  sealed(handle: Hex | undefined, width?: number): string;
  fmt(v: bigint, dp?: number): string;
  esc(s: string): string;
  short(a: string): string;
  gasOptions(): string;
};

type Raise = {
  address: Address;
  creator: Address;
  name: string;
  symbol: string;
  softCap: bigint;
  walletCap: bigint;
  endsAt: bigint;
  poolBps: number;
  creatorBps: number;
  state: number; // 0 Open, 1 Closing, 2 Funded, 3 Launched, 4 Failed
  contributors: number;
  totalRaised: bigint;
  fundedAt: bigint;
  withdrawId: bigint;
  token: Address;
  pool: Address;
  onGhostSwap: boolean;
  raised: Hex;
};

const DEC = 6; // GhostBNB units: 10^12 wei
const TOKEN_UNIT = 10n ** 12n;
const MIN_CONTRIBUTORS = 3;
const LAUNCH_WINDOW = 86400n; // GhostRaise.LAUNCH_WINDOW: how long Flap gets before the Ghost Swap fallback
const DURATIONS = [5, 60, 1440, 4320] as const; // minutes
const ZERO = '0x0000000000000000000000000000000000000000';

const PortalAbi = parseAbi([
  'function SALT_LOCK_FEE() view returns (uint256)',
  'function newLauncher(address launcherFactory, bytes data) payable returns (address)',
  'function launcherFactoryMultiplier(address factory) view returns (bool enabled, uint16 multiplierBps)',
]);
const Erc20Abi = parseAbi(['function balanceOf(address) view returns (uint256)']);

const RAISE_CONFIG = [
  {
    type: 'tuple',
    components: [
      { name: 'name', type: 'string' },
      { name: 'symbol', type: 'string' },
      { name: 'meta', type: 'string' },
      { name: 'salt', type: 'bytes32' },
      { name: 'softCap', type: 'uint64' },
      { name: 'walletCap', type: 'uint64' },
      { name: 'duration', type: 'uint64' },
      { name: 'poolBps', type: 'uint16' },
      { name: 'creatorBps', type: 'uint16' },
    ],
  },
] as const;

/**
 * Find a salt for which Flap's token address (an EIP-1167 clone of `impl`, CREATE2 from `portal`) ends in 7777,
 * as the Portal requires. About 65,000 tries on average; yields to the page between chunks.
 */
async function mineSalt(portal: Address, impl: Address): Promise<Hex> {
  const initHash = hexToBytes(
    keccak256(`0x3d602d80600a3d3981f3363d3d373d3d3d363d73${impl.slice(2)}5af43d82803e903d91602b57fd5bf3`),
  );
  const buf = new Uint8Array(85);
  buf[0] = 0xff;
  buf.set(hexToBytes(portal), 1);
  buf.set(crypto.getRandomValues(new Uint8Array(24)), 21);
  buf.set(initHash, 53);
  for (let n = 0; n < 2 ** 32; n++) {
    new DataView(buf.buffer).setUint32(49, n);
    const h = keccak256(buf, 'bytes');
    if (h[30] === 0x77 && h[31] === 0x77) return bytesToHex(buf.slice(21, 53));
    if (n % 4096 === 4095) await new Promise((r) => setTimeout(r, 0));
  }
  throw new Error('no salt found');
}

export function createRaiseModule(ctx: RaiseCtx) {
  const R = {
    raises: [] as Raise[],
    sel: undefined as Address | undefined,
    contributorList: [] as Address[],
    loaded: false,
    // the connected wallet
    wrapped: undefined as Hex | undefined, // encrypted GhostBNB balance
    operatorOk: false,
    hasContributed: false,
    refunded: false,
    allocationSet: false,
    contribution: undefined as Hex | undefined,
    allocation: undefined as Hex | undefined,
    tokenBal: 0n,
    sealedClaimed: false,
    tokenSealed: undefined as Hex | undefined, // encrypted balance of a Ghost Swap raise token
    flapOn: false, // Flap has enabled our factory, so new raises go through its Portal
    flapReady: false, // the selected raise can launch on Flap
    pendingClaim: undefined as { id: bigint; amount: bigint } | undefined,
    pendingWithdraw: undefined as { id: bigint; amount: bigint } | undefined,
    // inputs
    wrapIn: '',
    unwrapIn: '',
    give: '',
    form: { name: '', symbol: '', meta: '', soft: '1', cap: '0.5', mins: 60, pool: 5000, creator: 0 },
  };

  const factory = () => ctx.dep()?.raiseFactory;
  const gw = () => ctx.dep()!.gwbnb!;
  const selected = () => R.raises.find((x) => x.address === R.sel);
  const { esc, fmt } = ctx;
  const permitFor = createPermits({
    prefix: 'ghostagent:raisepermit',
    dep: ctx.dep,
    account: ctx.account,
    wallet: ctx.wallet,
    toast: (m) => ctx.toast(m),
  });
  const isZero = (h?: Hex) => !h || /^0x0*$/.test(h);
  const rd = <T>(address: Address, abi: unknown, functionName: string, args: unknown[] = []) =>
    publicClient.readContract({
      address,
      abi: abi as typeof GhostRaiseAbi,
      functionName: functionName as 'state',
      args: args as [],
    }) as Promise<T>;

  // ------------------------------------------------------------ reads

  async function readRaise(address: Address): Promise<Raise> {
    const s = await rd<Omit<Raise, 'address'>>(address, GhostRaiseAbi, 'summary');
    return {
      ...s,
      address,
      state: Number(s.state),
      contributors: Number(s.contributors),
      poolBps: Number(s.poolBps),
      creatorBps: Number(s.creatorBps),
    };
  }

  async function refresh() {
    const f = factory();
    if (!f) return;
    const portal = ctx.dep()?.flapPortal;
    const [count, flapOn] = await Promise.all([
      rd<bigint>(f, GhostRaiseFactoryAbi, 'raiseCount'),
      portal
        ? rd<readonly [boolean, number]>(portal, PortalAbi, 'launcherFactoryMultiplier', [f])
            .then(([on]) => on)
            .catch(() => false)
        : Promise.resolve(false),
    ]);
    R.flapOn = flapOn;
    const idx: bigint[] = [];
    for (let i = count - 1n; i >= 0n && idx.length < 20; i--) idx.push(i);
    const addrs = await Promise.all(idx.map((i) => rd<Address>(f, GhostRaiseFactoryAbi, 'raises', [i])));
    R.raises = await Promise.all(addrs.map(readRaise));
    if (!R.sel || !R.raises.some((x) => x.address === R.sel)) R.sel = R.raises[0]?.address;

    const r = selected();
    R.contributorList = r ? [...(await rd<Address[]>(r.address, GhostRaiseAbi, 'contributorsList'))] : [];
    R.flapReady = r?.state === 2 ? await rd<boolean>(r.address, GhostRaiseAbi, 'flapReady').catch(() => false) : false;
    const me = ctx.account();
    if (!me) {
      Object.assign(R, {
        wrapped: undefined,
        operatorOk: false,
        hasContributed: false,
        refunded: false,
        allocationSet: false,
      });
      Object.assign(R, {
        contribution: undefined,
        allocation: undefined,
        tokenBal: 0n,
        tokenSealed: undefined,
        sealedClaimed: false,
        pendingClaim: undefined,
      });
      R.loaded = true;
      return;
    }
    const [wrapped, wids] = await Promise.all([
      rd<Hex>(gw(), GhostBNBAbi, 'confidentialBalanceOf', [me]),
      rd<bigint[]>(gw(), GhostBNBAbi, 'withdrawalIdsOf', [me]),
    ]);
    R.wrapped = wrapped;
    R.pendingWithdraw = undefined;
    for (const id of [...wids].reverse().slice(0, 5)) {
      const w = await rd<{ amount: bigint; done: boolean }>(gw(), GhostBNBAbi, 'getWithdrawal', [id]);
      if (!w.done) R.pendingWithdraw = { id, amount: w.amount };
    }
    if (r) {
      const [op, has, refunded, allocSet, contribution, allocation, cids] = await Promise.all([
        rd<boolean>(gw(), GhostBNBAbi, 'isOperator', [me, r.address]),
        rd<boolean>(r.address, GhostRaiseAbi, 'hasContributed', [me]),
        rd<boolean>(r.address, GhostRaiseAbi, 'refunded', [me]),
        rd<boolean>(r.address, GhostRaiseAbi, 'allocationSet', [me]),
        rd<Hex>(r.address, GhostRaiseAbi, 'contributionOf', [me]),
        rd<Hex>(r.address, GhostRaiseAbi, 'allocationOf', [me]),
        rd<bigint[]>(r.address, GhostRaiseAbi, 'claimIdsOf', [me]),
      ]);
      Object.assign(R, {
        operatorOk: op,
        hasContributed: has,
        refunded,
        allocationSet: allocSet,
        contribution,
        allocation,
      });
      R.pendingClaim = undefined;
      for (const id of [...cids].reverse().slice(0, 5)) {
        const c = await rd<{ amount: bigint; done: boolean }>(r.address, GhostRaiseAbi, 'getClaim', [id]);
        if (!c.done) R.pendingClaim = { id, amount: c.amount };
      }
      R.tokenBal = 0n;
      R.tokenSealed = undefined;
      R.sealedClaimed = r.onGhostSwap && (await rd<boolean>(r.address, GhostRaiseAbi, 'sealedClaimed', [me]));
      if (r.onGhostSwap) R.tokenSealed = await rd<Hex>(r.token, GhostTokenAbi, 'confidentialBalanceOf', [me]);
      else if (r.token !== ZERO) R.tokenBal = await rd<bigint>(r.token, Erc20Abi, 'balanceOf', [me]);
    }
    R.loaded = true;
  }

  // ------------------------------------------------------------ helpers

  function units(s: string): bigint | undefined {
    try {
      const v = parseUnits(s.trim() || '0', DEC);
      return v > 0n && v < 2n ** 64n ? v : undefined;
    } catch {
      return undefined;
    }
  }

  /** Public decryption with the KMS proof a contract checks. Returns undefined (after a toast) if not ready yet. */
  async function publicProof(handle: Hex, what: string) {
    const tt = ctx.toast(t('Decrypting {what} through the Zama network…', { what }), '', 0);
    try {
      const fhe = await getFhevm(ctx.dep()!);
      const res = await fhe.decryptPublicValuesWithSignatures({ encryptedValues: [handle] });
      return res.checkSignaturesArgs;
    } catch (e) {
      ctx.toast(
        t("Couldn't get the decryption yet: {e}. Try again in a moment.", { e: esc(ctx.errMsg(e)) }),
        'err',
        10000,
      );
      return undefined;
    } finally {
      tt.remove();
    }
  }

  async function decryptMine(contract: Address, handle: Hex): Promise<bigint | undefined> {
    if (isZero(handle)) return 0n;
    if (ctx.revealed.has(handle)) return ctx.revealed.get(handle) as bigint;
    try {
      const p = await permitFor([contract]);
      const fhe = await getFhevm(ctx.dep()!);
      const [v] = await fhe.decryptValues({
        encryptedValues: [handle],
        contractAddress: contract,
        transportKeyPair: p.keyPair,
        signedPermit: p.permit,
      });
      const n = BigInt(v?.value as bigint | number | string);
      ctx.revealed.set(handle, n);
      return n;
    } catch (e) {
      ctx.toast(t("Couldn't decrypt: {e}", { e: esc(ctx.errMsg(e)) }), 'err', 9000);
      return undefined;
    }
  }

  // ------------------------------------------------------------ actions

  const create = () =>
    ctx.busy('rcreate', async () => {
      const f = R.form;
      const dep = ctx.dep()!;
      const name = f.name.trim();
      const symbol = f.symbol.trim().toUpperCase();
      const soft = units(f.soft);
      const cap = units(f.cap);
      if (!/^[ -!#-[\]-~]{1,32}$/.test(name))
        return ctx.toast(t('Give the token a name (up to 32 characters, no quotes).'), 'err');
      if (!/^[A-Z0-9]{1,10}$/.test(symbol)) return ctx.toast(t('The symbol must be 1 to 10 letters or digits.'), 'err');
      if (!soft || !cap) return ctx.toast(t('Soft cap and wallet cap must be above zero.'), 'err');
      if (f.meta.length > 128) return ctx.toast(t('The metadata link is too long.'), 'err');
      // Through Flap's Portal when Flap has enabled our factory; otherwise straight from the factory, and the raise
      // launches on Ghost Swap. The salt only matters to Flap.
      const viaFlap = R.flapOn && !!dep.flapPortal && !!dep.flapTokenImpl;
      let salt = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
      if (viaFlap) {
        const tt = ctx.toast(t('Finding a token address that ends in 7777, as Flap requires…'), '', 0);
        try {
          salt = await mineSalt(dep.flapPortal!, dep.flapTokenImpl!);
        } finally {
          tt.remove();
        }
      }
      const data = encodeAbiParameters(RAISE_CONFIG, [
        {
          name,
          symbol,
          meta: f.meta.trim(),
          salt,
          softCap: soft,
          walletCap: cap,
          duration: BigInt(f.mins * 60),
          poolBps: f.pool,
          creatorBps: f.creator,
        },
      ]);
      let ok: boolean;
      if (viaFlap) {
        const fee = await rd<bigint>(dep.flapPortal!, PortalAbi, 'SALT_LOCK_FEE');
        ok = await ctx.send(t('Create raise {sym} on Flap', { sym: symbol }), () =>
          ctx.write('newLauncher', dep.flapPortal!, PortalAbi, [factory()!, data], fee),
        );
      } else {
        ok = await ctx.send(t('Create raise {sym}', { sym: symbol }), () =>
          ctx.write('createRaise', factory()!, GhostRaiseFactoryAbi, [data]),
        );
      }
      if (ok) {
        R.form = { ...R.form, name: '', symbol: '', meta: '' };
        R.sel = undefined;
        ctx.toast(t('Raise created. Contributions are sealed until it ends.'));
      }
    });

  const wrap = () =>
    ctx.busy('rwrap', async () => {
      const u = units(R.wrapIn);
      if (!u) return ctx.toast(t('Enter an amount.'), 'err');
      const ok = await ctx.send(t('Wrap {n} tBNB', { n: fmt(u) }), () =>
        ctx.write('deposit', gw(), GhostBNBAbi, [], u * TOKEN_UNIT),
      );
      if (ok) R.wrapIn = '';
    });

  async function finishWithdraw() {
    const p = R.pendingWithdraw;
    if (!p) return;
    const w = await rd<{ ok: Hex }>(gw(), GhostBNBAbi, 'getWithdrawal', [p.id]);
    const proof = await publicProof(w.ok, t('the unwrap check'));
    if (!proof) return;
    await ctx.send(t('Receive {n} tBNB', { n: fmt(p.amount) }), () =>
      ctx.write('finishWithdraw', gw(), GhostBNBAbi, [p.id, proof.abiEncodedCleartexts, proof.decryptionProof]),
    );
  }

  const unwrap = () =>
    ctx.busy('runwrap', async () => {
      if (!R.pendingWithdraw) {
        const u = units(R.unwrapIn);
        if (!u) return ctx.toast(t('Enter an amount.'), 'err');
        const ok = await ctx.send(t('Unwrap {n} gwBNB', { n: fmt(u) }), () =>
          ctx.write('requestWithdraw', gw(), GhostBNBAbi, [u]),
        );
        if (!ok) return;
        R.unwrapIn = '';
        await refresh();
      }
      await finishWithdraw();
    });

  const enable = () =>
    ctx.busy('renable', () =>
      ctx.send(t('Allow this raise to move your gwBNB (30 days)'), () =>
        ctx.write('setOperator', gw(), GhostBNBAbi, [R.sel!, Math.floor(Date.now() / 1000) + 30 * 86400]),
      ),
    );

  const contribute = () =>
    ctx.busy('rgive', async () => {
      const r = selected();
      const amt = units(R.give);
      if (!r) return;
      if (!amt) return ctx.toast(t('Enter an amount.'), 'err');
      const tt = ctx.toast(ctx.encryptingMsg(t('your contribution')), '', 0);
      let enc;
      try {
        const fhe = await getFhevm(ctx.dep()!);
        enc = await fhe.encryptValues({
          values: [{ type: 'euint64', value: amt }],
          contractAddress: r.address,
          userAddress: ctx.account()!,
        });
      } catch (e) {
        return ctx.toast(t('Encryption failed: {e}', { e: esc(ctx.errMsg(e)) }), 'err', 10000);
      } finally {
        tt.remove();
      }
      const ok = await ctx.send(t('Send sealed contribution'), () =>
        ctx.write('contribute', r.address, GhostRaiseAbi, [enc.encryptedValues[0], enc.inputProof]),
      );
      if (ok) {
        R.give = '';
        ctx.toast(
          t('Contribution sealed. Only you can see its size. Anything above the wallet cap comes straight back.'),
        );
      }
    });

  /** Close, finalize and launch, whichever steps are left. Anyone can run them. */
  const advance = () =>
    ctx.busy('radvance', async () => {
      let r = selected();
      if (!r) return;
      if (r.state === 0 && !(await ctx.send(t('Close raise'), () => ctx.write('close', r!.address, GhostRaiseAbi, []))))
        return;
      r = await readRaise(r.address);
      if (r.state === 1) {
        const proof = await publicProof(r.raised, t('the total raised'));
        if (!proof) return;
        const ok = await ctx.send(t('Finalize raise'), () =>
          ctx.write('finalize', r!.address, GhostRaiseAbi, [proof.abiEncodedCleartexts, proof.decryptionProof]),
        );
        if (!ok) return;
        r = await readRaise(r.address);
      }
      if (r.state === 2) {
        if (!(await rd<boolean>(r.address, GhostRaiseAbi, 'flapReady'))) {
          const ok = await ctx.send(t('Open the sealed Ghost Swap market'), () =>
            ctx.write('launchOnGhostSwap', r!.address, GhostRaiseAbi, []),
          );
          if (ok) ctx.toast(t('Launched on Ghost Swap. The whole raise is now the pool’s liquidity.'));
          return;
        }
        const w = await rd<{ ok: Hex }>(gw(), GhostBNBAbi, 'getWithdrawal', [r.withdrawId]);
        const proof = await publicProof(w.ok, t('the pool funds'));
        if (!proof) return;
        const ok = await ctx.send(t('Launch on Flap'), () =>
          ctx.write('launch', r!.address, GhostRaiseAbi, [proof.abiEncodedCleartexts, proof.decryptionProof]),
        );
        if (ok) ctx.toast(t('Launched on Flap. The whole raise is now the pool’s liquidity.'));
      }
    });

  /** The fallback when Flap refused the launch for a whole LAUNCH_WINDOW. */
  const ghostSwap = () =>
    ctx.busy('rghost', async () => {
      const ok = await ctx.send(t('Open the sealed Ghost Swap market'), () =>
        ctx.write('launchOnGhostSwap', R.sel!, GhostRaiseAbi, []),
      );
      if (ok) ctx.toast(t('Launched on Ghost Swap. The whole raise is now the pool’s liquidity.'));
    });

  const refund = () =>
    ctx.busy('rrefund', async () => {
      const ok = await ctx.send(t('Claim refund'), () => ctx.write('refund', R.sel!, GhostRaiseAbi, [ctx.account()!]));
      if (ok) ctx.toast(t('Refund sent to your encrypted gwBNB balance.'));
    });

  const claim = () =>
    ctx.busy('rclaim', async () => {
      const r = selected();
      if (!r) return;
      if (r.onGhostSwap) {
        const ok = await ctx.send(t('Claim your {sym}', { sym: esc(r.symbol) }), () =>
          ctx.write('claimSealed', r.address, GhostRaiseAbi, [ctx.account()!]),
        );
        if (ok) ctx.toast(t('Tokens sent to your wallet, encrypted. Only you can see how many.'));
        return;
      }
      if (!R.pendingClaim) {
        if (!R.allocationSet) {
          const ok = await ctx.send(t('Compute your encrypted share'), () =>
            ctx.write('revealAllocationTo', r.address, GhostRaiseAbi, [ctx.account()!]),
          );
          if (!ok) return;
          await refresh();
        }
        const left = await decryptMine(r.address, R.allocation!);
        if (left === undefined) return;
        if (left === 0n) return ctx.toast(t('Nothing left to claim.'));
        const ok = await ctx.send(t('Request {n} {sym}', { n: fmt(left, 2), sym: esc(r.symbol) }), () =>
          ctx.write('requestClaim', r.address, GhostRaiseAbi, [left]),
        );
        if (!ok) return;
        await refresh();
      }
      const p = R.pendingClaim;
      if (!p) return;
      const c = await rd<{ ok: Hex }>(r.address, GhostRaiseAbi, 'getClaim', [p.id]);
      const proof = await publicProof(c.ok, t('the claim check'));
      if (!proof) return;
      const [ok] = decodeAbiParameters([{ type: 'bool' }], proof.abiEncodedCleartexts);
      const sent = await ctx.send(t('Receive {sym}', { sym: esc(r.symbol) }), () =>
        ctx.write('finishClaim', r.address, GhostRaiseAbi, [p.id, proof.abiEncodedCleartexts, proof.decryptionProof]),
      );
      if (sent)
        ctx.toast(
          ok
            ? t('Tokens sent to your wallet.')
            : t('That request was larger than what you have left, so nothing moved.'),
        );
    });

  const reveal = () =>
    ctx.busy('rreveal', async () => {
      const r = selected();
      if (R.wrapped) await decryptMine(gw(), R.wrapped);
      if (r && R.contribution) await decryptMine(r.address, R.contribution);
      if (r && R.allocationSet && R.allocation) await decryptMine(r.address, R.allocation);
      if (r?.onGhostSwap && R.tokenSealed) await decryptMine(r.token, R.tokenSealed);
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
  const secsLeft = (r: Raise) => Math.max(0, Number(r.endsAt) - ctx.chainTime());
  const pct = (bps: number) => `${bps / 100}%`;
  const bnb = (wei: bigint) => {
    const [i, f = ''] = formatEther(wei).split('.');
    const ff = f.slice(0, 4).replace(/0+$/, '');
    return ff ? `${i}.${ff}` : i;
  };

  function stamp(r: Raise): string {
    let text: string;
    let cls = '';
    if (r.state === 0) {
      if (secsLeft(r) > 0)
        return `<span class="stamp" data-ends="${String(r.endsAt)}">${t('Ends in {t}', { t: clock(secsLeft(r)) })}</span>`;
      text = t('Ready to close');
      cls = 'ok';
    } else if (r.state === 1) text = t('Decrypting total');
    else if (r.state === 2) {
      text = t('Ready to launch');
      cls = 'ok';
    } else if (r.state === 3) {
      text = r.onGhostSwap ? t('Live on Ghost Swap') : t('Live on Flap');
      cls = 'ok';
    } else {
      text = t('Refunding');
      cls = 'err';
    }
    return `<span class="stamp ${cls}">${text}</span>`;
  }

  function walletCard(): string {
    if (!ctx.account()) return '';
    const pend = R.pendingWithdraw;
    return `<section class="card" aria-label="${t('Your gwBNB')}">
      <h2>${t('Your gwBNB')} <span class="right muted">${t('confidential wrapped tBNB')}</span></h2>
      <div class="balances">
        <div class="b"><small>${t('tBNB (public)')}</small><b>${bnb(ctx.gas())}</b></div>
        <div class="b"><small>${t('gwBNB (encrypted)')}</small><b>${ctx.sealed(R.wrapped, 80)}</b></div>
      </div>
      <button class="btn ghost sm" style="margin-top:10px" data-ract="reveal" ${dis()}>${spin('rreveal')}${t('Show amounts')}</button>
      <div class="field" style="margin-top:14px"><label for="rwrap"><span>${t('Wrap tBNB')}</span><span class="muted">${t('public amount')}</span></label>
        <div class="row"><input id="rwrap" inputmode="decimal" autocomplete="off" placeholder="0.0" value="${esc(R.wrapIn)}" /><button class="btn sm" data-ract="wrap" ${dis()}>${spin('rwrap')}${t('Wrap')}</button></div></div>
      <div class="field"><label for="runwrap"><span>${t('Unwrap to tBNB')}</span><span class="muted">${t('public amount')}</span></label>
        <div class="row">${pend ? `<span class="muted">${t('{n} gwBNB waiting', { n: fmt(pend.amount) })}</span>` : `<input id="runwrap" inputmode="decimal" autocomplete="off" placeholder="0.0" value="${esc(R.unwrapIn)}" />`}<button class="btn sm" data-ract="unwrap" ${dis()}>${spin('runwrap')}${pend ? t('Finish unwrap') : t('Unwrap')}</button></div></div>
      <p class="hint">${t('Wrapping shows how much tBNB you put in, not which raise it goes to or how much you give. Wrap more than you plan to give, or wrap ahead of time.')}</p>
    </section>`;
  }

  function actionArea(r: Raise): string {
    const me = ctx.account();
    if (!me) return `<button class="btn big" data-act="connect">${t('Connect wallet')}</button>`;
    const left = secsLeft(r);
    if (r.state === 0 && left > 0) {
      if (!ctx.isLocal && ctx.loaded() && ctx.gas() === 0n)
        return `<div class="step-title">${t('You need a little test BNB for fees')}</div>${ctx.gasOptions()}`;
      if (isZero(R.wrapped)) return `<p class="hint">${t('First, wrap some tBNB into gwBNB below.')}</p>`;
      if (!R.operatorOk)
        return `<button class="btn big" data-ract="enable" ${dis()}>${spin('renable')}${t('Enable contributing')}</button>
          <p class="hint">${t('One-time per raise: lets it take the amount you encrypt.')}</p>`;
      return `<div class="field">
          <label for="rgive"><span>${t('Your sealed contribution (gwBNB)')}</span><span>${t('balance {b}', { b: ctx.sealed(R.wrapped, 56) })}</span></label>
          <div class="row"><input id="rgive" inputmode="decimal" autocomplete="off" placeholder="0.0" value="${esc(R.give)}" /><span class="token"><i></i>gwBNB</span></div>
        </div>
        <button class="btn big" data-ract="give" ${dis()}>${spin('rgive')}${t('Encrypt &amp; contribute')}</button>
        <p class="hint">${t('You can contribute more than once; your total counts up to the {cap} gwBNB wallet cap and anything above it is refunded at once. A contribution can’t be withdrawn while the raise is open.', { cap: fmt(r.walletCap) })}</p>`;
    }
    if (r.state <= 2) {
      const toFlap = r.state === 2 && R.flapReady;
      const label =
        r.state === 0
          ? t('Close &amp; finalize raise')
          : r.state === 1
            ? t('Finalize with decryption proof')
            : toFlap
              ? t('Launch on Flap')
              : t('Open the sealed Ghost Swap market');
      const until = r.fundedAt + LAUNCH_WINDOW;
      const canFallback = toFlap && BigInt(ctx.chainTime()) > until;
      const hint =
        r.state !== 2
          ? t('Anyone can do this after the deadline.')
          : toFlap
            ? t(
                'The launch unwraps exactly the total and hands it to Flap with {p} of the supply. If Flap refuses it for a day, anyone can open a sealed Ghost Swap market instead.',
                { p: pct(r.poolBps) },
              )
            : t(
                'The whole raise, still encrypted gwBNB, seeds a sealed-batch Ghost Swap pool with {p} of the supply, at the price Flap would have used.',
                { p: pct(r.poolBps) },
              );
      return `<button class="btn big" data-ract="advance" ${dis()}>${spin('radvance')}${label}</button>
        ${canFallback ? `<button class="btn ghost" style="margin-top:8px" data-ract="ghostswap" ${dis()}>${spin('rghost')}${t('Open the sealed Ghost Swap market')}</button>` : ''}
        <p class="hint">${hint}</p>`;
    }
    if (r.state === 3 && R.hasContributed && r.onGhostSwap) {
      if (R.sealedClaimed)
        return `<p class="hint">${t('Everything claimed. Your {sym} balance is encrypted; only you can see it.', { sym: esc(r.symbol) })}</p>`;
      return `<button class="btn big" data-ract="claim" ${dis()}>${spin('rclaim')}${t('Claim your {sym}', { sym: esc(r.symbol) })}</button>
        <p class="hint">${t('Your share is contribution × contributors’ supply ÷ total, computed while encrypted, and it arrives as an encrypted transfer. Nobody, not even the raise, learns how many tokens you got.')}</p>`;
    }
    if (r.state === 3 && R.hasContributed) {
      const pend = R.pendingClaim;
      if (!pend && R.allocation && R.allocationSet && ctx.revealed.get(R.allocation) === 0n)
        return `<p class="hint">${t('Everything claimed. The tokens are in your wallet and trade on Flap.')}</p>`;
      return `<button class="btn big" data-ract="claim" ${dis()}>${spin('rclaim')}${pend ? t('Finish claim of {n} {sym}', { n: fmt(pend.amount, 2), sym: esc(r.symbol) }) : t('Claim your {sym}', { sym: esc(r.symbol) })}</button>
        <p class="hint">${t('Your share is contribution × contributors’ supply ÷ total, computed while encrypted. Claiming pays a public amount, so you can take it in parts.')}</p>`;
    }
    if (r.state === 4 && R.hasContributed && !R.refunded)
      return `<button class="btn big" data-ract="refund" ${dis()}>${spin('rrefund')}${t('Claim your refund')}</button>`;
    if (r.state === 4 && R.hasContributed)
      return `<p class="hint">${t('Refund claimed. It is in your encrypted gwBNB balance.')}</p>`;
    return `<p class="hint">${t('This raise has ended. You did not contribute to it.')}</p>`;
  }

  function detailCard(): string {
    if (!factory())
      return `<section class="card"><h2>${t('Ghost Raise')}</h2><p class="empty">${t('Ghost Raise is not deployed on this network yet.')}</p></section>`;
    if (!R.loaded) return `<section class="card"><h2>${t('Raise')}</h2><p class="empty">${t('Loading…')}</p></section>`;
    const r = selected();
    if (!r)
      return `<section class="card" aria-label="${t('Raise')}"><h2>${t('No raises yet')}</h2><p class="empty">${t('Create the first one.')}</p></section>`;
    const total =
      r.state >= 2 && r.totalRaised > 0n
        ? `<b>${fmt(r.totalRaised)}</b>`
        : r.state === 4 && r.totalRaised === 0n
          ? '<b>—</b>'
          : `<b>${ctx.sealed(undefined, 70)}</b>`;
    const link = (a: Address) =>
      ctx.explorer
        ? `<a href="${ctx.explorer}/address/${a}" target="_blank" rel="noopener">${ctx.short(a)}</a>`
        : ctx.short(a);
    const flap =
      r.state !== 3
        ? ''
        : r.onGhostSwap
          ? `<p class="hint mono">${t('Token')} ${link(r.token)} · ${t('Ghost Swap pool')} ${link(r.pool)}${R.tokenSealed && !isZero(R.tokenSealed) ? ` · ${t('you hold {n}', { n: ctx.sealed(R.tokenSealed, 56) })}` : ''}</p>`
          : `<p class="hint mono">${t('Token')} ${ctx.isLocal ? ctx.short(r.token) : `<a href="https://flap.sh/bnb-testnet/${r.token}" target="_blank" rel="noopener">${ctx.short(r.token)} on Flap</a>`}${R.tokenBal ? ` · ${t('you hold {n}', { n: fmt(R.tokenBal / TOKEN_UNIT, 2) })}` : ''}</p>`;
    const mine =
      ctx.account() && R.hasContributed
        ? `<div class="balances" style="margin-top:14px">
            <div class="b"><small>${t('Your contribution')}</small><b>${ctx.sealed(R.contribution, 80)}</b></div>
            ${r.state === 3 && R.allocationSet && !r.onGhostSwap ? `<div class="b"><small>${t('{sym} left to claim', { sym: esc(r.symbol) })}</small><b>${ctx.sealed(R.allocation, 80)}</b></div>` : ''}
          </div>`
        : '';
    return `<section class="card" aria-label="${t('Raise')}" aria-live="polite">
      <h2>${esc(r.name)} <span class="muted mono">$${esc(r.symbol)}</span> <span class="right">${stamp(r)}</span></h2>
      <div class="kv kv3">
        <div><small>${t('Soft cap')}</small><b>${fmt(r.softCap)}</b></div>
        <div><small>${t('Wallet cap')}</small><b>${fmt(r.walletCap)}</b></div>
        <div><small>${t('Contributors')}</small><b>${r.contributors} <span class="muted">/ ${t('min {n}', { n: MIN_CONTRIBUTORS })}</span></b></div>
        <div><small>${t('Total raised (tBNB)')}</small>${total}</div>
        <div><small>${t('Supply in the pool')}</small><b>${pct(r.poolBps)}</b></div>
        <div><small>${t('To contributors')}</small><b>${pct(10000 - r.poolBps - r.creatorBps)}</b></div>
      </div>
      ${mine}
      ${flap}
      <div style="margin-top:16px">${actionArea(r)}</div>
    </section>`;
  }

  function listCard(): string {
    if (!factory() || !R.raises.length) return '';
    const rows = R.raises
      .map(
        (
          r,
        ) => `<button class="launch-row ${r.address === R.sel ? 'on' : ''}" data-rsel="${r.address}" aria-pressed="${r.address === R.sel}">
          <span class="lr-name"><b>${esc(r.symbol)}</b><span class="muted">${esc(r.name)}</span></span>
          <span class="lr-meta muted">${r.contributors === 1 ? t('1 contributor') : t('{n} contributors', { n: r.contributors })}</span>
          ${stamp(r)}
        </button>`,
      )
      .join('');
    return `<section class="card"><h2>${t('Raises')} <span class="right muted">${t('newest first')}</span></h2><div class="launch-list">${rows}</div></section>`;
  }

  function chainCard(): string {
    const r = selected();
    if (!r) return '';
    const me = ctx.account();
    const rows = R.contributorList
      .map((b, i) => {
        const mine = !!me && b.toLowerCase() === me.toLowerCase();
        return `<tr class="${mine ? 'mine' : ''}"><td class="num">${i + 1}</td><td class="num">${ctx.short(b)}${mine ? ` <span class="muted">${t('(you)')}</span>` : ''}</td><td>${ctx.sealed(mine ? R.contribution : undefined, 64)}</td></tr>`;
      })
      .join('');
    return `<section class="card">
      <h2>${t('What the chain sees')} <span class="right muted">${ctx.short(r.address)}</span></h2>
      ${
        rows
          ? `<div style="overflow-x:auto"><table class="ledger"><thead><tr><th>#</th><th>${t('Contributor')}</th><th>${t('Amount')}</th></tr></thead><tbody>${rows}</tbody></table></div>`
          : `<p class="empty">${t('No contributions yet. Everyone will see that you contributed, never how much.')}</p>`
      }
      <p class="hint mono">${t('Raise')} ${ctx.explorer ? `<a href="${ctx.explorer}/address/${r.address}" target="_blank" rel="noopener">${ctx.short(r.address)}</a>` : ctx.short(r.address)} · ${t('Creator')} ${ctx.short(r.creator)}</p>
    </section>`;
  }

  function createCard(): string {
    if (!factory()) return '';
    const f = R.form;
    const field = (id: string, label: string, value: string, hint = '', mode = 'decimal') =>
      `<div class="field"><label for="${id}"><span>${label}</span><span class="muted">${hint}</span></label><div class="row"><input id="${id}" data-rform="${id.slice(2)}" inputmode="${mode}" autocomplete="off" value="${esc(value)}" /></div></div>`;
    const seg = (key: string, cur: number, opts: [number, string][]) =>
      opts.map(([v, l]) => `<button data-rseg="${key}:${v}" aria-pressed="${cur === v}">${l}</button>`).join('');
    const dur = seg(
      'mins',
      f.mins,
      DURATIONS.map((m) => [
        m,
        m < 60
          ? t('{n} min', { n: m })
          : m < 1440
            ? t('1 hour')
            : m === 1440
              ? t('1 day')
              : t('{d} days', { d: m / 1440 }),
      ]),
    );
    const action = !ctx.account()
      ? `<button class="btn big" data-act="connect">${t('Connect wallet')}</button>`
      : `<button class="btn big" data-ract="create" ${dis()}>${spin('rcreate')}${t('Create raise')}</button>`;
    return `<section class="card" id="rcreate" aria-label="${t('Create a raise')}">
      <h2>${t('Create a raise')}</h2>
      <div class="form-2">
        ${field('r-name', t('Token name'), f.name, t('up to 32'), 'text')}
        ${field('r-symbol', t('Symbol'), f.symbol, t('up to 10'), 'text')}
        ${field('r-soft', t('Soft cap (tBNB)'), f.soft)}
        ${field('r-cap', t('Wallet cap (tBNB)'), f.cap)}
      </div>
      ${field('r-meta', t('Flap metadata CID'), f.meta, t('optional'), 'text')}
      <div class="field"><label><span>${t('Supply in the pool')}</span></label><div class="seg">${seg('pool', f.pool, [
        [3000, '30%'],
        [5000, '50%'],
        [7000, '70%'],
      ])}</div></div>
      <div class="field"><label><span>${t('Supply to you')}</span><span class="muted">${t('public')}</span></label><div class="seg">${seg(
        'creator',
        f.creator,
        [
          [0, '0%'],
          [500, '5%'],
          [1000, '10%'],
        ],
      )}</div></div>
      <div class="field"><label><span>${t('Contributions stay open for')}</span></label><div class="seg">${dur}</div></div>
      ${action}
      <p class="hint">${
        R.flapOn
          ? t(
              'Creating goes through Flap’s Pool Launch Portal and costs its salt-lock fee plus gas. If the raise succeeds, all of it becomes the pool’s tBNB next to your chosen share of the supply; contributors get the rest of the supply. If Flap won’t launch it within a day (its pools have a minimum USD value), it opens a sealed Ghost Swap market instead.',
            )
          : t(
              'If the raise succeeds, all of it seeds a sealed Ghost Swap pool next to your chosen share of the supply, and contributors get the rest of the supply as encrypted balances. Only gas to create.',
            )
      }</p>
    </section>`;
  }

  function appView(): string {
    return `<div class="grid">
      <div class="stack">${detailCard()}${chainCard()}</div>
      <div class="stack">${walletCard()}${listCard()}${createCard()}</div>
    </div>`;
  }

  // ------------------------------------------------------------ events

  function bind(root: HTMLElement) {
    const acts: Record<string, () => unknown> = {
      create,
      wrap,
      unwrap,
      enable,
      give: contribute,
      advance,
      ghostswap: ghostSwap,
      refund,
      claim,
      reveal,
    };
    root
      .querySelectorAll<HTMLElement>('[data-ract]')
      .forEach((el) => el.addEventListener('click', () => void acts[el.dataset.ract!]?.()));
    root.querySelectorAll<HTMLElement>('[data-rsel]').forEach((el) =>
      el.addEventListener('click', () => {
        R.sel = el.dataset.rsel as Address;
        R.contribution = R.allocation = undefined;
        R.hasContributed = R.allocationSet = R.sealedClaimed = false;
        ctx.render();
        refresh()
          .then(ctx.render)
          .catch(() => {});
      }),
    );
    root.querySelectorAll<HTMLElement>('[data-rseg]').forEach((el) =>
      el.addEventListener('click', () => {
        const [k, v] = el.dataset.rseg!.split(':');
        R.form[k as 'mins' | 'pool' | 'creator'] = Number(v);
        ctx.render();
      }),
    );
    root.querySelectorAll<HTMLInputElement>('[data-rform]').forEach((el) =>
      el.addEventListener('input', () => {
        const k = el.dataset.rform as 'name' | 'symbol' | 'meta' | 'soft' | 'cap';
        R.form[k] = k === 'soft' || k === 'cap' ? el.value.replace(/[^0-9.]/g, '') : el.value;
      }),
    );
    for (const [id, key] of [
      ['rgive', 'give'],
      ['rwrap', 'wrapIn'],
      ['runwrap', 'unwrapIn'],
    ] as const) {
      const input = root.querySelector<HTMLInputElement>(`#${id}`);
      input?.addEventListener('input', () => (R[key] = input.value.replace(/[^0-9.]/g, '')));
    }
  }

  /** Called every second: keep countdowns live, and re-render once a raise can be closed. */
  function tick() {
    let crossed = false;
    document.querySelectorAll<HTMLElement>('.stamp[data-ends]').forEach((el) => {
      const left = Math.max(0, Number(el.dataset.ends || 0) - ctx.chainTime());
      if (left > 0) el.textContent = t('Ends in {t}', { t: clock(left) });
      else crossed = true;
    });
    if (crossed && !ctx.busyTag()) ctx.render();
  }

  function scrollToCreate() {
    document.getElementById('rcreate')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    document.getElementById('r-name')?.focus({ preventScroll: true });
  }

  return { refresh, appView, bind, tick, scrollToCreate };
}
