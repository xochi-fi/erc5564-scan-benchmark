import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { Transport } from '../src/chain-volume/http.ts';
import { compareSets, formatKeyed, parseKeyed, retrieveHistory } from '../src/chain-volume/retrieve.ts';
import { ANNOUNCEMENT_TOPIC, ANNOUNCER } from '../src/chain-volume/rpc.ts';
import { join } from 'node:path';
import {
  answered, chainState, disjointSets, formatSnapshot, loadBaseline, outcomeLabel, parseSnapshot, reconcile, vantageComparison, providerKey, silentVerdict, statePerMonth, stateSinceBaseline,
  type Baseline, type CallOutcome, type RefreshChain, type RefreshSnapshot,
} from '../src/chain-volume/refresh-state.ts';

const baseline: Baseline = {
  chain: 'base', toBlock: 100, count: 2, identities: ['10:0:0xa', '50:1:0xb'], firstBlock: 10, firstTime: '2026-01-01T00:00:00.000Z',
  lastBlock: 50, lastTime: '2026-06-01T00:00:00.000Z', measuredAt: '2026-11-26T00:00:00.000Z', recorded: 2, rechecked: 0,
};
const entry = (over: Partial<RefreshChain>): RefreshChain => ({
  status: 'agreed', reason: null, fromBlock: 101, toBlock: 200, throughTime: '2026-12-01T00:00:00.000Z', baselineThroughTime: '2026-11-26T00:00:00.000Z',
  sets: [], comparison: null, identities: [], lastTime: null, ...over,
});
const snap = (date: string, chain: RefreshChain): RefreshSnapshot => ({
  kind: 'chain-volume-refresh', version: 1, date, measuredAt: `${date}T00:00:00.000Z`, runner: 'test', vantage: 'test', userAgent: 'test', chains: { base: chain }, silent: [], endpoints: [],
});

