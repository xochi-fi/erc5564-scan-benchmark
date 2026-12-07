// `bun run freshness:live-summary [--dir DIR]`: DIR/polls.jsonl from freshness:live to data/freshness/live-week.csv,
// one row per UTC day and source, plus `week` rows. Poll-1 events are not arrival times and are left out. `behind_*` is the
// agreed block (the lower of feeds A and B); `b_behind_*`/`a_behind_*` count polls where that feed was the lower one.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { percentile } from '../shared/stats.ts';
import { FEED_CHAINS } from '../feed/format.ts';

export const COLUMNS = ['day', 'source', 'from', 'to', 'polls', 'failed', 'not_sent', 'requests', 'bytes', 'behind_s_p50', 'behind_s_p90', 'behind_s_max',
  'behind_blocks_p50', 'behind_blocks_max', 'b_behind_polls', 'b_behind_blocks_p50', 'a_behind_polls', 'a_behind_blocks_p50', 'short_tails', 'short_at_budget', 'tail_found', 'feed_listed', 'misses', 'feed_after_tail_s_p50', 'feed_after_tail_s_max',
  'publishes', 'build_pairs', 'newer_builds', 'build_age_s_p50', 'build_age_s_max', 'cache_age_s_p50', 'cache_age_s_max'] as const;
type Cell = number | string | null;
export type SummaryRow = Partial<Record<(typeof COLUMNS)[number], Cell>>;

const CHAINS = FEED_CHAINS.map(c => c.key as string);
const HOSTS: Record<string, string> = { 'raw.githubusercontent.com': 'raw', 'cdn.jsdelivr.net': 'jsd' };
const MISS = new Set(['passed', 'feedOnly', 'dropped']);
const sec = (later: string, earlier: string) => (Date.parse(later) - Date.parse(earlier)) / 1000;

class Acc {
  from = ''; to = ''; pairs = 0; newer = 0; polls = 0; failed = 0; notSent = 0; requests = 0; bytes = 0; short = 0; shortBudget = 0;
  bBehind: number[] = []; aBehind: number[] = []; found = 0; listed = 0; misses = 0; publishes = 0;
  behindS: number[] = []; behindBlocks: number[] = []; feedAfter: number[] = []; buildAge: number[] = []; cacheAge: number[] = [];
}
const q = (xs: number[], f: number) => { const v = percentile(xs, f); return v === null ? null : Math.round(v); };
const max = (xs: number[]) => (xs.length ? Math.round(Math.max(...xs)) : null);

