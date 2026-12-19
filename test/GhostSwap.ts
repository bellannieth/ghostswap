import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { network } from 'hardhat';
import { type Hex } from 'viem';

const U = 1_000_000n; // 6 decimals
const FEE_BPS = 30n;
const BATCH_SECONDS = 60n;

// Mirror of GhostPool._amountOut and _settle, so tests check exact numbers.
function amountOut(amountIn: bigint, rIn: bigint, rOut: bigint): bigint {
  if (amountIn === 0n) return 0n;
  const inWithFee = amountIn * (10_000n - FEE_BPS);
  return (inWithFee * rOut) / (rIn * 10_000n + inWithFee);
}
function settle(a: bigint, c: bigint, r0: bigint, r1: bigint) {
  if (a * r1 >= c * r0) {
    const matched0 = (c * r0) / r1;
    const out1 = amountOut(a - matched0, r0, r1);
    return { num0: c + out1, den0: a || 1n, num1: matched0, den1: c || 1n, r0: r0 + a - matched0, r1: r1 - out1 };
  }
  const matched1 = (a * r1) / r0;
  const out0 = amountOut(c - matched1, r1, r0);
  return { num1: a + out0, den1: c || 1n, num0: matched1, den0: a || 1n, r0: r0 - out0, r1: r1 + c - matched1 };
}

