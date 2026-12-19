// Ghost keeper: closes Ghost Swap batches and Ghost Launch launches on time, so nobody has to press
// "Close batch" or "Close & finalize launch" in a browser. Every call it makes is one that anyone may make;
// the keeper holds no special rights and can't change any result: the contracts check the KMS decryption
// proof before they accept a total.
//
// One pass (`tick`) does, for every pool (the main gBNB/gUSD pool plus each launch's pool):
//   1. settle any batch left in Closing (decrypt its two totals through the Zama network, submit the proof)
//   2. close the open batch if it is ready (enough orders and the minimum time passed), then settle it
// and, for the launchpad:
//   3. close every launch past its deadline, then finalize it with the decrypted total
//   4. pick up the Ghost Swap pool that a successful launch seeded, so step 1 and 2 cover it from then on
import type { Abi, Account, Address, Chain, Hex, PublicClient, WalletClient } from 'viem';

import { GhostLaunchAbi } from '../web/src/abi/GhostLaunch.ts';
import { GhostPoolAbi } from '../web/src/abi/GhostPool.ts';

/** The part of a Zama FHEVM client the keeper needs: public decryption with a KMS proof. */
export type PublicDecryptor = {
  decryptPublicValuesWithSignatures(p: { encryptedValues: readonly Hex[] }): Promise<{
    checkSignaturesArgs: { abiEncodedCleartexts: Hex; decryptionProof: Hex };
  }>;
};

export type KeeperOptions = {
  publicClient: PublicClient;
  wallet: WalletClient;
  account: Account;
  chain?: Chain;
  fhe: PublicDecryptor;
  /** Fixed gas price in wei. BSC Testnet nodes quote ~1 wei, which validators may leave pending. */
  gasPrice?: bigint;
  log?: (line: string) => void;
};

export type KeeperTargets = { pools: Address[]; launchpad?: Address };

// GhostPool.BatchState and GhostLaunch.State
const BATCH_CLOSING = 1;
const LAUNCH_OPEN = 0;
const LAUNCH_CLOSING = 1;
const LAUNCH_SUCCEEDED = 2;
const LAUNCH_FAILED = 3;
/** How many recent batches to re-check for a settlement that failed earlier (e.g. the relayer was slow). */
const SETTLE_LOOKBACK = 4n;
const ZERO = '0x0000000000000000000000000000000000000000';

