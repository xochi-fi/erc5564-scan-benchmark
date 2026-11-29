# Feed format

What does a wallet fetch instead of `eth_getLogs`?

`erc5564-feed/1`: every Announcer log up to a finalized block, in static pages ([spec](../METHODS.md#feed-format)). Identical pages have identical bytes, so clients compare digests.

<!-- generated:feed -->
| Chain | Announcements, A / B | Finalized block, A / B | Non-empty pages | Page kB, raw / gzip | Build requests, A / B | Agreed through block |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Ethereum | 303 / 303 | 26,519,337 / 26,519,337 | 5 of 7 | 98.1 / 49.0 | 1,312 / 11,410 | 26,519,337 |
| Base | 693 / 693 | 63,727,773 / 63,727,773 | 23 of 49 | 231.4 / 119.4 | 52,643 / 54,923 | 63,727,773 |
| Arbitrum One | 19 / 19 | 528,491,898 / 528,491,898 | 7 of 310 | 8.5 / 5.2 | 110 / 82,607 | 528,491,898 |
| OP Mainnet | 2 / 2 | 160,168,476 / 160,168,725 | 1 of 40 | 0.7 / 0.6 | 3,931 / 46,839 | 160,168,476 |
| Gnosis | 3 / 3 | 49,526,189 / 49,526,189 | 1 of 16 | 0.8 / 0.5 | 1,539 / 9,837 | 49,526,189 |
| Polygon PoS | 9 / 9 | 98,154,496 / 98,154,495 | 5 of 41 | 3.3 / 2.4 | 4,049 / 121,037 | 98,154,495 |
| Sepolia | 1,044 / 1,040 | 12,235,293 / 12,226,700 | 7 of 7 | 417.1 / 205.4 | 263 / 713 | 12,226,700 |
<!-- /generated:feed -->

- Build requests: the full build of 2026-11-28. Pages and counts: the `feed` branch, re-seeded 2026-11-29. A and B share no code and no providers except Pocket on Base, but one operator runs both.
- The [workflow](../.github/workflows/feed.yml) rebuilds both every 6 h onto the `feed` branch, seeded from [`data/feed/`](../data/feed/).

```sh
bun test test/feed.test.ts                  # recorded Gnosis RPC, no network
bun run feed:verify data/feed/a data/feed/b
bun run feed:build-a --out results/feed/a --work results/feed/work-a --report results/feed/build-a.json
bun run feed:build-b --out results/feed/b --report results/feed/build-b.json
bun run src/feed/pack.ts pack results/feed/a data/feed/a   # and b
```
