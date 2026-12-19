// Adds Ghost Raise to an existing deployment: GhostBNB (confidential wrapped BNB) and the GhostRaiseFactory that
// Flap's Pool Launch Portal calls. Reads and updates web/public/deployments/<chainId>.json.
//
//   npx hardhat run scripts/deploy-raise.ts --network bscTestnet
//   npx hardhat run scripts/deploy-raise.ts --network localhost   (deploys a mock Portal and enables the factory)
//
// On BSC Testnet the factory only works once Flap enables it on the Portal (setLauncherFactoryMultiplier).
// Send Flap the factory address printed below.
import { readFileSync, writeFileSync } from 'node:fs';

import { network } from 'hardhat';
import { type Hex } from 'viem';

// Flap Pool Launch, from github.com/flaplaunchpad/flap-sh (contracts/pool-launch-example/test/ForkAddresses.sol).
const FLAP_PORTAL: Hex = '0x000042108465206185A077Edc3F3fd2b49060000';
const FLAP_TOKEN_IMPL: Hex = '0x7777c57ff7dc441c1715b2e36fa581c48B782222';
const FLAP_GUARDIAN: Record<number, Hex> = {
  56: '0x9e27098dcD8844bcc6287a557E0b4D09C86B8a4b',
  97: '0x00004d58290854c5E9880F4b5B1993c6Ad8b0000',
};

const connection = await network.create();
const { viem } = connection;
const publicClient = await viem.getPublicClient();
const [deployer] = await viem.getWalletClients();
const chainId = await publicClient.getChainId();
const file = `web/public/deployments/${String(chainId)}.json`;
const dep = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;

let portal = FLAP_PORTAL;
let guardian = FLAP_GUARDIAN[chainId] as Hex | undefined;
if (chainId === 31337) {
  const mock = await viem.deployContract('MockFlapPortal');
  portal = mock.address;
  guardian = deployer.account.address;
  console.log('MockFlapPortal', portal);
} else if (!guardian) throw new Error(`Flap Pool Launch has no Portal on chain ${String(chainId)}`);

const gwbnb = await viem.deployContract('GhostBNB');
console.log('GhostBNB', gwbnb.address);
const factory = await viem.deployContract('GhostRaiseFactory', [portal, guardian, gwbnb.address]);
console.log('GhostRaiseFactory', factory.address);

if (chainId === 31337) {
  const mock = await viem.getContractAt('MockFlapPortal', portal);
  await publicClient.waitForTransactionReceipt({
    hash: await mock.write.setLauncherFactoryMultiplier([factory.address, 10000, true]),
  });
  console.log('Enabled the factory on the mock Portal');
} else {
  console.log('Next: ask Flap to enable', factory.address, 'on the Pool Launch Portal', portal);
}

dep.gwbnb = gwbnb.address;
dep.raiseFactory = factory.address;
dep.flapPortal = portal;
dep.flapTokenImpl = FLAP_TOKEN_IMPL;
// The app lists Ghost Raise as live only when this is true. Set it by hand once Flap enables the factory.
dep.raiseEnabled = chainId === 31337;
writeFileSync(file, JSON.stringify(dep, null, 2) + '\n');
console.log('Wrote', file);
