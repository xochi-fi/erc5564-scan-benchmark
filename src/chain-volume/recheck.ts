// `bun run chain-volume:recheck --chain base --from N --to M [--exclude host,...]`: re-fetches one block range of a
// recorded baseline from two endpoint sets with no provider in common, read-only and keyless, and records the
// announcements only if both sets agree exactly. loadBaseline adds an agreed recheck's announcements to the baseline.
// For a range the baseline is known to be short in (a silent empty answer during the backfill).
import { existsSync, readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { chainByKey } from './chains.ts';
import { PoliteHttp, USER_AGENT } from './http.ts';
import type { ProbeFile } from './run.ts';
import { compareSets, formatKeyed, parseKeyed, retrieveHistory, type ServedRun } from './retrieve.ts';
import { providerKey, RECHECK_PREFIX, refreshSets, type Recheck } from './refresh-state.ts';

const log = (line: string) => process.stderr.write(`${new Date().toISOString().slice(11, 19)} ${line}\n`);
const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8'));

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: process.argv.slice(2), strict: true,
    options: {
      output: { type: 'string', default: 'data/chain-volume' },
      chain: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' },
      exclude: { type: 'string', default: '' },
      // Explicit sets (comma-separated hosts) when the automatic split pairs a wide-span provider with narrow ones.
      'set-a': { type: 'string' }, 'set-b': { type: 'string' },
      reason: { type: 'string', default: '' },
      'per-set': { type: 'string', default: '4' },
      'max-requests': { type: 'string', default: '6000' },
      vantage: { type: 'string', default: 'unknown (pass --vantage)' },
    },
  });
  if (!values.chain || !values.from || !values.to) throw new Error('--chain, --from and --to are required');
  const dir = resolve(values.output);
  const chain = chainByKey(values.chain);
  const fromBlock = Number(values.from), toBlock = Number(values.to);
  const excluded = values.exclude.split(',').filter(Boolean);
  // The weekly refresh's sets (refreshSets: silent and re-ask suspect hosts left out, FIXED_SETS where the split fails),
  // unless two explicit sets are given.
  const probe = readJson(join(dir, 'probe', `${chain.key}.json`)) as ProbeFile;
  const named = (hosts: string) => hosts.split(',').map(h => probe.endpoints.find(e => e.host === h)?.url ?? (() => { throw new Error(`${h}: not in the probe`); })());
  const sets: [string[], string[]] = values['set-a'] && values['set-b'] ? [named(values['set-a']), named(values['set-b'])]
    : refreshSets(dir, chain.key, Number(values['per-set']), excluded).sets;
  if (sets[0].some(a => sets[1].some(b => providerKey(new URL(a).host) === providerKey(new URL(b).host)))) throw new Error('the two sets share a provider');
  if (sets.some(set => set.length === 0)) throw new Error('fewer than two independent providers');
  const transport = new PoliteHttp({ minIntervalMs: 250, keyOf: url => providerKey(url.host) });
  log(`[${chain.key}] recheck ${fromBlock}..${toBlock}; A ${sets[0].map(u => new URL(u).host).join(', ')}; B ${sets[1].map(u => new URL(u).host).join(', ')}`);
  const results = await Promise.all(sets.map(endpoints => retrieveHistory(transport, {
    endpoints, fromBlock, toBlock, initialSpan: 10_000, maxRequests: Number(values['max-requests']), log,
  })));
  const [a, b] = results.map(r => r.logs.map(formatKeyed)) as [string[], string[]];
  const comparison = results.every(r => r.success) ? compareSets(a.map(parseKeyed), b.map(parseKeyed)) : null;
  const status: Recheck['status'] = !comparison ? 'failed' : comparison.exact ? 'agreed' : 'disagree';
  const file: Recheck = {
    kind: 'chain-volume-recheck', chain: chain.key, measuredAt: new Date().toISOString(), runner: hostname().split('.')[0]!, vantage: values.vantage,
    userAgent: USER_AGENT, reason: values.reason, fromBlock, toBlock, excluded, status,
    sets: results.map((r, i) => ({ endpoints: sets[i]!.map(u => new URL(u).host), success: r.success, failure: r.failure, requests: r.requests, count: r.logs.length, served: r.served as ServedRun[] })),
    comparison: comparison && { missing: comparison.missing, extra: comparison.extra, txMismatch: comparison.txMismatch },
    identities: status === 'agreed' ? a : [],
  };
  // A failed or disagreeing run never replaces an agreed recheck of the same range (a count must not fall to an outage).
  let path = join(dir, 'canonical', `${RECHECK_PREFIX}${chain.key}-${fromBlock}-${toBlock}.json`);
  if (status !== 'agreed' && existsSync(path) && readJson(path).status === 'agreed') path = path.replace(/\.json$/, `.${status}-${file.measuredAt.slice(0, 10)}.txt`);
  await writeFile(path, `${JSON.stringify(file)}\n`);
  log(`[${chain.key}] ${status}: A ${a.length}, B ${b.length}, ${results[0]!.requests} + ${results[1]!.requests} requests; wrote ${path}`);
}

if (import.meta.main) main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
