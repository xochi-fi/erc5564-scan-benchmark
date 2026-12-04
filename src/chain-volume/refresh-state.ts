// Weekly refresh snapshots (data/chain-volume/refresh/<date>.jsonl) and the per-chain state they add up to.
// Pure: callers load the files. The 2026-11-26 recordings stay the baseline; each snapshot adds only the
// announcements two disjoint provider sets agreed on since the previous agreed block.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseKeyed } from './retrieve.ts';

export type RefreshStatus = 'agreed' | 'disagree' | 'failed';

/** `served`: which host answered which windows (retrieve.ts ServedRun), so a miss can be traced to a provider. */
export interface RefreshSet { endpoints: string[]; head: number | null; success: boolean; failure: string | null; requests: number; count: number | null; served?: [number, number, string, number, number][] }

export interface RefreshChain {
  status: RefreshStatus;
  reason: string | null;
  fromBlock: number;
  toBlock: number | null;
  /** Timestamp of toBlock. */
  throughTime: string | null;
  /** Timestamp of the baseline's last checked block, fetched once so recent rates have a start. */
  baselineThroughTime: string | null;
  sets: RefreshSet[];
  comparison: { missing: string[]; extra: string[]; txMismatch: string[] } | null;
  /** New announcements, `block:logIndex:tx`; empty unless the sets agreed. */
  identities: string[];
  /** Timestamp of the last new announcement. */
  lastTime: string | null;
  /** Seconds per block the run measured over the last 1,000 blocks (chain configs carry stale values). */
  blockSeconds?: number;
}

/** Windows a recheck asks for its targets: one per target, or a shared one when targets fall in the same window. */
export function targetWindows(targets: string[], window: number, deployBlock = 0): Map<number, string[]> {
  const windows = new Map<number, string[]>();
  for (const key of targets) {
    const block = Number(key.split(':')[0]);
    const shared = [...windows.keys()].find(f => block >= f && block < f + window);
    const from = shared ?? Math.max(deployBlock, block - Math.floor(window / 2));
    windows.set(from, [...(windows.get(from) ?? []), key]);
  }
  return windows;
}
/** Each target of a silent recheck is asked this many times. */
export const RECHECK_ATTEMPTS = 2;
/**
 * What a counted recheck counts: answers (per target and attempt) that came back empty, the known announcements asked,
 * answers lost to errors, and the requests sent only where the snapshot recorded them, e.g. "0 of 14 answers empty for
 * 7 known announcements, each asked twice at 1,000 blocks".
 */
export const countedText = (c: { returned: number; empty: number; errors: number; window: number; requests?: number }) => {
  const asks = c.returned + c.empty + c.errors;
  return `${c.empty} of ${c.returned + c.empty} answers empty for ${asks / RECHECK_ATTEMPTS} known announcements, each asked twice at ${c.window.toLocaleString('en-US')} blocks`
    + `${c.errors ? `; ${c.errors} not answered (error)` : ''}${c.requests ? ` (${c.requests} requests)` : ''}`;
};

/** What caught a silent host; rows from before it was recorded came from the 2026-11-26 consistency check. */
export const caughtBy = (c: { caught?: string }) => c.caught ?? 'consistency check 2026-11-26';
/** A re-ask suspect is named in data only; anything a reader sees says "one endpoint" (the attribution is not proven). */
export const silentLabel = (c: { host: string; verdict: string }) => (c.verdict === 'counted' ? 'one endpoint' : c.host);
/** The kind of runner (text before the comma: "residential", "GitHub-hosted runner"); the region stays in the header. */
export const runnerKind = (vantage: string) => vantage.split(',')[0]!.trim();

/** `counted`: an intermittent host from a re-ask, reported as empty answers of those asked, not as silent or recovered. */
export type SilentVerdict = 'still silent' | 'returns all' | 'errors' | 'inconclusive' | 'counted';

export interface SilentCheck {
  chain: string; host: string; url: string; window: number;
  control: string | null;
  checks: Array<{ target: string; attempt: number; outcome: string; control: string; message: string | null }>;
  returned: number; empty: number; errors: number;
  verdict: SilentVerdict;
  /** What caught the host and when: "consistency check 2026-11-26" or "re-ask 2026-11-29". */
  caught?: string;
  /** Requests the recheck sent, recorded from 2026-12 on (a window holding several targets is asked once per attempt). */
  requests?: number;
}

