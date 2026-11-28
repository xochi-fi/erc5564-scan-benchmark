# Feed format

What does a wallet fetch instead of `eth_getLogs`?

`erc5564-feed/1`: every Announcer log up to a finalized block, in static pages ([spec](../METHODS.md#feed-format)). Identical pages have identical bytes, so clients compare digests.

<!-- generated:feed -->
| Chain | Announcements, A / B | Finalized block, A / B | Non-empty pages | Page kB, raw / gzip | Build requests, A / B | Agreed through block |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Ethereum | 302 / 302 | 26,510,107 / 26,510,138 | 5 of 7 | 95.5 / 47.6 | 1,312 / 11,410 | 26,510,107 |
| Base | 692 / 692 | 63,238,119 / 63,170,964 | 23 of 48 | 231.0 / 119.3 | 52,643 / 54,923 | 63,170,964 |
| Arbitrum One | 19 / 19 | 528,147,108 / 528,148,229 | 7 of 309 | 8.5 / 5.2 | 110 / 82,607 | 528,147,108 |
| OP Mainnet | 2 / 2 | 160,113,052 / 160,121,325 | 1 of 40 | 0.7 / 0.6 | 3,931 / 46,839 | 160,113,052 |
| Gnosis | 3 / 3 | 49,504,316 / 49,507,477 | 1 of 16 | 0.8 / 0.5 | 1,539 / 9,837 | 49,504,316 |
| Polygon PoS | 9 / 9 | 98,080,522 / 98,080,901 | 5 of 41 | 3.3 / 2.4 | 4,049 / 121,037 | 98,080,522 |
| Sepolia | 1,040 / 1,040 | 12,226,639 / 12,226,700 | 7 of 7 | 415.8 / 204.8 | 263 / 713 | 12,226,639 |
<!-- /generated:feed -->

- Built 2026-11-28. A and B share no code and no providers except Pocket on Base, but one operator runs both.
- The [workflow](../.github/workflows/feed.yml) rebuilds both every 6 h onto the `feed` branch, seeded from [`data/feed/`](../data/feed/).

```sh
bun test test/feed.test.ts                  # recorded Gnosis RPC, no network
bun run feed:verify data/feed/a data/feed/b
bun run feed:build-a --out results/feed/a --work results/feed/work-a --report results/feed/build-a.json
bun run feed:build-b --out results/feed/b --report results/feed/build-b.json
bun run src/feed/pack.ts pack results/feed/a data/feed/a   # and b
```
