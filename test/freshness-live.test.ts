import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync, readFileSync as readSync, existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  cronSlot, dirPages, emptyState, LIVE, loadState, MAX_REQUESTS, poll, rangeLimit, RAW, replayNet, runRows, track,
  type Exchange, type Net, type PageStore, type Req, type Res, type State,
} from '../src/freshness/live.ts';
import { COLUMNS, summarize, toCsv } from '../src/freshness/live-summary.ts';
import { EMPTY_SHA256, FEED_CHAINS, pageRanges, type Row } from '../src/feed/format.ts';
import { ANNOUNCER, ANNOUNCEMENT_TOPIC } from '../src/shared/announcer.ts';

const recorded = JSON.parse(await readFile('test/fixtures/freshness-live/gnosis.json', 'utf8')) as { recordedAt: string; exchanges: Exchange[] };
const memory = (): PageStore => { const m = new Map<string, string>(); return { get: p => m.get(p), put: (p, b) => void m.set(p, b) }; };
const run = (state = emptyState()) => poll({ net: replayNet(recorded.exchanges), state, pages: memory(), chains: ['gnosis'], now: () => new Date(recorded.recordedAt) });

describe('freshness:live on a recorded Gnosis poll', () => {
  test('replays the recorded requests and reports staleness, tail cost, build reasons and runs', async () => {
    const state = emptyState();
    const line = await run(state) as any;
    expect(line.req).toBe(recorded.exchanges.length);
    expect(line.req).toBeLessThanOrEqual(MAX_REQUESTS);
    expect(line.fail).toBeUndefined();
    const g = line.chains.gnosis;
    expect(g.agreed).toBe(Math.min(g.a[0], g.b[0]));
    expect(g.carried).toBeUndefined();
    expect(line.feed.raw.agreed).toEqual([g.agreed]);
    expect(g.behind[0]).toBe(Math.max(g.heads[0][0], g.heads[1][0]) - g.agreed);
    expect(g.tail.want).toEqual([g.agreed + 1, g.heads[0][0]]);
    expect([g.tail.lo, g.tail.hi, g.tail.req, g.tail.need]).toEqual([g.agreed + 1, g.heads[0][0], 1, 1]);
    expect(g.cap1000).toBe(Math.ceil((g.heads[0][0] - g.agreed) / 1000));
    expect(line.feed.jsdManifest).toMatchObject({ chain: 'gnosis', feed: 'a', s: 200 });
    expect(Object.keys(line.feed.build)).toEqual(['a', 'b']);
    expect(line.actions.runs.length).toBeGreaterThan(0);
    expect(state.agreed.gnosis).toBe(g.agreed);
    expect(state.verifySha).toBe(line.feed.raw.sha);
  });

  test('a later poll skips the daily Actions request and the unchanged build reports', async () => {
    const state = emptyState();
    await run(state);
    state.jsdNext = 0;
    const line = await run(state) as any;
    expect(line.actions).toBeUndefined();
    expect(line.feed.build).toBeUndefined();
    expect(line.req).toBe(recorded.exchanges.length - 3);
    expect(line.poll).toBe(2);
  });
});