describe('weekly refresh state', () => {
  test('a compact snapshot holds one line per chain, silent host and endpoint, and reads back what the readers use', () => {
    const full: RefreshSnapshot = {
      ...snap('2026-12-01', entry({ identities: ['150:0:0xc'], lastTime: '2026-11-30T00:00:00.000Z' })),
      silent: [{ chain: 'base', host: 'x.example', url: 'https://x.example', window: 10, control: 'y.example', checks: [{ target: '1:0', attempt: 1, outcome: 'empty', control: 'returned', message: null }], returned: 0, empty: 6, errors: 0, verdict: 'still silent' }],
      endpoints: [{ chain: 'base', host: 'y.example', recent: { ok: true, kind: null, code: null, httpStatus: 200, rateLimitHits: 0 }, span: { blocks: 1000, outcome: { ok: false, kind: 'range-limit', code: -32000, httpStatus: 200, rateLimitHits: 1 } } }],
      reconcile: [{ chain: 'base', status: 'differs', reason: null, through: 200, refresh: 3, feed: 4, onlyFeed: ['120:1'], onlyRefresh: [], behind: null }, { chain: 'sepolia', status: 'skipped', reason: 'the feeds have no agreed block yet', through: null, refresh: null, feed: null, onlyFeed: [], onlyRefresh: [], behind: null }],
      feed: 'feed branch abc1234',
    };
    const text = formatSnapshot(full);
    expect(text.trim().split('\n').length).toBe(1 + 1 + 1 + 2 + 1);
    const back = parseSnapshot(text);
    expect(chainState(baseline, [back])).toEqual(chainState(baseline, [full]));
    expect(back.silent[0]!.verdict).toBe('still silent');
    expect(back.reconcile).toEqual(full.reconcile);
    expect(back.feed).toBe('feed branch abc1234');
    const other = { ...full, vantage: 'other', date: '2026-12-02', endpoints: [{ ...full.endpoints[0]!, recent: { ok: false, kind: 'rate-limit', code: 429, httpStatus: 429, rateLimitHits: 1 } }] };
    expect(vantageComparison([back, parseSnapshot(formatSnapshot(other))])).toEqual(vantageComparison([full, other]));
  });

  test('an agreed recheck adds what the backfill missed in its range; a failed one adds nothing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'recheck-'));
    mkdirSync(join(dir, 'canonical'));
    const result = { success: true, toBlock: 100, count: 2, firstBlock: 10, firstTime: 't0', lastBlock: 50, lastTime: 't1' };
    writeFileSync(join(dir, 'canonical', 'retrieve-base-parallel.json'), JSON.stringify({ measuredAt: 'm', result, identities: ['10:0:0xa', '50:1:0xb'] }));
    const recheck = (from: number, to: number, status: string, identities: string[], counts = [identities.length, identities.length]) => writeFileSync(join(dir, 'canonical', `recheck-base-${from}-${to}.json`),
      JSON.stringify({ kind: 'chain-volume-recheck', chain: 'base', fromBlock: from, toBlock: to, status, identities, sets: counts.map(count => ({ success: true, count })) }));
    recheck(40, 60, 'agreed', ['45:2:0xe', '50:1:0xb']);
    recheck(70, 80, 'failed', []);
    const b = loadBaseline(dir, 'base');
    expect([b.count, b.recorded, b.rechecked]).toEqual([3, 2, 1]);
    expect(b.identities).toEqual(['10:0:0xa', '45:2:0xe', '50:1:0xb']);
    recheck(70, 80, 'agreed', ['90:0:0xf']);
    expect(() => loadBaseline(dir, 'base')).toThrow('outside its range');
    recheck(70, 80, 'agreed', ['75:0:0xf']);
    expect(() => loadBaseline(dir, 'base')).toThrow("outside the backfill's first-last span");
    recheck(70, 80, 'agreed', [], [1, 0]);
    expect(() => loadBaseline(dir, 'base')).toThrow('do not agree');
  });

  test('a set whose first endpoint answers [] silently: the snapshot names that host and keeps the rows the sets disagreed on', async () => {
    const pad = (n: number) => n.toString(16).padStart(64, '0');
    const log = (block: number) => ({ address: ANNOUNCER, blockHash: `0x${pad(block)}`, blockNumber: `0x${block.toString(16)}`, data: '0x', logIndex: '0x0', removed: false,
      topics: [ANNOUNCEMENT_TOPIC, `0x${pad(1)}`, `0x${pad(2)}`, `0x${pad(3)}`], transactionHash: `0x${pad(block)}`, transactionIndex: '0x0' });
    const transport: Transport = { async request(url, init) {
      const body = JSON.parse(init.body!);
      const from = Number(BigInt(body.params[0].fromBlock)), to = Number(BigInt(body.params[0].toBlock));
      const result = url === 'https://silent.example' ? [] : [150, 180].filter(b => b >= from && b <= to).map(log);
      const text = JSON.stringify({ jsonrpc: '2.0', id: body.id, result });
      return { url, status: 200, ok: true, ms: 1, requestBytes: 1, responseBytes: text.length, contentLength: null, contentEncoding: null, retryAfter: null,
        lastModified: null, text, networkError: null, cloudflareChallenge: false, rateLimited: false, attempts: 1, rateLimitHits: 0 };
    } };
    const [a, b] = await Promise.all([['https://silent.example', 'https://good.example'], ['https://other.example']].map(endpoints =>
      retrieveHistory(transport, { endpoints, fromBlock: 101, toBlock: 200, initialSpan: 50, sleep: async () => {} })));
    const comparison = compareSets(a!.logs.map(formatKeyed).map(parseKeyed), b!.logs.map(formatKeyed).map(parseKeyed));
    const chain = entry({ status: 'disagree', toBlock: null, reason: 'differ', comparison: { missing: comparison.missing, extra: comparison.extra, txMismatch: comparison.txMismatch },
      sets: [a!, b!].map((r, i) => ({ endpoints: [['silent.example', 'good.example'], ['other.example']][i]!, head: 200, success: r.success, failure: r.failure, requests: r.requests, count: r.logs.length, served: r.served })) });
    const back = parseSnapshot(formatSnapshot(snap('2026-12-01', chain))).chains.base!;
    expect(back.sets[0]!.served).toEqual([[101, 200, 'silent.example', 2, 0]]);
    expect(back.sets[1]!.served!.reduce((n, run) => n + run[4], 0)).toBe(2);
    expect(back.comparison).toEqual({ missing: [], extra: ['150:0', '180:0'], txMismatch: [] });
    // An agreed chain does not carry the comparison.
    expect(parseSnapshot(formatSnapshot(snap('2026-12-01', entry({ comparison: { missing: [], extra: [], txMismatch: [] } })))).chains.base!.comparison).toBeNull();
  });

  test('an endpoint that answered after rate-limit retries still counts as answering getLogs', () => {
    const limited: CallOutcome = { ok: true, kind: null, code: null, httpStatus: 200, rateLimitHits: 1 };
    expect(outcomeLabel(limited)).toBe('OK, 1× 429');
    expect([answered(limited), answered(outcomeLabel(limited)), answered('rate-limit 429'), answered({ ...limited, ok: false, kind: 'rate-limit' })]).toEqual([true, true, false, false]);
  });

  test('reconciling with the feed names what only one side has, up to the lower checked block', () => {
    const state = chainState(baseline, [snap('2026-12-01', entry({ identities: ['150:0:0xc'] }))]);
    expect(reconcile(state, ['10:0', '50:1', '60:3', '150:0', '250:0'], 180)).toEqual({ chain: 'base', status: 'differs', reason: null, through: 180, refresh: 3, feed: 4, onlyFeed: ['60:3'], onlyRefresh: [], behind: null });
    // A row only the refresh has, with the feed ahead; and a feed more than a day of blocks behind.
    expect(reconcile(state, ['10:0', '150:0'], 400)).toMatchObject({ status: 'differs', through: 200, onlyFeed: [], onlyRefresh: ['50:1'] });
    expect(reconcile(state, ['10:0', '50:1'], 120, 50)).toMatchObject({ status: 'reconciled', through: 120, behind: 80 });
  });

  test('no snapshot: the baseline', () => {
    const state = chainState(baseline, []);
    expect(state.count).toBe(2);
    expect(state.throughBlock).toBe(100);
    expect(statePerMonth(state)).toBeNull();
  });

  test('agreed increments add up; a disagreeing run holds the count', () => {
    const state = chainState(baseline, [
      snap('2026-12-07', entry({ fromBlock: 201, toBlock: 300, identities: ['250:0:0xd'], lastTime: '2026-12-06T00:00:00.000Z', throughTime: '2026-12-07T00:00:00.000Z', baselineThroughTime: null })),
      snap('2026-12-01', entry({ identities: ['150:0:0xc'], lastTime: '2026-11-30T00:00:00.000Z' })),
      snap('2026-12-14', entry({ status: 'disagree', fromBlock: 301, toBlock: null, reason: 'x' })),
    ]);
    expect(state.count).toBe(4);
    expect(state.newSinceBaseline).toBe(2);
    expect(state.throughBlock).toBe(300);
    expect(state.lastBlock).toBe(250);
    expect(state.lastTime).toBe('2026-12-06T00:00:00.000Z');
    expect(state.latest?.status).toBe('disagree');
    expect(stateSinceBaseline(state)).toEqual({ days: 11, perDay: 2 / 11 });
  });

  test('a gap between increments is an error', () => {
    expect(() => chainState(baseline, [snap('2026-12-01', entry({ fromBlock: 102 }))])).toThrow(/expected 101/);
  });

  test('an identity outside its range is an error', () => {
    expect(() => chainState(baseline, [snap('2026-12-01', entry({ identities: ['99:0:0xz'] }))])).toThrow(/outside/);
  });
});

