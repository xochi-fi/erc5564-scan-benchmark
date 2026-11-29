# ERC-5564 scan benchmark

<!-- generated:decision -->
> **No OMR for ERC-5564 yet.** Wallets fetch a public feed, scan locally, and advance when two feeds agree; at current volume OMR costs servers more than it saves phones.\
> The published feed ran hours behind head, and the hybrid client for that gap is not yet live ([freshness](docs/freshness.md)).\
> [Decision](docs/shared-feed.md#decision)
<!-- /generated:decision -->

For wallet and SDK developers ([guidance](docs/chain-volume.md#wallet-guidance)) and RPC operators ([omissions](docs/rpc-recovery.md)).

Benchmark your device: [run it](https://xochi-fi.github.io/erc5564-scan-benchmark/), then submit.

## Findings

<!-- generated:findings -->
1. ScopeLift SDK scan per announcement: 0.48 ms (i7-13700K), 1.75 ms (Cortex-A76), 0.54 ms (iPhone 17 Pro), all JavaScriptCore ([scan cost](docs/scan-cost.md)).
2. 16,296 requests and 48 min of request time to backfill Base over keyless RPC ([chain volume](docs/chain-volume.md)).
3. Daybreak returned 0 of 48 known Base announcements without an error; a cross-check found all 48 ([RPC recovery](docs/rpc-recovery.md)).
4. 0.34 s for two feeds vs 6.9 s of RPC request, scan and verify time, replaying 68 Base windows ([shared feed](docs/shared-feed.md#feed-against-live-rpc)).
5. $435 a day buys 1M spam announcements on the dearest mainnet ([spam cost](docs/spam-cost.md)).
6. 0 wrong answers in 1,086 ERC-6538 lookups from 113 keyless endpoints ([sender lookup](docs/sender-lookup.md)).
7. Stealth-address gas adds under two cents over a token transfer; 33 of 55 spends link to a known address ([stealth gas](docs/stealth-gas.md)).
8. Seed-only restore reads both feeds in 65 GETs; unannounced tokens need a log rescan, 93,144 requests for the oldest Base address ([seed recovery](docs/seed-recovery.md)).
9. Name to stealth keys: 13 sequential requests in the SDK, 2 round trips batched; 3 of 4 name records match ERC-6538 ([name lookup](docs/name-lookup.md)).
<!-- /generated:findings -->

![Outcome per strategy, fault and endpoint](docs/figures/outcome-matrix.svg)

![Requests against announcements found](docs/figures/cost-frontier.svg)

![Scan time against announcements](docs/figures/scan-vs-volume.svg)
<sub>Marks: measured runs, Bun on the hosts and the count each browser ran; lines extend them.</sub>

[Scan cost](docs/scan-cost.md) · [Paged discovery](docs/paged-discovery.md) · [Chain volume](docs/chain-volume.md) · [Browser discovery](docs/browser-discovery.md) · [RPC recovery](docs/rpc-recovery.md) · [Shared feed](docs/shared-feed.md) · [Feed format](docs/feed-format.md) · [Spam cost](docs/spam-cost.md) · [Stealth gas](docs/stealth-gas.md) · [Device bench](docs/device-bench.md) · [Omission cause](docs/omission-cause.md) · [Freshness](docs/freshness.md) · [Real announcements](docs/real-announcements.md) · [Seed recovery](docs/seed-recovery.md) · [Sender lookup](docs/sender-lookup.md) · [Name lookup](docs/name-lookup.md) · [Methods](METHODS.md) · [Data](data/README.md)

## Hardware

Milliseconds per announcement on one thread. [Add your device](https://xochi-fi.github.io/erc5564-scan-benchmark/).

<!-- generated:hardware -->
| Machine | Runtime | SDK, ms | WASM, ms | native, ms | Speed-up |
| --- | --- | ---: | ---: | ---: | ---: |
| i7-13700K (Bazzite) | Bun (pinned) | 0.48 | 0.12 | 0.031 | 15.4× |
|  | Firefox 161.0 | 1.20 | 0.11 | - | 10.5× |
| iPhone 17 Pro | DuckDuckGo 27.2 | 0.54 | 0.087 | - | 6.2× |
| Cortex-A76 (Turing RK1) | Bun (pinned) | 1.75 | 0.43 | 0.17 | 10.5× |
<!-- /generated:hardware -->

## Quickstart

```sh
bun install --frozen-lockfile   # Bun version: packageManager in package.json
bun run check                   # tsc --noEmit
bun test                        # no network, no mocks
```

[MIT](LICENSE)