// Scripted endpoints for the error paths: a Base feed of empty pages up to F, heads at H.
const base = FEED_CHAINS.find(c => c.key === 'base')!;
const F = 63_000_000, H = F + 80_000;
const manifest = (finalized: number) => JSON.stringify({
  format: 'erc5564-feed/1', chainId: base.chainId, contract: ANNOUNCER, topic0: ANNOUNCEMENT_TOPIC, deployBlock: base.deployBlock, pageBlocks: 1_000_000,
  finalized: { number: finalized, hash: '0x' + '11'.repeat(32) },
  pages: pageRanges(base.deployBlock, finalized).map(r => ({ ...r, count: 0, sha256: EMPTY_SHA256 })),
  producer: { feed: 'x', sources: [], builtAt: '2026-11-29T00:00:00Z', code: 'x' },
});
const hexn = (n: number) => `0x${n.toString(16)}`;
const blockOf = (n: number) => ({ number: hexn(n), timestamp: hexn(1_795_000_000 + Math.floor(n / 5)), hash: '0x' + '22'.repeat(32) });
const ok = (text: string, headers: Record<string, string> = {}): Res => ({ status: 200, headers, text, ms: 1 });
type Logs = (url: string, from: number, to: number, call: number) => Res;
function scripted(logs: Logs, opts: { manifestText?: string; head?: (url: string, call: any) => unknown } = {}) {
  const sent: Req[] = [];
  let getLogs = 0;
  const net: Net = async req => {
    sent.push(req);
    if (req.method === 'GET') {
      if (req.url.endsWith('verify.json')) return ok('[]');
      if (req.url.endsWith('build.json')) return ok('{"chains":[]}');
      if (req.url.includes('/manifest.json')) return ok(req.url.startsWith(RAW) && opts.manifestText !== undefined ? opts.manifestText : manifest(F));
      return { status: 404, headers: {}, text: 'Not Found', ms: 1 };
    }
    const body = JSON.parse(req.body!);
    if (Array.isArray(body)) {
      return ok(JSON.stringify(body.map((c: any) => ({ jsonrpc: '2.0', id: c.id,
        result: opts.head ? opts.head(req.url, c) : blockOf(c.params[0] === 'latest' ? H : c.params[0] === 'finalized' ? H - 1000 : Number(c.params[0])) }))));
    }
    const [{ fromBlock, toBlock }] = body.params;
    return logs(req.url, Number(fromBlock), Number(toBlock), getLogs++);
  };
  return { net, sent, ranges: () => sent.filter(r => r.body?.includes('eth_getLogs')).map(r => { const p = JSON.parse(r.body!).params[0]; return [r.url, Number(p.fromBlock), Number(p.toBlock)]; }) };
}
const result = (logs: unknown[]) => ok(JSON.stringify({ jsonrpc: '2.0', id: 1, result: logs }));
const pollBase = (net: Net, state: State = emptyState()) => poll({ net, state, pages: memory(), chains: ['base'], actions: false }) as Promise<any>;
const tailUrl = LIVE.base.tail.url, fallbackUrl = LIVE.base.fallback.url;

