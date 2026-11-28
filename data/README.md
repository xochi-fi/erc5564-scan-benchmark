# Recorded data

Home paths are shown as `~` ([hosts](../METHODS.md#hosts-and-software), [names](../METHODS.md#names-in-recorded-data)).

| Directory | Contents |
| --- | --- |
| [scan-cost/](scan-cost/) | [Scan cost](../docs/scan-cost.md). `results.csv`: unprofiled crypto scans and controls per Linux host. Apple M1 sweeps (`smoke`, `baseline-*`). `profiling-*`: controls and per profile a verified result and function list. `engines/<host>/`: one `bench` output per step. |
| [paged-discovery/](paged-discovery/) | [Paged discovery](../docs/paged-discovery.md). A CSV per study; per host the shuffled plan, run, samples, controls and summaries, and on Bazzite `HOST-GATE.txt`. |
| [chain-volume/](chain-volume/) | [Chain volume](../docs/chain-volume.md). Chainlist snapshot, probes, indexer and retrieval runs with identities, rechecks, weekly refreshes, summaries. |
| [browser-discovery/](browser-discovery/) | [Browser discovery](../docs/browser-discovery.md). |
| [rpc-recovery/](rpc-recovery/) | [RPC recovery](../docs/rpc-recovery.md). Pinned reference, live and loopback captures, verified `summary.json`. |
| [spam-cost/](spam-cost/) | [Spam cost](../docs/spam-cost.md). Per chain: the [inputs](../METHODS.md#spam-cost) and receipts of recorded announcements. |
| [omission-cause/](omission-cause/) | [Omission cause](../docs/omission-cause.md). |
| [freshness/](freshness/) | [Freshness](../docs/freshness.md). |
| [device-bench/](device-bench/) | [Device bench](../docs/device-bench.md). `proxy/`: JavaScriptCore runs on Turing. |
| [real-announcements/](real-announcements/) | [Real announcements](../docs/real-announcements.md). |
| [feed/](feed/) | [Feed format](../docs/feed-format.md). |
| [shared-feed/](shared-feed/) | [Shared feed](../docs/shared-feed.md). Metrics, digests, timings, controls, per-node evidence, format search; `static/` feeds and `remote/` runs over them. |

## Not included

| Left out | Size | Regenerate |
| --- | --- | --- |
| Fixtures (`announcements.jsonl`) | ~100 MB per 100k, 1 GB per 1M | `prepare-fixtures.ts` or `bun run bench` ([seed and digests](../METHODS.md#synthetic-fixtures)) |
| Paged-discovery `pages.jsonl` (per-page timings) | up to 7 MB per run | The sweep; per-sample totals are in `samples.jsonl` |
| Paged-discovery `state/` (scan caches, expected-match oracles) | up to 380 kB each | Rebuilt by every sweep |
| Paged-discovery `run.log`, `bun-test.log`, `host-before/after.txt` | | The host runner; per-sample host state is in `samples.jsonl` |
| Profiler dumps | up to 16 MB each | [`bun run profile`](../METHODS.md#profiling) |
