// `bun run freshness:live`: one read-only poll of the published feed and an RPC tail from its agreed block
// to head; appends one JSON line to <dir>/polls.jsonl. State and the page cache stay in <dir>.
// Every request is keyless, ≥500 ms apart per operator, and the poll stops sending at MAX_REQUESTS.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { USER_AGENT } from '../chain-volume/http.ts';
import { agree, FEED_CHAINS, manifestSchema, sha256, type Fetch, type Manifest, type Row } from '../feed/format.ts';
import { readPacked } from '../feed/pack.ts';
import { ANNOUNCEMENT_TOPIC, ANNOUNCER, hex } from '../shared/announcer.ts';
import { id } from './hybrid.ts';

export const MAX_REQUESTS = 42;
export const PACE_MS = 500;
export const SMALL_CAP = 1_000;
export const RAW = 'https://raw.githubusercontent.com/xochi-fi/erc5564-scan-benchmark/feed/';
export const JSD = 'https://cdn.jsdelivr.net/gh/xochi-fi/erc5564-scan-benchmark@feed/';
export const RUNS = 'https://api.github.com/repos/xochi-fi/erc5564-scan-benchmark/actions/workflows/feed.yml/runs?event=schedule&per_page=10';
const CRON = { minute: 17, everyHours: 6 };
const DAY_MS = 86_400_000;

type Key = (typeof FEED_CHAINS)[number]['key'];
/** Tail endpoint (widest `maxSpanOk` in data/chain-volume/endpoints.csv) and a head check from another operator. */
export const LIVE: Record<Key, { tail: string; span: number; check: string }> = {
  ethereum: { tail: 'https://gateway.tenderly.co/public/mainnet', span: 6_457_761, check: 'https://ethereum-rpc.publicnode.com' },
  // Pocket measured 63,752 on 2026-11-26 but answered "max 10001 blocks" on 2026-11-29.
  base: { tail: 'https://base-rpc.publicnode.com', span: 50_001, check: 'https://base.api.pocket.network' },
  arbitrum: { tail: 'https://arbitrum.gateway.tenderly.co', span: 308_277_885, check: 'https://arb1.arbitrum.io/rpc' },
  optimism: { tail: 'https://optimism.gateway.tenderly.co', span: 38_954_843, check: 'https://mainnet.optimism.io' },
  gnosis: { tail: 'https://rpc.gnosischain.com', span: 15_130_616, check: 'https://gnosis-rpc.publicnode.com' },
  polygon: { tail: 'https://polygon.gateway.tenderly.co', span: 40_109_213, check: 'https://polygon-bor-rpc.publicnode.com' },
  sepolia: { tail: 'https://sepolia.gateway.tenderly.co', span: 6_730_544, check: 'https://ethereum-sepolia-rpc.publicnode.com' },
};

export interface Req { method: 'GET' | 'POST'; url: string; body?: string }
export interface Res { status: number; headers: Record<string, string>; text: string; ms: number; error?: string }
export type Net = (req: Req) => Promise<Res>;
export interface Exchange { req: Req; res: Res }

const KEPT = ['age', 'cache-control', 'cf-cache-status', 'date', 'etag', 'last-modified', 'retry-after', 'x-cache', 'x-cache-hits', 'x-served-by'];
const operator = (url: string) => new URL(url).hostname.split('.').slice(-2).join('.');

/** Live transport: no retries, one request per operator at a time, starts ≥PACE_MS apart. */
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

export interface Seen { chain: string; block: number; tailAt: string; feedAt?: string; droppedAt?: string; minedTs?: number }
export interface State {
  polls: number;
  /** Highest agreed block per chain; feed rows above it are new. */
  agreed: Record<string, number>;
  /** Announcements first seen in the tail or in the feed after the first poll, by `hybrid.id`. */
  seen: Record<string, Seen>;
  actionsAt?: string;
}
export const emptyState = (): State => ({ polls: 0, agreed: {}, seen: {} });

export interface PageStore { get(path: string): string | undefined; put(path: string, body: string): void }
class Deferred extends Error {}