export function createKeeper(o: KeeperOptions) {
  const log =
    o.log ??
    ((line: string) => {
      console.log(`[keeper ${new Date().toISOString()}] ${line}`);
    });
  const launchPools = new Set<Address>();
  const settledLaunches = new Set<bigint>(); // launches in a final state, never read again

  async function send(label: string, address: Address, abi: Abi, functionName: string, args: readonly unknown[]) {
    const hash = await o.wallet.writeContract({
      address,
      abi,
      functionName,
      args,
      account: o.account,
      chain: o.chain ?? o.wallet.chain ?? null,
      ...(o.gasPrice ? { gasPrice: o.gasPrice } : {}),
    });
    const receipt = await o.publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw new Error(`${label} reverted (${hash})`);
    log(`${label}: ${hash}`);
    return hash;
  }

  const read = <T>(address: Address, abi: Abi, functionName: string, args: readonly unknown[] = []) =>
    o.publicClient.readContract({ address, abi, functionName, args }) as Promise<T>;

  /** Runs one step and logs instead of throwing, so one stuck pool or launch never blocks the rest. */
  async function attempt(label: string, fn: () => Promise<unknown>): Promise<boolean> {
    try {
      await fn();
      return true;
    } catch (e) {
      log(`${label} failed, will retry next pass: ${errText(e)}`);
      return false;
    }
  }

  // ------------------------------------------------------------ pools

  async function settleBatch(pool: Address, id: bigint) {
    const b = await read<{ state: number; in0: Hex; in1: Hex }>(pool, GhostPoolAbi, 'getBatch', [id]);
    if (b.state !== BATCH_CLOSING) return;
    const res = await o.fhe.decryptPublicValuesWithSignatures({ encryptedValues: [b.in0, b.in1] });
    await send(`settle batch #${String(id)} of ${pool}`, pool, GhostPoolAbi, 'settleBatch', [
      id,
      res.checkSignaturesArgs.abiEncodedCleartexts,
      res.checkSignaturesArgs.decryptionProof,
    ]);
  }

  async function tendPool(pool: Address) {
    const current = await read<bigint>(pool, GhostPoolAbi, 'currentBatch');
    const from = current > SETTLE_LOOKBACK ? current - SETTLE_LOOKBACK : 0n;
    for (let id = from; id < current; id++) {
      await attempt(`settle batch #${String(id)} of ${pool}`, () => settleBatch(pool, id));
    }
    const [ready] = await read<readonly [boolean, number, bigint]>(pool, GhostPoolAbi, 'canClose');
    if (!ready) return;
    const closed = await attempt(`close batch #${String(current)} of ${pool}`, () =>
      send(`close batch #${String(current)} of ${pool}`, pool, GhostPoolAbi, 'closeBatch', []),
    );
    if (closed) await attempt(`settle batch #${String(current)} of ${pool}`, () => settleBatch(pool, current));
  }

  // ------------------------------------------------------------ launches

  type LaunchView = { state: number; endsAt: bigint; raised: Hex; pool: Address };

  async function finalize(launchpad: Address, id: bigint, raised: Hex) {
    const res = await o.fhe.decryptPublicValuesWithSignatures({ encryptedValues: [raised] });
    await send(`finalize launch #${String(id)}`, launchpad, GhostLaunchAbi, 'finalize', [
      id,
      res.checkSignaturesArgs.abiEncodedCleartexts,
      res.checkSignaturesArgs.decryptionProof,
    ]);
  }

  async function tendLaunch(launchpad: Address, id: bigint, now: bigint) {
    const get = () => read<LaunchView>(launchpad, GhostLaunchAbi, 'getLaunch', [id]);
    let l = await get();
    if (l.state === LAUNCH_OPEN && now >= l.endsAt) {
      await send(`close launch #${String(id)}`, launchpad, GhostLaunchAbi, 'close', [id]);
      l = await get();
    }
    if (l.state === LAUNCH_CLOSING) {
      await finalize(launchpad, id, l.raised);
      l = await get();
    }
    const state = l.state;
    if (state === LAUNCH_SUCCEEDED || state === LAUNCH_FAILED) {
      settledLaunches.add(id);
      if (l.pool !== ZERO && !launchPools.has(l.pool)) {
        launchPools.add(l.pool);
        log(`watching launch #${String(id)}'s Ghost Swap pool ${l.pool}`);
      }
    }
  }

  async function tendLaunchpad(launchpad: Address) {
    const count = await read<bigint>(launchpad, GhostLaunchAbi, 'launchCount');
    const now = (await o.publicClient.getBlock()).timestamp;
    for (let id = 0n; id < count; id++) {
      if (settledLaunches.has(id)) continue;
      await attempt(`launch #${String(id)}`, () => tendLaunch(launchpad, id, now));
    }
  }

  // ------------------------------------------------------------ one pass

  /** One pass over everything. Launches go first, so a pool seeded in this pass is tended in the same pass. */
  async function tick(t: KeeperTargets) {
    const { launchpad } = t;
    if (launchpad) await attempt('launchpad', () => tendLaunchpad(launchpad));
    for (const pool of new Set([...t.pools, ...launchPools])) await attempt(`pool ${pool}`, () => tendPool(pool));
  }

  return { tick, launchPools };
}

function errText(e: unknown): string {
  const err = e as { shortMessage?: string; message?: string };
  return (err.shortMessage ?? err.message ?? String(e)).split('\n')[0] ?? '';
}
