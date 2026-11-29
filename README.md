# ERC-5564 scan benchmark

<!-- generated:decision -->
> **No OMR for ERC-5564 yet.** Wallets fetch a public feed, scan locally, and advance when two feeds agree.\
> At current volume OMR costs servers more than it saves phones.\
> The feed ran 7.8–13.5 h behind mainnet heads before each publish (3 cycles, 2026-11-28 to 29); the RPC tail for that gap is a tested state model, not a live client.\
> [Decision](docs/shared-feed.md#decision)
<!-- /generated:decision -->

For wallet and SDK developers ([guidance](docs/chain-volume.md#wallet-guidance)) and RPC operators ([omissions](docs/rpc-recovery.md)).

Benchmark your device: [run it](https://xochi-fi.github.io/erc5564-scan-benchmark/), then submit.

## Findings

<!-- generated:findings -->
1. ScopeLift SDK scan per announcement: 0.48 ms (i7-13700K, Bun), 1.75 ms (Cortex-A76, Bun), 0.54 ms (iPhone 17 Pro, DuckDuckGo), all JavaScriptCore (2026-11-28; hosts n=2 at 100k, phone n=1 at 10k).
2. 16,296 requests and 48 min of summed request time backfilled Base over keyless RPC (2026-11-26, one run; 28 min paced over 4 workers).
3. Daybreak returned 0 of 48 known Base announcements in 68 replayed 1,000-block windows without an error; two providers cross-checked found 48 (2026-11-26, one run each).
4. 0.34 s wall for two byte-identical feeds from one commit, on two hosts, vs 6.9 s of RPC request, scan and verify time, pacing subtracted, over 68 Base windows (i7-13700K; n=9, n=3; 2026-11-27 to 28).
5. $435 a day buys 1M batched spam announcements on the dearest of 6 priced mainnets (Ethereum, one fee snapshot, 2026-11-28).
6. 0 wrong or wrongly empty among 1,086 ERC-6538 lookup answers from 113 of 149 keyless endpoints; 568 calls errored (2026-11-28).
7. A stealth address's gas adds under two cents over a plain token transfer on Ethereum (2026-11-28 fee); 33 of 55 spends link to a known address (23 payers, to 2026-11-28).
8. Seed-only restore reads both published feeds in 65 GETs for 7 chains; unannounced tokens reached 36 of 315 addresses on 5 fully scanned mainnets, and a Base log rescan for them is 93,144 requests per address (2026-11-28).
<!-- /generated:findings -->

![Outcome per strategy, fault and endpoint](docs/figures/outcome-matrix.svg)

![Requests against announcements found](docs/figures/cost-frontier.svg)

![Scan time against announcements](docs/figures/scan-vs-volume.svg)
<sub>Marks: measured runs, Bun on the hosts and the count each browser ran; lines extend them.</sub>

[Scan cost](docs/scan-cost.md) · [Paged discovery](docs/paged-discovery.md) · [Chain volume](docs/chain-volume.md) · [Browser discovery](docs/browser-discovery.md) · [RPC recovery](docs/rpc-recovery.md) · [Shared feed](docs/shared-feed.md) · [Feed format](docs/feed-format.md) · [Spam cost](docs/spam-cost.md) · [Stealth gas](docs/stealth-gas.md) · [Device bench](docs/device-bench.md) · [Omission cause](docs/omission-cause.md) · [Freshness](docs/freshness.md) · [Real announcements](docs/real-announcements.md) · [Seed recovery](docs/seed-recovery.md) · [Sender lookup](docs/sender-lookup.md) · [Methods](METHODS.md) · [Data](data/README.md)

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
