// `bun run shared-feed:compare NEW_OUTPUT_DIR [ROUNDS]`: the feed-against-RPC replay as one session. Each round runs
// every arm in a fresh process, in rotating order: the benchmark feed from two hosts (concurrent GETs), one RPC
// provider, four providers at once, a two-provider cross-check, and the published Base feed's full history.
// Live, read-only, keyless; at most one request per 500 ms per RPC host. RPC and the published feed ask for gzip or
// brotli and record body bytes as received, so wire bytes compare with the benchmark feed's.
// `bun run shared-feed:compare --summary SAMPLES_JSONL` prints the per-arm summary the tables read.
import { mkdir } from 'node:fs/promises';
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib';
import { release } from 'node:os';
import { getAnnouncementsForUser } from '@scopelift/stealth-address-sdk';
import { agree, manifestSchema } from '../feed/format.ts';
import { filter, hex } from '../shared/announcer.ts';
import { rpc, scope } from '../shared/base-windows.ts';
import { generateFixture } from '../shared/fixtures.ts';
import { hostLabel, waitForCooldown } from '../shared/host.ts';
import { decodeAnnouncements, type RawLog } from '../shared/raw-logs.ts';
import { median } from '../shared/stats.ts';
import { toLogs } from '../seed-recovery/run.ts';
import { compact, digest, expand, loadReference, warmPage } from './feed.ts';
import { readSamples, writeSamples, type Request } from './remote-format.ts';

const PACING_MS = 500;
/** Receipt-checked announcements in the replayed windows (data/rpc-recovery/reference.json). */
const KNOWN = 48;
const PUBLISHED = 'https://raw.githubusercontent.com/xochi-fi/erc5564-scan-benchmark/feed/';
/** The benchmark feed of the recorded remote runs: one commit's files on two hosts. */
export const FEED_URLS = [
  'https://raw.githubusercontent.com/xochi-fi/erc5564-scan-benchmark/7b781925bbba53360c51da4199a16b12af138957/data/shared-feed/static/tenderly/',
  'https://cdn.jsdelivr.net/gh/xochi-fi/erc5564-scan-benchmark@7b781925bbba53360c51da4199a16b12af138957/data/shared-feed/static/sentio/',
];
export const ARMS = {
  feed: { label: 'Feed, two hosts, concurrent GETs' },
  rpc: { label: 'RPC, one provider', endpoints: [rpc.tenderly] },
  // No fourth independent keyless provider served these windows on 2026-11-29 (METHODS "Shared feed").
  'rpc-3': { label: 'RPC, three providers at once', endpoints: [rpc.tenderly, rpc.sentio, rpc.pocket] },
  'rpc-cross': { label: 'RPC, two providers cross-checked', endpoints: [rpc.tenderly, rpc.sentio] },
  full: { label: 'Published feed, Base full history' },
} as const;
type Arm = keyof typeof ARMS;

