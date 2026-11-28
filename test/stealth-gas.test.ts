import { describe, expect, test } from 'bun:test';
import { encodeAbiParameters, keccak256 } from 'viem';
import { FAKE_PAYMASTER_CODE, mapSlot, STEALTH } from '../src/stealth-gas/run.ts';
import { stealthGas, stealthSpends } from '../src/figures/data.ts';

describe('stealth gas', () => {
  test('fake paymaster returns (bytes "", uint256 0) as 96 bytes', () => {
    // PUSH1 0x40 PUSH1 0 MSTORE PUSH1 0x60 PUSH1 0 RETURN
    expect(FAKE_PAYMASTER_CODE).toBe('0x604060005260606000f3');
  });
  test('mapping slot is keccak(key, slot)', () => {
    expect(mapSlot(STEALTH, 9n)).toBe(keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [STEALTH, 9n])));
  });
  test('every option costs more than paying the transfer directly, and a first 7702 spend carries the authorization', () => {
    for (const c of stealthGas()) {
      for (const option of ['umbra', 'permit', 'aaSponsored'] as const) expect(c.extra[option]!.gas).toBeGreaterThan(0);
      // Circle's real paymaster (no Gnosis deployment) costs more than the stub.
      if (c.extra.aaCircle) expect(c.extra.aaCircle.gas).toBeGreaterThan(c.extra.aaSponsored!.gas);
      // EIP-7702: 25,000 per authorization of an empty account, less the 2,500 saved by the authority being warm.
      if (c.chain !== 'sepolia') expect(c.extra.aaSponsored!.gas - c.extra.aaSponsoredLater!.gas).toBe(22_500);
    }
  });
  test('recorded spends parse and every link names a heuristic', () => {
    const rows = stealthSpends();
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect([null, 'registrant', 'same sender', 'payer submits', 'gas funder']).toContain(r.link);
  });
});

describe('umbra history', () => {
  test('summaries are consistent and their re-checks agree', () => {
    for (const chain of ['ethereum', 'base', 'arbitrum', 'optimism', 'gnosis', 'polygon']) {
      const s = JSON.parse(require('node:fs').readFileSync(`data/stealth-gas/umbra-history-${chain}.json`, 'utf8'));
      expect(s.linked).toBeLessThanOrEqual(s.withdrawals);
      expect(s.historyShare).toBeGreaterThan(0);
      expect(s.verified.mismatched).toBe(0);
    }
  });
});
