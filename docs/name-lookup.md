# Name lookup

A sender types `gns.gwei`, `eth.wei` or `ur.integration-tests.eth`. What does it cost to get from the name to a stealth meta-address, how often is the answer right, who sees the name, and do stealth records on names agree with ERC-6538?

Batched through Multicall3, a name takes two round trips and about 140 ms; the SDK's sequence takes 13 requests and about 0.8 s, most of it a registry check on five chains in turn. No endpoint that answered gave a wrong, empty or stale value. Stealth records on names are rare, and none disagrees with the registry yet. The three names have no registry entry; entry lookups are on [sender lookup](sender-lookup.md).

<!-- generated:name-lookup -->
| Name | Who learns the name, from what is sent | Round trips: SDK / sequential / batched / parallel | Median ms: SDK / sequential / batched / parallel | Correct (endpoints answering) | Wrong, empty, stale, error |
| --- | --- | ---: | ---: | ---: | ---: |
| `ur.integration-tests.eth` | RPC provider: the name and record key | 13 / 3 / 2 / 2 | 825 / 199 / 150 / 150 | 472 of 567 (21 of 27) | 0, 0, 0, 95 |
| `eth.wei` | RPC provider: the namehash, which registration logs reverse; the SDK sends the name | 13 / 3 / 2 / 2 | 793 / 214 / 146 / 139 | 471 of 567 (21 of 27) | 0, 0, 0, 96 |
| `gns.gwei` | RPC provider: the namehash, which registration logs reverse; the SDK sends the name | 13 / 3 / 2 / 2 | 830 / 203 / 139 / 139 | 471 of 567 (21 of 27) | 0, 0, 0, 96 |
| Offchain `.eth` | RPC provider, then the gateway operator: name and client IP (`offchaindemo.eth` resolver `0x35b9…e237`, ENSIP-10) | +1 HTTP per record | not run | not run | - |
| DNS name | RPC provider, then the DNSSEC gateway operator (`.com` resolver `0xf142…2025`, ENSIP-10) | +1 HTTP per record | not run | not run | - |

Lookups on 2026-11-29 from i7-13700K (Bazzite): 9 per mode on each of 27 endpoints; the SDK sequence 12 times per name on its own fallback list. ms is network time with this run's pacing waits removed. Offchain and DNS rows are read from the registry and documentation; no gateway was called.
<!-- /generated:name-lookup -->

<!-- generated:name-census -->
| Census | .eth | .wei | .gwei |
| --- | ---: | ---: | ---: |
| Names, top-level (subnames) | not enumerated | 2,448 (433) | 2,905 (1,644) |
| Primary names set | - | 197 | 154 |
| ERC-6538 registrants with a primary name | 13 of 122 | 0 of 122 | 4 of 122 |
| Text `stealth-address-scheme-1` | 0 | 0 | 3: 3 equal |
| Text `stealth-meta-address[1]` | 1: 0 equal, 1 stranded | 0 | 0 |
| ENSIP-30 data record | 0 | 0 | 0 |
| Largest expiry month, renewals applied | - | 1,321 in 2027-02 | 1,309 in 2027-07 |
| Labels ENSIP-15 rejects (changes) | - | 9 (2) | 11 (0) |
| Labels on both .wei and .gwei (different first registrant) | - | 957 (938) |  |
| Labels on all three resolving to different addresses | 472 of 558 |  |  |
| Names resolving to a registrant whose entry predates the last hand-over | 1 of 5 | 0 of 0 | 2 of 5 |
| On-name record that differs from the registry | none found |  |  |
| Lapsed .eth names still resolving: in grace, past grace | 48 of 51, 89 of 92 | zero at expiry (contract) |  |

Census at block 26,523,616 on 2026-11-29, Ethereum mainnet. Records: every address since block 9,380,380, a second provider set from block 24,000,000. Registrants: 122 addresses with a live ERC-6538 entry on any chain. Lapsed .eth: 227 registrations from two six-hour windows a year and 45 or 135 days back.
<!-- /generated:name-census -->

<!-- generated:name-lookup-facts -->
- 1,321 of 2,448 .wei names expire in February 2027, and anyone can renew any name. From block 26,523,616 (2026-11-29) the weekly census counts names handed to a new holder while the previous one keeps ERC-6538 keys ([census](../data/name-lookup/census.json)).
- The SDK at [`e541fca`](https://github.com/xochi-fi/xochi-sdk/blob/e541fca6796df5c72f51e3e3c872165f09b9550c/packages/widget/src/lib/recipient/index.ts#L306-L419) (PR 272 open) reads five chains' registries one after another, 13 requests per name here, and never reads a record on a .wei or .gwei name.
<!-- /generated:name-lookup-facts -->
- Three conventions, none final: text `stealth-address-scheme-1`, text `stealth-meta-address[1]`, and draft ENSIP-30's data record `stealth-meta-address[<schemeId>][<coinType>]` ([ensips PR 88](https://github.com/ensdomains/ensips/pull/88), open), which the ENSv1 Public Resolver cannot store.

```sh
bun test test/name-lookup.test.ts            # offline
bun run name-lookup --stage census           # live, read-only, about 25 min; refresh: weekly
taskset -c 0,2,4,6 bun run name-lookup --stage lookup   # live, read-only, about 8 min
bun run tables
```
