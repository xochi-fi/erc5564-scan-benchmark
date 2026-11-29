// `bun run seed-recovery:base-latency [WINDOWS]`: live, read-only, keyless. The base-scan request (both filters,
// 1,000 blocks, Tenderly) at WINDOWS evenly spaced points of the same history, one request every 500 ms,
// timing each one. base-scan.ts recorded only paced wall time; this gives its request time.
// Writes data/seed-recovery/base-latency.json: counts and timings, no addresses.
import { writeFileSync } from 'node:fs';
import { PoliteHttp } from '../chain-volume/http.ts';
import { decodePage, manifestSchema, pagePath, type Row } from '../feed/format.ts';
import { reader } from '../feed/verify.ts';
import { median } from '../shared/stats.ts';

const ROOT = new URL('../../', import.meta.url).pathname;
const TENDERLY = 'https://base.gateway.tenderly.co';
const SPAN = 1_000, TO = 63_389_864, INTERVAL_MS = 500;
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const TRANSFER_1155 = ['0xc3d58168c5ae7397731d063d5bbf3d657854427343f4c083240f7aacaa2d0f62', '0x4a39dc06d4c0dbc64b70af90fd698a233a518aa5d07e595d983b8c0526c8f7fb'];
const http = new PoliteHttp({ minIntervalMs: INTERVAL_MS, timeoutMs: 60_000 });
const hex = (n: number) => `0x${n.toString(16)}`;
const topic = (a: string) => `0x${a.slice(2).toLowerCase().padStart(64, '0')}`;

if (import.meta.main) {
  const windows = Number(Bun.argv[2] ?? 300);
  const feed = reader(`${ROOT}data/feed/a`)(8453);
  const manifest = manifestSchema.parse(JSON.parse(await feed('manifest.json')));
  const rows: Row[] = [];
  for (const p of manifest.pages) if (p.count) rows.push(...decodePage(await feed(pagePath(p)), p.from, p.to));
  const first = rows.find(r => BigInt(r.topics[0]) === 1n)!;
  const address = `0x${first.topics[1].slice(26)}`;
  const filters = [[TRANSFER, null, topic(address)], [TRANSFER_1155, null, null, topic(address)]];
  const step = Math.floor((TO - first.block + 1 - SPAN) / (windows - 1));
  const ms: number[] = [];
  let failures = 0;
  for (let i = 0; i < windows; i++) {
    const from = first.block + i * step;
    for (const topics of filters) {
      const res = await http.request(TENDERLY, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getLogs', params: [{ topics, fromBlock: hex(from), toBlock: hex(from + SPAN - 1) }] }) });
      let ok = false;
      try { ok = Array.isArray(JSON.parse(res.text).result); } catch { /* counted below */ }
      if (ok) ms.push(res.ms); else failures++;
    }
    if (i % 50 === 0) console.log(i, ms.length, failures);
  }
  const sorted = [...ms].sort((a, b) => a - b);
  const result = {
    measuredAt: new Date().toISOString(), host: new URL(TENDERLY).host, from: first.block, to: TO, span: SPAN, windows, intervalMs: INTERVAL_MS,
    requests: ms.length + failures, failures, sumMs: Math.round(ms.reduce((a, b) => a + b, 0)), meanMs: Math.round(10 * ms.reduce((a, b) => a + b, 0) / ms.length) / 10,
    medianMs: Math.round(10 * median(ms)!) / 10, p90Ms: Math.round(sorted[Math.floor(0.9 * sorted.length)]!), maxMs: Math.round(sorted.at(-1)!),
  };
  writeFileSync(`${ROOT}data/seed-recovery/base-latency.json`, `${JSON.stringify(result)}\n`);
  console.log(result);
}
