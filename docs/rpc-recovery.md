# RPC recovery

Can a browser wallet recover announcements that a provider silently drops?

Yes in these windows: a two-provider cross-check recovers every announcement Daybreak drops.

<!-- generated:recovery-live -->
| Live strategy | Accepted / expected logs | RPC POSTs | Third-provider pages | Request time, summed | Wall time, ≥270 ms between requests |
| --- | ---: | ---: | ---: | ---: | ---: |
| Daybreak, original-width diagnostic | 0 / 48 observed | 36 | 0 | 3.21 s | 9.52 s to probe 34 pages |
| Daybreak single | 0 / 48 | 70 | 0 | 5.91 s | 18.69 s |
| Daybreak + Tenderly, Sentio fallback | 48 / 48 | 181 | 39 | 34.11 s | 31.25 s |
| Tenderly single | 48 / 48 | 70 | 0 | 9.58 s | 18.82 s |
| Tenderly + Sentio, Pocket on standby | 48 / 48 | 142 | 0 | 39.03 s | 28.76 s |

One run per strategy, 2026-11-26. On one provider the client's gap sets the wall time: 70 POSTs in a row wait at least 69 × 270 ms = 18.6 s. Tenderly + Sentio is set by Sentio's request time; Daybreak + Tenderly by the gap plus 39 Sentio fallback pages.
<!-- /generated:recovery-live -->

![Announcements accepted over wall time for each live strategy](figures/live-timeline.svg)

## Injected faults

<!-- generated:recovery-faults -->
| Fixture | Committed windows | Missed in committed windows | Expected in pending windows | RPC POSTs | Third-provider pages | Elapsed |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Silent omission, single | 68 | 48 | 0 | 70 | 0 | 145.6 ms |
| Silent omission, cross-check | 68 | 0 | 0 | 181 | 39 | 278.6 ms |
| Shared silent omission, cross-check | 68 | 48 | 0 | 142 | 0 | 214.7 ms |
| Equal counts with different identities | 13 | 0 | 45 | 35 | 1 | 46.6 ms to stop |
| HTTP 503, single | 7 | 0 | 48 | 10 | 0 | 17.1 ms to stop |
| HTTP 503, cross-check | 68 | 0 | 0 | 143 | 1 | 210.7 ms |
| Mismatch with JSON-RPC error on fallback | 7 | 0 | 48 | 23 | 1 | 30.6 ms to stop |
| Resume after fallback recovers | 68 | 0 | 0 | 167 | 39 | 254.1 ms after resume |
<!-- /generated:recovery-faults -->

Shared upstreams can agree falsely: a cross-check misses what both providers drop.

## Windows

Daybreak returns no announcements in 6,120 successful 2,000-block pages through block 46,544,281. The replay takes the 29 that hold announcements plus five empty controls: 68 windows of 1,000 blocks, 48 receipt-checked announcements ([method](../METHODS.md#rpc-recovery)).

```sh
bun x playwright install chromium   # once
mkdir -p results/rpc-recovery-replay
bun run rpc-recovery:serve data/rpc-recovery/reference.json results/rpc-recovery-replay
bun run rpc-recovery data/rpc-recovery/reference.json results/rpc-recovery-replay   # all, live or fixture
bun run rpc-recovery:verify data/rpc-recovery/reference.json results/rpc-recovery-replay > results/rpc-recovery-replay/summary.json
bun run rpc-recovery:verify data/rpc-recovery/reference.json data/rpc-recovery   # recorded samples
bun run rpc-recovery:reference results/rpc-recovery-replay/reference-rediscovery.json   # recapture
```

[Data](../data/rpc-recovery/)