describe('endpoint sets', () => {
  test('provider key folds hostnames of one operator', () => {
    expect(providerKey('base.gateway.tenderly.co')).toBe(providerKey('gateway.tenderly.co'));
  });
  test('sets share no provider', () => {
    const hosts = ['base.api.pocket.network', 'base.gateway.tenderly.co', 'gateway.tenderly.co', '8453.rpc.thirdweb.com', 'base.rpc.sentio.xyz']
      .map(host => ({ host, url: `https://${host}` }));
    const [a, b] = disjointSets(hosts, 4);
    const providers = (urls: string[]) => new Set(urls.map(url => providerKey(new URL(url).host)));
    expect([...providers(a)].some(p => providers(b).has(p))).toBe(false);
    expect(a).toEqual(['https://base.api.pocket.network', 'https://8453.rpc.thirdweb.com']);
    expect(b).toEqual(['https://base.gateway.tenderly.co', 'https://gateway.tenderly.co', 'https://base.rpc.sentio.xyz']);
  });
});

describe('silent recheck verdict', () => {
  const check = (outcome: string, control: string) => ({ target: '1:0', attempt: 1, outcome, control, message: null });
  test('empty where the control returned: still silent', () => {
    expect(silentVerdict([check('returned', 'returned'), check('empty', 'returned')])).toBe('still silent');
  });
  test('all returned: returns all', () => expect(silentVerdict([check('returned', 'returned')])).toBe('returns all'));
  test('errors only: errors', () => expect(silentVerdict([check('error: http', 'returned')])).toBe('errors'));
  test('control failed: inconclusive', () => expect(silentVerdict([check('empty', 'error: timeout')])).toBe('inconclusive'));
});

