import fhevmPlugin from '@fhevm/hardhat-plugin-v3';
import hardhatToolboxViemPlugin from '@nomicfoundation/hardhat-toolbox-viem';
import { configVariable, defineConfig } from 'hardhat/config';

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import ghostTasks from './tasks/index.js';

// Offline builds: if a native solc binary sits in .solc/, use it instead of downloading one.
const localSolc = fileURLToPath(new URL('./.solc/solc-0.8.27', import.meta.url));
const solcPath = existsSync(localSolc) ? { path: localSolc } : {};

export default defineConfig({
  plugins: [hardhatToolboxViemPlugin, fhevmPlugin, ghostTasks],
  solidity: {
    profiles: {
      default: {
        version: '0.8.27',
        ...solcPath,
        settings: {
          optimizer: {
            enabled: true,
            runs: 200,
          },
          evmVersion: 'cancun',
        },
      },
      production: {
        version: '0.8.27',
        ...solcPath,
        settings: {
          optimizer: {
            enabled: true,
            runs: 200,
          },
        },
      },
    },
  },
  networks: {
    hardhatMainnet: {
      type: 'edr-simulated',
      chainType: 'l1',
    },
    localhost: {
      type: 'http',
      chainType: 'l1',
      chainId: 31337,
      url: 'http://127.0.0.1:8545',
    },
    bscTestnet: {
      type: 'http',
      chainType: 'l1',
      chainId: 97,
      url: configVariable('BSC_TESTNET_RPC_URL'),
      // The node quotes ~1 wei, which validators may leave pending. 0.1 gwei confirms reliably.
      gasPrice: 100_000_000n,
      accounts: [configVariable('DEPLOYER_PRIVATE_KEY')],
    },
    sepolia: {
      type: 'http',
      chainType: 'l1',
      chainId: 11155111,
      url: configVariable('SEPOLIA_RPC_URL'),
      accounts: [configVariable('SEPOLIA_PRIVATE_KEY')],
    },
  },
  verify: {
    etherscan: {
      // Etherscan API v2 keys also cover BscScan (chain 97).
      apiKey: configVariable('ETHERSCAN_API_KEY'),
    },
  },
});
