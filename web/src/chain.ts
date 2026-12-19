// Network setup: chain definitions, RPC clients, the connected wallet, and the Zama FHEVM client.
import {
  type Address,
  type EIP1193Provider,
  type Hex,
  type PublicClient,
  type WalletClient,
  createPublicClient,
  createWalletClient,
  custom,
  defineChain,
  fallback,
  http,
} from 'viem';
import { type Chain, bsc, bscTestnet } from 'viem/chains';

import { t } from './i18n';
import { REQUEST_TIMEOUT, ROUTED } from './route';

export type Deployment = {
  chainId: number;
  pool: Address;
  token0: Address;
  token1: Address;
  startBlock: number;
  batchSeconds: number;
  launchpad?: Address; // Ghost Launch, bids paid in token1 (gUSD)
  gwbnb?: Address; // GhostBNB, confidential wrapped native BNB (Ghost Raise contributions)
  raiseFactory?: Address; // GhostRaiseFactory, a Flap Pool Launch Launcher factory
  /** True once Flap has enabled raiseFactory on its Portal. Until then nobody can create a raise. */
  raiseEnabled?: boolean;
  flapPortal?: Address; // Flap Pool Launch Portal (a mock on a local node)
  flapTokenImpl?: Address; // Flap tax token implementation; token addresses are its clones
  fhevmChain?: unknown; // only for a local cleartext node
};

/** Which deployment the site uses. `?chain=31337` switches to a local Hardhat node for development. */
/** tBNB to hold before a claim: a faucet claim costs about 0.00003 tBNB in fees, so this leaves room. */
export const MIN_GAS_WEI = 100_000_000_000_000n; // 0.0001 tBNB
export const MIN_GAS_TEXT = '0.0001';

export const CHAIN_ID = Number(new URLSearchParams(location.search).get('chain') ?? '97');
export const IS_LOCAL = CHAIN_ID === 31337;

const localChain = defineChain({
  id: 31337,
  name: 'Hardhat',
  nativeCurrency: { name: 'ETH', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: ['http://127.0.0.1:8545'] } },
});

export const chain = IS_LOCAL ? localChain : bscTestnet;

export const BSC_TESTNET_RPCS = [
  'https://bsc-testnet-rpc.publicnode.com',
  'https://data-seed-prebsc-1-s1.bnbchain.org:8545',
  'https://data-seed-prebsc-2-s1.bnbchain.org:8545',
];

const SEPOLIA_RPCS = ['https://ethereum-sepolia-rpc.publicnode.com', 'https://sepolia.drpc.org'];

export const publicClient: PublicClient = createPublicClient({
  chain,
  transport: IS_LOCAL
    ? http('http://127.0.0.1:8545')
    : fallback(
        // Through the mixnet each request is a slow round trip, so batch the calls made together.
        BSC_TESTNET_RPCS.map((u) => http(u, { timeout: REQUEST_TIMEOUT, retryCount: 1, batch: ROUTED })),
        { rank: false },
      ),
  pollingInterval: IS_LOCAL ? 500 : 3_000,
});

export async function loadDeployment(): Promise<Deployment> {
  const res = await fetch(`${import.meta.env.BASE_URL}deployments/${CHAIN_ID}.json`, { cache: 'no-store' });
  if (!res.ok) throw new Error(t('Ghost Swap is not deployed on chain {id} yet.', { id: CHAIN_ID }));
  return (await res.json()) as Deployment;
}

// ---------------------------------------------------------------- wallet

type Eip6963Detail = { info: { uuid: string; name: string; icon: string; rdns: string }; provider: EIP1193Provider };
const discovered: Eip6963Detail[] = [];
window.addEventListener('eip6963:announceProvider', (e) => {
  const d = (e as CustomEvent<Eip6963Detail>).detail;
  if (!discovered.some((x) => x.info.uuid === d.info.uuid)) discovered.push(d);
});
window.dispatchEvent(new Event('eip6963:requestProvider'));

export function walletProviders(): Eip6963Detail[] {
  return [...discovered];
}

type InjectedWindow = { ethereum?: EIP1193Provider; binancew3w?: { ethereum?: EIP1193Provider } };

export function injectedProvider(): EIP1193Provider | undefined {
  const w = window as unknown as InjectedWindow;
  return discovered[0]?.provider ?? w.binancew3w?.ethereum ?? w.ethereum;
}

/**
 * Wallet in-app browsers (Binance Wallet, MetaMask mobile, OKX) sometimes inject their provider
 * after the page has loaded, so wait briefly for it instead of reporting "no wallet" too early.
 */
