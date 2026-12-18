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
import { bscTestnet } from 'viem/chains';

export type Deployment = {
  chainId: number;
  pool: Address;
  token0: Address;
  token1: Address;
  startBlock: number;
  batchSeconds: number;
  fhevmChain?: unknown; // only for a local cleartext node
};

/** Which deployment the site uses. `?chain=31337` switches to a local Hardhat node for development. */
export const CHAIN_ID = Number(new URLSearchParams(location.search).get('chain') ?? '97');
export const IS_LOCAL = CHAIN_ID === 31337;

const localChain = defineChain({
  id: 31337,
  name: 'Hardhat',
  nativeCurrency: { name: 'ETH', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: ['http://127.0.0.1:8545'] } },
});

export const chain = IS_LOCAL ? localChain : bscTestnet;

const BSC_TESTNET_RPCS = [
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
        BSC_TESTNET_RPCS.map((u) => http(u, { timeout: 10_000, retryCount: 1 })),
        { rank: false },
      ),
  pollingInterval: IS_LOCAL ? 500 : 3_000,
});

export async function loadDeployment(): Promise<Deployment> {
  const res = await fetch(`${import.meta.env.BASE_URL}deployments/${CHAIN_ID}.json`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`Ghost Swap is not deployed on chain ${CHAIN_ID} yet.`);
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

export function injectedProvider(): EIP1193Provider | undefined {
  const w = window as unknown as { ethereum?: EIP1193Provider; binancew3w?: { ethereum?: EIP1193Provider } };
  return discovered[0]?.provider ?? w.binancew3w?.ethereum ?? w.ethereum;
}

export async function connectWallet(provider: EIP1193Provider): Promise<{ wallet: WalletClient; account: Address }> {
  const accounts = (await provider.request({ method: 'eth_requestAccounts' })) as Address[];
  if (!accounts?.length) throw new Error('The wallet did not share an account.');
  await ensureChain(provider);
  const wallet = createWalletClient({ account: accounts[0], chain, transport: custom(provider) });
  return { wallet, account: accounts[0] };
}

async function ensureChain(provider: EIP1193Provider) {
  const hexId = `0x${chain.id.toString(16)}` as Hex;
  const current = (await provider.request({ method: 'eth_chainId' })) as Hex;
  if (current?.toLowerCase() === hexId) return;
  try {
    await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: hexId }] });
  } catch (err) {
    const code = (err as { code?: number }).code;
    if (code !== 4902 && code !== -32603) throw err;
    await provider.request({
      method: 'wallet_addEthereumChain',
      params: [
        {
          chainId: hexId,
          chainName: 'BNB Smart Chain Testnet',
          nativeCurrency: { name: 'tBNB', symbol: 'tBNB', decimals: 18 },
          rpcUrls: BSC_TESTNET_RPCS,
          blockExplorerUrls: ['https://testnet.bscscan.com'],
        },
      ],
    });
  }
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
        transport: fallback(SEPOLIA_RPCS.map((u) => http(u, { timeout: 10_000, retryCount: 1 }))),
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