/** Fetch with timing and bytes; requests to one host start at least PACING_MS apart when `paced`. */
function transport(paced: boolean) {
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
    const start = performance.now();
    const response = await fetch(url, {
      ...(body === undefined ? {} : { method: 'POST', body }),
      headers: { 'accept-encoding': 'gzip, br', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      redirect: 'error', signal: AbortSignal.timeout(30_000), decompress: false,
    } as RequestInit);
    // Body bytes as sent, then decoded here: chunked responses carry no Content-Length.
    const wire = new Uint8Array(await response.arrayBuffer());
    const encoding = response.headers.get('content-encoding');
    const bytes = encoding === 'gzip' ? gunzipSync(wire) : encoding === 'br' ? brotliDecompressSync(wire) : encoding === 'deflate' ? inflateSync(wire) : wire;
    requests.push({ source, operation, status: response.status, responseBytes: bytes.byteLength,
      wireBytes: wire.byteLength, cache: encoding, servedBy: host, fetchMs: performance.now() - start });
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

/** One RPC arm: setup checks per provider, then every window of every page, scanned page by page. */
async function rpcChild(output: string, arm: 'rpc' | 'rpc-3' | 'rpc-cross') {
  const feed = await loadReference();
  const endpoints: readonly string[] = ARMS[arm].endpoints;
  const io = transport(true);
  // One fixture directory per child: the generator refuses to overwrite.
  const dir = `${output}/synthetic/${arm}-${process.pid}`;
  const synthetic = await generateFixture(dir, { seed: 'phase6:base:v1', count: 4, matchEvery: 2 });
  const fixtures = (await Bun.file(`${dir}/announcements.jsonl`).text()).trim().split('\n').map(line => JSON.parse(line) as RawLog);
  const fixturePages = [2, 2, warmPage + 1, warmPage + 1];
  let scanMs = 0, verificationMs = 0, stop: string | null = null;
  const pages: { index: number; count: number; digest: string; expected: number }[] = [];
  const start = performance.now();
  try {
    await Promise.all(endpoints.map(async url => {
      if (await io.call(url, 'eth_chainId', []) !== scope.chainId) throw new Error('Wrong chain');
      const pinned = await io.call<{ hash: string }>(url, 'eth_getBlockByNumber', [hex(scope.head), false]);
      if (pinned.hash.toLowerCase() !== feed.manifest.headHash) throw new Error('Wrong head');
    }));
    // Every window is requested at once; each host's queue keeps its own pace, so `rpc` runs one at a time.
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
      await getAnnouncementsForUser({ ...synthetic.recipient, announcements: decodeAnnouncements(expand(rows)) });
      const matches = await getAnnouncementsForUser({ ...synthetic.recipient, announcements: decodeAnnouncements(fixtures.filter((_, i) => fixturePages[i] === index)) });
      scanMs += performance.now() - began;
      if (matches.length !== synthetic.expectedIndices.filter(i => fixturePages[i] === index).length) throw new Error('Incorrect synthetic matches');
      // A short or altered page is recorded, not thrown: the summary reports the round instead of averaging it in.
      pages.push({ index, count: rows.length, digest: digest(rows), expected: feed.primary[index]!.rows.length });
    }
  } catch (error) {
    stop = String(error);
  }
  const observed = pages.reduce((n, p) => n + p.count, 0), expected = feed.primary.reduce((n, p) => n + p.rows.length, 0);
  const differing = pages.filter(p => p.digest !== digest(feed.primary[p.index]!.rows)).map(p => p.index);
  return { arm, endpoints, elapsedMs: performance.now() - start, scanMs, verificationMs, stop, observed, expected, differing, pages, requests: io.requests };
}

/** The published Base feed, both sides, from the deploy block: what a cold full-history start fetches and scans. */
async function fullChild(output: string) {
  const io = transport(false);
  const synthetic = await generateFixture(`${output}/synthetic/full-${process.pid}`, { seed: 'phase6:base:v1', count: 4, matchEvery: 2 });
  let stop: string | null = null, scanMs = 0, announcements = 0, agreedTo = 0;
  const start = performance.now();
  try {
    const side = (s: 'a' | 'b') => (path: string) => io.get(`feed-${s}`, `${PUBLISHED}${s}/v1/8453/${path}`, path === 'manifest.json' ? 'manifest' : 'page');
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
  return { arm: 'full', elapsedMs: performance.now() - start, scanMs, verificationMs: 0, stop, announcements, agreedTo, requests: io.requests };
}

/** Keyless Base endpoints considered for a fourth concurrent provider; Tenderly's second hostname is the same operator. */
export const CANDIDATES = ['https://base-rpc.publicnode.com', 'https://8453.rpc.thirdweb.com', 'https://rpc.degenprotocol.io/base',
  'https://base.public.blockpi.network/v1/rpc/public', 'https://base.drpc.org', 'https://base-public.nodies.app', 'https://rpc.baseazul.dev'];
/** Each candidate gets the arm's own calls: chain id, the pinned head block, and every getLogs window holding an announcement. */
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
      let found = 0, failed = 0, firstError: string | null = null;
      for (const w of windows) {
        try { found += compact(await io.call<RawLog[]>(url, 'eth_getLogs', [filter(w.from, w.to)]), [w]).length; } catch (error) {
          failed++;
          firstError ??= (() => { const r = io.requests.at(-1); return r && r.status !== 200 ? `HTTP ${r.status}` : String(error).replace(/^Error: /, '').slice(0, 160); })();
          if (failed >= 3) break;
        }
      }
      Object.assign(result, { windows: windows.length, found, failed, firstError });
    }
    out.push(result);
  }
  return { measuredAt: new Date().toISOString(), expected: KNOWN, candidates: out };
}

