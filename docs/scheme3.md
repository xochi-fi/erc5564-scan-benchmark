# Scheme 3

How much does ERC-8441's post-quantum scheme 3 cost a scanner and a feed?

Each announcement needs an ML-KEM-768 decapsulation on top of the ECDH. That adds a roughly fixed cost, so the ratio to scheme 1 grows as the curve code gets faster. The feed-bytes budget breaks before the CPU budget does.

<!-- generated:scheme3 -->
| Host | Runtime | Engine | Scheme 1, µs | Scheme 3, µs | Scheme 3 / 1 | Samples |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| i7-13700K (Bazzite) | Bun 1.4.4 | @noble/curves 1.9.1 + @noble/post-quantum 0.7.1 | 498.3 | 1,095.8 | 2.20× | 6 / 6 |
| i7-13700K (Bazzite) | Bun 1.4.4 | tiny-secp256k1 + liboqs-js 0.15.1 (WASM) | 124.1 | 227.2 | 1.83× | 6 / 6 |
| i7-13700K (Bazzite) | Node 26.13.1 | @noble/curves 1.9.1 + @noble/post-quantum 0.7.1 | 1,241.3 | 1,698.4 | 1.37× | 6 / 6 |
| i7-13700K (Bazzite) | Node 26.13.1 | tiny-secp256k1 + liboqs-js 0.15.1 (WASM) | 132.7 | 239.0 | 1.80× | 6 / 6 |
| i7-13700K (Bazzite) | Node 26.13.1 | secp256k1 N-API + node:crypto (OpenSSL 3.5) | 31.5 | 133.8 | 4.24× | 6 / 6 |
| i7-13700K (Bazzite) | Rust 1.91, release | Rust reference 9e05321 (k256, ml-kem 0.3) | - | 95.2 | - | 0 / 6 |
| Cortex-A76 (Turing RK1) node 1 | Bun 1.4.4 | @noble/curves 1.9.1 + @noble/post-quantum 0.7.1 | 1,910.5 | 3,605.4 | 1.89× | 6 / 6 |
| Cortex-A76 (Turing RK1) node 1 | Bun 1.4.4 | tiny-secp256k1 + liboqs-js 0.15.1 (WASM) | 425.7 | 756.3 | 1.78× | 6 / 6 |
| Cortex-A76 (Turing RK1) node 1 | Node 26.13.1 | @noble/curves 1.9.1 + @noble/post-quantum 0.7.1 | 4,626.6 | 6,076.9 | 1.31× | 6 / 6 |
| Cortex-A76 (Turing RK1) node 1 | Node 26.13.1 | tiny-secp256k1 + liboqs-js 0.15.1 (WASM) | 509.2 | 872.2 | 1.71× | 6 / 6 |
| Cortex-A76 (Turing RK1) node 1 | Node 26.13.1 | secp256k1 N-API + node:crypto (OpenSSL 3.5) | 163.7 | 507.4 | 3.10× | 6 / 6 |
| Cortex-A76 (Turing RK1) node 1 | Rust 1.91, release | Rust reference 9e05321 (k256, ml-kem 0.3) | - | 435.8 | - | 0 / 6 |

Draft b7d20ab (ethereum/ERCs@b7d20ab3bded22f22b838d1720e8f373a2ce690e), i7-13700K by 2026-11-30 (run times not kept), Cortex-A76 node 1 2026-11-29; 10k zero and sparse fixtures, 3 fresh processes each; scheme 1 on the pinned [scan-cost](scan-cost.md) fixtures. JS engines hold the expanded decapsulation key; the Rust reference expands it from (d, z) per announcement, as its scanner does. Bun has no native ML-KEM.
<!-- /generated:scheme3 -->

<!-- generated:scheme3-facts -->
- A scheme-3 announcement takes 2,446 B raw and 1,417 B gzip in the [feed format](feed-format.md) (64 seeded rows), against 308 and 150 B for scheme 1 (301 Ethereum rows). The 60 MB [feed budget](../METHODS.md#decision-budgets) at 2 × raw falls from ~97k to ~12k a day; the 3-minute Cortex-A76 CPU budget covers ~50k a day in pure JS (Bun) and ~413k natively.
- The draft has no cheaper prefilter. Its view tag hashes the hybrid secret, so every announcement costs one ECDH and one decapsulation (§2.5, Rationale); a tag from the ECDH half alone would skip the KEM, but a quantum adversary could compute it.
- Sepolia feed A holds 5 scheme-3 announcements of 1,122 B (2,454 B raw in the feed) in the superseded layout (33-byte `ephemeralPubKey`, 1089-byte metadata, vector V3-08), which a scanner of this draft skips; [sender lookup](sender-lookup.md) holds 41 scheme-3 registrations: 26 of this draft's 1,250 B, 10 of 67 B and 5 cleared.
<!-- /generated:scheme3-facts -->

[Method](../METHODS.md#erc-8441-scheme-3)

```sh
bun test test/scheme3.test.ts                                    # draft vectors and the scanner oracle
CPUS=0,2,4,6 RUNTIME="$(command -v bun)" ENGINES=js,wasm scripts/scheme3-bench.sh bazzite-bun
CPUS=0,2,4,6 RUNTIME=/path/to/node ENGINES=js,wasm,native,rust RUST=scan_bench scripts/scheme3-bench.sh bazzite-node26
bun run src/scheme3/feed-bytes.ts
```