describe('vantage comparison', () => {
  const ok: CallOutcome = { ok: true, kind: null, code: null, httpStatus: 200, rateLimitHits: 0 };
  const limited: CallOutcome = { ok: false, kind: 'rate-limit', code: null, httpStatus: 429, rateLimitHits: 4 };
  const at = (date: string, vantage: string, recent: CallOutcome): RefreshSnapshot => ({
    ...snap(date, entry({})), vantage, endpoints: [{ chain: 'base', host: 'a.example', recent, span: null }, { chain: 'base', host: 'b.example', recent: ok, span: null }],
  });
  test('one vantage: nothing to compare', () => {
    expect(vantageComparison([at('2026-11-28', 'home', ok), at('2026-12-07', 'home', limited)]).rows).toEqual([]);
  });
  test('newest run per vantage; only differing checks', () => {
    const { columns, rows } = vantageComparison([at('2026-11-28', 'home', limited), at('2026-12-01', 'home', ok), at('2026-12-07', 'cloud', limited)]);
    expect(columns).toEqual([{ vantage: 'home', date: '2026-12-01' }, { vantage: 'cloud', date: '2026-12-07' }]);
    expect(rows).toEqual([{ chain: 'base', host: 'a.example', measure: 'getLogs, 10 recent blocks', cells: ['OK', 'rate-limit (HTTP 429), 4× 429'] }]);
  });
});

describe('feed rows for the reconcile', () => {
  test('packed (data/feed) and the feed branch layout read the same rows; a missing or pending chain is skipped with a reason', async () => {
    const { feedRows } = await import('../src/chain-volume/refresh.ts');
    const { unpackTree } = await import('../src/feed/pack.ts');
    const packed = await feedRows('data/feed', 'base');
    const tree = mkdtempSync(join(tmpdir(), 'feed-'));
    await unpackTree('data/feed/a', join(tree, 'a'));
    const verify = JSON.parse(readFileSync('data/feed/verify.json', 'utf8'));
    writeFileSync(join(tree, 'verify.json'), JSON.stringify(verify));
    expect(await feedRows(tree, 'base')).toEqual(packed);
    expect('keys' in packed && packed.keys.length).toBe(verify.find((c: any) => c.chain === 'base').agreedAnnouncements);
    writeFileSync(join(tree, 'verify.json'), JSON.stringify(verify.map((c: any) => (c.chain === 'base' ? { ...c, pending: true, agreedTo: null } : c)).filter((c: any) => c.chain !== 'gnosis')));
    expect(await feedRows(tree, 'base')).toEqual({ skip: 'the feeds have no agreed block yet' });
    expect(await feedRows(tree, 'gnosis')).toEqual({ skip: "not in the feed's verify.json" });
    expect(await feedRows(join(tree, 'nowhere'), 'base')).toMatchObject({ skip: expect.stringContaining('no verify.json') });
  });
});

