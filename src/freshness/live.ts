// `bun run freshness:live --dir DIR`: one read-only poll of the published feed and an RPC tail from its agreed
// block to head; appends one JSON line to DIR/polls.jsonl (default results/freshness-live). State and the page
// cache stay in DIR. Every request is keyless, ≥500 ms apart per operator; nothing is retried except a tail
// range the endpoint rejects as too wide, and an operator that answers 429 gets nothing more that poll.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { agree, FEED_CHAINS, manifestSchema, sha256, type Fetch, type Manifest, type Row } from '../feed/format.ts';
import { readPacked } from '../feed/pack.ts';
import { ANNOUNCEMENT_TOPIC, ANNOUNCER, hex } from '../shared/announcer.ts';
import { id } from './hybrid.ts';

export const VERSION = 2;
export const MAX_REQUESTS = 45;
export const PACE_MS = 500;
export const DEADLINE_MS = 6 * 60_000;
export const SMALL_CAP = 1_000;
export const USER_AGENT = 'erc5564-scan-benchmark/freshness-live (public keyless study; https://github.com/xochi-fi/erc5564-scan-benchmark)';
export const RAW = 'https://raw.githubusercontent.com/xochi-fi/erc5564-scan-benchmark/feed/';
export const JSD = 'https://cdn.jsdelivr.net/gh/xochi-fi/erc5564-scan-benchmark@feed/';
export const RUNS = 'https://api.github.com/repos/xochi-fi/erc5564-scan-benchmark/actions/workflows/feed.yml/runs?per_page=10';
const CRON = { minute: 17, everyHours: 6 };
const SLOT_MS = CRON.everyHours * 3_600_000;
const DAY_MS = 86_400_000;
const ROOT = new URL('../../', import.meta.url).pathname;

type Key = (typeof FEED_CHAINS)[number]['key'];
interface Endpoint { url: string; span: number }
/** Tail endpoint, head check from another operator, and the tail's fallback; spans are `maxSpanOk` in data/chain-volume/endpoints.csv. */
export const LIVE: Record<Key, { tail: Endpoint; check: string; fallback: Endpoint }> = {
  ethereum: { tail: { url: 'https://gateway.tenderly.co/public/mainnet', span: 6_457_761 }, check: 'https://ethereum-rpc.publicnode.com',
    fallback: { url: 'https://ethereum-rpc.publicnode.com', span: 10_001 } },
  // Pocket measured 63,752 on 2026-11-26 but answered "max 10001 blocks" on 2026-11-29.
  base: { tail: { url: 'https://base-rpc.publicnode.com', span: 50_001 }, check: 'https://base.api.pocket.network',
    fallback: { url: 'https://base.api.pocket.network', span: 10_001 } },
  arbitrum: { tail: { url: 'https://arbitrum.gateway.tenderly.co', span: 308_277_885 }, check: 'https://arb1.arbitrum.io/rpc',
    fallback: { url: 'https://arb1.arbitrum.io/rpc', span: 10_000_000 } },
  optimism: { tail: { url: 'https://optimism.gateway.tenderly.co', span: 38_954_843 }, check: 'https://mainnet.optimism.io',
    fallback: { url: 'https://mainnet.optimism.io', span: 10_001 } },
  gnosis: { tail: { url: 'https://rpc.gnosischain.com', span: 15_130_616 }, check: 'https://gnosis-rpc.publicnode.com',
    fallback: { url: 'https://gnosis-rpc.publicnode.com', span: 10_000 } },
  polygon: { tail: { url: 'https://polygon.gateway.tenderly.co', span: 40_109_213 }, check: 'https://polygon-bor-rpc.publicnode.com',
    fallback: { url: 'https://polygon-bor-rpc.publicnode.com', span: 10_001 } },
  // PublicNode's Sepolia endpoint accepts 3 blocks; the fallback is ethpandaops.
  sepolia: { tail: { url: 'https://sepolia.gateway.tenderly.co', span: 6_730_544 }, check: 'https://ethereum-sepolia-rpc.publicnode.com',
    fallback: { url: 'https://rpc.sepolia.ethpandaops.io', span: 30_000 } },
};

