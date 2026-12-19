import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { network } from 'hardhat';
import { encodeAbiParameters, getAddress, type Hex, zeroAddress } from 'viem';

const U = 1_000_000n; // 6 decimals
const DURATION = 600n;
const SALE = 1_000_000n * U; // 1,000,000 tokens for sale
const CREATOR = 50_000n * U;
const SOFT_CAP = 1_000n * U;
const WALLET_CAP = 5_000n * U;
const POOL_BATCH_SECONDS = 60n;

void describe('Ghost Launch', async function () {
  const connection = await network.create();
  const { fhevm, viem, networkHelpers } = connection;
  const wallets = await viem.getWalletClients();
  const [creator, alice, bob, carol, dave] = wallets;

  async function deploy(softCap = SOFT_CAP, liquidityBps = 0) {
    const gusd = await viem.deployContract('GhostToken', ['Ghost USD', 'gUSD', 10_000n * U]);
    const factory = await viem.deployContract('GhostPoolFactory');
    const launchpad = await viem.deployContract('GhostLaunch', [gusd.address, factory.address, POOL_BATCH_SECONDS]);
    const until = BigInt(Math.floor(Date.now() / 1000)) + 365n * 86400n;
    for (const w of [alice, bob, carol, dave]) {
      const tw = await viem.getContractAt('GhostToken', gusd.address, { client: { wallet: w } });
      await tw.write.faucet();
      await tw.write.setOperator([launchpad.address, Number(until)]);
    }
    await launchpad.write.createLaunch(
      ['Ghost Pepe', 'GPEPE', SALE, CREATOR, softCap, WALLET_CAP, DURATION, liquidityBps],
      { account: creator.account },
    );
    const info = await launchpad.read.getLaunch([0n]);
    const meme = await viem.getContractAt('GhostToken', info.token);
    return { gusd, launchpad, meme };
  }

  type Readable = { address: Hex; read: { confidentialBalanceOf: (a: [Hex]) => Promise<Hex> } };
  async function balance(token: Readable, who: Hex) {
    const h = await token.read.confidentialBalanceOf([who]);
    return fhevm.helpers.decryptUint64({ euint64: h, contractAddress: token.address, userAddress: who });
  }

  async function bid(launchpad: { address: Hex }, w: (typeof wallets)[number], amount: bigint, id = 0n) {
    const enc = await fhevm.helpers.encryptUint64({
      value: amount,
      contractAddress: launchpad.address,
      userAddress: w.account.address,
    });
    const lp = await viem.getContractAt('GhostLaunch', launchpad.address, { client: { wallet: w } });
    return lp.write.bid([id, enc.externalEuint64, enc.inputProof]);
  }

  async function contribution(launchpad: Awaited<ReturnType<typeof deploy>>['launchpad'], who: Hex) {
    const h = await launchpad.read.contributionOf([0n, who]);
    return fhevm.helpers.decryptUint64({ euint64: h, contractAddress: launchpad.address, userAddress: who });
  }

  async function closeAndFinalize(launchpad: Awaited<ReturnType<typeof deploy>>['launchpad']) {
    await networkHelpers.time.increase(Number(DURATION));
    await launchpad.write.close([0n]);
    const l = await launchpad.read.getLaunch([0n]);
    const res = await fhevm.client.decryptPublicValuesWithSignatures({ encryptedValues: [l.raised] });
    await launchpad.write.finalize([
      0n,
      res.checkSignaturesArgs.abiEncodedCleartexts,
      res.checkSignaturesArgs.decryptionProof,
    ]);
    return launchpad.read.getLaunch([0n]);
  }

  void it('runs a sealed launch: one price for everyone, capped bids, exact encrypted allocations', async function () {
    const { gusd, launchpad, meme } = await deploy();

    await bid(launchpad, alice, 1_000n * U);
    await bid(launchpad, bob, 3_000n * U);
    await bid(launchpad, carol, 7_000n * U); // over the 5,000 cap: 2,000 comes straight back

    // Bids are encrypted: each bidder can read their own, and the running total is not decryptable yet.
    assert.equal(await contribution(launchpad, carol.account.address), WALLET_CAP);
    assert.equal(await balance(gusd, carol.account.address), 5_000n * U);
    const open = await launchpad.read.getLaunch([0n]);
    await assert.rejects(fhevm.client.decryptPublicValuesWithSignatures({ encryptedValues: [open.raised] }));
    // Nothing is minted while the launch is open.
    assert.equal(await meme.read.totalMinted(), 0n);

    const done = await closeAndFinalize(launchpad);
    const total = 9_000n * U;
    assert.equal(done.state, 2); // Succeeded
    assert.equal(done.totalRaised, total);
    assert.equal(await launchpad.read.priceOf([0n]), (total * U) / SALE); // 0.009 gUSD per token

    // The creator receives the raise and the creator supply.
    assert.equal(await balance(gusd, creator.account.address), total);
    assert.equal(await balance(meme, creator.account.address), CREATOR);

    const lp = await viem.getContractAt('GhostLaunch', launchpad.address, { client: { wallet: dave } });
    await lp.write.claimMany([0n, [alice.account.address, bob.account.address, carol.account.address]]);
    for (const [w, c] of [
      [alice, 1_000n * U],
      [bob, 3_000n * U],
      [carol, 5_000n * U],
    ] as const) {
      assert.equal(await balance(meme, w.account.address), (c * SALE) / total);
    }
    await assert.rejects(lp.write.claim([0n, alice.account.address]), /AlreadyClaimed/);
    await assert.rejects(lp.write.claim([0n, dave.account.address]), /NoBid/);
  });

  void it('adds up repeat bids from one wallet and applies the cap to the sum', async function () {
    const { gusd, launchpad } = await deploy();
    await bid(launchpad, alice, 3_000n * U);
    await bid(launchpad, alice, 4_000n * U);
    assert.equal(await contribution(launchpad, alice.account.address), WALLET_CAP);
    assert.equal(await balance(gusd, alice.account.address), 5_000n * U);
    assert.equal((await launchpad.read.getLaunch([0n])).bidders, 1);
  });

  void it('a bid larger than the balance counts as zero instead of reverting', async function () {
    const { gusd, launchpad } = await deploy();
    await bid(launchpad, dave, 99_999n * U);
    assert.equal(await contribution(launchpad, dave.account.address), 0n);
    assert.equal(await balance(gusd, dave.account.address), 10_000n * U);
  });

  void it('refunds everyone in full when the soft cap is missed', async function () {
    const { gusd, launchpad, meme } = await deploy(20_000n * U);
    await bid(launchpad, alice, 1_000n * U);
    await bid(launchpad, bob, 2_000n * U);
    await bid(launchpad, carol, 3_000n * U);
    const done = await closeAndFinalize(launchpad);
    assert.equal(done.state, 3); // Failed
    assert.equal(done.totalRaised, 6_000n * U);
    await launchpad.write.claimMany([0n, [alice.account.address, bob.account.address, carol.account.address]]);
    for (const w of [alice, bob, carol]) assert.equal(await balance(gusd, w.account.address), 10_000n * U);
    assert.equal(await meme.read.totalMinted(), 0n);
  });

  void it('fails without decrypting anything when fewer than three wallets bid', async function () {
    const { gusd, launchpad } = await deploy();
    await bid(launchpad, alice, 4_000n * U);
    await bid(launchpad, bob, 4_000n * U);
    await networkHelpers.time.increase(Number(DURATION));
    await launchpad.write.close([0n]);
    const l = await launchpad.read.getLaunch([0n]);
    assert.equal(l.state, 3);
    await assert.rejects(fhevm.client.decryptPublicValuesWithSignatures({ encryptedValues: [l.raised] }));
    await launchpad.write.claim([0n, alice.account.address]);
    assert.equal(await balance(gusd, alice.account.address), 10_000n * U);
  });

  void it('seeds a locked Ghost Swap pool at the launch price, and the token trades in sealed batches', async function () {
    const { gusd, launchpad, meme } = await deploy(SOFT_CAP, 2_000); // 20% of the raise goes to the pool
    await bid(launchpad, alice, 1_000n * U);
    await bid(launchpad, bob, 3_000n * U);
    await bid(launchpad, carol, 5_000n * U);
    const done = await closeAndFinalize(launchpad);
    const total = 9_000n * U;
    const toPool = (total * 2_000n) / 10_000n; // 1,800 gUSD
    const poolTokens = (SALE * toPool) / total; // 200,000 tokens: same price as the sale
    assert.equal(done.state, 2);
    assert.equal(done.liquidityBps, 2_000);

    // The creator gets the raise minus the pool's share; the pool holds exactly its seed.
    assert.equal(await balance(gusd, creator.account.address), total - toPool);
    const pool = await viem.getContractAt('GhostPool', done.pool);
    assert.equal(await pool.read.initialized(), true);
    assert.equal((await pool.read.token0()).toLowerCase(), meme.address.toLowerCase());
    assert.equal((await pool.read.token1()).toLowerCase(), gusd.address.toLowerCase());
    assert.equal(await pool.read.reserve0(), poolTokens);
    assert.equal(await pool.read.reserve1(), toPool);
    assert.equal(await pool.read.owner(), getAddress(launchpad.address));
    // Opening spot price == sale price (both in gUSD per token, 1e6 scale).
    assert.equal(await pool.read.spotPrice(), await launchpad.read.priceOf([0n]));
    assert.equal(await meme.read.totalMinted(), SALE + CREATOR + poolTokens);
    await assert.rejects(pool.write.initialize([1n, 1n]), /NotOwner/);

    // Bidders claim and trade the new token in the first batch: two sell tokens, one buys with gUSD.
    await launchpad.write.claimMany([0n, [alice.account.address, bob.account.address, carol.account.address]]);
    const until = BigInt(Math.floor(Date.now() / 1000)) + 365n * 86400n;
    for (const w of [alice, bob, carol]) {
      for (const tk of [meme, gusd]) {
        const tw = await viem.getContractAt('GhostToken', tk.address, { client: { wallet: w } });
        await tw.write.setOperator([pool.address, Number(until)]);
      }
    }
    const order = async (w: (typeof wallets)[number], a0: bigint, a1: bigint) => {
      const enc = await fhevm.client.encryptValues({
        values: [
          { type: 'euint64', value: a0 },
          { type: 'euint64', value: a1 },
        ],
        contractAddress: pool.address,
        userAddress: w.account.address,
      });
      const p = await viem.getContractAt('GhostPool', pool.address, { client: { wallet: w } });
      await p.write.placeOrder([enc.encryptedValues[0], enc.encryptedValues[1], enc.inputProof]);
    };
    await order(alice, 50_000n * U, 0n);
    await order(bob, 100_000n * U, 0n);
    await order(carol, 0n, 500n * U);
    await networkHelpers.time.increase(Number(POOL_BATCH_SECONDS));
    await pool.write.closeBatch();
    const b = await pool.read.getBatch([0n]);
    const res = await fhevm.client.decryptPublicValuesWithSignatures({ encryptedValues: [b.in0, b.in1] });
    await pool.write.settleBatch([
      0n,
      res.checkSignaturesArgs.abiEncodedCleartexts,
      res.checkSignaturesArgs.decryptionProof,
    ]);
    const settled = await pool.read.getBatch([0n]);
    assert.equal(settled.state, 2);
    assert.equal(settled.total0, 150_000n * U);
    assert.equal(settled.total1, 500n * U);
    // Net selling pushed the price below the sale price.
    assert.ok(settled.priceAfter < (await launchpad.read.priceOf([0n])));
  });

  void it('opens no pool when the creator chooses no liquidity', async function () {
    const { gusd, launchpad } = await deploy();
    await bid(launchpad, alice, 1_000n * U);
    await bid(launchpad, bob, 1_000n * U);
    await bid(launchpad, carol, 1_000n * U);
    const done = await closeAndFinalize(launchpad);
    assert.equal(done.state, 2);
    assert.equal(done.pool, zeroAddress);
    assert.equal(await balance(gusd, creator.account.address), 3_000n * U);
  });

  void it('enforces the deadline, the proof and the parameters', async function () {
    const { launchpad, meme } = await deploy();
    await assert.rejects(launchpad.write.close([0n]), /NotEnded/);
    await bid(launchpad, alice, 1_000n * U);
    await bid(launchpad, bob, 1_000n * U);
    await bid(launchpad, carol, 1_000n * U);
    await networkHelpers.time.increase(Number(DURATION));
    await assert.rejects(bid(launchpad, dave, 1_000n * U), /Ended/);
    await assert.rejects(launchpad.write.claim([0n, alice.account.address]), /WrongState/);

    await launchpad.write.close([0n]);
    const l = await launchpad.read.getLaunch([0n]);
    const res = await fhevm.client.decryptPublicValuesWithSignatures({ encryptedValues: [l.raised] });
    const forged = encodeAbiParameters([{ type: 'uint64' }], [1_000_000n * U]);
    await assert.rejects(launchpad.write.finalize([0n, forged, res.checkSignaturesArgs.decryptionProof]));

    // A launch token has no faucet.
    const mw = await viem.getContractAt('GhostToken', meme.address, { client: { wallet: alice } });
    await assert.rejects(mw.write.faucet(), /NoFaucet/);

    await assert.rejects(launchpad.write.createLaunch(['', 'X', SALE, 0n, 1n, 1n, DURATION, 0]), /BadParams/);
    await assert.rejects(launchpad.write.createLaunch(['A', 'X', SALE, 0n, 1n, 1n, 30n, 0]), /BadParams/);
    await assert.rejects(launchpad.write.createLaunch(['A', 'X', 0n, 0n, 1n, 1n, DURATION, 0]), /BadParams/);
    // At most half the raise can go to the pool.
    await assert.rejects(launchpad.write.createLaunch(['A', 'X', SALE, 0n, 1n, 1n, DURATION, 5_001]), /BadParams/);
  });
});
