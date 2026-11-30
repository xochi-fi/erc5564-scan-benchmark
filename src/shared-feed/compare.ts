// `bun run shared-feed:compare NEW_OUTPUT_DIR [ROUNDS] [ARM,...]`: the feed-against-RPC replay as one session. Each round
// runs every chosen arm in a fresh process, in rotating order: two byte-identical feeds from one commit on two hosts
// (all GETs at once), each feed host one GET at a time, one RPC provider, three providers at once, a two-provider
// cross-check, and the published Base feed's full history. Linux: host load comes from /proc. Live, read-only, keyless. Paced arms start requests to one
// host at least 500 ms apart; a slower response overlaps the next request. Paced arms ask for gzip or brotli and keep
// the body as received; the concurrent feed arm takes the runtime's default encoding. Host load is sampled every 2 s.
// `--summary SAMPLES_JSONL` prints the per-arm summary the tables read; `--verify SAMPLES_JSONL` checks it offline.
import { mkdir } from 'node:fs/promises';
import { readdirSync, readFileSync } from 'node:fs';
import { lookup } from 'node:dns/promises';
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib';
import { release } from 'node:os';
import { getAnnouncementsForUser } from '@scopelift/stealth-address-sdk';
import { agree, manifestSchema, sha256 } from '../feed/format.ts';
import { filter, hex } from '../shared/announcer.ts';
import { rpc, scope } from '../shared/base-windows.ts';
import { generateFixture } from '../shared/fixtures.ts';
import { hostLabel, waitForCooldown } from '../shared/host.ts';
import { decodeAnnouncements, type RawLog } from '../shared/raw-logs.ts';
import { median } from '../shared/stats.ts';
import { toLogs } from '../seed-recovery/run.ts';
import { compact, digest, expand, loadReference, warmPage, type Feed } from './feed.ts';
import { readSamples, writeSamples, type Request } from './remote-format.ts';

const PACING_MS = 500;
const REPO = 'xochi-fi/erc5564-scan-benchmark';
const PUBLISHED = `https://raw.githubusercontent.com/${REPO}/feed/`;
/** The benchmark feed of the recorded remote runs: two byte-identical feeds from one commit, on two hosts. */
export const FEED_URLS = [
  `https://raw.githubusercontent.com/${REPO}/7b781925bbba53360c51da4199a16b12af138957/data/shared-feed/static/tenderly/`,
  `https://cdn.jsdelivr.net/gh/${REPO}@7b781925bbba53360c51da4199a16b12af138957/data/shared-feed/static/sentio/`,
];
export const ARMS = {
  feed: { label: 'Two byte-identical feeds from one commit, on two hosts, all GETs at once' },
  'feed-seq': { label: 'One feed host, one GET at a time, paced', endpoints: [FEED_URLS[0]!] },
  'feed-seq-jsd': { label: 'The same files on jsDelivr, one GET at a time, paced', endpoints: [FEED_URLS[1]!] },
  rpc: { label: 'One RPC provider, one request at a time, paced', endpoints: [rpc.tenderly] },
  // No fourth independent keyless provider served these windows on 2026-11-29 (data/shared-feed/compare/candidates.json).
  'rpc-3': { label: 'Three RPC providers at once, paced per host', endpoints: [rpc.tenderly, rpc.sentio, rpc.pocket] },
  'rpc-cross': { label: 'Two RPC providers cross-checked, paced per host', endpoints: [rpc.tenderly, rpc.sentio] },
  full: { label: 'Published feed, Base full history: both manifests, then pages from feed A, one GET at a time' },
} as const;
type Arm = keyof typeof ARMS;