/** One request's outcome. Codes and kinds as in rpc.ts; no addresses or bodies beyond a trimmed message. */
export interface CallOutcome { ok: boolean; kind: string | null; code: number | null; httpStatus: number; rateLimitHits: number }

/** Same checks from every vantage: 10 recent blocks, then the span the 2026-11-26 probe found (whole history from the deploy block). */
export interface EndpointCheck {
  chain: string; host: string;
  /** A run's own outcomes; read back from a snapshot file, their labels (outcomeLabel). */
  recent: CallOutcome | string;
  span: { blocks: number | 'whole history'; outcome: CallOutcome | string } | null;
}

/** The refresh's count against the published feed's agreed rows, both up to the lower of their two checked blocks. */
/**
 * One row per chain on every run: reconciled (same rows up to the lower checked block), differs, or skipped with the
 * reason. `behind`: blocks the feed's agreed block trails the refresh, when that is more than a day of blocks.
 */
export interface Reconciled {
  chain: string; status: 'reconciled' | 'differs' | 'skipped'; reason: string | null;
  through: number | null; refresh: number | null; feed: number | null; onlyFeed: string[]; onlyRefresh: string[]; behind: number | null;
}
export function reconcile(state: ChainState, feedKeys: string[], feedThrough: number, dayOfBlocks = Number.MAX_SAFE_INTEGER): Reconciled {
  const through = Math.min(state.throughBlock, feedThrough);
  const upTo = (keys: Iterable<string>) => [...keys].filter(k => Number(k.split(':')[0]) <= through);
  const mine = new Set(upTo(state.keys)), theirs = new Set(upTo(feedKeys));
  const onlyFeed = [...theirs].filter(k => !mine.has(k)).sort(), onlyRefresh = [...mine].filter(k => !theirs.has(k)).sort();
  // Either side more than a day of blocks behind the other: positive, the feed trails; negative, the refresh does.
  const lag = state.throughBlock - feedThrough;
  return { chain: state.chain, status: onlyFeed.length || onlyRefresh.length ? 'differs' : 'reconciled', reason: null,
    through, refresh: mine.size, feed: theirs.size, onlyFeed, onlyRefresh, behind: Math.abs(lag) > dayOfBlocks ? lag : null };
}
/** A day of blocks: from the block time a run measured, else from the two latest agreed snapshots, else the chain config. */
export function dayOfBlocks(snapshots: RefreshSnapshot[], chain: string, configSeconds: number): number {
  const entries = [...snapshots].sort((a, b) => a.date.localeCompare(b.date)).map(s => s.chains[chain]).filter((e): e is RefreshChain => e?.status === 'agreed' && e.toBlock !== null && e.throughTime !== null);
  const last = entries.at(-1), prev = entries.at(-2);
  const seconds = last?.blockSeconds
    ?? (last && prev && Date.parse(last.throughTime!) > Date.parse(prev.throughTime!) ? (Date.parse(last.throughTime!) - Date.parse(prev.throughTime!)) / 1000 / (last.toBlock! - prev.toBlock!) : configSeconds);
  return Math.round(86400 / seconds);
}
export const skipped = (chain: string, reason: string): Reconciled =>
  ({ chain, status: 'skipped', reason, through: null, refresh: null, feed: null, onlyFeed: [], onlyRefresh: [], behind: null });

export interface RefreshSnapshot {
  kind: 'chain-volume-refresh';
  version: 1;
  date: string;
  measuredAt: string;
  runner: string;
  /** Where the requests came from, e.g. "residential, Europe" or "GitHub-hosted runner, Azure eastus". Never an IP address. */
  vantage: string;
  userAgent: string;
  chains: Record<string, RefreshChain>;
  silent: SilentCheck[];
  endpoints: EndpointCheck[];
  /** Per chain, the count against the published feed's, and which copy of the feed was read. */
  reconcile?: Reconciled[];
  feed?: string;
}

export interface Baseline {
  chain: string; toBlock: number; count: number; identities: string[];
  firstBlock: number; firstTime: string; lastBlock: number; lastTime: string; measuredAt: string;
  /** Count of the recorded backfill alone, before agreed rechecks; `rechecked` announcements they added. */
  recorded: number; rechecked: number;
}

