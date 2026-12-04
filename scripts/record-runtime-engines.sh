#!/usr/bin/env bash
# Copy runtime-engines runs into data/scan-cost/runtimes/<host>/<run>/: swap count, controls and samples.
# usage: scripts/record-runtime-engines.sh HOST results/runtime-engines/<run>...
set -euo pipefail
host="$1"; shift
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
for src in "$@"; do
  dest="$root/data/scan-cost/runtimes/$host/$(basename "$src" | sed -E "s/^${host}-//; s/-[0-9]{8}T[0-9]{6}Z$//")"
  rm -rf "$dest"; mkdir -p "$dest"
  cp "$src"/SWAP.txt "$dest/"
  for part in control-before engines control-after; do mkdir -p "$dest/$part"; cp "$src/$part"/samples.jsonl "$dest/$part/"; done
  cp "$src/engines/run.json" "$dest/engines/"
  bun "$root/scripts/compact-runtime-samples.ts" "$dest"
done
grep -rlE '/(var/)?home/[^/"]+' "$root/data/scan-cost/runtimes/$host" | xargs -r sed -i -E 's#/(var/)?home/[^/" ]+#~#g'
