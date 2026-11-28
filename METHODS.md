# Methods

## Test keys

**Every key and address in this repository is public, deterministic test material. Never fund them.**

## Terms and units

| Term | Meaning |
| --- | --- |
| announcement | One ERC-5564 `Announcement` event; a log in generated tables |
| page | One `eth_getLogs` response or feed file |
| window | A block range committed as one unit |
| provider, endpoint | An RPC operator; one of its URLs |
| catch-up | Scan from a checkpoint to head |
| cold rescan | Scan from the first block, no checkpoint |

## Discovery pipeline

Orange stages failed in the recorded runs. Green is the fix.

```mermaid
flowchart LR
  deploy["Announcer deploy block<br/>(chain volume)"] --> page["Page eth_getLogs<br/>over keyless RPC"]
  page -->|"range caps, archive limits,<br/>request budgets"| retrieval{{"Retrieval<br/>(chain volume, paged discovery)"}}
  page -->|"HTTP 429, CORS"| browser{{"Browser access<br/>(browser discovery)"}}
  page -->|"successful [] for real logs"| silent{{"Silent omission<br/>(chain volume, RPC recovery)"}}
  retrieval --> check["Cross-check two providers<br/>or two feeds"]
  browser --> check
  silent --> check
  check -->|"disagree: hold checkpoint"| page
  check -->|"agree"| scan["Local scan with viewing key<br/>(scan cost: cheap)"]
  scan --> verify["Verify receipt and balance<br/>(paged discovery)"]
  verify --> cursor["Advance checkpoint"]
  classDef fail fill:#eb6834,stroke:#eb6834,color:#ffffff
  classDef fix fill:#1baf7a,stroke:#1baf7a,color:#ffffff
  class retrieval,browser,silent fail
  class check fix
```

## Hosts and software

| Label in data | Hardware and OS | Pinning | Used for |
| --- | --- | --- | --- |
| `bazzite` | Desktop, Intel i7-13700K, 32 GB RAM, Bazzite 45 | Wallet on P-core threads 0,2,4,6; paged-discovery chain server on 8,10 | Scan-cost controls and profiles, all later experiments |
| `turing-node-1..3` | Turing Pi RK1 modules (Rockchip RK3588, Cortex-A76 cores 4–7), 8 GB (node 1) / 16 GB (nodes 2–3); kernels 5.10.160-rockchip (node 1), 6.1.0-1012-rockchip (node 2), 6.1.0-1025-rockchip (node 3) | `taskset -c 4-7`; paged-discovery wallet on 4–6, server on 7 | Scan cost (node 1), paged discovery, shared feed |
| Apple M1 | MacBook, Apple M1, 8 GiB RAM | none | Scan-cost initial sweep and retained-set control |