/** canonical/recheck-<chain>-<from>-<to>.json (bun run chain-volume:recheck): one range of a baseline fetched again by two disjoint endpoint sets. */
export const RECHECK_PREFIX = 'recheck-';
export interface Recheck {
  kind: 'chain-volume-recheck'; chain: string; measuredAt: string; runner: string; vantage: string; userAgent: string; reason: string;
  fromBlock: number; toBlock: number; excluded: string[]; status: 'agreed' | 'disagree' | 'failed';
  sets: { endpoints: string[]; success: boolean; failure: string | null; requests: number; count: number; served: [number, number, string, number, number][] }[];
  comparison: { missing: string[]; extra: string[]; txMismatch: string[] } | null;
  identities: string[];
}
/** reask/<chain>-<date>.json (bun run chain-volume:reask): answers around known announcements; rows for a host that answered short or empty, counts for the rest. */
export const REASK_DIR = 'reask';
export type ReaskAnswer = [host: string, at: string, kind: 'target' | 'control', fromBlock: number, window: number, known: number, outcome: 'complete' | 'short' | 'empty' | `error: ${string}`];
/** Counted answers of a host with no short or empty one: [host, target or control, window, answered, errors, error kinds]. */
export type ReaskCount = [host: string, kind: 'target' | 'control', window: number, answered: number, errors: number, errorKinds: string];
/**
 * `answers`: every answer of a host that answered short or empty somewhere; `counts`: the rest, as counts per host, kind
 * and window. Both feed the same tally.
 */
export interface Reask {
  kind: 'chain-volume-reask'; chain: string; measuredAt: string; runner: string; vantage: string; userAgent: string; reason: string;
  targets: number[]; controls: number[]; answers: ReaskAnswer[]; counts?: ReaskCount[];
}
/** Keep rows only for hosts that answered short or empty; count the others. The tally is unchanged (tested). */
export function compactReask(r: Reask): Reask {
  const missers = new Set(r.answers.filter(a => a[5] > 0 && (a[6] === 'empty' || a[6] === 'short')).map(a => a[0]));
  const counts = new Map<string, ReaskCount>();
  for (const [host, , kind, , window, known, outcome] of r.answers) {
    if (missers.has(host) || known === 0) continue;
    const key = `${host}|${kind}|${window}`;
    const c = counts.get(key) ?? [host, kind, window, 0, 0, ''];
    if (outcome.startsWith('error')) { c[4]++; c[5] = [...new Set([...c[5].split(',').filter(Boolean), outcome.replace(/^error: /, '')])].join(','); } else c[3]++;
    counts.set(key, c);
  }
  return { ...r, answers: r.answers.filter(a => missers.has(a[0])), counts: [...(r.counts ?? []), ...counts.values()] };
}
export function loadReasks(dir: string, chain: string): Reask[] {
  const folder = join(dir, REASK_DIR);
  if (!existsSync(folder)) return [];
  return readdirSync(folder).filter(name => name.startsWith(`${chain}-`) && name.endsWith('.json')).sort()
    .map(name => readJson(join(folder, name)) as Reask);
}
/** Per host and window: answers on log-bearing windows, and how many were empty or short without an error. */
export function reaskTally(reask: Reask) {
  const rows = new Map<string, { host: string; window: number; kind: string; asked: number; missed: number; errors: number; kinds: string }>();
  const at = (host: string, window: number, kind: string) => {
    const key = `${host}|${window}|${kind}`;
    const row = rows.get(key) ?? { host, window, kind, asked: 0, missed: 0, errors: 0, kinds: '' };
    rows.set(key, row);
    return row;
  };
  for (const [host, , kind, , window, known, outcome] of reask.answers) {
    if (known === 0) continue;
    const row = at(host, window, kind);
    row.asked++;
    if (outcome === 'empty' || outcome === 'short') row.missed++;
    if (outcome.startsWith('error')) { row.errors++; row.kinds = [...new Set([...row.kinds.split(',').filter(Boolean), outcome.replace(/^error: /, '')])].join(','); }
  }
  for (const [host, kind, window, answered, errors, kinds] of reask.counts ?? []) {
    const row = at(host, window, kind);
    row.asked += answered + errors;
    row.errors += errors;
    row.kinds = [...new Set([...row.kinds.split(',').filter(Boolean), ...kinds.split(',').filter(Boolean)])].join(',');
  }
  return [...rows.values()];
}
/** Per host: answers (errors are not answers) and short or empty ones near the missed rows and elsewhere. */
export function reaskCounts(reask: Reask) {
  const t = reaskTally(reask);
  const hosts = [...new Set(t.map(x => x.host))].map(host => {
    const sum = (kind: string, f: 'asked' | 'missed' | 'errors') => t.filter(x => x.host === host && x.kind === kind).reduce((n, x) => n + x[f], 0);
    const nearAnswered = sum('target', 'asked') - sum('target', 'errors'), elseAnswered = sum('control', 'asked') - sum('control', 'errors');
    return { host, nearAnswered, nearMissed: sum('target', 'missed'), elseAnswered, elseMissed: sum('control', 'missed'),
      answered: nearAnswered + elseAnswered, errors: sum('target', 'errors') + sum('control', 'errors'),
      windows: [...new Set(t.filter(x => x.host === host).map(x => x.window))].sort((a, b) => a - b),
      kinds: [...new Set(t.filter(x => x.host === host).flatMap(x => x.kinds.split(',').filter(Boolean)))].map(k => (k === 'rate-limit' ? 'rate-limited' : k)).join(', ') };
  });
  const sizes = [...new Set(t.map(x => x.window))].sort((a, b) => a - b);
  return { hosts, missers: hosts.filter(h => h.nearMissed > 0 && h.nearAnswered > 0).map(h => h.host), windows: sizes.map(w => w.toLocaleString('en-US')).join(', ') };
}
/**
 * Hosts a re-ask caught answering a log-bearing window near the missed rows short or empty: the weekly refresh leaves
 * them out of its endpoint sets and rechecks them each week, at the largest such window, for those targets.
 * `date`: the first re-ask that caught the host.
 */