describe('freshness:live error paths', () => {
  test('a two-request Base tail fetches the newest blocks first', async () => {
    const s = scripted(() => result([]));
    const line = await pollBase(s.net);
    expect(s.ranges()).toEqual([[tailUrl, H - 50_000, H], [tailUrl, F + 1, H - 50_001]]);
    expect(line.chains.base.tail).toMatchObject({ lo: F + 1, hi: H, req: 2, need: 2, via: 0 });
    expect(line.chains.base.cap1000).toBe(80);
  });

  test('a range-limit error narrows the span, retries, and the span is remembered', async () => {
    const s = scripted((_, from, to) => (to - from + 1 > 10_001
      ? ok(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'eth_getLogs block range too large (max 10001 blocks)' } }))
      : result([])));
    const state = emptyState();
    const line = await pollBase(s.net, state);
    expect(s.ranges().slice(0, 3)).toEqual([[tailUrl, H - 50_000, H], [tailUrl, H - 10_000, H], [tailUrl, H - 20_001, H - 10_001]]);
    expect(state.spans![tailUrl]).toBe(10_001);
    expect(line.chains.base.tail.span).toBe(10_001);
    expect(line.fail[0]).toEqual(['base:tail:0', 'base-rpc.publicnode.com', 'rpc -32602 eth_getLogs block range too large (max 10001 blocks)']);
    const again = scripted(() => result([]));
    await pollBase(again.net, state);
    expect(again.ranges()[0]).toEqual([tailUrl, H - 10_000, H]);
  });

  test('a timeout is not retried on the same endpoint; the fallback takes over', async () => {
    const s = scripted(url => (url === tailUrl ? { status: 0, headers: {}, text: '', ms: 20_000, error: 'TimeoutError' } : result([])));
    const line = await pollBase(s.net);
    expect(s.ranges().filter(([u]) => u === tailUrl)).toHaveLength(1);
    expect(s.ranges()[1]).toEqual([fallbackUrl, H - 10_000, H]);
    expect(line.chains.base.tail).toMatchObject({ via: 1, hi: H });
    expect(line.fail[0]).toEqual(['base:tail:0', 'base-rpc.publicnode.com', 'TimeoutError']);
  });

  test('after a 429 an operator gets no more requests that poll', async () => {
    const s = scripted(url => (url === tailUrl ? { status: 429, headers: { 'retry-after': '30' }, text: 'slow down', ms: 1 } : result([])));
    const line = await pollBase(s.net);
    expect(line.fail[0]).toEqual(['base:tail:0', 'base-rpc.publicnode.com', 'HTTP 429 retry-after 30 slow down']);
    expect(s.ranges().filter(([u]) => u === tailUrl)).toHaveLength(1);
    expect(line.chains.base.tail.via).toBe(1);
  });

  test('a malformed log is recorded and the rest of the poll stands', async () => {
    const good = { blockNumber: hexn(H - 5), blockHash: '0x' + 'ab'.repeat(32), transactionHash: '0x' + 'cd'.repeat(32), logIndex: '0x1', blockTimestamp: hexn(1_795_990_000) };
    const s = scripted((_, __, ___, call) => result(call === 0 ? [good, { ...good, blockNumber: undefined }] : []));
    const line = await pollBase(s.net);
    expect(line.chains.base.tail).toMatchObject({ n: 1, bad: 1 });
    expect(line.fail[0][2]).toBe('malformed log.blockNumber undefined');
    expect(line.events).toMatchObject([{ k: 'tail', block: H - 5, ts: 1_795_990_000, first: 1 }]);
  });

  test('a malformed header costs that endpoint its head, not the poll', async () => {
    const s = scripted(() => result([]), { head: (url, c) => (url === tailUrl ? { number: hexn(H) } : blockOf(c.params[0] === 'latest' ? H : H - 1000)) });
    const line = await pollBase(s.net);
    expect(line.chains.base.heads[0]).toBeNull();
    expect(line.chains.base.heads[1][0]).toBe(H);
    expect(line.fail[0]).toEqual(['base:head:0', 'base-rpc.publicnode.com', 'malformed block.timestamp undefined']);
    expect(line.chains.base.tail.via).toBe(1);
  });

  test('a bad manifest carries the agreed block over and says so', async () => {
    const s = scripted(() => result([]), { manifestText: '<html>' });
    const state = emptyState();
    state.agreed.base = F - 1000;
    const line = await pollBase(s.net, state);
    expect(line.chains.base).toMatchObject({ agreed: F - 1000, carried: 1, why: 'manifest' });
    expect(line.fail.map((f: string[]) => f[2])).toContain('bad manifest: <html>');
  });
});