/** Per arm: n, dates, and median [min, max] of wall time, summed request time, scan and verify, requests and bytes. */
export function summarize(text: string) {
  const { header, samples } = readSamples(text);
  const stats = (xs: number[]) => [median(xs)!, Math.min(...xs), Math.max(...xs)].map(v => Math.round(v * 10) / 10);
  const replaced = (header.replaced ?? []) as { label: string; reason: string }[];
  const dropped = new Set(replaced.map(r => r.label));
  const arms = Object.fromEntries(Object.keys(ARMS).map(arm => {
    const all = Object.values(samples).filter(s => s.arm === arm && !dropped.has(s.label)) as (typeof samples[string] & Record<string, any>)[];
    // A round counts only if it finished and matched every reference page; others are listed, not averaged in.
    const complete = (s: Record<string, any>) => !s.stop && (arm === 'full' || (s.differing?.length === 0 && s.observed === s.expected)
      || (arm === 'feed' && s.pages?.reduce((n: number, p: any) => n + p.count, 0) === KNOWN));
    const rows = all.filter(complete);
    const incomplete = all.filter(s => !complete(s)).map(s => ({ label: s.label, stop: s.stop ?? null, observed: s.observed ?? null, differing: s.differing ?? null }));
    const wire = rows.flatMap(s => s.requests.map(r => r.wireBytes));
    return [arm, {
      n: rows.length, incomplete, endpoints: all[0]?.endpoints ?? null, first: rows[0]?.startedAt, last: rows.at(-1)?.startedAt,
      elapsedMs: stats(rows.map(s => s.elapsedMs)), requestMs: stats(rows.map(s => s.requests.reduce((n, r) => n + r.fetchMs, 0))),
      scanVerifyMs: stats(rows.map(s => s.scanMs + s.verificationMs)), requests: stats(rows.map(s => s.requests.length)),
      bytes: stats(rows.map(s => s.requests.reduce((n, r) => n + r.responseBytes, 0))),
      wireBytes: wire.every(v => v !== null) ? stats(rows.map(s => s.requests.reduce((n, r) => n + r.wireBytes!, 0))) : null,
      wireShare: wire.filter(v => v !== null).length / wire.length,
      found: rows.length ? Math.min(...rows.map(s => s.observed ?? s.pages?.reduce((n: number, p: any) => n + p.count, 0) ?? 0)) : null,
      ...(arm === 'full' ? { announcements: rows[0]?.announcements, agreedTo: rows[0]?.agreedTo } : {}),
    }];
  }));
  return { host: header.host, startedAt: header.startedAt, rounds: header.rounds, pacingMs: PACING_MS, replaced, arms };
}

const [command, ...args] = Bun.argv.slice(2);
if (!import.meta.main) { /* imported for summarize() */ } else if (command === 'child') {
  const [output, arm] = args as [string, Arm];
  console.log(JSON.stringify(arm === 'full' ? await fullChild(output) : await rpcChild(output, arm as 'rpc')));
} else if (command === '--candidates') {
  console.log(JSON.stringify(await candidates(), null, 1));
} else if (command === '--summary') {
  console.log(JSON.stringify(summarize(await Bun.file(args[0]!).text()), null, 1));
} else {
  const output = command, rounds = Number(args[0] ?? 9);
  if (!output || !Number.isSafeInteger(rounds) || rounds < 1) throw new Error('Usage: [HOST_LABEL=name] bun run shared-feed:compare NEW_OUTPUT_DIR [ROUNDS]');
  await mkdir(output, { recursive: false });
  const feed = await loadReference();
  const cooldownC = Number(process.env.COOLDOWN_C ?? 70);
  const allowed = (await Bun.file('/proc/self/status').text()).match(/^Cpus_allowed_list:\s*(\S+)$/m)?.[1] ?? null;
  const header = { startedAt: new Date().toISOString(), host: hostLabel(), kernel: release(), bun: Bun.version, cpusAllowed: allowed, cooldownC,
    feedId: feed.id, urls: FEED_URLS, rounds, pacingMs: PACING_MS, arms: ARMS };
  const samples: Record<string, Record<string, unknown> & { requests: Request[] }> = {};
  const order = Object.keys(ARMS) as Arm[];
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
      const text = await new Response(proc.stdout).text();
      if (await proc.exited !== 0) throw new Error(`${label} failed`);
      const result = JSON.parse(text);
      samples[label] = { ...result, arm, startedAt, thermal };
      await Bun.write(`${output}/samples.jsonl`, writeSamples(header, samples));
      console.log(label, result.stop ?? `${Math.round(result.elapsedMs)} ms, ${result.requests.length} requests`);
    }
  }
}
