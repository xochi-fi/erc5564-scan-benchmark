// `bun run chain-volume:refresh`: the weekly live refresh. Read-only and keyless.
// Per chain, resumes from the last agreed block, fetches the new range from two endpoint sets with no
// provider in common, and records the new announcements only if both sets agree exactly. Then rechecks
// the hosts that silently omitted known announcements on 2026-11-26. Writes refresh/<date>.jsonl and a
// Markdown report (the pull request body). Hardware timings are not touched.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { CHAINS, chainByKey, type ChainConfig } from './chains.ts';
import { PoliteHttp, USER_AGENT, type Transport } from './http.ts';
import type { ProbeFile } from './run.ts';
import { compareSets, formatKeyed, parseKeyed, retrieveHistory } from './retrieve.ts';
import { decodePage, FEED_CHAINS, manifestSchema, pagePath } from '../feed/format.ts';
import { reader } from '../feed/verify.ts';
import { getLogsParams, quantity, rpc, rpcLogsSchema, toHex } from './rpc.ts';
import {
  REFRESH_DIR, trimSnapshot, answered, dayOfBlocks, reaskSuspects, refreshSets, chainState, formatSnapshot, reconcile, skipped, outcomeLabel, vantageComparison, disjointSets, loadBaseline, loadSnapshots, providerKey, silentVerdict, statePerMonth, stateSinceBaseline,
  type CallOutcome, type EndpointCheck, type RefreshChain, type RefreshSet, type RefreshSnapshot, type SilentCheck,
} from './refresh-state.ts';

/**
 * The published feed's agreed rows for one chain, as block:logIndex up to its agreed block. `root` holds verify.json and
 * feed A, as the `feed` branch (a/v1/<chainId>/...) or packed (a/<chainId>.jsonl, data/feed). Otherwise why it cannot be read.
 */
export async function feedRows(root: string, chainKey: string): Promise<{ through: number; keys: string[] } | { skip: string }> {
  const verifyPath = join(root, 'verify.json');
  if (!existsSync(verifyPath)) return { skip: `no verify.json in ${root}` };
  const entry = (readJson(verifyPath) as { chain: string; agreedTo: number | null; pending?: boolean }[]).find(c => c.chain === chainKey);
  const target = FEED_CHAINS.find(c => c.key === chainKey);
  if (!target) return { skip: 'not a feed chain' };
  if (!entry) return { skip: 'not in the feed\'s verify.json' };
  if (entry.pending || entry.agreedTo === null) return { skip: 'the feeds have no agreed block yet' };
  const fetch = reader(join(root, 'a'))(target.chainId);
  const manifest = manifestSchema.parse(JSON.parse(await fetch('manifest.json')));
  const keys: string[] = [];
  for (const page of manifest.pages.filter(p => p.count > 0 && p.from <= entry.agreedTo!)) {
    for (const row of decodePage(await fetch(pagePath(page)), page.from, page.to)) if (row.block <= entry.agreedTo) keys.push(`${row.block}:${row.logIndex}`);
  }
  return { through: entry.agreedTo, keys };
}

const log = (line: string) => process.stderr.write(`${new Date().toISOString().slice(11, 19)} ${line}\n`);
const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8'));

/** Seconds of chain kept back from the lower of the two heads, so a reorg or a lagging backend cannot split the sets. */
const MARGIN_S = 900;
async function headOf(transport: Transport, urls: string[]): Promise<number | null> {
  for (const url of urls) {
    const call = await rpc(transport, url, 'eth_blockNumber', [], quantity);
    if (call.result !== null) return call.result;
  }
  return null;
}

async function blockTime(transport: Transport, urls: string[], block: number): Promise<string | null> {
  for (const url of urls) {
    const call = await rpc(transport, url, 'eth_getBlockByNumber', [toHex(block), false], z.object({ timestamp: quantity }).passthrough());
    if (call.result) return new Date(call.result.timestamp * 1000).toISOString();
  }
  return null;
}