/** Fetch with timing and bytes; when `paced`, requests to one host start at least PACING_MS apart (they may overlap). */
/** Edge headers kept per request when `detailed`: Fastly's timer and hit count, object age, and the CDN's own cache status. */
const DETAIL_HEADERS = ['x-timer', 'x-cache-hits', 'age', 'cf-cache-status', 'x-github-edge-region'];
function transport(paced: boolean, detailed = false) {
  const requests: Request[] = [];
  const next = new Map<string, Promise<void>>();
  async function slot(host: string) {
    const before = next.get(host) ?? Promise.resolve();
    let release!: () => void;
    next.set(host, new Promise<void>(resolve => { release = resolve; }));
    await before;
    setTimeout(release, PACING_MS);
  }
  async function get(source: string, url: string, operation: string, body?: string): Promise<string> {
    const host = new URL(url).host;
    if (paced) await slot(host);
    // The resolver's answer just before the request: the address a new connection would use (a reused one may differ).
    const addrs = detailed ? await lookup(host, { all: true }).then(a => a.map(x => x.address), () => []) : null;
    const start = performance.now();
    const response = await fetch(url, {
      ...(body === undefined ? {} : { method: 'POST', body }),
      headers: { 'accept-encoding': 'gzip, br', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      redirect: 'error', signal: AbortSignal.timeout(30_000), decompress: false,
    } as RequestInit);
    const headersMs = performance.now() - start;
    // The body as received, decoded here: chunked responses carry no Content-Length.
    const wire = new Uint8Array(await response.arrayBuffer());
    const encoding = response.headers.get('content-encoding');
    const bytes = encoding === 'gzip' ? gunzipSync(wire) : encoding === 'br' ? brotliDecompressSync(wire) : encoding === 'deflate' ? inflateSync(wire) : wire;
    requests.push({ source, operation, status: response.status, responseBytes: bytes.byteLength, wireBytes: wire.byteLength,
      cache: response.headers.get('x-cache') ?? response.headers.get('cf-cache-status'), servedBy: response.headers.get('x-served-by') ?? response.headers.get('cf-ray'),
      fetchMs: performance.now() - start, encoding,
      ...(detailed ? { detail: { headersMs: Math.round(headersMs * 10) / 10, addrs, ...Object.fromEntries(DETAIL_HEADERS.map(h => [h, response.headers.get(h)]).filter(([, v]) => v !== null)) } } : {}) });
    if (!response.ok) throw new Error(`${host} ${operation} HTTP ${response.status}`);
    return new TextDecoder().decode(bytes);
  }
  async function call<T>(url: string, method: string, params: unknown[]): Promise<T> {
    const body = JSON.parse(await get(new URL(url).host, url, method, JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })));
    if (body.error || !Object.hasOwn(body, 'result')) throw new Error(`${new URL(url).host} ${method} failed: ${JSON.stringify(body.error ?? null).slice(0, 120)}`);
    return body.result as T;
  }
  return { get, call, requests };
}

/** Synthetic matches the scan must find on each page, as in the remote feed child. */
async function syntheticScan(output: string, arm: string) {
  // One fixture directory per child: the generator refuses to overwrite.
  const dir = `${output}/synthetic/${arm}-${process.pid}`;
  const synthetic = await generateFixture(dir, { seed: 'phase6:base:v1', count: 4, matchEvery: 2 });
  const fixtures = (await Bun.file(`${dir}/announcements.jsonl`).text()).trim().split('\n').map(line => JSON.parse(line) as RawLog);
  const fixturePages = [2, 2, warmPage + 1, warmPage + 1];
  return async (index: number, rows: Feed['primary'][number]['rows']) => {
    await getAnnouncementsForUser({ ...synthetic.recipient, announcements: decodeAnnouncements(expand(rows)) });
    const matches = await getAnnouncementsForUser({ ...synthetic.recipient, announcements: decodeAnnouncements(fixtures.filter((_, i) => fixturePages[i] === index)) });
    if (matches.length !== synthetic.expectedIndices.filter(i => fixturePages[i] === index).length) throw new Error('Incorrect synthetic matches');
  };
}
type PageRecord = { index: number; count: number; digest: string; expected: number };
const outcome = (feed: Feed, pages: PageRecord[]) => ({
  observed: pages.reduce((n, p) => n + p.count, 0), expected: feed.primary.reduce((n, p) => n + p.rows.length, 0),
  differing: pages.filter(p => p.digest !== digest(feed.primary[p.index]!.rows)).map(p => p.index),
});

