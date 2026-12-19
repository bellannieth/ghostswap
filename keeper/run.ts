// Runs the Ghost keeper against a deployment in web/public/deployments/<chainId>.json.
//
//   KEEPER_PRIVATE_KEY=0x... npm run keeper            # BSC Testnet, every 15 seconds, until stopped
//   KEEPER_PRIVATE_KEY=0x... npm run keeper -- --once  # one pass, e.g. from cron or a scheduled CI job
//
// Environment:
//   KEEPER_PRIVATE_KEY  required. Any funded account works: the keeper only pays gas (closing and settling are
//                       open to anyone). Use a fresh key that holds a little tBNB and nothing else.
//   CHAIN_ID            97 (BSC Testnet, default) or 31337 (local Hardhat node from `npm run chain`)
//   RPC_URL             override the RPC endpoint
//   KEEPER_INTERVAL     seconds between passes (default 15)
//   GAS_PRICE_GWEI      gas price (default 0.1 on BSC Testnet, the node's own quote elsewhere)
import { readFileSync } from 'node:fs';

import {
  type Address,
  type Chain,
  type Hex,
  createPublicClient,
  createWalletClient,
  defineChain,
  fallback,
  http,
  parseUnits,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { bscTestnet, sepolia } from 'viem/chains';

import { type PublicDecryptor, createKeeper } from './keeper.ts';

type Deployment = { chainId: number; pool: Address; launchpad?: Address; fhevmChain?: unknown };

const once = process.argv.includes('--once');
const chainId = Number(process.env.CHAIN_ID ?? '97');
const isLocal = chainId === 31337;
const intervalMs = Number(process.env.KEEPER_INTERVAL ?? '15') * 1000;
const key = process.env.KEEPER_PRIVATE_KEY as Hex | undefined;
if (!key) {
  console.error('Set KEEPER_PRIVATE_KEY to the key of an account that holds a little gas money.');
  process.exit(1);
}

const dep = JSON.parse(
  readFileSync(new URL(`../web/public/deployments/${String(chainId)}.json`, import.meta.url), 'utf8'),
) as Deployment;

const BSC_TESTNET_RPCS = [
  'https://bsc-testnet-rpc.publicnode.com',
  'https://data-seed-prebsc-1-s1.bnbchain.org:8545',
  'https://data-seed-prebsc-2-s1.bnbchain.org:8545',
];
const SEPOLIA_RPCS = ['https://ethereum-sepolia-rpc.publicnode.com', 'https://sepolia.drpc.org'];

const chain: Chain = isLocal
  ? defineChain({
      id: 31337,
      name: 'Hardhat',
      nativeCurrency: { name: 'ETH', symbol: 'ETH', decimals: 18 },
      rpcUrls: { default: { http: ['http://127.0.0.1:8545'] } },
    })
  : bscTestnet;
const rpcs = process.env.RPC_URL ? [process.env.RPC_URL] : isLocal ? ['http://127.0.0.1:8545'] : BSC_TESTNET_RPCS;
const transport = fallback(rpcs.map((u) => http(u, { timeout: 15_000, retryCount: 2 })));
const publicClient = createPublicClient({ chain, transport });
const account = privateKeyToAccount(key);
const wallet = createWalletClient({ account, chain, transport });

const gasPrice = process.env.GAS_PRICE_GWEI
  ? parseUnits(process.env.GAS_PRICE_GWEI, 9)
  : chainId === bscTestnet.id
    ? 100_000_000n
    : undefined;

async function makeFhe(): Promise<PublicDecryptor> {
  const sdk = await import('@fhevm/sdk/viem');
  if (!sdk.hasFhevmRuntimeConfig()) sdk.setFhevmRuntimeConfig({ singleThread: true });
  if (isLocal) {
    const [{ createFhevmCleartextClient }, { defineFhevmChain }] = await Promise.all([
      import('@fhevm/sdk/viem/cleartext'),
      import('@fhevm/sdk/chains'),
    ]);
    const fchain = defineFhevmChain(dep.fhevmChain as Parameters<typeof defineFhevmChain>[0]);
    return createFhevmCleartextClient({ publicClient, chain: fchain });
  }
  const { bscTestnet: fhevmBscTestnet, sepolia: fhevmSepolia } = await import('@fhevm/sdk/chains');
  // As in the website: the SDK checks the relayer's FHE key against Zama's record on Sepolia.
  const sepoliaClient = createPublicClient({
    chain: sepolia,
    transport: fallback(SEPOLIA_RPCS.map((u) => http(u, { timeout: 10_000, retryCount: 1 }))),
  });
  const client = sdk.createFhevmClient({
    publicClient,
    chain: fhevmBscTestnet,
    options: { keyVerification: { chain: fhevmSepolia, client: sepoliaClient } },
  }) as unknown as PublicDecryptor & { ready?: Promise<unknown> };
  await client.ready;
  return client;
}

const keeper = createKeeper({ publicClient, wallet, account, chain, fhe: await makeFhe(), gasPrice });
const targets = { pools: [dep.pool], launchpad: dep.launchpad };

console.log(
  `Ghost keeper on chain ${String(chainId)} as ${account.address}: pool ${dep.pool}` +
    (dep.launchpad ? `, launchpad ${dep.launchpad}` : '') +
    (once ? ' (one pass)' : `, every ${String(intervalMs / 1000)}s`),
);

// Stop cleanly between passes on Ctrl-C or a service manager's SIGTERM.
const stop = { requested: false };
process.on('SIGINT', () => (stop.requested = true));
process.on('SIGTERM', () => (stop.requested = true));

for (;;) {
  await keeper.tick(targets);
  if (once) break;
  const until = Date.now() + intervalMs;
  while (!stop.requested && Date.now() < until) await new Promise((r) => setTimeout(r, 250));
  if (stop.requested) break;
}
