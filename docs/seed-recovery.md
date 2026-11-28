# Seed recovery

Can a wallet restore every stealth payment from the seed alone, on every chain, with no saved scan progress?

A seed-only restore gets back every announcement from the feed in seconds, the scan that finds the payments, and native balances in a few requests. It misses keys that depend on the wallet's own derivation, and tokens no announcement names, which take a full Transfer-log rescan of 7.3 h per Base address.

<!-- generated:seed-recovery -->
| Step | From seed alone | Cost | What breaks it |
| --- | --- | --- | --- |
| Keys | depends | One signature or none | Each wallet derives its own keys |
| Announcements, both feeds | yes | 65 GETs, 2.1 s | Finalized blocks only ([freshness](freshness.md)) |
| Scan, SDK | yes | 0.8 s | Other scheme ids ([real announcements](real-announcements.md)) |
| Native balances, announced tokens | yes | 27 Multicall3 requests | 391 of 1,579 announcements name a token |
| Unannounced tokens | no | Base: 93,144 requests, 7.3 h per address | 178 of 1,500 addresses got one |
<!-- /generated:seed-recovery -->

<!-- generated:seed-recovery-base -->
Wallets, cheapest first: name the token in the announcement metadata; at restore, sweep a token list through Multicall3 (151 requests for all 381 Base addresses); rescan logs only on request (Base: 93,144 requests, 7.3 h per address).

Base rescan from the announcement block: 5 transfers, 0 failed requests. CoinGecko's list has 2 of its 3 held tokens; no keyless Base indexer answered.
<!-- /generated:seed-recovery-base -->

<!-- generated:seed-recovery-wallets -->
Wallet code run offline, same keys under viem and ethers: the SDK example and Umbra give 7 key pairs on 7 chains, Fluidkey and kohaku-cli one; Fluidkey also needs its PIN.
<!-- /generated:seed-recovery-wallets -->

```sh
bun run seed-recovery:derive         # offline; bun test recomputes data/seed-recovery/derive.json
bun run seed-recovery                # live, read-only; writes data/seed-recovery/<chain>.json
SHARE=1 bun run seed-recovery:base   # resumable one-address Base rescan, token lists, indexers
(cd scripts/seed-recovery-wallets && bun install && bun run run.ts)   # wallet packages, offline
```
