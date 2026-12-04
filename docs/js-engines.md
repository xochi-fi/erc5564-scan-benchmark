# JavaScript engines

Why do others publish several times the per-announcement scan time this repo measures?

Mostly the runtime. The table splits each outside rate into Node against Bun on the same i7-13700K, @noble/curves against the SDK's @noble/secp256k1, and what is left: their CPU, VM and harness, which we cannot run, and for erc8441-ts its newer @noble/curves 2.4. Chrome, also V8, is on the [hardware](../README.md#hardware) table.

<!-- generated:js-engines -->
| Outside rate | Their setup | Bun SDK, i7-13700K, ms | × Node | × library | Same runtime and library, i7-13700K, ms | Left to CPU and rest | Same, Cortex-A76, ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [erc8441-ts](https://ethereum-magicians.org/t/erc-8441-hybrid-post-quantum-stealth-address-scheme/29923/16) 2.05 ms | Node 24, @noble/curves 2.4.0, one thread of an 8 vCPU Xeon VM, median of 7 | 0.48 | 3.30× | 0.95× | 1.51 (Node 24.22.3) | 1.35× | 5.20 |
| [ephemeral.money](https://ephemeral.money/docs/protocol/view-tags-and-scanning/) 3.33 ms | Node 22, @noble/curves 1.9, one core of a 2.1 GHz cloud server, not stated; about 300 per second | 0.48 | 3.45× | 0.94× | 1.57 (Node 22.23.5) | 2.12× | 5.41 |
<!-- /generated:js-engines -->

<!-- generated:js-engines-facts -->
- Without view tags every address must be derived, as Umbra's contract requires: the JS curves then take 1.2× and libsecp256k1 1.8–1.9× the view-tag time on the i7-13700K (1.1–1.2× and 1.8–1.9× on the Cortex-A76), in Bun and Node 26.13.1, 3 runs per fixture; ERC-5564 says view tags save about 6×.
- [Hermes](https://github.com/facebook/hermes/blob/68272abc6b3079246c1972be443f595be07dde08/doc/Features.md) 1.0.0, React Native's engine, has BigInt, has no WebAssembly global, and its default build has no JIT: 93.0 ms per announcement on the Cortex-A76 (2 engines × 3 runs of 1,000), 8.5× JavaScriptCore with its JIT off ([device bench](device-bench.md)).
- Derived from those rates: the 3-minute Cortex-A76 [budget](../METHODS.md#decision-budgets) covers ~102,900 SDK scans a day in Bun, ~36,400 in Node 26.13.1 and ~1,900 in Hermes. Node takes 2.66× Bun's time, both at 10k in one session.
<!-- /generated:js-engines-facts -->

Per-runtime rates, Node 22 and 24, and fixture sizes: [scan cost](scan-cost.md); Chrome: [hardware](../README.md#hardware). [Method](../METHODS.md#runtimes)

```sh
CPUS=0,2,4,6 SIZE=100000 RUNTIME=.runtime/node-26.13.1/bin/node ENGINES=sdk,curves,wasm,native scripts/runtime-engines.sh bazzite-node26
VIEW_TAG=off CPUS=0,2,4,6 SIZE=100000 RUNTIME="$(command -v bun)" ENGINES=noble,curves,wasm,native scripts/runtime-engines.sh bazzite-bun
scripts/record-runtime-engines.sh bazzite results/runtime-engines/bazzite-node26-*
bun run bench --runtime .runtime/node-26.13.1/bin/node --sizes 256 --match-every 16 --engines sdk,curves --view-tag on,off   # smoke
```
