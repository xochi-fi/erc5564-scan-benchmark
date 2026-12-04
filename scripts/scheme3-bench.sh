#!/usr/bin/env bash
# Pinned schemeId 1 and 3 scan run under one runtime. See METHODS.md#erc-8441-scheme-3.
# usage: CPUS=0,2,4,6 RUNTIME=/path/to/bun-or-node ENGINES=js,wasm [RUST=scan_bench] scripts/scheme3-bench.sh LABEL
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
: "${CPUS:?}" "${RUNTIME:?}" "${ENGINES:?}"
OUT="results/scheme3/$1-$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$(dirname "$OUT")"
swap() { awk '/^pswp(in|out) / {s+=$2} END {print s}' /proc/vmstat; }
# Waits for GATE_MIN_AVAILABLE_GIB (8) GiB available and no more than 100 swap pages/s over 10 s; never overrides.
until a="$(swap)"; sleep 10; avail="$(awk '/^MemAvailable:/ {print int($2/1048576)}' /proc/meminfo)"; (( avail >= ${GATE_MIN_AVAILABLE_GIB:-8} && ($(swap) - a) / 10 <= 100 )); do sleep 60; done
before="$(swap)"
taskset -c "$CPUS" bun run src/scheme3/bench.ts --runtime "$RUNTIME" --engines "$ENGINES" ${RUST:+--rust "$RUST"} --output "$OUT"
printf 'swap in+out pages during run: %s\n' "$(( $(swap) - before ))" | tee "$OUT/SWAP.txt"
