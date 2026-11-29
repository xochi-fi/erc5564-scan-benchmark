# Shared feed

Should wallets use a shared static feed or OMR?

A shared feed. In the replay below the feed recovered every announcement far faster than RPC, and OMR costs servers per message per recipient.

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
| Arm | Providers or hosts | Complete rounds | Wall time, ms | Request time, summed, ms | Scan and verify, ms | Requests | Bytes, decoded / wire | Found |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| Feed, two hosts, concurrent GETs | raw.githubusercontent.com, jsDelivr | 9 of 9 | 494.2 [444.1–701.6] | 8,177 [7,037–9,721] | 37.9 [37.4–40.5] | 36 | 92,134 / 22,302 | 48 of 48 |
| RPC, one provider | base.gateway.tenderly.co | 9 of 9 | 34,622 [34,605–34,694] | 6,908 [6,626–7,487] | 43.6 [42.5–46.2] | 70 | 79,790 / 32,767 | 48 of 48 |
| RPC, three providers at once | base.gateway.tenderly.co, base.rpc.sentio.xyz, base.api.pocket.network | 8 of 9 | 12,344 [12,218–15,379] | 13,437 [11,925–76,014] | 43.3 [40.6–48.0] | 74 | 124,313 / 76,286 | 48 of 48 |
| RPC, two providers cross-checked | base.gateway.tenderly.co, base.rpc.sentio.xyz | 8 of 9 | 34,750 [34,725–34,951] | 26,316 [22,394–37,035] | 45.8 [43.8–77.9] | 140 | 159,650 / 65,953 | 48 of 48 |
| Published feed, Base full history | raw.githubusercontent.com | 9 of 9 | 5,087 [746.6–5,420] | 5,086 [566.4–5,236] | 218.3 [214.6–228.1] | 25 | 246,670 / 126,451 | 693 announcements |
| Base backfill over keyless RPC, recorded 2026-11-26 | 4 workers | 1 of 1 | 28 min | 48 min | - | 16,296 | - | 679 announcements |
| RPC, a fourth provider at once | none | - | - | - | - | - | - | not run, 2026-11-29: base-rpc.publicnode.com: HTTP 403; 8453.rpc.thirdweb.com: HTTP 429; rpc.degenprotocol.io: 31 of 48, no error; base.public.blockpi.network: pruned history unavailable: requested 46544281, earliest available 51000000; base.drpc.org: HTTP 400; base-public.nodies.app: Block range too large: maximum allowed is 50 blocks; rpc.baseazul.dev: Block range too large: maximum allowed is 50 blocks |

Median [min–max] over complete rounds, i7-13700K (Bazzite), pinned, 2026-11-29: arms interleaved in rotating order, a fresh process each. RPC wall time is paced at one request per 500 ms per provider; feed and RPC ask for gzip. 16 of 45 samples ran beside other unpinned processes above one core ([per-sample load](../data/shared-feed/compare/bazzite.samples.jsonl)). Rounds that came back short or stopped: rpc-3-4 (base.api.pocket.network eth_getBlockByNumber: pruned history unavailable below 56500000), rpc-cross-1 (base.gateway.tenderly.co eth_getLogs HTTP 429).
<!-- /generated:shared-feed -->

- The replay covers selected windows, not full history ([method](../METHODS.md#shared-feed), [full history](seed-recovery.md)).
- Injected omissions and altered payloads hold the checkpoint ([controls](../data/shared-feed/summary.json)); a byte search cut cold page bytes by 65.8% ([figure](figures/feed-bytes.svg)).

```sh
taskset -c 4-7 bun run shared-feed results/shared-feed-replay
bun run shared-feed:verify data/shared-feed/evidence.json
bun run shared-feed:static
HOST_LABEL=bazzite taskset -c 0,2,4,6 bun run shared-feed:compare results/compare 9   # live, about 14 min
bun run shared-feed:compare --candidates   # the fourth-provider check
ROUNDS=9 bun run shared-feed:remote results/remote https://raw.githubusercontent.com/xochi-fi/erc5564-scan-benchmark/COMMIT/data/shared-feed/static/tenderly/ https://cdn.jsdelivr.net/gh/xochi-fi/erc5564-scan-benchmark@COMMIT/data/shared-feed/static/sentio/
bun run shared-feed:remote-verify data/shared-feed/remote/bazzite/samples.jsonl
taskset -c 4-7 bun run shared-feed:tune data/shared-feed/autoresearch/feed-bytes.params.json 9
```
