// ERC-8441 schemeId 3 (draft at ethereum/ERCs b7d20ab3): keys, sender and scanner, with swappable ECDH and ML-KEM backends.
import { createRequire } from 'node:module';
import { secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha2';
import { keccak_256, sha3_256 } from '@noble/hashes/sha3';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import * as tiny from 'tiny-secp256k1';

export const DRAFT = 'ethereum/ERCs@b7d20ab3bded22f22b838d1720e8f373a2ce690e';
/** Meta-address: spending_pk, viewing_pk, ML-KEM-768 ek. Announcement: epk || ct, and a 1-byte view tag. */
export const META_BYTES = 33 + 33 + 1184, EPK_BYTES = 33 + 1088;
const text = (s: string) => new TextEncoder().encode(s);
const DS_HYBRID = text('pq-stealth/hybrid-payment/v1');
const DS_OFFSET = text('pq-stealth/offset/v1');
const DS_TAG = text('pq-stealth/view-tag/v1');
const N = secp256k1.CURVE.n;
const Point = secp256k1.ProjectivePoint;

export const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};
export const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
export const bytes = (h: string) => new Uint8Array(Buffer.from(h.replace(/^0x/, ''), 'hex'));
const big = (b: Uint8Array) => BigInt(`0x${hex(b) || '0'}`);

/** The range check: 0 < b < n, never reduced. */
export const validScalar = (b: Uint8Array) => b.length === 32 && big(b) > 0n && big(b) < N;

/** H(ss): SHA256(DS_offset || ss) as a scalar, or null when out of range (never reduced). */
export function offset(ss: Uint8Array): Uint8Array | null {
  const base = sha256(concat(DS_OFFSET, ss));
  return validScalar(base) ? base : null;
}
export const viewTag = (ss: Uint8Array) => sha256(concat(DS_TAG, ss))[0]!;
export const combine = (ssEc: Uint8Array, ssPq: Uint8Array, epk: Uint8Array, ct: Uint8Array, viewingPk: Uint8Array, ek: Uint8Array) =>
  sha3_256(concat(DS_HYBRID, ssEc, ssPq, epk, ct, viewingPk, ek));
export const address = (uncompressed: Uint8Array) => keccak_256(uncompressed.subarray(1)).subarray(12);

export interface Keys { meta: Uint8Array; spendingPk: Uint8Array; viewingPk: Uint8Array; ek: Uint8Array; viewing: Uint8Array; kemSeed: Uint8Array; dk: Uint8Array }

/** Section 2.1: a 128-byte seed to the meta-address and tracking key. */
export function keygen(seed: Uint8Array): Keys {
  if (seed.length !== 128) throw new Error('keygen seed must be 128 bytes');
  const spending = seed.subarray(0, 32), viewing = seed.subarray(32, 64), kemSeed = seed.subarray(64);
  if (!validScalar(spending) || !validScalar(viewing)) throw new Error('spending and viewing seeds must be valid scalars');
  for (const other of [viewing, kemSeed.subarray(0, 32), kemSeed.subarray(32)]) if (hex(other) === hex(spending)) throw new Error('spending seed reused');
  const { publicKey: ek, secretKey: dk } = ml_kem768.keygen(kemSeed);
  const spendingPk = secp256k1.getPublicKey(spending, true), viewingPk = secp256k1.getPublicKey(viewing, true);
  return { meta: concat(spendingPk, viewingPk, ek), spendingPk, viewingPk, ek, viewing: viewing.slice(), kemSeed: kemSeed.slice(), dk };
}

export interface Announcement { ephemeralPubKey: Uint8Array; metadata: Uint8Array; stealthAddress: Uint8Array }