export function summarize(lines: any[]): SummaryRow[] {
  const groups = new Map<string, Acc>();
  const acc = (day: string, source: string) => {
    const k = `${day} ${source}`;
    if (!groups.has(k)) groups.set(k, new Acc());
    return groups.get(k)!;
  };
  const both = (t: string, source: string, f: (a: Acc) => void) => { f(acc(t.slice(0, 10), source)); f(acc('week', source)); };
  const first = new Set<string>();
  let prev: Record<string, string | null> = {};
  for (const l of lines) {
    const t: string = l.t;
    both(t, 'poll', a => { a.from ||= t; a.to = t; a.polls++; a.requests += l.req ?? 0; a.bytes += l.bytes ?? 0; if (l.crash) a.failed++; });
    for (const [what, host, msg] of (l.fail ?? []) as string[][]) {
      const sent = !msg!.startsWith('not sent');
      const chain = what!.split(':')[0]!;
      const sources = ['poll', HOSTS[host!] ?? (CHAINS.includes(chain) ? chain : null)].filter((s): s is string => s !== null);
      for (const s of sources) both(t, s, a => { if (sent) a.failed++; else a.notSent++; });
    }
    if (!l.chains) continue;
    // Build age of the mainnet manifest jsDelivr served this poll, and of the build at the same path on raw GitHub.
    const jm = l.feed?.jsdManifest?.chain === 'sepolia' ? null : l.feed?.jsdManifest;
    for (const [source, v, buildAt, age] of [
      ['raw', l.feed?.raw, jm && l.chains[jm.chain]?.[jm.feed]?.[1], l.feed?.raw?.['source-age']],
      ['jsd', l.feed?.jsd, jm?.builtAt, l.feed?.jsd?.age],
    ] as const) {
      if (!v) continue;
      both(t, source, a => {
        a.polls++;
        if (v.sha && prev[source] && v.sha !== prev[source]) a.publishes++;
        if (buildAt) a.buildAge.push(sec(t, buildAt));
        if (age !== undefined) a.cacheAge.push(Number(age));
      });
      if (v.sha) prev = { ...prev, [source]: v.sha };
    }
    const rawAt = jm && l.chains[jm.chain]?.[jm.feed]?.[1];
    if (rawAt && jm.builtAt) both(t, 'raw', a => { a.pairs++; if (Date.parse(rawAt) > Date.parse(jm.builtAt)) a.newer++; });
    for (const [chain, c] of Object.entries(l.chains as Record<string, any>)) {
      const tail = c.tail;
      // v1 lines carry the tail as [lo, hi, req, bytes, ms, n, bad, span].
      const [req, bytes, short] = Array.isArray(tail) ? [tail[2], tail[3], tail[0] !== c.agreed + 1]
        : tail ? [tail.req, tail.bytes, tail.lo !== tail.want[0]] : [0, 0, false];
      const budget = short && (l.fail ?? []).some((f: string[]) => f[0]!.startsWith(`${chain}:tail`) && f[2] === 'not sent: budget');
      const gap = c.a && c.b ? c.a[0] - c.b[0] : 0;
      for (const s of [chain, ...(chain === 'sepolia' ? [] : ['mainnets'])]) both(t, s, a => {
        if (c.behind) { a.behindBlocks.push(c.behind[0]); if (c.behind[1] !== null) a.behindS.push(c.behind[1]); }
        if (s === 'mainnets') return;
        a.polls++; a.requests += req; a.bytes += bytes; if (short) a.short++; if (budget) a.shortBudget++;
        if (gap > 0) a.bBehind.push(gap); if (gap < 0) a.aBehind.push(-gap);
      });
    }
    for (const e of l.events ?? []) {
      if (e.first) { first.add(e.id); continue; }
      both(t, e.chain, a => {
        if (e.k === 'tail') a.found++;
        if (e.k === 'feed') { a.listed++; if (e.tailAt && !first.has(e.id)) a.feedAfter.push(sec(e.at, e.tailAt)); }
        if (MISS.has(e.k)) a.misses++;
      });
    }
  }
  const order = ['poll', 'raw', 'jsd', 'mainnets', ...CHAINS];
  const days = [...new Set([...groups.keys()].map(k => k.split(' ')[0]!))].sort((x, y) => (x === 'week' ? 1 : y === 'week' ? -1 : x.localeCompare(y)));
  return days.flatMap(day => order.flatMap(source => {
    const a = groups.get(`${day} ${source}`);
    if (!a) return [];
    const feedSide = source === 'raw' || source === 'jsd', chain = CHAINS.includes(source);
    const row: SummaryRow = { day, source };
    if (source === 'poll') Object.assign(row, { from: a.from, to: a.to });
    if (source !== 'mainnets') Object.assign(row, { polls: a.polls, failed: a.failed, not_sent: a.notSent });
    if (source === 'poll' || chain) Object.assign(row, { requests: a.requests, bytes: a.bytes });
    if (!feedSide && source !== 'poll') Object.assign(row, { behind_s_p50: q(a.behindS, 0.5), behind_s_p90: q(a.behindS, 0.9), behind_s_max: max(a.behindS) });
    // Block counts only per chain: block times differ.
    if (chain) Object.assign(row, { behind_blocks_p50: q(a.behindBlocks, 0.5), behind_blocks_max: max(a.behindBlocks),
      b_behind_polls: a.bBehind.length, b_behind_blocks_p50: q(a.bBehind, 0.5), a_behind_polls: a.aBehind.length, a_behind_blocks_p50: q(a.aBehind, 0.5),
      short_tails: a.short, short_at_budget: a.shortBudget, tail_found: a.found, feed_listed: a.listed, misses: a.misses,
      feed_after_tail_s_p50: q(a.feedAfter, 0.5), feed_after_tail_s_max: max(a.feedAfter) });
    if (source === 'raw') Object.assign(row, { build_pairs: a.pairs, newer_builds: a.newer });
    if (feedSide) Object.assign(row, { publishes: a.publishes, build_age_s_p50: q(a.buildAge, 0.5), build_age_s_max: max(a.buildAge),
      cache_age_s_p50: q(a.cacheAge, 0.5), cache_age_s_max: max(a.cacheAge) });
    return [row];
  }));
}

export const toCsv = (rows: SummaryRow[]) => `${[COLUMNS.join(','), ...rows.map(r => COLUMNS.map(c => r[c] ?? '').join(','))].join('\n')}\n`;

if (import.meta.main) {
  const { parseArgs } = await import('node:util');
  const { values } = parseArgs({ options: { dir: { type: 'string' }, out: { type: 'string' } } });
  const root = new URL('../../', import.meta.url).pathname;
  const dir = values.dir ?? join(root, 'results/freshness-live');
  const lines = readFileSync(join(dir, 'polls.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  const rows = summarize(lines);
  writeFileSync(values.out ?? join(root, 'data/freshness/live-week.csv'), toCsv(rows));
  console.log(`${lines.length} polls, ${rows.length} rows`);
}
