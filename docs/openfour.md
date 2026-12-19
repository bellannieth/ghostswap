# Ghost Launch on OpenFour: integration path

Ghost Launch runs sealed-bid token launches on BSC Testnet today. This document describes how it plugs into
[OpenFour](https://github.com/four-meme-community/openfour-docs), Four.meme's modular launch engine, so that a sealed
sale can hand its result to an OpenFour token and its liquidity path.

**Status, stated plainly**

| Part                                                             | Status                                          |
| ---------------------------------------------------------------- | ----------------------------------------------- |
| Sealed bids, hidden caps, one clearing price (`GhostLaunch.sol`) | Live on BSC Testnet, tested                     |
| Confidential wrapped BNB (`GhostBNB.sol`)                        | Deployed on BSC Testnet, not yet used by Launch |
| OpenFour Preset and modules described below                      | **Planned, not built**                          |
| Test assets (gUSD, gBNB) and their faucet                        | **Test tokens with no value**                   |

Nothing in the app claims an OpenFour integration. Every planned part below is marked as planned.

## 1. Who it is for

- **Meme token buyers** who lose every public launch to first-block bots and copy traders.
- **Creators** who want a launch where the price is set by everyone's demand at once, not by whoever paid the most gas.

The problem: on a public bonding curve, every buy is visible the moment it is sent. Bots buy first and sell into later
buyers, and large buys get copied. The earliest buyer always gets the best price.

## 2. What Ghost Launch adds

A sealed, uniform-price sale in front of the market:

1. Bidders commit amounts that are encrypted in their browser (Zama FHE). Nobody, including the creator, can read a bid.
2. Each wallet's cap is enforced under encryption, so even a capped bid looks like any other.
3. When the sale closes, only the **total** is decrypted, with a Zama KMS proof that the contract checks.
4. Everyone pays the same price: `total ÷ saleSupply`. Each bidder gets `bid × saleSupply ÷ total` tokens.

There is no first block to win, because there is no order inside the sale.

**Prior work and what is new.** Batch auctions on-chain are well known (Gnosis Auction, for example), but their bids are
public as soon as they are sent. Commit-reveal schemes hide bids only until the reveal, when every bid becomes public.
In Ghost Launch, individual bids are never revealed. The contract computes caps, the total and every allocation without decrypting a single bid.

## 3. Privacy model

| Information                         | Who can see it                                         |
| ----------------------------------- | ------------------------------------------------------ |
| Each bid amount                     | Only the bidder                                        |
| Whether a bid hit the wallet cap    | Only the bidder                                        |
| Each bidder's token allocation      | Only the bidder, until they choose to unwrap (see 4.3) |
| Total raised, and the price         | Everyone, after the sale closes, with a KMS proof      |
| Who bid, and how many wallets       | Everyone: transaction senders are public               |
| Trades after the launch on OpenFour | Everyone, like any OpenFour token                      |

**How anyone can verify the rules:** the total and the supply are public, so the price is checkable. The cap, the
refund and the allocation formula are in `contracts/GhostLaunch.sol`, and `finalize` only accepts a total that comes
with a valid KMS decryption proof.

## 4. Planned design on OpenFour

OpenFour splits a launch into modules (token, vault, curve, trade, migrate and an optional custom-data module) that
`OpenFourCore` calls through standard interfaces. A Preset is one combination of modules.

### 4.1 Why the sealed phase stays outside OpenFour Core

OpenFour Core moves plaintext quote assets on each buy, and trade modules are view-only. An encrypted bid can't pass
through a Core buy without revealing its amount. So the sealed sale stays in `GhostLaunch`. OpenFour takes over once
there is one public result to act on: the clearing price.

### 4.2 Proposed Preset: "Sealed Clearing"

Most slots reuse the published reference modules. Only the pricing slot is new.

| Slot        | Module                                                                                                    | New or reused |
| ----------- | --------------------------------------------------------------------------------------------------------- | ------------- |
| Token       | `OpenFourToken` + `StandardTokenModule`                                                                   | Reused        |
| Vault       | `StandardVault`                                                                                           | Reused        |
| Curve       | `SealedClearingCurveModule`: a fixed price, read at `init` from the finished Ghost Launch (`priceOf(id)`) | **New**       |
| Trade       | `FairLaunchTradeModule` (per-buy and per-wallet limits)                                                   | Reused        |
| Custom data | `FairLaunchCustomDataModule` (cumulative buys for the limits)                                             | Reused        |
| Migrate     | `FairLaunchMigrateModule` (Pancake V2 when sold out, soft cap or expiry)                                  | Reused        |
| Validator   | `SealedClearingPresetValidator`                                                                           | **New**       |

The validator checks the cross-module rules at creation:

- the Ghost Launch it points to has succeeded;
- the curve's price equals that launch's public clearing price;
- the inner-market sale amount matches the launch's liquidity share.

As a result, anyone who buys after the sealed sale pays the same price the bidders paid, never less, until the token
moves to PancakeSwap.

### 4.3 The handoff, step by step

1. **Bids in BNB, kept private.** Bids are placed in `GhostBNB`, a confidential wrapper of BNB that is already deployed
   on BSC Testnet. This replaces the gUSD test token.
2. **Close and verify.** The sealed sale closes as it does today. `finalize` checks the KMS proof of the total.
3. **Create the OpenFour token.** Instead of seeding a Ghost Swap pool (today's `_seedPool`), `GhostLaunch` calls
   OpenFour Core's create entry with the Sealed Clearing Preset. It unwraps the liquidity share of the raise to BNB for
   the inner market. The total is already public, so this reveals nothing new.
4. **Allocations stay private.** Bidders' tokens sit in a confidential wrapper of the new token, and each bidder holds an
   encrypted balance. Unwrapping to the plain OpenFour token is the bidder's choice, and reveals only the amount they
   unwrap, when they unwrap it.
5. **The market continues on OpenFour.** The token trades on the OpenFour inner market at the clearing price, then
   migrates to PancakeSwap under `FairLaunchMigrateModule`'s rules.

### 4.4 How it ships

OpenFour registers modules and Presets through its own review. Third parties submit code; they don't write the Registry.
The path:

1. Deploy a developer-owned OpenFour copy on BSC Testnet with the official `fork-deploy` toolkit.
2. Build `SealedClearingCurveModule` and its validator from the `developer/startup` FairLaunch starter. Replace only the
   curve slot, as OpenFour's guide recommends, and test with Hardhat on the fork.
3. Add the OpenFour handoff to `GhostLaunch` behind a setting. Existing launches keep the Ghost Swap pool.
4. Run a full sealed sale through to an OpenFour token on the fork, and record the transaction hashes.
5. Submit the modules, schema, tests and a review page built with OpenFour's `frontend-style` pack, through the
   official review.
6. Once approved, tokens surface wherever OpenFour tokens trade, and Boost-based launchpads can list them.

## 5. Tests that exist today

`test/GhostLaunch.ts` runs against Zama's FHE test stack. It covers:

- sealed bids;
- wallet caps under encryption;
- refunds below the soft cap and with too few bidders;
- allocation math;
- the pool a successful launch seeds: its reserves, its opening price (equal to the sale price), and that nobody can
  re-seed it.

A live BSC Testnet launch with bids of 20, 30 and 150 gUSD and a 100 gUSD wallet cap decrypted to a total of exactly
150, so the cap is enforced under encryption on the real network.

None of the OpenFour modules above exist yet, so none of them are tested.

## 6. Known limitations

- **Small anonymity sets.** With exactly 3 bidders, two of them can subtract their bids from the total and learn the
  third. The minimum bidder count should rise before mainnet.
- **Sybil bidding.** Wallet caps limit, but cannot stop, one person bidding from many wallets.
- **Bids are final** until the deadline.
- **Who bid is public.** Transaction senders are visible. Only amounts are hidden.
- **After unwrap, holdings are public**, like any token.
- **FHE cost.** Encrypted operations are gas- and HCU-bounded, so a launch caps bidders at 200.
- **Not audited.** The OpenFour reference modules are marked by OpenFour as unaudited demo code too.

## 7. Misuse risks

- **Creator self-bidding.** The creator receives the raise. A creator who bids into their own launch pays themselves,
  so the bid costs them nothing, yet it raises the clearing price for everyone else. Hidden bids stop the creator from
  reacting to others, but not from inflating the total. Mitigations to build before mainnet: vest the creator's
  proceeds (for example, release them with the OpenFour migration), and show the creator's own bid count publicly.
- **Fake launches.** Anyone can create a launch. The name and symbol are user text, checked only for length, so a
  launch can imitate another token's name.
- **Snipers at listing.** The trade module's per-buy and per-wallet limits apply to the inner market after the sale.

## 8. Next milestone

A sealed sale on a developer-owned OpenFour fork on BSC Testnet, ending in an OpenFour token at the clearing price,
with recorded transaction hashes. Steps 1 to 4 of section 4.4.
