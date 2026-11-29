import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { classify, expand, summarize, type StealthSpend } from '../src/stealth-gas/spends.ts';
import { stealthSpends } from '../src/figures/data.ts';

// Synthetic rows with placeholder addresses: the row-level rules are tested here, never on recorded third-party rows.
const rows = readFileSync('test/fixtures/stealth-gas/usage-fixture.jsonl', 'utf8').trim().split('\n').map(l => JSON.parse(l) as StealthSpend);

describe('stealth spends', () => {
  test('each linkage rule, in precedence order', () => {
    const c = classify(rows);
    expect(c.map(r => r.link)).toEqual(['registrant', 'same sender', 'payer submits', 'gas funder', 'gas funder', null, null, null, null]);
    expect(c.map(r => r.study)).toEqual(['6.1', '6.2', null, null, null, null, null, null, null]);
    expect(c.filter(r => r.clustered).map(r => r.s)).toEqual([rows[5]!.s, rows[6]!.s]);
  });

  test('the aggregate keeps counts and cluster sizes, drops every address, and expands back to the same counts', () => {
    const summary = summarize(rows);
    expect(JSON.stringify(summary)).not.toMatch(/0x[0-9a-f]{40}/);
    expect(summary.heads).toEqual({ base: 12, ethereum: 5 });
    const back = expand(summary), c = classify(rows);
    expect(back.length).toBe(rows.length);
    for (const k of ['link', 'study', 'route', 'clustered'] as const) expect(back.map(r => String(r[k])).sort()).toEqual(c.map(r => String(r[k])).sort());
    // The payer with three spends is cluster 1; Umbra has none.
    expect(back.filter(r => r.payer === 'payer-1').length).toBe(3);
    expect(back.filter(r => r.kind === 'umbra').every(r => r.payer === undefined)).toBe(true);
    expect(back.filter(r => r.payerSubmitted).length).toBe(1);
  });

  test('the committed aggregate has no addresses and its groups are well formed', () => {
    const text = readFileSync('data/stealth-gas/usage-summary.json', 'utf8');
    expect(text).not.toMatch(/0x[0-9a-fA-F]{40}/);
    const spends = stealthSpends();
    expect(spends.length).toBeGreaterThan(0);
    for (const r of spends) {
      expect([null, 'registrant', 'same sender', 'payer submits', 'gas funder']).toContain(r.link);
      if (r.study === '6.1') expect(r.link).toBe('registrant');
      if (r.kind === 'umbra') expect(r.payer).toBeUndefined();
    }
  });
});
