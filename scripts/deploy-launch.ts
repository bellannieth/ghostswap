// Adds Ghost Launch to an existing Ghost Swap deployment, with bids paid in its gUSD (token1).
// Reads and updates web/public/deployments/<chainId>.json; the swap contracts are not touched.
//
//   npx hardhat run scripts/deploy-launch.ts --network bscTestnet
import { readFileSync, writeFileSync } from 'node:fs';

import { network } from 'hardhat';

const connection = await network.create();
const { viem } = connection;
const publicClient = await viem.getPublicClient();
const chainId = await publicClient.getChainId();
const file = `web/public/deployments/${String(chainId)}.json`;
const dep = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown> & { token1: `0x${string}` };

const launchpad = await viem.deployContract('GhostLaunch', [dep.token1]);
console.log('GhostLaunch', launchpad.address, 'quote', dep.token1);

dep.launchpad = launchpad.address;
writeFileSync(file, JSON.stringify(dep, null, 2) + '\n');
console.log('Wrote', file);