export interface Req { method: 'GET' | 'POST'; url: string; body?: string }
export interface Res { status: number; headers: Record<string, string>; text: string; ms: number; error?: string }
export type Net = (req: Req) => Promise<Res>;
export interface Exchange { req: Req; res: Res }

const KEPT = ['age', 'cache-control', 'cf-cache-status', 'date', 'etag', 'last-modified', 'retry-after', 'source-age', 'x-cache', 'x-cache-hits',
  'x-jsd-version', 'x-served-by'];
const operator = (url: string) => new URL(url).hostname.split('.').slice(-2).join('.');
const host = (url: string) => new URL(url).hostname;

/** Live transport: one request per operator at a time, starts ≥PACE_MS apart, 20 s timeout. */
export function liveNet(paceMs = PACE_MS): Net {
  const next = new Map<string, Promise<void>>();
  return async req => {
    const key = operator(req.url);
    const previous = next.get(key) ?? Promise.resolve();
    let release!: () => void;
    next.set(key, new Promise(resolve => { release = resolve; }));
    await previous;
    const start = performance.now();
    try {
      const response = await fetch(req.url, {
        method: req.method, redirect: 'follow', signal: AbortSignal.timeout(20_000),
        headers: { 'user-agent': USER_AGENT, accept: 'application/json', ...(req.body ? { 'content-type': 'application/json' } : {}) },
        ...(req.body ? { body: req.body } : {}),
      });
      const text = await response.text();
      const headers = Object.fromEntries(KEPT.flatMap(name => { const v = response.headers.get(name); return v === null ? [] : [[name, v]]; }));
      return { status: response.status, headers, text, ms: Math.round(performance.now() - start) };
    } catch (error) {
      return { status: 0, headers: {}, text: '', ms: Math.round(performance.now() - start), error: String(error).slice(0, 120) };
    } finally {
      setTimeout(release, Math.max(0, paceMs - (performance.now() - start)));
    }
  };
}

export const exchangeKey = (req: Req) => `${req.method} ${req.url} ${req.body ?? ''}`;
export function replayNet(exchanges: Exchange[]): Net {
  const table = new Map(exchanges.map(e => [exchangeKey(e.req), e.res]));
  return async req => {
    const hit = table.get(exchangeKey(req));
    if (!hit) throw new Error(`No recorded response for ${exchangeKey(req)}`);
    return hit;
  };
}

export interface Seen { chain: string; block: number; tailAt: string; feedAt?: string; droppedAt?: string; passedAt?: string; minedTs?: number }
export interface State {
  polls: number;
  /** Highest agreed block per chain; feed rows above it are new. */
  agreed: Record<string, number>;
  /** Announcements first seen in the tail, or in the feed after the first poll, by `hybrid.id`. */
  seen: Record<string, Seen>;
  /** Widest `eth_getLogs` span each endpoint accepted after a range-limit error, by URL. */
  spans?: Record<string, number>;
  actionsAt?: string;
  verifySha?: string;
  jsdNext?: number;
}
export const emptyState = (): State => ({ polls: 0, agreed: {}, seen: {} });

export interface PageStore { get(path: string): string | undefined; put(path: string, body: string): void }
class Deferred extends Error {}
class Malformed extends Error {}

const qty = (v: unknown, what: string) => {
  if (typeof v !== 'string' || !/^0x[0-9a-f]{1,64}$/i.test(v)) throw new Malformed(`${what} ${JSON.stringify(v)?.slice(0, 40)}`);
  return Number(BigInt(v));
};
const hash32 = (v: unknown, what: string) => {
  if (typeof v !== 'string' || !/^0x[0-9a-f]{64}$/i.test(v)) throw new Malformed(`${what} ${JSON.stringify(v)?.slice(0, 40)}`);
  return v;
};
const header = (b: unknown) => (b === null || b === undefined ? null : { n: qty((b as any).number, 'block.number'), ts: qty((b as any).timestamp, 'block.timestamp') });

