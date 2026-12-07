// Loads recorded results from data/ for `bun run figures` and `bun run tables`.
// Everything here reads committed files only; nothing touches the network.
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readRecorded } from '../sender-lookup/record.ts';
import { readNameLookup } from '../name-lookup/record.ts';
import { median } from '../shared/stats.ts';
import { chainState, loadBaseline, loadSnapshots, type ChainState, type RefreshSnapshot } from '../chain-volume/refresh-state.ts';
import { norm, runsOf } from '../device-bench/recorded.ts';
import { expand as expandSpends, type SpendSummary } from '../stealth-gas/spends.ts';
import { MAX_WORKERS } from '../chain-volume/run.ts';
import { PACING_MS as RECOVERY_PACING } from '../rpc-recovery/config.ts';
import { PACING_MS as RESCAN_PACING } from '../seed-recovery/base-scan.ts';
import { complete as completeRound, summarize } from '../shared-feed/compare.ts';
import { readSamples, type Request } from '../shared-feed/remote-format.ts';

export const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const path = (relative: string) => `${ROOT}${relative}`;

export type Row = Record<string, string>;

/** RFC 4180 CSV: quoted fields, doubled quotes, no embedded newlines in this repo's files. */
export function parseCsv(text: string): Row[] {
  const parseLine = (line: string): string[] => {
    const cells: string[] = [];
    let cell = '';
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i]!;
      if (quoted) {
        if (c === '"' && line[i + 1] === '"') { cell += '"'; i++; }
        else if (c === '"') quoted = false;
        else cell += c;
      } else if (c === '"') quoted = true;
      else if (c === ',') { cells.push(cell); cell = ''; }
      else cell += c;
    }
    cells.push(cell);
    return cells;
  };
  const [header, ...lines] = text.split('\n').filter(line => line.length > 0).map(parseLine);
  if (!header) return [];
  return lines.map(cells => Object.fromEntries(header.map((key, i) => [key, cells[i] ?? ''])));
}

export const readCsv = (relative: string) => parseCsv(readFileSync(path(relative), 'utf8'));
export const readJson = <T = any>(relative: string): T => JSON.parse(readFileSync(path(relative), 'utf8')) as T;

export const num = (value: string | undefined): number | null =>
  value === undefined || value === '' ? null : Number(value);

/** Median, min and max of a non-empty sample list. */
export function spreadOf(values: readonly number[]) {
  if (values.length === 0) throw new Error('empty sample list');
  return { median: median(values)!, min: Math.min(...values), max: Math.max(...values) };
}

// ---- scan cost ----------------------------------------------------------------

export interface ScanHost { host: string; cpu: string; before: number; after: number; million: number }
export function scanCost(): ScanHost[] {
  const rows = readCsv('data/scan-cost/results.csv');
  const hosts = [...new Set(rows.map(r => r.host!))];
  return hosts.map(host => {
    const get = (observation: string) => {
      const row = rows.find(r => r.host === host && r.observation === observation);
      if (!row) throw new Error(`scan-cost: ${host} has no ${observation}`);
      return Number(row.scan_seconds);
    };
    return { host, cpu: rows.find(r => r.host === host)!.cpu!, before: get('control_before'), after: get('control_after'), million: get('million_run') };
  });
}

// ---- paged discovery ----------------------------------------------------------

export const pagedRepeat = () => readCsv('data/paged-discovery/repeat.csv');
export const pagedBatched = () => readCsv('data/paged-discovery/batched.csv');
export const pagedSingle = () => readCsv('data/paged-discovery/single-run.csv');
/** Crypto-engine 100k controls bracketing a paged-discovery run, in seconds. */
export const pagedControls = (dir: string) => readFileSync(path(`data/paged-discovery/${dir}/controls.jsonl`), 'utf8').trim().split('\n')
  .map(line => JSON.parse(line)).map(c => ({ label: c.label as string, seconds: (c.scanMs as number) / 1000 }));

// ---- chain volume -------------------------------------------------------------

export const STRATEGIES = ['list-order', 'probe-informed', 'parallel'] as const;
export type Strategy = typeof STRATEGIES[number];
export interface ChainRun { strategy: Strategy; success: boolean; requests: number; seconds: number; count: number }
export interface Chain { chain: string; canonical: number; umbra: number | null; umbraAt: string | null; umbraChecked: boolean; runs: ChainRun[] }

export const CHAIN_LABELS: Record<string, string> = {
  ethereum: 'Ethereum', base: 'Base', arbitrum: 'Arbitrum One', optimism: 'OP Mainnet',
  gnosis: 'Gnosis', polygon: 'Polygon PoS', sepolia: 'Sepolia',
};

export function chainVolume(): Chain[] {
  return readCsv('data/chain-volume/summary.csv').map(row => {
    const runs = STRATEGIES.flatMap((strategy): ChainRun[] => row[`${strategy}:requests`] ? [{
      strategy,
      success: row[`${strategy}:success`] === 'true',
      requests: Number(row[`${strategy}:requests`]),
      seconds: Number(row[`${strategy}:seconds`]),
      count: Number(row[`${strategy}:count`]),
    }] : []);
    // The canonical count is the full-history count of a run that reached head.
    const complete = runs.filter(run => run.success);
    if (complete.length === 0) throw new Error(`chain-volume: no complete run for ${row.chain}`);
    const counts = new Set(complete.map(run => run.count));
    if (counts.size !== 1) throw new Error(`chain-volume: complete runs disagree for ${row.chain}`);
    let umbra: number | null = null, umbraAt: string | null = null, umbraChecked = false;
    for (const strategy of ['probe-informed', 'parallel']) {
      try {
        const file = readJson(`data/chain-volume/umbra/retrieve-${row.chain}-${strategy}.json`);
        if (file.result.success) { umbra = file.result.count; umbraAt = file.measuredAt; umbraChecked = file.comparison?.exact === true; }
      } catch { /* not run for this strategy */ }
    }
    return { chain: row.chain!, canonical: [...counts][0]!, umbra, umbraAt, umbraChecked, runs };
  });
}

