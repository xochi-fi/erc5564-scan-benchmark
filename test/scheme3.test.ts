import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { secp256k1 } from '@noble/curves/secp256k1';
import { address, announce, backend, bytes, combine, ENGINES, hex, keygen, offset, scan, validScalar, viewTag } from '../src/scheme3/scheme3.ts';
import { generate, recipient, rowAt } from '../src/scheme3/fixture.ts';

const v = JSON.parse(readFileSync(new URL('../data/scheme3/vectors.json', import.meta.url), 'utf8'));

describe('ERC-8441 vectors', () => {
  test('offset, range check and view tag (section 1)', () => {
    expect(hex(offset(bytes(v.offset[0].ss))!)).toBe(v.offset[0].offset);
    for (const base of v.rangeFail) expect(validScalar(bytes(base))).toBe(false);
    expect(viewTag(bytes(v.viewTag.ss)).toString(16)).toBe(v.viewTag.tag);
  });
  test('keygen, ECDH x-coordinate, combiner, stealth key and address (section 2)', () => {
    expect(hex(keygen(bytes(v.keygen.seed)).meta)).toBe(v.keygen.meta);
    expect(hex(secp256k1.getSharedSecret(bytes(v.ecdh.esk), bytes(v.ecdh.viewingPk), true).subarray(1))).toBe(v.ecdh.ssEc);
    const ikm = bytes(v.combine.ikm);
    const parts = [32, 32, 33, 1088, 33, 1184].reduce<Uint8Array[]>((list, n) => { const at = list.reduce((x, p) => x + p.length, 0); return [...list, ikm.subarray(at, at + n)]; }, []);
    expect(hex(combine(...(parts as [Uint8Array, Uint8Array, Uint8Array, Uint8Array, Uint8Array, Uint8Array])))).toBe(v.combine.ss);
    const h = offset(bytes(v.stealth.ss))!;
    expect(hex(h)).toBe(v.stealth.offset);
    const pk = secp256k1.ProjectivePoint.fromHex(v.stealth.spendingPk).add(secp256k1.ProjectivePoint.fromPrivateKey(h));
    expect(pk.toHex(true)).toBe(v.stealth.stealthPk);
    expect(hex(address(pk.toRawBytes(false)))).toBe(v.stealth.address);
  });
  test('announce matches the wire vector (V3-06 esk, m and ACVP ek; V3-08)', () => {
    const ek = bytes(v.combine.ikm).subarray(-1184);
    const a = announce(new Uint8Array([...bytes(v.keygen.meta).subarray(0, 66), ...ek]), bytes(v.ecdh.esk), bytes(v.combine.m))!;
    expect(hex(a.ephemeralPubKey)).toBe(v.wire.ephemeralPubKey);
    expect(hex(a.metadata)).toBe(v.wire.superseded.metadata.slice(0, 2));
    expect(hex(a.stealthAddress)).toBe(v.stealth.address);
  });
});

describe('scanner', () => {
  const fixture = generate(64, 16), keys = recipient();
  for (const engine of ENGINES) {
    test(`${engine} finds exactly the fixture's matches and skips malformed or superseded announcements`, async () => {
      if (engine === 'native' && typeof Bun !== 'undefined') return;
      const b = await backend(engine, keys);
      const hits = Array.from({ length: 64 }, (_, i) => i).filter(i => scan(b, keys, rowAt(fixture.rows, i)));
      expect(hits).toEqual(fixture.expected);
      const real = rowAt(fixture.rows, 0);
      for (const epk of Object.values(v.badEpk) as string[]) expect(scan(b, keys, { ...real, ephemeralPubKey: bytes(epk) })).toBeNull();
      const old = v.wire.superseded;
      expect(scan(b, keys, { ...real, ephemeralPubKey: bytes(old.ephemeralPubKey), metadata: bytes(old.metadata) })).toBeNull();
    });
  }
  test('native needs node:crypto ML-KEM, which Bun lacks', async () => {
    if (typeof Bun === 'undefined') return;
    await expect(backend('native', keys)).rejects.toThrow('node:crypto ML-KEM');
  });
});