describe('announcement tracking', () => {
  const row = (block: number): Row => ({ block, blockHash: '0x' + 'aa'.repeat(32), txHash: '0x' + 'bb'.repeat(32), logIndex: 3, txIndex: 0,
    topics: ['0x' + '0'.repeat(64), '0x' + '0'.repeat(64), '0x' + '0'.repeat(64)], data: '0x' });
  const tailLog = (block: number) => ({ id: `${block}:0x${'aa'.repeat(32)}:0x${'bb'.repeat(32)}:3`, block, ts: 1000 + block });

  test('seen in the tail, then in an agreed page', () => {
    const state = emptyState();
    expect(track(state, 'base', 't0', { from: 101, to: 200, logs: [] }, [], 100)).toEqual([]);
    expect(track(state, 'base', 't1', { from: 101, to: 210, logs: [tailLog(150)] }, [], 100)).toMatchObject([{ k: 'tail', at: 't1', block: 150, ts: 1150 }]);
    expect(track(state, 'base', 't2', { from: 101, to: 220, logs: [tailLog(150)] }, [], 100)).toEqual([]);
    expect(track(state, 'base', 't3', { from: 161, to: 230, logs: [] }, [row(150)], 160)).toMatchObject([{ k: 'feed', at: 't3', tailAt: 't1', block: 150 }]);
    expect(state.agreed.base).toBe(160);
  });

  test('a feed row never seen in the tail, a tail log that disappears, and one the feed passes over', () => {
    const state = emptyState();
    track(state, 'base', 't0', null, [row(90)], 100);
    expect(track(state, 'base', 't1', null, [row(90), row(120)], 130)).toMatchObject([{ k: 'feedOnly', at: 't1', block: 120 }]);
    track(state, 'base', 't2', { from: 131, to: 200, logs: [tailLog(150)] }, null, null);
    expect(track(state, 'base', 't3', { from: 131, to: 210, logs: [] }, null, null)).toMatchObject([{ k: 'dropped', at: 't3' }]);
    track(state, 'base', 't4', { from: 131, to: 220, logs: [tailLog(170)] }, null, null);
    expect(track(state, 'base', 't5', null, [row(90), row(120)], 200)).toMatchObject([{ k: 'passed', block: 170, agreed: 200 }]);
    expect(track(state, 'base', 't6', null, [row(90), row(120)], 210)).toEqual([]);
  });

  test('scheduled runs: delay after the latest slot and slots since the previous run', () => {
    expect(new Date(cronSlot('2026-11-29T20:30:29Z')).toISOString()).toBe('2026-11-29T18:17:00.000Z');
    expect(new Date(cronSlot('2026-11-29T06:10:00Z')).toISOString()).toBe('2026-11-29T00:17:00.000Z');
    const rows = runRows([
      { id: 3, event: 'schedule', created_at: '2026-11-29T20:30:29Z' },
      { id: 2, event: 'workflow_dispatch', created_at: '2026-11-29T10:00:00Z' },
      { id: 1, event: 'schedule', created_at: '2026-11-29T07:26:57Z' },
    ]);
    expect(rows.map(r => [r[0], r[6], r[7]])).toEqual([[3, 8009, 2], [2, 13380, null], [1, 4197, null]]);
  });

  test('range-limit errors are told apart from rate limits', () => {
    expect(rangeLimit({ message: 'eth_getLogs block range too large (max 10001 blocks)' })).toEqual({ cap: 10_001 });
    expect(rangeLimit({ message: 'query exceeds max block range 100000' })).toEqual({ cap: 100_000 });
    expect(rangeLimit({ message: 'Log response size exceeded.' })).toEqual({ cap: null });
    expect(rangeLimit({ message: 'rate limit exceeded' })).toBeNull();
    expect(rangeLimit({ message: 'internal error' })).toBeNull();
  });
});