/** Applies one chain's poll to the tracked announcements; returns the events it adds. */
export function track(state: State, chain: string, at: string, tail: { from: number; to: number; logs: { id: string; block: number; ts?: number }[] } | null,
  agreedRows: Row[] | null, agreedTo: number | null) {
  const events: Record<string, unknown>[] = [];
  if (tail) {
    const here = new Set(tail.logs.map(l => l.id));
    for (const l of tail.logs) {
      if (state.seen[l.id]) continue;
      state.seen[l.id] = { chain, block: l.block, tailAt: at, ...(l.ts ? { minedTs: l.ts } : {}) };
      events.push({ k: 'tail', chain, id: l.id, at });
    }
    for (const [k, s] of Object.entries(state.seen)) {
      if (s.chain !== chain || s.feedAt || s.droppedAt || here.has(k) || s.block < tail.from || s.block > tail.to) continue;
      s.droppedAt = at;
      events.push({ k: 'dropped', chain, id: k, at });
    }
  }
  if (agreedRows && agreedTo !== null) {
    const before = state.agreed[chain];
    for (const row of agreedRows) {
      const k = id({ blockNumber: row.block, blockHash: row.blockHash, transactionHash: row.txHash, logIndex: row.logIndex });
      const s = state.seen[k];
      if (s && !s.feedAt) { s.feedAt = at; events.push({ k: 'feed', chain, id: k, at, tailAt: s.tailAt }); }
      else if (!s && before !== undefined && row.block > before) {
        state.seen[k] = { chain, block: row.block, tailAt: '', feedAt: at };
        events.push({ k: 'feedOnly', chain, id: k, at });
      }
    }
    state.agreed[chain] = Math.max(before ?? agreedTo, agreedTo);
  }
  return events;
}

/** The scheduled slot a run was queued for: the latest cron time at or before its creation. */
export function cronSlot(createdAt: string) {
  const t = new Date(createdAt);
  const slot = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate(), Math.floor(t.getUTCHours() / CRON.everyHours) * CRON.everyHours, CRON.minute);
  return slot <= t.getTime() ? slot : slot - CRON.everyHours * 3_600_000;
}

const block = (b: any) => (b && typeof b.number === 'string' ? { n: Number(BigInt(b.number)), ts: Number(BigInt(b.timestamp)) } : null);
const short = (r: Res) => r.error ?? `HTTP ${r.status}`;
const cache = (r: Res) => ({ s: r.status, ms: r.ms, ...r.headers });

