// Deploys Ghost Swap (two confidential test tokens, the batch pool, the seed liquidity) and Ghost Launch
// (with the factory that opens a Ghost Swap pool for each successful launch).
// Writes the addresses the website needs to web/public/deployments/<chainId>.json.
//
//   npx hardhat run scripts/deploy.ts --network localhost
//   npx hardhat run scripts/deploy.ts --network bscTestnet
import { mkdirSync, writeFileSync } from 'node:fs';

import { network } from 'hardhat';

const U = 1_000_000n; // 6 decimals
const SEED_GBNB = 1_000n * U;
const SEED_GUSD = 600_000n * U; // opening price: 600 gUSD per gBNB
const BATCH_SECONDS = BigInt(process.env.BATCH_SECONDS ?? '60');

const connection = await network.create();
const { viem, fhevm } = connection;
const publicClient = await viem.getPublicClient();
const [deployer] = await viem.getWalletClients();
const chainId = await publicClient.getChainId();

console.log(`Deploying Ghost Swap to chain ${String(chainId)} from ${deployer.account.address}`);

const startBlock = await publicClient.getBlockNumber();
const gbnb = await viem.deployContract('GhostToken', ['Ghost BNB', 'gBNB', 10n * U]);
console.log('gBNB', gbnb.address);
const gusd = await viem.deployContract('GhostToken', ['Ghost USD', 'gUSD', 6_000n * U]);
console.log('gUSD', gusd.address);
const pool = await viem.deployContract('GhostPool', [
  gbnb.address,
  gusd.address,
  BATCH_SECONDS,
  deployer.account.address,
]);
console.log('GhostPool', pool.address);

for (const hash of [
  await gbnb.write.mint([pool.address, SEED_GBNB]),
  await gusd.write.mint([pool.address, SEED_GUSD]),
]) {
  await publicClient.waitForTransactionReceipt({ hash });
}
await publicClient.waitForTransactionReceipt({ hash: await pool.write.initialize([SEED_GBNB, SEED_GUSD]) });
console.log('Seeded and initialized. Spot price:', Number(await pool.read.spotPrice()) / 1e6, 'gUSD per gBNB');
// Each successful launch opens its own Ghost Swap pool through this factory, with the same batch length.
const poolFactory = await viem.deployContract('GhostPoolFactory');
console.log('GhostPoolFactory', poolFactory.address);
const launchpad = await viem.deployContract('GhostLaunch', [gusd.address, poolFactory.address, BATCH_SECONDS]);
console.log('GhostLaunch', launchpad.address);

const out: Record<string, unknown> = {
  chainId,
  pool: pool.address,
  token0: gbnb.address,
  token1: gusd.address,
  startBlock: Number(startBlock),
  batchSeconds: Number(BATCH_SECONDS),
  launchpad: launchpad.address,
  poolFactory: poolFactory.address,
};
// A local cleartext node has its own FHEVM contract addresses; the website needs them to build a client.
if (fhevm.isCleartext) out.fhevmChain = (fhevm.client as unknown as { chain: unknown }).chain;

mkdirSync('web/public/deployments', { recursive: true });
const file = `web/public/deployments/${String(chainId)}.json`;
writeFileSync(file, JSON.stringify(out, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v), 2) + '\n');
console.log('Wrote', file);