describe('files', () => {
  test('state falls back to the previous copy, then to empty with a note', () => {
    const dir = mkdtempSync(join(tmpdir(), 'live-'));
    writeFileSync(join(dir, 'state.json'), '{"polls":');
    writeFileSync(join(dir, 'state.json.prev'), JSON.stringify({ ...emptyState(), polls: 7 }));
    expect(loadState(dir)).toMatchObject({ state: { polls: 7 }, note: 'state from state.json.prev' });
    writeFileSync(join(dir, 'state.json.prev'), 'x');
    expect(loadState(dir)).toMatchObject({ state: { polls: 0 }, note: 'state unreadable; reset' });
  });

  test('a cached page that does not match its digest is deleted', () => {
    const dir = mkdtempSync(join(tmpdir(), 'live-'));
    const pages = dirPages(dir);
    const path = `p/${EMPTY_SHA256}.json`;
    writeFileSync(join(dir, path), '{"r":[');
    expect(pages.get(path)).toBeUndefined();
    expect(existsSync(join(dir, path))).toBe(false);
    pages.put(path, '{"r":[]}');
    expect(readSync(join(dir, path), 'utf8')).toBe('{"r":[]}');
  });

  test('the freshness page and METHODS give the summary first and last poll times', async () => {
    const { renderTables } = await import('../src/figures/tables.ts');
    const [head, ...rows] = (await readFile('data/freshness/live-week.csv', 'utf8')).trim().split('\n').map(l => l.split(','));
    const week = rows.find(r => r[0] === 'week' && r[1] === 'poll')!, at = (k: string) => week[head!.indexOf(k)]!;
    const utc = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`, z = (iso: string) => `${iso.slice(0, 16)}Z`;
    expect(renderTables().get('docs/freshness.md')!).toContain(`polls every 10 min, ${utc(at('from'))} to ${utc(at('to'))}`);
    const row = (await readFile('METHODS.md', 'utf8')).split('\n').find(l => l.startsWith('| Live freshness |'))!;
    expect(row).toContain(`from ${z(at('from'))} to ${z(at('to'))}`);
  });
});



describe('freshness:live-summary', () => {
  const chain = (behind: [number, number], tail: object) => ({ a: [1, '2026-12-01T00:00:00Z'], b: [1, '2026-12-01T00:00:00Z'], agreed: 1, behind, tail });
  const line = (t: string, extra: object) => ({ v: 2, t, req: 10, bytes: 100,
    feed: { raw: { s: 200, sha: t.slice(0, 10), 'source-age': '0' }, jsd: { s: 200, sha: 'x', age: '60' }, jsdManifest: { chain: 'base', feed: 'a', builtAt: '2026-12-01T00:00:00Z' } }, ...extra });
  const rows = summarize([
    line('2026-12-01T01:00:00Z', { chains: { base: chain([10, 3600], { lo: 2, want: [2, 11], req: 1, bytes: 36 }) },
      events: [{ k: 'tail', chain: 'base', id: 'p', at: '2026-12-01T01:00:00Z', first: 1 }] }),
    line('2026-12-02T01:00:00Z', { chains: { base: chain([20, 7200], { lo: 5, want: [2, 21], req: 2, bytes: 72 }) },
      fail: [['base:tail:0', 'base-rpc.publicnode.com', 'TimeoutError'], ['actions', 'api.github.com', 'not sent: budget']],
      events: [{ k: 'tail', chain: 'base', id: 'q', at: '2026-12-02T01:00:00Z' }, { k: 'feed', chain: 'base', id: 'p', at: '2026-12-02T01:00:00Z', tailAt: '2026-12-01T01:00:00Z' }] }),
    line('2026-12-02T02:00:00Z', { chains: { base: chain([5, 600], { lo: 2, want: [2, 6], req: 1, bytes: 36 }) },
      events: [{ k: 'feed', chain: 'base', id: 'q', at: '2026-12-02T02:00:00Z', tailAt: '2026-12-02T01:00:00Z' }, { k: 'feedOnly', chain: 'base', id: 'r', at: '2026-12-02T02:00:00Z' }] }),
  ]);
  const get = (day: string, source: string) => rows.find(r => r.day === day && r.source === source)!;

  test('rows per day and source, plus week rows', () => {
    expect(rows.map(r => `${r.day} ${r.source}`)).toEqual(['2026-12-01', '2026-12-02', 'week'].flatMap(d => ['poll', 'raw', 'jsd', 'mainnets', 'base'].map(s => `${d} ${s}`)));
    expect(toCsv(rows).split('\n')[0]).toBe(COLUMNS.join(','));
  });

  test('failures by source, tails, events without poll-1 arrivals, publishes and ages', () => {
    expect(get('2026-12-02', 'poll')).toMatchObject({ from: '2026-12-02T01:00:00Z', to: '2026-12-02T02:00:00Z', polls: 2, failed: 1, not_sent: 1, requests: 20, bytes: 200 });
    expect(get('week', 'base')).toMatchObject({ polls: 3, failed: 1, not_sent: 0, requests: 4, bytes: 144, short_tails: 1, short_at_budget: 0, b_behind_polls: 0, a_behind_polls: 0, behind_s_p50: 3600, behind_s_max: 7200,
      behind_blocks_max: 20, tail_found: 1, feed_listed: 2, misses: 1, feed_after_tail_s_p50: 3600, feed_after_tail_s_max: 3600 });
    expect(get('week', 'mainnets')).toEqual({ day: 'week', source: 'mainnets', behind_s_p50: 3600, behind_s_p90: 7200, behind_s_max: 7200 });
    expect(get('week', 'raw')).toMatchObject({ build_pairs: 3, newer_builds: 0, publishes: 1, build_age_s_max: 93600, cache_age_s_max: 0 });
    expect(get('week', 'jsd')).toMatchObject({ publishes: 0, cache_age_s_p50: 60 });
  });
});