describe('re-ask', () => {
  test('the recorded Base re-ask: one endpoint answered short or empty, and the refresh rechecks it at the window it failed on', async () => {
    const { loadReasks, reaskCounts, reaskSuspects } = await import('../src/chain-volume/refresh-state.ts');
    const reask = loadReasks('data/chain-volume', 'base').at(-1)!;
    // Recomputed from the compact file: its rows and its counts.
    const counts = reaskCounts(reask);
    expect(counts.missers).toEqual(['base.api.pocket.network']);
    const one = counts.hosts.find(h => h.host === counts.missers[0])!;
    expect([one.nearMissed, one.nearAnswered, one.elseMissed, one.elseAnswered]).toEqual([2, 27, 2, 27]);
    expect(counts.hosts.filter(h => h !== one && h.answered > 0).map(h => [h.answered, h.nearMissed + h.elseMissed])).toEqual([[36, 0], [36, 0], [36, 0]]);
    expect(counts.hosts.filter(h => h.answered === 0).map(h => [h.errors, h.kinds])).toEqual([[36, 'rate-limited']]);
    const [suspect, ...rest] = reaskSuspects('data/chain-volume', 'base');
    expect(rest).toEqual([]);
    // The largest window with a miss near the missed blocks (its 10,000-block misses were controls elsewhere).
    expect(suspect).toMatchObject({ host: 'base.api.pocket.network', window: 1000, date: '2026-11-29' });
    expect(suspect!.targets.length).toBe(7);
    const page = readFileSync('docs/chain-volume.md', 'utf8');
    expect(page).toContain('one endpoint answered short or empty in 2 of 27 re-asks near the missed blocks (2 of 27 elsewhere); 3 other hosts, 108 answers, none short or empty; likely cause, not proven; one host not tested (36 of 36 requests rate-limited)');
  });

  test('a compact re-ask keeps the tally of the full one', async () => {
    const { compactReask, reaskCounts } = await import('../src/chain-volume/refresh-state.ts');
    const full = { kind: 'chain-volume-reask' as const, chain: 'base', measuredAt: '', runner: '', vantage: '', userAgent: '', reason: '', targets: [10], controls: [90], answers: [
      ['a', 't1', 'target', 5, 10, 1, 'empty'], ['a', 't2', 'control', 85, 10, 1, 'complete'], ['b', 't3', 'target', 5, 10, 1, 'complete'],
      ['b', 't4', 'control', 85, 10, 1, 'complete'], ['c', 't5', 'target', 5, 10, 1, 'error: rate-limit'], ['b', 't6', 'target', 0, 4, 0, 'complete']] as any };
    const small = compactReask(full);
    expect(small.answers.map(a => a[0])).toEqual(['a', 'a']);
    expect(reaskCounts(small)).toEqual(reaskCounts(full));
  });
});