/** A JSON-RPC error that says the block range is too wide, and the cap it names if any. Rate limits do not count. */
export function rangeLimit(error: { message?: unknown } | null | undefined): { cap: number | null } | null {
  const m = String(error?.message ?? '');
  if (/rate|too many requests|credits|quota/i.test(m) || !/range|too large|too many|exceed|limit|max(imum)?\b.*\bblocks?/i.test(m)) return null;
  const cap = /(\d[\d,]*)\s*blocks?/i.exec(m) ?? /max(?:imum)?[^\d]{0,24}(\d[\d,]*)/i.exec(m);
  return { cap: cap ? Number(cap[1]!.replace(/,/g, '')) : null };
}

export interface TailLog { id: string; block: number; ts?: number }
/** Applies one chain's poll to the tracked announcements; returns the events it adds. */
export function track(state: State, chain: string, at: string, tail: { from: number; to: number; logs: TailLog[] } | null,
  agreedRows: Row[] | null, agreedTo: number | null) {
  const events: Record<string, unknown>[] = [];
  if (tail) {
    const here = new Set(tail.logs.map(l => l.id));
    for (const l of tail.logs) {
      if (state.seen[l.id]) continue;
      state.seen[l.id] = { chain, block: l.block, tailAt: at, ...(l.ts ? { minedTs: l.ts } : {}) };
      events.push({ k: 'tail', chain, id: l.id, block: l.block, ts: l.ts ?? null, at });
    }
    for (const [k, s] of Object.entries(state.seen)) {
      if (s.chain !== chain || s.feedAt || s.droppedAt || here.has(k) || s.block < tail.from || s.block > tail.to) continue;
      s.droppedAt = at;
      events.push({ k: 'dropped', chain, id: k, block: s.block, at });
    }
  }
  if (agreedRows && agreedTo !== null) {
    const before = state.agreed[chain];
    const listed = new Set<string>();
    for (const row of agreedRows) {
      const k = id({ blockNumber: row.block, blockHash: row.blockHash, transactionHash: row.txHash, logIndex: row.logIndex });
      listed.add(k);
      const s = state.seen[k];
      if (s && !s.feedAt) { s.feedAt = at; events.push({ k: 'feed', chain, id: k, block: row.block, at, tailAt: s.tailAt }); }
      else if (!s && before !== undefined && row.block > before) {
        state.seen[k] = { chain, block: row.block, tailAt: '', feedAt: at };
        events.push({ k: 'feedOnly', chain, id: k, block: row.block, at });
      }
    }
    for (const [k, s] of Object.entries(state.seen)) {
      if (s.chain !== chain || s.feedAt || s.droppedAt || s.passedAt || s.block > agreedTo || listed.has(k)) continue;
      s.passedAt = at;
      events.push({ k: 'passed', chain, id: k, block: s.block, at, agreed: agreedTo });
    }
    state.agreed[chain] = Math.max(before ?? agreedTo, agreedTo);
  }
  return events;
}

/** The latest cron slot at or before a run's creation. A run more than 6 h late is indistinguishable from one for a later slot. */
export function cronSlot(createdAt: string) {
  const t = new Date(createdAt);
  const slot = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate(), Math.floor(t.getUTCHours() / CRON.everyHours) * CRON.everyHours, CRON.minute);
  return slot <= t.getTime() ? slot : slot - SLOT_MS;
}

/** Actions runs, newest first: [id, event, created, started, updated, conclusion, delay after the latest slot (s), slots since the previous scheduled run]. */
export function runRows(runs: any[]) {
  const scheduled = runs.filter(r => r.event === 'schedule').map(r => cronSlot(r.created_at)).sort((a, b) => a - b);
  return runs.map(r => {
    const slot = cronSlot(r.created_at);
    const previous = scheduled.filter(s => s < slot).at(-1);
    return [r.id, r.event, r.created_at, r.run_started_at, r.updated_at, r.conclusion, Math.round((Date.parse(r.created_at) - slot) / 1000),
      r.event === 'schedule' && previous !== undefined ? Math.round((slot - previous) / SLOT_MS) : null];
  });
}

