import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { cronSlot, emptyState, MAX_REQUESTS, poll, replayNet, track, type Exchange, type PageStore } from '../src/freshness/live.ts';
import type { Row } from '../src/feed/format.ts';

const recorded = JSON.parse(await readFile('test/fixtures/freshness-live/gnosis.json', 'utf8')) as { recordedAt: string; exchanges: Exchange[] };
const memory = (): PageStore => { const m = new Map<string, string>(); return { get: p => m.get(p), put: (p, b) => void m.set(p, b) }; };
const run = (state = emptyState()) => poll({ net: replayNet(recorded.exchanges), state, pages: memory(), chains: ['gnosis'], now: () => new Date(recorded.recordedAt) });

describe('freshness:live on a recorded Gnosis poll', () => {
  test('replays the recorded requests and reports staleness and tail cost', async () => {
    const state = emptyState();
    const line = await run(state) as any;
    expect(line.req).toBe(recorded.exchanges.length);
    expect(line.req).toBeLessThanOrEqual(MAX_REQUESTS);
    expect(line.fail).toBeUndefined();
    const g = line.chains.gnosis;
    expect(g.agreed).toBe(Math.min(g.a[0], g.b[0]));
    expect(line.feed.raw.agreed).toEqual([g.agreed]);
    const head = Math.max(g.heads[0][0], g.heads[1][0]);
    expect(g.behind[0]).toBe(head - g.agreed);
    expect(g.tail.slice(0, 2)).toEqual([g.agreed + 1, g.heads[0][0]]);
    expect(g.cap1000).toBe(Math.ceil((g.heads[0][0] - g.agreed) / 1000));
    expect(line.actions.runs.length).toBeGreaterThan(0);
    expect(state.agreed.gnosis).toBe(g.agreed);
    expect(state.actionsAt).toBe(recorded.recordedAt);
  });

  test('a later poll skips the daily Actions request', async () => {
    const state = emptyState();
    await run(state);
    const line = await run(state) as any;
    expect(line.actions).toBeUndefined();
    expect(line.req).toBe(recorded.exchanges.length - 1);
  });
});

describe('announcement tracking', () => {
  const row = (block: number): Row => ({ block, blockHash: '0x' + 'aa'.repeat(32), txHash: '0x' + 'bb'.repeat(32), logIndex: 3, txIndex: 0,
    topics: ['0x' + '0'.repeat(64), '0x' + '0'.repeat(64), '0x' + '0'.repeat(64)], data: '0x' });
  const tailLog = (block: number) => ({ id: `${block}:0x${'aa'.repeat(32)}:0x${'bb'.repeat(32)}:3`, block });

  test('seen in the tail, then in an agreed page', () => {
    const state = emptyState();
    expect(track(state, 'base', 't0', { from: 101, to: 200, logs: [] }, [], 100)).toEqual([]);
    expect(track(state, 'base', 't1', { from: 101, to: 210, logs: [tailLog(150)] }, [], 100)).toMatchObject([{ k: 'tail', at: 't1' }]);
    expect(track(state, 'base', 't2', { from: 101, to: 220, logs: [tailLog(150)] }, [], 100)).toEqual([]);
    expect(track(state, 'base', 't3', { from: 161, to: 230, logs: [] }, [row(150)], 160)).toMatchObject([{ k: 'feed', at: 't3', tailAt: 't1' }]);
    expect(state.agreed.base).toBe(160);
  });

  test('a feed row never seen in the tail, and a tail log that disappears', () => {
    const state = emptyState();
    track(state, 'base', 't0', null, [row(90)], 100);
    expect(track(state, 'base', 't1', null, [row(90), row(120)], 130)).toMatchObject([{ k: 'feedOnly', at: 't1' }]);
    track(state, 'base', 't2', { from: 131, to: 200, logs: [tailLog(150)] }, null, null);
    expect(track(state, 'base', 't3', { from: 131, to: 210, logs: [] }, null, null)).toMatchObject([{ k: 'dropped', at: 't3' }]);
  });

  test('cron slot of a delayed scheduled run', () => {
    expect(new Date(cronSlot('2026-11-29T20:30:29Z')).toISOString()).toBe('2026-11-29T18:17:00.000Z');
    expect(new Date(cronSlot('2026-11-29T06:10:00Z')).toISOString()).toBe('2026-11-29T00:17:00.000Z');
  });
});

test('the freshness page and METHODS give the same live-week dates', async () => {
  const { renderTables } = await import('../src/figures/tables.ts');
  const page = renderTables().get('docs/freshness.md')!;
  const row = (await readFile('METHODS.md', 'utf8')).split('\n').find(l => l.startsWith('| Live freshness |'))!;
  expect(page).toContain('live week against the published feed runs from 2026-11-29 to 2026-12-06');
  expect(row).toContain('from 2026-11-29T21:47Z to 2026-12-06T22:00Z');
});