void describe('Ghost Swap', async function () {
  const connection = await network.create();
  const { fhevm, viem, networkHelpers } = connection;
  const wallets = await viem.getWalletClients();
  const [deployer, alice, bob, carol, dave] = wallets;
  const publicClient = await viem.getPublicClient();

  const R0 = 1_000n * U; // 1,000 gBNB
  const R1 = 600_000n * U; // 600,000 gUSD  -> spot 600

  async function deploy() {
    const gbnb = await viem.deployContract('GhostToken', ['Ghost BNB', 'gBNB', 10n * U]);
    const gusd = await viem.deployContract('GhostToken', ['Ghost USD', 'gUSD', 10_000n * U]);
    const pool = await viem.deployContract('GhostPool', [
      gbnb.address,
      gusd.address,
      BATCH_SECONDS,
      deployer.account.address,
    ]);
    await gbnb.write.mint([pool.address, R0]);
    await gusd.write.mint([pool.address, R1]);
    await pool.write.initialize([R0, R1]);

    const until = BigInt(Math.floor(Date.now() / 1000)) + 365n * 86400n;
    for (const w of [alice, bob, carol, dave]) {
      for (const t of [gbnb, gusd]) {
        const tw = await viem.getContractAt('GhostToken', t.address, { client: { wallet: w } });
        await tw.write.faucet();
        await tw.write.setOperator([pool.address, Number(until)]);
      }
    }
    return { gbnb, gusd, pool };
  }

  async function balance(
    token: { address: Hex; read: { confidentialBalanceOf: (a: [Hex]) => Promise<Hex> } },
    who: Hex,
  ) {
    const h = await token.read.confidentialBalanceOf([who]);
    return fhevm.helpers.decryptUint64({ euint64: h, contractAddress: token.address, userAddress: who });
  }

  async function order(pool: { address: Hex }, w: (typeof wallets)[number], amount0: bigint, amount1: bigint) {
    const enc = await fhevm.client.encryptValues({
      values: [
        { type: 'euint64', value: amount0 },
        { type: 'euint64', value: amount1 },
      ],
      contractAddress: pool.address,
      userAddress: w.account.address,
    });
    const p = await viem.getContractAt('GhostPool', pool.address, { client: { wallet: w } });
    return p.write.placeOrder([enc.encryptedValues[0], enc.encryptedValues[1], enc.inputProof]);
  }

  async function ghost(
    pool: { address: Hex },
    w: (typeof wallets)[number],
    amount0: bigint,
    amount1: bigint,
    trigger: bigint,
    above: boolean,
  ) {
    const enc = await fhevm.client.encryptValues({
      values: [
        { type: 'euint64', value: amount0 },
        { type: 'euint64', value: amount1 },
        { type: 'euint64', value: trigger },
        { type: 'ebool', value: above },
      ],
      contractAddress: pool.address,
      userAddress: w.account.address,
    });
    const p = await viem.getContractAt('GhostPool', pool.address, { client: { wallet: w } });
    const block = await publicClient.getBlock();
    return p.write.placeGhost([
      enc.encryptedValues[0],
      enc.encryptedValues[1],
      enc.encryptedValues[2],
      enc.encryptedValues[3],
      enc.inputProof,
      block.timestamp + 6n * 86400n,
    ]);
  }

  async function closeAndSettle(pool: Awaited<ReturnType<typeof deploy>>['pool']) {
    await networkHelpers.time.increase(Number(BATCH_SECONDS));
    const id = await pool.read.currentBatch();
    await pool.write.closeBatch();
    const b = await pool.read.getBatch([id]);
    const res = await fhevm.client.decryptPublicValuesWithSignatures({ encryptedValues: [b.in0, b.in1] });
    await pool.write.settleBatch([
      id,
      res.checkSignaturesArgs.abiEncodedCleartexts,
      res.checkSignaturesArgs.decryptionProof,
    ]);
    return { id, batch: await pool.read.getBatch([id]) };
  }

  void it('faucet gives encrypted test tokens and enforces a cooldown', async function () {
    const { gusd } = await deploy();
    assert.equal(await balance(gusd, alice.account.address), 10_000n * U);
    const tw = await viem.getContractAt('GhostToken', gusd.address, { client: { wallet: alice } });
    await assert.rejects(tw.write.faucet(), /FaucetCooldown/);
  });

  void it('a transfer larger than the balance moves zero instead of reverting', async function () {
    const { gusd } = await deploy();
    const enc = await fhevm.helpers.encryptUint64({
      value: 99_999n * U,
      contractAddress: gusd.address,
      userAddress: alice.account.address,
    });
    const tw = await viem.getContractAt('GhostToken', gusd.address, { client: { wallet: alice } });
    await tw.write.confidentialTransfer([bob.account.address, enc.externalEuint64, enc.inputProof]);
    assert.equal(await balance(gusd, alice.account.address), 10_000n * U);
    assert.equal(await balance(gusd, bob.account.address), 10_000n * U);
  });

  void it('settles a sealed batch: matched flow at spot, net flow through reserves, exact payouts', async function () {
    const { gbnb, gusd, pool } = await deploy();

    await order(pool, alice, 5n * U, 0n); // alice sells 5 gBNB
    await order(pool, bob, 0n, 1_800n * U); // bob sells 1,800 gUSD
    await order(pool, carol, 2n * U, 0n); // carol sells 2 gBNB

    // Before close, the batch totals are not decryptable by anyone.
    const open = await pool.read.getBatch([0n]);
    await assert.rejects(fhevm.client.decryptPublicValuesWithSignatures({ encryptedValues: [open.in0] }));

    // Nobody can close early.
    await assert.rejects(pool.write.closeBatch(), /BatchNotReady/);

    const { batch } = await closeAndSettle(pool);
    const A = 7n * U;
    const C = 1_800n * U;
    assert.equal(batch.total0, A);
    assert.equal(batch.total1, C);
    const s = settle(A, C, R0, R1);
    assert.equal(await pool.read.reserve0(), s.r0);
    assert.equal(await pool.read.reserve1(), s.r1);

    await pool.write.claimMany([[0n, 1n, 2n]]);

    assert.equal(await balance(gusd, alice.account.address), 10_000n * U + (5n * U * s.num0) / s.den0);
    assert.equal(await balance(gbnb, alice.account.address), 5n * U);
    assert.equal(await balance(gbnb, bob.account.address), 10n * U + (C * s.num1) / s.den1);
    assert.equal(await balance(gusd, bob.account.address), 10_000n * U - C);
    assert.equal(await balance(gusd, carol.account.address), 10_000n * U + (2n * U * s.num0) / s.den0);

    // Bob's 1,800 gUSD was fully matched at spot (600): exactly 3 gBNB, no fee, no slippage.
    assert.equal((C * s.num1) / s.den1, 3n * U);

    await assert.rejects(pool.write.claim([0n]), /AlreadyDone/);
  });

  void it('pool balances always cover reserves after settlement', async function () {
    const { gbnb, gusd, pool } = await deploy();
    await order(pool, alice, 9n * U, 0n);
    await order(pool, bob, 0n, 9_000n * U);
    await order(pool, carol, 0n, 4_000n * U);
    await closeAndSettle(pool);
    await pool.write.claimMany([[0n, 1n, 2n]]);
    const pool0 = await fhevm.cleartextDb.readUint64({
      euint64: await gbnb.read.confidentialBalanceOf([pool.address]),
    });
    const pool1 = await fhevm.cleartextDb.readUint64({
      euint64: await gusd.read.confidentialBalanceOf([pool.address]),
    });
    const r0 = await pool.read.reserve0();
    const r1 = await pool.read.reserve1();
    assert.ok(pool0 >= r0, `gBNB ${String(pool0)} < reserve ${String(r0)}`);
    assert.ok(pool1 >= r1, `gUSD ${String(pool1)} < reserve ${String(r1)}`);
    assert.ok(pool0 - r0 < 10n && pool1 - r1 < 10n, 'only rounding dust remains');
  });

  void it('an order the trader cannot afford counts as zero', async function () {
    const { gbnb, pool } = await deploy();
    await order(pool, alice, 500n * U, 0n); // alice only has 10 gBNB
    await order(pool, bob, 1n * U, 0n);
    await order(pool, carol, 1n * U, 0n);
    const { batch } = await closeAndSettle(pool);
    assert.equal(batch.total0, 2n * U);
    assert.equal(await balance(gbnb, alice.account.address), 10n * U);
  });

  void it('rejects a settlement with forged totals', async function () {
    const { pool } = await deploy();
    await order(pool, alice, 1n * U, 0n);
    await order(pool, bob, 1n * U, 0n);
    await order(pool, carol, 1n * U, 0n);
    await networkHelpers.time.increase(Number(BATCH_SECONDS));
    await pool.write.closeBatch();
    const b = await pool.read.getBatch([0n]);
    const res = await fhevm.client.decryptPublicValuesWithSignatures({ encryptedValues: [b.in0, b.in1] });
    const forged = ('0x' + (999n * U).toString(16).padStart(64, '0') + '0'.repeat(64)) as Hex;
    await assert.rejects(pool.write.settleBatch([0n, forged, res.checkSignaturesArgs.decryptionProof]));
  });

  void it('cancelling an open order refunds it and lowers the order count', async function () {
    const { gbnb, pool } = await deploy();
    await order(pool, alice, 4n * U, 0n);
    assert.equal(await balance(gbnb, alice.account.address), 6n * U);
    const p = await viem.getContractAt('GhostPool', pool.address, { client: { wallet: alice } });
    await assert.rejects(pool.write.cancelOrder([0n]), /NotYourOrder/);
    await p.write.cancelOrder([0n]);
    assert.equal(await balance(gbnb, alice.account.address), 10n * U);
    const [, orders] = await pool.read.canClose();
    assert.equal(orders, 0);
  });

  void it('ghost stop-loss stays hidden, then fires once the price drops below its encrypted trigger', async function () {
    const { gbnb, gusd, pool } = await deploy();
    // Dave: sell 5 gBNB if the price falls to 590 or below. Spot is 600.
    await ghost(pool, dave, 5n * U, 0n, 590n * U, false);

    // Batch 0: small flow, price stays ~600, so the ghost must not fire.
    await order(pool, alice, 1n * U, 0n);
    await order(pool, bob, 0n, 600n * U);
    await order(pool, carol, 0n, 600n * U);
    const first = await closeAndSettle(pool);
    assert.equal(first.batch.total0, 1n * U, 'ghost added zero');
    assert.ok(first.batch.priceAfter > 590n * U);

    // Batch 1: heavy selling pushes the price under 590.
    const whale = deployer;
    await gbnb.write.mint([whale.account.address, 100n * U]);
    await gbnb.write.setOperator([pool.address, 2 ** 40]);
    await gusd.write.setOperator([pool.address, 2 ** 40]);
    await order(pool, whale, 20n * U, 0n);
    await order(pool, alice, 1n * U, 0n);
    await order(pool, bob, 1n * U, 0n);
    const second = await closeAndSettle(pool);
    assert.equal(second.batch.total0, 22n * U, 'ghost still did not fire: price was 600 at close');
    assert.ok(second.batch.priceAfter < 590n * U, `price after whale ${String(second.batch.priceAfter)}`);

    // Batch 2: the ghost fires at close because spot is now below 590.
    await order(pool, alice, 0n, 1n * U);
    await order(pool, bob, 0n, 1n * U);
    await order(pool, carol, 0n, 1n * U);
    const third = await closeAndSettle(pool);
    assert.equal(third.batch.total0, 5n * U, 'ghost fired and joined the batch');

    // Dave claims every order his ghost produced; only the firing one pays out.
    const n = await pool.read.orderCount();
    const daves: bigint[] = [];
    for (let i = 0n; i < n; i++) {
      const o = await pool.read.getOrder([i]);
      if (o.trader.toLowerCase() === dave.account.address.toLowerCase()) daves.push(i);
    }
    assert.equal(daves.length, 3);
    await pool.write.claimMany([daves]);
    const s = { num0: third.batch.num0, den0: third.batch.den0 };
    assert.equal(await balance(gusd, dave.account.address), 10_000n * U + (5n * U * s.num0) / s.den0);
    assert.equal(await balance(gbnb, dave.account.address), 5n * U);

    // Nothing is left in the ghost: cancelling refunds zero.
    const p = await viem.getContractAt('GhostPool', pool.address, { client: { wallet: dave } });
    await p.write.cancelGhost([1n]);
    assert.equal(await balance(gbnb, dave.account.address), 5n * U);
    assert.equal((await pool.read.liveGhosts()).length, 0);
  });

  void it('limits live ghosts per address and frees the slot on cancel or expiry', async function () {
    const { pool } = await deploy();
    await ghost(pool, dave, 1n * U, 0n, 500n * U, false);
    await ghost(pool, dave, 1n * U, 0n, 700n * U, true);
    await assert.rejects(ghost(pool, dave, 1n * U, 0n, 650n * U, true), /TooManyGhosts/);
    const p = await viem.getContractAt('GhostPool', pool.address, { client: { wallet: dave } });
    await p.write.cancelGhost([1n]);
    await ghost(pool, dave, 1n * U, 0n, 650n * U, true);
    assert.equal(await pool.read.liveGhostsOf([dave.account.address]), 2n);
    // After expiry, the next close drops both ghosts and frees the slots; funds wait for cancelGhost.
    await networkHelpers.time.increase(7 * 86400);
    await order(pool, alice, 1n * U, 0n);
    await order(pool, bob, 1n * U, 0n);
    await order(pool, carol, 1n * U, 0n);
    await closeAndSettle(pool);
    assert.equal(await pool.read.liveGhostsOf([dave.account.address]), 0n);
    assert.equal((await pool.read.liveGhosts()).length, 0);
    await p.write.cancelGhost([2n]);
    await assert.rejects(p.write.cancelGhost([2n]), /AlreadyDone/);
  });

  void it('a ghost that never fires refunds in full', async function () {
    const { gusd, pool } = await deploy();
    // Buy the dip: sell 3,000 gUSD (buy gBNB) if price <= 400. It never gets there.
    await ghost(pool, dave, 0n, 3_000n * U, 400n * U, false);
    assert.equal(await balance(gusd, dave.account.address), 7_000n * U);
    await order(pool, alice, 1n * U, 0n);
    await order(pool, bob, 1n * U, 0n);
    await order(pool, carol, 1n * U, 0n);
    await closeAndSettle(pool);
    const p = await viem.getContractAt('GhostPool', pool.address, { client: { wallet: dave } });
    await p.write.cancelGhost([1n]);
    assert.equal(await balance(gusd, dave.account.address), 10_000n * U);
  });

  void it('closes a batch with the maximum number of live ghosts within FHE limits', async function () {
    const { gbnb, gusd, pool } = await deploy();
    const extra = await viem.getWalletClients();
    const traders = extra.slice(5, 15);
    const until = 2 ** 40;
    for (const w of traders) {
      for (const t of [gbnb, gusd]) {
        const tw = await viem.getContractAt('GhostToken', t.address, { client: { wallet: w } });
        await tw.write.faucet();
        await tw.write.setOperator([pool.address, until]);
      }
    }
    for (const [i, w] of traders.entries()) await ghost(pool, w, 1n * U, 0n, BigInt(500 + i * 10) * U, i % 2 === 0);
    await assert.rejects(ghost(pool, alice, 1n * U, 0n, 1n, true), /TooManyGhosts/);
    assert.equal(await pool.read.liveGhostsOf([traders[0].account.address]), 1n);
    await order(pool, alice, 1n * U, 0n);
    await order(pool, bob, 1n * U, 0n);
    await order(pool, carol, 1n * U, 0n);
    await networkHelpers.time.increase(Number(BATCH_SECONDS));
    const gas = await pool.estimateGas.closeBatch();
    // Stay well under the 16,777,216 per-transaction gas cap.
    assert.ok(gas < 13_000_000n, `closeBatch gas ${String(gas)}`);
    const { batch } = await closeAndSettle(pool);
    assert.ok(batch.total0 >= 3n * U);
  });
});
