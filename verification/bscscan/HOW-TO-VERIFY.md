# Verify the Ghost Agent contracts on BscScan (testnet)

Each `.standard-input.json` file here is the exact compiler input used for that contract. Each was recompiled
and checked to reproduce the creation code on chain, byte for byte.

## Steps (repeat for each contract)

1. Open https://testnet.bscscan.com/verifyContract
2. **Contract Address:** from the table below.
3. **Compiler Type:** `Solidity (Standard-Json-Input)`
4. **Compiler Version:** `v0.8.27+commit.40a35a09`
5. **Open Source License Type:** `MIT License (MIT)`
6. Tick "I agree", then **Continue**.
7. Upload the matching `.standard-input.json` file.
8. **Constructor Arguments ABI-encoded:** paste the value from the table. Leave it empty for the pool factory.
   BscScan often fills this in by itself; if it does, it should equal the value below.
9. **Verify and Publish.**

Settings are already inside each file: optimizer on, 200 runs, EVM version cancun, viaIR off.

## Contracts

| Contract          | Address                                      | File                                               | Constructor arguments (ABI-encoded)                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ----------------- | -------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| GhostLaunch       | `0x6554f96a0d42a1b5234700f7acd3f135f98521b7` | `GhostLaunch-0x6554…21b7.standard-input.json`      | `000000000000000000000000ea57e3c5604ec7548549aaf7774f76cb9acdab3e0000000000000000000000000fe4fa58d6ccd2b187492ee4015b7ddfd4088548000000000000000000000000000000000000000000000000000000000000003c`                                                                                                                                                                                                                                                                 |
| GhostPoolFactory  | `0x0fe4fa58d6ccd2b187492ee4015b7ddfd4088548` | `GhostPoolFactory-0x0fe4…8548.standard-input.json` | _(none)_                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| GhostPool         | `0x846638E6FF01cDc447844507Dc9fb00A61d02B5d` | `GhostPool-0x8466…2b5d.standard-input.json`        | `00000000000000000000000006f9117de4e1d62205fd9cfd6431fcdc986ac214000000000000000000000000ea57e3c5604ec7548549aaf7774f76cb9acdab3e000000000000000000000000000000000000000000000000000000000000003c`                                                                                                                                                                                                                                                                 |
| GhostToken (gBNB) | `0x06f9117DE4E1D62205FD9cfD6431Fcdc986aC214` | `GhostToken-0x06f9…c214.standard-input.json`       | `000000000000000000000000000000000000000000000000000000000000006000000000000000000000000000000000000000000000000000000000000000a00000000000000000000000000000000000000000000000000000000000989680000000000000000000000000000000000000000000000000000000000000000947686f737420424e420000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000467424e4200000000000000000000000000000000000000000000000000000000` |
| GhostToken (gUSD) | `0xea57E3C5604ec7548549aAF7774F76cB9aCDab3e` | `GhostToken-0xea57…ab3e.standard-input.json`       | `000000000000000000000000000000000000000000000000000000000000006000000000000000000000000000000000000000000000000000000000000000a00000000000000000000000000000000000000000000000000000000165a0bc00000000000000000000000000000000000000000000000000000000000000000947686f737420555344000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000046755534400000000000000000000000000000000000000000000000000000000` |

What the arguments say, decoded from each creation transaction:

- **GhostLaunch:** quote token gUSD, pool factory `0x0fe4…8548`, batch length 60 seconds.
- **GhostPool:** token0 gBNB, token1 gUSD, batch length 60 seconds.
- **gBNB:** "Ghost BNB", "gBNB", faucet amount 10,000,000 (10 gBNB at 6 decimals).
- **gUSD:** "Ghost USD", "gUSD", faucet amount 6,000,000,000 (6,000 gUSD at 6 decimals).

## Where the source comes from

- **GhostLaunch and GhostPoolFactory** were deployed from commit `4672eea`.
- **GhostPool, gBNB and gUSD** were deployed from commit `98badc4`. Today's GhostToken and GhostPool source differs, so
  use these files, not the current source.

If BscScan asks for a contract name, use the path shown in the file, for example
`project/contracts/GhostLaunch.sol:GhostLaunch`.