export function reaskSuspects(dir: string, chain: string): { host: string; window: number; targets: string[]; date: string }[] {
  const out = new Map<string, { host: string; window: number; targets: string[]; date: string }>();
  const known = loadBaseline(dir, chain).identities.map(r => r.split(':').slice(0, 2).join(':'));
  for (const reask of loadReasks(dir, chain)) {
    for (const row of reaskTally(reask).filter(r => r.kind === 'target' && r.missed > 0)) {
      const prev = out.get(row.host);
      const keys = known.filter(k => reask.targets.includes(Number(k.split(':')[0])));
      out.set(row.host, { host: row.host, window: Math.max(prev?.window ?? 0, row.window), targets: [...new Set([...(prev?.targets ?? []), ...keys])], date: prev?.date ?? reask.measuredAt.slice(0, 10) });
    }
  }
  return [...out.values()];
}

export function loadRechecks(dir: string, chain: string): Recheck[] {
  const folder = join(dir, 'canonical');
  return readdirSync(folder).filter(name => name.startsWith(`${RECHECK_PREFIX}${chain}-`) && name.endsWith('.json')).sort()
    .map(name => readJson(join(folder, name)) as Recheck);
}

export interface ChainState {
  chain: string;
  count: number;
  throughBlock: number;
  throughTime: string | null;
  firstTime: string;
  lastBlock: number;
  lastTime: string;
  newSinceBaseline: number;
  baselineThroughTime: string | null;
  /** The newest snapshot's entry for this chain, agreed or not. */
  latest: (RefreshChain & { date: string }) | null;
  /** Every counted announcement as block:logIndex, for reconciling against the feed. */
  keys: Set<string>;
}

const MONTH_MS = 30.44 * 86400_000;

/** Baseline plus every agreed increment, in date order. A gap or overlap between increments is an error. */
export function chainState(baseline: Baseline, snapshots: RefreshSnapshot[]): ChainState {
  const keys = new Set(baseline.identities.map(row => parseKeyed(row).key));
  const state: ChainState = {
    chain: baseline.chain, count: baseline.count, throughBlock: baseline.toBlock, throughTime: null,
    firstTime: baseline.firstTime, lastBlock: baseline.lastBlock, lastTime: baseline.lastTime,
    newSinceBaseline: 0, baselineThroughTime: null, latest: null, keys,
  };
  for (const snapshot of [...snapshots].sort((a, b) => a.date.localeCompare(b.date))) {
    const entry = snapshot.chains[baseline.chain];
    if (entry === undefined) continue;
    state.latest = { ...entry, date: snapshot.date };
    state.baselineThroughTime ??= entry.baselineThroughTime;
    if (entry.status !== 'agreed' || entry.toBlock === null) continue;
    if (entry.fromBlock !== state.throughBlock + 1) {
      throw new Error(`refresh ${snapshot.date} ${baseline.chain}: starts at ${entry.fromBlock}, expected ${state.throughBlock + 1}`);
    }
    for (const row of entry.identities) {
      const parsed = parseKeyed(row);
      if (parsed.blockNumber < entry.fromBlock || parsed.blockNumber > entry.toBlock) throw new Error(`refresh ${snapshot.date} ${baseline.chain}: ${row} outside its range`);
      if (keys.has(parsed.key)) continue;
      keys.add(parsed.key);
      state.count++;
      state.newSinceBaseline++;
      state.lastBlock = parsed.blockNumber;
      if (entry.lastTime !== null) state.lastTime = entry.lastTime;
    }
    state.throughBlock = entry.toBlock;
    state.throughTime = entry.throughTime;
  }
  return state;
}

