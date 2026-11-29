# Chain volume

How many ERC-5564 announcements exist per chain, and can a keyless client fetch them all?

Yes on all seven chains. Of 190 endpoints probed, 105 answer `eth_getLogs` and 77 accept a query from the deploy block ([method](../METHODS.md#chain-volume)).

<!-- generated:chain-volume -->
| Chain | Deploy block | Announcements | First - last announcement | Per month (since first) | Keyless endpoints: listed / probed / answered getLogs / full history | Max span of full-history endpoints, blocks: median [min-max] | Best keyless cold start | Naive cold start (chainlist order) | Keyless indexers |
| --- | ---: | --- | --- | ---: | --- | --- | --- | --- | --- |
| Ethereum | 20,042,207 | **298**: Blockscout v2 = Routescan = RPC (2 endpoint sets) | 21,140,089 (2024-11-08) - 26,499,925 (2026-11-26) | 12.1 (30-36 in each of the last 3 months) | 72 / 36 / 17 / 11 | 1,001 [10 - whole history]; 2 took the whole history | OK, exact: 30 requests, 3 s of request time (8 s paced), 335 KiB | OK, exact: 1,299 requests, 26 min paced | Blockscout v2 OK (50/page); Routescan OK (100/page, ~441 blocks behind head); Blockscout etherscan-API timed out (90 s) or 429 |
| Base | 15,502,414 | **679**: RPC only (matches both partial runs on their silent-free prefixes) | 16,819,551 (2024-07-08) - 62,245,129 (2026-11-25) | 23.7 | 41 / 33 / 16 / 11 (3 of the 11 return silent empty results) | 1,001 [10 - 63,752] (none took the whole history) | OK, parallel: 16,296 requests, 48 min of request time (28 min paced), 1,394 KiB | FAILED: 8,000-request budget spent at 17% of history (34 min paced, 457 announcements so far) | Blockscout: Cloudflare challenge (blocked); Basescan/Etherscan: key required |
| Arbitrum One | 219,468,264 | **19**: RPC (2 endpoint sets agree) | 434,497,958 (2026-02-21) - 522,929,374 (2026-11-10) | 2.1 | 35 / 27 / 15 / 12 | 551 [10 - whole history]; 1 took the whole history | OK: 52 requests, 8 s of request time (14 s paced), 26 KiB | OK: 68 requests, 17 s paced | Blockscout: Cloudflare challenge (blocked) |
| OP Mainnet | 121,097,390 | **2**: Blockscout v2 = Blockscout etherscan-API = RPC | 154,353,397 (2026-07-17) - 154,455,081 (2026-07-20) | 0.5 | 36 / 25 / 18 / 13 | 5,001 [50 - whole history]; 2 took the whole history | OK, exact: 40 requests, 6 s of request time (10 s paced), 4 KiB | OK, exact: 3,930 requests, 18 min paced | Blockscout (explorer.optimism.io) OK |
| Gnosis | 34,349,356 | **3**: RPC (2 endpoint sets agree) | 40,967,594 (2025-07-07) - 41,054,058 (2025-07-12) | 0.2 | 25 / 20 / 10 / 9 | 10,000 [101 - whole history]; 3 took the whole history | OK: 34 requests, 15 s of request time (17 s paced), 5 KiB | OK: 4,268 requests, 72 min paced | Blockscout: Cloudflare challenge (blocked) |
| Polygon PoS | 57,888,814 | **9**: RPC (2 endpoint sets agree) | 85,999,710 (2026-04-25) - 95,895,782 (2026-10-21) | 1.3 | 40 / 28 / 15 / 10 | 1,001 [51 - whole history]; 2 took the whole history | OK: 40 requests, 8 s of request time (12 s paced), 12 KiB | OK: 4,026 requests, 17 min paced | Blockscout: Cloudflare challenge (blocked) |
| Sepolia | 5,486,597 | **1,039**: Routescan = RPC (2 endpoint sets); **Blockscout has 1,026** | 6,241,244 (2024-07-04) - 12,186,737 (2026-11-22) | 36.1 | 30 / 21 / 14 / 11 | 10,001 [50 - whole history]; 2 took the whole history (one 3-block value excluded: a head-lag artifact, see caveats) | OK: 30 requests, 4 s of request time (8 s paced), 1,227 KiB | OK: 80 requests, 66 s paced | Blockscout v2 and etherscan-API: 13 missing; Routescan OK |
<!-- /generated:chain-volume -->

![Requests to fetch each chain's full history by strategy](figures/cold-start-requests.svg)

## Findings

1. Sequential Base backfill at 1,000 blocks needs ~47,000 requests and over 3 h; the SDK's default walk from block 0 needs 5,300 (Ethereum) to 105,550 (Arbitrum) ([summary](../data/chain-volume/summary.md)).

## Weekly refresh

<!-- generated:chain-volume-refresh -->
| Chain | Recorded 2026-11-26 | Latest 2026-11-28 | Per month | Status |
| --- | ---: | ---: | ---: | --- |
| Ethereum | 298 | 302 | 12.3 | agree |
| Base | 679 | 685 | 23.9 | agree |
| Arbitrum One | 19 | 19 | 2.1 | agree |
| OP Mainnet | 2 | 2 | 0.5 | agree |
| Gnosis | 3 | 3 | 0.2 | agree |
| Polygon PoS | 9 | 9 | 1.3 | agree |
| Sepolia | 1,039 | 1,040 | 36.1 | agree |

Still silent on 2026-11-28: Base `base.daybreak-rpc.network`, `rpc.baseazul.dev`; OP Mainnet `public.1rpc.io`. Base `rpc.degenprotocol.io` returned every known announcement this time, after empty answers on 2026-11-26. Detail per endpoint and vantage is in [2026-11-28.json](../data/chain-volume/refresh/2026-11-28.json).
<!-- /generated:chain-volume-refresh -->

## Wallet guidance

1. Start at the deploy block; checkpoint only after a successful scan.
2. On a range or size error, use the reported limit or halve the page.
3. Try the user's RPC, then fallbacks by cap (Tenderly: whole history except Base; Gnosis: rpc.gnosischain.com).
4. [Cross-check](rpc-recovery.md) empty pages against a second provider.
5. Reject a provider that fails the [Transfer canary](omission-cause.md) at startup.

## Umbra

<!-- generated:umbra -->
| Chain | Umbra deploy block | Umbra announcements | First - last |
| --- | ---: | ---: | --- |
| Ethereum | 12,343,914 | 25,558 | 2021-05-18 - 2026-11-24 |
| Base | 10,761,374 | 7,955 | 2024-02-20 - 2026-11-20 |
| Arbitrum One | 7,285,883 | 100,196 | 2022-03-18 - 2026-11-16 |
| OP Mainnet | 4,069,556 | 72,277 | 2022-03-18 - 2026-11-06 |
| Gnosis | 28,237,950 | 202 | 2023-06-08 - 2026-02-18 |
| Polygon PoS | 20,750,142 | 102,552 | 2021-11-03 - 2026-11-18 |
| Sepolia | 3,539,169 | 9,690 | 2023-05-31 - 2026-11-23 |
<!-- /generated:umbra -->

Counts include spam and test traffic; [Fluidkey](https://docs.fluidkey.com/technical-documentation/technical-walkthrough) and shielded pools emit none. Pocket, routeme and xrpc change answers within minutes.

```sh
bun test test/chain-volume.test.ts
bun run chain-volume --stage endpoints
bun run chain-volume --stage reference
bun run chain-volume --stage probe                      # ~10-25 min per chain
bun run chain-volume --stage retrieve
bun run chain-volume --stage retrieve --chains base --strategy parallel --max-requests 60000 --max-minutes 300   # resumable
bun run chain-volume --stage consistency,verify-deploy
bun run chain-volume --stage umbra-reference,umbra-retrieve,umbra-verify-deploy
bun run chain-volume --stage report
bun run chain-volume:refresh --vantage 'residential, Europe'
```

[Data](../data/chain-volume/)
