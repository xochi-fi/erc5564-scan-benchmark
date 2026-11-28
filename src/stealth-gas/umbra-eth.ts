// `bun run stealth-gas:umbra-eth [chain…]`: Kovács and Seres heuristic 6.1 for Umbra's ETH payments, which leave no
// withdrawal log. For each paid stealth address, newest first, find its first outgoing transaction; linked when its
// recipient is registered in Umbra's StealthKeyRegistry. Ethereum checks the nonce on RPC and asks Routescan for spent
// addresses; other chains bisect the nonce on archive RPC. Ethereum and Gnosis in full, other chains a seeded random sample. Resumable via work/umbra-history/<chain>-eth-resolve.json.
// Writes data/stealth-gas/umbra-eth-<chain>.json.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { keccak256, toHex } from 'viem';
import { PoliteHttp } from '../chain-volume/http.ts';
import { SPAM_CHAINS } from '../spam-cost/run.ts';
import { LOGS, registrants, rpc, scan, UMBRA_DEPLOY } from './umbra-history.ts';

const ROOT = new URL('../../', import.meta.url).pathname;
const http = new PoliteHttp({ minIntervalMs: 275 });
const MAX_REQUESTS = 6_000; // per chain, RPC bisection
// First block with state on keyless archive RPC: Arbitrum Nitro, OP Bedrock. Spends before it stay unresolved.
const STATE_FROM: Record<string, number> = { arbitrum: 22_207_817, optimism: 105_235_063 };
// Pocket's Base nodes prune some old state and block bodies, so Base bisects on Tenderly.
const BISECT: Record<string, string> = { base: 'https://base.gateway.tenderly.co' };
// Keyless Blockscout answered HTTP 429 to every request during the run, so Ethereum uses Routescan alone and OP bisects.
const INDEXERS: Record<string, string[]> = { ethereum: ['https://api.routescan.io/v2/network/mainnet/evm/1/etherscan/api'] };
const WORKERS = 6; // concurrent lookups; each host keeps >=275 ms between request starts
const VERIFY = 50;
// Ethereum and Gnosis in full; elsewhere a seeded random sample across the whole history, within the request budget.
const FULL = new Set(['ethereum', 'gnosis']);
export const SEED = 'umbra-eth-v1';
type Found = { tx: string; to: string } | null; // null: never spent; tx 'unresolved': spent before STATE_FROM

async function viaIndexer(bases: string[], pick: number, s: string): Promise<Found> {
  for (let attempt = 0; ; attempt++) {
    const base = bases[(pick + attempt) % bases.length]!; // on a refusal, the other indexer
    const res = await http.request(`${base}?module=account&action=txlist&address=${s}&sort=asc&page=1&offset=10`, { method: 'GET' });
    let body: any = null;
    try { body = JSON.parse(res.text); } catch { /* retried */ }
    if (body && Array.isArray(body.result)) {
      const out = body.result.find((t: any) => t.from.toLowerCase() === s);
      return out ? { tx: out.hash.toLowerCase(), to: (out.to || out.contractAddress || '').toLowerCase() } : null;
    }
    if (body?.message?.startsWith?.('No transactions')) return null;
    if (attempt >= 6) throw new Error(`${base} ${s}: ${res.status} ${res.text.slice(0, 120)}`);
    await Bun.sleep(2000 * 2 ** Math.floor(attempt / bases.length));
  }
}

/** First outgoing transaction by nonce bisection: the first block where the nonce is positive, then that block's tx. */
async function viaRpc(url: string, s: string, paid: number, count: () => void, stateFrom = 0): Promise<Found> {
  const nonce = async (b: number | 'latest') => { count(); return Number(BigInt(await rpc(url, 'eth_getTransactionCount', [s, b === 'latest' ? b : toHex(b)]))); };
  if (await nonce('latest') === 0) return null;
  const head = Number(BigInt(await rpc(url, 'eth_blockNumber', []))); count();
  const from = Math.max(paid, stateFrom);
  if (from > paid && await nonce(from) > 0) return { tx: 'unresolved', to: '' };
  // Most withdrawals follow the payment closely: gallop forward from it, then bisect.
  let lo = from, step = 1, hi = from;
  while (hi < head) { hi = Math.min(head, from + step); if (await nonce(hi) > 0) break; lo = hi + 1; step *= 4; }
  while (lo < hi) { const mid = Math.floor((lo + hi) / 2); if (await nonce(mid) > 0) hi = mid; else lo = mid + 1; }
  count();
  const block = await rpc(url, 'eth_getBlockByNumber', [toHex(lo), true]);
  const tx = block.transactions.filter((t: any) => t.from.toLowerCase() === s).sort((a: any, b: any) => Number(BigInt(a.nonce) - BigInt(b.nonce)))[0];
  return tx ? { tx: tx.hash.toLowerCase(), to: (tx.to ?? '').toLowerCase() } : null;
}