export function findProvider(waitMs = 2500): Promise<EIP1193Provider | undefined> {
  const now = injectedProvider();
  if (now) return Promise.resolve(now);
  return new Promise((resolve) => {
    const done = () => {
      clearInterval(poll);
      clearTimeout(timer);
      window.removeEventListener('ethereum#initialized', done);
      resolve(injectedProvider());
    };
    const poll = setInterval(() => {
      window.dispatchEvent(new Event('eip6963:requestProvider'));
      if (injectedProvider()) done();
    }, 150);
    const timer = setTimeout(done, waitMs);
    window.addEventListener('ethereum#initialized', done, { once: true });
  });
}

/** BNB Smart Chain mainnet: Ghost Pay moves real tokens through AnomaPay there. */
export const bscMainnet = bsc;

/** What a wallet needs to add a network it doesn't know yet. */
const ADD_PARAMS: Record<number, { name: string; symbol: string; rpcs: string[]; explorer: string }> = {
  [bscTestnet.id]: {
    name: 'BNB Smart Chain Testnet',
    symbol: 'tBNB',
    rpcs: BSC_TESTNET_RPCS,
    explorer: 'https://testnet.bscscan.com',
  },
  [bsc.id]: {
    name: 'BNB Smart Chain',
    symbol: 'BNB',
    rpcs: ['https://bsc-dataseed.bnbchain.org', 'https://bsc-rpc.publicnode.com'],
    explorer: 'https://bscscan.com',
  },
};

export async function connectWallet(
  provider: EIP1193Provider,
  target: Chain = chain,
): Promise<{ wallet: WalletClient; account: Address }> {
  const accounts = (await provider.request({ method: 'eth_requestAccounts' })) as Address[];
  if (!accounts?.length) throw new Error(t('The wallet did not share an account.'));
  await ensureChain(provider, target);
  const wallet = createWalletClient({ account: accounts[0], chain, transport: custom(reauthorizing(provider)) });
  return { wallet, account: accounts[0] };
}

/** Requests that need the wallet's permission for this site, on the network the wallet is on. */
const SIGNING = new Set([
  'personal_sign',
  'eth_sign',
  'eth_signTypedData',
  'eth_signTypedData_v3',
  'eth_signTypedData_v4',
  'eth_sendTransaction',
]);

/**
 * Wallets that grant a site access per network (MetaMask's newer permissions, several extensions) answer 4100,
 * "not authorized", when the site signs on a network it was not connected on: Ghost Pay signs on BNB Chain while the
 * other modules connect on BSC Testnet. On 4100 this asks the wallet for permission again, which opens its connect
 * screen, then sends the same request once more. Nothing is sent unless the user approves in the wallet.
 */
function reauthorizing(provider: EIP1193Provider): EIP1193Provider {
  const request = (async (args: { method: string; params?: unknown }) => {
    try {
      return await provider.request(args as never);
    } catch (e) {
      if ((e as { code?: number }).code !== 4100 || !SIGNING.has(args.method)) throw e;
      try {
        await provider.request({ method: 'wallet_requestPermissions', params: [{ eth_accounts: {} }] } as never);
      } catch (p) {
        if ((p as { code?: number }).code === 4001) throw p; // the user said no
        await provider.request({ method: 'eth_requestAccounts' });
      }
      return provider.request(args as never);
    }
  }) as EIP1193Provider['request'];
  return {
    ...provider,
    on: provider.on?.bind(provider),
    removeListener: provider.removeListener?.bind(provider),
    request,
  };
}

const rejected = (e: unknown) => (e as { code?: number }).code === 4001;

/**
 * Before any signature or transaction: makes sure the wallet still authorizes this site for the account the page shows.
 * Wallets answer 4100 ("not authorized") when the page asks for an account they have since switched away from or
 * disconnected. Returns the wallet's current account when it differs, so the caller can reload with it.
 */
export async function authorizedAccount(provider: EIP1193Provider, account: Address): Promise<Address | undefined> {
  const has = (list?: readonly string[]) => list?.some((a) => a.toLowerCase() === account.toLowerCase());
  let accounts = (await provider.request({ method: 'eth_accounts' })) as Address[];
  if (has(accounts)) return;
  accounts = (await provider.request({ method: 'eth_requestAccounts' })) as Address[];
  if (has(accounts)) return;
  if (!accounts?.length) throw new Error(t('The wallet did not share an account.'));
  return accounts[0];
}

/**
 * Puts the wallet on the target network (BSC Testnet unless told otherwise). Wallets disagree on error codes for an unknown chain
 * (MetaMask: 4902, others: -32603, 4200 or none), so any failure other than the user saying
 * no falls through to adding the network, then switching again, then checking the result.
 */
