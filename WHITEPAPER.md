# Ghost Agent whitepaper

**Private finance on BNB Chain.** This document describes how each Ghost Agent module works, what it keeps private,
who can see what, and where its limits are.

- [1. Overview](#1-overview)
- [2. Building blocks](#2-building-blocks)
- [3. Ghost Swap: sealed-batch swaps and hidden stop-losses](#3-ghost-swap-sealed-batch-swaps-and-hidden-stop-losses)
- [4. Ghost Launch: fair launches with sealed bids](#4-ghost-launch-fair-launches-with-sealed-bids)
- [5. Ghost Pay: private payments with AnomaPay](#5-ghost-pay-private-payments-with-anomapay)
- [6. Ghost Raise: sealed contributions for a Flap Pool Launch](#6-ghost-raise-sealed-contributions-for-a-flap-pool-launch)
- [7. Ghost Route: the app's traffic through the Nym mixnet](#7-ghost-route-the-apps-traffic-through-the-nym-mixnet)
- [8. Security considerations](#8-security-considerations)
- [9. Path to mainnet](#9-path-to-mainnet)

## 1. Overview

On a public chain, every action is visible before and after it executes. A swap can be sandwiched, a stop-loss can be
hunted, a large bid in a token launch can be copied or front-run, and a payment links the payer to the payee forever.

Ghost Agent is one app with several modules. Each removes one of these leaks:

| Module       | Leak it removes                               | Technology  | Status               |
| ------------ | --------------------------------------------- | ----------- | -------------------- |
| Ghost Swap   | Order size, direction and stop prices         | Zama FHE    | Live on BSC Testnet  |
| Ghost Launch | Bid sizes and allocations in a token launch   | Zama FHE    | Live on BSC Testnet  |
| Ghost Pay    | Who paid whom, and how much                   | AnomaPay    | Live on BNB Chain    |
| Ghost Route  | The user's IP address and network metadata    | Nym         | Live in the browser  |
| Ghost Raise  | Individual contributions to a Flap pool raise | Zama + Flap | Built; awaiting Flap |

Each module states plainly what stays public. Privacy that is overstated is worse than none, because users act on it.

## 2. Building blocks

### 2.1 Fully homomorphic encryption on BNB Chain

Ghost Swap and Ghost Launch use the [Zama Protocol](https://docs.zama.org/protocol). Values are encrypted in the user's
browser and submitted with a zero-knowledge proof that the ciphertext is well formed. Contracts compute on the
ciphertexts (`add`, `sub`, `min`, `select`, comparisons, multiplication and division by public numbers) and never see
the values. A contract decides who may decrypt each result:

- **User decryption.** The owner signs a free permit in their wallet; the Zama network re-encrypts the value to a key
  held only in their browser.
- **Public decryption.** The contract marks a value as publicly decryptable. The Zama KMS returns the value with a
  signature, and the contract verifies that signature with `FHE.checkSignatures` before using it. Nobody, including
  whoever submits the result, can feed the contract a wrong number.

### 2.2 Confidential tokens

Balances and transfer amounts are encrypted (`GhostToken`, ERC-7984 function names). A transfer larger than the
sender's balance does not revert, because a revert would leak the balance: it moves zero instead, and returns the
amount actually moved as an encrypted value.

### 2.3 Design rule: decrypt as little as possible

Every module decrypts only aggregates, and only once they can no longer change. Individual values are combined under
encryption and paid out as encrypted balances.

## 3. Ghost Swap: sealed-batch swaps and hidden stop-losses

### 3.1 Why this needs FHE

Commit-reveal schemes hide orders only until the reveal, and an off-chain matcher means trusting an operator. With FHE
the contract itself adds up the encrypted orders, compares encrypted trigger prices with the spot price, and computes
each payout, without ever seeing an individual order.

### 3.2 Mechanism

- **Sealed swaps.** A trader submits two encrypted amounts, one per token, with one of them zero. The direction is
  hidden too.
- **Batch settlement.** Orders add up under encryption. A batch closes once it has at least 3 orders and its minimum
  time has passed; then only the two batch totals are decrypted, with a KMS proof the contract verifies.
- **Matching.** Opposite flow matches at the spot price with no fee. Only the net leftover trades against the
  constant-product reserves, with a 0.3% fee. Everyone on the same side of a batch gets the same price; the side that
  caused the imbalance pays the fee and the price impact.
- **Private payouts.** The contract stores public payout ratios. Each claim computes `amount × ratio` under encryption
  and pays an encrypted balance only the trader can read.
- **Ghost orders.** Stop-loss and take-profit orders whose trigger price _and_ direction are encrypted. At every batch
  close the contract compares each live ghost with the spot price under encryption, and it adds either its funds or
  zero to the batch. Observers see the same thing either way.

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

### 3.3 What stays private

| Value                                                        | Who can see it                                                 |
| ------------------------------------------------------------ | -------------------------------------------------------------- |
| Token balances                                               | Only the holder, after signing a free permit                   |
| Order amounts and direction                                  | Only the trader. The pool computes on them without seeing them |
| Ghost trigger price and direction                            | Only the trader                                                |
| Payouts                                                      | Only the trader. They are computed under encryption            |
| A batch's two totals                                         | Everyone, once the batch has closed, with a KMS-signed proof   |
| Pool reserves and the price after a batch                    | Everyone                                                       |
| Who traded and when; that a ghost exists and when it expires | Everyone: transaction senders are public                       |

### 3.4 Threat model and limits

- **The n−1 problem.** Batch totals are public. If every other order in a batch belongs to one party, that party can
  subtract its own orders and learn the rest. `MIN_ORDERS = 3` raises the bar, but cannot stop one person from
  controlling several addresses. Privacy grows with the number of independent traders in a batch.
- **Timing and participation are public.** Ghost orders add a (usually zero) order to every batch, which gives honest
  cover, but the ghost owner's address is visible.
- **Unaffordable orders become zero** instead of reverting, so a failed order does not leak a balance.
- **Ghost triggers use the pre-batch spot price**, like a last-traded-price stop, not the batch's own clearing price.

### 3.5 Limits measured in tests

| What                                          | Number                                     |
| --------------------------------------------- | ------------------------------------------ |
| Gas per live ghost order evaluated at close   | ~0.92M                                     |
| `closeBatch` with the maximum 10 ghost orders | ~9.5M gas (under the 16.7M per-tx cap)     |
| Zama HCU per transaction                      | within the 20M limit at 14 ghosts          |
| Ghost order slots                             | 10 in total, 2 per address, 7 days maximum |

## 4. Ghost Launch: fair launches with sealed bids

### 4.1 Problem

In a public token launch, the first block goes to bots, large bids are visible and copied, and creators can watch who
commits what. Bidders race on gas instead of competing on a fair rule.

### 4.2 Mechanism

Anyone can create a launch: a new confidential token, a sale supply, a soft cap, a per-wallet cap and a deadline
(`GhostLaunch.sol`).

1. **Sealed bids.** Bidders commit gUSD with amounts encrypted in the browser. Nobody, including the creator, sees how
   much anyone bid. A wallet can bid more than once; bids add up. Bids cannot be withdrawn.
2. **Caps under encryption.** Each wallet's total is capped with `FHE.min(moved, walletCap − previous)`, and the excess
   is refunded in the same transaction. The refund is always sent, even when it is zero, so a capped bid looks exactly
   like any other.
3. **One public number.** After the deadline, anyone can close the launch. Only the encrypted total raised is made
   publicly decryptable, and `finalize` checks the KMS proof.
4. **One price for everyone.** If at least 3 wallets bid and the total reaches the soft cap, the price is
   `total ÷ saleSupply`. Each bidder receives `contribution × saleSupply ÷ total` tokens (rounded down, computed with a
   128-bit intermediate under encryption) as an encrypted balance. The creator receives the total raised and any
   creator supply, which is public. Tokens are minted only on success.
5. **Refunds.** Below the soft cap, or with fewer than 3 bidders, every bidder can claim a full refund. With fewer than
   3 bidders nothing is decrypted at all.
6. **A market from the first block.** The creator chooses, up front and in public, a share of the raise (0 to 50%) for
   liquidity. On success, `finalize` deploys a Ghost Swap pool for the new token against gUSD, sends it that share of
   the raise, and mints `saleSupply × share ÷ total` new tokens to it, so the pool opens at exactly the sale price
   (rounded down in tokens, so never below it). The launch contract is the pool's only owner and can only initialize it
   once; it has no way to take liquidity out, so the liquidity is locked for good. The creator receives the rest of
   the raise. From the next block, the token trades only in sealed batches, so there is no first-block snipe to win.

Anyone can verify the rule: the total and the supply are public, so the price is checkable, and the cap, the refund
and the allocation formula are in the contract code.

### 4.3 What stays private

| Value                            | Who can see it                                                   |
| -------------------------------- | ---------------------------------------------------------------- |
| Each bid amount                  | Only the bidder. The contract adds bids up without seeing them   |
| Whether a bid hit the wallet cap | Only the bidder                                                  |
| Each allocation of tokens        | Only the bidder. It is computed under encryption                 |
| Token balances after the launch  | Only the holder: the launch token is itself a confidential token |
| Total raised and price per token | Everyone, once the launch has closed, with a KMS-signed proof    |
| Who bid, and how many wallets    | Everyone: transaction senders are public                         |

### 4.4 Threat model and limits

- **Small anonymity sets.** With exactly 3 bidders, two of them together can subtract their bids from the total and
  learn the third.
- **Sybil bidding.** Wallet caps limit, but cannot stop, one person bidding from many addresses.
- **Bids are final** until the deadline, so a bidder cannot react to information that appears during the sale.
- **Live check.** A launch on BSC Testnet with bids of 20, 30 and 150 gUSD and a 100 gUSD cap decrypted to a total of
  exactly 150 through the Zama KMS: the cap is enforced under encryption on the real network.

### 4.5 Keeping it moving

A keeper (`keeper/`) closes and settles Ghost Swap batches, closes and finalizes launches at their deadline, and picks
up each launch's pool as soon as it exists. It uses only functions anyone may call, and every total it submits is
checked against the KMS proof, so running one needs no trust: it spends gas, nothing else. If it stops, anyone can
still close a batch or a launch from the website.

## 5. Ghost Pay: private payments with AnomaPay

### 5.1 Problem

A wallet address is a public bank statement. Paying a supplier, a contributor or a friend from it shows them, and
everyone else, your balance and your whole history. Payroll from one address shows every salary.

### 5.2 Mechanism

Ghost Pay is a client for [AnomaPay](https://anomapay.app), a shielded payment network that already runs on BNB Chain
mainnet. It uses AnomaPay's SDK (`@anomaorg/anoma-app-sdk`, Apache-2.0) and AnomaPay's production prover and indexer.
No Ghost Agent contract or server sits in between.

1. **Account.** The user signs a fixed message with their wallet. Its SHA-256 is the input key material for the SDK's
   four-key AnomaPay keyring (authority, nullifier, discovery, encryption). The same wallet always opens the same
   account. On the first unlock on a device the app asks for the signature twice and refuses to continue if the two
   differ, because a wallet with non-deterministic signatures could not reopen the account later. Keys stay in memory
   and are dropped on Lock or reload.
2. **Shield.** The user approves Permit2 once per token, then signs a Permit2 `PermitWitnessTransferFrom` for the exact
   amount. Its witness is the root of the transaction's action tree, so the signature authorizes only this deposit.
   AnomaPay's prover generates the proof and submits it; the forwarder contract pulls the tokens and a private resource
   is created for the user.
3. **Send.** The app selects the user's unspent resources, creates new resources encrypted to each receiver's AnomaPay
   address plus change back to the user, signs the action tree with the authority key, and sends the request to the
   prover. Up to 10 receivers fit in one transaction, which makes payouts and payroll one step.
4. **Withdraw.** The same, with an ordinary wallet address as the receiver.
5. **Fees.** AnomaPay charges its fee in the token being moved, as an extra resource paid to its fee address. The app
   asks the backend for a quote and rebuilds until the fee settles within 5%, then shows payment, fee and total for
   confirmation before anything is signed.
6. **Request links.** A link encodes the receiver's AnomaPay address, token and amount in the same format anomapay.app
   uses. Opening it prefills a private payment.

### 5.3 What stays private

| Value                                                | Who can see it                                                     |
| ---------------------------------------------------- | ------------------------------------------------------------------ |
| Shielded balance                                     | Only the owner                                                     |
| Sender, receiver and amount of a payment inside      | Only the two parties                                               |
| Which deposit funded which payment                   | Nobody                                                             |
| A deposit: the depositing wallet, token and amount   | Everyone (it is an ERC-20 transfer)                                |
| A withdrawal: the receiving wallet, token and amount | Everyone                                                           |
| Total value held by the shielded pool                | Everyone                                                           |
| The user's discovery key                             | AnomaPay's indexer, which scans the chain for the user's resources |

### 5.4 Trust and limits

- **AnomaPay's prover and indexer** are run by Heliax. The prover sees the transaction it proves. The indexer holds the
  discovery key, so it can tell which encrypted resources belong to the same account, but it cannot decrypt amounts or
  spend funds. These are AnomaPay's trust assumptions, not new ones.
- **Region limits.** AnomaPay's backend refuses some regions (HTTP 451). The app says so instead of failing silently.
- **Separate from anomapay.app accounts.** anomapay.app derives keys from a passkey bound to its own domain, which no
  other site can use. A Ghost Pay account is a separate AnomaPay account, and the two can pay each other.
- **Beta and real funds.** AnomaPay is in beta. Ghost Pay moves real tokens on BNB Chain mainnet; users should start
  with a small amount.

### 5.5 How it was checked

- The Permit2 typed data matches Uniswap's `@uniswap/permit2-sdk` byte for byte (same EIP-712 hash).
- Deposits, single and multi-receiver payments, withdrawals and overspending were built with the SDK offline. Every
  transaction balances: payment + fee + change equals the resources spent.
- A browser test runs the real page against a mock wallet and recorded backend responses: network switching, the
  two-signature unlock, address validation, the approve, Permit2 and submit flow, status tracking, request links on a
  phone, and the region-block message.

## 6. Ghost Raise: sealed contributions for a Flap Pool Launch

### 6.1 Problem

Flap's Pool Launch lets a project raise its own starting liquidity before a token trades: a "Launcher" contract
collects contributions, then calls Flap's Portal, which creates the token and seeds its pool in one transaction. In a
public raise every contribution is visible as it happens, so whales can be watched and copied, and the last
contributors can size their entry against everyone else's. Encryption removes that: nobody, not even the raise,
learns a contribution or an allocation, yet the contract still caps each wallet, sums the total and splits the supply.

### 6.2 Mechanism

Ghost Raise applies Ghost Launch's sealed-bid rules to a Flap Launcher. Four contracts work together:

- **`GhostBNB.sol`**: confidential wrapped BNB (gwBNB). Wrapping native tBNB is public, but it is one shared pool, so a
  deposit says nothing about which raise it is for or how much goes in. Balances and transfers are encrypted.
  Unwrapping is two steps: request an amount, then finish with a KMS proof that the encrypted balance covered it.
- **`GhostRaiseFactory.sol`**: a Flap Launcher factory, built on Flap's `LauncherFactoryBase` (copied in
  `contracts/flap/`). Creators call Flap's Portal, `newLauncher(factory, abi.encode(RaiseConfig))`, and the factory
  deploys one `GhostRaise` per raise. While Flap has not enabled the factory, the app calls `createRaise` on the factory
  directly instead; such a raise works the same way and launches on Ghost Swap.
- **`GhostRaise.sol`**: the Launcher.
- **`GhostRaiseVenue.sol`**: opens the Ghost Swap fallback market (a confidential token and a sealed-batch `GhostPool`).

1. **Create.** The creator picks a name, symbol, soft cap, wallet cap, duration, the share of supply that goes into the
   pool, and an optional public creator share. Through Flap, the page mines a salt so the token address ends in `7777`,
   as Flap requires, and the Launcher locks it on the Portal.
2. **Sealed contributions.** Contributors move encrypted gwBNB amounts into the raise. Each wallet's total is capped
   under encryption and the excess is refunded at once, always, so a capped contribution looks like any other.
3. **One public number.** After the deadline anyone can close the raise. With fewer than 3 contributors it fails and
   nothing is decrypted. Otherwise only the total is made publicly decryptable and `finalize` checks the KMS proof.
4. **Launch.** Over the soft cap, one of two things happens:
   - **On Flap**, when Flap has enabled the factory: the raise asks GhostBNB to unwrap exactly the total. `launch`
     finishes that unwrap with its proof and, in the same transaction, calls `Portal.launchTaxTokenV2` with the whole
     raise as the pool's BNB side and `poolBps` of a 1,000,000,000 supply as its token side. Flap burns the LP. The
     rest of the supply comes back to the raise through Flap's distribution callback, minus the creator's public share.
   - **On Ghost Swap**, when Flap has not enabled the factory, or has not accepted the launch within a day of the total
     being known (for example, a raise below Flap's creation floor): anyone calls `launchOnGhostSwap`. The pending
     unwrap is cancelled, so the total never leaves encryption. The venue creates a confidential token and a
     sealed-batch Ghost Swap pool; the raise moves the whole total in gwBNB and `poolBps` of the supply into it, at the
     same opening price Flap would have used. The pool has no owner who can withdraw the liquidity.
5. **Encrypted allocations.** Each contributor's share, `contribution × contributors' supply ÷ total`, is computed under
   encryption.
   - On Ghost Swap, `claimSealed` pays the whole allocation as an encrypted token transfer. Nothing is decrypted at
     any point, so the allocation, and with it the contribution, stay hidden for good.
   - Flap's token is a plain ERC-20, so taking tokens out is public: a contributor requests an amount, the contract
     checks it against the encrypted allocation, and pays it once the check is decrypted. Contributors can take their
     tokens in several parts, so the exact allocation never has to appear in one transfer.
6. **Refunds.** Below the soft cap or with too few contributors, every contributor is refunded in encrypted gwBNB.

### 6.3 What stays private

| Value                                   | Who can see it                                               |
| --------------------------------------- | ------------------------------------------------------------ |
| Each contribution                       | Only the contributor                                         |
| Whether a contribution hit the cap      | Only the contributor                                         |
| Each token allocation                   | Only the contributor (on Flap: until they take tokens out)   |
| Token balances after a Ghost Swap raise | Only the holder                                              |
| Total raised, pool size, opening price  | Everyone, once the raise has closed, with a KMS-signed proof |
| Who contributed, and how many wallets   | Everyone                                                     |
| Wraps, unwraps and Flap token claims    | Everyone: these amounts are public                           |

Who can decrypt: each encrypted value carries an access list in Zama's ACL. A contribution and an allocation are
readable by the contributor alone (through a signed user-decryption request) and usable by the raise contract only as
ciphertext. The only value ever made publicly decryptable is the total, and only after the deadline. No key held by
the creator, the app or Ghost Agent can read the rest; decryption needs Zama's threshold KMS, which only answers for
handles the ACL allows.

### 6.4 Threat model and limits

- **Flap must enable the factory.** On BNB Chain and BNB Testnet, Flap's Portal only lets Launchers from a factory it
  has reviewed and enabled create or launch tokens. Until Flap enables `GhostRaiseFactory`, raises are created directly
  and launch on Ghost Swap.
- **Creation floor.** Flap refuses a pool worth less than about $750 × supply ÷ pool tokens (about $1,500 at 50% in the
  pool), priced with Flap's own quote price. A raise below that launches on Ghost Swap after the one-day window.
- **Wrapping is a hint.** A wallet that wraps exactly 0.4 tBNB and then contributes suggests its contribution. Wrap
  ahead of time, or more than you give.
- **Flap claims are public.** Taking out all tokens at once reveals the allocation, and with it the contribution.
  Ghost Swap claims do not have this problem.
- **Small anonymity sets and Sybils**, as in Ghost Launch.
- **Tested against a mock Portal.** `test/GhostRaise.ts` runs both launch paths against `MockFlapPortal`, which
  enforces the Portal rules Ghost Raise depends on. The Flap path has not run against Flap's live Portal.

## 7. Ghost Route: the app's traffic through the Nym mixnet

### 7.1 Problem

Encrypting amounts hides what a user does, not who does it. Every RPC call, relayer request and AnomaPay request leaves
the browser from the user's IP address. An RPC provider sees that one address read a pool, asked for a decryption permit
and then sent a transaction, and can link the wallet to a home or office connection.

### 7.2 Mechanism

Ghost Route uses [mix-fetch](https://nym.com/docs/developers/mix-fetch) (`@nymproject/mix-fetch`, Apache-2.0), Nym's
drop-in `fetch` over the Nym mixnet. Requests are wrapped in Sphinx packets, mixed through three layers of nodes with
cover traffic, and leave through an exit (an IP Packet Router). The server sees the exit's address. TLS runs end to end
from the browser, so the exit cannot read the request.

1. **One wrapper for every flow.** `web/src/route.ts` loads before anything else and wraps `window.fetch`. viem (BSC
   Testnet and Sepolia RPC), the Zama SDK (relayer) and Ghost Pay (AnomaPay backend and indexer) all call `fetch`, so
   none of them needs its own change. Requests to the page's own site are not routed: that server already has the
   user's address.
2. **Three modes**, chosen on the Ghost Route page and kept on the device. **Off** routes nothing but still lists every
   flow. **Mixnet** routes every cross-site request; if the mixnet can't carry one, a read or JSON-RPC call is retried
   direct and counted as direct, and anything else fails rather than risk being sent twice. **Strict** never falls
   back: a request goes through the mixnet or not at all, and WebSocket, XMLHttpRequest, EventSource and
   `sendBeacon` to other sites are refused. The mode is fixed for the life of the page, and changing it reloads, so
   strict covers every request from the first one.
3. **Cost.** The Nym client (about 18 MB, 6.4 MB compressed) loads only when routing is on. Through the mixnet, RPC
   timeouts rise from 10 to 60 seconds and calls made together are sent as one JSON-RPC batch.

### 7.3 The routing report

The Ghost Route page lists every flow the page opened: its host, channel, and how many requests went through the mixnet,
went direct, were blocked or failed, with mixnet latency. The report button measures, in the user's own browser:

- the source IP a server sees, direct and through the mixnet (from `api.ipify.org`, with `icanhazip.com` and `checkip.amazonaws.com` as fallbacks; each request gives up after 30 seconds);
- the median latency of three flows the app uses, direct and through the mixnet: the BSC Testnet RPC
  (`eth_blockNumber`), the Zama relayer (`/v2/keyurl`) and the AnomaPay backend (`/configuration/all`).

Strict mode skips the direct half, because it would show the user's address. The report can be copied as Markdown or
downloaded as JSON.

### 7.4 What it does not cover

- **The page and its fonts** load from the site and Google Fonts before any script runs.
- **Transactions.** A transaction the user signs is broadcast by the wallet through the wallet's own RPC, which no
  page can change. Ghost Route hides reads, relayer calls and AnomaPay requests; the wallet's broadcast still shows
  the user's address to the wallet's RPC provider.
- **Nym's own bootstrap.** The Nym client contacts the Nym API and its entry gateway directly. That shows that the
  user runs Nym, not what for.
- **Wallets that connect by QR code** use a WebSocket relay, which strict mode blocks.
- **Timing.** One user's requests still arrive in a pattern; the mixnet's delays and cover traffic blur it but do not
  remove it.

## 8. Security considerations

- **No admin powers** in the pool, the launchpad or Ghost Raise. Raises are immutable; the factory's only privileged
  function is Flap's Guardian-only upgrade hook, which always reverts. The pool owner can only call `initialize`, once. The test tokens
  have a minter, used once to seed the pool, and launch tokens can be minted only by the launchpad, once, on success.
- **Permissionless, verified settlement.** Anyone can close and settle a batch or finalize a launch; the KMS proof
  check makes a wrong result impossible.
- **Access control on ciphertexts.** Every encrypted value is explicitly allowed only to the contract and its owner.
  Transient permissions are used when one contract hands a value to another in the same transaction.
- **No user secrets.** The app never asks for a seed phrase or private key. Decryption permits are scoped to specific
  contracts and expire after 7 days.
- **Not audited.** Ghost Swap and Ghost Launch are testnet contracts with test assets and no real value. Ghost Pay
  uses AnomaPay's protocol (audited by Informal Systems, phase I) and adds no contracts; its client code is not
  separately audited.
- **One signature, one account.** The Ghost Pay unlock message names the site and the wallet. Signing it elsewhere
  would let that site open the account, and the unlock screen says so.

## 9. Path to mainnet

Ghost Pay is already on mainnet. For the FHE modules:

1. **Real assets.** Replace the test tokens with wrapped confidential tokens (for example cUSDT and a wrapped BNB) and
   remove the faucets.
2. **LP shares** for Ghost Swap, so anyone can add and remove liquidity priced from the public reserves.
3. **A keeper** that runs redundantly (several operators, each paying its own gas), since the one in `keeper/` is a
   single process.
4. **Anonymity-set policy.** Raise the minimum number of orders and bidders, and consider requiring distinct traders.
5. **An audit** of the FHE access-control rules and of the settlement and allocation rounding.
