// `bun run stealth-gas:usage-heads`: live, read-only, keyless. The block time of each chain's head in the recorded
// usage rows, which date the spend sample. Writes data/stealth-gas/heads-usage.json.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { PoliteHttp } from '../chain-volume/http.ts';
import { FRESHNESS_CHAINS } from '../freshness/run.ts';

const ROOT = new URL('../../', import.meta.url).pathname;
const DIR = `${ROOT}data/stealth-gas/`;
const http = new PoliteHttp({ minIntervalMs: 500 });

/** Per chain, the newest head block the usage rows record. */
export function usageHeads(dir = DIR) {
  const heads: Record<string, number> = {};
  for (const f of readdirSync(dir).filter(f => f.startsWith('usage-') && f.endsWith('.jsonl'))) {
    for (const line of readFileSync(dir + f, 'utf8').trim().split('\n')) {
      const r = JSON.parse(line);
      if (typeof r.head === 'number') heads[r.chain] = Math.max(heads[r.chain] ?? 0, r.head);
    }
  }
  return heads;
}

if (import.meta.main) {
  const out: Record<string, { head: number; time: string }> = {};
  for (const [chain, head] of Object.entries(usageHeads())) {
    const res = await http.request(FRESHNESS_CHAINS[chain]!.url, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getBlockByNumber', params: [`0x${head.toString(16)}`, false] }) });
    out[chain] = { head, time: new Date(Number(BigInt(JSON.parse(res.text).result.timestamp)) * 1000).toISOString() };
  }
  writeFileSync(`${DIR}heads-usage.json`, `${JSON.stringify(out)}\n`);
  console.log(out);
}
