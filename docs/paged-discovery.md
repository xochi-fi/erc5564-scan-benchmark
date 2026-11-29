# Paged discovery

What does a wallet pay to find its payments by paging through history over JSON-RPC?

On a fast link the scan dominates; on a slow link page size sets the network cost. Verification costs two round trips per payment, or one per page when batched; batched with 256-block pages, it is under 1% of a cold rescan.

## Cold rescans (median [min–max], n = 3)

<!-- generated:paged-cold -->
| Host | Size | Profile | Page blocks | Network s | Scan s | Verify s | Total s | First match s | Wallet peak RSS MiB | Single-run total s |
| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| i7-13700K (Bazzite) | 100,000 | none | 1 | 0.5 [0.4-0.5] | 51.3 [51.2-51.5] | 0.10 [0.10-0.12] | 54.1 [54.1-54.3] | 0.09 [0.09-0.09] | 143 [142-143] | 54.0 |
| i7-13700K (Bazzite) | 100,000 | none | 16 | 0.2 [0.2-0.2] | 49.0 [48.8-49.4] | 0.12 [0.10-0.12] | 50.9 [50.6-51.2] | 1.09 [1.08-1.09] | 174 [172-178] | 51.9 |
| i7-13700K (Bazzite) | 100,000 | none | 64 | 0.2 [0.2-0.2] | 48.6 [48.6-49.0] | 0.08 [0.08-0.09] | 50.3 [50.3-50.7] | 4.08 [4.08-4.08] | 231 [230-235] | 51.3 |
| i7-13700K (Bazzite) | 100,000 | none | 256 | 0.2 [0.2-0.3] | 47.3 [47.2-48.1] | 0.05 [0.05-0.05] | 49.0 [48.8-49.8] | 16.11 [16.10-16.48] | 654 [654-658] | 49.3 |
| i7-13700K (Bazzite) | 100,000 | public | 1 | 98.6 [98.4-98.6] | 53.8 [52.8-54.2] | 20.55 [20.53-20.56] | 178.6 [177.1-178.8] | 0.53 [0.53-0.54] | 152 [150-157] | 177.4 |
| i7-13700K (Bazzite) | 100,000 | public | 16 | 23.5 [23.5-23.6] | 49.3 [49.1-51.0] | 20.59 [20.54-20.63] | 95.3 [95.2-96.7] | 1.88 [1.87-1.97] | 176 [175-186] | 97.2 |
| i7-13700K (Bazzite) | 100,000 | public | 64 | 19.7 [19.6-19.7] | 48.5 [48.3-48.8] | 20.59 [20.53-20.59] | 90.4 [90.2-90.5] | 6.00 [5.98-6.03] | 282 [282-283] | 90.8 |
| i7-13700K (Bazzite) | 100,000 | public | 256 | 18.7 [18.7-18.7] | 47.2 [47.1-47.3] | 20.54 [20.54-20.57] | 87.9 [87.8-88.0] | 22.46 [22.40-22.54] | 658 [657-660] | 88.0 |
| i7-13700K (Bazzite) | 1,000,000 | none | 1 | 4.7 [4.7-5.3] | 507.7 [504.4-508.3] | 0.98 [0.92-1.07] | 538.1 [536.1-538.5] | 0.09 [0.08-0.09] | 151 [147-151] | 565.2 |
| i7-13700K (Bazzite) | 1,000,000 | none | 16 | 2.2 [2.2-2.2] | 488.5 [487.3-498.0] | 1.06 [1.05-1.08] | 507.1 [505.6-516.4] | 1.09 [1.08-1.10] | 180 [179-180] | 521.3 |
| i7-13700K (Bazzite) | 1,000,000 | none | 256 | 2.2 [2.2-2.2] | 478.6 [472.9-515.8] | 0.47 [0.47-0.47] | 495.8 [489.9-533.2] | 16.13 [16.12-17.45] | 726 [724-749] | 496.4 |
| i7-13700K (Bazzite) | 1,000,000 | public | 1 | 983.3 [982.3-984.2] | 541.9 [524.4-549.1] | 205.29 [205.20-205.31] | 1,791.2 [1,763.7-1,826.4] | 0.53 [0.51-0.54] | 159 [158-162] | 1,730.6 |
| i7-13700K (Bazzite) | 1,000,000 | public | 16 | 234.4 [233.5-234.5] | 491.7 [490.0-504.8] | 205.76 [205.46-205.79] | 951.3 [949.7-961.7] | 1.90 [1.88-1.95] | 198 [198-201] | 949.4 |
| i7-13700K (Bazzite) | 1,000,000 | public | 256 | 184.7 [184.6-184.7] | 471.0 [470.4-475.6] | 205.20 [205.17-205.23] | 875.4 [875.1-880.4] | 22.51 [22.37-22.62] | 672 [672-674] | 878.1 |
| Cortex-A76 (Turing RK1) nodes 1-3 | 100,000 | none | 1 | 1.3 [1.2-1.4] | 192.1 [181.9-221.8] | 0.28 [0.23-0.30] | 199.5 [189.6-230.6] | 0.37 [0.35-0.37] | 122 [122-125] | 204.7 |
| Cortex-A76 (Turing RK1) nodes 1-3 | 100,000 | none | 16 | 0.6 [0.5-0.7] | 179.3 [178.5-190.5] | 0.27 [0.23-0.29] | 185.3 [184.7-197.1] | 3.97 [3.97-4.07] | 149 [148-150] | 192.0 |
| Cortex-A76 (Turing RK1) nodes 1-3 | 100,000 | none | 64 | 0.6 [0.5-0.6] | 173.2 [166.3-189.7] | 0.20 [0.17-0.24] | 179.5 [172.2-196.6] | 14.60 [14.45-15.02] | 236 [232-243] | 185.9 |
| Cortex-A76 (Turing RK1) nodes 1-3 | 100,000 | none | 256 | 0.6 [0.6-0.7] | 172.9 [163.3-191.9] | 0.26 [0.25-0.33] | 179.3 [169.7-199.0] | 56.71 [55.84-58.95] | 500 [499-520] | 185.9 |
| Cortex-A76 (Turing RK1) nodes 1-3 | 100,000 | public | 1 | 98.4 [98.4-98.5] | 195.4 [193.1-202.9] | 20.60 [20.59-20.62] | 321.1 [319.0-329.1] | 0.81 [0.78-0.83] | 113 [108-114] | 319.3 |
| Cortex-A76 (Turing RK1) nodes 1-3 | 100,000 | public | 16 | 23.7 [23.7-23.8] | 175.3 [174.5-193.0] | 20.75 [20.74-20.82] | 226.3 [225.5-244.2] | 4.71 [4.71-4.83] | 141 [140-144] | 228.6 |
| Cortex-A76 (Turing RK1) nodes 1-3 | 100,000 | public | 64 | 20.0 [20.0-20.0] | 169.7 [166.5-184.9] | 20.78 [20.78-20.82] | 216.4 [213.4-231.9] | 16.43 [16.34-17.20] | 221 [219-225] | 218.0 |
| Cortex-A76 (Turing RK1) nodes 1-3 | 100,000 | public | 256 | 19.0 [18.9-19.0] | 167.5 [162.9-189.5] | 20.77 [20.66-20.78] | 212.6 [208.4-234.9] | 62.82 [62.22-65.33] | 498 [498-499] | 219.3 |
| Cortex-A76 (Turing RK1) nodes 1-3 | 1,000,000 (zero-match) | none | 64 | 5.4 [5.2-5.9] | 1,821.0 [1,692.0-2,038.4] | 0.00 [0.00-0.00] | 1,883.2 [1,751.1-2,110.0] | - | 248 [248-250] | 1,882.3 |
<!-- /generated:paged-cold -->

