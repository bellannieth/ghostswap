# Ghost Agent

**One app for private finance on BNB Chain.** Each module does one private thing well. The sidebar lists them all:

| Module           | What it does                                                          | Built with    | Status                  |
| ---------------- | --------------------------------------------------------------------- | ------------- | ----------------------- |
| **Ghost Swap**   | Encrypted swaps in sealed batches, plus hidden stop-loss orders       | Zama FHE      | **Live on BSC Testnet** |
| **Ghost Launch** | Fair meme launches with sealed bids and one price for everyone        | Zama FHE      | **Live on BSC Testnet** |
| Ghost Route      | Sends every request the app makes to BNB Chain through a mixnet       | Nym           | Building                |
| Ghost Raise      | Private fundraising: contributions stay hidden until the raise closes | Flap          | Building                |
| Ghost Pay        | Private payments: deposit once, then pay without linking the two      | Privacy Pools | Building                |

Everything runs on BSC Testnet with test tokens, so nobody needs real funds. Modules marked Building are not simulated:
they show how they will work until the real flow ships.

## Ghost Swap (live)

**Swap on BNB Chain without being seen.** Orders are encrypted in your browser with [Zama FHE](https://docs.zama.org/protocol)
and settle in sealed batches. Nobody can see which way you trade or how much, so there is nothing to sandwich and no
stop-loss to hunt.

- **Sealed swaps**: you submit two encrypted amounts, one per token, with one of them zero. The direction is hidden too.
- **Batch settlement**: orders add up under encryption. Only the two batch totals are ever decrypted, with a KMS proof the
  contract verifies. Opposite flow matches at spot price with no fee. Only the net leftover trades against the pool.
- **Ghost orders**: stop-loss and take-profit orders whose trigger price _and_ direction are encrypted. The contract
  checks them against the price at every batch close without decrypting them.
- **Private payouts**: each trader's share is computed under encryption and paid as an encrypted balance that only the
  trader can read.

**Live demo: https://ghostswap-beta.vercel.app** on **BSC Testnet**, with test tokens (gBNB, gUSD) from a built-in faucet.

- **Works in wallet apps**: open the link in the browser inside Binance Wallet, MetaMask or OKX Wallet and tap Connect.
  The site waits for late wallet injection and adds BSC Testnet to the wallet if it doesn't know it.
- **English and 中文**: switch in the header. Chinese is picked automatically for Chinese-language browsers, and
  `npm run i18n:check` (run in CI) fails if any string is missing a translation.

## Why this needs FHE

On a public chain, a swap is visible before it executes. Bots buy just before you and sell just after you (a
"sandwich"). Visible stop-losses get hunted. Commit-reveal schemes hide orders only until the reveal, and an off-chain
matcher means trusting an operator.

With FHE the contract itself adds up the encrypted orders, compares encrypted trigger prices with the spot price, and
computes each payout. It does all this without ever seeing an individual order. That is not possible with plain
smart contracts.

## How a batch works

```
 trader A ─ enc(5 gBNB, 0) ───┐
 trader B ─ enc(0, 1800 gUSD) ┼─► batch #N: Σ gBNB = enc(·), Σ gUSD = enc(·)   ← sealed, nobody can read
 trader C ─ enc(2 gBNB, 0) ───┤
 ghost  G ─ enc(fired ? x : 0)┘   (evaluated at close against spot, under encryption)
                                   │
                      closeBatch() │ makes ONLY the two totals publicly decryptable
                                   ▼
                 Zama KMS decrypts: Σ gBNB = 7, Σ gUSD = 1800   (+ signature proof)
                                   │
                settleBatch(proof) │ verifies the proof on-chain, then:
                                   ▼
   1,800 gUSD ⇄ 3 gBNB matched at spot (600), no fee
   4 gBNB net → constant-product pool (0.3% fee)
   payout ratios stored in plaintext; each claim computes amount × ratio under encryption
```

Everyone on the same side of a batch gets the same price. The side that caused the imbalance pays the pool fee and
the price impact. The matched side pays neither.

## What stays private, and what doesn't

| Visible to everyone                            | Hidden from everyone but the trader     |
| ---------------------------------------------- | --------------------------------------- |
| That an address placed an order in batch N     | Which token it sold                     |
| Batch totals, after the batch closes           | How much it sold                        |
| Pool reserves and the price after each batch   | Its payout and its token balances       |
| That a ghost order exists, and when it expires | The ghost's trigger price and direction |

### Threat model and limits

- **The n−1 problem.** Batch totals are public. If every other order in a batch belongs to one party, that party can
  subtract its own orders and learn the rest. `MIN_ORDERS = 3` raises the bar, but it cannot stop one person from
  controlling several addresses. Privacy grows with the number of independent traders in a batch.
- **Timing and participation are public.** The trader's address is the transaction sender, so who traded and when is
  visible. Ghost orders also add a (usually zero) order to every batch, which gives honest cover. The address of a
  ghost's owner is still visible.
- **Unaffordable orders become zero instead of reverting.** A revert would leak the balance. The token moves `0` and
  the order counts as zero.
- **Ghost triggers use the pre-batch spot price**, like a last-traded-price stop, not the batch's own clearing price.
- **Testnet scope.** There are no LP shares: liquidity is seeded once by the deployer. The tokens are a minimal
  confidential token with ERC-7984 naming and a public faucet. Neither is audited.

## Limits measured in tests

| What                                          | Number                                     |
| --------------------------------------------- | ------------------------------------------ |
| Gas per live ghost order evaluated at close   | ~0.92M                                     |
| `closeBatch` with the maximum 10 ghost orders | ~9.5M gas (under the 16.7M per-tx cap)     |
| Zama HCU per transaction                      | within the 20M limit at 14 ghosts          |
| Ghost order slots                             | 10 in total, 2 per address, 7 days maximum |

## Contracts

| Contract                                       | Purpose                                                                                 |
| ---------------------------------------------- | --------------------------------------------------------------------------------------- |
| [`GhostPool.sol`](contracts/GhostPool.sol)     | Batches, ghost orders, KMS-verified settlement, constant-product reserves, claims       |
| [`GhostToken.sol`](contracts/GhostToken.sol)   | Confidential test token: encrypted balances, operators, faucet                          |
| [`GhostLaunch.sol`](contracts/GhostLaunch.sol) | Sealed-bid launches: encrypted bids and caps, KMS-verified total, encrypted allocations |

Deployed addresses are in [`web/public/deployments/97.json`](web/public/deployments) and linked in the site footer.

## Who can decrypt what

| Encrypted value                     | Who can decrypt it                                                        |
| ----------------------------------- | ------------------------------------------------------------------------- |
| Your token balances                 | You (with a signed permit in your browser)                                |
| Your order amounts (both tokens)    | You. The pool can compute on them but never sees them.                    |
| Your ghost trigger price, direction | You                                                                       |
| A batch's two totals                | Everyone, but only after the batch is closed and can't take more orders   |
| Your payout                         | You. It is computed under encryption and lands in your encrypted balance. |

Decryption goes through the Zama KMS. Public decryptions come with a signature proof that `settleBatch` verifies
on-chain, so nobody, including whoever submits the settlement, can feed the pool a wrong total.

## Path to mainnet

What is production-shaped today:

- Settlement is permissionless and verified: anyone can close and settle a batch, and the KMS proof check makes a
  wrong result impossible.
- No admin powers in the pool. Its owner can only call `initialize`, once. (The test tokens have a minter, used once to seed the pool.)
- The pool talks to tokens through the ERC-7984 function names (`confidentialTransferFrom`, `confidentialTransfer`,
  `setOperator`), so it is designed to pair with standard confidential tokens such as OpenZeppelin's ERC-7984 and
  Zama's wrapped stablecoins. This has not been tested against them yet.

What a mainnet version still needs:

1. **LP shares.** Let anyone add and remove liquidity, priced from the public reserves.
2. **Real assets.** Replace the test tokens with wrapped confidential tokens (for example cUSDT, plus a wrapped BNB),
   and remove the faucet.
3. **A keeper.** A small bot that closes and settles batches on time so traders never have to.
4. **Anonymity-set policy.** Raise `MIN_ORDERS`, and consider requiring a minimum number of _distinct_ traders.
5. **An audit** of the FHE access-control rules and of the settlement rounding.

## Ghost Launch (live)

**Fair meme launches with sealed bids.** Anyone can create a launch: a new confidential token, a sale supply, a soft cap
and a per-wallet cap ([`contracts/GhostLaunch.sol`](contracts/GhostLaunch.sol)).

- **Sealed bids.** Bidders commit gUSD with amounts encrypted in the browser. Nobody, including the creator, sees how
  much anyone bid, so there is no whale to copy, no size to front-run and no reason to race for the first block.
- **Caps under encryption.** Each wallet's total is capped with `FHE.min`, and any excess is refunded in the same
  transaction. The refund is always sent, even when it is zero, so a capped bid looks like any other.
- **One public number.** After the deadline, only the total raised is decrypted, with a KMS proof the contract checks.
  Everyone pays the same price: total ÷ tokens for sale. Each bidder receives `bid × supply ÷ total` tokens as an
  encrypted balance, and the launch token is itself confidential, so holdings stay private after the launch.
- **Refunds.** Below the soft cap, or with fewer than 3 bidders, every bidder is refunded in full.

| Value                                   | Who can see it                                  |
| --------------------------------------- | ----------------------------------------------- |
| Each bid, each allocation, each holding | Only that wallet                                |
| Total raised and price                  | Everyone, after the launch closes, with a proof |
| Who bid, and how many wallets           | Everyone (transaction senders are public)       |

**Limits, stated plainly:** with exactly 3 bidders, two of them together can subtract their bids from the total and
learn the third. Wallet caps limit, but cannot stop, one person bidding from many addresses. Bids cannot be withdrawn.
**Next:** seed a Ghost Swap pool for each successful launch, so the token trades in sealed batches from day one.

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

To add Ghost Launch to an existing deployment without touching the swap contracts:

```bash
npm run deploy:launch:bscTestnet
```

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

## Stack

Solidity 0.8.27 · `@fhevm/solidity` · Hardhat 3 + `@fhevm/hardhat-plugin-v3` · `@fhevm/sdk` (browser encryption,
user and public decryption) · viem · Vite.

## License

[MIT](LICENSE)
