# ERC-5564 scan benchmark

<!-- generated:decision -->
> **No OMR for ERC-5564 yet.** Wallets fetch a public feed, scan locally, and advance when two feeds agree; at current volume OMR costs servers more than it saves phones.\
> The published feed ran hours behind head; over a live week an RPC tail from its last block saw every announcement the feed later listed ([freshness](docs/freshness.md)).\
> [Decision](docs/shared-feed.md#decision)
<!-- /generated:decision -->

For wallet and SDK developers ([guidance](docs/chain-volume.md#wallet-guidance)) and RPC operators ([omissions](docs/rpc-recovery.md)).

Benchmark your device: [run it](https://xochi-fi.github.io/erc5564-scan-benchmark/), then submit.

## Findings

<!-- generated:findings -->
1. ScopeLift SDK scan per announcement: 0.48 ms (i7-13700K), 1.75 ms (Cortex-A76), 0.54 ms (iPhone 17 Pro), all JavaScriptCore ([scan cost](docs/scan-cost.md)).
2. 16,296 requests and 48 min of request time to backfill Base over keyless RPC ([chain volume](docs/chain-volume.md)).
3. Daybreak returned 0 of 48 known Base announcements without an error; a cross-check found all 48 ([RPC recovery](docs/rpc-recovery.md)).
4. 68 Base windows, sequential: feed 0.3–3.6 s, RPC 7.8 s request time; both feeds at once: 0.49 s wall ([shared feed](docs/shared-feed.md#feed-against-live-rpc)).
5. $435 a day buys 1M spam announcements on the dearest mainnet ([spam cost](docs/spam-cost.md)).
6. 0 wrong answers in 1,086 ERC-6538 lookups from 113 keyless endpoints ([sender lookup](docs/sender-lookup.md)).
7. Stealth-address gas adds under two cents over a token transfer; 33 of 55 spends link to a known address ([stealth gas](docs/stealth-gas.md)).
8. Seed-only restore reads both feeds in 65 GETs; unannounced tokens need a log rescan, 93,144 requests for the oldest Base address ([seed recovery](docs/seed-recovery.md)).
9. Replayed SDK lookup of a name with no entry: 7 requests in 7 round trips; its five chains batched: 6 in 2 ([name lookup](docs/name-lookup.md)).
10. The feeds' agreed block trailed mainnet heads by a median 9.0 h over a live week ([freshness](docs/freshness.md#live-week)).
<!-- /generated:findings -->

![Outcome per strategy, fault and endpoint](docs/figures/outcome-matrix.svg)

![Requests against announcements found](docs/figures/cost-frontier.svg)

![Scan time against announcements](docs/figures/scan-vs-volume.svg)
<sub>Marks: measured runs, Bun on the hosts and the count each browser ran; lines extend them.</sub>

[Scan cost](docs/scan-cost.md) · [JavaScript engines](docs/js-engines.md) · [Scheme 3](docs/scheme3.md) · [Paged discovery](docs/paged-discovery.md) · [Chain volume](docs/chain-volume.md) · [Browser discovery](docs/browser-discovery.md) · [RPC recovery](docs/rpc-recovery.md) · [Shared feed](docs/shared-feed.md) · [Feed format](docs/feed-format.md) · [Spam cost](docs/spam-cost.md) · [Stealth gas](docs/stealth-gas.md) · [Umbra cost](docs/umbra-cost.md) · [Device bench](docs/device-bench.md) · [Omission cause](docs/omission-cause.md) · [Freshness](docs/freshness.md) · [Real announcements](docs/real-announcements.md) · [Seed recovery](docs/seed-recovery.md) · [Sender lookup](docs/sender-lookup.md) · [Name lookup](docs/name-lookup.md) · [Methods](METHODS.md) · [Data](data/README.md)

## Hardware

Milliseconds per announcement on one thread. [Add your device](https://xochi-fi.github.io/erc5564-scan-benchmark/).

<!-- generated:hardware -->
| Machine | Runtime | SDK, ms | @noble/curves, ms | WASM, ms | native, ms | Speed-up |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| i7-13700K (Bazzite) | Bun 1.4.4 (pinned) | 0.48 | 0.50 | 0.12 | 0.031 | 15.4× |
|  | Chrome 149.0.7827.55 | 0.70 | - | 0.13 | - | 5.4× |
|  | Firefox 161.0 | 1.20 | - | 0.11 | - | 10.5× |
|  | Node 26.13.1 (pinned) | 1.33 | 1.24 | 0.13 | 0.032 | 41.6× |
| iPhone 17 Pro | DuckDuckGo 27.2 | 0.54 | - | 0.087 | - | 6.2× |
| Cortex-A76 (Turing RK1) | Bun 1.4.4 (pinned) | 1.75 | 2.03 | 0.43 | 0.17 | 10.5× |
|  | Node 26.13.1 (pinned) | 4.94 | 4.65 | 0.51 | 0.17 | 29.2× |
<!-- /generated:hardware -->

## Quickstart

```sh
bun install --frozen-lockfile   # Bun version: packageManager in package.json
bun run check                   # tsc --noEmit
bun test                        # no network, no mocks
```

[MIT](LICENSE)
