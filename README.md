# ERC-5564 scan benchmark

> **No OMR for ERC-5564 yet.** Wallets fetch a public feed, scan locally, and advance when two feeds agree.\
> At current volume OMR costs servers more than it saves phones.\
> [Decision](docs/shared-feed.md#decision)

For wallet and SDK developers ([guidance](docs/chain-volume.md#wallet-guidance)) and RPC operators ([omissions](docs/rpc-recovery.md)).

Benchmark your device: [run it](https://xochi-fi.github.io/erc5564-scan-benchmark/), then submit.

## Findings

1. 0.5 ms (i7-13700K), 0.54 ms (iPhone 17 Pro), 1.7 ms (Cortex-A76) per announcement with the ScopeLift SDK, 6–15× less with WASM or native libsecp256k1: scanning is cheap.
2. 28 min, 16,296 requests: keyless Base backfill. Other chains take seconds.
3. 0 of 48: Base announcements Daybreak returns, without error. Two providers recover all.
4. 0.34 s vs 6.9 s: cold rescan, two remote feeds vs live RPC without pacing.
5. $435 a day buys 1M spam announcements on any measured chain.
6. 0 wrong answers from 149 keyless endpoints to a sender's ERC-6538 lookup.
7. Gas for a stealth address costs under two cents; the destination and the relayer are what link it.
8. Seed-only restore: announcements, payments and native balances in seconds; tokens no announcement names take a 7.3 h log rescan per Base address.

![Outcome per strategy, fault and endpoint](docs/figures/outcome-matrix.svg)

![Requests against announcements found](docs/figures/cost-frontier.svg)

![Scan time against announcements](docs/figures/scan-vs-volume.svg)
<sub>Marks: measured runs, pinned Bun on the hosts, a browser on the iPhone; lines extend them.</sub>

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