/** Announcements per 30.44-day month, first announcement to the last checked block. */
export const statePerMonth = (state: ChainState): number | null =>
  state.throughTime === null ? null : state.count / ((Date.parse(state.throughTime) - Date.parse(state.firstTime)) / MONTH_MS);

/** Announcements per day since the baseline's last checked block. */
export function stateSinceBaseline(state: ChainState): { days: number; perDay: number } | null {
  if (state.throughTime === null || state.baselineThroughTime === null) return null;
  const days = (Date.parse(state.throughTime) - Date.parse(state.baselineThroughTime)) / 86400_000;
  return days > 0 ? { days, perDay: state.newSinceBaseline / days } : null;
}

/** One operator behind several hostnames (gateway.tenderly.co and base.gateway.tenderly.co) counts once. */
export function providerKey(host: string): string {
  return host.split('.').slice(-2).join('.');
}

/** Two endpoint sets with no provider in common, alternating down a preference-ordered list. */
export function disjointSets(hosts: Array<{ url: string; host: string }>, perSet: number): [string[], string[]] {
  const providers = [...new Set(hosts.map(entry => providerKey(entry.host)))];
  const sets: [string[], string[]] = [[], []];
  providers.forEach((provider, i) => {
    const target = sets[i % 2]!;
    for (const entry of hosts) if (providerKey(entry.host) === provider && target.length < perSet) target.push(entry.url);
  });
  return sets;
}

/** Hosts caught answering [] or short for a known announcement: the 2026-11-26 consistency check, or a later re-ask (reask/). */
export function silentHosts(dir: string, chain: string): Map<string, string> {
  const out = new Map<string, string>();
  const path = join(dir, 'consistency', `${chain}.json`);
  if (existsSync(path)) {
    const file = readJson(path);
    for (const e of file.endpoints.filter((x: any) => x.empty > 0)) out.set(e.host, `consistency check ${String(file.measuredAt).slice(0, 10)}`);
  }
  for (const s of reaskSuspects(dir, chain)) if (!out.has(s.host)) out.set(s.host, `re-ask ${s.date}`);
  return out;
}

/**
 * Chains whose automatic split cannot work: on Base, with the re-ask suspect left out, the split puts both 1,000-block
 * providers in one set and leaves only rate-limited or narrow endpoints in the other, which cannot cover a week of Base
 * within the request budget. Each set here leads with a working 1,000-block provider.
 */
export const FIXED_SETS: Record<string, [string[], string[]]> = {
  base: [['base.gateway.tenderly.co', 'gateway.tenderly.co'], ['base.rpc.sentio.xyz']],
};
interface ProbeEndpoint { url: string; host: string; status: string; servesDeployBlock: boolean | null; firstLogReturned: boolean | null; range: { maxOk: number; unbounded: boolean } | null; latency: { medianMs: number | null } }
export const probeSpan = (e: Pick<ProbeEndpoint, 'range'>) => (e.range?.unbounded ? Number.MAX_SAFE_INTEGER : e.range?.maxOk ?? 0);
/**
 * The two endpoint sets the chain-volume refresh and recheck use (sender-lookup ranks its own): endpoints that served
 * the deploy block, widest span first, silent and suspect hosts and `exclude` left out, split so no provider is in both;
 * FIXED_SETS where the split cannot work.
 */
export function refreshSets(dir: string, chain: string, perSet: number, exclude: string[] = []): { sets: [string[], string[]]; fixed: boolean } {
  const probe = readJson(join(dir, 'probe', `${chain}.json`)) as { endpoints: ProbeEndpoint[] };
  const silent = silentHosts(dir, chain);
  const ranked = probe.endpoints
    .filter(e => e.status === 'usable' && e.servesDeployBlock === true && e.firstLogReturned !== false && !silent.has(e.host)
      && !exclude.some(x => providerKey(x) === providerKey(e.host)))
    .sort((a, b) => probeSpan(b) - probeSpan(a) || (a.latency.medianMs ?? 1e9) - (b.latency.medianMs ?? 1e9));
  const fixed = FIXED_SETS[chain];
  if (fixed) {
    const url = (host: string) => ranked.find(e => e.host === host)?.url ?? (() => { throw new Error(`${chain}: fixed set host ${host} is not usable`); })();
    return { sets: [fixed[0].map(url), fixed[1].map(url)], fixed: true };
  }
  return { sets: disjointSets(ranked.map(e => ({ url: e.url, host: e.host })), perSet), fixed: false };
}

