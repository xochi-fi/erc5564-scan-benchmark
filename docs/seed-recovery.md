# Seed recovery

Can a wallet restore every stealth payment from the seed alone, on every chain, with no saved scan progress?

A seed-only restore gets back every published announcement from the feed in seconds, the scan that finds the payments, and native balances in a few requests. It misses keys that depend on the wallet's own derivation, and tokens no announcement names, which need a Transfer-log rescan per address.

<!-- generated:seed-recovery -->
| Step | From seed alone | Cost | What breaks it |
| --- | --- | --- | --- |
| Keys | depends | One signature or none | Each wallet derives its own keys |
| Announcements, both feeds | yes | 65 GETs, 6.9 s for 7 chains one after another | Published blocks only ([freshness](freshness.md)) |
| Scan, SDK | yes | 0.8 s | Other scheme ids ([real announcements](real-announcements.md)) |
| Native balances, announced tokens | yes | 27 Multicall3 requests | 391 of 1,579 announcements name a token |
| Unannounced tokens | no | Base, one address: 93,144 requests, about 2.7 h of request time (7.3 h paced; the client's 275 ms floor between request starts sets 98% of it) | 36 of 315 addresses on 5 fully scanned mainnets got one; Base 1 of 382 in 0.08% of its history; Sepolia 141 of 803 |
<!-- /generated:seed-recovery -->

<!-- generated:seed-recovery-base -->
Wallets, cheapest first: name the token in the announcement metadata; at restore, sweep a token list through Multicall3 (151 requests for the 381 Base addresses in the repo's recorded feed A; the census read 382 from the published feed); rescan logs only on request.

Base rescan of the oldest scheme-1 address, 2026-11-28, one provider, 1,000-block pages, two filters: 0 failed requests. Request time is 93,144 × the mean of 600 timed requests (105 ms, 2026-11-29). No keyless Base indexer answered. A list sweep checks only listed tokens; the Transfer-log census found 41 token-address pairs no announcement names, at 36 of 315 addresses on 5 fully scanned mainnets.
<!-- /generated:seed-recovery-base -->

<!-- generated:seed-recovery-wallets -->
Wallet code run offline, same keys under viem and ethers: the SDK example and Umbra give 7 key pairs on 7 chains, Fluidkey and kohaku-cli one; Fluidkey also needs its PIN.
<!-- /generated:seed-recovery-wallets -->

```sh
bun run seed-recovery:derive         # offline; bun test recomputes data/seed-recovery/derive.json
bun run seed-recovery                # live, read-only; writes data/seed-recovery/<chain>.json
SHARE=1 bun run seed-recovery:base   # resumable one-address Base rescan, token lists, indexers
bun run seed-recovery:base-latency 300   # 600 timed requests of the same rescan, one per 500 ms
(cd scripts/seed-recovery-wallets && bun install && bun run run.ts)   # wallet packages, offline
```
