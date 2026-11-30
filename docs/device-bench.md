# Device bench

How fast does a phone, tablet or computer browser scan announcements?

An iPhone 17 Pro in a browser scans about as fast as the i7-13700K desktop in Bun ([scan cost](scan-cost.md)): the SDK within 12%, libsecp256k1 WASM faster ([hardware](../README.md#hardware)). No phone has run without the JIT yet; the table runs the page's code on a Cortex-A76 node in Bun with JavaScriptCore's JIT on and off, and in Hermes, React Native's engine, whose default build has no JIT and no WebAssembly ([JavaScript engines](js-engines.md)).

<!-- generated:device-bench -->
| Host | Runtime | JIT | Engine | Announcements | ms per announcement |
| --- | --- | --- | --- | ---: | ---: |
| Cortex-A76 (Turing RK1) node 3 | hermes 1.0.0 (Hermes) | none (built without, `HERMESVM_ALLOW_JIT=0`) | crypto | 1,000 × 3 | 92.86 |
| Cortex-A76 (Turing RK1) node 3 | bun 1.4.4 (JavaScriptCore) | on | crypto | 1,000 (1.75 s run) | 1.75 |
| Cortex-A76 (Turing RK1) node 3 | bun 1.4.4 (JavaScriptCore) | off (`BUN_JSC_useJIT=0`) | crypto | 1,000 | 10.86 |
| Cortex-A76 (Turing RK1) node 3 | hermes 1.0.0 (Hermes) | none (built without, `HERMESVM_ALLOW_JIT=0`) | sdk | 1,000 × 3 | 93.13 |
| Cortex-A76 (Turing RK1) node 3 | bun 1.4.4 (JavaScriptCore) | on | sdk | 1,000 (1.68 s run) | 1.68 |
| Cortex-A76 (Turing RK1) node 3 | bun 1.4.4 (JavaScriptCore) | off (`BUN_JSC_useJIT=0`) | sdk | 1,000 | 11.04 |
<!-- /generated:device-bench -->

The [page](https://xochi-fi.github.io/erc5564-scan-benchmark/) runs every engine in one tap and submits them as one issue; a [workflow](../.github/workflows/device-bench.yml) checks it with [`record.ts`](../src/device-bench/record.ts) and opens a pull request. Timings that pass those checks could still be fabricated.

A browser cannot see the CPU, so desktops name it ([method](../METHODS.md#device-bench)).

```sh
bun run device-bench:build && bun run device-bench:serve     # http://127.0.0.1:8790/; --host takes a tailnet IP
bun run device-bench:record --issue issue.md                 # validate and record a submission by hand
BUN_JSC_useJIT=0 bun run device-bench:cli --count 1000       # a proxy row
bun run src/device-bench/hermes.ts results/hermes crypto 1000 # bundle for: hermesc -O -Xasync-generators -emit-binary; hermes -Xasync-generators
podman run --rm --network host -v "$PWD/src/device-bench:/work:ro,Z" mcr.microsoft.com/playwright:v1.57.0-noble \
  sh -c 'cd /tmp && npm i -s playwright@1.57.0 && cp /work/webkit-check.mjs . && node webkit-check.mjs http://127.0.0.1:8790/ webkit'   # or chromium
```
