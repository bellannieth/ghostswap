// Adds (or replaces) Ghost Launch on an existing Ghost Swap deployment, with bids paid in its gUSD (token1).
// Also deploys the pool factory, so each successful launch opens a Ghost Swap pool with the same batch length.
// Reads and updates web/public/deployments/<chainId>.json; the swap contracts are not touched.
// A replaced launchpad keeps working on chain, but the website lists only the new one's launches.
//
//   npx hardhat run scripts/deploy-launch.ts --network bscTestnet
import { readFileSync, writeFileSync } from 'node:fs';

import { network } from 'hardhat';

const connection = await network.create();
const { viem } = connection;
const publicClient = await viem.getPublicClient();
const chainId = await publicClient.getChainId();
const file = `web/public/deployments/${String(chainId)}.json`;
const dep = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown> & {
  token1: `0x${string}`;
  batchSeconds: number;
};

const poolFactory = await viem.deployContract('GhostPoolFactory');
console.log('GhostPoolFactory', poolFactory.address);
const launchpad = await viem.deployContract('GhostLaunch', [dep.token1, poolFactory.address, BigInt(dep.batchSeconds)]);
console.log('GhostLaunch', launchpad.address, 'quote', dep.token1);

dep.launchpad = launchpad.address;
dep.poolFactory = poolFactory.address;
writeFileSync(file, JSON.stringify(dep, null, 2) + '\n');
console.log('Wrote', file);
