# Methods

## Terms and units

| Term | Meaning |
| --- | --- |
| test keys | **Every key and address in this repository is public, deterministic test material. Never fund them.** |
| announcement | One ERC-5564 `Announcement` event; a log in generated tables |
| page | One `eth_getLogs` response or feed file |
| window | A block range committed as one unit |
| provider, endpoint | An RPC operator; one of its URLs |
| catch-up | Scan from a checkpoint to head |
| cold rescan | Scan from the first block, no checkpoint |
| full history | The endpoint accepts a page from the deploy block, even if it omits announcements |

## Discovery pipeline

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
| `bazzite` | i7-13700K (Bazzite): desktop, Intel i7-13700K, 32 GB RAM, Bazzite 45 | Wallet on P-core threads 0,2,4,6; paged-discovery chain server on 8,10 | Scan-cost controls and profiles, all later experiments |
| `turing-node-1..3` | Cortex-A76 (Turing RK1): Turing Pi RK1 modules (Rockchip RK3588, Cortex-A76 cores 4–7), 8 GB (node 1) / 16 GB (nodes 2–3); kernels 5.10.160-rockchip (node 1), 6.1.0-1012-rockchip (node 2), 6.1.0-1025-rockchip (node 3) | `taskset -c 4-7`; paged-discovery wallet on 4–6, server on 7 | Scan cost (node 1), paged discovery |
| `iPhone 17 Pro` (device bench) | iPhone 17 Pro: iOS 18.7, DuckDuckGo 27.2, in-browser runs of seconds | none | Device bench; the phone in the scan figures |
| Apple M1 | Apple M1 (MacBook): 8 GiB RAM | none | Scan-cost initial sweep and retained-set control |
| Software | Bun 1.4.4, unmodified [`@scopelift/stealth-address-sdk`](https://github.com/ScopeLift/stealth-address-sdk) 1.0.0-beta.5 ([`88bcc27c`](https://github.com/ScopeLift/stealth-address-sdk/tree/88bcc27c3b6163080ee18f330dfd6336dc8bd2e2)); browser runs in Chromium 150.0.7871.250, Orca Electron 43.8.10 | | |

Submitted devices and host rates: [README hardware table](README.md#hardware).

## Live RPC

| Experiment | Pacing per provider |
| --- | --- |
| All | Read-only, keyless, from a residential IP in Europe |
| Chain volume | ≤4 requests/s |
| Feed builds | ≤4 requests/s per host |
| RPC recovery | ≥270 ms between request starts |
| Other live runs | ≥275 ms between request starts |
| Stealth gas | ≥275 ms between request starts; retries after 2–64 s on HTTP 429 or 5xx |
| Base rescan request sample, feed publish lag | ≥500 ms between request starts |
| Weekly refresh | ≤4 requests/s per provider, hostnames of one operator together; ≤6,000 requests per endpoint set per chain |
| Live freshness | ≥500 ms between request starts per operator, ≤45 requests per poll. No retries, except a tail range the endpoint rejects as too wide (narrowed, the span kept) and then one fallback endpoint; after a 429 an operator gets nothing more that poll. Every 10 min from 2026-11-29T21:47Z to 2026-12-06T21:50Z on Cortex-A76 (Turing RK1) node 3, little core 1; revised 2026-11-29 (lines with `v` 2 name their `code`) |

### Weekly refresh

| Item | Rule |
| --- | --- |
| Refreshed | Chain-volume counts, rates and silent recheck ([table](docs/chain-volume.md#weekly-refresh)); ERC-6538 registrations ([sender lookup](docs/sender-lookup.md)); the name census ([name lookup](docs/name-lookup.md)). All else, hardware timings included, is fixed. |
| Range | Last agreed block + 1 to the lower of two heads minus 15 min of blocks |
| Accept | Two endpoint sets with no provider in common return the same block, log index and tx hash. Otherwise the count holds. |
| Vantage | `--vantage`, or runner kind and Azure region; never an address |
| Feed check | Each count against the `feed` branch's agreed rows up to the lower checked block, one row per chain every run: same rows, differs, or skipped with the reason; the feed copy read is recorded. A difference, a skip or a feed more than a day of blocks behind goes to the pull request for review |
| Suspect hosts | A host a re-ask caught answering a log-bearing window short or empty leaves the chain-volume refresh's and recheck's endpoint sets (the ERC-6538 step ranks its own) and is rechecked weekly at that window, counted as known announcements missing of those asked |
| Base sets | Fixed: two 1,000-block providers, one per set; with the re-ask suspect left out, the automatic split leaves only rate-limited or narrow endpoints in one set, too few blocks a request for a week of Base |
| Old snapshots | A dated `.json` in `refresh/` is an error: a run of the code before 2026-11-30 overlaps the newer `.jsonl`; close its pull request and rerun |
| Reconcile again | `bun run chain-volume:reconcile --date D`: the feed check for a snapshot taken without one, marked as checked after the run |
| Figure ticks | Per chain, the larger of the refresh count and the [feed](docs/feed-format.md)'s agreed count. Both count only what two provider sets agreed on, so each is a lower bound. Dated by the later source; a feed count by when its agreed block last increased (`advancedAt`). |

## Browser runs

```sh
bun x playwright install chromium   # once
```

| Item | Rule |
| --- | --- |
| Runner | Opens the served page in headless Playwright Chromium and records the driver in `run.json` (rpc-recovery: `run-<suite>.json`), after the experiment's server starts |
| Rerun under Playwright, 2026-11-29 | rpc-recovery's fixture suite; browser-discovery's controls and one fresh and one resume sample against the loopback replay of its reference. Neither live suite |
| Recorded samples | Made in Orca's Electron Chromium 150 before the Playwright runner; a rerun records its own browser |
| Network | Chromium calls providers directly, without credentials |
| Caches | One profile serves all samples, so caches can shorten later timings |

### Browser discovery

| Item | Value |
| --- | --- |
| Port, revision | 8764, `9ba009890e71f3509489ffe5365cbc733264bf6f` |
| Replay | Port 8766: the first reference capture's answers, logs filtered by range; `browser-discovery ... replay` sends nothing to a provider |
| Range | Base blocks 62,241,130–62,246,129, 500-block pages; resume from block 62,244,130 |
| Canonical announcements | 2, in the resume range; PublicNode and Tenderly agree ([reference](data/browser-discovery/reference.json)) |
| Synthetic matches and decoys | 2 each, blocks 62,244,879 and 62,245,879; every completed run finds both |
| Catch-up timer | Checkpoint read to final write |
| Browser fetch timer | Fetch start to body read, preflight included |

### RPC recovery

| Item | Rule |
| --- | --- |
| Port | 8784 |
| Single RPC | Commits any successful page |
| Cross-check | Commits on two agreeing responses; calls a third provider on an error or disagreement |
| Reference | Tenderly and Sentio, in 1,000- and 613-block steps, agree on head hash, chain ID and all 48 receipt-checked identities |
| Faults | Loopback replay of the frozen reference, one path per provider |
| POSTs | Include startup calls to every provider |

## Names in recorded data

| String | Where | Kept because |
| --- | --- | --- |
| `phase2-repeat-v1` | Default `--seed` of the paged-discovery sweep | Reproduces each recorded `plan.json` order |
| `phase2-wallet`, `phase2-paged-discovery`, `phase2-mainnet-fetch-only` | Paged-discovery result `kind` | Recorded files carry it |
| `erc5564-scan-benchmark/phase3 (…)` | Chain-volume User-Agent | Providers saw it in the recorded run |
| `phase4:base:browser:v1`, `phase6:base:v1` | Browser-discovery and shared-feed fixture seeds | Reproduce the recorded matches |
| `phone-bench` | Device bench before page v10 | Old pages and submissions; seed `phone-bench:v1` fixes the fixture digests |

## Synthetic fixtures

| Fixture | Recipient |
| --- | --- |
| All | Seeded synthetic announcements, 128 per block, one per transaction |
| `zero` | None; every announcement targets a decoy |
| `sparse` | Every `matchEvery`-th announcement (default 1,000) |
| Verification | Ordered `(blockHash, transactionHash, logIndex)` with multiplicity against the sender schedule |
| Seed | `erc5564-scan-v1`: byte-identical `announcements.jsonl`, pinned in [`manifest.json`](data/scan-cost/) and `prepare-fixtures.ts`; view-tag counts come from the manifest, not ECDH |

## Scan cost

| Engine or mode | What it does |
| --- | --- |
| All | A fresh Bun process per run, fixed order; `scanMs` is one scan with allocation and GC, after loading |
| `sdk` | Unmodified `getAnnouncementsForUser`, no sender filter or client |
| `crypto` | `checkStealthAddress`: ECDH and hash, then the view tag |
| `noble`, `curves`, `wasm`, `native` | The same check ([`engines.ts`](src/shared/engines.ts)) on `@noble/secp256k1` 2.3.0 (the SDK's curve), `@noble/curves` 1.9.1 (as in outside JS figures), `tiny-secp256k1` 2.2.5 (WASM) or `secp256k1` 5.0.2 (N-API); keccak256 from `@noble/hashes` 1.8.0 |
| `--view-tag off` | A fast engine derives every address, as a contract without view tags (Umbra) requires |
| threads | 2 or 4 Bun workers, one slice each; setup (`threadSetupMs`) outside `scanMs` |
| `full`, `incremental` | The whole array once (lost checkpoint, retained keys), or contiguous batches |
| `processLifetimePeakRssBytes`, `syntheticRpcResponseBytes` | Includes imports; the uncompressed `{"jsonrpc":"2.0","id":1,"result":[...rawLogs]}` |

### Scan engines

| Setting | Use |
| --- | --- |
| `scripts/scan-engines.sh bazzite\|turing\|smoke` | Pinned run of every engine and thread count between 100k `crypto` controls; `scripts/record-scan-engines.sh RUN LABEL` records it |
| `REUSE_FIXTURES` | Fixture directories, SHA256-checked |
| `secp256k1` addon | x86-64: prebuild. aarch64: built by `bun install` (`trustedDependencies`) |

### Runtimes

| Item | Rule |
| --- | --- |
| Runner | `scripts/runtime-engines.sh`: a 100k Bun `crypto` control before and after, between them one runtime's engines, 3 fresh processes per engine and fixture |
| Node | Official 22.23.5, 24.22.3 and 26.13.1 (LTS) Linux tarballs, SHASUMS256-checked; `--expose-gc`; [`node-resolve.mjs`](src/shared/node-resolve.mjs) adds the `.js` the SDK's ESM build omits |
| Fixtures | i7-13700K: 100k zero and sparse. Cortex-A76 node 1: 10k zero and sparse, and 100k zero for the SDK under Node 26 |
| Gate | Waits for 8 GiB available (4 GiB on node 1), at most 100 swap pages/s over 10 s and memory PSI avg60 at most 1.0, never overridden |
| Accepted | A run counts when both controls sit within 5% of 480 µs (i7-13700K) or 1.76 ms (Cortex-A76 node 1). Four i7 runs that missed it were rerun; the Node 24 SDK cell, whose sparse samples swapped up to 87k pages and ran 11% slow, was rerun alone. The Node 24 and 26 curves cells (`node24-b`, `node26-e`) swapped 92k and 95k pages and were kept: one sample ran 7% slow, the medians hold. Each sample keeps its swap count |
| Chromium | Playwright 1.61.1's headless Chromium 149.0.7827.55 in `mcr.microsoft.com/playwright:v1.61.1-noble`, [`browser-run.mjs`](src/device-bench/browser-run.mjs) on the page from `device-bench:serve`, `taskset -c 0,2,4,6`, 3 full runs |
| Hermes | [facebook/hermes](https://github.com/facebook/hermes/tree/68272abc6b3079246c1972be443f595be07dde08) `260318099.0.0-stable` (React Native 0.88.1 ships `hermes-compiler` 260318099.0.5), Release, `HERMESVM_ALLOW_JIT=0` (the default); the page's scan and fixture bundled by [`hermes.ts`](src/device-bench/hermes.ts), `hermesc -O -Xasync-generators`; Cortex-A76 node 3, `taskset -c 4-7` |

### Profiling

| Item | Rule |
| --- | --- |
| Sampler | JavaScriptCore every 20 ms, `node:v8` GC events; on Linux, `--native-seconds 0` |
| GC durations | Include concurrent phases ([native observer](https://github.com/oven-sh/bun/blob/38afee6c84fc/src/jsc/bindings/NodeV8.h)), so their sum is not stop-the-world time |

## Paged discovery

| Part | Method |
| --- | --- |
| Chain server | A SHA256-checked scan-cost fixture over JSON-RPC, synthetic receipts and balances; results checked against the fixture oracle |
| Link | One FIFO link per direction: delivery = max(arrival, link free) + bytes/bandwidth + one-way latency |
| Wallet | A fresh Bun process per sample, one page resident: `eth_getLogs`, decode, scan, verify, checkpoint. A candidate needs receipt status 1, the announced block and a stealth balance covering the amount. |

| Profile | RTT | Down | Up |
| --- | --- | --- | --- |
| `none` | 0 (loopback) | unlimited | unlimited |
| `lan` | 1 ms | 1 Gbit/s | 1 Gbit/s |
| `public` | 100 ms | 50 Mbit/s | 20 Mbit/s |

| Field | Covers |
| --- | --- |
| `networkS` | `eth_blockNumber` and every `eth_getLogs`, send to last body byte, no parsing |
| `verifyS` | Receipt and balance round trips (`verifyNetworkS`) and local checks |
| `wireDownMiB`, `wireUpMiB` | TCP payload with HTTP headers, no framing or TLS; `bodyMiB` is JSON-RPC bodies |
| `tainted` | A 2 s interval above 100 swap pages/s or PSI avg10 1.0; 21 of 23 flagged samples within −0.3% to +2.0% of peers |

### Host runner

| Setting | Use |
| --- | --- |
| `scripts/paged-discovery.sh PLAN` | Check, tests, fixtures, sweep, archive; PLAN is `bazzite`, `turing`, `smoke` or a [repeat plan](src/paged-discovery/matrix/) |
| `REUSE_NODE_MODULES`, `REUSE_FIXTURES`, `BUN`, `REPETITIONS`, `FIRST_REPETITION`, `SEED` | Reuse and repeat options |
| `HOST_LABEL`, `WALLET_CPUS`, `CHAIN_CPUS`, `CONTROL_CPUS` | `bazzite*` plans default to the [i7-13700K pinning](#hosts-and-software); others to the hostname, unpinned |
| `COOLDOWN_C` | Max thermal zone before each sample; 70 °C for `repeat-turing` |
| `HOST_GATE`, `ALLOW_BUSY_HOST`, `GATE_*` | Gate, default for `repeat-bazzite*`: 8 GiB available, 100 swap pages/s, PSI some avg60 1.0 |

## Spam cost

| Quantity | Source |
| --- | --- |
| Direct gas | `eth_estimateGas` of `announce`, 33-byte ephemeral key, 1-byte metadata |
| Batched gas | State override: a loop contract calls it 1 and 101 times; marginal gas plus the fixed cost over 1,000 |
| Fee per gas | Median base fee and 10th-percentile tip, last 1,024 blocks (`eth_feeHistory`) |
| L1 fee | OP Mainnet, Base: `GasPriceOracle.getL1Fee` of one call over 1,000. Arbitrum: in `eth_estimateGas` |
| Block gas | Latest `gasLimit` × blocks per day, block time from the first and last freshness headers; not a cap on Arbitrum |
| Price | One CoinGecko quote |

## Chain volume

| Item | Rule |
| --- | --- |
| Contract, User-Agent | Announcer `0x55649E01B5Df198D18D95b5cc5051630cfD45564`; `erc5564-scan-benchmark/phase3 (public keyless log-retrieval study)` ([why](#names-in-recorded-data)) |
| Probe-informed | Largest measured span first; pages adapt from 10,000 blocks, up to eight endpoints |
| List-order | Chainlist order, same paging |
| Parallel (Base only) | Four workers over Pocket, two Tenderly hostnames, thirdweb and Sentio; 64 resumable chunks |
| Provenance | Backfills, rechecks and weekly refreshes record which host answered each run of windows (`served`); refresh snapshots before 2026-11-30 predate it |
| Recheck | `bun run chain-volume:recheck`: one range again from two disjoint endpoint sets, named hosts left out; agreed rows join the baseline. A failed run never replaces an agreed one |
| Re-ask | `bun run chain-volume:reask`: each named host, ≤1 request/s, windows of 100, 1,000 and 10,000 blocks (up to its probed cap) around known rows, several rounds. The file keeps every answer (complete, short, empty or error) of a host that answered short or empty, and counts per host, kind and window for the rest |
| Candidates | chainlist.org [`rpcs.json`](https://chainlist.org/rpcs.json) of 2026-11-26T14:02Z (`bd7786b2…0996a`) without keyed, templated, websocket and MEV endpoints |
| Consistency | Each full-history endpoint twice around three known announcements per chain; the error classifier is tested on 139 [recorded messages](test/fixtures/chain-volume/rpc-errors.json) |

## Omission cause

| Item | Rule |
| --- | --- |
| Queries | Provider and Tenderly: block header, receipt, Announcer logs over 1, 50 and 1,000 blocks and by block hash, the Announcement topic without an address, every Transfer log in the block, and USDC's |

## Freshness

| Item | Rule |
| --- | --- |
| Headers | `latest` and `finalized` every 12 s for 30 min, one keyless endpoint per chain; each sample polls the Announcer tail from finalized + 1 to latest |
| Publish lag | Per `feed` branch commit, the lower finalized block of feeds A and B and its block time; staleness is head time minus it, just before the next commit and when measured, through raw.githubusercontent.com and jsDelivr |

## Sender lookup

| Item | Rule |
| --- | --- |
| Contract | ERC-6538 registry `0x6538E6bf4B0eBd30A8Ea093027Ac2422ce5d6538`; deploy block from Blockscout's creation transaction or `eth_getCode` bisection, with code at it and none one block earlier on two providers |
| Registrations | `StealthMetaAddressSet` logs, deploy block to head, from the probe-informed endpoints; Blockscout and Routescan where they answer |
| Cross-check | Any provider other than the one that served the first pass, 48 resumable chunks, one worker per provider |
| Lookups | Every probed endpoint, each target twice: up to five latest entries, a scheme-1 registrant asked for scheme 2, an unregistered address; a 429 or a 10 s stall is an error, not retried |
| CORS | `OPTIONS` preflight from `http://127.0.0.1:8764` |
| ENS | Recorded on 2026-11-28 in `chains.json`; names are now measured in [name lookup](#name-lookup) |

## Name lookup

| Item | Rule |
| --- | --- |
| Systems | ENS through the Universal Resolver `0xeeeeeeee14d718c2b47d9923deab1335e144eeee`; Wei Name Service NameNFT `0x0000000000696760E15f265e828DB644A0c242EB` (.wei); Gwei Name Service NameNFT `0x9D51D507BC7264d4fE8Ad1cf7Fe191933A0a81d6` (.gwei); Ethereum mainnet |
| Census logs | NameNFT `NameRegistered` (also fired for subnames), `NameRenewed`, `SubdomainRegistered`, `PrimaryNameSet`, `Transfer` from each deploy block. On any address since block 9,380,380: `TextChanged` (both signatures) and ENSIP-24 `DataChanged` keyed `stealth-address-scheme-1`, `stealth-meta-address[1]`, `com.opaque.meta` or `stealth-meta-address[1][<coinType>]` for coin types 60, 2147483648 and the five L2s. Set A: Tenderly. Set B, no provider in common: the NameNFT events in full; the record keys from block 24,000,000 on the NameNFTs and the three ENS Public Resolvers only, since some backends refuse a filter without an address |
| Weekly census | At most 6,000 HTTP attempts, 429 retries included. Exit 3: the sets disagree; exit 4: set B could not be read; both keep the previous counts. Any other exit, or the 45-minute step limit, is reported as a failure. Logs carry counts only |
| Census reads | Multicall3 at the census block: `expiresAt` (renewals included), `resolve`, `reverseResolve`. Each record's value against `stealthMetaAddressOf(resolved, 1)` on mainnet |
| Stranded | The registry points the record's node at a resolver other than the one that emitted it, so resolution never reads it; its value is compared all the same |
| Registrants | Latest entry per chain, registrant and scheme in [registrations](data/sender-lookup/registrations.csv) as recorded by sender lookup; an address counts when one is live, any scheme, Sepolia included. ENS primary names by `UR.reverse(address, 60)` |
| Since baseline | From the first census block: top-level names that reach a holder other than their last non-zero one, by transfer or by a mint after a burn (re-registration); of those, the ones whose previous holder has a live valid scheme-1 entry on a mainnet; and renewals. Counts only |
| Hand-over after entry | Names resolving to a mainnet scheme-1 registrant whose last hand-over block is later than the entry's; ENS: BaseRegistrar transfers of second-level names, NameWrapper transfers not seen. Derived: a buyer who registered keys first counts too |
| Lapsed .eth | BaseRegistrar `NameRegistered` in two 1,800-block (six-hour) windows, 365 + 45 and 365 + 135 days before the census block, still expired at it; resolves = the registry's resolver returns a nonzero `addr` |
| Labels | ENSIP-15 by viem `normalize` over top-level labels; shared labels by first registrant; `.eth` side through `UR.resolve` |
| Public names | `ur.integration-tests.eth`, `eth.wei`, `gns.gwei`: no stealth record, no entry |
| Found names | At run time, at one block: .wei and .gwei names with a stealth text record, or resolving to an address whose latest scheme-1 entry on one of the SDK's five chains has valid keys; ENS primary names of those addresses. Sorted by a hash of the name, at most 24. `lookup.json` keeps the block, candidates by system and reason, whether the cap bound and a SHA-256 of the sorted names; nothing else about them is written or logged. Grouped by the first SDK chain with an entry |
| Reference | Two providers agreeing on address, text and Ethereum entry; both are also scored |
| Probed modes | Every chain-id-checked Ethereum endpoint, Ethereum registry only. Sequential: three `eth_call` in turn. Batched: Multicall3 of address and text, then the registry. Parallel: address and text at once, then the registry, 2 s deadline. 9 rounds for the public names, 1 for found names. ms: sum of the awaited fetch times |
| SDK endpoints | The widget's fallback lists, paced per host. Replays of `resolveRecipient` by this harness (Bun, viem, wagmi's default Multicall3 batching, retries and timeouts, payment chain 1) at [`e7c70fc`](https://github.com/xochi-fi/xochi-sdk/blob/e7c70fca04f556ea5755914a00531dfd2870029b/packages/widget/src/lib/recipient/index.ts) and [`e541fca`](https://github.com/xochi-fi/xochi-sdk/blob/e541fca6796df5c72f51e3e3c872165f09b9550c/packages/widget/src/lib/recipient/index.ts), before PR 272. The run reads SDK main's head and stops if `recipient/index.ts`, `wagmi.ts` or `stealthRecipient.ts` there differs from the blob the replay mirrors; the publicly known spending keys are read from main's `stealth-receive.ts` and refused, as the SDK does. Every replayed call is awaited in turn, so round trips equal requests. With no entry the replay sends the resolved address to all five chains' providers; it stops on the first valid entry. The avatar text is read; the avatar fetch is neither sent nor counted |
| Batched, same five chains | Multicall3 of address and text on Ethereum, then the five registries at once; first valid entry in the SDK's order. Fetches and round trips counted as sent |
| SDK-endpoint timing | Median per name of wall time less pacing waits, for the replays and the batched mode alike; it includes viem's encoding and any retry delay |
| Verdicts | Error: HTTP or RPC error, 10 s timeout or past the deadline. Wrong: a value that differs. Empty: zero or empty where the reference has one. Stale: a head-lag check, the endpoint's head more than 2 blocks behind the newest any endpoint reported |
| Gateways | Not contacted: offchain and DNS rows come from the registry's resolver and ENSIP-10 support only |

## Shared feed

| Item | Rule |
| --- | --- |
| Windows | The [RPC-recovery windows](docs/rpc-recovery.md#windows) in 17 pages of four, a fresh process per run; warm catch-up starts after window 32 |
| Remote feeds | Two byte-identical feeds from one commit, on two hosts: `data/shared-feed/static/` at `7b78192`, built from Tenderly's and Sentio's answers, on raw.githubusercontent.com and jsDelivr |
| Session | `shared-feed:compare`: the chosen arms each round, each in a fresh process, in rotating order; a round counts only if every reference page matches, others are listed. The runner reads load average and other node or bun processes' CPU over each 2 s interval (Linux, from /proc); paced arms record per request the time to headers, the resolver's addresses and the CDN's timing, hit and age headers |
| Pacing | Paced arms start requests to one host at least 500 ms apart and do not wait for the answer, so a slower answer overlaps the next. The all-at-once feed arm sends all its GETs unpaced |
| Arms | All at once: both feeds, all pages together. Same basis: one feed host (raw.githubusercontent.com, or the same files on jsDelivr) and one RPC provider, one request at a time; a one-host round where a request outlasted the pacing is not counted. Three RPC providers ([no fourth answered](data/shared-feed/compare/candidates.json)); Tenderly and Sentio cross-checked |
| Full history | Both manifests of the published `feed` branch, then each page from feed A when the manifests' digests match, one GET at a time; the branch commit is recorded |
| Bytes | Response bodies, decoded and as received; paced arms ask for gzip or brotli, the all-at-once arm takes the runtime's default; headers and request bodies are not counted |

### Decision budgets

| Revisit when | Assumed budget | Breaks at |
| --- | --- | ---: |
| Daily Cortex-A76 scan time | 3 min CPU at [scan-cost](docs/scan-cost.md) rates, SDK or native libsecp256k1 | ~100k/day or ~1M/day |
| Daily feed bytes | 60 MB at ~620 B (2 × best format) | ~100k/day |
| Wallets cover Umbra-scale streams | — | ~100k per chain |

## ERC-8441 scheme 3

| Item | Rule |
| --- | --- |
| Draft | [ethereum/ERCs `b7d20ab3`](https://github.com/ethereum/ERCs/blob/b7d20ab3bded22f22b838d1720e8f373a2ce690e/ERCS/erc-8441.md) of 2026-10-29, status Draft; its authors are adding KEM agility ([thread](https://ethereum-magicians.org/t/erc-8441-hybrid-post-quantum-stealth-address-scheme/29923/12), 2026-11-26) |
| Vectors | The rows of the draft's `assets/erc-8441/vectors` that [`scheme3.test.ts`](test/scheme3.test.ts) checks, in [`vectors.json`](data/scheme3/vectors.json) |
| Fixture | Seed `erc8441-scheme3-v1`: 10k announcements in the draft's layout (`epk ‖ ct` in `ephemeralPubKey`, view tag in metadata) to 8 decoy recipients; sparse sends every 1,000th to the recipient; digests pinned in [`fixture.ts`](src/scheme3/fixture.ts) |
| Oracle | Every engine and the Rust reference find exactly the fixture's matches |
| Engines | `js`: `@noble/curves` 1.9.1, `@noble/post-quantum` 0.7.1; `wasm`: `tiny-secp256k1` 2.2.5, `@oqs/liboqs-js` 0.15.1; `native`: `secp256k1` 5.0.2 and `node:crypto` ML-KEM (OpenSSL 3.5.9, Node 24.7 or later); `rust`: [namnc/pq-stealth-scheme3-public `9e05321`](https://github.com/namnc/pq-stealth-scheme3-public/tree/9e053212d275b217c1a59b24ae7c21f05d7b39aa) with [`scan_bench.rs`](scripts/scheme3-rust/scan_bench.rs), `rust:1.91-slim` |
| Scheme 1 | The same backend's ECDH, keccak256 and view tag on the pinned 10k [scan-cost fixtures](#synthetic-fixtures), in this harness and session. The [`curves` rows](docs/scan-cost.md) make the same calls in another harness and session; on the Cortex-A76 they differ by about as much as the Bun SDK rate does between sessions, so compare scheme 3 with the scheme 1 column beside it |
| Runs | [`scheme3-bench.sh`](scripts/scheme3-bench.sh): a fresh process per sample, 3 per engine and fixture, a full GC before each scan (Node only in the recorded runs); the i7-13700K on 0,2,4,6, the Cortex-A76 node 1 on 4–7. Run times and swap counts in each host's `runs.json`; the i7-13700K's were not kept. No Bun control runs |
| Bytes | The `erc5564-feed/1` page encoder over 64 seeded rows, and over the 5 real Sepolia rows of 1,122 B in feed A |

## Feed format

| Item | Rule |
| --- | --- |
| URLs | `https://raw.githubusercontent.com/xochi-fi/erc5564-scan-benchmark/feed/{a,b}/v1/<chainId>/manifest.json`, `…/p/<sha256>.json` |
| Manifest | `format`, `chainId`, `contract`, `topic0`, `deployBlock`, `pageBlocks` (1,000,000), `finalized {number, hash}`, `pages [{from, to, count, sha256}]`, `producer` (not compared) |
| Pages | Page *i* covers `deployBlock + i·pageBlocks` up to the next boundary or `finalized.number`. Empty pages are listed as `{"r":[]}` and not fetched |
| Body | `{"r":[c0..c6]}`, no whitespace, rows by block then log index: block delta from the previous row (first from `from`), block hash and tx hash in base64, log index, tx index, topics 1–3 in base64 without leading zero bytes, data in hex with each run of ≥3 zero bytes written `g<base-36 length>.`. A body must re-encode to the same bytes |
| Encoding | The [byte-optimized](data/shared-feed/autoresearch/feed-bytes.params.json) format search result, zero runs in whole bytes |
| Finality | Up to the lower `finalized` block of the producer's two sources, which must agree on its hash |
| Publishing | Only pages both sources return identically, after one refetch; otherwise the previous manifest stays |
| Freshness | `verify.json` per chain from the next build: `advancedAt` (when the agreed block last increased), `unchangedRuns`, `stoppedRuns` per builder. One run without an increase, or with a builder stop, is a warning; two in a row fail the job after publishing |
| Agreement | Same `from`, `to`, `sha256`: agreed. Same `from`, lower `to` on one feed: agreed up to it if rows match. Otherwise stop, hold the checkpoint and retry later or cross-check RPC ([RPC recovery](docs/rpc-recovery.md)) |
| Two sources | Nodes drop logs silently too ([Erigon #16364, Nethermind #9178](https://docs.envio.dev/blog/nodes-silently-miss-events)) |
| Left out | Signed page commitments, until log indexes have proofs (drafts [EIP-7745](https://eips.ethereum.org/EIPS/eip-7745), [EIP-8304](https://eips.ethereum.org/EIPS/eip-8304), EIP-7792); Umbra |

## Device bench

| Item | Rule |
| --- | --- |
| Full run | Each engine timed on 250 announcements, then sized to about 5 s (fixture repeated past 10,000), 3 min cap; every run checked against the fixture schedule |
| Device name | A browser cannot see the CPU: from page v11 a detected desktop name or iPhone screen guess needs the CPU or model, or `deviceUnknown: true`. The page suggests one from the WebGL renderer, thread count and client hints, which the user confirms; the hints are recorded |
| Machine | Runs group by machine name; a run named after a [host](#hosts-and-software) joins that host. Each unknown device is its own machine |
| Validation | Schema, pinned fixture digests, each run's oracle, 0.01–2,000 ms per announcement; the floor is a third of native libsecp256k1 on one i7-13700K thread |

## Stealth gas

| Item | Rule |
| --- | --- |
| Gas | `eth_simulateV1` `gasUsed` at one block; state overrides give the test stealth address ([terms](#terms-and-units)) 100 USDC (Gnosis: bridged USDC). Nothing is sent |
| Baseline | The stealth address sending the USDC to an empty address; funding is one 1-wei ETH transfer |
| Relayers | Umbra `withdrawTokenOnBehalf`; ERC-2612 `permit` naming the relayer, then two `transferFrom`, gas summed |
| ERC-4337 | Simple7702Account, EntryPoint v0.8, EIP-7702 authorization on first use; Circle Paymaster v0.8 on its real state with a USDC permit and its 10% surcharge; a bundle counts only if `UserOperationEvent` reports success |
| L1 fee, fee per gas | OP Stack `getL1Fee`, Arbitrum `NodeInterface.gasEstimateL1Component`, per transaction; fees and price from [spam cost](#spam-cost) |
| ERC-5564 sample | Every scheme-1 announcement in feed A on six mainnets; paid if its transaction moves a token to the stealth address or leaves it ETH; spend and funding blocks by bisecting nonce and balances; dated by each chain's head block time (`stealth-gas:usage-heads`) |
| Umbra sample | 20 latest `TokenWithdrawal` logs per mainnet; relayed when the sender is not the stealth address |
| Umbra history | Every `TokenWithdrawal` log, newest first, ≤6,000 requests per chain, resumable |
| Umbra ETH | `Announcement` logs with the native-asset marker; each stealth address's first outgoing transaction. Gnosis: every address. Ethereum: the newest addresses through a nonce check and Routescan `txlist` until its keyless quota stopped the run, then a seeded random sample of the rest. Elsewhere a seeded random sample (`umbra-eth-v1`) by nonce bisection on archive RPC, ≤6,000 requests; spends before Arbitrum Nitro or OP Bedrock are unresolved. Keyless Blockscout answered HTTP 429. Each stratum scales to its addresses; intervals: Wilson 95% on sampled strata; unresolved spends count at the resolved rate |
| Linked | Kovács and Seres 6.1 (destination registered in ERC-6538 or Umbra's registry; Umbra history: Umbra's only), 6.2 (destination is the payer), the payer submitting the spend, or a funder that is the destination, registered, or funds two; 6.3 (shared destination) counts as clustered |
| Verification | Every recorded spend, and 50 random Umbra history rows per chain, re-read from another provider |
| Published | Counts per chain, kind, route and rule, payers as cluster numbers (`usage-summary.json`); the rows, which name addresses, are rebuilt into `work/stealth-gas/` |
| Live Sepolia | Throwaway keys outside the repository; every write checks chain id 11155111. Pimlico's and Candide's public bundlers; Umbra's relayer API; a self-run permit relayer. Gas by phase from Pocket's `debug_traceTransaction`; the stub paymaster replay is the control |

## Seed recovery

| Item | Rule |
| --- | --- |
| Mnemonic | Public test material: BIP-39 from the first 16 bytes of `sha256("erc5564-scan-benchmark seed-recovery v1")` |
| Wallet code | Run offline with viem and ethers signers in [`scripts/seed-recovery-wallets/`](scripts/seed-recovery-wallets/): SDK 1.0.0-beta.5 with the [example message](https://github.com/ScopeLift/stealth-address-sdk/blob/88bcc27c3b6163080ee18f330dfd6336dc8bd2e2/examples/generateDeterministicStealthMetaAddress/index.tsx#L41-L52), umbra-js 0.2.2, stealth-account-kit 1.1.1 with PIN 0000, [kohaku-cli](https://github.com/kassandraoftroy/kohaku-cli/blob/0b5835ea05fc1c19ae676ba73502aad5cb1646c3/src/lib/stealth/keys.ts) at `0b5835e` (not on npm) |
| Umbra on Gnosis | umbra-js has no Gnosis config; `generatePrivateKeys` reads the chain from the provider, which a local stub answers |
| Signature variants | High s, hedged nonces, passkeys and Safe signatures in [`derive.json`](data/seed-recovery/derive.json), recomputed by `bun test` |
| Hardware signers | Ledger ([app-ethereum](https://github.com/LedgerHQ/app-ethereum/blob/692cf0f760171281234b75ae353ad1aa9e03cded/src/features/sign_message/ui_common_sign_message.c#L13-L16)) and Trezor ([firmware](https://github.com/trezor/trezor-firmware/blob/332283ea51a8628d2d9263dcaee5cb5792fdf0aa/crypto/ecdsa.c#L699-L716)) use RFC 6979; read, not run |
| Assets | Every scheme-1 stealth address per chain, as if one wallet owned them all; token named by ERC-5564 metadata or a 54-byte `viewTag‖01‖token‖amount` layout; Transfer and ERC-1155 logs, 50 addresses per filter, ≤600 requests per chain |
| Base rescan | First scheme-1 Base address in `data/feed/a`, from its announcement block to 63,389,864; Tenderly 1,000-block pages (Pocket wants a contract address, others cap lower or omit logs); resumable, one page repeated at a restart. Records wall time only |
| Base request time | Estimated: the same two requests at evenly spaced windows of that range, each timed; requests × their mean |
| Token lists | Uniswap default list and CoinGecko's Base list, `balanceOf` through Multicall3, 500 per call |
| Indexers | Blockscout v2, Routescan, Etherscan v2 without a key |

## Commands

| Command | Use |
| --- | --- |
| `bun run figures`, `bun run tables` | Regenerate after changing `data/`; CI fails on stale output |
| Runs | Write under ignored `results/` or `work/`; exit nonzero on an oracle miss |

## Caveats for synthetic experiments

| Caveat |
| --- |
| Synthetic density far exceeds [mainnet density](docs/paged-discovery.md#mainnet-probe). |
| The link model has no TLS, compression, provider time, rate limits, jitter or loss. `public` is a what-if, not a provider measurement. |
| Fetch, scan and verify run sequentially. A pipelined wallet could hide up to min(network, scan). |
| n = 3 is too small for confidence intervals. |
| CLI runs only. Browser and mobile timings differ. |
