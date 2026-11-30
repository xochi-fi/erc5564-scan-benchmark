# Browser discovery

Can a browser wallet find Base payments through keyless providers?

Three of six providers complete every run, and a saved checkpoint halves their requests.

<!-- generated:browser-discovery -->
| Endpoint | Completed | First fixture match (s) | Catch-up (s) | Browser fetch (s) | RPC calls | Real completeness |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Pocket | 6/6 | 1.356 / 0.463 | 1.577 / 0.714 | 1.572 / 0.710 | 12 / 6 | Exact 2/2 in every run |
| BlockPI | 6/6 | 1.443 / 0.583 | 1.724 / 0.873 | 1.718 / 0.869 | 12 / 6 | Exact 2/2 in every run |
| Sentio | 6/6 | 3.709 / 1.473 | 4.436 / 2.212 | 4.430 / 2.208 | 12 / 6 | Exact 2/2 in every run |
| Base public RPC | 0/6 | — | — | 0.683 / 0.678 | 3 / 3 | 0/2 seen before HTTP 429 on the first log page |
| dRPC | 0/6 | — | — | 0.354 / 0.348 | 3 / 3 | 0/2 seen before HTTP 400 on the first log page. The body reported a 100-block free-plan limit. |
| Blockscout RPC | 0/6 | — | — | 0.115 / 0.119 | 1 / 1 | 0/2 seen before HTTP 429 on chain ID |
<!-- /generated:browser-discovery -->

- Medians of three fresh and three resume runs, 2026-11-26; Pocket's fresh catch-up ranged 1.566–2.523 s ([method](../METHODS.md#browser-discovery)).
- All 204 requests get readable HTTP responses; a command-line OPTIONS request to Blockscout gets HTTP 403 without CORS headers.

```sh
bun x playwright install chromium   # once
mkdir -p results/browser-discovery-replay
bun run browser-discovery:serve results/browser-discovery-replay
bun run browser-discovery data/browser-discovery/reference.json results/browser-discovery-replay 3
bun run browser-discovery data/browser-discovery/reference.json results/browser-discovery-replay 1 replay   # loopback only, no provider
bun run browser-discovery:preflight results/browser-discovery-replay/preflight.json
bun run browser-discovery:reference results/browser-discovery-replay/reference.json   # recapture
```

[Data](../data/browser-discovery/)
