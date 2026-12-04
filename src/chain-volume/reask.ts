// `bun run chain-volume:reask --chain base --hosts h1,h2 --targets BLOCK,... [--controls BLOCK,...]`: asks each host,
// read-only and keyless, for windows around known announcements, several rounds. Each answer is complete, short (fewer
// logs than known, no error), empty ([] with logs known) or error; reask/<chain>-<date>.json keeps every answer of a host
// that answered short or empty, and counts per host, kind and window for the rest (compactReask).
// For attributing a silent miss after the fact. Targets are cross-checked identities (baseline or agreed recheck).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { chainByKey } from './chains.ts';
import { PoliteHttp, USER_AGENT } from './http.ts';
import type { ProbeFile } from './run.ts';
import { getLogsParams, rpc, rpcLogsSchema } from './rpc.ts';
import { compactReask, loadBaseline, providerKey, REASK_DIR, type Reask, type ReaskAnswer } from './refresh-state.ts';

const log = (line: string) => process.stderr.write(`${new Date().toISOString().slice(11, 19)} ${line}\n`);

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: process.argv.slice(2), strict: true,
    options: {
      output: { type: 'string', default: 'data/chain-volume' },
      chain: { type: 'string' }, hosts: { type: 'string' }, targets: { type: 'string' },
      // Log-bearing blocks outside the suspect range, asked the same way: does the host fail there too?
      controls: { type: 'string', default: '' },
      windows: { type: 'string', default: '100,1000,10000' },
      rounds: { type: 'string', default: '4' },
      reason: { type: 'string', default: '' },
      vantage: { type: 'string', default: 'unknown (pass --vantage)' },
    },
  });
  if (!values.chain || !values.hosts || !values.targets) throw new Error('--chain, --hosts and --targets are required');
  const dir = resolve(values.output);
  const chain = chainByKey(values.chain);
  const probe = JSON.parse(readFileSync(join(dir, 'probe', `${chain.key}.json`), 'utf8')) as ProbeFile;
  const known = new Set(loadBaseline(dir, chain.key).identities.map(row => row.split(':').slice(0, 2).join(':')));
  const blocks = (list: string) => list.split(',').filter(Boolean).map(Number);
  const targets = blocks(values.targets), controls = blocks(values.controls);
  for (const b of [...targets, ...controls]) if (![...known].some(k => Number(k.split(':')[0]) === b)) throw new Error(`block ${b} holds no known announcement`);
  const sizes = blocks(values.windows);
  // ≤1 request/s per provider: slower than the backfill, so a rate limit is not mistaken for an omission.
  // No 429 retries: a rate limit is recorded as an error answer rather than waited out.
  const transport = new PoliteHttp({ minIntervalMs: 1000, max429Retries: 0, keyOf: url => providerKey(url.host) });
  const answers: ReaskAnswer[] = [];
  await Promise.all(values.hosts.split(',').map(async host => {
    const endpoint = probe.endpoints.find(e => e.host === host);
    if (!endpoint) throw new Error(`${host}: not in the probe`);
    const cap = endpoint.range?.unbounded ? Number.MAX_SAFE_INTEGER : endpoint.range?.maxOk ?? 0;
    for (let round = 1; round <= Number(values.rounds); round++) {
      for (const [kind, list] of [['target', targets], ['control', controls]] as const) for (const block of list) for (const window of sizes.filter(w => w <= cap)) {
        const from = block - Math.floor(window / 2), to = from + window - 1;
        const expected = [...known].filter(k => { const b = Number(k.split(':')[0]); return b >= from && b <= to; });
        const at = new Date().toISOString();
        const call = await rpc(transport, endpoint.url, 'eth_getLogs', getLogsParams(from, to), rpcLogsSchema);
        const got = new Set((call.result ?? []).map(l => `${l.blockNumber}:${l.logIndex}`));
        const returned = expected.filter(k => got.has(k)).length;
        const outcome: ReaskAnswer[6] = call.error ? `error: ${call.error.kind}` : returned === expected.length ? 'complete' : got.size === 0 ? 'empty' : 'short';
        answers.push([host, at, kind, from, window, expected.length, outcome]);
        if (answers.filter(a => a[0] === host).length % 12 === 0) log(`[${chain.key}] ${host}: ${answers.filter(a => a[0] === host).length} answers`);
      }
    }
    log(`[${chain.key}] ${host}: ${answers.filter(a => a[0] === host).length} answers`);
  }));
  const file: Reask = compactReask({
    kind: 'chain-volume-reask', chain: chain.key, measuredAt: new Date().toISOString(), runner: hostname().split('.')[0]!, vantage: values.vantage,
    userAgent: USER_AGENT, reason: values.reason, targets, controls,
    answers: answers.sort((a, b) => a[1].localeCompare(b[1])),
  });
  mkdirSync(join(dir, REASK_DIR), { recursive: true });
  const path = join(dir, REASK_DIR, `${chain.key}-${file.measuredAt.slice(0, 10)}.json`);
  // Rows for hosts that answered short or empty, one per line: [host, time, target or control, fromBlock, window, known
  // logs in it, outcome]; every other host as counts per kind and window (compactReask).
  const { answers: rows, counts, ...head } = file;
  writeFileSync(path, `${JSON.stringify(head).slice(0, -1)},"answers":[\n${rows.map(a => JSON.stringify(a)).join(',\n')}\n],"counts":[\n${(counts ?? []).map(c => JSON.stringify(c)).join(',\n')}\n]}\n`);
  log(`wrote ${path}`);
}

if (import.meta.main) main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