Bun 1.4.4 and the unmodified [`@scopelift/stealth-address-sdk`](https://github.com/ScopeLift/stealth-address-sdk) 1.0.0-beta.5 (`gitHead` [`88bcc27c`](https://github.com/ScopeLift/stealth-address-sdk/tree/88bcc27c3b6163080ee18f330dfd6336dc8bd2e2)). Browser runs use Chromium 150.0.7871.250 in Orca Electron 43.8.10 on `bazzite`.

### Submitted devices

<!-- generated:device-bench-devices -->
| Device | OS | Browser | JIT | SDK, ms per announcement | crypto, ms per announcement | WASM, ms per announcement |
| --- | --- | --- | --- | ---: | ---: | ---: |
| iPhone 17 Pro | iOS 18.7 | DuckDuckGo 27.2 | on | 0.54 | 0.54 | 0.087 |
| i7-13700K (Bazzite) | Linux | Firefox 161.0 | on | 1.20 | 1.20 | 0.11 |
<!-- /generated:device-bench-devices -->

## Live RPC

Live runs are read-only and keyless, from a residential IP in Europe.

| Experiment | Pacing per provider |
| --- | --- |
| Chain volume | ≤4 requests/s |
| Feed builds | ≤4 requests/s per host |
| RPC recovery | ≥270 ms between request starts |
| Other live runs | ≥275 ms between request starts |
| Weekly refresh | ≤4 requests/s per provider, hostnames of one operator together; ≤6,000 requests per endpoint set per chain |

### Weekly refresh

| Item | Rule |
| --- | --- |
| Refreshed | Chain-volume counts, rates and silent recheck ([table](docs/chain-volume.md#weekly-refresh)). All else, hardware timings included, is fixed. |
| Range | Last agreed block + 1 to the lower of two heads minus 15 min of blocks |
| Accept | Two endpoint sets with no provider in common return the same block, log index and tx hash. Otherwise the count holds. |
| Vantage | `--vantage`, or runner kind and Azure region; never an address |

## Browser runs

Start the experiment's server, then:

```sh
ORCA_CLI="${ORCA_CLI_COMMAND:-orca-ide}"
"$ORCA_CLI" tab profile create --label 'LABEL' --scope isolated --json
"$ORCA_CLI" tab create --url http://127.0.0.1:PORT/ --worktree current --profile PROFILE_ID --headless --json
```

The runner takes `"$ORCA_CLI"`, the page ID and a fresh output directory. Chromium calls providers directly, without credentials. One profile serves all samples, so caches can shorten later timings.

## Names in recorded data

| String | Where | Kept because |
| --- | --- | --- |
| `phase2-repeat-v1` | Default `--seed` of the paged-discovery sweep | Reproduces each recorded `plan.json` order |
| `phase2-wallet`, `phase2-paged-discovery`, `phase2-mainnet-fetch-only` | Paged-discovery result `kind` | Recorded files carry it |
| `erc5564-scan-benchmark/phase3 (…)` | Chain-volume User-Agent | Providers saw it in the recorded run |
| `phase4:base:browser:v1`, `phase6:base:v1` | Browser-discovery and shared-feed fixture seeds | Reproduce the recorded matches |
| `phone-bench` | Device bench before page v10 | Old pages and submissions; seed `phone-bench:v1` fixes the fixture digests |

## Synthetic fixtures

Scan cost and paged discovery use seeded synthetic announcements, 128 per block and one per transaction.

| Fixture | Recipient |
| --- | --- |
| `zero` | None; every announcement targets a decoy |
| `sparse` | Every `matchEvery`-th announcement (default 1,000) |

Verification compares ordered `(blockHash, transactionHash, logIndex)` with multiplicity against the sender schedule. View-tag counts come from the manifest, so loading does not warm ECDH. Seed `erc5564-scan-v1` gives byte-identical `announcements.jsonl`, pinned in [`manifest.json`](data/scan-cost/) and `prepare-fixtures.ts`.

## Scan cost

Each engine, mode and repetition runs in a fresh Bun process, in fixed order. `scanMs` times one complete scan, allocation and GC included, after loading and key setup.

| Engine or mode | What it does |
| --- | --- |
| `sdk` | Unmodified `getAnnouncementsForUser`, no sender filter or client |
| `crypto` | `checkStealthAddress`: ECDH and hash, then the view tag |
| `noble`, `wasm`, `native` | The same check ([`engines.ts`](src/shared/engines.ts)) on `@noble/secp256k1` 2.3.0 (the SDK's curve), `tiny-secp256k1` 2.2.5 (WASM) or `secp256k1` 5.0.2 (N-API); keccak256 from `@noble/hashes` 1.8.0 |
| threads | 2 or 4 Bun workers, one slice each; setup (`threadSetupMs`) outside `scanMs` |
| `full`, `incremental` | The whole array once (lost checkpoint, retained keys), or contiguous batches |

`processLifetimePeakRssBytes` includes imports. `syntheticRpcResponseBytes` is the uncompressed `{"jsonrpc":"2.0","id":1,"result":[...rawLogs]}`.

### Scan engines

| Setting | Use |
| --- | --- |
| `scripts/scan-engines.sh bazzite\|turing\|smoke` | Pinned run of every engine and thread count between 100k `crypto` controls; `scripts/record-scan-engines.sh RUN LABEL` records it |
| `REUSE_FIXTURES` | Fixture directories, SHA256-checked |
| `secp256k1` addon | x86-64: prebuild. aarch64: built by `bun install` (`trustedDependencies`) |

### Profiling

`bun run profile` samples with JavaScriptCore every 20 ms and records `node:v8` GC events; on Linux, pass `--native-seconds 0`. GC durations include concurrent phases ([native observer](https://github.com/oven-sh/bun/blob/38afee6c84fc/src/jsc/bindings/NodeV8.h)), so their sum is not stop-the-world time. `--scan-count 100000` scans a prefix of a larger fixture.

## Paged discovery

The wallet uses the scan-cost fixtures and engines.

| Part | Method |
| --- | --- |
| Chain server | Serves a SHA256-checked fixture over JSON-RPC, capped at head, with synthetic receipts and balances; a control port off the measured path moves the head |
| Link | One FIFO link per direction: delivery = max(arrival, link free) + bytes/bandwidth + one-way latency |
| Wallet | A fresh Bun process per sample, one page resident. Per page: `eth_getLogs`, viem `decodeEventLog`, scan, verify, checkpoint by atomic rename. A candidate needs receipt status 1, the announced block and announcement, and a stealth balance covering the amount. |
| Sweep | Per page size a catch-up (to head minus `--catchup-blocks`, then head) and a cold rescan; load, swap, thermals, CPU MHz and PSI around each sample |

| Profile | RTT | Down | Up |
| --- | --- | --- | --- |
| `none` | 0 (loopback) | unlimited | unlimited |
| `lan` | 1 ms | 1 Gbit/s | 1 Gbit/s |
| `public` | 100 ms | 50 Mbit/s | 20 Mbit/s |

| Field | Covers |
| --- | --- |
| `networkS` | `eth_blockNumber` and every `eth_getLogs`, send to last body byte, no parsing |
| `scanS` | The engine per page (`batchSize 0`) |
| `verifyS` | Receipt and balance round trips (`verifyNetworkS`) and local checks |
| `otherS` | Checkpoints and loop; parts sum to `totalS` |
| `wireDownMiB`, `wireUpMiB` | TCP payload with HTTP headers, no framing or TLS; `bodyMiB` is JSON-RPC bodies |
| `chainRssMiB` | Server RSS at sample end |

After the timers stop, each sample is checked against the fixture oracle.

### Host runner

`scripts/paged-discovery.sh PLAN` runs the check, tests, fixtures and a sweep, and archives the run.

| Setting | Use |
| --- | --- |
| Plan | `bazzite`, `turing`, `smoke` or a [repeat plan](src/paged-discovery/matrix/) |
| `REUSE_NODE_MODULES`, `REUSE_FIXTURES`, `BUN` | Same-lockfile project; SHA256-checked fixtures; Bun binary |
| `REPETITIONS`, `FIRST_REPETITION`, `SEED` | Repeats, first repeat number, seed prefix |
| `HOST_LABEL`, `WALLET_CPUS`, `CHAIN_CPUS`, `CONTROL_CPUS` | `bazzite*` plans default to the [Bazzite pinning](#hosts-and-software); others to the hostname, unpinned |
| `COOLDOWN_C` | Max thermal zone before each sample; 70 °C for `repeat-turing` |
| `HOST_GATE`, `ALLOW_BUSY_HOST` | Gate (default for `repeat-bazzite*`), or run anyway and log it |
| `GATE_MIN_AVAILABLE_GIB`, `GATE_MAX_SWAP_PAGES_PER_S`, `GATE_MAX_PSI_AVG60` | 8 GiB, 100 pages/s, PSI some avg60 1.0 |

## Spam cost

| Quantity | Source |
| --- | --- |
| Direct gas | `eth_estimateGas` of `announce`, 33-byte ephemeral key, 1-byte metadata |
| Batched gas | State override: a loop contract calls it 1 and 101 times; marginal gas plus the fixed cost over 1,000 |
| Fee per gas | Median base fee and 10th-percentile tip, last 1,024 blocks (`eth_feeHistory`) |
| L1 fee | OP Mainnet, Base: `GasPriceOracle.getL1Fee` of one call over 1,000. Arbitrum: in `eth_estimateGas` |
| Block gas | Latest `gasLimit` × blocks per day; not a cap on Arbitrum |
| Price | One CoinGecko quote |

## Commands

Runs write under ignored `results/` or `work/` and exit nonzero on an oracle miss. After changing `data/`, regenerate; CI fails on stale output.

```sh
bun run figures
bun run tables
```

## Caveats for synthetic experiments

- Synthetic density far exceeds [mainnet density](docs/paged-discovery.md#mainnet-probe).
- The link model has no TLS, compression, provider time, rate limits, jitter or loss. `public` is a what-if, not a provider measurement.
- Fetch, scan and verify run sequentially. A pipelined wallet could hide up to min(network, scan).
- n = 3 is too small for confidence intervals.
- CLI runs only. Browser and mobile timings differ.
