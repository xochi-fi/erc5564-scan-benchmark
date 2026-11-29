# Sender lookup

How fast and reliable is the sender side, looking up a recipient's stealth meta-address before paying?

It takes one `stealthMetaAddressOf` call to the ERC-6538 registry, and no keyless endpoint returned a wrong or empty entry, not even those that [silently omit logs](omission-cause.md). Every failure was an error (rate limit, auth wall, no `eth_call`), so a sender can fall back, but a stale or cleared entry gives no signal.

<!-- generated:sender-lookup -->
| Chain | Registrations | Registrants | Blocks cross-checked | Endpoints | Answered | All correct | Calls: correct / error / wrong / empty | Median lookup, ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Ethereum | 15 | 11 | 100% | 27 | 21 | 15 | 256 / 122 / 0 / 0 | 70 |
| Base | 17 | 17 | 100% | 25 | 21 | 15 | 224 / 76 / 0 / 0 | 82 |
| Arbitrum One | 20 | 11 | 100% | 22 | 12 | 10 | 156 / 152 / 0 / 0 | 97 |
| OP Mainnet | 2 | 2 | 100% | 23 | 19 | 15 | 130 / 54 / 0 / 0 | 68 |
| Gnosis | 0 | 0 | 100% | 13 | 10 | 8 | 18 / 8 / 0 / 0 | 96 |
| Polygon PoS | 9 | 3 | 100% | 22 | 17 | 12 | 142 / 78 / 0 / 0 | 78 |
| Sepolia | 201 | 88 | 100% | 17 | 13 | 10 | 160 / 78 / 0 / 0 | 75 |
| All |  |  |  | 149 | 113 | 85 | 1,086 / 568 / 0 / 0 | 78 |

Lookups on 2026-11-28, every probed endpoint, each target twice. Correct answers include the empty ones expected for unregistered addresses; empty counts only wrongly empty answers.
<!-- /generated:sender-lookup -->

- The Xochi SDK [resolver](https://github.com/xochi-fi/xochi-sdk/blob/e4efe00c87086642fc2dae147f2fc94b964d0ebc/packages/widget/src/lib/recipient/index.ts#L163-L195) parses each entry and reports an RPC error as unavailable, not unregistered, and every endpoint in its [fallback list](https://github.com/xochi-fi/xochi-sdk/blob/e4efe00c87086642fc2dae147f2fc94b964d0ebc/packages/widget/src/wagmi.ts#L82-L97) answered every lookup ([endpoints](../data/sender-lookup/endpoints.csv)). Its `eth_getCode` before every read re-checks a deployment confirmed on all seven chains ([chains.json](../data/sender-lookup/chains.json)).
<!-- generated:sender-lookup-facts -->
- Of 137 entries, 23 changed keys, 9 hold invalid scheme-1 keys and 5 were cleared. The registry returns the newest with no age; cleared, unregistered and wrong-scheme lookups all return empty ([registrations](../data/sender-lookup/registrations.csv)).
- No ENS record is standardized ([draft ENSIP](https://discuss.ens.domains/t/rfc-privacy-preserving-names-ensip-for-stealth-address-resolution/22354)). 5 of 11 mainnet registrants have a primary name, none sets the draft record, and name to address costs one extra `eth_call` ([chains.json](../data/sender-lookup/chains.json)).
<!-- /generated:sender-lookup-facts -->

```sh
bun test test/sender-lookup.test.ts                        # offline
bun run sender-lookup --stage registry,lookup,ens,record,crosscheck   # live, read-only; refresh: weekly
bun run tables
```