describe('refresh endpoint sets', () => {
  test('each Base set leads with a working 1,000-block provider and covers a week of Base within the 6,000-request budget', async () => {
    const { refreshSets, probeSpan, loadReasks, providerKey, loadSnapshots } = await import('../src/chain-volume/refresh-state.ts');
    const probe = JSON.parse(readFileSync('data/chain-volume/probe/base.json', 'utf8'));
    const { sets, fixed } = refreshSets('data/chain-volume', 'base', 4);
    expect(fixed).toBe(true);
    // A week of Base at the block rate between the two newest snapshots.
    const [prev, last] = loadSnapshots('data/chain-volume').slice(-2).map(s => s.chains.base!);
    const perSecond = (last!.toBlock! - prev!.toBlock!) / ((Date.parse(last!.throughTime!) - Date.parse(prev!.throughTime!)) / 1000);
    const week = perSecond * 7 * 86400;
    const allErrors = new Set(loadReasks('data/chain-volume', 'base').flatMap(r => [...new Set(r.answers.map(a => a[0]))].filter(h => r.answers.filter(a => a[0] === h).every(a => a[6].startsWith('error')))));
    for (const set of sets) {
      const lead = probe.endpoints.find((e: any) => e.url === set[0]);
      expect(probeSpan(lead)).toBeGreaterThanOrEqual(1000);
      expect(allErrors.has(lead.host)).toBe(false);
      expect(Math.ceil(week / Math.min(probeSpan(lead), 1000))).toBeLessThan(6000);
      expect(set.some(u => new URL(u).host === 'base.api.pocket.network')).toBe(false);
    }
    expect(sets[0].some(a => sets[1].some(b => providerKey(new URL(a).host) === providerKey(new URL(b).host)))).toBe(false);
  });

  test('a legacy <date>.json snapshot is an error, not skipped', async () => {
    const { loadSnapshots } = await import('../src/chain-volume/refresh-state.ts');
    const dir = mkdtempSync(join(tmpdir(), 'legacy-'));
    mkdirSync(join(dir, 'refresh'));
    writeFileSync(join(dir, 'refresh', '2026-11-30.json'), '{}');
    expect(() => loadSnapshots(dir)).toThrow('2026-11-30.json in the old format');
  });

  test('a day of blocks comes from the measured block time, not the chain config', async () => {
    const { dayOfBlocks } = await import('../src/chain-volume/refresh-state.ts');
    const s = (date: string, toBlock: number, throughTime: string, blockSeconds?: number) => snap(date, entry({ toBlock, throughTime, ...(blockSeconds ? { blockSeconds } : {}) }));
    expect(dayOfBlocks([s('2026-12-01', 1_000, '2026-12-01T00:00:00Z'), s('2026-12-02', 433_000, '2026-12-02T00:00:00Z')], 'base', 2)).toBe(432_000);
    expect(dayOfBlocks([s('2026-12-02', 433_000, '2026-12-02T00:00:00Z', 0.2)], 'base', 2)).toBe(432_000);
    expect(dayOfBlocks([], 'base', 2)).toBe(43_200);
  });
});

describe('trimmed snapshots', () => {
  test('an older snapshot without endpoint lines loads and gives the same per-chain state', async () => {
    const { trimSnapshot, loadSnapshots, chainState: state } = await import('../src/chain-volume/refresh-state.ts');
    const full: RefreshSnapshot = { ...snap('2026-12-01', entry({ identities: ['150:0:0xc'], lastTime: '2026-11-30T00:00:00.000Z' })),
      endpoints: [{ chain: 'base', host: 'y.example', recent: 'OK', span: null }] };
    const text = formatSnapshot(full), trimmed = trimSnapshot(text);
    expect(trimmed.split('\n').some(line => line.startsWith('{"endpoint"'))).toBe(false);
    expect(trimmed.trim().split('\n').length).toBe(text.trim().split('\n').length - 1);
    const { keys: _a, ...before } = state(baseline, [parseSnapshot(text)]);
    const { keys: _b, ...after } = state(baseline, [parseSnapshot(trimmed)]);
    expect(after).toEqual(before);
    // The committed snapshots: only the newest keeps endpoint lines.
    const files = readdirSync('data/chain-volume/refresh').filter(f => f.endsWith('.jsonl')).sort();
    files.forEach((f, i) => expect([f, readFileSync(`data/chain-volume/refresh/${f}`, 'utf8').includes('{"endpoint"')]).toEqual([f, i === files.length - 1]));
    expect(loadSnapshots('data/chain-volume').length).toBe(files.length);
  });
});
