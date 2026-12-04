import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ageFeeds, escapeCommand, readRecord, STALL_RUNS } from '../src/feed/age.ts';

const v = (chain: string, agreedTo: number | null) => ({ chain, agreedTo, pending: agreedTo === null });
const at = (h: number) => `2026-11-29T${String(h).padStart(2, '0')}:00:00Z`;

describe('feed age', () => {
  test('without a previous record nothing is dated; an increase dates the chain; no increase for STALL_RUNS runs is an error', () => {
    const first = ageFeeds(at(0), [v('base', 10), v('sepolia', 5)], null, []);
    expect(first.aged.map(c => [c.advancedAt, c.unchangedRuns])).toEqual([[null, 0], [null, 0]]);
    expect(first.alerts).toEqual([]);
    let previous = first.aged;
    let alerts: { level: string; text: string }[] = [];
    for (let run = 1; run <= STALL_RUNS; run++) {
      const next = ageFeeds(at(run * 6), [v('base', 10 + run), v('sepolia', 5)], previous, []);
      previous = next.aged;
      alerts = next.alerts;
    }
    const [base, sepolia] = previous;
    expect([base!.unchangedRuns, base!.advancedAt]).toEqual([0, at(STALL_RUNS * 6)]);
    expect([sepolia!.unchangedRuns, sepolia!.advancedAt]).toEqual([STALL_RUNS, null]);
    expect(alerts).toEqual([{ level: 'error', text: `sepolia: agreed block 5 has not increased for ${STALL_RUNS} runs` }]);
  });

  test('a builder that keeps stopping on a chain is an error by its second run, even when the agreed block moves', () => {
    const stop = { feed: 'b', chains: [{ chain: 'sepolia', stop: 'Error: 0xrpc: no answer' }] };
    const one = ageFeeds(at(0), [v('sepolia', 5)], null, [stop]);
    expect(one.alerts).toEqual([{ level: 'warning', text: 'sepolia: feed b stopped (1 run in a row): Error: 0xrpc: no answer' }]);
    const two = ageFeeds(at(6), [v('sepolia', 66)], one.aged, [stop]);
    expect(two.alerts).toEqual([{ level: 'error', text: 'sepolia: feed b stopped (2 runs in a row): Error: 0xrpc: no answer' }]);
    expect(two.aged[0]!.advancedAt).toBe(at(6));
  });

  test('a fall of the agreed block warns and does not count as an advance', () => {
    const one = ageFeeds(at(0), [v('base', 10)], null, []);
    const two = ageFeeds(at(6), [v('base', 8)], [{ ...one.aged[0]!, advancedAt: at(0) }], []);
    expect(two.aged[0]!.advancedAt).toBe(at(0));
    expect(two.alerts.map(a => a.text)).toEqual(['base: agreed block fell from 10 to 8', `base: agreed block 8 has not increased for 1 run, last on ${at(0)}`]);
  });

  test('records without age fields, empty or broken files, and provider text with newlines', () => {
    const dir = mkdtempSync(join(tmpdir(), 'age-'));
    writeFileSync(join(dir, 'empty.json'), '');
    writeFileSync(join(dir, 'broken.json'), '{"a":');
    expect([readRecord(join(dir, 'empty.json')), readRecord(join(dir, 'broken.json')), readRecord(join(dir, 'missing.json'))]).toEqual([null, null, null]);
    const old = ageFeeds(at(6), [v('base', 12)], [v('base', 10)], []);
    expect(old.aged[0]).toMatchObject({ advancedAt: at(6), unchangedRuns: 0 });
    expect(escapeCommand('50% down\r\n::error::x')).toBe('50%25 down%0D%0A::error::x');
  });
});
