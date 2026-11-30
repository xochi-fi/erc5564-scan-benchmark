// Seeded schemeId 3 fixture in the scan-cost zero/sparse layout. Rows: ephemeralPubKey(1121) || view tag(1) || stealthAddress(20).
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sha256 } from '@noble/hashes/sha2';
import { announce, concat, keygen, type Announcement, type Keys } from './scheme3.ts';

export const SEED = 'erc8441-scheme3-v1';
export const ROW = 1121 + 1 + 20;
const DECOYS = 8;
/** Digests of rows.bin for the pinned fixtures; a regenerated fixture must match. */
export const PINNED: Record<string, string> = {
  '10000-zero': 'b919cb47e3a71915b3bc0c48f91e30937111fa4d78eb399c78a9b3af66184be0',
  '10000-sparse': 'e2ee815bcb7b71dcfde51a0a1f31788472407ba9aee53c90195c80ce57465b2c',
};

const derive = (...parts: (string | number)[]) => sha256(new TextEncoder().encode(parts.join('/')));
/** 128-byte keygen seed; spending, viewing and KEM parts drawn independently. */
export const keySeed = (seed: string, who: string) => concat(derive(seed, who, 'spending'), derive(seed, who, 'viewing'), derive(seed, who, 'd'), derive(seed, who, 'z'));
export const recipient = (seed = SEED) => keygen(keySeed(seed, 'recipient'));

export function generate(count: number, matchEvery: number, seed = SEED) {
  const target = recipient(seed);
  const decoys = Array.from({ length: DECOYS }, (_, i) => keygen(keySeed(seed, `decoy-${i}`)));
  const rows = new Uint8Array(count * ROW);
  const expected: number[] = [];
  for (let i = 0; i < count; i++) {
    const mine = matchEvery > 0 && i % matchEvery === 0;
    const to: Keys = mine ? target : decoys[i % DECOYS]!;
    let a: Announcement | null = null;
    for (let retry = 0; a === null; retry++) a = announce(to.meta, derive(seed, i, retry, 'esk'), derive(seed, i, retry, 'm'));
    rows.set(concat(a.ephemeralPubKey, a.metadata, a.stealthAddress), i * ROW);
    if (mine) expected.push(i);
  }
  return { rows, expected, sha256: createHash('sha256').update(rows).digest('hex') };
}

export const rowAt = (rows: Uint8Array, i: number): Announcement => ({
  ephemeralPubKey: rows.subarray(i * ROW, i * ROW + 1121), metadata: rows.subarray(i * ROW + 1121, i * ROW + 1122), stealthAddress: rows.subarray(i * ROW + 1122, (i + 1) * ROW),
});

/** Loads <dir>/<count>-<case>/ or writes it; refuses a fixture whose digest differs from PINNED. */
export async function prepare(dir: string, count: number, fixtureCase: 'zero' | 'sparse') {
  const name = `${count}-${fixtureCase}`, path = join(dir, name);
  let rows: Uint8Array, manifest: { sha256: string; expected: number[] };
  try {
    rows = new Uint8Array(await readFile(join(path, 'rows.bin')));
    manifest = JSON.parse(await readFile(join(path, 'manifest.json'), 'utf8'));
  } catch {
    const g = generate(count, fixtureCase === 'zero' ? 0 : 1000);
    await mkdir(path, { recursive: true });
    await writeFile(join(path, 'rows.bin'), g.rows);
    await writeFile(join(path, 'manifest.json'), JSON.stringify({ seed: SEED, count, case: fixtureCase, sha256: g.sha256, expected: g.expected }));
    rows = g.rows; manifest = g;
  }
  const digest = createHash('sha256').update(rows).digest('hex');
  if (digest !== manifest.sha256 || (PINNED[name] !== undefined && digest !== PINNED[name])) throw new Error(`${name}: digest ${digest} differs from its pin`);
  return { name, rows, expected: manifest.expected, sha256: digest };
}