const clip = (s: string) => s.replace(/\s+/g, ' ').slice(0, 80);
const cache = (r: Res) => ({ s: r.status, ms: r.ms, ...r.headers });

export async function poll(opts: { net: Net; state: State; pages: PageStore; seeds?: (chainId: number) => Promise<Map<string, string>>;
  chains?: readonly Key[] | undefined; actions?: boolean; now?: () => Date; code?: string | null; note?: string; deadlineMs?: number }) {
  const now = opts.now ?? (() => new Date());
  const started = now();
  const at = started.toISOString();
  const state = opts.state;
  state.spans ??= {};
  const chains = FEED_CHAINS.filter(c => !opts.chains || opts.chains.includes(c.key));
  let requests = 0, bytes = 0;
  const failures: [string, string, string][] = [];
  const blocked = new Set<string>();
  const deadline = performance.now() + (opts.deadlineMs ?? DEADLINE_MS);
  const send = async (what: string, req: Req, reserve = 0) => {
    if (requests >= MAX_REQUESTS - reserve) throw new Deferred('budget');
    if (performance.now() > deadline) throw new Deferred('deadline');
    if (blocked.has(operator(req.url))) throw new Deferred('after 429');
    requests++;
    const res = await opts.net(req);
    bytes += Buffer.byteLength(res.text);
    if (res.status === 429 || res.headers['retry-after']) blocked.add(operator(req.url));
    if (res.status < 200 || res.status >= 300) {
      const after = res.headers['retry-after'] ? ` retry-after ${res.headers['retry-after']}` : '';
      failures.push([what, host(req.url), `${res.error ?? `HTTP ${res.status}`}${after} ${clip(res.text)}`.trim()]);
    }
    return res;
  };
  const skipped = (what: string, url: string) => (e: unknown) => {
    if (!(e instanceof Deferred)) throw e;
    failures.push([what, host(url), `not sent: ${e.message}`]);
    return null;
  };
  /** One call, or a batch; `out[i]` is call i's response object or null, each problem recorded once. */
  const rpc = async (what: string, url: string, calls: [string, unknown[]][], reserve = 0) => {
    const bodies = calls.map(([method, params], i) => ({ jsonrpc: '2.0', id: i + 1, method, params }));
    const res = await send(what, { method: 'POST', url, body: JSON.stringify(bodies.length === 1 ? bodies[0] : bodies) }, reserve);
    let list: any[] | null = null;
    try { const parsed = JSON.parse(res.text); list = (Array.isArray(parsed) ? parsed : [parsed]).filter(x => x && typeof x === 'object'); } catch { /* below */ }
    const out = calls.map((_, i) => list?.find(x => x.id === i + 1) ?? null);
    if (res.status === 200) {
      if (!list) failures.push([what, host(url), `not JSON-RPC: ${clip(res.text)}`]);
      else if (out.some(x => x === null)) failures.push([what, host(url), `no result: ${clip(res.text)}`]);
      for (const x of out) if (x?.error) failures.push([what, host(url), `rpc ${x.error.code} ${clip(String(x.error.message))}`]);
    }
    return { res, out };
  };

  // Feed: verify.json from both hosts, every manifest from raw GitHub (the documented client path), one jsDelivr
  // manifest in rotation, and both build reports after each new publish.
  const verify = async (base: string, what: string) => {
    const res = await send(what, { method: 'GET', url: `${base}verify.json` }).catch(skipped(what, base));
    if (!res) return null;
    let agreed: (number | null)[] | null = null;
    try { agreed = (JSON.parse(res.text) as { chain: string; agreedTo: number | null }[]).filter(v => chains.some(c => c.key === v.chain)).map(v => v.agreedTo); } catch { /* null */ }
    return { ...cache(res), sha: res.status === 200 ? sha256(res.text).slice(0, 12) : null, agreed };
  };
  const feed: Record<string, unknown> = { raw: await verify(RAW, 'verify:raw'), jsd: await verify(JSD, 'verify:jsd') };
  const pairs = chains.flatMap(c => (['a', 'b'] as const).map(f => [c, f] as const));
  const [jc, jf] = pairs[(state.jsdNext ?? 0) % pairs.length]!;
  state.jsdNext = ((state.jsdNext ?? 0) + 1) % pairs.length;
  const jres = await send(`${jc.key}:jsd:${jf}`, { method: 'GET', url: `${JSD}${jf}/v1/${jc.chainId}/manifest.json` }).catch(skipped('jsd', JSD));
  if (jres) {
    let m: Manifest | null = null;
    try { m = manifestSchema.parse(JSON.parse(jres.text)); } catch { /* null */ }
    feed.jsdManifest = { chain: jc.key, feed: jf, ...cache(jres), fin: m?.finalized.number ?? null, builtAt: m?.producer.builtAt ?? null };
  }
  const rawSha = (feed.raw as { sha?: string | null } | null)?.sha;
  if (rawSha && rawSha !== state.verifySha) {
    const build: Record<string, unknown> = {};
    for (const f of ['a', 'b'] as const) {
      const res = await send(`build:${f}`, { method: 'GET', url: `${RAW}${f}/build.json` }).catch(skipped(`build:${f}`, RAW));
      try {
        build[f] = Object.fromEntries((JSON.parse(res!.text).chains as any[]).filter(c => chains.some(k => k.key === c.chain))
          .map(c => [c.chain, [c.published ?? null, c.newPages ?? null, c.stop ? clip(String(c.stop)) : null]]));
      } catch { build[f] = res ? { s: res.status } : null; }
    }
    feed.build = build;
    if (build.a && build.b && !('s' in (build.a as object)) && !('s' in (build.b as object))) state.verifySha = rawSha;
  }
  const manifests = await Promise.all(chains.map(async chain => Promise.all((['a', 'b'] as const).map(async f => {
    const url = `${RAW}${f}/v1/${chain.chainId}/manifest.json`;
    const res = await send(`${chain.key}:manifest:${f}`, { method: 'GET', url }).catch(skipped(`${chain.key}:manifest:${f}`, url));
    if (!res) return { m: null, res: null };
    try { return { m: manifestSchema.parse(JSON.parse(res.text)), res }; } catch {
      if (res.status === 200) failures.push([`${chain.key}:manifest:${f}`, host(url), `bad manifest: ${clip(res.text)}`]);
      return { m: null, res };
    }
  }))));

  // Pages: local cache, then the recorded feed in the checkout, then raw GitHub; 3 requests per chain stay for heads and tail.
  const reserve = chains.length * 3;
  const fetcher = (f: 'a' | 'b', chainId: number, key: string): Fetch => async path => {
    const cached = opts.pages.get(path) ?? (await opts.seeds?.(chainId))?.get(path);
    if (cached !== undefined) return cached;
    const res = await send(`${key}:page:${f}`, { method: 'GET', url: `${RAW}${f}/v1/${chainId}/${path}` }, reserve);
    if (res.status !== 200) throw new Error(`page HTTP ${res.status}`);
    if (`p/${sha256(res.text)}.json` === path) opts.pages.put(path, res.text);
    return res.text;
  };
  const feeds = await Promise.all(chains.map(async (chain, i) => {
    const [a, b] = manifests[i]!;
    const info = (m: Manifest | null) => (m ? [m.finalized.number, m.producer.builtAt] : null);
    const base = { a: info(a!.m), b: info(b!.m), hit: [a!.res?.headers['x-cache'] ?? null, b!.res?.headers['x-cache'] ?? null] };
    if (!a!.m || !b!.m) return { ...base, agreedTo: null, rows: null, why: 'manifest' };
    try {
      const r = await agree(a!.m, b!.m, fetcher('a', chain.chainId, chain.key), fetcher('b', chain.chainId, chain.key));
      return { ...base, agreedTo: r.agreedTo, rows: r.rows, why: r.disagreement ? `disagree ${r.disagreement.reason} ${r.disagreement.from}` : null };
    } catch (error) {
      if (!(error instanceof Deferred)) failures.push([`${chain.key}:agree`, host(RAW), clip(String(error))]);
      return { ...base, agreedTo: null, rows: null, why: error instanceof Deferred ? `deferred ${error.message}` : 'error' };
    }
  }));

  // Heads and tails, isolated per chain: one bad response costs that chain only.
  const awaitingFirst = new Set(chains.map(c => c.key));
  const results = await Promise.all(chains.map(async (chain, i) => {
    const live = LIVE[chain.key];
    const f = feeds[i]!;
    const from = f.agreedTo ?? state.agreed[chain.key] ?? null;
    const heads = await Promise.all([live.tail.url, live.check].map(async (url, j) => {
      const what = `${chain.key}:head:${j}`;
      const calls: [string, unknown[]][] = [['eth_getBlockByNumber', ['latest', false]], ['eth_getBlockByNumber', ['finalized', false]]];
      if (from !== null) calls.push(['eth_getBlockByNumber', [hex(from), false]]);
      const r = await rpc(what, url, calls).catch(skipped(what, url));
      if (!r) return null;
      try {
        const [latest, finalized, agreed] = r.out.map(x => header(x?.result));
        return latest ? { latest, finalized: finalized ?? null, agreed: agreed ?? null, ms: r.res.ms } : null;
      } catch (error) {
        failures.push([what, host(url), `malformed ${clip(String((error as Error).message))}`]);
        return null;
      }
    }));
    const top = heads.map(h => h?.latest).filter(Boolean).sort((x, y) => y!.n - x!.n)[0] ?? null;
    const agreedTs = heads[0]?.agreed?.ts ?? heads[1]?.agreed?.ts ?? null;

    // Tail: newest blocks first, from the endpoint's learned span; a range-limit error narrows the span and retries,
    // any other failure moves to the fallback endpoint once, then stops.
    const headN = heads[0]?.latest.n ?? top?.n ?? null;
    let tail: Record<string, unknown> | null = null;
    const logs: TailLog[] = [];
    let lo = 0, hi = 0;
    if (from !== null && headN !== null && headN > from) {
      const want: [number, number] = [from + 1, headN];
      let ep = heads[0] ? live.tail : live.fallback, via = heads[0] ? 0 : 1;
      let span = state.spans![ep.url] ?? ep.span;
      const need = Math.ceil((want[1] - want[0] + 1) / span);
      let sent = 0, got = 0, ms = 0, bad = 0;
      lo = want[1] + 1; hi = want[1];
      try {
        while (lo > want[0]) {
          const upper = lo - 1, low = Math.max(want[0], upper - span + 1);
          const what = `${chain.key}:tail:${via}`;
          const first = awaitingFirst.has(chain.key);
          awaitingFirst.delete(chain.key);
          const r = await rpc(what, ep.url, [['eth_getLogs', [{ address: ANNOUNCER, topics: [ANNOUNCEMENT_TOPIC], fromBlock: hex(low), toBlock: hex(upper) }]]],
            first ? 0 : awaitingFirst.size).catch(skipped(what, ep.url));
          if (!r) break;
          sent++; got += Buffer.byteLength(r.res.text); ms += r.res.ms;
          const result = r.out[0]?.result;
          if (Array.isArray(result)) {
            for (const l of result) {
              try {
                const n = qty(l.blockNumber, 'log.blockNumber');
                logs.push({ id: id({ blockNumber: n, blockHash: hash32(l.blockHash, 'log.blockHash'), transactionHash: hash32(l.transactionHash, 'log.transactionHash'),
                  logIndex: qty(l.logIndex, 'log.logIndex') }), block: n, ...(l.blockTimestamp ? { ts: qty(l.blockTimestamp, 'log.blockTimestamp') } : {}) });
              } catch (error) { bad++; failures.push([what, host(ep.url), `malformed ${clip(String((error as Error).message))}`]); }
            }
            lo = low;
            continue;
          }
          const limit = rangeLimit(r.out[0]?.error);
          if (limit && upper > low) {
            span = Math.min(upper - low, limit.cap ?? Math.floor((upper - low + 1) / 2));
            state.spans![ep.url] = span;
            continue;
          }
          if (via === 1 || ep === live.fallback) break;
          ep = live.fallback; via = 1; span = state.spans![ep.url] ?? ep.span;
        }
      } catch (error) {
        failures.push([`${chain.key}:tail`, host(ep.url), clip(String(error))]);
      }
      tail = { lo: lo <= hi ? lo : null, hi: lo <= hi ? hi : null, want, req: sent, need, bytes: got, ms, n: logs.length, span, via, ...(bad ? { bad } : {}) };
    }
    awaitingFirst.delete(chain.key);
    const covered = tail && lo <= hi ? { from: lo, to: hi, logs } : null;
    return {
      covered,
      row: {
        a: f.a, b: f.b, hit: f.hit, agreed: from, ...(f.agreedTo === null && from !== null ? { carried: 1 } : {}), ...(f.why ? { why: f.why } : {}),
        heads: heads.map(h => (h ? [h.latest.n, h.latest.ts, h.finalized?.n ?? null, h.finalized?.ts ?? null, h.ms] : null)),
        behind: top && from !== null ? [top.n - from, agreedTs !== null ? top.ts - agreedTs : null] : null,
        tail,
        [`cap${SMALL_CAP}`]: tail ? Math.ceil(((tail.want as number[])[1]! - (tail.want as number[])[0]! + 1) / SMALL_CAP) : null,
      },
    };
  }));

  const events: Record<string, unknown>[] = [];
  const out: Record<string, unknown> = {};
  chains.forEach((chain, i) => {
    const f = feeds[i]!, r = results[i]!;
    events.push(...track(state, chain.key, at, r.covered, f.rows, f.agreedTo).map(e => (state.polls === 0 ? { ...e, first: 1 } : e)));
    out[chain.key] = r.row;
  });

  let actions: unknown = undefined;
  if (opts.actions !== false && (!state.actionsAt || started.getTime() - Date.parse(state.actionsAt) >= DAY_MS - 600_000)) {
    const res = await send('actions', { method: 'GET', url: RUNS }).catch(skipped('actions', RUNS));
    try { actions = { s: res!.status, runs: runRows(JSON.parse(res!.text).workflow_runs) }; state.actionsAt = at; } catch { if (res) actions = { s: res.status }; }
  }

  state.polls++;
  return { v: VERSION, t: at, code: opts.code ?? null, poll: state.polls, ms: now().getTime() - started.getTime(), req: requests, bytes,
    ...(opts.note ? { note: opts.note } : {}), feed, chains: out,
    ...(events.length ? { events } : {}), ...(failures.length ? { fail: failures } : {}), ...(actions ? { actions } : {}) };
}

