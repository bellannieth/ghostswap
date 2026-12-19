# Ghost Agent

**One app for private finance on BNB Chain.** Each module does one private thing well. The top menu lists the live ones:

| Module           | What it does                                                            | Built with  | Status                                                 |
| ---------------- | ----------------------------------------------------------------------- | ----------- | ------------------------------------------------------ |
| **Ghost Swap**   | Encrypted swaps in sealed batches, plus hidden stop-loss orders         | Zama FHE    | **Live on BSC Testnet**                                |
| **Ghost Launch** | Fair meme launches with sealed bids and one price for everyone          | Zama FHE    | **Live on BSC Testnet**                                |
| **Ghost Pay**    | Private payments: shield once, then pay without showing who or how much | AnomaPay    | **Live on BNB Chain**                                  |
| **Ghost Route**  | Sends every request the app makes to BNB Chain through a mixnet         | Nym         | **Live in the browser**                                |
| Ghost Raise      | Private fundraising: contributions stay hidden until the raise closes   | Zama + Flap | Deployed on BSC Testnet; waiting for Flap to enable it |

Ghost Swap and Ghost Launch run on BSC Testnet with test tokens. Ghost Pay runs on BNB Chain mainnet through AnomaPay
and moves real tokens, so start with a small amount. Modules marked Building are not simulated: they show how they will
work until the real flow ships.

**How it works, what stays private and the limits of each module: [WHITEPAPER.md](WHITEPAPER.md).**

**Ghost Launch on OpenFour (Four.meme's launch engine), planned integration path: [docs/openfour.md](docs/openfour.md).**

**Live demo: https://useghostagent.xyz** on **BSC Testnet**, with test tokens (gBNB, gUSD) from a built-in faucet.

- **Works in wallet apps**: open the link in the browser inside Binance Wallet, MetaMask or OKX Wallet and tap Connect.
  The site waits for late wallet injection and adds BSC Testnet to the wallet if it doesn't know it.
- **Ghost Route**: open Route in the top menu and pick Mixnet or Strict to send the app's RPC, Zama relayer and
  AnomaPay traffic through the Nym mixnet. The page lists every flow and runs a report: your IP address with and without
  the mixnet, and latency for three flows.
- **Seven languages**: English, 简体中文, 한국어, Español, 繁體中文, Tiếng Việt and 日本語, from the header menu.
  The browser's language is picked automatically, each dictionary loads only when chosen, and `npm run i18n:check`
  (run in CI) fails if any string is missing from any language.
- **Learn by doing**: the home page shows the same order list on a normal chain and on Ghost Agent, side by side.
  Every on-screen step reads real wallet state, never a simulation. Motion is off for visitors who ask for reduced
  motion.
- **HTML-in-Canvas**: in browsers that support `<canvas content="drawable">`, the home demo is drawn through a lens
  (a magnifier on the normal chain, an X-ray showing ciphertext in Ghost mode) and the intro's trade line shatters into
  sealed bars. The HTML stays real and interactive; other browsers get the plain page.

## Contracts

| Contract                                                   | Purpose                                                                                                                                            |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`GhostPool.sol`](contracts/GhostPool.sol)                 | Batches, ghost orders, KMS-verified settlement, constant-product reserves, claims                                                                  |
| [`GhostToken.sol`](contracts/GhostToken.sol)               | Confidential test token: encrypted balances, operators, faucet                                                                                     |
| [`GhostLaunch.sol`](contracts/GhostLaunch.sol)             | Sealed-bid launches: encrypted bids and caps, KMS-verified total, encrypted allocations, and a Ghost Swap pool seeded at the sale price on success |
| [`GhostPoolFactory.sol`](contracts/GhostPoolFactory.sol)   | Deploys the Ghost Swap pool for each successful launch (kept separate for the 24 KB size limit)                                                    |
| [`GhostBNB.sol`](contracts/GhostBNB.sol)                   | Confidential wrapped BNB: encrypted balances, proof-checked unwraps                                                                                |
| [`GhostRaise.sol`](contracts/GhostRaise.sol)               | Flap Pool Launch Launcher with sealed contributions; hands the whole raise to Flap as pool liquidity                                               |
| [`GhostRaiseFactory.sol`](contracts/GhostRaiseFactory.sol) | Flap Launcher factory that Flap's Portal calls to create each raise                                                                                |