/** Verdict for one silent host: compare its answer per target with a control endpoint's answer for the same window. */
export function silentVerdict(checks: SilentCheck['checks']): SilentVerdict {
  const comparable = checks.filter(check => check.control === 'returned');
  if (comparable.length === 0) return 'inconclusive';
  if (comparable.some(check => check.outcome === 'empty')) return 'still silent';
  if (comparable.every(check => check.outcome === 'returned')) return 'returns all';
  return 'errors';
}

// ---- vantage comparison -------------------------------------------------------

/** An endpoint answered getLogs, rate-limit retries along the way included ("OK, 1× 429"). */
export const answered = (o: CallOutcome | string) => (typeof o === 'string' ? o.startsWith('OK') : o.ok);
export const outcomeLabel = (o: CallOutcome | string) => typeof o === 'string' ? o :
  `${o.ok ? 'OK' : `${o.kind ?? 'error'}${o.code !== null ? ` ${o.code}` : ''}${o.httpStatus !== 200 && o.httpStatus !== 0 ? ` (HTTP ${o.httpStatus})` : ''}`}${o.rateLimitHits > 0 ? `, ${o.rateLimitHits}× 429` : ''}`;

export interface VantageRow { chain: string; host: string; measure: string; cells: string[] }

/**
 * The newest snapshot per vantage, oldest vantage first, and the checks whose results differ between them.
 * Fewer than two vantages: no rows.
 */
export function vantageComparison(snapshots: RefreshSnapshot[]): { columns: Array<{ vantage: string; date: string }>; rows: VantageRow[] } {
  // One column per runner kind (residential, GitHub-hosted runner): a new cloud region is the same kind, not a new column.
  // A trimmed snapshot (no endpoint lines) cannot stand for its kind: it would read as every check "not checked".
  const latest = new Map<string, RefreshSnapshot>();
  for (const snapshot of [...snapshots].sort((a, b) => a.date.localeCompare(b.date))) if (snapshot.vantage && snapshot.endpoints.length) latest.set(runnerKind(snapshot.vantage), snapshot);
  const picked = [...latest.values()];
  const columns = picked.map(s => ({ vantage: s.vantage, date: s.date }));
  if (picked.length < 2) return { columns, rows: [] };
  // Rows are keyed by the real host; a counted host gets its label only when printed.
  const cells = new Map<string, { chain: string; host: string; measure: string; cells: string[] }>();
  const counted = new Set<string>();
  const put = (i: number, chain: string, host: string, measure: string, value: string) => {
    const key = `${chain}\u0000${host}\u0000${measure}`;
    const row = cells.get(key) ?? { chain, host, measure, cells: picked.map(() => 'not checked') };
    row.cells[i] = value;
    cells.set(key, row);
  };
  picked.forEach((snapshot, i) => {
    for (const e of snapshot.endpoints) {
      put(i, e.chain, e.host, 'getLogs, 10 recent blocks', outcomeLabel(e.recent));
      if (e.span) put(i, e.chain, e.host, `getLogs, recorded span (${typeof e.span.blocks === 'number' ? e.span.blocks.toLocaleString('en-US') : e.span.blocks})`, outcomeLabel(e.span.outcome));
    }
    for (const c of snapshot.silent) {
      if (c.verdict === 'counted') counted.add(`${c.chain}\u0000${c.host}`);
      put(i, c.chain, c.host, 'silent recheck', c.verdict === 'counted' ? `${c.empty} of ${c.returned + c.empty} answers empty` : c.verdict);
    }
  });
  // Several counted hosts on one chain are numbered in a stable (host) order so their rows stay apart.
  const label = (chain: string, host: string) => {
    if (!counted.has(`${chain}\u0000${host}`)) return host;
    const same = [...counted].filter(k => k.startsWith(`${chain}\u0000`)).sort();
    return same.length > 1 ? `one endpoint (${same.indexOf(`${chain}\u0000${host}`) + 1} of ${same.length})` : 'one endpoint';
  };
  const rows = [...cells.values()].filter(row => new Set(row.cells).size > 1).map(row => ({ ...row, host: label(row.chain, row.host) }));
  return { columns, rows };
}