## 64-block catch-up (8,192 announcements, 8 payments)

<!-- generated:paged-catchup -->
| Host | History | Profile | Page blocks | Total s | Verify s | Single-run total s |
| --- | ---: | --- | ---: | ---: | ---: | ---: |
| i7-13700K (Bazzite) | 100,000 | none | 1 | 4.43 [4.39-4.50] | 0.01 [0.01-0.01] | 4.56 |
| i7-13700K (Bazzite) | 100,000 | none | 16 | 4.21 [4.17-4.23] | 0.01 [0.01-0.01] | 4.48 |
| i7-13700K (Bazzite) | 100,000 | none | 256 | 4.01 [3.99-4.20] | 0.01 [0.01-0.01] | 4.06 |
| i7-13700K (Bazzite) | 100,000 | public | 1 | 14.52 [14.45-14.71] | 1.65 [1.65-1.66] | 14.67 |
| i7-13700K (Bazzite) | 100,000 | public | 16 | 7.83 [7.81-7.88] | 1.65 [1.65-1.65] | 7.96 |
| i7-13700K (Bazzite) | 100,000 | public | 256 | 7.34 [7.33-7.38] | 1.65 [1.64-1.66] | 7.37 |
| i7-13700K (Bazzite) | 1,000,000 | none | 1 | 4.46 [4.42-4.56] | 0.01 [0.01-0.01] | 4.50 |
| i7-13700K (Bazzite) | 1,000,000 | none | 16 | 4.21 [4.18-4.27] | 0.01 [0.01-0.01] | 4.32 |
| i7-13700K (Bazzite) | 1,000,000 | none | 256 | 4.01 [4.00-4.02] | 0.01 [0.01-0.01] | 4.15 |
| i7-13700K (Bazzite) | 1,000,000 | public | 1 | 14.73 [14.70-14.74] | 1.65 [1.65-1.65] | 14.34 |
| i7-13700K (Bazzite) | 1,000,000 | public | 16 | 7.89 [7.83-7.89] | 1.65 [1.65-1.66] | 7.89 |
| i7-13700K (Bazzite) | 1,000,000 | public | 256 | 7.36 [7.35-7.36] | 1.65 [1.65-1.65] | 7.36 |
| Cortex-A76 (Turing RK1) nodes 1-3 | 100,000 | none | 1 | 15.60 [15.48-16.05] | 0.03 [0.03-0.03] | 16.76 |
| Cortex-A76 (Turing RK1) nodes 1-3 | 100,000 | none | 16 | 14.78 [14.72-15.24] | 0.02 [0.02-0.03] | 15.22 |
| Cortex-A76 (Turing RK1) nodes 1-3 | 100,000 | none | 256 | 14.55 [14.20-14.89] | 0.03 [0.02-0.03] | 15.64 |
| Cortex-A76 (Turing RK1) nodes 1-3 | 100,000 | public | 1 | 26.43 [26.30-26.67] | 1.65 [1.65-1.66] | 26.84 |
| Cortex-A76 (Turing RK1) nodes 1-3 | 100,000 | public | 16 | 18.47 [18.44-19.09] | 1.66 [1.65-1.66] | 18.68 |
| Cortex-A76 (Turing RK1) nodes 1-3 | 100,000 | public | 256 | 17.70 [17.68-18.39] | 1.66 [1.66-1.67] | 18.06 |
<!-- /generated:paged-catchup -->

