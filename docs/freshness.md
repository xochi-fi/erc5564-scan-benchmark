# Freshness

How long after inclusion does a wallet see an announcement?

A feed-only wallet waits for finality, minutes on most chains, and then for the feed to be published, which in practice put it 8 to 13 hours behind head. An RPC tail from the feed's last block to head sees new blocks within seconds, but at that lag it costs hundreds of `eth_getLogs` per poll on Base. Tail matches stay pending until their feed page is final ([decision](shared-feed.md#decision)).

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
- Headers: 2026-11-28 00:52–01:21 UTC, one keyless endpoint per chain, a sample every 12 s; finality medians rest on 5 to 149 steps per chain. "Mined to seen" is the age of the `latest` block on arrival; the tail returned no announcements in 1,049 polls.
- Publishing: 3 `feed` branch commits from 2026-11-28 12:48 UTC to 2026-11-29 07:29 UTC against a 6-hour cron, 11.0 h and 7.7 h apart; jsDelivr caches the branch for 12 h. Mainnet feeds trailed head by 7.8 h to 13.4 h just before each commit and when measured (2026-11-29 20:29 UTC), when Base was 241,064 blocks behind: 242 tail requests at a 1,000-block cap ([data](../data/freshness/publish-lag.json)).
- The hybrid client is a tested state model, not a live client: a reorg in the tail drops the pending match on the next poll and leaves the checkpoint at the last finalized block ([`hybrid.ts`](../src/freshness/hybrid.ts)).
<!-- /generated:freshness-facts -->

```sh
bun run freshness 30
git fetch origin feed && bun run freshness:publish-lag
```
