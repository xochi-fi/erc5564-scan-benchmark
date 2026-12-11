# Name lookup

A sender types a name such as `gns.gwei`, `eth.wei` or `ur.integration-tests.eth`. What does it cost to get from the name to a stealth meta-address, how often is the answer right, who sees the name, and do stealth records on names agree with ERC-6538?

<!-- generated:name-lookup-answer -->
Replaying the SDK's call sequence at `e7c70fc`, a name with no ERC-6538 entry takes 7 requests in 7 round trips, about 429 ms; its five chains batched take 6 requests in 2, about 125 ms. 45 of 45 replayed lookups of 15 found names with a record or an entry returned it.
<!-- /generated:name-lookup-answer -->

<!-- generated:name-lookup -->
| Name | Who learns the name (read from call data and source) | Replay, SDK `e7c70fc` | Replay, `e541fca` (before PR 272) | Batched, same five chains | Expected answers, by column |
| --- | --- | ---: | ---: | ---: | ---: |
| `ur.integration-tests.eth`, no entry | RPC provider: the name and record key; with an avatar record, the avatar host | 7 req, 7 RT, 449 ms | 13 req, 13 RT, 778 ms | 6 req, 2 RT, 123 ms | 12/12, 12/12, 12/12 |
| `eth.wei`, no entry | RPC provider: the namehash, which registration logs reverse; the replay sends the name (`computeId`) | 7 req, 7 RT, 429 ms | 13 req, 13 RT, 766 ms | 6 req, 2 RT, 125 ms | 12/12, 12/12, 12/12 |
| `gns.gwei`, no entry | RPC provider: the namehash, which registration logs reverse; the replay sends the name (`computeId`) | 7 req, 7 RT, 422 ms | 13 req, 13 RT, 790 ms | 6 req, 2 RT, 126 ms | 12/12, 12/12, 12/12 |
| 6 found names, entry first on Base | as above, by system | 4 req, 4 RT, 249 ms | 6 req, 6 RT, 369 ms | 6 req, 2 RT, 128 ms | 18/18, 18/18, 18/18 |
| 9 found names, entry first on Ethereum | as above, by system | 3 req, 3 RT, 187 ms | 4 req, 4 RT, 236 ms | 6 req, 2 RT, 135 ms | 27/27, 27/27, 27/27 |
| Offchain `.eth` | RPC provider, then the gateway operator: name and client IP (`offchaindemo.eth` resolver `0x35b9…e237`, ENSIP-10) | not run | not run | not run | - |
| DNS name | RPC provider, then the DNSSEC gateway operator (`.com` resolver `0xf142…2025`, ENSIP-10) | not run | not run | not run | - |

SDK endpoints, i7-13700K (Bazzite), 2026-11-29: medians of 12 runs per public name and 3 per found name; mirrored files as on SDK main `84924bc` (2026-11-29). 1 found name has an avatar record; its host was read, not contacted. No found name has its first entry on Arbitrum One, OP Mainnet or Polygon PoS.
<!-- /generated:name-lookup -->

<!-- generated:name-census -->
| Census | .eth | .wei | .gwei |
| --- | ---: | ---: | ---: |
| Names, top-level (subnames) | not enumerated | 2,693 (484) | 2,949 (1,645) |
| Primary names set | - | 214 | 157 |
| ERC-6538 registrants with a primary name (42 on a mainnet, 135 Sepolia only) | 13 of 177 | 0 of 177 | 5 of 177 |
| Text `stealth-address-scheme-1` | 0 | 0 | 4: 4 equal |
| Text `stealth-meta-address[1]` | 1: 1 stranded, no entry | 0 | 0 |
| Text `com.opaque.meta` | 0 | 0 | 0 |
| ENSIP-30 data record | 0 | 0 | 0 |
| Largest expiry month, renewals applied; expired so far | - | 1,319 in 2027-02; 0 | 1,309 in 2027-07; 0 |
| Labels ENSIP-15 rejects (changes) | - | 9 (2) | 11 (0) |
| Labels on both .wei and .gwei (different first registrant) | - | 1,026 (1,007) |  |
| Labels on all three resolving to different addresses | 510 of 599 |  |  |
| Names resolving to a mainnet registrant, last handed over after its entry (derived) | 1 of 5 | 0 of 0 | 2 of 6 |
| Reachable on-name record that differs from the registry | none found |  |  |
| Lapsed .eth names still resolving: in grace, past grace | 56 of 78, 215 of 349 | zero at expiry (contract) |  |

Ethereum mainnet at block 26,579,655, 2026-12-07; registrations as recorded 2026-12-07; 545 lapsed .eth registrations sampled.
<!-- /generated:name-census -->

<!-- generated:name-lookup-facts -->
- Probed endpoints, 2026-11-29, Ethereum registry only: 20 of 27 answered, 13 every lookup; the public names had 815 errors and 0 wrong or empty answers in 2,187 lookups, batched median 133 ms over 20 endpoints. The 9 found names with an Ethereum entry or record: 469 right, 0 wrong or empty, 71 errors in 540; the other 6 can fail only on the address ([lookup.csv](../data/name-lookup/lookup.csv)).
- 1,319 of 2,693 .wei names expire in February 2027, and anyone can renew any name. From block 26,523,616 the weekly census counts names that reach a new holder while the previous one keeps a mainnet scheme-1 entry: 0 of 226 by 2026-12-07 ([census](../data/name-lookup/census.json)).
<!-- /generated:name-lookup-facts -->
- Three conventions, none final: text `stealth-address-scheme-1`, text `stealth-meta-address[1]`, and draft ENSIP-30's data record `stealth-meta-address[<schemeId>][<coinType>]` ([ensips PR 88](https://github.com/ensdomains/ensips/pull/88), open on 2026-11-29), which the ENSv1 Public Resolver cannot store.

```sh
bun test test/name-lookup.test.ts            # offline
bun run name-lookup --stage census           # live, read-only, about 25 min; refresh: weekly
taskset -c 0,2,4,6 bun run name-lookup --stage lookup   # live, read-only, about 13 min
bun run tables
```
