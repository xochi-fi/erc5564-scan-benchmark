// `bun run stealth-gas:usage-heads`: live, read-only, keyless. The block time of each chain's head in the recorded
// spend sample, which date it. Writes data/stealth-gas/heads-usage.json.
import { readFileSync, writeFileSync } from 'node:fs';
import { PoliteHttp } from '../chain-volume/http.ts';
import { FRESHNESS_CHAINS } from '../freshness/run.ts';

const ROOT = new URL('../../', import.meta.url).pathname;
const DIR = `${ROOT}data/stealth-gas/`;
const http = new PoliteHttp({ minIntervalMs: 500 });

/** Per chain, the newest head block the spend sample records (data/stealth-gas/usage-summary.json). */
export const usageHeads = (dir = DIR): Record<string, number> => JSON.parse(readFileSync(`${dir}usage-summary.json`, 'utf8')).heads;

if (import.meta.main) {
  const out: Record<string, { head: number; time: string }> = {};
  for (const [chain, head] of Object.entries(usageHeads())) {
    const res = await http.request(FRESHNESS_CHAINS[chain]!.url, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getBlockByNumber', params: [`0x${head.toString(16)}`, false] }) });
    out[chain] = { head, time: new Date(Number(BigInt(JSON.parse(res.text).result.timestamp)) * 1000).toISOString() };
  }
  writeFileSync(`${DIR}heads-usage.json`, `${JSON.stringify(out)}\n`);
  console.log(out);
}
