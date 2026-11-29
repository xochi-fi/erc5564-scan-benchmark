# Shared feed

Should wallets use a shared static feed or OMR?

A shared feed. In the replay below a feed takes fewer requests than RPC, and its static files can all be fetched at once; OMR costs servers per message per recipient.

## Decision

Clients fetch every finalized [feed](feed-format.md) page, scan locally, and retry a window when the two feeds disagree; an RPC tail shows newer announcements as pending. The feed ran hours behind head, and the hybrid client is not yet run live ([freshness](freshness.md)). Revisit past the [budgets](../METHODS.md#decision-budgets).

<!-- generated:omr-schemes -->
| Scheme | Detector ms/msg, 1 / 2 threads | Recipient ms | Clue bytes | DoS-resistant |
| --- | ---: | ---: | ---: | --- |
| [OMRp2](https://eprint.iacr.org/2021/1256) | 59.8 / 30.1 | 11 | 956 | Yes (2024/510 Lemma 4.3, §7.3) |
| [PerfOMR1](https://eprint.iacr.org/2024/204) | 4.1 / 2.1 | 21 | 2,181 | No (attacks in 2024/510 §5.1, §7.4, §8) |
| [PerfOMR2](https://eprint.iacr.org/2024/204) | 21.5 / 11.3 | 11 | 583 | No |
| [DoS-PerfOMR](https://eprint.iacr.org/2024/510) | 4.9 / 2.6 | 20 | 1,996 | Yes (2024/510 Theorem 7.2) |

[eprint 2024/510](https://eprint.iacr.org/2024/510) Table 1: N = 2^19, γ = γ̄ = 50, one GCP n4-standard-8, AVX512-IFMA52; revisions 2021/1256 2022-04-14, 2024/204 2024-11-21, 2024/510 2025-02-07. No DoS-resistant variant runs in production.
<!-- /generated:omr-schemes -->

![CPU per day to scan announcements against real chain rates and a phone budget](figures/scan-budget.svg)
<sub>Engines single-thread ([scan cost](scan-cost.md), [devices](device-bench.md)); OMR: the table's values, timed on a server CPU, so a crossing compares two machines.</sub>

## Privacy

Privacy changes the decision only past the feed-bytes budget, where wallets must fetch selectively or delegate a viewing key.

<!-- generated:privacy -->
| Path | Who learns | What |
| --- | --- | --- |
| Per-wallet RPC | RPC provider | IP, sync times; receipts and balances reveal your stealth addresses |
| Full feed download | Feed host, CDN | IP, fetch times, last checkpoint; retries reveal only feed disagreement |
| OMR | Detector | IP, query time, k̄, never pertinence; ~129 MB key; PerfOMR is DoS-prone |
| ERC-5564 view tag | Everyone | 1 byte of the shared secret: 128 → 124 bits |

Sources: [2021/1256](https://eprint.iacr.org/2021/1256) §1, §4.2, §8.1, §9.1, §12; [2024/204](https://eprint.iacr.org/2024/204) §1; [2024/510](https://eprint.iacr.org/2024/510) §5.1, §7.1, §7.4, Remark 7.3; [OMR Landscape](https://hackmd.io/@keewoolee/SJfUTqER-x) TL;DR; [ERC-5564](https://eips.ethereum.org/EIPS/eip-5564) "Parsing considerations". Checkpoint leak and selective-fetch fallback are inferred.
<!-- /generated:privacy -->

## Feed against live RPC

<!-- generated:shared-feed -->
| Session | Arm | Hosts | Complete rounds | Wall time, ms | Request time, summed, ms | Scan and verify, ms | Requests | Bytes: decoded / compressed body |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| B | One feed host, one GET at a time, paced | raw.githubusercontent.com | 9 of 9 | 8,532 [8,529–8,719] | 297.4 [268.3–3,679] | 41.8 [39.7–47.5] | 18 | 46,067 / 11,724 |
| B | One RPC provider, one request at a time, paced | base.gateway.tenderly.co | 9 of 9 | 34,639 [34,612–34,838] | 6,908 [6,674–8,090] | 43.8 [43.0–47.8] | 70 | 79,790 / 32,767 |
| A | Two byte-identical feeds from one commit, on two hosts, all GETs at once | raw.githubusercontent.com, cdn.jsdelivr.net | 9 of 9 | 494.2 [444.1–701.6] | 8,177 [7,037–9,721] | 37.9 [37.4–40.5] | 36 | 92,134 / 22,302 |
| A | One RPC provider, one request at a time, paced | base.gateway.tenderly.co | 9 of 9 | 34,622 [34,605–34,694] | 6,908 [6,626–7,487] | 43.6 [42.5–46.2] | 70 | 79,790 / 32,767 |
| A | Three RPC providers at once, paced per host | base.gateway.tenderly.co, base.rpc.sentio.xyz, base.api.pocket.network | 8 of 9 | 12,344 [12,218–15,379] | 13,437 [11,925–76,014] | 43.3 [40.6–48.0] | 74 | 124,313 / 76,286 |
| A | Two RPC providers cross-checked, paced per host | base.gateway.tenderly.co, base.rpc.sentio.xyz | 8 of 9 | 34,750 [34,725–34,951] | 26,316 [22,394–37,035] | 45.8 [43.8–77.9] | 140 | 159,650 / 65,953 |
| A | Published feed, Base full history: both manifests, then pages from feed A, one GET at a time | raw.githubusercontent.com | 9 of 9 | 5,087 [746.6–5,420] | 5,086 [566.4–5,236] | 218.3 [214.6–228.1] | 25 | 246,670 / 126,451 |

- B: 2026-11-29 22:31 UTC, i7-13700K (Bazzite), CPUs 0,2,4,6, 9 rounds; 1-minute load 2.3–5.6; 0 of 18 samples beside other node or bun processes above one core. A: 2026-11-29 21:41 UTC, i7-13700K (Bazzite), CPUs 0,2,4,6, 9 rounds; 1-minute load 2.0–8.7; 16 of 45 samples beside other node or bun processes above one core (recorded from a host log after the run). A full history: `feed` at 435ff80, both manifests, then pages from feed A only, one GET at a time; 5 rounds took 5.1–5.4 s and 4 took 0.75–0.84 s.
- Wall time runs from an arm's first request to its last scan, scan and verify included. Request time sums each request from start to body read; paced arms start requests to one host at least 500 ms apart and a slower answer overlaps the next, so on several hosts it adds requests that ran together. The all-at-once feed arm is not paced. Paced arms ask for gzip or brotli; that arm takes the runtime's default (gzip from raw.githubusercontent.com, brotli from jsDelivr). Bytes are response bodies; headers and request bodies are not counted.
- Rounds that came back short or stopped, left out: A rpc-3-4 (base.api.pocket.network eth_getBlockByNumber: pruned history unavailable below 56500000), A rpc-cross-1 (base.gateway.tenderly.co eth_getLogs HTTP 429). No fourth independent keyless provider answered on 2026-11-29 (base-rpc.publicnode.com HTTP 403; 8453.rpc.thirdweb.com HTTP 429; rpc.degenprotocol.io 31 of 48 without an error; base.public.blockpi.network pruned below 51000000; base.drpc.org HTTP 400; base-public.nodies.app Block range too large: maximum allowed is 50 blocks; rpc.baseazul.dev Block range too large: maximum allowed is 50 blocks; compare the [2026-11-28 recheck](chain-volume.md#weekly-refresh)). The RPC backfill of Base's full history is on [chain volume](chain-volume.md).
<!-- /generated:shared-feed -->

- Injected omissions and altered payloads hold the checkpoint ([controls](../data/shared-feed/summary.json)); a byte search cut cold page bytes by 65.8% ([figure](figures/feed-bytes.svg)).

```sh
taskset -c 4-7 bun run shared-feed results/shared-feed-replay
bun run shared-feed:verify data/shared-feed/evidence.json
bun run shared-feed:static
HOST_LABEL=my-host bun run shared-feed:compare results/compare 9   # session A, all arms: about 14 min of requests plus cooldown waits
HOST_LABEL=my-host bun run shared-feed:compare results/same-basis 9 feed-seq,rpc   # session B, about 7 min plus waits
bun run shared-feed:compare --verify results/compare/samples.jsonl
bun run shared-feed:compare --candidates > results/candidates.json   # the fourth-provider check
taskset -c 4-7 bun run shared-feed:tune data/shared-feed/autoresearch/feed-bytes.params.json 9
```