/** Section 2.4 with fixed randomness (esk, m), as the test vectors do; null when H(ss) fails. */
export function announce(meta: Uint8Array, esk: Uint8Array, m: Uint8Array): Announcement | null {
  if (meta.length !== META_BYTES) throw new Error(`meta-address must be ${META_BYTES} bytes`);
  const spendingPk = meta.subarray(0, 33), viewingPk = meta.subarray(33, 66), ek = meta.subarray(66);
  const epk = secp256k1.getPublicKey(esk, true);
  const ssEc = secp256k1.getSharedSecret(esk, viewingPk, true).subarray(1);
  const { cipherText: ct, sharedSecret: ssPq } = ml_kem768.encapsulate(ek, m);
  const ss = combine(ssEc, ssPq, epk, ct, viewingPk, ek);
  const h = offset(ss);
  if (h === null) return null;
  const stealth = Point.fromHex(spendingPk).add(Point.fromPrivateKey(h)).toRawBytes(false);
  return { ephemeralPubKey: concat(epk, ct), metadata: Uint8Array.of(viewTag(ss)), stealthAddress: address(stealth) };
}

/** A scanner backend: compressed ECDH point, decapsulation, and spending_pk + offset·G uncompressed. */
export interface Backend { ecdh(point: Uint8Array, scalar: Uint8Array): Uint8Array | null; decaps(ct: Uint8Array): Uint8Array; addScalar(point: Uint8Array, scalar: Uint8Array): Uint8Array }

export const ENGINES = ['js', 'wasm', 'native'] as const;
export type Engine = typeof ENGINES[number];

/** js: @noble/curves + @noble/post-quantum; wasm: tiny-secp256k1 + liboqs; native: secp256k1 N-API + node:crypto (OpenSSL). */
export async function backend(engine: Engine, keys: Keys): Promise<Backend> {
  if (engine === 'js') {
    return {
      ecdh: (p, k) => { try { return secp256k1.getSharedSecret(k, p, true); } catch { return null; } },
      decaps: ct => ml_kem768.decapsulate(ct, keys.dk),
      addScalar: (p, k) => Point.fromHex(p).add(Point.fromPrivateKey(k)).toRawBytes(false),
    };
  }
  if (engine === 'wasm') {
    const { createMLKEM768 } = await import('@oqs/liboqs-js');
    const kem = await createMLKEM768();
    return {
      ecdh: (p, k) => { try { return tiny.pointMultiply(p, k, true); } catch { return null; } },
      decaps: ct => kem.decapsulate(ct, keys.dk),
      addScalar: (p, k) => tiny.pointAddScalar(p, k, false)!,
    };
  }
  const crypto = await import('node:crypto');
  if (typeof crypto.decapsulate !== 'function') throw new Error('native needs node:crypto ML-KEM (Node 24.7 or later)');
  const dk = crypto.createPrivateKey({ key: Buffer.from(keys.kemSeed), format: 'raw-seed', asymmetricKeyType: 'ml-kem-768' } as never);
  const addon = createRequire(import.meta.url)('secp256k1/bindings') as {
    publicKeyTweakMul(p: Uint8Array, k: Uint8Array, c: boolean): Uint8Array; publicKeyTweakAdd(p: Uint8Array, k: Uint8Array, c: boolean): Uint8Array;
  };
  return {
    ecdh: (p, k) => { try { return addon.publicKeyTweakMul(p, k, true); } catch { return null; } },
    decaps: ct => new Uint8Array(crypto.decapsulate(dk, ct)),
    addScalar: (p, k) => addon.publicKeyTweakAdd(p, k, false),
  };
}

/** Section 2.5. Returns ss on a match; null on a skip, malformed input included. */
export function scan(b: Backend, keys: Keys, a: Announcement): Uint8Array | null {
  if (a.ephemeralPubKey.length !== EPK_BYTES || a.metadata.length === 0) return null;
  const epk = a.ephemeralPubKey.subarray(0, 33), ct = a.ephemeralPubKey.subarray(33);
  if (epk[0] !== 2 && epk[0] !== 3) return null;
  const shared = b.ecdh(epk, keys.viewing);
  if (shared === null) return null;
  const ssEc = shared.subarray(1);
  const ss = combine(ssEc, b.decaps(ct), epk, ct, keys.viewingPk, keys.ek);
  if (viewTag(ss) !== a.metadata[0]) return null;
  const h = offset(ss);
  if (h === null) return null;
  const derived = address(b.addScalar(keys.spendingPk, h));
  return derived.every((x, i) => x === a.stealthAddress[i]) ? ss : null;
}

