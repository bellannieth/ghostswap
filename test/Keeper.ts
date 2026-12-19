import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { network } from 'hardhat';
import type { Hex } from 'viem';

import { createKeeper } from '../keeper/keeper.ts';

const U = 1_000_000n;
const BATCH_SECONDS = 60n;
const DURATION = 600n;

void describe('Ghost keeper', async function () {
  const connection = await network.create();
  const { fhevm, viem, networkHelpers } = connection;
  const wallets = await viem.getWalletClients();
  const [deployer, alice, bob, carol, keeperWallet] = wallets;
  const publicClient = await viem.getPublicClient();
  const until = Number(BigInt(Math.floor(Date.now() / 1000)) + 365n * 86400n);

  async function setup() {
    const gbnb = await viem.deployContract('GhostToken', ['Ghost BNB', 'gBNB', 10n * U]);
    const gusd = await viem.deployContract('GhostToken', ['Ghost USD', 'gUSD', 10_000n * U]);
    const pool = await viem.deployContract('GhostPool', [
      gbnb.address,
      gusd.address,
      BATCH_SECONDS,
      deployer.account.address,
    ]);
    await gbnb.write.mint([pool.address, 1_000n * U]);
    await gusd.write.mint([pool.address, 600_000n * U]);
    await pool.write.initialize([1_000n * U, 600_000n * U]);
    const factory = await viem.deployContract('GhostPoolFactory');
    const launchpad = await viem.deployContract('GhostLaunch', [gusd.address, factory.address, BATCH_SECONDS]);
    for (const w of [alice, bob, carol]) {
      for (const tk of [gbnb, gusd]) {
        const tw = await viem.getContractAt('GhostToken', tk.address, { client: { wallet: w } });
        await tw.write.faucet();
        await tw.write.setOperator([pool.address, until]);
      }
      const tw = await viem.getContractAt('GhostToken', gusd.address, { client: { wallet: w } });
      await tw.write.setOperator([launchpad.address, until]);
    }
    const logs: string[] = [];
    const keeper = createKeeper({
      publicClient,
      wallet: keeperWallet,
      account: keeperWallet.account,
      fhe: fhevm.client,
      log: (l) => logs.push(l),
    });
    return { gbnb, gusd, pool, launchpad, keeper, logs };
  }

  async function order(pool: Hex, w: (typeof wallets)[number], a0: bigint, a1: bigint) {
    const enc = await fhevm.client.encryptValues({
      values: [
        { type: 'euint64', value: a0 },
        { type: 'euint64', value: a1 },
      ],
      contractAddress: pool,
      userAddress: w.account.address,
    });
    const p = await viem.getContractAt('GhostPool', pool, { client: { wallet: w } });
    await p.write.placeOrder([enc.encryptedValues[0], enc.encryptedValues[1], enc.inputProof]);
  }

  async function bid(launchpad: Hex, w: (typeof wallets)[number], amount: bigint) {
    const enc = await fhevm.helpers.encryptUint64({
      value: amount,
      contractAddress: launchpad,
      userAddress: w.account.address,
    });
    const lp = await viem.getContractAt('GhostLaunch', launchpad, { client: { wallet: w } });
    await lp.write.bid([0n, enc.externalEuint64, enc.inputProof]);
  }

  void it('closes and settles batches and launches on time, then tends each launch pool', async function () {
    const { pool, launchpad, keeper, logs } = await setup();
    const targets = { pools: [pool.address], launchpad: launchpad.address };

    // Nothing is due yet: a pass sends nothing.
    await keeper.tick(targets);
    assert.equal(logs.length, 0);

    await launchpad.write.createLaunch([
      'Ghost Pepe',
      'GPEPE',
      1_000_000n * U,
      0n,
      1_000n * U,
      5_000n * U,
      DURATION,
      2_000,
    ]);
    for (const w of [alice, bob, carol]) await bid(launchpad.address, w, 2_000n * U);
    await order(pool.address, alice, 1n * U, 0n);
    await order(pool.address, bob, 0n, 600n * U);
    await order(pool.address, carol, 2n * U, 0n);

    // Early: the batch has its orders but not its time, and the launch is still open.
    await keeper.tick(targets);
    assert.equal(await pool.read.currentBatch(), 0n);
    assert.equal((await launchpad.read.getLaunch([0n])).state, 0);

    await networkHelpers.time.increase(Number(DURATION));
    await keeper.tick(targets);

    assert.equal((await pool.read.getBatch([0n])).state, 2); // Settled
    assert.equal(await pool.read.currentBatch(), 1n);
    const l = await launchpad.read.getLaunch([0n]);
    assert.equal(l.state, 2); // Succeeded
    assert.equal(l.totalRaised, 6_000n * U);
    assert.deepEqual([...keeper.launchPools], [l.pool]);

    // The launch's own pool is now tended too.
    for (const w of [alice, bob, carol]) await launchpad.write.claim([0n, w.account.address]);
    const meme = await viem.getContractAt('GhostToken', l.token);
    for (const w of [alice, bob, carol]) {
      for (const tk of [meme.address, await launchpad.read.quote()]) {
        const tw = await viem.getContractAt('GhostToken', tk, { client: { wallet: w } });
        await tw.write.setOperator([l.pool, until]);
      }
    }
    await order(l.pool, alice, 10_000n * U, 0n);
    await order(l.pool, bob, 0n, 100n * U);
    await order(l.pool, carol, 5_000n * U, 0n);
    await networkHelpers.time.increase(Number(BATCH_SECONDS));
    await keeper.tick(targets);
    const launchPool = await viem.getContractAt('GhostPool', l.pool);
    assert.equal((await launchPool.read.getBatch([0n])).state, 2);
    assert.ok(logs.some((x) => x.startsWith('settle batch #0 of ' + l.pool)));
  });

  void it('fails a launch with too few bidders and retries a settlement the relayer could not serve yet', async function () {
    const { pool, launchpad, keeper, logs } = await setup();
    await launchpad.write.createLaunch(['Lonely', 'LONE', 1_000n * U, 0n, 1n, 5_000n * U, DURATION, 0]);
    await bid(launchpad.address, alice, 10n * U);
    await order(pool.address, alice, 1n * U, 0n);
    await order(pool.address, bob, 1n * U, 0n);
    await order(pool.address, carol, 0n, 100n * U);
    await networkHelpers.time.increase(Number(DURATION));

    // First pass: the decryption service is down, so batches close but cannot settle.
    const flaky = createKeeper({
      publicClient,
      wallet: keeperWallet,
      account: keeperWallet.account,
      fhe: { decryptPublicValuesWithSignatures: () => Promise.reject(new Error('relayer busy')) },
      log: (l) => logs.push(l),
    });
    await flaky.tick({ pools: [pool.address], launchpad: launchpad.address });
    assert.equal((await pool.read.getBatch([0n])).state, 1); // Closing
    assert.equal((await launchpad.read.getLaunch([0n])).state, 3); // Failed: too few bidders, nothing to decrypt
    assert.ok(logs.some((x) => x.includes('relayer busy')));

    // Next pass with a working relayer settles the batch left behind.
    await keeper.tick({ pools: [pool.address], launchpad: launchpad.address });
    assert.equal((await pool.read.getBatch([0n])).state, 2);
  });
});
