#!/usr/bin/env bash
# One pinned scan-engine run under a given runtime, between Bun crypto controls. See METHODS.md#runtimes.
# usage: CPUS=0,2,4,6 SIZE=100000 RUNTIME=/path/to/node ENGINES=sdk,wasm VIEW_TAG=on scripts/runtime-engines.sh LABEL
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
LABEL="$1"
: "${CPUS:?}" "${SIZE:?}" "${RUNTIME:?}" "${ENGINES:?}"
OUT="$ROOT/results/runtime-engines/${LABEL}-$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$OUT"
exec > >(tee -a "$OUT/run.log") 2>&1

swap_pages() { awk '/^pswp(in|out) / {s+=$2} END {print s}' /proc/vmstat; }
# Waits until GATE_MIN_AVAILABLE_GIB (8) GiB are available, nothing swaps over 10 s and memory PSI avg60 is at most 1.0; never overrides.
until {
  avail="$(awk '/^MemAvailable:/ {print int($2/1048576)}' /proc/meminfo)"; a="$(swap_pages)"; sleep 10; rate=$(( ($(swap_pages) - a) / 10 ))
  psi="$(awk '/^some/ {for (i=1;i<=NF;i++) if ($i ~ /^avg60=/) {sub("avg60=","",$i); print $i}}' /proc/pressure/memory)"
  printf 'gate %s: available %s GiB, swap %s pages/s, PSI avg60 %s, load %s\n' "$(date -Is)" "$avail" "$rate" "$psi" "$(cut -d' ' -f1-3 /proc/loadavg)" | tee -a "$OUT/HOST-GATE.txt"
  (( avail >= ${GATE_MIN_AVAILABLE_GIB:-8} && rate <= 100 )) && awk -v p="$psi" 'BEGIN {exit !(p <= 1.0)}'
}; do sleep 60; done

uname -a; nproc; uptime; bun --version; "$RUNTIME" --version
fixtures="${REUSE_FIXTURES:-$ROOT/work/fixtures}"
bench() { local name="$1"; shift; printf '\n=== %s (%s) ===\n' "$name" "$(date -Is)"; taskset -c "$CPUS" bun run bench --reuse-fixtures "$fixtures" --output "$OUT/$name" --modes full "$@"; }
before="$(swap_pages)"
bench control-before --sizes 100000 --cases zero --engines crypto --repetitions 1
bench engines --sizes "$SIZE" --cases "${CASES:-zero,sparse}" --engines "$ENGINES" --view-tag "${VIEW_TAG:-on}" --repetitions "${REPETITIONS:-3}" --runtime "$RUNTIME"
bench control-after --sizes 100000 --cases zero --engines crypto --repetitions 1
printf 'swap in+out pages during run: %s\n' "$(( $(swap_pages) - before ))" | tee "$OUT/SWAP.txt"
uptime
printf '\nResults: %s\n' "$OUT"
