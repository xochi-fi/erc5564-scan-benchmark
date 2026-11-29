# ERC-5564 scan benchmark

<!-- generated:decision -->
> **No OMR for ERC-5564 yet.** Wallets fetch a public feed, scan locally, and advance when two feeds agree.\
> At current volume OMR costs servers more than it saves phones.\
> The feed-plus-tail client is a tested state model, not a live client; its tail saw no real announcements in 1,049 live polls.\
> [Decision](docs/shared-feed.md#decision)
<!-- /generated:decision -->

For wallet and SDK developers ([guidance](docs/chain-volume.md#wallet-guidance)) and RPC operators ([omissions](docs/rpc-recovery.md)).

Benchmark your device: [run it](https://xochi-fi.github.io/erc5564-scan-benchmark/), then submit.

## Findings

<!-- generated:findings -->
1. ScopeLift SDK on @noble/secp256k1, per announcement: 0.48 ms on i7-13700K, Bun (JavaScriptCore); 1.75 ms on Cortex-A76, Bun (JavaScriptCore); 0.54 ms on iPhone 17 Pro, DuckDuckGo (JavaScriptCore). libsecp256k1 is faster by i7-13700K Bun 3.9× WASM, 15.4× native; Cortex-A76 Bun 4.1× WASM, 10.5× native; iPhone 17 Pro DuckDuckGo 6.2× WASM. SDK n=2 per host at 100k, 2026-11-28.
2. 16,296 requests and 48 min of summed request time: keyless Base backfill, 2026-11-26, one run, not counting the 633-request probe that chose the endpoints. Paced wall time 28 min over 4 workers, 57% of it idle. Other chains take seconds.
3. 0 of 48: Base announcements Daybreak returns, without error, in 68 replayed 1,000-block windows (2026-11-26, one run per strategy). Two providers recover all.
4. 0.34 s vs 6.9 s to replay 68 selected 1,000-block Base windows (48 announcements): one feed on two hosts, 36 GETs (n=9, 2026-11-28), against one RPC provider's 71 POSTs without pacing (n=3, 2026-11-27). The published feed's full history: 65 GETs and 6.9 s for 7 chains, one after another (2026-11-28).
5. $435 a day buys 1M batched spam announcements on the dearest of 7 measured chains (Ethereum, one fee snapshot, 2026-11-28).
6. 0 wrong and 0 empty in 1,086 answers to a sender's ERC-6538 lookup from 113 of 149 keyless endpoints; the other 568 calls errored (2026-11-28).
7. Gas for a stealth address costs under two cents on Ethereum at the 2026-11-28 median fee (0.046 gwei); the dearest option passes two cents above 0.048 gwei, and that 1,024-block window ran 0.034–0.066 gwei. 33 of 55 spends link to a known address, 14 under the 2023 study's two heuristics; 23 payers, one with 17.
8. Seed-only restore gets announcements, payments and native balances in seconds. Tokens no announcement names reached 36 of 315 addresses on 5 fully scanned mainnets (2026-11-28; Base 1 of 382 in 0.08% of its history); a Base log rescan of the oldest address is 93,144 requests, about 2.7 h of request time (7.3 h paced).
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