/** A recorded full-history retrieval of the canonical Announcer, or null if that strategy was not run. */
export function chainRetrieval(chain: string, strategy: string): any | null {
  try { return readJson(`data/chain-volume/canonical/retrieve-${chain}-${strategy}.json`); } catch { return null; }
}
/** The complete retrieval a chain's count comes from: parallel where it reached head, else probe-informed. */
export function bestRetrieval(chain: string): any {
  const parallel = chainRetrieval(chain, 'parallel');
  return parallel?.result.success ? parallel : chainRetrieval(chain, 'probe-informed');
}
/** Announcements per 30.44-day month, first announcement to measurement, as in report.ts. */
export const perMonth = (retrieval: any) =>
  retrieval.result.count / ((Date.parse(retrieval.measuredAt) - Date.parse(retrieval.result.firstTime)) / (30.44 * 86400_000));

/** Parallel Base retrieval: one worker per host, up to the retrieval's cap. */
export const PARALLEL_WORKERS = MAX_WORKERS;
/** A chain's backfill by requests and summed request time; paced wall time and the idle share of worker time are secondary. */
export function backfillCost(chain: string) {
  const run = bestRetrieval(chain);
  const workers = run.strategy === 'parallel' ? PARALLEL_WORKERS : 1;
  return { measuredAt: run.measuredAt as string, strategy: run.strategy as string, requests: run.result.requests as number, requestMs: run.result.fetchMs as number,
    wallMs: run.result.totalMs as number, workers };
}

/** Weekly refresh: the 2026-11-26 baseline plus every agreed increment in data/chain-volume/refresh/. */
export const refreshSnapshots = (): RefreshSnapshot[] => loadSnapshots(path('data/chain-volume'));
/** The 2026-11-26 baseline: the recorded backfill plus any agreed recheck of a range it missed. */
export const chainBaseline = (chain: string) => loadBaseline(path('data/chain-volume'), chain);
export const chainLatest = (chain: string): ChainState => chainState(loadBaseline(path('data/chain-volume'), chain), refreshSnapshots());

/** The published feed's agreed counts (data/feed/verify.json, re-seeded from the `feed` branch) and when its last build finished. */
export function feedAgreed(): { at: string; counts: Map<string, number>; since: Map<string, string> } {
  const verify = readJson<{ chain: string; agreedAnnouncements: number | null; pending: boolean; advancedAt?: string | null }[]>('data/feed/verify.json');
  const at = ['a', 'b'].map(f => readJson(`data/feed/published-build-${f}.json`).finishedAt as string).sort().at(-1)!;
  const agreed = verify.filter(r => !r.pending && r.agreedAnnouncements !== null);
  // A chain whose agreed block stopped moving (src/feed/age.ts) is dated when it last moved, not by the latest build.
  return { at, counts: new Map(agreed.map(r => [r.chain, r.agreedAnnouncements!])), since: new Map(agreed.filter(r => r.advancedAt).map(r => [r.chain, r.advancedAt!])) };
}
export interface ChainCount { chain: string; count: number; at: string; firstTime: string; source: 'refresh' | 'feed'; refresh: number; feed: number | null }
/**
 * Best known announcement count per chain: the larger of the refresh state and the feed's agreed count. Both count only
 * announcements two disjoint provider sets agreed on, so each is a lower bound. `at` is the chosen source's date.
 */
export function chainCount(chain: string, feed = feedAgreed()): ChainCount {
  const state = chainLatest(chain);
  const refresh = { count: state.count, at: state.throughTime ?? state.lastTime };
  const agreed = feed.counts.get(chain) ?? null;
  const pick = agreed !== null && agreed > refresh.count ? { count: agreed, at: feed.since.get(chain) ?? feed.at, source: 'feed' as const } : { ...refresh, source: 'refresh' as const };
  return { chain, ...pick, firstTime: state.firstTime, refresh: refresh.count, feed: agreed };
}

/** Consistency recheck: per endpoint, the outcome of each attempt at each known announcement. */
export interface ConsistencyEndpoint { chain: string; host: string; checks: { target: string; outcome: string }[] }
export const consistency = (chain: string): ConsistencyEndpoint[] =>
  readJson(`data/chain-volume/consistency/${chain}.json`).endpoints.map((e: any) => ({ chain, host: e.host, checks: e.checks }));

// ---- browser discovery --------------------------------------------------------

export const browserSamples = () => readCsv('data/browser-discovery/samples.csv');

// ---- RPC recovery -------------------------------------------------------------

export interface RecoveryRun {
  name: string; mode: string; requests: number; fallbackWindows: number; finalNext: number;
  observed: number; missing: number; committedMissing: number | null; unprocessedExpected: number | null;
  stop: string | null; catchUpMs: number | null; elapsedMs: number;
}
export const recoveryRuns = () => readJson<RecoveryRun[]>('data/rpc-recovery/summary.json');
export const recoveryRun = (name: string, mode: string) => {
  const run = recoveryRuns().find(r => r.name === name && r.mode === mode);
  if (!run) throw new Error(`rpc-recovery: no ${name}/${mode}`);
  return run;
};
/** Live run timeline: per window, when its last log request ended (ms from the first request) and logs accepted so far. */
export function recoveryTimeline(name: string, mode: string) {
  const run = readJson(`data/rpc-recovery/${name}-${mode}.json`);
  const t0 = run.resourceTimings[0].startTime as number;
  const ends = new Map<number, number>();
  run.requests.forEach((req: any, i: number) => {
    if (req.request.method !== 'eth_getLogs') return;
    const timing = run.resourceTimings[i];
    if (`${req.endpoint}/` !== timing.name) throw new Error(`rpc-recovery: ${name} request ${i} does not match its resource timing`);
    const from = Number(req.request.params[0].fromBlock);
    ends.set(from, Math.max(ends.get(from) ?? 0, timing.startTime + timing.duration - t0));
  });
  let accepted = 0;
  const points = (run.windows as any[]).map(w => ({ ms: ends.get(w.from)!, accepted: (accepted += w.accepted.length) }));
  return { elapsedMs: run.elapsedMs as number, points };
}
export const RECOVERY_PACING_MS = RECOVERY_PACING;
/** Summed resource-timing duration of a live run's requests, and its start time. */
export function recoveryRequestTime(name: string, mode: string) {
  const run = readJson(`data/rpc-recovery/${name}-${mode}.json`);
  return { startedAt: run.startedAt as string, requestMs: (run.resourceTimings as { duration: number }[]).reduce((n, t) => n + t.duration, 0) };
}
export function recoveryReference() {
  const ref = readJson('data/rpc-recovery/reference.json');
  return { windows: ref.windows.length as number, expected: (ref.expected as unknown[]).length, pageBlocks: ref.scope.pageBlocks as number };
}

// ---- shared feed --------------------------------------------------------------