export async function poll(opts: { net: Net; state: State; pages: PageStore; seeds?: (chainId: number) => Promise<Map<string, string>>;
  chains?: readonly Key[] | undefined; actions?: boolean; now?: () => Date }) {
  const now = opts.now ?? (() => new Date());
  const started = now();
  const at = started.toISOString();
  const state = opts.state;
  const chains = FEED_CHAINS.filter(c => !opts.chains || opts.chains.includes(c.key));
  let requests = 0, bytes = 0;
  const failures: [string, string][] = [];
  const send = async (what: string, req: Req) => {
    if (requests >= MAX_REQUESTS) throw new Deferred(what);
    requests++;
    const res = await opts.net(req);
    bytes += Buffer.byteLength(res.text);
    if (res.status < 200 || res.status >= 300) failures.push([what, short(res)]);
    return res;
  };
  const rpc = async (what: string, url: string, calls: [string, unknown[]][]) => {
    const bodies = calls.map(([method, params], i) => ({ jsonrpc: '2.0', id: i + 1, method, params }));
    const res = await send(what, { method: 'POST', url, body: JSON.stringify(bodies.length === 1 ? bodies[0] : bodies) });
    let out: any[] | null = null;
    try {
      const parsed = JSON.parse(res.text);
      const list = Array.isArray(parsed) ? parsed : [parsed];
      if (list.every(x => x && typeof x === 'object')) out = calls.map((_, i) => list.find((x: any) => x.id === i + 1) ?? null);
    } catch { /* below */ }
    if (!out && res.status === 200) failures.push([what, 'not JSON-RPC']);
    for (const x of out ?? []) if (x?.error) failures.push([what, `rpc ${x.error.code} ${String(x.error.message).slice(0, 80)}`]);
    return { res, out };
  };

  // Feed: verify.json from both hosts, then every manifest from raw GitHub, the documented client path.
  const verify = async (base: string, what: string) => {
    const res = await send(what, { method: 'GET', url: `${base}verify.json` }).catch(e => { if (e instanceof Deferred) return null; throw e; });
    if (!res) return null;
    let agreed: (number | null)[] | null = null;
    try { agreed = (JSON.parse(res.text) as { chain: string; agreedTo: number | null }[]).filter(v => chains.some(c => c.key === v.chain)).map(v => v.agreedTo); } catch { /* recorded as null */ }
    return { ...cache(res), sha: res.text ? sha256(res.text).slice(0, 12) : null, agreed };
  };
  const feedHosts = { raw: await verify(RAW, 'verify:raw'), jsd: await verify(JSD, 'verify:jsd') };
  const manifests = await Promise.all(chains.map(async chain => Promise.all((['a', 'b'] as const).map(async feed => {
    const res = await send(`${chain.key}:manifest:${feed}`, { method: 'GET', url: `${RAW}${feed}/v1/${chain.chainId}/manifest.json` });
    try { return { m: manifestSchema.parse(JSON.parse(res.text)), res }; } catch { return { m: null, res }; }
  }))));

  // Pages: the local cache, then the recorded feed in the checkout, then raw GitHub; leave 3 requests per chain for heads and tail.
  const reserve = chains.length * 3;
  const fetcher = (feed: 'a' | 'b', chainId: number, key: string): Fetch => async path => {
    const cached = opts.pages.get(path) ?? (await opts.seeds?.(chainId))?.get(path);
    if (cached !== undefined) return cached;
    if (requests >= MAX_REQUESTS - reserve) throw new Deferred(path);
    const res = await send(`${key}:page:${feed}`, { method: 'GET', url: `${RAW}${feed}/v1/${chainId}/${path}` });
    if (res.status !== 200) throw new Error(`page ${short(res)}`);
    if (`p/${sha256(res.text)}.json` === path) opts.pages.put(path, res.text);
    return res.text;
  };
  const feeds = await Promise.all(chains.map(async (chain, i) => {
    const [a, b] = manifests[i]!;
    const info = (m: Manifest | null) => (m ? [m.finalized.number, m.producer.builtAt] : null);
    const base = { a: info(a!.m), b: info(b!.m), hit: [a!.res.headers['x-cache'] ?? null, b!.res.headers['x-cache'] ?? null] };
    if (!a!.m || !b!.m) return { ...base, agreedTo: null, rows: null, why: 'manifest' };
    try {
      const r = await agree(a!.m, b!.m, fetcher('a', chain.chainId, chain.key), fetcher('b', chain.chainId, chain.key));
      return { ...base, agreedTo: r.agreedTo, rows: r.rows, why: r.disagreement ? `disagree ${r.disagreement.reason} ${r.disagreement.from}` : null };
    } catch (error) {
      if (!(error instanceof Deferred)) failures.push([`${chain.key}:agree`, String(error).slice(0, 120)]);
      return { ...base, agreedTo: null, rows: null, why: error instanceof Deferred ? 'deferred' : 'error' };
    }
  }));

  // Heads: latest and finalized from two operators, and the agreed block's header from the tail endpoint, one batch each.
  const heads = await Promise.all(chains.map(async (chain, i) => {
    const live = LIVE[chain.key];
    const from = feeds[i]!.agreedTo ?? state.agreed[chain.key] ?? null;
    return Promise.all([live.tail, live.check].map(async (url, j) => {
      const calls: [string, unknown[]][] = [['eth_getBlockByNumber', ['latest', false]], ['eth_getBlockByNumber', ['finalized', false]]];
      if (j === 0 && from !== null) calls.push(['eth_getBlockByNumber', [hex(from), false]]);
      const what = `${chain.key}:head:${j}`;
      const r = await rpc(what, url, calls).catch(e => { if (e instanceof Deferred) { failures.push([what, 'budget']); return null; } throw e; });
      const [latest, finalized, agreed] = (r?.out ?? []).map(x => block(x?.result));
      return { url, ms: r?.res.ms ?? null, latest: latest ?? null, finalized: finalized ?? null, agreed: agreed ?? null, from };
    }));
  }));

  // Tail: agreed+1 to the tail endpoint's head, oldest first, at the endpoint's span, halved after an error.
  // Each chain gets one request, then what it needs, then one retry while the budget lasts.
  const plan = chains.map((chain, i) => {
    const h = heads[i]![0]!;
    if (h.from === null || !h.latest || h.latest.n <= h.from) return null;
    const span = h.latest.n - h.from;
    return { from: h.from + 1, to: h.latest.n, span, need: Math.ceil(span / LIVE[chain.key].span), small: Math.ceil(span / SMALL_CAP) };
  });
  let spare = MAX_REQUESTS - requests - plan.filter(Boolean).length;
  const allowed = plan.map(p => { if (!p) return 0; const extra = Math.max(0, Math.min(spare, p.need - 1)); spare -= extra; return 1 + extra; });
  plan.forEach((p, i) => { if (p && spare > 0) { allowed[i]!++; spare--; } });
  const tails = await Promise.all(chains.map(async (chain, i) => {
    const p = plan[i];
    if (!p) return null;
    const url = LIVE[chain.key].tail;
    let span = LIVE[chain.key].span;
    const logs: { id: string; block: number; ts?: number }[] = [];
    let sent = 0, got = 0, ms = 0, to = p.from - 1, ok = false;
    for (let from = p.from; from <= p.to && sent < allowed[i]!;) {
      const end = Math.min(from + span - 1, p.to);
      const what = `${chain.key}:tail`;
      const r = await rpc(what, url, [['eth_getLogs', [{ address: ANNOUNCER, topics: [ANNOUNCEMENT_TOPIC], fromBlock: hex(from), toBlock: hex(end) }]]])
        .catch(e => { if (e instanceof Deferred) return null; throw e; });
      if (!r) break;
      sent++; got += Buffer.byteLength(r.res.text); ms += r.res.ms;
      const result = r.out?.[0]?.result;
      if (!Array.isArray(result)) { ok = false; span = Math.max(1, Math.floor(span / 2)); continue; }
      ok = true;
      for (const l of result) {
        const n = Number(BigInt(l.blockNumber));
        logs.push({ id: id({ blockNumber: n, blockHash: l.blockHash, transactionHash: l.transactionHash, logIndex: Number(BigInt(l.logIndex)) }), block: n,
          ...(l.blockTimestamp ? { ts: Number(BigInt(l.blockTimestamp)) } : {}) });
      }
      to = end;
      from = end + 1;
    }
    return { from: p.from, to, want: p.to, req: sent, bytes: got, ms, logs, ok: to >= p.from, span, small: p.small };
  }));

  const events: unknown[] = [];
  const out: Record<string, unknown> = {};
  chains.forEach((chain, i) => {
    const f = feeds[i]!, h = heads[i]!, t = tails[i];
    const top = h.map(x => x.latest).filter(Boolean).sort((x, y) => y!.n - x!.n)[0] ?? null;
    const agreedTs = h[0]!.agreed?.ts ?? null;
    events.push(...track(state, chain.key, at, t?.ok ? { from: t.from, to: t.to, logs: t.logs } : null, f.rows, f.agreedTo)
      .map(e => (state.polls === 0 ? { ...e, first: 1 } : e)));
    out[chain.key] = {
      a: f.a, b: f.b, hit: f.hit, agreed: h[0]!.from, ...(f.why ? { why: f.why } : {}),
      heads: h.map(x => (x.latest ? [x.latest.n, x.latest.ts, x.finalized?.n ?? null, x.ms] : null)),
      behind: top && h[0]!.from !== null ? [top.n - h[0]!.from, agreedTs ? top.ts - agreedTs : null] : null,
      tail: t ? [t.from, t.to, t.req, t.bytes, t.ms, t.logs.length, t.to < t.want ? 1 : 0, t.span] : null,
      [`cap${SMALL_CAP}`]: t?.small ?? null,
    };
  });

  let actions: unknown = undefined;
  if (opts.actions !== false && (!state.actionsAt || started.getTime() - Date.parse(state.actionsAt) >= DAY_MS - 600_000)) {
    const res = await send('actions', { method: 'GET', url: RUNS }).catch(() => null);
    try {
      const runs = (JSON.parse(res!.text).workflow_runs as any[]).map(r => [r.id, r.created_at, r.run_started_at, r.updated_at, r.conclusion,
        Math.round((Date.parse(r.created_at) - cronSlot(r.created_at)) / 1000), Math.round((Date.parse(r.run_started_at) - cronSlot(r.created_at)) / 1000)]);
      actions = { s: res!.status, runs };
      state.actionsAt = at;
    } catch { if (res) actions = { s: res.status }; }
  }

  state.polls++;
  const line = { v: 1, t: at, poll: state.polls, ms: now().getTime() - started.getTime(), req: requests, bytes, feed: feedHosts, chains: out,
    ...(events.length ? { events } : {}), ...(failures.length ? { fail: failures } : {}), ...(actions ? { actions } : {}) };
  return line;
}