## Batched verification

<!-- generated:paged-batched -->
| Host | Size | Scenario | Page blocks | Payments | Verify s, sequential | Verify s, batched | Total s, sequential | Total s, batched | Tainted |
| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| i7-13700K (Bazzite) | 100,000 | 64-block catch-up | 1 | 8 | 1.64 [1.64-1.65] | 0.83 [0.83-0.83] | 14.4 [14.3-14.4] | 13.6 [13.5-13.7] | 1/6 |
| i7-13700K (Bazzite) | 100,000 | 64-block catch-up | 16 | 8 | 1.65 [1.65-1.65] | 0.42 [0.42-0.42] | 7.9 [7.9-8.0] | 6.7 [6.7-6.7] | 0/6 |
| i7-13700K (Bazzite) | 100,000 | 64-block catch-up | 256 | 8 | 1.64 [1.64-1.65] | 0.11 [0.11-0.11] | 7.3 [7.3-7.5] | 5.9 [5.8-5.9] | 0/6 |
| i7-13700K (Bazzite) | 100,000 | cold rescan | 1 | 100 | 20.54 [20.52-20.55] | 10.35 [10.35-10.37] | 175.7 [175.3-176.1] | 165.6 [164.8-165.8] | 5/6 |
| i7-13700K (Bazzite) | 100,000 | cold rescan | 16 | 100 | 20.55 [20.55-20.58] | 5.11 [5.10-5.12] | 95.9 [95.3-97.4] | 80.8 [80.6-86.0] | 1/6 |
| i7-13700K (Bazzite) | 100,000 | cold rescan | 64 | 100 | 20.54 [20.53-20.57] | 1.39 [1.39-1.41] | 90.4 [90.1-94.7] | 71.4 [70.9-72.2] | 3/6 |
| i7-13700K (Bazzite) | 100,000 | cold rescan | 256 | 100 | 20.52 [20.51-20.54] | 0.47 [0.47-0.48] | 88.2 [88.1-88.2] | 68.3 [68.3-68.6] | 3/6 |
| i7-13700K (Bazzite) | 1,000,000 | cold rescan | 256 | 1000 | 205.41 [204.96-205.42] | 3.74 [3.74-3.76] | 881.2 [880.0-883.0] | 685.7 [673.7-687.5] | 6/6 |
| Cortex-A76 (Turing RK1) nodes 2-3 | 100,000 | 64-block catch-up | 1 | 8 | 1.65 [1.65-1.66] | 0.84 [0.83-0.84] | 26.9 [26.1-27.0] | 26.0 [25.5-26.2] | 0/6 |
| Cortex-A76 (Turing RK1) nodes 2-3 | 100,000 | 64-block catch-up | 16 | 8 | 1.67 [1.66-1.67] | 0.42 [0.42-0.42] | 19.0 [18.5-19.1] | 17.8 [17.3-17.9] | 0/6 |
| Cortex-A76 (Turing RK1) nodes 2-3 | 100,000 | 64-block catch-up | 256 | 8 | 1.67 [1.67-1.68] | 0.11 [0.11-0.12] | 18.3 [17.8-18.4] | 16.7 [16.2-16.9] | 0/6 |
| Cortex-A76 (Turing RK1) nodes 2-3 | 100,000 | cold rescan | 1 | 100 | 20.62 [20.61-20.62] | 10.41 [10.39-10.44] | 327.2 [319.2-327.9] | 316.9 [310.2-323.3] | 0/6 |
| Cortex-A76 (Turing RK1) nodes 2-3 | 100,000 | cold rescan | 16 | 100 | 20.77 [20.74-20.79] | 5.26 [5.25-5.27] | 234.1 [226.4-242.2] | 223.3 [210.7-231.6] | 0/6 |
| Cortex-A76 (Turing RK1) nodes 2-3 | 100,000 | cold rescan | 64 | 100 | 20.78 [20.76-20.78] | 1.46 [1.45-1.47] | 226.1 [214.7-237.4] | 211.6 [196.6-222.0] | 0/6 |
| Cortex-A76 (Turing RK1) nodes 2-3 | 100,000 | cold rescan | 256 | 100 | 20.76 [20.71-20.80] | 0.51 [0.50-0.51] | 226.6 [207.8-240.0] | 204.5 [189.2-220.6] | 0/6 |
<!-- /generated:paged-batched -->