async function refreshChain(transport: Transport, dir: string, chain: ChainConfig, date: string, budget: { requests: number; minutes: number; perSet: number }): Promise<RefreshChain> {
  const baseline = loadBaseline(dir, chain.key);
  const state = chainState(baseline, loadSnapshots(dir, date));
  const fromBlock = state.throughBlock + 1;
  // Same preference as the probe-informed run, silent and suspect hosts left out; fixed sets where the split fails (FIXED_SETS).
  const [setA, setB] = refreshSets(dir, chain.key, budget.perSet).sets;
  const entry: RefreshChain = {
    status: 'failed', reason: null, fromBlock, toBlock: null, throughTime: null, baselineThroughTime: null,
    sets: [setA, setB].map((urls): RefreshSet => ({ endpoints: urls.map(url => new URL(url).host), head: null, success: false, failure: null, requests: 0, count: null })),
    comparison: null, identities: [], lastTime: null,
  };
  if (setA.length === 0 || setB.length === 0) { entry.reason = 'fewer than two independent providers'; return entry; }
  const heads = await Promise.all([headOf(transport, setA), headOf(transport, setB)]);
  heads.forEach((head, i) => { entry.sets[i]!.head = head; });
  if (heads.some(head => head === null)) { entry.reason = `no head from set ${heads[0] === null ? 'A' : 'B'}`; return entry; }
  const urls = [...setA, ...setB];
  // Block time measured over the last 1,000 blocks (chain configs carry stale rough values, e.g. Base at 2 s).
  const low = Math.min(...(heads as number[]));
  const [t1, t0] = await Promise.all([blockTime(transport, urls, low), blockTime(transport, urls, low - 1000)]);
  const blockSeconds = t1 !== null && t0 !== null && t1 > t0 ? (Date.parse(t1) - Date.parse(t0)) / 1000 / 1000 : chain.blockSeconds;
  const toBlock = low - Math.ceil(MARGIN_S / blockSeconds);
  entry.blockSeconds = blockSeconds;
  if (toBlock < fromBlock) { entry.reason = `no new blocks past ${fromBlock - 1}`; return entry; }
  log(`[${chain.key}] ${fromBlock}..${toBlock} (${toBlock - fromBlock + 1} blocks, ${blockSeconds.toFixed(2)} s/block); A ${entry.sets[0]!.endpoints.join(', ')}; B ${entry.sets[1]!.endpoints.join(', ')}`);
  const results = await Promise.all([setA, setB].map(endpoints => retrieveHistory(transport, {
    endpoints, fromBlock, toBlock, initialSpan: 10_000, maxRequests: budget.requests, maxMs: budget.minutes * 60_000,
  })));
  results.forEach((r, i) => Object.assign(entry.sets[i]!, { success: r.success, failure: r.failure, requests: r.requests, count: r.logs.length, served: r.served }));
  // Both sets cover [fromBlock, common]. A set that stopped early (budget, errors) still lets the agreed prefix advance.
  const common = Math.min(...results.map(r => r.checkpoint)) - 1;
  const stopped = results.map((r, i) => (r.success ? null : `set ${'AB'[i]} stopped at block ${r.checkpoint}: ${r.failure}`)).filter(Boolean).join('; ');
  if (common < fromBlock) { entry.reason = stopped; return entry; }
  const [a, b] = results.map(r => r.logs.filter(l => l.blockNumber <= common).map(formatKeyed)) as [string[], string[]];
  const comparison = compareSets(a.map(parseKeyed), b.map(parseKeyed));
  entry.comparison = { missing: comparison.missing, extra: comparison.extra, txMismatch: comparison.txMismatch };
  entry.toBlock = common;
  if (!comparison.exact) {
    entry.status = 'disagree';
    entry.reason = `set A ${a.length}, set B ${b.length} through block ${common}: ${comparison.missing.length} only in A, ${comparison.extra.length} only in B, ${comparison.txMismatch.length} tx mismatches`;
    entry.toBlock = null;
    return entry;
  }
  if (stopped) entry.reason = `partial: agreed through ${common} of ${toBlock}; ${stopped}`;
  entry.throughTime = await blockTime(transport, urls, common);
  if (entry.throughTime === null) { entry.status = 'failed'; entry.reason = `no timestamp for block ${common}`; entry.toBlock = null; return entry; }
  if (state.baselineThroughTime === null) entry.baselineThroughTime = await blockTime(transport, urls, baseline.toBlock);
  entry.identities = a;
  const last = a.at(-1);
  if (last !== undefined) entry.lastTime = await blockTime(transport, urls, parseKeyed(last).blockNumber);
  entry.status = 'agreed';
  log(`[${chain.key}] agreed: ${a.length} new, ${results[0]!.requests} + ${results[1]!.requests} requests`);
  return entry;
}