Deployed addresses are in [`web/public/deployments/97.json`](web/public/deployments) and linked in the site footer.

## Run it locally

Requires Node.js 22.

```bash
npm ci
npm run compile
npm test
```

To try the full website against a local chain, use three terminals. The local node includes a cleartext Zama stack,
so encryption and decryption work offline.

```bash
npm run chain
```

```bash
npm run deploy:local
```

```bash
npm run dev
```

Then open `http://127.0.0.1:5173/?chain=31337` with a wallet pointed at `http://127.0.0.1:8545`.

## Keeper

Batches and launches close on time without anyone pressing a button if a keeper runs. Each pass it settles any batch
left half-done, closes every pool's batch once it has enough orders and time, closes and finalizes every launch past its
deadline, and starts tending each new launch's pool. Every call it makes is open to anyone, and the contracts check the
KMS decryption proof, so the keeper can't change a result; it only pays the gas.

```bash
KEEPER_PRIVATE_KEY=0x... npm run keeper            # BSC Testnet, a pass every 15 s until stopped
KEEPER_PRIVATE_KEY=0x... npm run keeper -- --once  # one pass, for cron
CHAIN_ID=31337 KEEPER_PRIVATE_KEY=0x... npm run keeper  # against `npm run chain`
```

Use a fresh key that holds a little tBNB and nothing else. Optional settings: `RPC_URL`, `KEEPER_INTERVAL` (seconds)
and `GAS_PRICE_GWEI`. The code is in [`keeper/`](keeper).

## Deploy to BSC Testnet

```bash
npx hardhat keystore set BSC_TESTNET_RPC_URL
```

```bash
npx hardhat keystore set DEPLOYER_PRIVATE_KEY
```

```bash
npm run deploy:bscTestnet
```

To add Ghost Launch (and the pool factory it uses) to an existing deployment without touching the swap contracts, or to
replace an older launchpad:

```bash
npm run deploy:launch:bscTestnet
```

To add Ghost Raise (GhostBNB and the Flap Launcher factory, pointed at Flap's Pool Launch Portal):

```bash
npm run deploy:raise:bscTestnet
```

Flap must then enable the printed factory address on its Portal before raises can launch. The site keeps Ghost Raise
marked as Building until the deployment file has `"raiseEnabled": true`, which you set by hand once Flap confirms. The
testnet factory is `0xbd509f8f21c7a3f0c3b563cd6d9936e4b68bd285` (GhostBNB `0x700f8c7c81e7b39a78260cecc2d9216f1837a6d0`). Locally, `npm run deploy:raise:local` (after
`npm run deploy:local`) deploys a mock Portal and enables the factory, so the whole flow works offline.

This writes `web/public/deployments/97.json`, which the website reads. Use a fresh wallet that holds only testnet
tBNB. Never use a wallet with real funds for deployment keys.

## Tests

`test/GhostSwap.ts` runs against Zama's cleartext FHEVM stack, which enforces the same HCU limits as the real network.
It covers:

- exact payout math against an independent model
- pool solvency after claims
- rejection of forged settlement proofs
- unaffordable orders counting as zero
- cancel and refund
- a stop-loss that stays hidden through two batches and fires in the third
- full refunds of ghosts that never fire
- per-address ghost limits and expiry
- the gas bound with every ghost slot in use

`test/GhostLaunch.ts` covers sealed bids, caps, refunds and allocations, and the Ghost Swap pool a launch seeds: its
reserves, its opening price (equal to the sale price), that nobody can re-seed it, and a first sealed batch trading the
new token. `test/Keeper.ts` runs the keeper against the same contracts, including a relayer outage it recovers from.

## Stack

Solidity 0.8.27 · `@fhevm/solidity` · Hardhat 3 + `@fhevm/hardhat-plugin-v3` · `@fhevm/sdk` (browser encryption,
user and public decryption) · `@anomaorg/anoma-app-sdk` (Ghost Pay) · viem · Vite.

## License

[MIT](LICENSE)
