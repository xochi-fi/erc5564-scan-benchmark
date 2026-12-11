# Chain volume

How many ERC-5564 announcements exist per chain, and can a keyless client fetch them all?

Yes on all seven chains, given a second provider set. 105 of 190 probed endpoints answer `eth_getLogs`; 77 serve the deploy block ([method](../METHODS.md#chain-volume)).

<!-- generated:chain-volume -->
| Chain | Deploy block | Announcements | First - last announcement | Per month (since first) | Keyless endpoints: listed / probed / answered getLogs / full history | Max span of full-history endpoints, blocks: median [min-max] | Best keyless cold start | Naive cold start (chainlist order) | Keyless indexers |
| --- | ---: | --- | --- | ---: | --- | --- | --- | --- | --- |
| Ethereum | 20,042,207 | **298**: Blockscout v2 = Routescan = RPC (2 endpoint sets) | 21,140,089 (2024-11-08) - 26,499,925 (2026-11-26) | 12.1 (30-36 in each of the last 3 months) | 72 / 36 / 17 / 11 | 1,001 [10 - whole history]; 2 took the whole history | OK, exact: 30 requests, 3 s of request time (8 s paced), 335 KiB | OK, exact: 1,299 requests, 26 min paced | Blockscout v2 OK (50/page); Routescan OK (100/page, ~441 blocks behind head); Blockscout etherscan-API timed out (90 s) or 429 |
| Base | 15,502,414 | **686**: RPC only (matches both partial runs on their silent-free prefixes); 679 from the backfill + 7 (recheck 2026-11-29) | 16,819,551 (2024-07-08) - 62,245,129 (2026-11-25) | 24.0 | 41 / 33 / 16 / 11 (on 2026-11-26, 3 of the 11 returned silent empty results) | 1,001 [10 - 63,752] (none took the whole history) | INCOMPLETE, parallel: 679 of 686, 7 missing without an error; 16,296 requests, 48 min of request time (28 min paced), 1,394 KiB; recheck 2026-11-29: 2,963 requests | FAILED: 8,000-request budget spent at 17% of history (34 min paced, 457 announcements so far) | Blockscout: Cloudflare challenge (blocked); Basescan/Etherscan: key required |
| Arbitrum One | 219,468,264 | **19**: RPC (2 endpoint sets agree) | 434,497,958 (2026-02-21) - 522,929,374 (2026-11-10) | 2.1 | 35 / 27 / 15 / 12 | 551 [10 - whole history]; 1 took the whole history | OK: 52 requests, 8 s of request time (14 s paced), 26 KiB | OK: 68 requests, 17 s paced | Blockscout: Cloudflare challenge (blocked) |
| OP Mainnet | 121,097,390 | **2**: Blockscout v2 = Blockscout etherscan-API = RPC | 154,353,397 (2026-07-17) - 154,455,081 (2026-07-20) | 0.5 | 36 / 25 / 18 / 13 | 5,001 [50 - whole history]; 2 took the whole history | OK, exact: 40 requests, 6 s of request time (10 s paced), 4 KiB | OK, exact: 3,930 requests, 18 min paced | Blockscout (explorer.optimism.io) OK |
| Gnosis | 34,349,356 | **3**: RPC (2 endpoint sets agree) | 40,967,594 (2025-07-07) - 41,054,058 (2025-07-12) | 0.2 | 25 / 20 / 10 / 9 | 10,000 [101 - whole history]; 3 took the whole history | OK: 34 requests, 15 s of request time (17 s paced), 5 KiB | OK: 4,268 requests, 72 min paced | Blockscout: Cloudflare challenge (blocked) |
| Polygon PoS | 57,888,814 | **9**: RPC (2 endpoint sets agree) | 85,999,710 (2026-04-25) - 95,895,782 (2026-10-21) | 1.3 | 40 / 28 / 15 / 10 | 1,001 [51 - whole history]; 2 took the whole history | OK: 40 requests, 8 s of request time (12 s paced), 12 KiB | OK: 4,026 requests, 17 min paced | Blockscout: Cloudflare challenge (blocked) |
| Sepolia | 5,486,597 | **1,039**: Routescan = RPC (2 endpoint sets); **Blockscout has 1,026** | 6,241,244 (2024-07-04) - 12,186,737 (2026-11-22) | 36.1 | 30 / 21 / 14 / 11 | 10,001 [50 - whole history]; 2 took the whole history (one 3-block value excluded: a head-lag artifact, see caveats) | OK: 30 requests, 4 s of request time (8 s paced), 1,227 KiB | OK: 80 requests, 66 s paced | Blockscout v2 and etherscan-API: 13 missing; Routescan OK |
<!-- /generated:chain-volume -->

![Requests each strategy spent on each chain's history](figures/cold-start-requests.svg)

## Findings

1. A sequential 1,000-block Base backfill needs ~47,000 requests, over 3 h; the SDK's default walk from block 0 needs 5,300 (Ethereum) to 105,550 (Arbitrum) ([summary](../data/chain-volume/summary.md)).

<!-- generated:chain-volume-rechecks -->
Base: the 2026-11-26 keyless backfill missed 7 of 686; blocks 58,943,524–60,416,103 came back empty without an error. A recheck by two disjoint endpoint sets on 2026-11-29 found them ([recheck](../data/chain-volume/canonical/recheck-base-58943524-60416103.json)). The backfill kept no per-window provider log. Re-asked on 2026-11-29, 5 hosts, windows of 100 and 1,000 blocks (10,000 for the one endpoint only): one endpoint answered short or empty in 2 of 27 re-asks near the missed blocks (2 of 27 elsewhere); 3 other hosts (2 operators), 108 answers, none short or empty; likely cause, not proven; one host not tested (36 of 36 requests rate-limited) ([re-ask](../data/chain-volume/reask/base-2026-11-29.json)).
<!-- /generated:chain-volume-rechecks -->

## Weekly refresh

<!-- generated:chain-volume-refresh -->
| Chain | Through the 2026-11-26 baseline block | Latest 2026-12-07 | Per month | Status | Feed check |
| --- | ---: | ---: | ---: | --- | --- |
| Ethereum | 298 | 315 | 12.6 | agree | same rows through 26,576,988 |
| Base | 686 | 714 | 24.6 | agree | same rows through 67,145,356 |
| Arbitrum One | 19 | 19 | 2.0 | agree | same rows through 531,039,419 |
| OP Mainnet | 2 | 2 | 0.4 | agree | same rows through 160,515,496 |
| Gnosis | 3 | 3 | 0.2 | agree | same rows through 49,662,675 |
| Polygon PoS | 9 | 9 | 1.2 | agree (partial: agreed through 98509010 of 98635407; set B stopped at block 98509011: time budget exhausted at block 98509011) | same rows through 98,509,010 (refresh 108,004 blocks behind) |
| Sepolia | 1,039 | 1,144 | 39.3 | agree | same rows through 12,287,471 |

Still silent on 2026-12-07: Base `base.daybreak-rpc.network`; OP Mainnet `public.1rpc.io`. One Base endpoint (caught by the re-ask 2026-11-29): 0 of 14 answers empty for 7 known announcements, each asked twice at 1,000 blocks (6 requests). Base `rpc.degenprotocol.io`, `rpc.baseazul.dev`: errors. 45 endpoint checks differ between residential, Europe (2026-11-30) and GitHub-hosted runner, Azure eastus2 (2026-12-07). Feed check against the feed branch bc1c76c. Detail per endpoint and vantage is in [2026-11-30.jsonl](../data/chain-volume/refresh/2026-11-30.jsonl) and [2026-12-07.jsonl](../data/chain-volume/refresh/2026-12-07.jsonl).
<!-- /generated:chain-volume-refresh -->

## Wallet guidance

1. Start at the deploy block; checkpoint only after a successful scan.
2. On a range or size error, use the reported limit or halve the page.
3. Try the user's RPC, then fallbacks by cap (Tenderly: whole history except Base; Gnosis: rpc.gnosischain.com).
4. [Cross-check](rpc-recovery.md) empty pages with a second provider; reject one failing the [Transfer canary](omission-cause.md).

## Umbra

<!-- generated:umbra -->
| Chain | Umbra deploy block | Umbra announcements | First - last | Check |
| --- | ---: | ---: | --- | --- |
| Ethereum | 12,343,914 | 25,558 | 2021-05-18 - 2026-11-24 | one keyless pass, not cross-checked: a lower bound |
| Base | 10,761,374 | 7,955 | 2024-02-20 - 2026-11-20 | one keyless pass, not cross-checked: a lower bound |
| Arbitrum One | 7,285,883 | 100,196 | 2022-03-18 - 2026-11-16 | one keyless pass, not cross-checked: a lower bound |
| OP Mainnet | 4,069,556 | 72,277 | 2022-03-18 - 2026-11-06 | one keyless pass, not cross-checked: a lower bound |
| Gnosis | 28,237,950 | 202 | 2023-06-08 - 2026-02-18 | one keyless pass, not cross-checked: a lower bound |
| Polygon PoS | 20,750,142 | 102,552 | 2021-11-03 - 2026-11-18 | one keyless pass, not cross-checked: a lower bound |
| Sepolia | 3,539,169 | 9,690 | 2023-05-31 - 2026-11-23 | one keyless pass, not cross-checked: a lower bound; blockscout-v2 counts 9,659 |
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
bun run chain-volume:recheck --chain base --from 58943524 --to 60416103 --set-a base.gateway.tenderly.co,gateway.tenderly.co --set-b base.rpc.sentio.xyz
bun run chain-volume:reask --chain base --hosts HOST,... --targets BLOCK,... --controls BLOCK,...
```

[Data](../data/chain-volume/)