/** Re-asks each silent host for the recorded known announcements, in the recorded windows, beside a control endpoint. */
async function recheckSilent(transport: Transport, dir: string, chain: ChainConfig): Promise<SilentCheck[]> {
  const path = join(dir, 'consistency', `${chain.key}.json`);
  if (!existsSync(path)) return [];
  const recorded = readJson(path);
  const probe = readJson(join(dir, 'probe', `${chain.key}.json`)) as ProbeFile;
  const caught = `consistency check ${String(recorded.measuredAt).slice(0, 10)}`;
  // Re-ask suspects: rechecked at the window they failed on, for the rows they missed, and counted rather than given a verdict.
  const suspects = reaskSuspects(dir, chain.key).filter(s => !recorded.endpoints.some((e: any) => e.host === s.host && e.empty > 0))
    .map(s => ({ host: s.host, url: probe.endpoints.find(e => e.host === s.host)!.url, window: s.window, targets: s.targets, caught: `re-ask ${s.date}` }));
  const silent = [...recorded.endpoints.filter((e: any) => e.empty > 0).map((e: any) => ({ ...e, caught })), ...suspects];
  if (silent.length === 0) return [];
  const silentProviders = new Set(silent.map((e: any) => providerKey(e.host)));
  // Control: an endpoint that returned every target on 2026-11-26, widest window first.
  const control = recorded.endpoints
    .filter((e: any) => e.returned === e.checks.length && !silentProviders.has(providerKey(e.host)))
    .sort((x: any, y: any) => y.window - x.window)[0];
  const targets = (recorded.targets as string[]).map(key => ({ key, blockNumber: Number(key.split(':')[0]) }));
  /** One request per window; each target in it is returned or empty. */
  const ask = async (url: string, from: number, window: number, keys: string[]) => {
    const call = await rpc(transport, url, 'eth_getLogs', getLogsParams(from, from + window - 1), rpcLogsSchema);
    const got = new Set((call.result ?? []).map(l => `${l.blockNumber}:${l.logIndex}`));
    return keys.map(key => ({ key, outcome: call.error ? `error: ${call.error.kind}` : got.has(key) ? 'returned' : 'empty', message: call.error?.message.slice(0, 120) ?? null }));
  };
  return Promise.all(silent.map(async (endpoint: any): Promise<SilentCheck> => {
    const checks: SilentCheck['checks'] = [];
    const own = endpoint.targets ? (endpoint.targets as string[]).map(key => ({ key, blockNumber: Number(key.split(':')[0]) })) : targets;
    const windows = new Map<number, string[]>();
    for (const t of own) {
      const from = Math.max(probe.deployBlock, t.blockNumber - Math.floor(endpoint.window / 2));
      // Targets in one block share a window: ask it once.
      const shared = [...windows.keys()].find(f => t.blockNumber >= f && t.blockNumber < f + endpoint.window);
      windows.set(shared ?? from, [...(windows.get(shared ?? from) ?? []), t.key]);
    }
    for (let attempt = 1; attempt <= 2; attempt++) {
      for (const [from, keys] of windows) {
        const [mine, ctl] = await Promise.all([
          ask(endpoint.url, from, endpoint.window, keys),
          // A re-ask suspect's targets are rows two disjoint sets agreed on, and no other keyless host serves its window: no control call.
          endpoint.targets ? Promise.resolve(keys.map(key => ({ key, outcome: 'returned', message: null })))
            : control ? ask(control.url, from, endpoint.window, keys) : Promise.resolve(keys.map(key => ({ key, outcome: 'none', message: null }))),
        ]);
        mine.forEach((m, i) => checks.push({ target: m.key, attempt, outcome: m.outcome, control: ctl[i]!.outcome, message: m.message }));
      }
    }
    const outcomes = checks.map(c => c.outcome);
    const result: SilentCheck = {
      chain: chain.key, host: endpoint.host, url: endpoint.url, window: endpoint.window, control: endpoint.targets ? 'agreed rows' : control?.host ?? null, checks,
      returned: outcomes.filter(o => o === 'returned').length, empty: outcomes.filter(o => o === 'empty').length,
      errors: outcomes.filter(o => o.startsWith('error')).length, verdict: endpoint.targets ? 'counted' : silentVerdict(checks), caught: endpoint.caught,
    };
    log(`[${chain.key}] ${endpoint.host}: ${result.verdict} (${result.returned} returned, ${result.empty} empty, ${result.errors} errors; control ${result.control})`);
    return result;
  }));
}

