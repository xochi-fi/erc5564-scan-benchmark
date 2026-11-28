# Omission cause

Why do some keyless providers return `[]` for known announcements?

An empty Transfer canary in the same block flagged 12 of 14 omissions; it misses Degen's, so the [two-provider cross-check](rpc-recovery.md) stays.

<!-- generated:omission-cause -->
| Provider | Known announcements omitted | Receipt missing | Omissions with an empty Transfer canary | Found by another query | Class |
| --- | ---: | ---: | ---: | ---: | --- |
| base.daybreak-rpc.network (Base) | 6/6 | 6/6 | 6/6 | 0/6 | No receipts or logs: headers only, `[]` for every filter, `block not found` by hash |
| rpc.degenprotocol.io (Base) | 1/6 | 0/6 | 0/1 | 1/1 | Intermittent: one pass drops the 1- and 50-block answers, keeps the 1,000-block one |
| rpc.baseazul.dev (Base) | 3/6 | 4/6 | 2/3 | 0/3 | Pruned below block 62.5M, served as `[]`, an error or a partial answer |
| public.1rpc.io (OP Mainnet) | 4/4 | 2/4 | 4/4 | 2/4 | Filter bug: `[]` for one block, found in 50 blocks; receipts and canaries vary |
<!-- /generated:omission-cause -->

- 2026-11-28, two passes; Tenderly, the control, answered every [query](../METHODS.md#omission-cause). Classes are inferred; no provider was contacted.
- A canary costs one POST at startup, or 68 per window on the [Daybreak replay](rpc-recovery.md#windows), which also catches 1rpc.

```sh
bun run omission-cause
```