// ---- loading ------------------------------------------------------------------

const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8'));

/** The recorded full-history retrieval a chain's count comes from: parallel where it reached head, else probe-informed. */
export function loadBaseline(dir: string, chain: string): Baseline {
  const path = (strategy: string) => join(dir, 'canonical', `retrieve-${chain}-${strategy}.json`);
  const parallel = existsSync(path('parallel')) ? readJson(path('parallel')) : null;
  const file = parallel?.result.success ? parallel : readJson(path('probe-informed'));
  const r = file.result;
  // Agreed rechecks add what the backfill missed in their range; a recheck never removes an announcement.
  const identities: string[] = [...file.identities];
  const keys = new Set(identities.map(row => parseKeyed(row).key));
  for (const recheck of loadRechecks(dir, chain).filter(x => x.status === 'agreed')) {
    // Agreed means two sets, both complete, with the same rows: check it rather than trust the label.
    if (recheck.sets?.length !== 2 || recheck.sets.some(set => !set.success || set.count !== recheck.identities.length)) throw new Error(`recheck ${chain} ${recheck.fromBlock}-${recheck.toBlock}: marked agreed, but its sets do not agree`);
    for (const row of recheck.identities) {
      const parsed = parseKeyed(row);
      if (parsed.blockNumber < recheck.fromBlock || parsed.blockNumber > recheck.toBlock || parsed.blockNumber > r.toBlock) throw new Error(`recheck ${chain}: ${row} outside its range`);
      // First and last announcement (and their times) come from the backfill; a recheck has no timestamps to move them.
      if (parsed.blockNumber < r.firstBlock || parsed.blockNumber > r.lastBlock) throw new Error(`recheck ${chain}: ${row} outside the backfill's first-last span; record its time first`);
      if (!keys.has(parsed.key)) { keys.add(parsed.key); identities.push(row); }
    }
  }
  const order = (row: string) => row.split(':').slice(0, 2).map(Number) as [number, number];
  identities.sort((x, y) => order(x)[0] - order(y)[0] || order(x)[1] - order(y)[1]);
  return {
    chain, toBlock: r.toBlock, count: identities.length, identities, firstBlock: r.firstBlock, firstTime: r.firstTime,
    lastBlock: r.lastBlock, lastTime: r.lastTime, measuredAt: file.measuredAt, recorded: r.count, rechecked: identities.length - r.count,
  };
}

export const REFRESH_DIR = 'refresh';

/**
 * A snapshot on disk, refresh/<date>.jsonl: a header line, then one line per chain, silent host, feed check and endpoint.
 * A chain line keeps each set's served runs, and the differing rows when the sets did not agree.
 */