export type FeedKey = 'rpc-cold' | 'rpc-warm' | 'dual-cold' | 'dual-warm';
export interface FeedSummary {
  expected: number[]; observed: number[]; posts: number[]; gets: number[]; requestBytes: number[]; responseBytes: number[];
  fetchMs: number[]; scanMs: number[]; verificationMs: number[]; elapsedMs: number[]; firstSyntheticMatchMs: number[];
}
/** Omission and resume controls from the verified shared-feed summary. */
export const feedControls = () => readJson('data/shared-feed/summary.json').controls as Record<'omit' | 'hold' | 'resume' | 'altered',
  { expected: number; observed: number; gets: number; elapsedMs: number }>;
export const feedEvidence = () => readJson('data/shared-feed/evidence.json');
/** Feed format search log: one row per iteration. */
export const feedBytesLog = () => readFileSync(path('data/shared-feed/autoresearch/feed-bytes.jsonl'), 'utf8').trim().split('\n')
  .map(line => JSON.parse(line) as { run: number; description: string; status: string; metric: number; metrics: Record<string, string> });
export const feedSummary = () => readJson<{ summaries: Record<FeedKey, FeedSummary> }>('data/shared-feed/summary.json').summaries;

/**
 * The interleaved feed-against-RPC sessions (bun run shared-feed:compare): `all` ran every arm on 2026-11-29; `same-basis`
 * ran one feed host and one RPC provider, both one request at a time on the same pacing. Plus the fourth-provider check.
 */
export const COMPARE_FILES = { modes: 'data/shared-feed/compare/bazzite-modes.samples.jsonl', 'same-basis': 'data/shared-feed/compare/bazzite-same-basis.samples.jsonl', all: 'data/shared-feed/compare/bazzite.samples.jsonl' } as const;
export const feedVsRpc = (session: keyof typeof COMPARE_FILES = 'all') => summarize(readFileSync(path(COMPARE_FILES[session]), 'utf8'), recoveryReference().expected);
/** Per arm, each complete round: summed request time, wall time, and its requests, for the per-round notes. */
export function compareRounds(session: keyof typeof COMPARE_FILES) {
  const { samples } = readSamples(readFileSync(path(COMPARE_FILES[session]), 'utf8'));
  const rounds = new Map<string, { label: string; requestMs: number; elapsedMs: number; requests: Request[] }[]>();
  for (const s of Object.values(samples) as any[]) {
    if (!completeRound(s, recoveryReference().expected)) continue;
    rounds.set(s.arm, [...(rounds.get(s.arm) ?? []), { label: s.label, requestMs: s.requests.reduce((n: number, r: Request) => n + r.fetchMs, 0), elapsedMs: s.elapsedMs, requests: s.requests }]);
  }
  return rounds;
}
/** Splits values at their largest ratio gap when it exceeds `ratio` and leaves two or more on each side: the fast and slow modes, or null. */
export function modes(values: number[], ratio = 3) {
  const v = [...values].sort((a, b) => a - b);
  if (v.length < 2) return null;
  const gaps = v.slice(1).map((x, i) => x / v[i]!), cut = gaps.indexOf(Math.max(...gaps)) + 1;
  return gaps[cut - 1]! > ratio && cut >= 2 && v.length - cut >= 2 ? { fast: v.slice(0, cut), slow: v.slice(cut) } : null;
}
export const fourthProvider = () => readJson('data/shared-feed/compare/candidates.json');

// ---- scan engines -------------------------------------------------------------

