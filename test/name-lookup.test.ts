import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { renderTables } from '../src/figures/tables.ts';
import { namehash, pad, toHex } from 'viem';
import { sinceBaseline } from '../src/name-lookup/census.ts';
import { MIRRORED } from '../src/name-lookup/lookup.ts';
import { avatarClause, keylessCost } from '../src/figures/tables.ts';
import { DATA_KEYS, byMonth, conventionOf, dnsEncode, normalisation, parseEnsip30, parseStealthText, sharedLabels } from '../src/name-lookup/names.ts';
import { MODES, readNameLookup } from '../src/name-lookup/record.ts';

const keys = `${'02'}${'ab'.repeat(32)}${'03'}${'cd'.repeat(32)}`;

describe('name lookup', () => {
  test('parses the st: text form and the ENSIP-30 data form', () => {
    expect(parseStealthText(`st:eth:0x${keys}`)).toBe(`0x${keys}`);
    expect(parseStealthText(`st:sep:0x${keys.toUpperCase()}`)).toBe(`0x${keys}`);
    expect(parseStealthText(`st:eth:0x${keys.slice(2)}`)).toBeNull();
    expect(parseEnsip30(`0x01${keys}`)).toBe(`0x${keys}`);
    expect(parseEnsip30(`0x${keys}`)).toBeNull();
    expect(conventionOf(DATA_KEYS[0]!)).toBe('ensip-30');
    expect(DATA_KEYS[0]).toBe('stealth-meta-address[1][60]');
  });
  test('DNS-encodes names for the Universal Resolver', () => {
    expect(dnsEncode('gns.gwei')).toBe('0x03676e73046777656900');
    expect(namehash('gns.gwei')).toMatch(/^0x[0-9a-f]{64}$/);
  });
  test('ENSIP-15 pass, shared labels and expiry months', () => {
    expect(normalisation(['abc', 'ABC', 'a b', 'ok-1'])).toEqual({ labels: 4, rejected: 1, changed: 1 });
    expect(sharedLabels([{ label: 'a', registrant: '0x1' }, { label: 'b', registrant: '0x1' }], [{ label: 'a', registrant: '0x2' }, { label: 'c', registrant: '0x1' }])).toEqual({ shared: ['a'], differentFirst: 1 });
    expect(byMonth([Date.UTC(2027, 1, 1) / 1000, Date.UTC(2027, 1, 20) / 1000, Date.UTC(2027, 5, 1) / 1000])).toEqual({ '2027-02': 2, '2027-06': 1 });
  });
  test('counts names that change hands after the baseline block while the previous holder keeps its keys', () => {
    const a = pad('0xa', { size: 20 }), b = pad('0xb', { size: 20 }), zero = pad('0x0', { size: 20 });
    const topic = (v: string) => pad(v as `0x${string}`, { size: 32 });
    const transfer = (block: number, from: string, to: string, id: number) => ({ blockNumber: block, logIndex: 0, topics: ['0x', topic(from), topic(to), toHex(id, { size: 32 })] }) as never;
    const renew = (block: number, id: number) => ({ blockNumber: block, logIndex: 0, topics: ['0x', toHex(id, { size: 32 })] }) as never;
    const c = pad('0xc', { size: 20 });
    // Token 4 lapses and is registered again by c: burn, then mint.
    const transfers = [transfer(1, zero, a, 1), transfer(5, a, b, 1), transfer(3, a, b, 2), transfer(1, zero, b, 3), transfer(6, b, a, 3), transfer(7, a, b, 9), transfer(1, zero, a, 4), transfer(8, a, zero, 4), transfer(9, zero, c, 4), transfer(2, zero, b, 5), transfer(8, b, zero, 5), transfer(9, zero, b, 5)];
    expect(sinceBaseline(transfers, [renew(2, 1), renew(8, 1), renew(9, 3)], 4, new Set(['1', '2', '3', '4', '5']), new Set([a]))).toEqual({ ownerChanged: 3, handedOverWithKeys: 2, renewed: 2 });
  });
});

