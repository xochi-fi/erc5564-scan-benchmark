// `bun run stealth-gas:summary`: classifies the spend rows `stealth-gas:usage` wrote to work/stealth-gas/ and writes
// data/stealth-gas/usage-summary.json: counts per chain, kind, route and linkage rule, payers as cluster numbers, no addresses.
import { writeFileSync } from 'node:fs';
import { loadRows, summarize } from './spends.ts';

if (import.meta.main) {
  const rows = loadRows();
  if (rows.length === 0) throw new Error('No rows in work/stealth-gas/; run bun run stealth-gas:usage first');
  const summary = summarize(rows);
  writeFileSync(new URL('../../data/stealth-gas/usage-summary.json', import.meta.url).pathname, `${JSON.stringify(summary)}\n`);
  console.log(`${rows.length} spends in ${summary.groups.length} groups`);
}