export const ENGINE_HOSTS = ['bazzite', 'turing-node-1'] as const;
export const ENGINE_RUNS = ['control-before', 'sdk-crypto-noble', 'fast-small', 'fast-large', 'control-after'] as const;
export interface EngineRow {
  host: string; run: string; runtime: string; count: number; case: 'zero' | 'sparse'; engine: string; threads: number;
  samples: number; medianMs: number; minMs: number; maxMs: number; cpuMsMedian: number; startedAt: string;
}
/** The pinned hosts' runtime, which every host row defaults to. */
export const HOST_RUNTIME = 'Bun';
/** A sample's runtime by name: its `runtime` field ("node 26.13.1"), else Bun when only Bun's version is recorded. */
export function sampleRuntime(s: { runtime?: string; environment?: Record<string, unknown> }): string {
  const recorded = s.runtime ?? (typeof s.environment?.runtime === 'string' ? s.environment.runtime : undefined);
  const name = recorded?.split(' ')[0]?.toLowerCase() ?? (s.environment?.bun ? 'bun' : null);
  const known: Record<string, string> = { bun: 'Bun', node: 'Node', deno: 'Deno' };
  if (!name || !known[name]) throw new Error(`scan-engines: runtime not recorded or unknown: ${JSON.stringify(s.runtime ?? s.environment)}`);
  return known[name]!;
}
/** Every recorded scan-engine scenario, from each run's samples.jsonl, and the Node LTS rows of the runtime runs. */
export function scanEngines(): EngineRow[] {
  return [...ENGINE_HOSTS.flatMap(host => ENGINE_RUNS.flatMap(run => {
    const runInfo = readJson(`data/scan-cost/engines/${host}/${run}/run.json`);
    const samples = readFileSync(path(`data/scan-cost/engines/${host}/${run}/samples.jsonl`), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    const groups = new Map<string, any[]>();
    for (const s of samples) {
      if (s.verified !== true) throw new Error(`scan-engines: unverified sample in ${host}/${run}`);
      const key = JSON.stringify([sampleRuntime(s), s.count, s.matchEvery, s.engine, s.threads ?? 1]);
      groups.set(key, [...(groups.get(key) ?? []), s]);
    }
    return [...groups.values()].map(group => {
      const first = group[0]!;
      const times = spreadOf(group.map(s => s.scanMs as number));
      return {
        host, run, runtime: sampleRuntime(first), count: first.count, case: first.matchEvery === 0 ? 'zero' : 'sparse', engine: first.engine, threads: first.threads ?? 1,
        samples: group.length, medianMs: times.median, minMs: times.min, maxMs: times.max, startedAt: runInfo.startedAt as string,
        cpuMsMedian: median(group.map(s => (s.cpuUserMs as number) + (s.cpuSystemMs as number)))!,
      } as EngineRow;
    });
  })), ...runtimeEngines().filter(r => r.runtime === 'Node' && r.version === NODE_LTS && r.viewTag).map(r => ({
    host: r.host, run: `runtimes/${r.run}`, runtime: r.runtime, count: r.count, case: r.case, engine: r.engine, threads: 1,
    samples: r.samples, medianMs: r.medianMs, minMs: r.minMs, maxMs: r.maxMs, startedAt: r.startedAt, cpuMsMedian: r.cpuMsMedian,
  }))];
}

export interface RuntimeRow {
  host: string; run: string; runtime: 'Bun' | 'Node'; version: string; engine: string; viewTag: boolean; count: number; case: 'zero' | 'sparse';
  samples: number; medianMs: number; minMs: number; maxMs: number; cpuMsMedian: number; startedAt: string; swapPages: number;
}
/** Node LTS, the V8 runtime the headline rows use. */
export const NODE_LTS = '26.13.1';
/** Pinned runs under a chosen runtime (scripts/runtime-engines.sh), one row per runtime, engine, view tag and fixture. */
export function runtimeEngines(): RuntimeRow[] {
  const base = 'data/scan-cost/runtimes';
  return readdirSync(path(base)).sort().flatMap(host => readdirSync(path(`${base}/${host}`)).sort().flatMap(run => {
    // Samples carry their own swap count; the first runs only the whole run's.
    const runSwap = Number(/: (\d+)/.exec(readFileSync(path(`${base}/${host}/${run}/SWAP.txt`), 'utf8'))![1]);
    const { startedAt, environment } = readJson(`${base}/${host}/${run}/engines/run.json`) as { startedAt: string; environment: Record<string, unknown> };
    const runtime = sampleRuntime({ environment }) as RuntimeRow['runtime'], version = String(environment.runtime).split(' ')[1]!;
    const groups = new Map<string, any[]>();
    for (const l of readFileSync(path(`${base}/${host}/${run}/engines/samples.jsonl`), 'utf8').trim().split('\n')) {
      const s = JSON.parse(l);
      if (s.verified !== true) throw new Error(`runtime-engines: unverified sample in ${host}/${run}`);
      const key = JSON.stringify([s.engine, s.viewTag, s.count, s.matchEvery]);
      groups.set(key, [...(groups.get(key) ?? []), s]);
    }
    return [...groups.values()].map(group => {
      const first = group[0]!;
      const times = spreadOf(group.map(s => s.scanMs as number));
      return { host, run, runtime, version, engine: first.engine, viewTag: first.viewTag, count: first.count,
        case: first.matchEvery === 0 ? 'zero' : 'sparse', samples: group.length, medianMs: times.median, minMs: times.min, maxMs: times.max, startedAt,
        cpuMsMedian: median(group.map(s => (s.cpuUserMs as number) + (s.cpuSystemMs as number)))!,
        swapPages: group.some(s => s.swapPagesDuringSample === undefined) ? runSwap : group.reduce((n, s) => n + s.swapPagesDuringSample, 0) } as RuntimeRow;
    });
  }));
}
/** Seconds per announcement under one runtime version: the median over its zero and sparse fixtures, of one size if given. */
export function runtimeRate(rows: readonly RuntimeRow[], host: string, runtime: string, version: string, engine: string, viewTag = true, count?: number): number | null {
  const values = rows.filter(r => r.host === host && r.runtime === runtime && r.version === version && r.engine === engine && r.viewTag === viewTag && (count === undefined || r.count === count))
    .map(r => r.medianMs / 1000 / r.count);
  return values.length === 0 ? null : median(values)!;
}

/** Seconds per announcement for one engine and thread count in one runtime: the median over its 100k and 1M, zero and sparse scans. */
export function perAnnouncement(rows: readonly EngineRow[], host: string, engine: string, threads: number, cpu = false, runtime = HOST_RUNTIME): number | null {
  const values = rows.filter(r => r.host === host && r.runtime === runtime && !r.run.startsWith('control') && r.engine === engine && r.threads === threads)
    .map(r => (cpu ? r.cpuMsMedian : r.medianMs) / 1000 / r.count);
  return values.length === 0 ? null : median(values)!;
}

export interface EngineHeadline {
  host: string; runtime: string; sdk: number; wasm: number | null; native: number | null;
  /** SDK runs behind the rate, their sizes and the days they ran. */
  sdkRuns: number; sdkCounts: number[]; days: string[];
  best: { engine: string; threads: number; seconds: number };
}
function headline(rows: readonly EngineRow[], host: string, runtime: string): EngineHeadline | null {
  const sdk = perAnnouncement(rows, host, 'sdk', 1, false, runtime);
  if (sdk === null) return null;
  const mine = rows.filter(r => r.host === host && r.runtime === runtime && !r.run.startsWith('control'));
  const sdkRows = mine.filter(r => r.engine === 'sdk' && r.threads === 1);
  const candidates = mine.filter(r => r.engine !== 'crypto' && r.engine !== 'sdk')
    .map(r => ({ engine: r.engine, threads: r.threads, seconds: perAnnouncement(rows, host, r.engine, r.threads, false, runtime)! }));
  const best = candidates.sort((a, b) => a.seconds - b.seconds)[0] ?? { engine: 'sdk', threads: 1, seconds: sdk };
  return { host, runtime, sdk, wasm: perAnnouncement(rows, host, 'wasm', 1, false, runtime), native: perAnnouncement(rows, host, 'native', 1, false, runtime),
    sdkRuns: sdkRows.reduce((n, r) => n + r.samples, 0), sdkCounts: [...new Set(sdkRows.map(r => r.count))], days: [...new Set(sdkRows.map(r => r.startedAt.slice(0, 10)))], best };
}
/** Per host and runtime recorded: SDK, single-thread WASM and native seconds per announcement. */
export function runtimeHeadlines(): EngineHeadline[] {
  const rows = scanEngines();
  return ENGINE_HOSTS.flatMap(host => [...new Set(rows.filter(r => r.host === host).map(r => r.runtime))]
    .map(runtime => headline(rows, host, runtime)).filter((h): h is EngineHeadline => h !== null));
}
/** Per host, its pinned runtime only: what the figures and the hardware table draw. */
export function engineHeadlines(): (EngineHeadline & { wasm: number; native: number })[] {
  return ENGINE_HOSTS.map(host => {
    const h = runtimeHeadlines().find(x => x.host === host && x.runtime === HOST_RUNTIME);
    if (!h || h.wasm === null || h.native === null) throw new Error(`scan-engines: ${host} lacks ${HOST_RUNTIME} sdk, wasm or native`);
    return h as EngineHeadline & { wasm: number; native: number };
  });
}

// ---- spam cost ------------------------------------------------------------------

export const SPAM_CHAIN_ORDER = ['ethereum', 'base', 'arbitrum', 'optimism', 'gnosis', 'polygon', 'sepolia'] as const;
const SPAM_NATIVE: Record<string, string | null> = {
  ethereum: 'ethereum', base: 'ethereum', arbitrum: 'ethereum', optimism: 'ethereum', gnosis: 'xdai', polygon: 'polygon-ecosystem-token', sepolia: null,
};
const SPAM_NATIVE_LABEL: Record<string, string> = { ethereum: 'ETH', xdai: 'xDAI', 'polygon-ecosystem-token': 'POL' };
/** Announcements per batch transaction assumed for the batched cost; the fixed per-transaction gas is spread over it. */
export const SPAM_BATCH = 1000;
/** Seconds per block from the first and last recorded `latest` headers of the freshness run (data/freshness/<chain>.json). */
export function blockSeconds(chain: string) {
  const ok = readJson(`data/freshness/${chain}.json`).samples.filter((s: any) => s.latest.block);
  const [a, b] = [ok[0].latest.block, ok.at(-1).latest.block];
  return (b.timestamp - a.timestamp) / (b.number - a.number);
}

export interface SpamCost {
  chain: string; measuredAt: string; url: string;
  /** Block time of the newest block in the fee window. */
  feeWindowEnd: string;
  directGas: number; marginalGas: number; batchedGas: number; receiptGas: number[];
  baseFeeWei: number; tipWei: number; l1FeeWeiPerTx: number; native: string | null; nativeUsd: number | null;
  /** USD per announcement, batched; null on a testnet. */
  usdPerAnnouncement: number | null;
  /** Share of the chain's daily block gas limit used by 1M batched announcements; null when the limit is not a throughput cap. */
  blockShareAt1M: number | null;
}

/** Cost of one batched announcement per chain, from data/spam-cost/ (bun run spam-cost). */
export function spamCost(): { chains: SpamCost[]; pricesAt: string; priceSource: string } {
  const prices = readJson('data/spam-cost/prices.json');
  const chains = SPAM_CHAIN_ORDER.map(chain => {
    const d = readJson(`data/spam-cost/${chain}.json`);
    if (d.failed) throw new Error(`spam-cost: ${chain} has no successful probe`);
    const gas = (x: any) => Number(BigInt(x.result));
    const directGas = gas(d.direct);
    const one = gas(d.batch['1']), many = gas(d.batch['101']);
    const marginalGas = (many - one) / 100;
    const batchedGas = marginalGas + (one - marginalGas) / SPAM_BATCH;
    const baseFeeWei = median(d.fees.result.baseFeePerGas.slice(0, -1).map((h: string) => Number(BigInt(h))))!;
    const tipWei = median(d.fees.result.reward.map((r: string[]) => Number(BigInt(r[0]!))))!;
    const l1FeeWeiPerTx = d.l1 ? Number(BigInt(d.l1.getL1Fee.result)) : 0;
    const native = SPAM_NATIVE[chain]!;
    const nativeUsd = native ? prices.body[native].usd as number : null;
    const wei = batchedGas * (baseFeeWei + tipWei) + l1FeeWeiPerTx / SPAM_BATCH;
    const daily = (d.head.gasLimit as number) * 86400 / blockSeconds(chain);
    return {
      chain, measuredAt: d.measuredAt, url: d.url, feeWindowEnd: new Date(d.head.timestamp * 1000).toISOString(), directGas, marginalGas, batchedGas,
      receiptGas: d.receipts.filter((r: any) => r.gasUsed && r.to === '0x55649e01b5df198d18d95b5cc5051630cfd45564' && r.announcerLogs === 1).map((r: any) => r.gasUsed),
      baseFeeWei, tipWei, l1FeeWeiPerTx, native: native ? SPAM_NATIVE_LABEL[native]! : null, nativeUsd,
      usdPerAnnouncement: nativeUsd === null ? null : wei / 1e18 * nativeUsd,
      blockShareAt1M: chain === 'arbitrum' ? null : 1e6 * batchedGas / daily,
    };
  });
  return { chains, pricesAt: prices.fetchedAt, priceSource: prices.source };
}

// ---- stealth gas -----------------------------------------------------------------

/** Ways to pay a token spend's gas, as [transaction measured, transaction it replaces or adds to] in data/stealth-gas/<chain>.json. */
export const STEALTH_GAS_OPTIONS = {
  fund: ['ethTransfer', null], umbra: ['umbraRelay', 'erc20Transfer'], permit: ['permitRelay', 'erc20Transfer'],
  aaSponsored: ['aaSponsoredFirstUse', 'erc20Transfer'], aaSponsoredLater: ['aaSponsored', 'erc20Transfer'],
  aaCircle: ['aaCircleFirstUse', 'erc20Transfer'], aaCircleLater: ['aaCircle', 'erc20Transfer'],
} as const;
/** Circle Paymaster v0.8 charges 10% on top of the gas it pays (Circle's paymaster overview). */
export const CIRCLE_SURCHARGE = 0.1;
export type StealthGasOption = keyof typeof STEALTH_GAS_OPTIONS;

/** Extra gas and fee per option and chain over the stealth address paying its own ERC-20 transfer, at spam-cost fees. */
export function stealthGas() {
  const fees = new Map(spamCost().chains.map(c => [c.chain, c]));
  return SPAM_CHAIN_ORDER.map(chain => {
    const d = readJson(`data/stealth-gas/${chain}.json`);
    if (d.failed) throw new Error(`stealth-gas: ${chain} has no successful probe`);
    const f = fees.get(chain)!;
    const price = f.baseFeeWei + f.tipWei;
    const gas = (key: string) => {
      const g = d.gasUsed[key];
      if (typeof g !== 'number') throw new Error(`stealth-gas: ${chain} ${key} failed`);
      return g + (d.l1?.unit === 'gas' ? d.l1[key] as number : 0);
    };
    const wei = (key: string) => gas(key) * price + (d.l1?.unit === 'wei' ? d.l1[key] as number : 0);
    const extra = Object.fromEntries(Object.entries(STEALTH_GAS_OPTIONS).filter(([, [key]]) => typeof d.gasUsed[key] === 'number').map(([option, [key, baseline]]) => {
      const fullWei = wei(key) * (option.startsWith('aaCircle') ? 1 + CIRCLE_SURCHARGE : 1), extraWei = fullWei - (baseline ? wei(baseline) : 0);
      const usd = (w: number) => (f.nativeUsd === null ? null : w / 1e18 * f.nativeUsd);
      return [option, { gas: d.gasUsed[key] - (baseline ? d.gasUsed[baseline] : 0), usd: usd(extraWei), fullUsd: usd(fullWei) }];
    })) as Partial<Record<StealthGasOption, { gas: number; usd: number | null; fullUsd: number | null }>>;
    return { chain, measuredAt: d.measuredAt as string, transferGas: d.gasUsed.erc20Transfer as number, circleGas: d.gasUsed.aaCircleFirstUse as number | undefined,
      circleUsd: typeof d.gasUsed.aaCircleFirstUse === 'number' && f.nativeUsd !== null ? wei('aaCircleFirstUse') * (1 + CIRCLE_SURCHARGE) / 1e18 * f.nativeUsd : null, extra };
  });
}

/**
 * Ethereum gas options against a price cap: the fee each block of the spam-cost fee window (base fee plus its
 * 10th-percentile tip) would give the dearest option, the median price used in the table, and the price where it reaches `capUsd`.
 */
export function stealthFeeWindow(capUsd = 0.02) {
  const d = readJson('data/spam-cost/ethereum.json');
  const f = spamCost().chains.find(c => c.chain === 'ethereum')!;
  const base = d.fees.result.baseFeePerGas.slice(0, -1).map((h: string) => Number(BigInt(h))) as number[];
  const prices = base.map((b, i) => b + Number(BigInt(d.fees.result.reward[i][0])));
  const extra = stealthGas().find(c => c.chain === 'ethereum')!.extra;
  const [option, dearest] = Object.entries(extra).sort((a, b) => b[1]!.usd! - a[1]!.usd!)[0]!;
  const median = f.baseFeeWei + f.tipWei, capWei = median * capUsd / dearest!.usd!;
  return { measuredAt: d.measuredAt as string, windowEnd: f.feeWindowEnd, blocks: prices.length, option, usd: dearest!.usd!, fullUsd: dearest!.fullUsd!, medianWei: median, capWei,
    minWei: Math.min(...prices), maxWei: Math.max(...prices), under: prices.filter(p => p < capWei).length, ethUsd: f.nativeUsd! };
}

/**
 * Recorded spends without addresses (data/stealth-gas/usage-summary.json, `bun run stealth-gas:summary`): one per counted
 * spend, with its route, linkage under our rules and under Kovács and Seres 6.1 and 6.2, and its payer as a cluster number.
 */
export const stealthSpends = () => expandSpends(readJson<SpendSummary>('data/stealth-gas/usage-summary.json'));

/** Wilson score interval (95%) for k successes in n trials. */
export function wilson(k: number, n: number, z = 1.96): [number, number] {
  if (n === 0) return [0, 1];
  const p = k / n, d = 1 + z * z / n, c = p + z * z / (2 * n), m = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
  return [(c - m) / d, (c + m) / d];
}
export const STEALTH_MAINNETS = ['ethereum', 'base', 'arbitrum', 'optimism', 'gnosis', 'polygon'] as const;
/** Kovács and Seres, arXiv:2308.01703: heuristics 6.1 and 6.2 over all Umbra transactions, 2023. */
export const KOVACS_SERES: Record<string, number> = { ethereum: 0.485, arbitrum: 0.657, optimism: 0.526, polygon: 0.258 };

/**
 * Per mainnet: ERC-5564 spends and their links (bun run stealth-gas:usage), Umbra token withdrawals over the full history
 * and ETH withdrawals, in full or a seeded sample (umbra-history, umbra-eth). Linked: heuristic 6.1 for Umbra.
 * The combined Umbra rate scales the ETH sample to all ETH payments; its interval holds the token count fixed.
 */
export function stealthLinkage() {
  const spends = stealthSpends();
  return STEALTH_MAINNETS.map(chain => {
    const erc = spends.filter(r => r.chain === chain && r.kind === 'erc5564' && r.route !== 'unspent');
    const token = readJson(`data/stealth-gas/umbra-history-${chain}.json`);
    let eth: any = null;
    try { eth = readJson(`data/stealth-gas/umbra-eth-${chain}.json`); } catch { /* run pending */ }
    if (!eth) return { chain, erc5564: { n: erc.length, linked: erc.filter(r => r.link).length }, token: { n: token.withdrawals as number, linked: token.linked as number }, eth: null, combined: null, study: KOVACS_SERES[chain] ?? null };
    // Strata: the whole chain, or (Ethereum) the newest addresses in full plus a seeded sample of the rest. Each stratum
    // scales to its addresses; unresolved spends (before Nitro or Bedrock) count as spent at the resolved rate.
    const strata: { addresses: number; examined: number; spent: number; unresolved: number; linked: number }[] = eth.strata
      ?? [{ addresses: eth.stealthAddresses, examined: eth.examined, spent: eth.spent, unresolved: eth.unresolved ?? 0, linked: eth.linked }];
    const sampled = strata.some(t => t.examined < t.addresses);
    const estimate = (pick: (t: typeof strata[number]) => number) => {
      let linked = 0, spent = 0;
      for (const t of strata) {
        const scale = t.addresses / t.examined, n = (t.spent + t.unresolved) * scale;
        linked += pick(t) * n; spent += n;
      }
      return { linked, spent };
    };
    const rate = (t: typeof strata[number]) => (t.spent ? t.linked / t.spent : 0);
    const bound = (side: 0 | 1) => (t: typeof strata[number]) => (t.examined < t.addresses ? wilson(t.linked, t.spent)[side] : rate(t));
    const mid = estimate(rate), lo = estimate(bound(0)), hi = estimate(bound(1));
    // Unresolved spends counted as never linked, and as all linked.
    const none = estimate(t => t.linked / (t.spent + t.unresolved || 1)), all = estimate(t => (t.linked + t.unresolved) / (t.spent + t.unresolved || 1));
    const combined = (e: { linked: number; spent: number }) => (token.linked + e.linked) / (token.withdrawals + e.spent);
    return {
      chain, erc5564: { n: erc.length, linked: erc.filter(r => r.link).length },
      token: { n: token.withdrawals as number, linked: token.linked as number },
      eth: { n: eth.spent as number, linked: eth.linked as number, examined: eth.examined as number, addresses: eth.stealthAddresses as number,
        unresolved: (eth.unresolved ?? 0) as number, sampled, rate: mid.linked / mid.spent, interval: [lo.linked / lo.spent, hi.linked / hi.spent] as [number, number] },
      combined: { rate: combined(mid), interval: [combined(lo), combined(hi)] as [number, number], unresolvedBounds: [combined(none), combined(all)] as [number, number] },
      study: KOVACS_SERES[chain] ?? null,
    };
  });
}

// ---- omission cause ---------------------------------------------------------------

export interface OmissionRow { chain: string; host: string; probes: number; omitted: number; noReceipt: number; canaryEmpty: number; caught: number; otherSizes: number }
/** Per suspect provider: how often it omitted a known announcement, and how often a Transfer canary in the same block was empty too. */
export function omissionCause(): OmissionRow[] {
  return ['base', 'optimism'].flatMap(chain => {
    const d = readJson(`data/omission-cause/${chain}.json`);
    const control = new Map<string, any>();
    for (const p of d.providers) if (p.control) for (const q of p.probes) control.set(`${p.pass}:${q.block}`, q);
    const empty = (x: any) => typeof x?.count !== 'number' || x.count === 0;
    const rows = new Map<string, OmissionRow>();
    for (const p of d.providers) {
      if (p.control) continue;
      const host = new URL(p.url).host;
      const row = rows.get(host) ?? { chain, host, probes: 0, omitted: 0, noReceipt: 0, canaryEmpty: 0, caught: 0, otherSizes: 0 };
      for (const q of p.probes) {
        const c = control.get(`${p.pass}:${q.block}`);
        if (!c?.announcerOneBlock?.hasTarget || empty(c.canaryTransfers)) throw new Error(`omission-cause: control failed at ${q.block}`);
        row.probes++;
        const omitted = !q.announcerOneBlock?.hasTarget;
        const canary = empty(q.canaryTransfers);
        if (omitted) row.omitted++;
        if (!q.receipt?.hasTarget) row.noReceipt++;
        if (canary) row.canaryEmpty++;
        if (omitted && canary) row.caught++;
        if (omitted && [q.announcer50, q.announcer1000, q.announcerByHash, q.topicOnlyOneBlock].some(x => x?.hasTarget)) row.otherSizes++;
      }
      rows.set(host, row);
    }
    return [...rows.values()];
  });
}

// ---- freshness ------------------------------------------------------------------

export interface Freshness {
  chain: string; samples: number; minutes: number;
  /** Seconds from a block's timestamp to the sample receiving it as `latest`: when an RPC-only or hybrid wallet can first see it. */
  headAgeS: number;
  /** Seconds from mined to finalized, per finality step: median of the step means, and the largest. */
  finalMedianS: number | null; finalMaxS: number | null; steps: number;
  tailBlocks: number; tailRequests: number; tailBytes: number; tailMs: number;
  /** Block numbers seen as `latest` with two different hashes. */
  reorgs: number; errors: number;
  /** Sample window, ISO times, and tail polls with their announcements. */
  from: string; to: string; tailPolls: number; tailLogs: number;
}
/** Header sampling and RPC tail polls from data/freshness/ (bun run freshness). */
export function freshness(): Freshness[] {
  return ['ethereum', 'base', 'arbitrum', 'optimism', 'gnosis', 'polygon', 'sepolia'].map(chain => {
    const d = readJson(`data/freshness/${chain}.json`);
    const ok = d.samples.filter((s: any) => s.latest.block && s.finalized.block && s.tail.every((t: any) => t.logs));
    const steps: { mean: number; max: number }[] = [];
    for (let i = 1; i < ok.length; i++) {
      const a = ok[i - 1].finalized.block, b = ok[i].finalized.block;
      if (b.number <= a.number) continue;
      const t = ok[i].finalized.receivedAt / 1000;
      steps.push({ mean: t - (a.timestamp + b.timestamp) / 2, max: t - a.timestamp });
    }
    const seen = new Map<number, string>();
    let reorgs = 0;
    for (const s of ok) {
      const prior = seen.get(s.latest.block.number);
      if (prior !== undefined && prior !== s.latest.block.hash) reorgs++;
      seen.set(s.latest.block.number, s.latest.block.hash);
    }
    const first = d.samples[0].latest.sentAt, last = d.samples.at(-1).latest.sentAt;
    return {
      chain, samples: ok.length, minutes: (last - first) / 60_000,
      headAgeS: median(ok.map((s: any) => s.latest.receivedAt / 1000 - s.latest.block.timestamp))!,
      finalMedianS: steps.length ? median(steps.map(s => s.mean))! : null,
      finalMaxS: steps.length ? Math.max(...steps.map(s => s.max)) : null, steps: steps.length,
      tailBlocks: median(ok.map((s: any) => s.latest.block.number - s.finalized.block.number))!,
      tailRequests: median(ok.map((s: any) => s.tail.length))!,
      tailBytes: median(ok.map((s: any) => s.tail.reduce((n: number, t: any) => n + t.bytes, 0)))!,
      tailMs: median(ok.map((s: any) => s.tail.reduce((n: number, t: any) => n + t.ms, 0)))!,
      reorgs, errors: d.samples.length - ok.length,
      from: new Date(first).toISOString(), to: new Date(last).toISOString(),
      tailPolls: d.samples.filter((s: any) => s.tail.length).length,
      tailLogs: d.samples.reduce((n: number, s: any) => n + s.tail.reduce((m: number, t: any) => m + (t.logs?.length ?? 0), 0), 0),
    };
  });
}

/** Daily and `week` rows from the live poller (bun run freshness:live-summary); empty cells are null. */
export const liveWeek = () => readCsv('data/freshness/live-week.csv').map(r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, k === 'day' || k === 'source' ? v : num(v)])) as
  { day: string; source: string } & Record<string, number | null>);