export async function ensureChain(provider: EIP1193Provider, target: Chain = chain) {
  const hexId = `0x${target.id.toString(16)}` as Hex;
  // Some wallets return the chain id as a decimal string or number instead of hex.
  const onChain = async () => Number(await provider.request({ method: 'eth_chainId' })) === target.id;
  if (await onChain()) return;
  try {
    await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: hexId }] });
  } catch (err) {
    if (rejected(err)) throw err;
    const add = ADD_PARAMS[target.id];
    try {
      if (add)
        await provider.request({
          method: 'wallet_addEthereumChain',
          params: [
            {
              chainId: hexId,
              chainName: add.name,
              nativeCurrency: { name: add.symbol, symbol: add.symbol, decimals: 18 },
              rpcUrls: add.rpcs,
              blockExplorerUrls: [add.explorer],
            },
          ],
        });
      await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: hexId }] }).catch(() => {});
    } catch (err2) {
      if (rejected(err2)) throw err2;
    }
  }
  if (!(await onChain()))
    throw new Error(
      target.id === bsc.id
        ? t(
            'Your wallet could not switch to BNB Smart Chain. Switch the network to BNB Smart Chain (chain ID 56) in your wallet, then try again.',
          )
        : t(
            'Your wallet could not switch to BNB Smart Chain Testnet. Switch the network to BSC Testnet (chain ID 97) in your wallet, then connect again.',
          ),
    );
}

// ---------------------------------------------------------------- FHEVM

// The SDK is large (it ships the FHE WebAssembly), so it loads only when first needed.
type FhevmClient = {
  encryptValues(p: {
    values: { type: string; value: bigint | boolean }[];
    contractAddress: string;
    userAddress: string;
  }): Promise<{ encryptedValues: readonly unknown[]; inputProof: Hex }>;
  decryptPublicValuesWithSignatures(p: { encryptedValues: readonly Hex[] }): Promise<{
    clearValues: readonly { value: unknown }[];
    checkSignaturesArgs: { abiEncodedCleartexts: Hex; decryptionProof: Hex };
  }>;
  generateTransportKeyPair(): Promise<unknown>;
  serializeTransportKeyPair(p: { transportKeyPair: unknown }): Promise<unknown> | unknown;
  parseTransportKeyPair(p: unknown): Promise<unknown> | unknown;
  signDecryptionPermit(p: {
    contractAddresses: readonly string[];
    startTimestamp: number;
    durationSeconds: number;
    signerAddress: string;
    signer: WalletClient;
    transportKeyPair: unknown;
  }): Promise<unknown>;
  serializeSignedDecryptionPermit(p: { signedPermit: unknown }): Promise<unknown> | unknown;
  parseSignedDecryptionPermit(p: unknown): Promise<unknown> | unknown;
  decryptValues(p: {
    encryptedValues: readonly Hex[];
    contractAddress: string;
    transportKeyPair: unknown;
    signedPermit: unknown;
  }): Promise<readonly { value: unknown }[]>;
  ready?: Promise<unknown>;
};

let fhevmPromise: Promise<FhevmClient> | undefined;

export function getFhevm(dep: Deployment): Promise<FhevmClient> {
  fhevmPromise ??= (async () => {
    const sdk = await import('@fhevm/sdk/viem');
    if (!sdk.hasFhevmRuntimeConfig()) sdk.setFhevmRuntimeConfig({ singleThread: true });
    let client: FhevmClient;
    if (IS_LOCAL) {
      const [{ createFhevmCleartextClient }, { defineFhevmChain }] = await Promise.all([
        import('@fhevm/sdk/viem/cleartext'),
        import('@fhevm/sdk/chains'),
      ]);
      const fchain = defineFhevmChain(dep.fhevmChain as Parameters<typeof defineFhevmChain>[0]);
      client = createFhevmCleartextClient({ publicClient, chain: fchain }) as unknown as FhevmClient;
    } else {
      const [{ bscTestnet: fhevmBscTestnet, sepolia: fhevmSepolia }, { sepolia }] = await Promise.all([
        import('@fhevm/sdk/chains'),
        import('viem/chains'),
      ]);
      // Zama records the active FHE public key on Ethereum (Sepolia for testnet). The SDK checks the key the relayer
      // serves against that record before encrypting, so it needs a read-only Sepolia connection.
      const sepoliaClient = createPublicClient({
        chain: sepolia,
        transport: fallback(SEPOLIA_RPCS.map((u) => http(u, { timeout: REQUEST_TIMEOUT, retryCount: 1 }))),
      });
      client = sdk.createFhevmClient({
        publicClient,
        chain: fhevmBscTestnet,
        options: { keyVerification: { chain: fhevmSepolia, client: sepoliaClient } },
      } as Parameters<typeof sdk.createFhevmClient>[0]) as unknown as FhevmClient;
    }
    await client.ready;
    return client;
  })();
  fhevmPromise.catch(() => (fhevmPromise = undefined));
  return fhevmPromise;
}