/** Every endpoint the 2026-11-26 probe tried: 10 recent blocks, then its recorded span. Comparable across vantages. */
async function checkEndpoints(transport: Transport, dir: string, chain: ChainConfig, head: number): Promise<EndpointCheck[]> {
  const probe = readJson(join(dir, 'probe', `${chain.key}.json`)) as ProbeFile;
  const call = async (url: string, from: number, to: number): Promise<CallOutcome> => {
    const r = await rpc(transport, url, 'eth_getLogs', getLogsParams(from, to), rpcLogsSchema);
    return { ok: r.error === null, kind: r.error?.kind ?? null, code: r.error?.code ?? null, httpStatus: r.http.status, rateLimitHits: r.http.rateLimitHits };
  };
  const checks: EndpointCheck[] = [];
  let next = 0;
  // Six at a time; pacing stays per provider in the transport.
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (next < probe.endpoints.length) {
      const e = probe.endpoints[next++]!;
      const recent = await call(e.url, head - 9, head);
      const range = e.status === 'usable' ? e.range : null;
      let span: EndpointCheck['span'] = null;
      if (range?.unbounded) span = { blocks: 'whole history', outcome: await call(e.url, probe.deployBlock, head) };
      else if (range && range.maxOk > 10) span = { blocks: range.maxOk, outcome: await call(e.url, head - range.maxOk + 1, head) };
      checks.push({ chain: chain.key, host: e.host, recent, span });
    }
  }));
  const order = new Map(probe.endpoints.map((e, i) => [e.host, i]));
  checks.sort((a, b) => order.get(a.host)! - order.get(b.host)!);
  log(`[${chain.key}] endpoints: ${checks.filter(c => (c.recent as CallOutcome).ok).length} of ${checks.length} answer getLogs; recorded span holds on ${checks.filter(c => (c.span?.outcome as CallOutcome | undefined)?.ok).length} of ${checks.filter(c => c.span).length}`);
  return checks;
}

/** Runner kind and cloud region, never an address. GitHub-hosted runners are Azure VMs; the region comes from the instance metadata service. */
async function detectVantage(flag: string | undefined): Promise<string> {
  if (flag) return flag;
  if (process.env.GITHUB_ACTIONS !== 'true') return 'unknown (pass --vantage)';
  const kind = process.env.RUNNER_ENVIRONMENT === 'github-hosted' ? 'GitHub-hosted runner' : 'self-hosted runner';
  try {
    const response = await fetch('http://169.254.169.254/metadata/instance/compute/location?api-version=2021-02-01&format=text',
      { headers: { Metadata: 'true' }, signal: AbortSignal.timeout(2000) });
    const region = (await response.text()).trim();
    if (response.ok && /^[a-z0-9]{2,30}$/.test(region)) return `${kind}, Azure ${region}`;
  } catch { /* not on Azure, or metadata blocked */ }
  return `${kind}, region unknown`;
}

const n = (value: number) => value.toLocaleString('en-US');