/** One RPC arm: setup checks per provider, then every window, queued at once and paced per host, scanned page by page. */
async function rpcChild(output: string, arm: 'rpc' | 'rpc-3' | 'rpc-cross') {
  const feed = await loadReference();
  const endpoints: readonly string[] = ARMS[arm].endpoints;
  const io = transport(true, true), scan = await syntheticScan(output, arm);
  let scanMs = 0, verificationMs = 0, stop: string | null = null;
  const pages: PageRecord[] = [];
  const start = performance.now();
  try {
    await Promise.all(endpoints.map(async url => {
      if (await io.call(url, 'eth_chainId', []) !== scope.chainId) throw new Error('Wrong chain');
      const pinned = await io.call<{ hash: string }>(url, 'eth_getBlockByNumber', [hex(scope.head), false]);
      if (pinned.hash.toLowerCase() !== feed.manifest.headHash) throw new Error('Wrong head');
    }));
    // Every window is queued at once; each host's queue only spaces request starts, so a slow answer overlaps the next.
    const windows = feed.manifest.pages.flat();
    const sources = (w: number) => arm === 'rpc-cross' ? endpoints : [endpoints[w % endpoints.length]!];
    const fetched = windows.map((window, w) => Promise.all(sources(w).map(url => io.call<RawLog[]>(url, 'eth_getLogs', [filter(window.from, window.to)]))));
    fetched.forEach(p => p.catch(() => undefined));
    let w = 0;
    for (const [index, pageWindows] of feed.manifest.pages.entries()) {
      const logs: RawLog[] = [];
      for (const window of pageWindows) {
        const answers = await fetched[w++]!;
        const began = performance.now();
        const rows = answers.map(a => compact(a, [window]));
        if (rows.some(r => JSON.stringify(r) !== JSON.stringify(rows[0]))) throw new Error(`Providers disagree at ${window.from}`);
        logs.push(...expand(rows[0]!));
        verificationMs += performance.now() - began;
      }
      const rows = compact(logs, pageWindows);
      const began = performance.now();
      await scan(index, rows);
      scanMs += performance.now() - began;
      // A short or altered page is recorded, not thrown: the summary reports the round instead of averaging it in.
      pages.push({ index, count: rows.length, digest: digest(rows), expected: feed.primary[index]!.rows.length });
    }
  } catch (error) {
    stop = String(error);
  }
  return { arm, endpoints, elapsedMs: performance.now() - start, scanMs, verificationMs, stop, ...outcome(feed, pages), pages, requests: io.requests };
}

/** One feed host, the manifest then each page, one GET at a time on the RPC arms' pacing: the same basis as `rpc`. */
async function feedSeqChild(output: string, arm: 'feed-seq' | 'feed-seq-jsd') {
  const feed = await loadReference();
  const [base] = ARMS[arm].endpoints;
  const io = transport(true, true), scan = await syntheticScan(output, arm);
  let scanMs = 0, verificationMs = 0, stop: string | null = null;
  const pages: PageRecord[] = [];
  const start = performance.now();
  try {
    if (digest(JSON.parse(await io.get('feed-1', new URL('manifest.json', base).href, 'manifest'))) !== feed.id) throw new Error('Wrong feed manifest');
    for (const [index, pageWindows] of feed.manifest.pages.entries()) {
      const page = JSON.parse(await io.get('feed-1', new URL(`${feed.id}/${index}.json`, base).href, 'page')) as Feed['primary'][number];
      const began = performance.now();
      if (page.id !== feed.id || page.index !== index) throw new Error('Wrong page');
      const rows = compact(expand(page.rows), pageWindows);
      verificationMs += performance.now() - began;
      const scanned = performance.now();
      await scan(index, rows);
      scanMs += performance.now() - scanned;
      pages.push({ index, count: rows.length, digest: digest(rows), expected: feed.primary[index]!.rows.length });
    }
  } catch (error) {
    stop = String(error);
  }
  return { arm, endpoints: [base], elapsedMs: performance.now() - start, scanMs, verificationMs, stop, ...outcome(feed, pages), pages, requests: io.requests };
}

/** The published Base feed from the deploy block: both manifests; pages from feed A when the manifests' digests match. */
async function fullChild(output: string) {
  const io = transport(false);
  const synthetic = await generateFixture(`${output}/synthetic/full-${process.pid}`, { seed: 'phase6:base:v1', count: 4, matchEvery: 2 });
  let stop: string | null = null, scanMs = 0, announcements = 0, agreedTo = 0;
  const manifests: Record<string, string> = {};
  const start = performance.now();
  try {
    const side = (s: 'a' | 'b') => async (path: string) => {
      const text = await io.get(`feed-${s}`, `${PUBLISHED}${s}/v1/8453/${path}`, path === 'manifest.json' ? 'manifest' : 'page');
      if (path === 'manifest.json') manifests[s] = sha256(text);
      return text;
    };
    const [a, b] = await Promise.all((['a', 'b'] as const).map(async s => manifestSchema.parse(JSON.parse(await side(s)('manifest.json')))));
    const agreed = await agree(a!, b!, side('a'), side('b'));
    if (agreed.disagreement) throw new Error(`Feeds disagree: ${JSON.stringify(agreed.disagreement)}`);
    agreedTo = agreed.agreedTo;
    const began = performance.now();
    await getAnnouncementsForUser({ ...synthetic.recipient, announcements: toLogs(agreed.rows) });
    scanMs = performance.now() - began;
    announcements = agreed.rows.length;
  } catch (error) {
    stop = String(error);
  }
  return { arm: 'full', elapsedMs: performance.now() - start, scanMs, verificationMs: 0, stop, announcements, agreedTo, manifests, requests: io.requests };
}