// ---- real announcements ---------------------------------------------------------

export const realScan = () => readJson<{ measuredAt: string; chains: {
  chain: string; announcements: number; parsed: number; clean: number; defects: Record<string, number>;
  scheme1KeyBytes: Record<string, number>; crypto: { matches: number; errors: number };
  sdkWholeBatch: { ok: boolean; matches: number | null; error: string | null }; sdkThrowsAlone: string[];
}[] }>('data/real-announcements/scan.json');
export const realTiming = (host: string) => readJson<{ host: string; timing: { clean: number; all: number; reps: number; cpu: string; cleanMs: number[]; syntheticMs: number[]; allMs: number[] } }>(`data/real-announcements/timing-${host}.json`);

// ---- device bench ---------------------------------------------------------------

/** Accepted device bench results in data/device-bench/ (bun run device-bench:record). */
export function benchResults(): Record<string, any>[] {
  let files: string[] = [];
  try { files = readdirSync(path('data/device-bench')).filter(f => f.endsWith('.json')).sort(); } catch { return []; }
  return files.map(f => readJson(`data/device-bench/${f}`));
}
/** One recorded run, as the scan figures draw it. */
export interface BenchRun { ms: number; count: number; scanMs: number; browser: string }
/** One machine in one browser (JIT on or off): each engine's longest run, steadier than short ones. */
export interface BenchLine { key: string; device: string; unknown: boolean; browser: string; jit: string; engines: Record<string, BenchRun> }
/** Every recorded device bench machine and browser, in the order first submitted, so a new submission never reorders older ones. */
export function benchLines(results = benchResults()): BenchLine[] {
  const groups = new Map<string, BenchLine>();
  for (const r of results.flatMap(runsOf)) {
    const family = r.browser.replace(/\s*\d[\d.]*.*$/, '');
    const key = `${r.deviceUnknown ? r.startedAt : norm(r.device)}|${norm(family)}|${r.jit === 'on' ? 'on' : 'off'}`;
    const g: BenchLine = groups.get(key) ?? { key: key.split('|')[0]!, device: r.device, unknown: Boolean(r.deviceUnknown), browser: family, jit: r.jit === 'on' ? 'on' : 'off', engines: {} };
    if ((g.engines[r.engine]?.count ?? 0) < r.count) g.engines[r.engine] = { ms: r.msPerAnnouncement, count: r.count, scanMs: r.scanMs, browser: r.browser };
    groups.set(key, g);
  }
  return [...groups.values()];
}
/** JavaScriptCore runs of the page's scan code outside a browser (bun run device-bench:cli). */
export const benchProxies = (): Record<string, any>[] =>
  readdirSync(path('data/device-bench/proxy')).filter(f => f.endsWith('.json')).sort().map(f => readJson(`data/device-bench/proxy/${f}`));
