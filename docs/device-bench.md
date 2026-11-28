# Device bench

How fast does a phone, tablet or computer browser scan announcements?

An iPhone 17 Pro in a browser scans about as fast as the Bazzite desktop in Bun ([scan cost](scan-cost.md)): the SDK within 12%, libsecp256k1 WASM faster. Anyone can add a device: the [page](https://xochi-fi.github.io/erc5564-scan-benchmark/) times every engine in one tap and submits the set in another.

<!-- generated:device-bench -->
| Device | Class | OS | Browser | JIT | Engine | Announcements | ms per announcement | Credit |
| --- | --- | --- | --- | --- | --- | ---: | ---: | --- |
| iPhone 17 Pro | phone | iOS 18.7 | DuckDuckGo 27.2 | on | crypto | 1,000 (0.60 s run) | 0.60 | owner |
| iPhone 17 Pro | phone | iOS 18.7 | DuckDuckGo 27.2 | on | crypto | 10,000 | 0.54 | owner |
| iPhone 17 Pro | phone | iOS 18.7 | DuckDuckGo 27.2 | on | sdk | 10,000 | 0.54 | owner |
| iPhone 17 Pro | phone | iOS 18.7 | DuckDuckGo 27.2 | on | wasm | 1,000 (0.09 s run) | 0.093 | owner |
| iPhone 17 Pro | phone | iOS 18.7 | DuckDuckGo 27.2 | on | wasm | 10,000 (0.87 s run) | 0.087 | owner |
<!-- /generated:device-bench -->

Lockdown Mode (no JIT) is unmeasured on a phone. As a proxy, Bun on a Turing node runs the same code with the JIT off.

<!-- generated:device-proxy -->
| Host | Runtime | JIT | Engine | ms per announcement |
| --- | --- | --- | --- | ---: |
| turing-node-3 | bun 1.4.4 | on | crypto | 1.75 |
| turing-node-3 | bun 1.4.4 | off (`BUN_JSC_useJIT=0`) | crypto | 10.86 |
| turing-node-3 | bun 1.4.4 | on | sdk | 1.68 |
| turing-node-3 | bun 1.4.4 | off (`BUN_JSC_useJIT=0`) | sdk | 11.04 |
<!-- /generated:device-proxy -->

"Run full benchmark" times each engine on 250 announcements of a pinned fixture (`phone-bench:v1`, a match every 1,000), then scans for about 5 s, repeating the fixture as needed, within 3 min in all. Every run is checked against the fixture schedule. The page's Content-Security-Policy blocks all network requests, so nothing leaves the device until the user submits, copies or downloads. Single runs and the class, JIT and notes fields are under Advanced.

"Submit results" opens one prefilled [issue](../.github/ISSUE_TEMPLATE/device-bench.yml) holding every run. A [workflow](../.github/workflows/device-bench.yml) runs [`record.ts`](../src/device-bench/record.ts) (schema, fixture digests, each run's oracle, plausible ranges), then opens a pull request adding the file to `data/device-bench/`, or comments with the reasons. A maintainer merges. The handle is recorded only on opt-in.

Caveat: timings that pass these checks could still be fabricated; results from pages before v10 hold one run each.

```sh
bun run device-bench:build && bun run device-bench:serve     # http://127.0.0.1:8790/; --host takes a tailnet IP
bun run device-bench:record --issue issue.md                 # validate and record a submission by hand
BUN_JSC_useJIT=0 bun run device-bench:cli --count 1000       # JavaScriptCore without JIT, the proxy rows
podman run --rm --network host -v "$PWD/src/device-bench:/work:ro,Z" mcr.microsoft.com/playwright:v1.57.0-noble \
  sh -c 'cd /tmp && npm i -s playwright@1.57.0 && cp /work/webkit-check.mjs . && node webkit-check.mjs http://127.0.0.1:8790/ webkit'   # or chromium
```