function report(dir: string, snapshot: RefreshSnapshot): string {
  const lines = [
    `Chain-volume refresh, ${snapshot.date}, from ${snapshot.vantage}.`,
    '', '| Chain | Status | Announcements | New this run | Checked through | Requests A + B | Note |', '| --- | --- | ---: | ---: | --- | ---: | --- |',
  ];
  const problems: string[] = [];
  for (const [key, entry] of Object.entries(snapshot.chains)) {
    const state = chainState(loadBaseline(dir, key), [...loadSnapshots(dir, snapshot.date), snapshot]);
    const requests = entry.sets.map(s => n(s.requests)).join(' + ');
    const through = `${n(state.throughBlock)}${state.throughTime ? ` (${state.throughTime.slice(0, 16)}Z)` : ''}`;
    lines.push(`| ${chainByKey(key).name} | ${entry.status} | ${n(state.count)} | ${entry.status === 'agreed' ? n(entry.identities.length) : '-'} | ${through} | ${requests} | ${entry.reason ?? ''} |`);
    if (entry.status !== 'agreed') problems.push(`- ${chainByKey(key).name}: ${entry.status}, ${entry.reason}. Count left at the last agreed block; next run retries from ${n(entry.fromBlock)}.`);
    if (entry.status === 'agreed' && entry.reason?.startsWith('partial')) problems.push(`- ${chainByKey(key).name}: ${entry.reason}. Only that prefix is counted; the next run continues from there.`);
  }
  lines.push('', '| Chain | Silent host | Caught by | Now | Returned / empty / errors | Control |', '| --- | --- | --- | --- | --- | --- |');
  for (const check of snapshot.silent) {
    const now = check.verdict === 'counted' ? `${check.empty} empty of ${check.returned + check.empty} at ${n(check.window)} blocks` : check.verdict;
    // A re-ask suspect is unnamed in the report (the snapshot keeps the host): the attribution is likely, not proven.
    lines.push(`| ${chainByKey(check.chain).name} | ${check.verdict === 'counted' ? `one ${chainByKey(check.chain).name} endpoint` : check.host} | ${check.caught ?? '-'} | ${now} | ${check.returned} / ${check.empty} / ${check.errors} | ${check.control ?? 'none'} |`);
    if (check.verdict === 'inconclusive' || check.verdict === 'errors') problems.push(`- ${check.host} (${check.chain}): ${check.verdict}; the control did not return the targets or the host errored.`);
    if (check.verdict === 'returns all') problems.push(`- ${check.host} (${check.chain}) now returns every known announcement. Review the chain-volume findings before merging.`);
  }
  // Feed check: one row per chain, every run, so a skipped or stale check never reads as a clean one.
  lines.push('', `Feed check against ${snapshot.feed ?? 'no feed'}:`, '', '| Chain | Status | Through block | Refresh | Feed | Only in feed | Only in refresh |', '| --- | --- | ---: | ---: | ---: | --- | --- |');
  const keys = (k: string[]) => (k.length ? `${k.length}: ${k.slice(0, 5).join(', ')}${k.length > 5 ? ', …' : ''}` : '0');
  const num = (v: number | null) => (v === null ? '-' : n(v));
  for (const r of snapshot.reconcile ?? []) {
    const name = chainByKey(r.chain).name;
    lines.push(`| ${name} | ${r.status}${r.reason ? `: ${r.reason}` : ''}${r.behind ? `; ${r.behind > 0 ? 'feed' : 'refresh'} ${n(Math.abs(r.behind))} blocks behind` : ''} | ${num(r.through)} | ${num(r.refresh)} | ${num(r.feed)} | ${keys(r.onlyFeed)} | ${keys(r.onlyRefresh)} |`);
    if (r.status === 'differs') problems.push(`- ${name}: the refresh and the feed's agreed rows differ through block ${num(r.through)} (${keys(r.onlyFeed)} only in the feed, ${keys(r.onlyRefresh)} only in the refresh). Recheck the range (bun run chain-volume:recheck).`);
    if (r.status === 'skipped') problems.push(`- ${name}: not checked against the feed (${r.reason}).`);
    if (r.behind) problems.push(`- ${name}: the ${r.behind > 0 ? 'feed' : 'refresh'} is ${n(Math.abs(r.behind))} blocks behind the ${r.behind > 0 ? 'refresh' : 'feed'}, more than a day; rows past block ${num(r.through)} are unchecked.`);
  }
  const answering = (chain: string) => snapshot.endpoints.filter(e => e.chain === chain && answered(e.recent)).length;
  lines.push('', `Endpoints answering getLogs from this vantage: ${Object.keys(snapshot.chains).map(c => `${chainByKey(c).name} ${answering(c)}/${snapshot.endpoints.filter(e => e.chain === c).length}`).join(', ')}.`);
  const { columns, rows } = vantageComparison([...loadSnapshots(dir, snapshot.date), snapshot]);
  if (rows.length > 0) {
    lines.push('', `${rows.length} checks differ between vantages:`, '',
      `| Chain | Endpoint | Check | ${columns.map(c => `${c.vantage} (${c.date})`).join(' | ')} |`, `| --- | --- | --- | ${columns.map(() => '---').join(' | ')} |`,
      ...rows.slice(0, 40).map(r => `| ${chainByKey(r.chain).name} | ${r.host} | ${r.measure} | ${r.cells.join(' | ')} |`));
    if (rows.length > 40) lines.push(`\n${rows.length - 40} more in docs/chain-volume.md.`);
  } else if (columns.length < 2) lines.push('', 'One vantage recorded; nothing to compare.');
  if (problems.length > 0) lines.push('', '**Needs review**', '', ...problems);
  return `${lines.join('\n')}\n`;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: process.argv.slice(2), strict: true,
    options: {
      output: { type: 'string', default: 'data/chain-volume' },
      chains: { type: 'string', default: CHAINS.map(c => c.key).join(',') },
      'max-requests': { type: 'string', default: '6000' },
      'max-minutes': { type: 'string', default: '40' },
      'per-set': { type: 'string', default: '4' },
      report: { type: 'string' },
      runner: { type: 'string', default: process.env.GITHUB_ACTIONS === 'true' ? 'github-actions' : hostname().split('.')[0]! },
      vantage: { type: 'string' },
      // The published feed to reconcile against: the `feed` branch checked out, or the packed copy in data/feed.
      feed: { type: 'string', default: 'data/feed' },
      // Which copy that is, for the record: e.g. "feed branch 435ff80"; default names the committed seed.
      'feed-label': { type: 'string' },
    },
  });
  const dir = resolve(values.output);
  const date = new Date().toISOString().slice(0, 10);
  const budget = { requests: Number(values['max-requests']), minutes: Number(values['max-minutes']), perSet: Number(values['per-set']) };
  // ≤4 requests/s per provider (METHODS.md, Live RPC): hostnames of one operator share a pacing slot.
  const transport = new PoliteHttp({ minIntervalMs: 250, keyOf: url => providerKey(url.host) });
  log(`User-Agent: ${USER_AGENT}; budget ${budget.requests} requests per set per chain, ${budget.minutes} min`);
  const chains = values.chains.split(',').map(chainByKey);
  const snapshot: RefreshSnapshot = {
    kind: 'chain-volume-refresh', version: 1, date, measuredAt: new Date().toISOString(), runner: values.runner, vantage: await detectVantage(values.vantage),
    userAgent: USER_AGENT, chains: {}, silent: [], endpoints: [],
  };
  // Chains one after another: a provider serving several chains sees one paced stream.
  for (const chain of chains) {
    try {
      snapshot.chains[chain.key] = await refreshChain(transport, dir, chain, date, budget);
    } catch (error) {
      snapshot.chains[chain.key] = {
        status: 'failed', reason: `error: ${error instanceof Error ? error.message : String(error)}`.slice(0, 300), fromBlock: -1, toBlock: null,
        throughTime: null, baselineThroughTime: null, sets: [], comparison: null, identities: [], lastTime: null,
      };
    }
    snapshot.silent.push(...await recheckSilent(transport, dir, chain));
    const heads = (snapshot.chains[chain.key]?.sets ?? []).map(set => set.head).filter((h): h is number => h !== null);
    const head = heads.length > 0 ? Math.min(...heads) : null;
    if (head !== null) snapshot.endpoints.push(...await checkEndpoints(transport, dir, chain, head));
  }
  // Reconcile with the feed: both count only what two disjoint provider sets agreed on, so any difference is a miss on one side.
  snapshot.feed = values['feed-label'] ?? `${values.feed} (committed seed)`;
  snapshot.reconcile = [];
  for (const key of Object.keys(snapshot.chains)) {
    const rows = await feedRows(resolve(values.feed), key).catch((error: unknown) => ({ skip: `feed read failed: ${String(error).slice(0, 160)}` }));
    const day = dayOfBlocks([...loadSnapshots(dir, date), snapshot], key, chainByKey(key).blockSeconds);
    snapshot.reconcile.push('skip' in rows ? skipped(key, rows.skip)
      : reconcile(chainState(loadBaseline(dir, key), [...loadSnapshots(dir, date), snapshot]), rows.keys, rows.through, day));
  }
  await mkdir(join(dir, REFRESH_DIR), { recursive: true });
  await writeFile(join(dir, REFRESH_DIR, `${date}.jsonl`), formatSnapshot(snapshot));
  // Only the newest snapshot keeps per-endpoint lines; the weekly job commits the trimmed older files with the new one.
  for (const name of readdirSync(join(dir, REFRESH_DIR)).filter(f => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f) && f < `${date}.jsonl`)) {
    const path = join(dir, REFRESH_DIR, name), text = readFileSync(path, 'utf8'), trimmed = trimSnapshot(text);
    if (trimmed !== text) await writeFile(path, trimmed);
  }
  log(`wrote ${join(dir, REFRESH_DIR, `${date}.jsonl`)}`);
  const text = report(dir, snapshot);
  if (values.report) await writeFile(values.report, text);
  process.stdout.write(text);
  for (const [key, entry] of Object.entries(snapshot.chains)) {
    if (entry.status === 'agreed') {
      const state = chainState(loadBaseline(dir, key), loadSnapshots(dir));
      log(`[${key}] ${state.count} total, ${statePerMonth(state)?.toFixed(1)}/month, since baseline ${stateSinceBaseline(state)?.perDay.toFixed(2)}/day`);
    }
  }
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
