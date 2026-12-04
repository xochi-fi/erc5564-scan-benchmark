// `bun run chain-volume:reconcile --date YYYY-MM-DD [--feed DIR --feed-label TEXT]`: the refresh's feed check, run again
// offline for a snapshot taken without one; rewrites refresh/<date>.jsonl with a row per chain and the feed copy read.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { chainByKey } from './chains.ts';
import { feedRows } from './refresh.ts';
import { chainState, dayOfBlocks, formatSnapshot, loadBaseline, loadSnapshots, parseSnapshot, reconcile, REFRESH_DIR, skipped } from './refresh-state.ts';

const { values } = parseArgs({
  args: process.argv.slice(2), strict: true,
  options: { output: { type: 'string', default: 'data/chain-volume' }, date: { type: 'string' }, feed: { type: 'string', default: 'data/feed' }, 'feed-label': { type: 'string' } },
});
if (!values.date) throw new Error('--date is required');
const dir = resolve(values.output);
const path = join(dir, REFRESH_DIR, `${values.date}.jsonl`);
const snapshot = parseSnapshot(readFileSync(path, 'utf8'));
const earlier = loadSnapshots(dir, values.date);
snapshot.feed = `${values['feed-label'] ?? `${values.feed} (committed seed)`}; checked ${new Date().toISOString().slice(0, 16)}Z, after the run`;
snapshot.reconcile = [];
for (const key of Object.keys(snapshot.chains)) {
  const rows = await feedRows(resolve(values.feed), key).catch((error: unknown) => ({ skip: `feed read failed: ${String(error).slice(0, 160)}` }));
  snapshot.reconcile.push('skip' in rows ? skipped(key, rows.skip)
    : reconcile(chainState(loadBaseline(dir, key), [...earlier, snapshot]), rows.keys, rows.through, dayOfBlocks([...earlier, snapshot], key, chainByKey(key).blockSeconds)));
}
// Only the header and the feed-check rows change; every other line must survive as it was.
const before = readFileSync(path, 'utf8').trim().split('\n').filter(line => !line.startsWith('{"reconcile"')).slice(1);
const after = formatSnapshot(snapshot);
const kept = after.trim().split('\n').filter(line => !line.startsWith('{"reconcile"')).slice(1);
if (JSON.stringify(before) !== JSON.stringify(kept)) throw new Error(`${path}: rewriting would change recorded lines`);
writeFileSync(path, after);
for (const r of snapshot.reconcile) console.log(r.chain, r.status, r.reason ?? '', r.through, r.refresh, r.feed, r.behind ?? '');