describe('recorded name-lookup data', () => {
  const { census, meta, lookup } = readNameLookup();
  test('census counts are consistent and the history starts at the baseline block', () => {
    for (const key of ['wns', 'gns']) {
      const s = census.systems[key]!;
      expect(Object.values(s.expiry).reduce((a, b) => a + b, 0)).toBe(s.names!);
      expect(s.normalisation!.labels).toBe(s.names!);
      for (const h of census.history) expect(h.systems[key]!.handedOverWithKeys).toBeLessThanOrEqual(h.systems[key]!.ownerChanged);
    }
    expect(census.collisions.differentFirst).toBeLessThanOrEqual(census.collisions.shared);
    expect(census.systems.ens!.registrantsNamed[1]).toBe(census.registrants.mainnet + census.registrants.sepoliaOnly);
    expect(census.records.every(r => r.count > 0)).toBe(true);
    expect(census.collisions.threeDiffer).toBeLessThanOrEqual(census.collisions.threeWay);
    expect(new Set(census.history.map(h => h.since)).size).toBe(1);
    expect(census.history.at(-1)!.toBlock).toBe(census.toBlock);
    // Aggregates only: the one address kind kept is a resolver contract.
    expect(JSON.stringify({ ...census, failures: { ...census.failures, offchain: [] } })).not.toMatch(/0x[0-9a-fA-F]{40}/);
  });
  test('lookup verdicts add up and every target and mode is present', () => {
    for (const r of lookup) expect(r.correct + r.empty + r.wrong + r.stale + r.error).toBe(r.samples);
    for (const t of meta.targets) for (const mode of MODES) expect(lookup.some(r => r.set === 'example' && r.system === t.system && r.mode === mode)).toBe(true);
    const examples = lookup.filter(r => r.set === 'example');
    expect(examples.filter(r => r.host !== 'sdk-endpoints').every(r => r.samples === meta.samples)).toBe(true);
    expect(examples.filter(r => r.host === 'sdk-endpoints').every(r => r.samples === meta.sdkSamples)).toBe(true);
    for (const [file, blob] of Object.entries(MIRRORED)) expect(meta.sdk.pin.blobs[file]).toBe(blob);
    expect(meta.sdk.pin.compromisedKeys).toBeGreaterThan(0);
    // Found names: the selection record adds up, and the probed rows are split by group like the SDK-endpoint rows.
    const sel = meta.selection;
    expect(Object.values(sel.candidates).reduce((n, c) => n + c.entry, 0)).toBeGreaterThan(0);
    expect(sel.capped).toBe(sel.total > 24);
    expect(sel.digest).toMatch(/^0x[0-9a-f]{64}$/);
    const groups = new Set(lookup.filter(r => r.set === 'positive').map(r => r.system));
    for (const g of groups) expect(lookup.some(r => r.set === 'positive' && r.system === g && r.host !== 'sdk-endpoints')).toBe(true);
    const ethNames = lookup.filter(r => r.host === 'sdk-endpoints' && r.set === 'positive' && r.mode === 'sdk' && ['ethereum', 'record only'].includes(r.system)).reduce((n, r) => n + r.samples / meta.positiveSamples, 0);
    expect(ethNames).toBe(sel.withEthereumExpectation);
    for (const r of lookup.filter(r => r.mode === 'batched-5' && r.error === 0)) expect([r.requests, r.roundTrips]).toEqual([6, 2]);
  });
});

describe('name-lookup page against the raw files', () => {
  const { meta } = readNameLookup();
  const page = renderTables().get('docs/name-lookup.md')!;
  const rows = readFileSync('data/name-lookup/lookup.csv', 'utf8').trim().split('\n').slice(1).map(l => l.split(','));
  test('the avatar clause follows the recorded count', () => {
    expect(avatarClause(0)).toBe('No tested name has an avatar record.');
    expect(avatarClause(1)).toBe('1 found name has an avatar record; its host was read, not contacted.');
    expect(page).toContain(avatarClause(meta.sdk.avatarHosts));
  });
  test('the answer block recomputes from lookup.csv', () => {
    const med = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2; };
    const of = (mode: string) => rows.filter(r => r[0] === 'sdk-endpoints' && r[1] === 'example' && r[3] === mode);
    const ms = (mode: string) => Math.round(med(of(mode).map(r => Number(r[12])))).toLocaleString('en-US');
    const found = rows.filter(r => r[0] === 'sdk-endpoints' && r[1] === 'positive' && r[3] === 'sdk');
    const answer = page.slice(page.indexOf('<!-- generated:name-lookup-answer -->'), page.indexOf('<!-- /generated:name-lookup-answer -->'));
    expect(answer).toContain(`about ${ms('sdk')} ms`);
    expect(answer).toContain(`about ${ms('batched-5')} ms`);
    expect(answer).toContain(`${found.reduce((n, r) => n + Number(r[5]), 0)} of ${found.reduce((n, r) => n + Number(r[4]), 0)} replayed lookups`);
    expect(keylessCost().five.requests).toBe(Number(of('batched-5')[0]![10]));
  });
});