/** Pages from the recorded feeds in the checkout (data/feed/{a,b}), so a fresh cache starts warm. */
export function checkoutSeeds(root: string) {
  const loaded = new Map<number, Promise<Map<string, string>>>();
  return (chainId: number) => {
    if (!loaded.has(chainId)) loaded.set(chainId, (async () => {
      const all = new Map<string, string>();
      for (const f of ['a', 'b']) {
        const file = join(root, 'data/feed', f, `${chainId}.jsonl`);
        if (existsSync(file)) for (const [k, v] of (await readPacked(file)).pages) all.set(k, v);
      }
      return all;
    })());
    return loaded.get(chainId)!;
  };
}

/** Content-addressed page cache; a file that does not hash to its name is deleted. */
export function dirPages(dir: string): PageStore {
  mkdirSync(join(dir, 'p'), { recursive: true });
  return {
    get: path => {
      const file = join(dir, path);
      if (!existsSync(file)) return undefined;
      const body = readFileSync(file, 'utf8');
      if (`p/${sha256(body)}.json` === path) return body;
      unlinkSync(file);
      return undefined;
    },
    put: (path, body) => { writeFileSync(`${join(dir, path)}.tmp`, body); renameSync(`${join(dir, path)}.tmp`, join(dir, path)); },
  };
}

