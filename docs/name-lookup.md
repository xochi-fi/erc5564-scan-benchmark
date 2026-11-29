# Name lookup

A sender types a name such as `gns.gwei`, `eth.wei` or `ur.integration-tests.eth`. What does it cost to get from the name to a stealth meta-address, how often is the answer right, who sees the name, and do stealth records on names agree with ERC-6538?

<!-- generated:name-lookup-answer -->
In this harness's replay of the SDK's call sequence at main (`e7c70fc`), a name with no ERC-6538 entry takes 7 requests in 7 round trips, about 470 ms; reading the same five chains batched takes 6 requests in 2 round trips, about 144 ms, on the same endpoints. 45 of 45 replayed lookups of the 15 names that carry a record or an entry returned the expected entry, and the 20 probed endpoints that answered gave 0 wrong or empty answers.
<!-- /generated:name-lookup-answer -->

<!-- generated:name-lookup -->
| Name | Who learns the name (read from call data and source) | Replay, SDK main `e7c70fc` | Replay, before PR 272 `e541fca` | Batched, same five chains | Expected answers, by column |
| --- | --- | ---: | ---: | ---: | ---: |
| `ur.integration-tests.eth`, no entry | RPC provider: the name and record key; with an avatar record, the avatar host | 7 req, 7 RT, 470 ms | 13 req, 13 RT, 815 ms | 6 req, 2 RT, 145 ms | 12/12, 12/12, 12/12 |
| `eth.wei`, no entry | RPC provider: the namehash, which registration logs reverse; the replay sends the name (`computeId`) | 7 req, 7 RT, 459 ms | 13 req, 13 RT, 881 ms | 6 req, 2 RT, 139 ms | 12/12, 12/12, 12/12 |
| `gns.gwei`, no entry | RPC provider: the namehash, which registration logs reverse; the replay sends the name (`computeId`) | 7 req, 7 RT, 479 ms | 13 req, 13 RT, 867 ms | 6 req, 2 RT, 144 ms | 12/12, 12/12, 12/12 |
| 6 names with an entry first on Base | as above, by system | 4 req, 4 RT, 279 ms | 6 req, 6 RT, 398 ms | 6 req, 2 RT, 145 ms | 18/18, 18/18, 18/18 |
| 9 names with an entry first on Ethereum | as above, by system | 3 req, 3 RT, 204 ms | 4 req, 4 RT, 263 ms | 6 req, 2 RT, 137 ms | 27/27, 27/27, 27/27 |
| Offchain `.eth` | RPC provider, then the gateway operator: name and client IP (`offchaindemo.eth` resolver `0x35b9…e237`, ENSIP-10) | not run | not run | not run | - |
| DNS name | RPC provider, then the DNSSEC gateway operator (`.com` resolver `0xf142…2025`, ENSIP-10) | not run | not run | not run | - |

On the SDK's own endpoints from i7-13700K (Bazzite), 2026-11-29: each public name 12 times per column, each found name 3 times; SDK main was `e7c70fc` when the run started. The replays are this repo's re-implementation of the SDK's sequence (Bun, viem), not the SDK running; ms is network time with pacing waits removed. Both replays also send the resolved address to the RPC providers of the four other chains. Offchain and DNS rows come from the registry and documentation; no gateway was called, and no tested name has an avatar record.
<!-- /generated:name-lookup -->

<!-- generated:name-census -->
| Census | .eth | .wei | .gwei |
| --- | ---: | ---: | ---: |
| Names, top-level (subnames) | not enumerated | 2,448 (433) | 2,905 (1,644) |
| Primary names set | - | 197 | 154 |
| ERC-6538 registrants with a primary name | 13 of 123 | 0 of 123 | 4 of 123 |
| Text `stealth-address-scheme-1` | 0 | 0 | 3: 3 equal |
| Text `stealth-meta-address[1]` | 1: 1 stranded, no entry | 0 | 0 |
| Text `com.opaque.meta` | 0 | 0 | 0 |
| ENSIP-30 data record | 0 | 0 | 0 |
| Largest expiry month, renewals applied; expired so far | - | 1,321 in 2027-02; 0 | 1,309 in 2027-07; 0 |
| Labels ENSIP-15 rejects (changes) | - | 9 (2) | 11 (0) |
| Labels on both .wei and .gwei (different first registrant) | - | 957 (938) |  |
| Labels on all three resolving to different addresses | 472 of 558 |  |  |
| Names resolving to a mainnet registrant, last handed over after its entry (derived) | 1 of 5 | 0 of 0 | 2 of 5 |
| Reachable on-name record that differs from the registry | none found |  |  |
| Lapsed .eth names still resolving: in grace, past grace | 48 of 51, 89 of 92 | zero at expiry (contract) |  |

Census at block 26,523,616 on 2026-11-29, Ethereum mainnet. Records: every address since block 9,380,380; a second provider set checks them from block 24,000,000 on the two NameNFTs and three ENS Public Resolvers only. Stranded: the registry now points the name at another resolver, so resolution never reads the record. Registrants: 123 addresses with a live ERC-6538 entry, any scheme (37 on a mainnet, 86 on Sepolia only). The hand-over row does not show whose keys they are: a buyer who registered first counts too. Lapsed .eth: 227 registrations from two six-hour windows a year and 45 or 135 days back.
<!-- /generated:name-census -->

<!-- generated:name-lookup-facts -->
- Probed endpoints, Ethereum registry only, the three public names: 20 of 27 answered and 12 answered every lookup; 830 of 2,187 lookups errored, 0 were wrong or empty, 0 came from a head more than 2 blocks behind. Names with a record or entry, once per mode: 761 right, 0 wrong or empty, 139 errors in 900 lookups on answering endpoints. Batched, 2 round trips: median 135 ms over 20 endpoints; sequential, 3: 212 ms ([lookup.csv](../data/name-lookup/lookup.csv)).
- 1,321 of 2,448 .wei names expire in February 2027, and anyone can renew any name. From block 26,523,616 (2026-11-29) the weekly census counts names that reach a new holder, by transfer or by re-registration after expiry, while the previous holder keeps ERC-6538 keys ([census](../data/name-lookup/census.json)).
<!-- /generated:name-lookup-facts -->
- Three conventions, none final: text `stealth-address-scheme-1`, text `stealth-meta-address[1]`, and draft ENSIP-30's data record `stealth-meta-address[<schemeId>][<coinType>]` ([ensips PR 88](https://github.com/ensdomains/ensips/pull/88), open on 2026-11-30), which the ENSv1 Public Resolver cannot store.

```sh
bun test test/name-lookup.test.ts            # offline
bun run name-lookup --stage census           # live, read-only, about 25 min; refresh: weekly
taskset -c 0,2,4,6 bun run name-lookup --stage lookup   # live, read-only, about 13 min
bun run tables
```