async function resolve(chain: string) {
  const cp = await scan(chain, 'eth');
  const payments = [...cp.rows].sort((a, b) => b[0] - a[0]);
  const first = new Map<string, number>(); // stealth address -> earliest payment block
  for (const [block, , s] of payments) first.set(s, Math.min(first.get(s) ?? Infinity, block));
  const addresses = [...new Set(payments.map(r => r[2]))];
  const rank = (a: string) => keccak256(toHex(`${SEED}:${a}`));
  const order = FULL.has(chain) ? addresses : [...addresses].sort((a, b) => (rank(a) < rank(b) ? -1 : 1));
  const file = `${ROOT}work/umbra-history/${chain}-eth-resolve.json`;
  const state: { requests: number; found: Record<string, Found>; indexed?: string[]; olderRequests?: number } =
    existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { requests: 0, found: {} };
  // Routescan's keyless quota stopped Ethereum part way: the newest addresses resolved through it form one stratum, and a
  // seeded random sample of the older rest, by nonce bisection within the request budget, forms the other.
  const older = chain === 'ethereum' && process.env.OLDER_SAMPLE !== undefined;
  if (older && !state.indexed) state.indexed = Object.keys(state.found);
  const indexers = older ? undefined : INDEXERS[chain];
  const todo = (older ? [...order].sort((a, b) => (rank(a) < rank(b) ? -1 : 1)) : order).filter(s => !(s in state.found));
  let next = 0, i = 0, done = 0;
  const url = LOGS[chain]!.url;
  const worker = async () => {
    while (next < todo.length) {
      if (older ? (state.olderRequests ?? 0) >= MAX_REQUESTS : !FULL.has(chain) && state.requests >= MAX_REQUESTS) return;
      const s = todo[next++]!;
      if (indexers) {
        // Unspent addresses need only their nonce; spent ones get the indexer's first outgoing transaction.
        state.requests++;
        const nonce = Number(BigInt(await rpc(url, 'eth_getTransactionCount', [s, 'latest'])));
        state.found[s] = nonce === 0 ? null : await viaIndexer(indexers, i++, s);
        if (nonce > 0) state.requests++;
      } else {
        state.found[s] = await viaRpc(BISECT[chain] ?? url, s, first.get(s)!, () => { state.requests++; if (older) state.olderRequests = (state.olderRequests ?? 0) + 1; }, STATE_FROM[chain]);
      }
      if (++done % 100 === 0) writeFileSync(file, JSON.stringify(state));
    }
  };
  await Promise.all(Array.from({ length: indexers ? WORKERS : 1 }, worker));
  writeFileSync(file, JSON.stringify(state));
  return { cp, order, state };
}

async function summarize(chain: string) {
  const { cp, order, state } = await resolve(chain);
  const examined = order.filter(s => s in state.found);
  const unresolved = examined.filter(s => state.found[s]?.tx === 'unresolved').length;
  const spent = examined.filter(s => state.found[s] && state.found[s]!.tx !== 'unresolved');
  const url = LOGS[chain]!.url;
  const known = await registrants(url, [...new Set(spent.map(s => state.found[s]!.to).filter(Boolean))]);
  const linked = spent.filter(s => known.get(state.found[s]!.to)).length;
  // Strata: one for most chains; Ethereum after the quota: the newest addresses in full, then a sample of the rest.
  const indexed = new Set(state.indexed ?? []);
  const groups = state.indexed ? [order.filter(s => indexed.has(s)), order.filter(s => !indexed.has(s))] : [order];
  const strata = groups.map((group, g) => {
    const seen = group.filter(s => s in state.found);
    const sp = seen.filter(s => state.found[s] && state.found[s]!.tx !== 'unresolved');
    return {
      label: !state.indexed ? (FULL.has(chain) ? 'all' : `seeded random, ${SEED}`) : g === 0 ? 'newest, all (Routescan until its quota)' : `older, seeded random, ${SEED}`,
      addresses: group.length, examined: seen.length, spent: sp.length, unresolved: seen.filter(s => state.found[s]?.tx === 'unresolved').length,
      linked: sp.filter(s => known.get(state.found[s]!.to)).length,
    };
  });
  // Re-read a random subset from other providers: the transaction's sender and recipient, and the registry entry.
  const others = [...SPAM_CHAINS[chain]!.endpoints, ...(chain === 'gnosis' ? ['https://rpc.gnosis.gateway.fm'] : [])].filter(u => new URL(u).host !== new URL(url).host);
  const picks = [...spent].sort(() => Math.random() - 0.5).slice(0, VERIFY);
  const again = await registrants(others[0]!, [...new Set(picks.map(s => state.found[s]!.to).filter(Boolean))]);
  let mismatched = 0, unavailable = 0;
  for (const s of picks) {
    const f = state.found[s]!;
    let tx: any = null;
    for (const u of others) { tx = await rpc(u, 'eth_getTransactionByHash', [f.tx]).catch(() => null); if (tx) break; }
    if (!tx) { unavailable++; continue; }
    if (tx.from.toLowerCase() !== s || (tx.to ?? '').toLowerCase() !== f.to || (f.to && again.get(f.to) !== known.get(f.to))) mismatched++;
  }
  return {
    chain, source: [...(INDEXERS[chain] ?? []).map(u => new URL(u).host), new URL(BISECT[chain] ?? url).host], ethPayments: cp.rows.length, stealthAddresses: order.length,
    examined: examined.length, examinedShare: examined.length / order.length, strata, requests: state.requests,
    spent: spent.length, unresolved, linked, verified: { checked: picks.length, mismatched, unavailable },
  };
}

if (import.meta.main) {
  const only = Bun.argv.slice(2);
  for (const chain of only.length ? only : Object.keys(UMBRA_DEPLOY)) {
    const summary = await summarize(chain);
    writeFileSync(`${ROOT}data/stealth-gas/umbra-eth-${chain}.json`, `${JSON.stringify(summary, null, 1)}\n`);
    console.log(JSON.stringify(summary));
  }
}
