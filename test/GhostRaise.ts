import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { network } from 'hardhat';
import { decodeAbiParameters, encodeAbiParameters, keccak256, parseEther, toHex, type Hex } from 'viem';

const UNIT = 10n ** 12n; // wei per GhostBNB unit (6 decimals)
const BNB = 1_000_000n; // units per BNB
const DURATION = 600n;
const TOTAL_SUPPLY = 1_000_000_000n * 10n ** 18n;
const TOKEN_UNIT = 10n ** 12n;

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

type Config = {
  name: string;
  symbol: string;
  meta: string;
  salt: Hex;
  softCap: bigint;
  walletCap: bigint;
  duration: bigint;
  poolBps: number;
  creatorBps: number;
};

void describe('Ghost Raise', async function () {
  const connection = await network.create();
  const { fhevm, viem, networkHelpers } = connection;
  const publicClient = await viem.getPublicClient();
  const wallets = await viem.getWalletClients();
  const [creator, alice, bob, carol, dave] = wallets;
  let saltNonce = 0;

  function config(over: Partial<Config> = {}): Config {
    return {
      name: 'Ghost Frog',
      symbol: 'GFROG',
      meta: 'bafkreig4y5nwb4izyilbbmiydumvkld446d4k7j4ohg3x3q2lfel3fo4yq',
      salt: keccak256(toHex(`salt-${String(++saltNonce)}`)),
      softCap: 5n * BNB,
      walletCap: 4n * BNB,
      duration: DURATION,
      poolBps: 5000,
      creatorBps: 500,
      ...over,
    };
  }

  async function deploy(over: Partial<Config> = {}) {
    const gbnb = await viem.deployContract('GhostBNB');
    const portal = await viem.deployContract('MockFlapPortal');
    const factory = await viem.deployContract('GhostRaiseFactory', [
      portal.address,
      dave.account.address,
      gbnb.address,
    ]);
    await portal.write.setLauncherFactoryMultiplier([factory.address, 10000, true]);
    const raise = await newRaise(portal, factory.address, config(over));
    for (const w of [alice, bob, carol, dave]) {
      const g = await viem.getContractAt('GhostBNB', gbnb.address, { client: { wallet: w } });
      await g.write.deposit({ value: parseEther('10') });
      await g.write.setOperator([raise.address, 2 ** 40]);
    }
    return { gbnb, portal, factory, raise };
  }

  async function newRaise(portal: { address: Hex }, factory: Hex, c: Config) {
    const p = await viem.getContractAt('MockFlapPortal', portal.address, { client: { wallet: creator } });
    const data = encodeAbiParameters(RAISE_CONFIG, [c]);
    const { result } = await publicClient.simulateContract({
      address: portal.address,
      abi: p.abi,
      functionName: 'newLauncher',
      args: [factory, data],
      value: parseEther('0.01'),
      account: creator.account,
    });
    await p.write.newLauncher([factory, data], { value: parseEther('0.01') });
    return viem.getContractAt('GhostRaise', result);
  }

  async function contribute(raise: { address: Hex }, w: (typeof wallets)[number], units: bigint) {
    const enc = await fhevm.helpers.encryptUint64({
      value: units,
      contractAddress: raise.address,
      userAddress: w.account.address,
    });
    const r = await viem.getContractAt('GhostRaise', raise.address, { client: { wallet: w } });
    return r.write.contribute([enc.externalEuint64, enc.inputProof]);
  }

  async function gbnbBalance(gbnb: { address: Hex }, who: Hex) {
    const g = await viem.getContractAt('GhostBNB', gbnb.address);
    const h = await g.read.confidentialBalanceOf([who]);
    return fhevm.helpers.decryptUint64({ euint64: h, contractAddress: gbnb.address, userAddress: who });
  }

  async function decryptPublic(handle: Hex) {
    const res = await fhevm.client.decryptPublicValuesWithSignatures({ encryptedValues: [handle] });
    return res.checkSignaturesArgs;
  }

  type Raise = Awaited<ReturnType<typeof deploy>>['raise'];

  async function closeAndFinalize(raise: Raise) {
    await networkHelpers.time.increase(Number(DURATION));
    await raise.write.close();
    const proof = await decryptPublic(await raise.read.raisedHandle());
    await raise.write.finalize([proof.abiEncodedCleartexts, proof.decryptionProof]);
  }

  async function launchProof(gbnb: { address: Hex }, raise: Raise) {
    const g = await viem.getContractAt('GhostBNB', gbnb.address);
    const w = await g.read.getWithdrawal([await raise.read.withdrawId()]);
    return decryptPublic(w.ok);
  }

  async function claimAll(raise: Raise, w: (typeof wallets)[number], amount?: bigint) {
    const r = await viem.getContractAt('GhostRaise', raise.address, { client: { wallet: w } });
    await r.write.revealAllocationTo([w.account.address]);
    const h = await r.read.allocationOf([w.account.address]);
    const alloc = await fhevm.helpers.decryptUint64({
      euint64: h,
      contractAddress: raise.address,
      userAddress: w.account.address,
    });
    const ask = amount ?? alloc;
    const hash = await r.write.requestClaim([ask]);
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    const events = await raise.getEvents.ClaimRequested({}, { blockHash: receipt.blockHash });
    const { id, okHandle } = events[0].args;
    assert.ok(id !== undefined && okHandle);
    const proof = await decryptPublic(okHandle);
    const [ok] = decodeAbiParameters([{ type: 'bool' }], proof.abiEncodedCleartexts);
    await r.write.finishClaim([id, proof.abiEncodedCleartexts, proof.decryptionProof]);
    return { alloc, ok };
  }

  void it('runs a sealed raise and hands the whole raise to Flap as pool liquidity', async function () {
    const { gbnb, portal, raise } = await deploy();
    assert.equal((await raise.read.creator()).toLowerCase(), creator.account.address.toLowerCase());

    await contribute(raise, alice, 1n * BNB);
    await contribute(raise, bob, 3n * BNB);
    await contribute(raise, carol, 7n * BNB); // over the 4 BNB cap: 3 BNB comes straight back

    // Each contributor can read their own amount; the running total is not decryptable while open.
    const carolC = await viem.getContractAt('GhostRaise', raise.address);
    const ch = await carolC.read.contributionOf([carol.account.address]);
    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: ch,
        contractAddress: raise.address,
        userAddress: carol.account.address,
      }),
      4n * BNB,
    );
    assert.equal(await gbnbBalance(gbnb, carol.account.address), 6n * BNB);
    await assert.rejects(decryptPublic(await raise.read.raisedHandle()));

    await closeAndFinalize(raise);
    const total = 8n * BNB;
    assert.equal(await raise.read.state(), 2); // Funded
    assert.equal(await raise.read.totalRaised(), total);

    const proof = await launchProof(gbnb, raise);
    const before = await publicClient.getBalance({ address: portal.address });
    await raise.write.launch([proof.abiEncodedCleartexts, proof.decryptionProof]);
    assert.equal(await raise.read.state(), 3); // Launched

    // Flap received exactly the raise as the pool's BNB side, and half the supply as its token side.
    const launch = await portal.read.launches([raise.address]);
    assert.equal(launch[1], total * UNIT);
    assert.equal(launch[2], TOTAL_SUPPLY / 2n);
    assert.equal(launch[3].toLowerCase(), creator.account.address.toLowerCase()); // creator extension names the real creator
    assert.equal((await publicClient.getBalance({ address: portal.address })) - before, total * UNIT);

    const token = await viem.getContractAt('MockFlapToken', await raise.read.token());
    assert.equal(await token.read.balanceOf([creator.account.address]), (TOTAL_SUPPLY * 500n) / 10000n);

    // Contributors take their encrypted share: contribution * reserve / total.
    const reserve = await raise.read.reserveUnits();
    for (const [w, c] of [
      [alice, 1n * BNB],
      [bob, 3n * BNB],
      [carol, 4n * BNB],
    ] as const) {
      const { alloc, ok } = await claimAll(raise, w);
      assert.equal(alloc, (c * reserve) / total);
      assert.equal(ok, true);
      assert.equal(await token.read.balanceOf([w.account.address]), alloc * TOKEN_UNIT);
    }

    // Asking for more than what is left pays nothing.
    const { ok } = await claimAll(raise, alice, 1n);
    assert.equal(ok, false);
    assert.equal(await token.read.balanceOf([alice.account.address]), ((1n * BNB * reserve) / total) * TOKEN_UNIT);
    await assert.rejects(raise.write.launch([proof.abiEncodedCleartexts, proof.decryptionProof]), /WrongState/);
  });

  void it('refunds everyone in encrypted GhostBNB when the soft cap is missed', async function () {
    const { gbnb, raise } = await deploy({ softCap: 20n * BNB });
    await contribute(raise, alice, 1n * BNB);
    await contribute(raise, bob, 2n * BNB);
    await contribute(raise, carol, 3n * BNB);
    await closeAndFinalize(raise);
    assert.equal(await raise.read.state(), 4); // Failed
    assert.equal(await raise.read.totalRaised(), 6n * BNB);
    await raise.write.refundMany([[alice.account.address, bob.account.address, carol.account.address]]);
    for (const w of [alice, bob, carol]) assert.equal(await gbnbBalance(gbnb, w.account.address), 10n * BNB);
    await assert.rejects(raise.write.refund([alice.account.address]), /AlreadyRefunded/);
  });

  void it('fails without decrypting anything when fewer than three wallets contribute', async function () {
    const { gbnb, raise } = await deploy();
    await contribute(raise, alice, 3n * BNB);
    await contribute(raise, bob, 3n * BNB);
    await networkHelpers.time.increase(Number(DURATION));
    await raise.write.close();
    assert.equal(await raise.read.state(), 4);
    await assert.rejects(decryptPublic(await raise.read.raisedHandle()));
    await raise.write.refund([alice.account.address]);
    assert.equal(await gbnbBalance(gbnb, alice.account.address), 10n * BNB);
  });

  void it('if Flap refuses the launch, the raise can be abandoned and refunded after the window', async function () {
    const { gbnb, portal, raise } = await deploy();
    await portal.write.setMinPoolQuote([parseEther('100')]); // stands in for Flap's USD creation floor
    await contribute(raise, alice, 2n * BNB);
    await contribute(raise, bob, 2n * BNB);
    await contribute(raise, carol, 2n * BNB);
    await closeAndFinalize(raise);
    const proof = await launchProof(gbnb, raise);
    await assert.rejects(
      raise.write.launch([proof.abiEncodedCleartexts, proof.decryptionProof]),
      /LaunchLiquidityTooLow/,
    );
    await assert.rejects(raise.write.abandon(), /WindowOpen/);

    await networkHelpers.time.increase(3 * 86400 + 1);
    await raise.write.abandon();
    assert.equal(await raise.read.state(), 4);
    await raise.write.refundMany([[alice.account.address, bob.account.address, carol.account.address]]);
    for (const w of [alice, bob, carol]) assert.equal(await gbnbBalance(gbnb, w.account.address), 10n * BNB);
    // The cancelled unwrap cannot be paid out afterwards.
    const g = await viem.getContractAt('GhostBNB', gbnb.address);
    await assert.rejects(
      g.write.finishWithdraw([await raise.read.withdrawId(), proof.abiEncodedCleartexts, proof.decryptionProof]),
      /AlreadyDone/,
    );
  });

  void it('GhostBNB wraps and unwraps BNB, paying only what the encrypted balance covers', async function () {
    const gbnb = await viem.deployContract('GhostBNB');
    const g = await viem.getContractAt('GhostBNB', gbnb.address, { client: { wallet: alice } });
    await g.write.deposit({ value: parseEther('2') });
    await assert.rejects(g.write.deposit({ value: 1n }), /BadAmount/);
    assert.equal(await gbnbBalance(gbnb, alice.account.address), 2n * BNB);

    async function unwrap(units: bigint) {
      const hash = await g.write.requestWithdraw([units]);
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      const [ev] = await gbnb.getEvents.WithdrawRequested({}, { blockHash: receipt.blockHash });
      const { id, okHandle } = ev.args;
      assert.ok(id !== undefined && okHandle);
      const proof = await decryptPublic(okHandle);
      const before = await publicClient.getBalance({ address: gbnb.address });
      await gbnb.write.finishWithdraw([id, proof.abiEncodedCleartexts, proof.decryptionProof]);
      return before - (await publicClient.getBalance({ address: gbnb.address }));
    }
    assert.equal(await unwrap(3n * BNB), 0n); // more than the balance: nothing moves
    assert.equal(await unwrap(BNB / 2n), parseEther('0.5'));
    assert.equal(await gbnbBalance(gbnb, alice.account.address), (3n * BNB) / 2n);
    assert.equal(await gbnb.read.totalSupply(), (3n * BNB) / 2n);
  });

  void it('only the Portal can create raises, and bad parameters are refused', async function () {
    const { portal, factory, raise } = await deploy();
    const f = await viem.getContractAt('GhostRaiseFactory', factory.address);
    await assert.rejects(
      f.write.newLauncher([creator.account.address, encodeAbiParameters(RAISE_CONFIG, [config()])]),
      /NotHub/,
    );
    await assert.rejects(f.read.upgradeVaultImplementation([alice.account.address]), /NotGuardian/);
    assert.equal(await f.read.factorySpecVersion(), 'lf-v1');
    assert.equal(await f.read.raiseCount(), 1n);
    // GhostRaise's creation code lives in the deployer, which must stay deployable on BNB Chain.
    const code = await publicClient.getCode({ address: await f.read.deployer() });
    assert.ok(code && (code.length - 2) / 2 <= 24576);
    assert.equal((await f.read.launcherDataSchema()).fields.length, 9);

    for (const bad of [
      { name: '' },
      { symbol: 'BAD"SYM' },
      { poolBps: 1000 },
      { creatorBps: 2000 },
      { duration: 30n },
    ]) {
      await assert.rejects(newRaise(portal, factory.address, config(bad)));
    }
    // A factory Flap has not enabled cannot create raises.
    await portal.write.setLauncherFactoryMultiplier([factory.address, 10000, false]);
    await assert.rejects(newRaise(portal, factory.address, config()), /LauncherFactoryNotEnabled/);

    // The description Flap shows is valid JSON with the v1 fields.
    const d = JSON.parse(await raise.read.description()) as Record<string, unknown>;
    assert.equal(d.v, 1);
    assert.equal(d.symbol, 'GFROG');
    assert.equal(d.targetRaise, (5n * BNB * UNIT).toString());
    assert.equal(d.poolTokenRatio, (5n * 10n ** 17n).toString());
  });
});
