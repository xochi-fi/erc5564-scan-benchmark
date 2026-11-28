import { describe, expect, test } from 'bun:test';
import { encodeAbiParameters, encodeEventTopics, pad } from 'viem';
import { providerKey } from '../src/chain-volume/refresh-state.ts';
import { readRecorded } from '../src/sender-lookup/record.ts';
import { REGISTRY_ABI, decodeRegistration, lookupVerdict, summarize, validMetaAddress } from '../src/sender-lookup/registry.ts';

// Generator point G and 2G, compressed: valid curve points.
const G = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const G2 = '02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5';
const meta = `0x${G}${G2}` as const;

function log(registrant: `0x${string}`, schemeId: bigint, value: `0x${string}`, blockNumber: number) {
  const topics = encodeEventTopics({ abi: REGISTRY_ABI, eventName: 'StealthMetaAddressSet', args: { registrant, schemeId } }) as string[];
  return { address: '0x', blockHash: '0x', blockNumber, data: encodeAbiParameters([{ type: 'bytes' }], [value]), logIndex: 0, topics, transactionHash: '0xab', transactionIndex: 0 };
}

describe('sender lookup', () => {
  const alice = pad('0xa11ce', { size: 20 });
  test('decodes a StealthMetaAddressSet log and validates both keys', () => {
    const r = decodeRegistration(log(alice, 1n, meta, 5));
    expect(r).toMatchObject({ registrant: alice, schemeId: '1', metaBytes: 66, validKeys: true });
    expect(validMetaAddress(`0x${G}${'00'.repeat(33)}`)).toBe(false);
  });
  test('counts re-registrations and changed keys against the latest entry', () => {
    const bob = pad('0xb0b', { size: 20 });
    const rows = [log(alice, 1n, meta, 5), log(alice, 1n, `0x${G2}${G}`, 9), log(alice, 2n, '0x01', 10), log(bob, 1n, '0x01', 11)].map(decodeRegistration);
    expect(rows[2]!.validKeys).toBeNull();
    expect(summarize(rows)).toMatchObject({ registrations: 4, registrants: 2, entries: 3, reRegistered: 1, changedKeys: 1, invalidLatest: 1 });
  });
  test('classifies eth_call answers', () => {
    const expected = decodeRegistration(log(alice, 1n, meta, 5)).metaHash;
    const answer = (bytes: `0x${string}`) => encodeAbiParameters([{ type: 'bytes' }], [bytes]);
    expect(lookupVerdict(answer(meta), expected)).toBe('correct');
    expect(lookupVerdict(answer('0x'), expected)).toBe('empty');
    expect(lookupVerdict('0x', expected)).toBe('empty');
    expect(lookupVerdict(answer('0x'), null)).toBe('correct');
    expect(lookupVerdict(answer(`0x${G2}${G}`), expected)).toBe('wrong');
    expect(lookupVerdict(null, expected)).toBe('error');
  });
});

describe('recorded sender-lookup data', () => {
  const { recorded, registrations, endpoints } = readRecorded();
  test('every chain has a confirmed deploy block and rows inside its range, in order', () => {
    for (const [chain, c] of Object.entries(recorded.chains)) {
      expect(new Set(c.confirmedOn.map(providerKey)).size).toBeGreaterThanOrEqual(2);
      expect(c.crossCheckedThrough).toBeGreaterThanOrEqual(c.deployBlock - 1);
      expect(c.crossCheckedThrough).toBeLessThanOrEqual(c.toBlock);
      const rows = registrations.filter(r => r.chain === chain).map(r => r.id.split(':').map(Number) as [number, number]);
      for (const [i, [block, index]] of rows.entries()) {
        expect(block).toBeGreaterThanOrEqual(c.deployBlock);
        expect(block).toBeLessThanOrEqual(c.toBlock);
        if (i > 0) expect(block * 1e6 + index).toBeGreaterThan(rows[i - 1]![0] * 1e6 + rows[i - 1]![1]);
      }
    }
    for (const r of registrations) expect(r.validKeys === null).toBe(r.schemeId !== '1');
  });
  test('endpoint verdicts add up', () => {
    for (const e of endpoints) {
      expect(e.chain in recorded.chains).toBe(true);
      expect(e.correct + e.empty + e.wrong + e.error).toBe(e.calls);
      expect(e.medianMs === null).toBe(e.error === e.calls);
    }
    expect(recorded.ens.resolvesBack).toBeLessThanOrEqual(recorded.ens.named);
  });
});
