# Recorded data

Home paths are shown as `~` ([hosts](../METHODS.md#hosts-and-software), [names](../METHODS.md#names-in-recorded-data)).

| Directory | Contents |
| --- | --- |
| [scan-cost/](scan-cost/) | [Scan cost](../docs/scan-cost.md): results, controls, profiles and M1 sweeps; `runtimes/`, the Node and Bun runs of [JavaScript engines](../docs/js-engines.md), and the outside rates it compares |
| [paged-discovery/](paged-discovery/) | [Paged discovery](../docs/paged-discovery.md): per-host runs, the repeat and single-run CSVs |
| [chain-volume/](chain-volume/) | [Chain volume](../docs/chain-volume.md): probes, retrievals, rechecks and weekly refreshes |
| [browser-discovery/](browser-discovery/) | [Browser discovery](../docs/browser-discovery.md): browser samples and their reference |
| [rpc-recovery/](rpc-recovery/) | [RPC recovery](../docs/rpc-recovery.md): live and loopback captures and the reference |
| [spam-cost/](spam-cost/) | [Spam cost](../docs/spam-cost.md): per-chain gas, fee and price inputs |
| [stealth-gas/](stealth-gas/) | [Stealth gas](../docs/stealth-gas.md): per-chain gas, spend counts per route and linkage rule (no addresses) and the block times of their heads, Umbra token and ETH summaries and the live Sepolia runs |
| [umbra-cost/](umbra-cost/) | [Umbra cost](../docs/umbra-cost.md): per transaction, the newest Umbra sends and withdrawals and ERC-5564 announcements per chain (gas, fee, calldata and event bytes, relayer fee; no addresses), gas price, toll and Chainlink prices on the run day |
| [omission-cause/](omission-cause/) | [Omission cause](../docs/omission-cause.md): per-chain query answers |
| [freshness/](freshness/) | [Freshness](../docs/freshness.md): per-chain header samples, the published feed's lag and the live week's daily rows |
| [device-bench/](device-bench/) | [Device bench](../docs/device-bench.md): accepted submissions; `proxy/`, Cortex-A76 runs in Bun and Hermes |
| [real-announcements/](real-announcements/) | [Real announcements](../docs/real-announcements.md): engine results and timings |
| [sender-lookup/](sender-lookup/) | [Sender lookup](../docs/sender-lookup.md): per-chain summary, registrations and endpoint verdicts |
| [name-lookup/](name-lookup/) | [Name lookup](../docs/name-lookup.md): census counts with their weekly history, lookup verdicts per endpoint |
| [seed-recovery/](seed-recovery/) | [Seed recovery](../docs/seed-recovery.md): key derivations, wallet runs, per-chain counts, the Base rescan and its timed request sample |
| [feed/](feed/) | [Feed format](../docs/feed-format.md): packed feeds, the workflow seed, the `feed` branch's latest build reports |
| [shared-feed/](shared-feed/) | [Shared feed](../docs/shared-feed.md): benchmark feeds, the loopback run (its `evidence.json` also keeps three 2026-11-27 live RPC rounds no page reads), the `compare/` sessions and literature tables |
| [scheme3/](scheme3/) | [Scheme 3](../docs/scheme3.md): the draft vectors the tests read, per-host samples and run times |

## Not included

| Left out | Size | Regenerate |
| --- | --- | --- |
| Fixtures (`announcements.jsonl`) | ~100 MB per 100k, 1 GB per 1M | `bun run bench` ([seed and digests](../METHODS.md#synthetic-fixtures)) |
| Per-page timings, scan caches, run logs | up to 7 MB per run | The sweep; per-sample totals are in `samples.jsonl` |
| Profiler dumps | up to 16 MB each | [`bun run profile`](../METHODS.md#profiling) |
| Scheme-3 fixtures (`rows.bin`) | 11 MB per 10k | `bun run src/scheme3/bench.ts` ([digests](../METHODS.md#erc-8441-scheme-3)) |