/** Pages from the recorded feeds in the checkout (data/feed/{a,b}), so a fresh cache starts warm. */
export function checkoutSeeds(root: string) {
  const loaded = new Map<number, Promise<Map<string, string>>>();
  return (chainId: number) => {
    if (!loaded.has(chainId)) loaded.set(chainId, (async () => {
      const all = new Map<string, string>();
      for (const feed of ['a', 'b']) {
        const file = join(root, 'data/feed', feed, `${chainId}.jsonl`);
        if (existsSync(file)) for (const [k, v] of (await readPacked(file)).pages) all.set(k, v);
      }
      return all;
    })());
    return loaded.get(chainId)!;
  };
}

export function dirPages(dir: string): PageStore {
  mkdirSync(join(dir, 'p'), { recursive: true });
  return {
    get: path => (existsSync(join(dir, path)) ? readFileSync(join(dir, path), 'utf8') : undefined),
    put: (path, body) => writeFileSync(join(dir, path), body),
  };
}

if (import.meta.main) {
  const { parseArgs } = await import('node:util');
  const { values } = parseArgs({ options: { dir: { type: 'string' }, chains: { type: 'string' }, until: { type: 'string' }, record: { type: 'string' }, 'no-seeds': { type: 'boolean' } } });
  const dir = values.dir ?? process.env.FRESHNESS_LIVE_DIR ?? join(process.env.HOME ?? '.', 'erc5564-feed-live-week');
  if (values.until && Date.now() > Date.parse(values.until)) { console.log(`past ${values.until}; no poll`); process.exit(0); }
  mkdirSync(dir, { recursive: true });
  const statePath = join(dir, 'state.json');
  const state: State = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : emptyState();
  const live = liveNet();
  const exchanges: Exchange[] = [];
  // A recorded Actions response keeps only the fields poll() reads.
  const trim = (req: Req, res: Res) => (req.url !== RUNS || res.status !== 200 ? res : { ...res, text: JSON.stringify({ workflow_runs: JSON.parse(res.text).workflow_runs
    .map((r: any) => ({ id: r.id, created_at: r.created_at, run_started_at: r.run_started_at, updated_at: r.updated_at, conclusion: r.conclusion })) }) });
  const net: Net = values.record ? async req => { const res = await live(req); exchanges.push({ req, res: trim(req, res) }); return res; } : live;
  const t = new Date().toISOString();
  const line = await poll({ net, state, pages: dirPages(join(dir, 'pages')), chains: values.chains?.split(',') as Key[] | undefined,
    ...(values['no-seeds'] ? {} : { seeds: checkoutSeeds(new URL('../../', import.meta.url).pathname) }) })
    .catch(error => { appendFileSync(join(dir, 'polls.jsonl'), `${JSON.stringify({ v: 1, t, crash: String(error).slice(0, 200) })}\n`); throw error; });
  appendFileSync(join(dir, 'polls.jsonl'), `${JSON.stringify(line)}\n`);
  writeFileSync(`${statePath}.tmp`, JSON.stringify(state));
  renameSync(`${statePath}.tmp`, statePath);
  if (values.record) writeFileSync(values.record, `${JSON.stringify({ recordedAt: line.t, chains: values.chains ?? 'all', exchanges }, null, 1)}\n`);
  console.log(JSON.stringify({ t: line.t, req: line.req, fail: (line as { fail?: unknown[] }).fail?.length ?? 0 }));
}
