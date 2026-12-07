# Freshness

How long after inclusion does a wallet see an announcement?

A feed-only wallet waits for finality, minutes on most chains, and then for the feed to be published, which set most of the lag measured below. An RPC tail from the feed's last block to head sees new blocks within seconds, at a request count set by that lag and the endpoint's block cap. Tail matches stay pending until their feed page is final ([decision](shared-feed.md#decision)).

<!-- generated:freshness -->
| Chain | RPC-only and hybrid: mined to seen | Feed-only: mined to finalized, median [max] | Tail blocks from finalized | Tail requests / bytes per poll | Reorged heads | Samples |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Ethereum | 14 s | 16.0 min [19.2 min] | 79 | 1 / 36 | 0 | 150 |
| Base | 1 s | 19.8 min [26.3 min] | 5,892 | 1 / 37 | 0 | 150 |
| Arbitrum One | 1 s | 18.0 min [22.4 min] | 3,266 | 1 / 36 | 0 | 150 |
| OP Mainnet | 2 s | 18.1 min [28.6 min] | 556 | 1 / 36 | 0 | 150 |
| Gnosis | 4 s | 3.4 min [4.2 min] | 39 | 1 / 36 | 0 | 150 |
| Polygon PoS | 2 s | 10 s [18 s] | 2 | 1 / 36 | 0 | 150 |
| Sepolia | 13 s | 16.2 min [19.4 min] | 74 | 1 / 36 | 0 | 150 |
<!-- /generated:freshness -->

<!-- generated:freshness-facts -->
- Headers: 2026-11-28 00:52–01:21 UTC, one keyless endpoint per chain, a sample every 12 s; finality medians rest on 5 to 149 steps per chain. The tail returned no announcements in 1,049 polls.
- Publishing: 4 `feed` commits from 2026-11-28 12:48 UTC to 2026-11-29 20:34 UTC, 7.7–13.1 h apart, against a 6-hour cron. On the branch, mainnet feeds trailed head by 2–29 min when published and 7.8–13.5 h just before the next commit (Gnosis at 2026-11-29 20:34 UTC did not advance); Sepolia by 23.4–44.0 h. jsDelivr, which caches the branch for 12 h, served mainnets 13.0–14.3 h behind (2 snapshots). Worst Base reading: 256,144 blocks behind on jsDelivr at 2026-11-29 21:19 UTC, which computes to 257 tail requests at a 1,000-block cap or 6 at this page's 50,000 ([data](../data/freshness/publish-lag.json)).
- The hybrid client is a tested state model, not a live client: a reorg in the tail drops the pending match on the next poll and leaves the checkpoint at the last finalized block ([`hybrid.ts`](../src/freshness/hybrid.ts)).
<!-- /generated:freshness-facts -->

```sh
bun run freshness 30
git fetch origin feed && bun run freshness:publish-lag
bun run freshness:live   # one poll; appends to results/freshness-live/polls.jsonl
bun run freshness:live-summary --dir results/freshness-live
```

## Live week

Each poll read both feeds from raw GitHub, then ran an RPC tail from their agreed block to head. A miss is an announcement only one side listed, or one the tail lost to a reorg.

<!-- generated:freshness-live -->
| Chain | Agreed block behind head, p50 [p90, max] | Polls with B / A lower (p50 blocks) | Seen in tail / listed by feed | Listed after tail, p50 [max] | Misses | Short tails | RPC failed / not sent |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Ethereum | 8.8 h [20.7 h, 29.1 h] | 0 / 0 | 12 / 12 | 9.5 h [13.5 h] | 0 | 0 | 1 / 0 |
| Base | 10.0 h [20.9 h, 29.3 h] | 78 (72,788) / 247 (2,048) | 20 / 20 | 10.5 h [14.8 h] | 0 | 76 | 0 / 76 |
| Arbitrum One | 8.8 h [20.7 h, 29.2 h] | 0 / 0 | 0 / 0 | - [-] | 0 | 0 | 0 / 0 |
| OP Mainnet | 8.9 h [20.8 h, 29.3 h] | 215 (164) / 171 (125) | 0 / 0 | - [-] | 0 | 0 | 0 / 0 |
| Gnosis | 9.4 h [21.6 h, 28.9 h] | 0 / 65 (9,263) | 0 / 0 | - [-] | 0 | 0 | 2 / 0 |
| Polygon PoS | 8.5 h [20.5 h, 28.9 h] | 245 (1) / 515 (3) | 0 / 0 | - [-] | 0 | 36 | 65 / 36 |
| Sepolia | 90.9 h [158.3 h, 175.1 h] | 848 (27,316) / 0 | 92 / 99 | 13.0 h [112.3 h] | 0 | 0 | 0 / 0 |
<!-- /generated:freshness-live -->

<!-- generated:freshness-live-days -->
| Day (UTC) | Polls | Mainnet agreed block behind head, p50 [max] | Publishes, raw / jsDelivr | jsDelivr cache age, p50 [max] | Requests failed / not sent |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2026-11-29 | 14 | 2.7 h [16.4 h] | 0 / 0 | 58.5 min [2.1 h] | 0 / 0 |
| 2026-11-30 | 144 | 8.4 h [24.9 h] | 1 / 1 | 6.1 h [12.0 h] | 1 / 1 |
| 2026-12-01 | 144 | 12.2 h [22.2 h] | 1 / 1 | 6.2 h [12.0 h] | 4 / 14 |
| 2026-12-02 | 144 | 12.4 h [24.9 h] | 1 / 1 | 6.0 h [12.0 h] | 29 / 46 |
| 2026-12-03 | 144 | 12.3 h [29.3 h] | 1 / 1 | 6.2 h [12.0 h] | 16 / 83 |
| 2026-12-04 | 144 | 9.4 h [25.0 h] | 2 / 2 | 6.2 h [12.0 h] | 12 / 32 |
| 2026-12-05 | 144 | 6.3 h [13.1 h] | 2 / 2 | 6.2 h [12.0 h] | 5 / 0 |
| 2026-12-06 | 132 | 7.6 h [19.5 h] | 2 / 1 | 5.7 h [12.0 h] | 1 / 1 |
<!-- /generated:freshness-live-days -->

<!-- generated:freshness-live-facts -->
- The agreed block is the lower of feeds A and B. Sepolia's was feed B's in 848 of 1,010 polls, 27,316 blocks below feed A at p50, more than its 25,490-block p50 lag to head: the Sepolia row measures feed B.
- 1,010 polls every 10 min, 2026-11-29 21:47 UTC to 2026-12-06 21:50 UTC, from one host ([pacing](../METHODS.md#live-rpc), [daily rows](../data/freshness/live-week.csv)). A poll averaged 41 requests and 581 kB.
- The mainnet manifest jsDelivr served was built 14.9 h before the poll at p50; the same path on raw GitHub held the same or a newer build, 8.6 h old at p50 (newer in 303 of 864 polls). "Seen in tail" leaves out the first poll, which found announcements already waiting. Every short tail stopped at the 45-request budget before reaching the feed's block; the next poll started again from there.
<!-- /generated:freshness-live-facts -->
