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
- The hybrid client is a tested state model, not a live client: a reorg in the tail drops the pending match on the next poll and leaves the checkpoint at the last finalized block ([`hybrid.ts`](../src/freshness/hybrid.ts)). A live week against the published feed runs from 2026-11-29 to 2026-12-06 ([pacing](../METHODS.md#live-rpc)).
<!-- /generated:freshness-facts -->

```sh
bun run freshness 30
git fetch origin feed && bun run freshness:publish-lag
bun run freshness:live --dir ~/erc5564-feed-live-week   # one poll; appends to polls.jsonl
```