/** Runs shorter than this carry their length: timer resolution and JIT warm-up weigh more there. */
export const SHORT_RUN_MS = 2000;
// ---- sender lookup --------------------------------------------------------------

export const senderLookup = () => readRecorded(path('data/sender-lookup'));
export const nameLookup = () => readNameLookup(path('data/name-lookup'));

// ---- seed recovery ----------------------------------------------------------------

export const seedDerive = () => readJson<{ rows: { wallet: string; variant: string; derivations: number; distinctKeys: number; accepted: number; findsPayment: boolean }[] }>('data/seed-recovery/derive.json');
export const seedRecovery = (): Record<string, any>[] => Object.keys(CHAIN_LABELS).map(c => readJson(`data/seed-recovery/${c}.json`));
export const seedBase = () => readJson('data/seed-recovery/base-scan.json');
export const seedWallets = () => readJson('data/seed-recovery/wallets.json');
export const RESCAN_PACING_MS = RESCAN_PACING;
/**
 * The one-address Base rescan: requests; request time estimated from a timed sample of the same request across the
 * same history (base-latency.ts), since the scan recorded only wall time; and the share of that wall time the pacing floor alone accounts for.
 */
export function seedRescan() {
  const scan = seedBase().scan, sample = readJson('data/seed-recovery/base-latency.json');
  return { measuredAt: seedBase().measuredAt as string, requests: scan.requests as number, span: scan.span as number, share: scan.share as number,
    wallMs: scan.minutes * 60_000, pacingShare: scan.requests * RESCAN_PACING_MS / (scan.minutes * 60_000),
    requestMs: scan.requests * sample.meanMs, sample: { measuredAt: sample.measuredAt as string, n: sample.requests as number, meanMs: sample.meanMs as number, host: sample.host as string } };
}
/** Unannounced-token census per chain: addresses with one, addresses checked, and the share of the chain's history the Transfer pass covered. */
export function seedCensus() {
  return seedRecovery().map(c => {
    const t = c.assets.transfers;
    return { chain: c.chain as string, hit: t.addressesWithUnannounced as number, of: c.assets.stealthAddresses as number,
      covered: (t.coveredTo - t.from + 1) / (t.to - t.from + 1), complete: t.complete as boolean, measuredAt: c.measuredAt as string };
  });
}

