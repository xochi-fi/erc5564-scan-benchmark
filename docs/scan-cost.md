# Scan cost

How long does a local ERC-5564 scan take?

Nearly all of the ScopeLift SDK's scan time is pure-JS curve arithmetic. libsecp256k1 does the same check several times faster as WASM, and faster still native. The pure-JS rows take about three times as long under Node as under Bun ([JavaScript engines](js-engines.md)).

<!-- generated:scan-engines -->
| Library | Runtime | Threads | Fixtures | i7-13700K, µs | Speed-up | Cortex-A76 node 1, µs | Speed-up |
| --- | --- | ---: | --- | ---: | ---: | ---: | ---: |
| ScopeLift SDK | Bun 1.4.4 | 1 | 100k, 1M / 100k, 1M | 483.6 | 1.00× | 1,749.1 | 1.00× |
| ScopeLift SDK | Node 26.13.1 | 1 | 100k / 10k | 1,330.8 | 0.36× | 4,944.2 | 0.35× |
| ScopeLift SDK | Node 26.13.1 | 1 | - / 100k | - | - | 4,964.4 | 0.35× |
| ScopeLift SDK | Node 24.22.3 | 1 | 100k / 10k | 1,596.9 | 0.30× | 5,471.5 | 0.32× |
| ScopeLift SDK | Node 22.23.5 | 1 | 100k / 10k | 1,666.8 | 0.29× | 5,658.6 | 0.31× |
| @noble/secp256k1 2.3.0, lean loop | Bun 1.4.4 | 1 | 100k, 1M / 100k, 1M | 481.4 | 1.00× | 1,751.6 | 1.00× |
| @noble/secp256k1 2.3.0, lean loop | Node 26.13.1 | 1 | 100k / 10k | 1,331.9 | 0.36× | 4,959.6 | 0.35× |
| @noble/curves 1.9.1 | Bun 1.4.4 | 1 | 100k / 10k | 499.4 | 0.97× | 2,031.4 | 0.86× |
| @noble/curves 1.9.1 | Node 26.13.1 | 1 | 100k / 10k | 1,241.6 | 0.39× | 4,653.7 | 0.38× |
| @noble/curves 1.9.1 | Node 24.22.3 | 1 | 100k / 10k | 1,513.5 | 0.32× | 5,196.0 | 0.34× |
| @noble/curves 1.9.1 | Node 22.23.5 | 1 | 100k / 10k | 1,570.3 | 0.31× | 5,409.2 | 0.32× |
| libsecp256k1 WASM | Bun 1.4.4 | 1 | 100k, 1M / 100k, 1M | 124.5 | 3.89× | 431.2 | 4.06× |
| libsecp256k1 WASM | Bun 1.4.4 | 2 | 100k, 1M / 100k, 1M | 63.1 | 7.66× | 222.2 | 7.87× |
| libsecp256k1 WASM | Bun 1.4.4 | 4 | 100k, 1M / 100k, 1M | 33.4 | 14.49× | 136.4 | 12.82× |
| libsecp256k1 WASM | Node 26.13.1 | 1 | 100k / 10k | 131.1 | 3.69× | 513.2 | 3.41× |
| libsecp256k1 WASM | Node 24.22.3 | 1 | 100k / 10k | 133.5 | 3.62× | 519.2 | 3.37× |
| libsecp256k1 WASM | Node 22.23.5 | 1 | 100k / 10k | 131.3 | 3.68× | 510.7 | 3.43× |
| libsecp256k1 native | Bun 1.4.4 | 1 | 100k, 1M / 100k, 1M | 31.3 | 15.44× | 166.4 | 10.51× |
| libsecp256k1 native | Bun 1.4.4 | 2 | 100k, 1M / 100k, 1M | 15.6 | 30.94× | 83.9 | 20.85× |
| libsecp256k1 native | Bun 1.4.4 | 4 | 100k, 1M / 100k, 1M | 8.4 | 57.24× | 50.8 | 34.41× |
| libsecp256k1 native | Node 26.13.1 | 1 | 100k / 10k | 32.0 | 15.13× | 169.1 | 10.35× |
| libsecp256k1 native | Node 24.22.3 | 1 | 100k / 10k | 32.0 | 15.13× | 168.6 | 10.38× |
| libsecp256k1 native | Node 22.23.5 | 1 | 100k / 10k | 33.0 | 14.67× | 174.7 | 10.01× |
<!-- /generated:scan-engines -->

<!-- generated:scan-engines-runs -->
Runtime: Bun (JavaScriptCore), 2026-11-28; the SDK and noble rows use `@noble/secp256k1` 2.3.0. Runs per cell and host: SDK and noble 1 zero and 1 sparse at 100k; WASM and native 3 zero and 3 sparse at 100k, 1 zero and 1 sparse at 1M.

Runtime: Node (V8), 2026-11-29; the SDK and noble rows use `@noble/secp256k1` 2.3.0. Runs per cell and host: SDK 3 zero and 3 sparse at 10k, 3 zero and 0 sparse at 100k (Cortex-A76 node 1); 3 zero and 3 sparse at 100k (i7-13700K); noble, WASM and native 3 zero and 3 sparse at 10k (Cortex-A76 node 1); 3 zero and 3 sparse at 100k (i7-13700K).

The README's iPhone 17 Pro rate is DuckDuckGo (JavaScriptCore), n=1 at 10k, 2026-11-28 ([device bench](device-bench.md)).
<!-- /generated:scan-engines-runs -->

The 100k and 1M cells agree within 9% (one i7-13700K WASM 2-thread run: 14%). Scans are linear: 1M takes 9.9–10.7× as long as 100k ([`results.csv`](../data/scan-cost/results.csv)).

Caveats: thread rows leave out worker start and slice copy (up to 6.3 s at 1M); on aarch64, `secp256k1` 5.0.2 builds libsecp256k1 with 32-bit limbs, so the Cortex-A76 native rows may understate it; both hosts share cores with other work ([controls](../data/scan-cost/engines/)).

## Profile

In the Linux 1M profiles, noble's `add` and `M` take 83–85% of sampled self hits and GC about 0.1% of wall time. Retaining 1M announcements instead of 100k leaves a 100k scan unchanged on the i7-13700K (0.98×) and Cortex-A76 (1.00×); the M1 slowed 3.06× ([`profiling-bazzite/`](../data/scan-cost/profiling-bazzite/), [`profiling-turing/`](../data/scan-cost/profiling-turing/), [`profiling-1m/`](../data/scan-cost/profiling-1m/)).

[Method](../METHODS.md#scan-cost)

## Reproduce

```sh
bun run bench --sizes 10000,100000,1000000                                  # 1M needs several GiB of RAM and disk, and hours
scripts/scan-engines.sh bazzite                                             # or turing; REUSE_FIXTURES=dir,dir
bun run profile --fixture results/baseline-100k-1m/fixtures/100000-zero --output results/profile-100k --engine crypto --batch-size 0
```