/** state.json, else the copy kept before the last write, else empty; the note says which. */
export function loadState(dir: string): { state: State; note?: string } {
  for (const [file, note] of [['state.json', undefined], ['state.json.prev', 'state from state.json.prev']] as const) {
    const path = join(dir, file);
    if (!existsSync(path)) continue;
    try { return { state: JSON.parse(readFileSync(path, 'utf8')) as State, ...(note ? { note } : {}) }; } catch { /* next */ }
  }
  return existsSync(join(dir, 'state.json')) ? { state: emptyState(), note: 'state unreadable; reset' } : { state: emptyState() };
}

function codeVersion() {
  if (existsSync(join(ROOT, 'COMMIT'))) return readFileSync(join(ROOT, 'COMMIT'), 'utf8').trim();
  try { return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(); } catch { return null; }
}

if (import.meta.main) {
  const { parseArgs } = await import('node:util');
  const { values } = parseArgs({ options: { dir: { type: 'string' }, chains: { type: 'string' }, until: { type: 'string' }, record: { type: 'string' }, 'no-seeds': { type: 'boolean' } } });
  if (values.until && Date.now() > Date.parse(values.until)) { console.log(`past ${values.until}; no poll`); process.exit(0); }
  const dir = values.dir ?? join(ROOT, 'results/freshness-live');
  mkdirSync(dir, { recursive: true });
  const log = join(dir, 'polls.jsonl'), lock = join(dir, 'lock'), statePath = join(dir, 'state.json');
  const t = new Date().toISOString(), code = codeVersion();
  const crash = (why: string) => appendFileSync(log, `${JSON.stringify({ v: VERSION, t, code, crash: why.slice(0, 200) })}\n`);
  try { writeFileSync(lock, `${process.pid} ${t}`, { flag: 'wx' }); } catch {
    if (Date.now() - statSync(lock).mtimeMs < 9 * 60_000) { crash(`locked by ${readFileSync(lock, 'utf8')}`); process.exit(1); }
    writeFileSync(lock, `${process.pid} ${t}`);
  }
  process.on('SIGTERM', () => { crash('SIGTERM'); try { unlinkSync(lock); } catch { /* gone */ } process.exit(143); });
  try {
    const { state, note } = loadState(dir);
    const live = liveNet();
    const exchanges: Exchange[] = [];
    // A recorded Actions response keeps only the fields poll() reads.
    const trim = (req: Req, res: Res) => (req.url !== RUNS || res.status !== 200 ? res : { ...res, text: JSON.stringify({ workflow_runs: JSON.parse(res.text).workflow_runs
      .map((r: any) => ({ id: r.id, event: r.event, created_at: r.created_at, run_started_at: r.run_started_at, updated_at: r.updated_at, conclusion: r.conclusion })) }) });
    const net: Net = values.record ? async req => { const res = await live(req); exchanges.push({ req, res: trim(req, res) }); return res; } : live;
    const line = await poll({ net, state, pages: dirPages(join(dir, 'pages')), chains: values.chains?.split(',') as Key[] | undefined, code,
      ...(note ? { note } : {}), ...(values['no-seeds'] ? {} : { seeds: checkoutSeeds(ROOT) }) });
    appendFileSync(log, `${JSON.stringify(line)}\n`);
    if (existsSync(statePath)) renameSync(statePath, `${statePath}.prev`);
    writeFileSync(`${statePath}.tmp`, JSON.stringify(state));
    renameSync(`${statePath}.tmp`, statePath);
    if (values.record) writeFileSync(values.record, `${JSON.stringify({ recordedAt: line.t, chains: values.chains ?? 'all', exchanges }, null, 1)}\n`);
    console.log(JSON.stringify({ t: line.t, poll: line.poll, req: line.req, fail: line.fail?.length ?? 0 }));
  } catch (error) {
    crash(String(error));
    process.exitCode = 1;
  } finally {
    try { unlinkSync(lock); } catch { /* gone */ }
  }
}