export function formatSnapshot(s: RefreshSnapshot): string {
  const lines: unknown[] = [{ kind: s.kind, version: 2, date: s.date, measuredAt: s.measuredAt, runner: s.runner, vantage: s.vantage, userAgent: s.userAgent, ...(s.feed ? { feed: s.feed } : {}) }];
  for (const [chain, c] of Object.entries(s.chains)) {
    // A set is [hosts, requests, logs, served runs]; a chain the sets did not agree on keeps the rows that differed.
    lines.push({ chain, status: c.status, reason: c.reason, fromBlock: c.fromBlock, toBlock: c.toBlock, throughTime: c.throughTime,
      baselineThroughTime: c.baselineThroughTime, lastTime: c.lastTime, ...(c.blockSeconds ? { blockSeconds: Number(c.blockSeconds.toFixed(4)) } : {}),
      sets: c.sets.map(set => [set.endpoints.join(' '), set.requests, set.count, ...(set.served ? [set.served] : [])]),
      ...(c.status !== 'agreed' && c.comparison ? { comparison: c.comparison } : {}), identities: c.identities });
  }
  for (const c of s.silent) lines.push({ silent: [c.chain, c.host, c.verdict, c.returned, c.empty, c.errors, c.control, ...(c.caught ? [c.caught, c.window, ...(c.requests ? [c.requests] : [])] : [])] });
  for (const r of s.reconcile ?? []) lines.push({ reconcile: [r.chain, r.status, r.reason, r.through, r.refresh, r.feed, r.onlyFeed, r.onlyRefresh, r.behind] });
  for (const e of s.endpoints) lines.push({ endpoint: [e.chain, e.host, outcomeLabel(e.recent), e.span?.blocks ?? null, e.span ? outcomeLabel(e.span.outcome) : null] });
  return `${lines.map(line => JSON.stringify(line)).join('\n')}\n`;
}
export function parseSnapshot(text: string): RefreshSnapshot {
  const [head, ...rows] = text.trim().split('\n').map(line => JSON.parse(line));
  const snapshot: RefreshSnapshot = { ...head, version: 1, kind: 'chain-volume-refresh', chains: {}, silent: [], endpoints: [] };
  for (const row of rows) {
    if (row.chain !== undefined) {
      const { chain, sets, comparison, ...rest } = row;
      snapshot.chains[chain] = { ...rest, comparison: comparison ?? null,
        sets: (sets as [string, number, number | null, RefreshSet['served']?][]).map(([endpoints, requests, count, served]) =>
          ({ endpoints: endpoints.split(' ').filter(Boolean), head: null, success: count !== null, failure: null, requests, count, ...(served ? { served } : {}) })) };
    } else if (row.silent !== undefined) {
      // Rows written before `caught` was recorded came from the 2026-11-26 consistency check (caughtBy); kept as written.
      const [chain, host, verdict, returned, empty, errors, control, caught, window, requests] = row.silent;
      snapshot.silent.push({ chain, host, url: '', window: window ?? 0, control, checks: [], returned, empty, errors, verdict, ...(caught ? { caught } : {}), ...(requests ? { requests } : {}) });
    } else if (row.reconcile !== undefined) {
      const [chain, status, reason, through, refresh, feed, onlyFeed, onlyRefresh, behind] = row.reconcile;
      (snapshot.reconcile ??= []).push({ chain, status, reason, through, refresh, feed, onlyFeed, onlyRefresh, behind });
    } else if (row.endpoint !== undefined) {
      const [chain, host, recent, blocks, span] = row.endpoint;
      snapshot.endpoints.push({ chain, host, recent, span: span === null ? null : { blocks, outcome: span } });
    }
  }
  return snapshot;
}

/**
 * An older snapshot keeps the lines the counts, the feed check and the recheck tallies read (header, chains, silent
 * hosts, feed check); per-endpoint lines stay only in each vantage's newest snapshot that has them, so the vantage
 * comparison always has one whole snapshot per vantage.
 */
export const trimSnapshot = (text: string) => `${text.trim().split('\n').filter(line => !line.startsWith('{"endpoint"')).join('\n')}\n`;
const hasEndpoints = (text: string) => text.split('\n').some(line => line.startsWith('{"endpoint"'));
/** Trims every snapshot in refresh/ except each runner kind's newest with endpoint lines. Returns the files it rewrote. */
export function trimOlderSnapshots(dir: string): string[] {
  const folder = join(dir, REFRESH_DIR);
  if (!existsSync(folder)) return [];
  const files = readdirSync(folder).filter(f => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort().map(name => {
    const text = readFileSync(join(folder, name), 'utf8');
    return { name, text, vantage: runnerKind(JSON.parse(text.split('\n', 1)[0]!).vantage as string) };
  });
  const keep = new Map<string, string>();
  for (const f of files) if (hasEndpoints(f.text)) keep.set(f.vantage, f.name);
  const rewritten: string[] = [];
  for (const f of files) {
    if (keep.get(f.vantage) === f.name || !hasEndpoints(f.text)) continue;
    writeFileSync(join(folder, f.name), trimSnapshot(f.text));
    rewritten.push(f.name);
  }
  return rewritten;
}

/** Dated snapshots, oldest first; `before` (YYYY-MM-DD) drops that date and later. */
export function loadSnapshots(dir: string, before?: string): RefreshSnapshot[] {
  const folder = join(dir, REFRESH_DIR);
  if (!existsSync(folder)) return [];
  // A dated .json is the old format (a refresh run from code before the compact one): convert it, never skip it.
  const legacy = readdirSync(folder).filter(name => /^\d{4}-\d{2}-\d{2}\.json$/.test(name));
  if (legacy.length) throw new Error(`${folder}: ${legacy.join(', ')} in the old format; convert with formatSnapshot to <date>.jsonl`);
  return readdirSync(folder).filter(name => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)).sort()
    .filter(name => before === undefined || name.slice(0, 10) < before)
    .map(name => parseSnapshot(readFileSync(join(folder, name), 'utf8')));
}