// ---- feed publishing --------------------------------------------------------------

/**
 * How far the published feed trailed head (bun run freshness:publish-lag). Per chain and commit: staleness when published,
 * just before the next commit, and whether its agreed block moved; plus each measured snapshot.
 */
export function publishLag() {
  const d = readJson('data/freshness/publish-lag.json');
  const commits = (d.commits as { at: string }[]).map(c => Date.parse(c.at) / 1000);
  const gaps = commits.slice(1).map((t, i) => t - commits[i]!);
  const chains = Object.entries(d.chains as Record<string, any>).map(([chain, c]) => {
    const low = c.published.map((p: any) => Math.min(...(p.finalized as (number | null)[]).filter((n): n is number => n !== null)));
    return { chain,
      atCommit: c.published.map((p: any, i: number) => commits[i]! - p.finalizedTime) as number[],
      beforeNext: c.published.slice(0, -1).map((p: any, i: number) => commits[i + 1]! - p.finalizedTime) as number[],
      stuck: low.map((n: number, i: number) => i > 0 && n === low[i - 1]) as boolean[] };
  });
  // Every host a snapshot read: raw.githubusercontent.com serves the branch, jsDelivr caches it.
  type Served = { finalized: number; blocksBehind: number; secondsBehind: number };
  const snapshots = (d.snapshots as { measuredAt: string; chains: Record<string, any> }[]).flatMap(sn => (['raw', 'jsdelivr'] as const).map(host => ({ measuredAt: sn.measuredAt, host,
    chains: Object.fromEntries(Object.entries(sn.chains).map(([k, v]) => [k, v[host] as Served])) })));
  const cache = (name: string) => Number(/s-maxage=(\d+)/.exec(d.snapshots.at(-1).chains.base[name].cacheControl ?? '')?.[1]);
  return { since: d.since as string, cron: d.cron as string, commits: d.commits as { at: string }[], gaps, chains, snapshots, cdnCacheS: { jsdelivr: cache('jsdelivr') } };
}
