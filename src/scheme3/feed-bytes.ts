// Bytes per announcement in the erc5564-feed/1 page format: real Sepolia rows from feed A, and synthetic schemeId 3 rows.
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { encodeAbiParameters, toHex } from 'viem';
import { readFileSync } from 'node:fs';
import { decodePage, EMPTY_PAGE, encodePage, manifestSchema, pagePath, sha256, type Row } from '../feed/format.ts';
import { generate, rowAt } from './fixture.ts';

const per = (rows: Row[]) => {
  const body = encodePage(rows, rows[0]!.block, rows.at(-1)!.block);
  return { rows: rows.length, raw: body.length / rows.length, gzip: gzipSync(body, { level: 9 }).length / rows.length };
};
const lengths = (data: string) => {
  const d = data.slice(2), word = (i: number) => Number(BigInt(`0x${d.slice(i * 64, i * 64 + 64)}`));
  return [word(word(0) / 32), word(word(1) / 32)] as const;
};

/** Rows of one chain's packed feed with schemeId, ephemeralPubKey and metadata lengths. */
export function feedRows(chain: number) {
  const [first, ...bodies] = readFileSync(`${import.meta.dirname}/../../data/feed/a/${chain}.jsonl`, 'utf8').trim().split('\n');
  const manifest = manifestSchema.parse(JSON.parse(first!));
  const pages = new Map([[pagePath({ sha256: sha256(EMPTY_PAGE) }), EMPTY_PAGE], ...bodies.map(b => [pagePath({ sha256: sha256(b) }), b] as [string, string])]);
  return manifest.pages.filter(p => p.count > 0).flatMap(p => decodePage(pages.get(pagePath(p))!, p.from, p.to))
    .map(row => ({ row, scheme: BigInt(row.topics[0]), lengths: lengths(row.data) }));
}

/** Seeded schemeId 3 announcements as feed rows: random hashes, one per transaction, current wire layout. */
export function syntheticRows(count = 64): Row[] {
  const { rows } = generate(count, 0);
  const h = (...p: (string | number)[]) => `0x${createHash('sha256').update(p.join('/')).digest('hex')}`;
  return Array.from({ length: count }, (_, i) => {
    const a = rowAt(rows, i);
    return {
      block: 1_000_000 + i, blockHash: h('block', i), txHash: h('tx', i), logIndex: 0, txIndex: 0,
      topics: [toHex(3n, { size: 32 }), `0x${'0'.repeat(24)}${Buffer.from(a.stealthAddress).toString('hex')}`, h('caller', i % 16).replace(/^0x.{24}/, `0x${'0'.repeat(24)}`)],
      data: encodeAbiParameters([{ type: 'bytes' }, { type: 'bytes' }], [toHex(a.ephemeralPubKey), toHex(a.metadata)]),
    } as Row;
  });
}

let cached: ReturnType<typeof measure> | undefined;
/** Memoized: the tables render several times per test run. */
export const feedBytes = () => (cached ??= measure());
function measure() {
  const sepolia = feedRows(11155111);
  const real = sepolia.filter(r => r.scheme === 3n && r.lengths[0] + r.lengths[1] === 1122).map(r => r.row);
  const scheme1 = feedRows(1).filter(r => r.scheme === 1n).map(r => r.row);
  return { real: per(real), realLayout: sepolia.find(r => r.scheme === 3n && r.lengths[0] + r.lengths[1] === 1122)!.lengths, synthetic: per(syntheticRows()), scheme1: per(scheme1) };
}

if (import.meta.main) console.log(JSON.stringify(feedBytes(), null, 1));