/** Keyless Base endpoints considered for a fourth concurrent provider; Tenderly's second hostname is the same operator. */
export const CANDIDATES = ['https://base-rpc.publicnode.com', 'https://8453.rpc.thirdweb.com', 'https://rpc.degenprotocol.io/base',
  'https://base.public.blockpi.network/v1/rpc/public', 'https://base.drpc.org', 'https://base-public.nodies.app', 'https://rpc.baseazul.dev'];
/** Each candidate gets the arm's own calls: chain id, the pinned head block, and the getLogs windows holding an announcement, stopping after 3 errors. */
async function candidates() {
  const feed = await loadReference();
  const windows = feed.manifest.pages.flat().filter(w => feed.primary.some(p => p.rows.some(([block]) => w.from <= block && block <= w.to)));
  const io = transport(true);
  const out = [];
  for (const url of CANDIDATES) {
    const result: Record<string, unknown> = { host: new URL(url).host, path: new URL(url).pathname };
    const attempt = async (key: string, fn: () => Promise<unknown>) => {
      try { await fn(); result[key] = 'ok'; return true; } catch (error) {
        const r = io.requests.at(-1);
        result[key] = r && r.status !== 200 ? `HTTP ${r.status}` : String(error).replace(/^Error: /, '').slice(0, 160);
        return false;
      }
    };
    if (await attempt('chainId', async () => { if (await io.call(url, 'eth_chainId', []) !== scope.chainId) throw new Error('wrong chain'); })
      && await attempt('pinnedHead', () => io.call(url, 'eth_getBlockByNumber', [hex(scope.head), false]))) {
      let found = 0, failed = 0, tried = 0, firstError: string | null = null;
      for (const w of windows) {
        tried++;
        try { found += compact(await io.call<RawLog[]>(url, 'eth_getLogs', [filter(w.from, w.to)]), [w]).length; } catch (error) {
          failed++;
          firstError ??= (() => { const r = io.requests.at(-1); return r && r.status !== 200 ? `HTTP ${r.status}` : String(error).replace(/^Error: /, '').slice(0, 160); })();
          if (failed >= 3) break;
        }
      }
      Object.assign(result, { windows: windows.length, tried, found, failed, firstError });
    }
    out.push(result);
  }
  return { measuredAt: new Date().toISOString(), expected: feed.primary.reduce((n, p) => n + p.rows.length, 0), candidates: out };
}

/** A one-host arm with a request longer than the pacing ran two requests at once in that round. */
export const overlapped = (s: Record<string, any>) => (s.endpoints?.length ?? 0) === 1 && s.requests.some((r: Request) => r.fetchMs >= PACING_MS);
/** A round counts only if it finished, matched every reference page and, on one host, never overlapped; others are listed, not averaged in. */
export function complete(s: Record<string, any>, known: number) {
  if (s.stop || overlapped(s)) return false;
  if (s.arm === 'full') return true;
  if (s.arm === 'feed') return s.pages?.reduce((n: number, p: any) => n + p.count, 0) === known;
  return s.differing?.length === 0 && s.observed === s.expected;
}

