# Device bench

How fast does a phone, tablet or computer browser scan announcements?

An iPhone 17 Pro in a browser scans about as fast as the Bazzite desktop in Bun ([scan cost](scan-cost.md)): the SDK within 12%, libsecp256k1 WASM faster. No phone has run without the JIT yet; the `proxy` rows run the page's code in Bun with JavaScriptCore's JIT off.

<!-- generated:device-bench -->
| Device | Class | OS | Browser | JIT | Engine | Announcements | ms per announcement | Credit |
| --- | --- | --- | --- | --- | --- | ---: | ---: | --- |
| iPhone 17 Pro | phone | iOS 18.7 | DuckDuckGo 27.2 | on | crypto | 1,000 (0.60 s run) | 0.60 | owner |
| iPhone 17 Pro | phone | iOS 18.7 | DuckDuckGo 27.2 | on | crypto | 10,000 | 0.54 | owner |
| iPhone 17 Pro | phone | iOS 18.7 | DuckDuckGo 27.2 | on | sdk | 10,000 | 0.54 | owner |
| iPhone 17 Pro | phone | iOS 18.7 | DuckDuckGo 27.2 | on | wasm | 1,000 (0.09 s run) | 0.093 | owner |
| iPhone 17 Pro | phone | iOS 18.7 | DuckDuckGo 27.2 | on | wasm | 10,000 (0.87 s run) | 0.087 | owner |
| turing-node-3 | proxy | Linux | bun 1.4.4 (JavaScriptCore) | on | crypto | 1,000 (1.75 s run) | 1.75 | - |
| turing-node-3 | proxy | Linux | bun 1.4.4 (JavaScriptCore) | off (`BUN_JSC_useJIT=0`) | crypto | 1,000 | 10.86 | - |
| turing-node-3 | proxy | Linux | bun 1.4.4 (JavaScriptCore) | on | sdk | 1,000 (1.68 s run) | 1.68 | - |
| turing-node-3 | proxy | Linux | bun 1.4.4 (JavaScriptCore) | off (`BUN_JSC_useJIT=0`) | sdk | 1,000 | 11.04 | - |
<!-- /generated:device-bench -->

The [page](https://xochi-fi.github.io/erc5564-scan-benchmark/) runs every engine in one tap and submits them as one issue; a [workflow](../.github/workflows/device-bench.yml) checks it with [`record.ts`](../src/device-bench/record.ts) and opens a pull request. Timings that pass those checks could still be fabricated.

```sh
bun run device-bench:build && bun run device-bench:serve     # http://127.0.0.1:8790/; --host takes a tailnet IP
bun run device-bench:record --issue issue.md                 # validate and record a submission by hand
BUN_JSC_useJIT=0 bun run device-bench:cli --count 1000       # a proxy row
podman run --rm --network host -v "$PWD/src/device-bench:/work:ro,Z" mcr.microsoft.com/playwright:v1.57.0-noble \
  sh -c 'cd /tmp && npm i -s playwright@1.57.0 && cp /work/webkit-check.mjs . && node webkit-check.mjs http://127.0.0.1:8790/ webkit'   # or chromium
```
