// Stealth spends: the linkage rules applied to rows from `stealth-gas:usage`, and the aggregate the repository keeps
// instead of the rows. Rows name third-party addresses and transactions; they stay in work/ and are rebuilt from chain data.
import { existsSync, readdirSync, readFileSync } from 'node:fs';

export const ROWS_DIR = new URL('../../work/stealth-gas/', import.meta.url).pathname;

export interface StealthSpend {
  chain: string; kind: 'erc5564' | 'umbra'; s: string; route: string; payer?: string; dest?: string; funder?: string | null; spendFrom?: string;
  destRegistrant: boolean | null; funderRegistrant: boolean | null; head?: number;
}
export type Link = 'registrant' | 'same sender' | 'payer submits' | 'gas funder' | null;
export type Classified = StealthSpend & { link: Link; study: '6.1' | '6.2' | null; clustered: boolean };

/** Rows written by `stealth-gas:usage`, if this checkout has them. */
export function loadRows(dir = ROWS_DIR): StealthSpend[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(f => f.startsWith('usage-') && f.endsWith('.jsonl')).sort()
    .flatMap(f => readFileSync(`${dir}${f}`, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as StealthSpend));
}

/**
 * `link` ties a spend to a known address: Kovács and Seres heuristics 6.1 (destination registered keys) and 6.2 (destination
 * is the payer), the payer submitting the spend, or a gas funder that is the destination, registered, or funds two. `study`
 * keeps the study's own two heuristics alone. `clustered`: heuristic 6.3, a destination shared by two spends.
 */
export function classify(rows: StealthSpend[]): Classified[] {
  const count = (key: (r: StealthSpend) => string | null | undefined) => {
    const m = new Map<string, Set<string>>();
    for (const r of rows) { const k = key(r); if (k?.startsWith('0x')) m.set(`${r.chain}:${r.kind}:${k}`, (m.get(`${r.chain}:${r.kind}:${k}`) ?? new Set()).add(r.s)); }
    return (r: StealthSpend, k: string | null | undefined) => (k ? m.get(`${r.chain}:${r.kind}:${k}`)?.size ?? 0 : 0);
  };
  const byDest = count(r => r.dest), byFunder = count(r => (r.funder !== r.payer ? r.funder : null));
  return rows.map(r => {
    const ownFunder = r.funder?.startsWith('0x') && r.funder !== r.payer ? r.funder : null;
    const link: Link = r.destRegistrant ? 'registrant' : r.dest && r.dest === r.payer ? 'same sender'
      : r.payer && r.spendFrom === r.payer ? 'payer submits'
      : ownFunder && (ownFunder === r.dest || r.funderRegistrant || byFunder(r, ownFunder) > 1) ? 'gas funder' : null;
    const study = r.destRegistrant ? '6.1' : r.dest && r.dest === r.payer ? '6.2' : null;
    return { ...r, link, study, clustered: byDest(r, r.dest) > 1 };
  });
}

/** One aggregate group: spends sharing every field, with payers numbered by cluster size instead of named. */
export interface SpendGroup {
  chain: string; kind: 'erc5564' | 'umbra'; route: string; link: Link; study: '6.1' | '6.2' | null; clustered: boolean;
  /** Payer cluster, 1 the largest; null where no payer is recorded (Umbra). */
  payer: number | null; payerSubmitted: boolean; count: number;
}
export interface SpendSummary { heads: Record<string, number>; groups: SpendGroup[] }

export function summarize(rows: StealthSpend[]): SpendSummary {
  const classified = classify(rows);
  const sizes = new Map<string, number>();
  for (const r of classified) if (r.payer) sizes.set(`${r.kind}:${r.payer}`, (sizes.get(`${r.kind}:${r.payer}`) ?? 0) + 1);
  const rank = new Map([...sizes].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([k], i) => [k, i + 1]));
  const groups = new Map<string, SpendGroup>();
  for (const r of classified) {
    const g: SpendGroup = { chain: r.chain, kind: r.kind, route: r.route, link: r.link, study: r.study, clustered: r.clustered,
      payer: r.payer ? rank.get(`${r.kind}:${r.payer}`)! : null, payerSubmitted: Boolean(r.payer && r.spendFrom === r.payer), count: 0 };
    const key = JSON.stringify({ ...g, count: 0 });
    (groups.get(key) ?? groups.set(key, g).get(key)!).count++;
  }
  const heads: Record<string, number> = {};
  for (const r of rows) if (typeof r.head === 'number') heads[r.chain] = Math.max(heads[r.chain] ?? 0, r.head);
  return { heads, groups: [...groups.values()].sort((a, b) => JSON.stringify(a) < JSON.stringify(b) ? -1 : 1) };
}

/** Address-free spends from the aggregate: one per counted spend, payer as its cluster number. */
export function expand(summary: SpendSummary) {
  return summary.groups.flatMap(g => Array.from({ length: g.count }, () => ({
    chain: g.chain, kind: g.kind, route: g.route, link: g.link, study: g.study, clustered: g.clustered,
    payer: g.payer === null ? undefined : `payer-${g.payer}`, payerSubmitted: g.payerSubmitted,
  })));
}