/** Per arm: n, dates, and median [min, max] of wall time, summed request time, scan and verify, requests and bytes. */
export function summarize(text: string, known: number) {
  const { header, samples } = readSamples(text);
  const stats = (xs: number[]) => [median(xs)!, Math.min(...xs), Math.max(...xs)].map(v => Math.round(v * 10) / 10);
  const arms = Object.fromEntries(Object.keys(ARMS).flatMap(arm => {
    const all = Object.values(samples).filter(s => s.arm === arm) as (typeof samples[string] & Record<string, any>)[];
    if (!all.length) return [];
    const rows = all.filter(s => complete(s, known));
    const incomplete = all.filter(s => !complete(s, known)).map(s => ({ label: s.label, stop: s.stop ?? (overlapped(s) ? `a request took over ${PACING_MS} ms` : null), observed: s.observed ?? null, differing: s.differing ?? null }));
    const wire = rows.flatMap(s => s.requests.map(r => r.wireBytes));
    return [[arm, {
      n: rows.length, incomplete, endpoints: all[0]?.endpoints ?? null, first: rows[0]?.startedAt, last: rows.at(-1)?.startedAt,
      elapsedMs: stats(rows.map(s => s.elapsedMs)), elapsedAll: rows.map(s => s.elapsedMs as number),
      requestMs: stats(rows.map(s => s.requests.reduce((n, r) => n + r.fetchMs, 0))),
      scanVerifyMs: stats(rows.map(s => s.scanMs + s.verificationMs)), requests: stats(rows.map(s => s.requests.length)),
      bytes: stats(rows.map(s => s.requests.reduce((n, r) => n + r.responseBytes, 0))),
      wireBytes: wire.every(v => v !== null) ? stats(rows.map(s => s.requests.reduce((n, r) => n + r.wireBytes!, 0))) : null,
      load: all.every(s => s.hostLoad) ? all.map(s => s.hostLoad as { maxLoad1: number; maxOtherCpuPct: number }) : null,
      ...(arm === 'full' ? { announcements: rows[0]?.announcements, agreedTo: rows[0]?.agreedTo, pageSources: [...new Set(rows.flatMap(s => s.requests.filter(r => r.operation === 'page').map(r => r.source)))] } : {}),
    }]];
  }));
  return { host: header.host, startedAt: header.startedAt, rounds: header.rounds, cpusAllowed: header.cpusAllowed as string | null,
    urls: header.urls as string[], feedCommit: (header.feedCommit ?? null) as string | null, hostLoadNote: (header.hostLoad ?? null) as string | null, pacingMs: PACING_MS, arms };
}

/** Offline check of a samples file against the reference feed: page counts and digests behind every observed and differing flag. */
export async function verify(text: string) {
  const feed = await loadReference();
  const { samples } = readSamples(text);
  const problems: string[] = [];
  for (const [label, s] of Object.entries(samples) as [string, Record<string, any>][]) {
    if (s.arm === 'full') {
      if (!s.stop && !(s.announcements > 0 && s.agreedTo > 0)) problems.push(`${label}: empty full-history result`);
      continue;
    }
    for (const p of s.pages ?? []) if (p.index < 0 || p.index >= feed.primary.length) problems.push(`${label}: page ${p.index}`);
    if (s.arm === 'feed') {
      if (!s.stop && outcome(feed, s.pages ?? []).differing.length) problems.push(`${label}: a page differs from the reference`);
      continue;
    }
    const o = outcome(feed, s.pages ?? []);
    if (o.observed !== s.observed || o.expected !== s.expected || JSON.stringify(o.differing) !== JSON.stringify(s.differing)) problems.push(`${label}: recorded outcome differs from its pages`);
  }
  return problems;
}

/** CPU ticks per process of every node or bun process except this runner and its child, from /proc/<pid>/stat. */
function busyTicks(mine: Set<number>) {
  const ticks = new Map<number, number>();
  for (const name of readdirSync('/proc')) {
    const pid = Number(name);
    if (!Number.isInteger(pid) || mine.has(pid)) continue;
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      const comm = stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')'));
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      if (Number(fields[1]) && mine.has(Number(fields[1]))) continue;
      if (/^(node|bun)$/.test(comm)) ticks.set(pid, Number(fields[11]) + Number(fields[12]));
    } catch { /* exited */ }
  }
  return ticks;
}
/** Every 2 s while `pid` runs: the 1-minute load average, and other node and bun processes' CPU% over that interval. */
function watchLoad(pid: number) {
  const mine = new Set([process.pid, pid]), hz = 100;
  const readings: { load1: number; otherCpuPct: number }[] = [];
  let last = { at: performance.now(), ticks: busyTicks(mine) };
  const read = () => {
    const now = { at: performance.now(), ticks: busyTicks(mine) };
    let used = 0;
    for (const [p, t] of now.ticks) used += t - (last.ticks.get(p) ?? t);
    readings.push({ load1: Number(readFileSync('/proc/loadavg', 'utf8').split(' ')[0]), otherCpuPct: Math.round(100 * used / hz / ((now.at - last.at) / 1000)) });
    last = now;
  };
  const timer = setInterval(read, 2000);
  return () => { clearInterval(timer); read();
    return { readings: readings.length, maxLoad1: Math.max(...readings.map(r => r.load1)), maxOtherCpuPct: Math.max(...readings.map(r => r.otherCpuPct)), measure: 'interval' }; };
}