![Network, scan and batched verify time for 100k cold rescans](figures/paged-breakdown.svg)
<sub>Public profile, 100 payments; outline: the same run with sequential verify. Device rows: scan measured in a browser, the rest modelled.</sub>

```sh
scripts/paged-discovery.sh batched-bazzite          # or batched-turing, batched-smoke
bun run src/paged-discovery/repeat-report.ts --host bazzite=data/paged-discovery/batched/bazzite \
  --host turing=data/paged-discovery/batched/turing-node-2 --host turing=data/paged-discovery/batched/turing-node-3 \
  --csv data/paged-discovery/batched.csv
```

## Findings

1. The scan is 94–97% of a cold rescan on `none`; the Cortex-A76 is 3.6–3.7× slower than the i7-13700K.
2. Sequential verification costs 0.2052–0.2082 s per candidate at 100 ms RTT, 23.4% of the best `public` total on the i7-13700K.
3. A 256-block page holds 32,768 announcements, about 29 MB.

## Mainnet probe

Mainnet is far sparser: blocks 26,484,827–26,494,826 hold 14 announcements, 1.1 kB each ([data](../data/paged-discovery/mainnet-probe/mainnet-fetch.json)). Swap-pressured samples are flagged `tainted` ([method](../METHODS.md#paged-discovery)).

```sh
bun run src/paged-discovery/prepare-fixtures.ts --output work/fixtures --fixtures 100000-zero,10000-sparse,100000-sparse,1000000-sparse
bun run paged-discovery --fixtures work/fixtures/100000-sparse --pages 1,16,64,256 --profiles none,public --scenarios cold,catchup --control-fixture work/fixtures/100000-zero --output results/paged-discovery-my-run
scripts/paged-discovery.sh repeat-bazzite
REUSE_FIXTURES="$FIXTURE_DIRS" HOST_LABEL="turing-node-$NODE" FIRST_REPETITION="$NODE" REPETITIONS=1 WALLET_CPUS=4,5,6 CHAIN_CPUS=7 CONTROL_CPUS=4-7 scripts/paged-discovery.sh repeat-turing   # per Turing node
scripts/paged-discovery.sh repeat-smoke   # 5 min
bun run src/paged-discovery/repeat-report.ts --host "bazzite=$BAZZITE_RUN" --host "turing=$TURING_RUN_1" --host "turing=$TURING_RUN_2" --host "turing=$TURING_RUN_3" --csv summary.csv --samples-csv samples.csv --md table.md
scripts/paged-discovery.sh bazzite   # single run
REUSE_FIXTURES="$FIXTURE_DIRS" WALLET_CPUS=4,5,6 CHAIN_CPUS=7 CONTROL_CPUS=4-7 scripts/paged-discovery.sh turing
bun run src/paged-discovery/report.ts --host "bazzite=$BAZZITE_RUN" --host "turing-node-1=$TURING_RUN_1" --csv single-run.csv --md table.md
bun run paged-discovery:mainnet --rpc https://ethereum-rpc.publicnode.com --output results/mainnet-probe
```

[Data](../data/paged-discovery/), including the [single run](../data/paged-discovery/single-run.csv).