const [command, ...args] = Bun.argv.slice(2);
if (!import.meta.main) { /* imported for summarize() and verify() */ } else if (command === 'child') {
  const [output, arm] = args as [string, Arm];
  console.log(JSON.stringify(arm === 'full' ? await fullChild(output) : arm.startsWith('feed-seq') ? await feedSeqChild(output, arm as 'feed-seq') : await rpcChild(output, arm as 'rpc')));
} else if (command === '--candidates') {
  console.log(JSON.stringify(await candidates()));
} else if (command === '--summary') {
  console.log(JSON.stringify(summarize(await Bun.file(args[0]!).text(), (await loadReference()).primary.reduce((n, p) => n + p.rows.length, 0)), null, 1));
} else if (command === '--verify') {
  const problems = await verify(await Bun.file(args[0]!).text());
  for (const p of problems) console.error(p);
  if (problems.length) process.exitCode = 1;
} else {
  const output = command, rounds = Number(args[0] ?? 9);
  const order = (args[1]?.split(',') ?? Object.keys(ARMS)) as Arm[];
  if (!output || !Number.isSafeInteger(rounds) || rounds < 1 || order.some(a => !(a in ARMS))) {
    throw new Error('Usage: [HOST_LABEL=name] bun run shared-feed:compare NEW_OUTPUT_DIR [ROUNDS] [ARM,...]');
  }
  await mkdir(output, { recursive: false });
  const feed = await loadReference();
  const cooldownC = Number(process.env.COOLDOWN_C ?? 70);
  const allowed = (await Bun.file('/proc/self/status').text()).match(/^Cpus_allowed_list:\s*(\S+)$/m)?.[1] ?? null;
  const head = await fetch(`https://api.github.com/repos/${REPO}/commits/feed`, { headers: { accept: 'application/vnd.github.sha' } }).then(r => (r.ok ? r.text() : null), () => null);
  const header = { startedAt: new Date().toISOString(), host: hostLabel(), kernel: release(), bun: Bun.version, cpusAllowed: allowed, cooldownC,
    feedId: feed.id, urls: FEED_URLS, feedCommit: head, rounds, pacingMs: PACING_MS, arms: Object.fromEntries(order.map(a => [a, ARMS[a]])),
    hostLoad: 'Per sample: 1-minute load average, and other node or bun processes\' CPU% over each 2 s interval, read by the runner' };
  const samples: Record<string, Record<string, unknown> & { requests: Request[] }> = {};
  for (let round = 1; round <= rounds; round++) {
    // Rotate the order so no arm always runs first or after the same neighbour.
    for (const arm of [...order.slice((round - 1) % order.length), ...order.slice(0, (round - 1) % order.length)]) {
      const label = `${arm}-${round}`;
      const thermal = await waitForCooldown(cooldownC);
      const startedAt = new Date().toISOString();
      const argv = arm === 'feed'
        ? [process.execPath, new URL('./remote.ts', import.meta.url).pathname, 'child', output, label, String(feed.primary.length), 'concurrent', ...FEED_URLS]
        : [process.execPath, import.meta.path, 'child', output, arm];
      const proc = Bun.spawn(argv, { stdout: 'pipe', stderr: 'inherit' });
      const stopWatch = watchLoad(proc.pid);
      const text = await new Response(proc.stdout).text();
      const exited = await proc.exited;
      const hostLoad = stopWatch();
      if (exited !== 0) throw new Error(`${label} failed`);
      const result = JSON.parse(text);
      samples[label] = { ...result, arm, startedAt, thermal, hostLoad };
      await Bun.write(`${output}/samples.jsonl`, writeSamples(header, samples));
      console.log(label, result.stop ?? `${Math.round(result.elapsedMs)} ms, ${result.requests.length} requests`);
    }
  }
}
