// `bun run sender-lookup`: ERC-6538 registrations, stealthMetaAddressOf over the probed keyless endpoints, ENS names. Read-only.
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { createPublicClient, custom, namehash, ccipRequest } from 'viem';
import { mainnet } from 'viem/chains';
import { getStealthMetaAddress } from '@scopelift/stealth-address-sdk';
import { CHAINS, chainByKey, type ChainConfig } from '../chain-volume/chains.ts';
import { PoliteHttp, USER_AGENT, type Transport } from '../chain-volume/http.ts';
import { blockscoutDeploy, blockscoutV2Logs, etherscanLogs } from '../chain-volume/indexers.ts';
import { codeSchema, findDeployBlock } from '../chain-volume/probe.ts';
import { disjointSets, providerKey } from '../chain-volume/refresh-state.ts';
import { compareSets, formatKeyed, parseKeyed, retrieveHistory } from '../chain-volume/retrieve.ts';
import { hex, quantity, rpc, toHex } from '../chain-volume/rpc.ts';
import type { ProbeFile } from '../chain-volume/run.ts';
import { median } from '../shared/stats.ts';
import { DATA, readRecorded, writeRecorded, type ChainRecord, type EndpointRow, type RegistrationRow } from './record.ts';
import { REGISTRY, REGISTRY_FILTER, UNREGISTERED, decodeRegistration, latestEntries, lookupData, lookupVerdict, summarize, type LookupVerdict, type Registration } from './registry.ts';

const VOLUME = 'data/chain-volume';
const log = (line: string) => process.stderr.write(`${new Date().toISOString().slice(11, 19)} ${line}\n`);
const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
/** Indented JSON with flat arrays and flat objects on one line each. */
export const compactJson = (value: unknown) =>
  JSON.stringify(value, null, 1).replace(/[\[{]\n[^\[\]{}]*?\n *[\]}]/g, block => block.replace(/\n */g, ' ').replace(/([\[{]) /, '$1').replace(/ ([\]}])$/, '$1'));
async function writeJson(path: string, value: unknown) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${compactJson(value)}\n`);
}
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]!); }
  }));
  return out;
}

const polite = new PoliteHttp({ minIntervalMs: 275, keyOf: url => providerKey(url.host) });
// Pocket load-balances archive and pruned backends: a pruned answer is retried rather than abandoning the endpoint.
const transport: Transport = {
  async request(url, init) {
    let result = await polite.request(url, init);
    for (let retry = 0; retry < 6 && /pruned history unavailable/.test(result.text); retry++) result = await polite.request(url, init);
    return result;
  },
};
const probeOf = (chain: string) => readJson(join(VOLUME, 'probe', `${chain}.json`)) as ProbeFile;
const silentHosts = (chain: string) => new Set<string>(readJson(join(VOLUME, 'consistency', `${chain}.json`)).endpoints.filter((e: any) => e.empty > 0).map((e: any) => e.host));

function rankedEndpoints(chain: string): Array<{ url: string; host: string }> {
  const silent = silentHosts(chain);
  const span = (e: ProbeFile['endpoints'][number]) => (e.range?.unbounded ? Number.MAX_SAFE_INTEGER : e.range?.maxOk ?? 0);
  return probeOf(chain).endpoints
    .filter(e => e.status === 'usable' && e.servesDeployBlock === true && e.firstLogReturned !== false && !silent.has(e.host))
    .sort((a, b) => span(b) - span(a) || (a.latency.medianMs ?? 1e9) - (b.latency.medianMs ?? 1e9));
}

async function headOf(urls: string[]): Promise<number | null> {
  for (const url of urls) {
    const call = await rpc(transport, url, 'eth_blockNumber', [], quantity);
    if (call.result !== null) return call.result;
  }
  return null;
}

const codeAt = (url: string) => async (block: number) => {
  const call = await rpc(transport, url, 'eth_getCode', [REGISTRY, toHex(block)], codeSchema);
  return call.error !== null || call.result === null ? null : call.result.length > 2;
};

async function deployBlock(chain: ChainConfig, urls: string[], head: number) {
  let indexer: number | null = null;
  for (const base of chain.blockscout) {
    const found = await blockscoutDeploy(transport, base, REGISTRY);
    if (found.deployBlock !== null) { indexer = found.deployBlock; break; }
  }
  log(`[${chain.key}] Blockscout creation block: ${indexer}`);
  let bisected: { block: number; host: string } | null = null;
  for (const url of urls) {
    log(`  bisecting on ${new URL(url).host}`);
    if ((await codeAt(url)(1)) === null) continue;
    const found = await findDeployBlock(codeAt(url), head);
    if (found.deployBlock !== null) { bisected = { block: found.deployBlock, host: new URL(url).host }; break; }
  }
  const block = indexer ?? bisected?.block ?? null;
  const confirmed: string[] = [];
  if (block !== null) {
    for (const url of urls) {
      if ((await codeAt(url)(block)) === true && (await codeAt(url)(block - 1)) === false) confirmed.push(new URL(url).host);
      if (new Set(confirmed.map(providerKey)).size >= 2) break;
    }
  }
  return { block, blockscout: indexer, bisection: bisected, confirmed };
}

async function stageRegistry(chain: ChainConfig, out: string) {
  const [setA, setB] = disjointSets(rankedEndpoints(chain.key), 4);
  const heads = await Promise.all([headOf(setA), headOf(setB)]);
  if (heads.some(h => h === null)) throw new Error(`${chain.key}: no head`);
  const toBlock = Math.min(...(heads as number[])) - Math.ceil(900 / chain.blockSeconds);
  log(`[${chain.key}] set A ${setA.map(u => new URL(u).host).join(', ')}; set B ${setB.map(u => new URL(u).host).join(', ')}`);
  const deploy = await deployBlock(chain, [...setA, ...setB], toBlock);
  if (deploy.block === null) throw new Error(`${chain.key}: registry deploy block unknown`);
  log(`[${chain.key}] registry deploy ${deploy.block}, confirmed on ${deploy.confirmed.join(', ')}; ${deploy.block}..${toBlock}`);
  // Set B gets the weekly refresh's per-set budget; a set that stops early is compared on the prefix both covered.
  // Rerunning resumes each set from its saved checkpoint under the output's partial/.
  const runs = await Promise.all([setA, setB].map(async (endpoints, i) => {
    const statePath = join(out, 'partial', `${chain.key}-${'AB'[i]}.json`);
    const saved = existsSync(statePath) ? readJson(statePath) : null;
    const resume = saved?.fromBlock === deploy.block ? saved.resume : undefined;
    let last = 0;
    return retrieveHistory(transport, {
      endpoints, filter: REGISTRY_FILTER, fromBlock: deploy.block!, toBlock, initialSpan: 10_000, maxRequests: i === 0 ? 12_000 : 6_000, maxMs: 180 * 60_000, log,
      ...(resume ? { resume } : {}),
      onCheckpoint: (next, count, progress) => {
        if (Date.now() - last < 60_000) return;
        last = Date.now();
        log(`  ${chain.key} set ${'AB'[i]} at ${next} (${progress.requests} requests, ${count} logs)`);
        const { requests, okRequests, responseBytes, requestBytes, fetchMs, totalMs, logs } = progress;
        void writeJson(statePath, { fromBlock: deploy.block, resume: { checkpoint: next, logs, requests, okRequests, responseBytes, requestBytes, fetchMs, elapsedMs: totalMs } });
      },
    });
  }));
  const covered = Math.min(...runs.map(r => r.checkpoint)) - 1;
  const [a, b] = runs.map(r => r.logs.filter(l => l.blockNumber <= covered).map(formatKeyed)) as [string[], string[]];
  const sources: Array<{ source: string; hosts: string[]; ok: boolean; failure: string | null; requests: number; count: number; through: number; exact: boolean | null }> = runs.map((r, i) => ({
    source: `rpc set ${'AB'[i]}`, hosts: [setA, setB][i]!.map(url => new URL(url).host), ok: r.success, failure: r.failure, requests: r.requests, count: r.logs.length, through: r.checkpoint - 1,
    exact: i === 0 ? null : compareSets(a.map(parseKeyed), b.map(parseKeyed)).exact,
  }));
  if (!runs[0]!.success) throw new Error(`${chain.key}: set A stopped at ${runs[0]!.checkpoint}: ${runs[0]!.failure}`);
  const indexed = async (source: string, run: Awaited<ReturnType<typeof blockscoutV2Logs>>) => {
    const keys = run.logs.filter(l => l.blockNumber <= toBlock).map(l => l.identity);
    const ref = new Set(runs[0]!.logs.map(l => `${l.blockNumber}:${l.logIndex}`));
    sources.push({ source, hosts: [new URL(run.base).host], ok: run.ok, failure: run.failure, requests: run.requests, count: keys.length, through: toBlock, exact: run.ok ? keys.length === ref.size && keys.every(k => ref.has(k)) : null });
  };
  if (chain.blockscout[0]) await indexed('blockscout-v2', await blockscoutV2Logs(transport, chain.blockscout[0], REGISTRY_FILTER));
  if (chain.routescan) await indexed('routescan', await etherscanLogs(transport, 'routescan-etherscan-api', chain.routescan, deploy.block, toBlock, REGISTRY_FILTER));
  const registrations = runs[0]!.logs.map(decodeRegistration);
  if (registrations.some(r => r.registrant === UNREGISTERED)) throw new Error('control address is registered');
  for (const s of sources) log(`  ${s.source}: ${s.ok ? `${s.count}${s.exact === null ? '' : s.exact ? ' (= set A)' : ' (differs)'}` : s.failure}`);
  await writeJson(join(out, chain.key, 'registry.json'), {
    chain: chain.key, measuredAt: new Date().toISOString(), registry: REGISTRY, deploy, toBlock, sources, summary: summarize(registrations), registrations,
  });
}

/** Weekly: page the blocks after the recorded toBlock from both sets; keep them only if the sets agree exactly. */
async function refreshChain(chain: ChainConfig, record: ChainRecord): Promise<{ toBlock: number; rows: RegistrationRow[] } | null> {
  const [setA, setB] = disjointSets(rankedEndpoints(chain.key), 4);
  const heads = await Promise.all([headOf(setA), headOf(setB)]);
  if (heads.some(h => h === null)) { log(`[${chain.key}] refresh held: no head`); return null; }
  const fromBlock = record.toBlock + 1;
  const toBlock = Math.min(...(heads as number[])) - Math.ceil(900 / chain.blockSeconds);
  if (toBlock < fromBlock) return null;
  const runs = await Promise.all([setA, setB].map(endpoints => retrieveHistory(transport, { endpoints, filter: REGISTRY_FILTER, fromBlock, toBlock, initialSpan: 10_000, maxRequests: 6_000, maxMs: 60 * 60_000 })));
  const [a, b] = runs.map(r => r.logs.map(formatKeyed)) as [string[], string[]];
  if (!runs.every(r => r.success) || !compareSets(a.map(parseKeyed), b.map(parseKeyed)).exact) {
    log(`[${chain.key}] refresh held at ${record.toBlock}: ${runs.map(r => r.failure ?? `${r.logs.length} logs`).join(' vs ')}`);
    return null;
  }
  log(`[${chain.key}] refresh ${fromBlock}..${toBlock}: ${runs[0]!.logs.length} new`);
  return { toBlock, rows: runs[0]!.logs.map(l => ({ chain: chain.key, ...decodeRegistration(l) })) };
}

async function stageRefresh(chains: ChainConfig[], dir: string) {
  const { recorded, registrations } = readRecorded(dir);
  const results = await mapLimit(chains, 7, chain => refreshChain(chain, recorded.chains[chain.key]!).catch((e: unknown) => { log(`[${chain.key}] refresh held: ${e}`); return null; }));
  chains.forEach((chain, i) => {
    const result = results[i];
    if (!result) return;
    const record = recorded.chains[chain.key]!;
    if (record.crossCheckedThrough === record.toBlock) record.crossCheckedThrough = result.toBlock;
    record.toBlock = result.toBlock;
    registrations.push(...result.rows);
  });
  recorded.refreshedAt = new Date().toISOString();
  const order = CHAINS.map(c => c.key);
  registrations.sort((x, y) => order.indexOf(x.chain) - order.indexOf(y.chain) || Number(x.id.split(':')[0]) - Number(y.id.split(':')[0]) || Number(x.id.split(':')[1]) - Number(y.id.split(':')[1]));
  writeRecorded(dir, recorded, registrations, null);
}

/** Pages set B from the cross-checked block to toBlock, one worker per provider over resumable chunks, then compares with the recorded rows. */
async function crossCheckChain(chain: ChainConfig, record: ChainRecord, rows: RegistrationRow[], out: string, maxRequests: number) {
  // Set A's rows came from its first endpoint (no endpoint switch in the recorded runs); any other provider checks them.
  const ranked = rankedEndpoints(chain.key);
  const source = providerKey(new URL(disjointSets(ranked, 4)[0][0]!).host);
  const setB = ranked.filter(e => providerKey(e.host) !== source).map(e => e.url);
  const fromBlock = record.crossCheckedThrough + 1;
  if (fromBlock > record.toBlock) return null;
  const providers = [...new Map(setB.map(url => [providerKey(new URL(url).host), url])).values()];
  const CHUNKS = 48;
  const size = Math.ceil((record.toBlock - fromBlock + 1) / CHUNKS);
  const chunks = Array.from({ length: CHUNKS }, (_, i) => ({ i, from: fromBlock + i * size, to: Math.min(record.toBlock, fromBlock + (i + 1) * size - 1) })).filter(c => c.from <= c.to);
  log(`[${chain.key}] cross-check ${fromBlock}..${record.toBlock} over ${providers.map(u => new URL(u).host).join(', ')}; rows came from ${source}`);
  const started = Date.now();
  const parts: Array<Awaited<ReturnType<typeof retrieveHistory>> | undefined> = [];
  let next = 0;
  let spent = 0;
  await Promise.all(providers.map(async (_, w) => {
    const endpoints = [...setB.slice(w), ...setB.slice(0, w)].filter((url, i, all) => all.indexOf(url) === i);
    while (next < chunks.length && spent < maxRequests) {
      const chunk = chunks[next++]!;
      const statePath = join(out, 'partial', `cross-${chain.key}-${chunk.i}.json`);
      const saved = existsSync(statePath) ? readJson(statePath) : null;
      const done = saved?.from === chunk.from && saved?.to === chunk.to && saved.done;
      if (done) { parts[chunk.i] = saved.result; continue; }
      const resume = saved?.from === chunk.from && saved?.to === chunk.to ? saved.resume : undefined;
      let last = 0;
      const save = (progress: Awaited<ReturnType<typeof retrieveHistory>>, isDone: boolean) => {
        const { requests, okRequests, responseBytes, requestBytes, fetchMs, totalMs, logs, checkpoint } = progress;
        return writeJson(statePath, { from: chunk.from, to: chunk.to, done: isDone, result: isDone ? progress : undefined, resume: { checkpoint, logs, requests, okRequests, responseBytes, requestBytes, fetchMs, elapsedMs: totalMs } });
      };
      const part = await retrieveHistory(transport, {
        endpoints, filter: REGISTRY_FILTER, fromBlock: chunk.from, toBlock: chunk.to, initialSpan: 10_000, maxRequests: 20_000, maxMs: 6 * 3600_000, log, ...(resume ? { resume } : {}),
        onCheckpoint: (cursor, count, progress) => { if (Date.now() - last > 60_000) { last = Date.now(); void save(progress, false); } },
      });
      spent += part.requests - (resume?.requests ?? 0);
      await save(part, part.success);
      parts[chunk.i] = part;
      log(`  ${chain.key} chunk ${chunk.i}: ${part.success ? 'done' : part.failure} (${part.requests} requests; ${chunks.filter(c => parts[c.i]?.success).length}/${chunks.length} chunks, ${spent} requests this run, ${Math.round((Date.now() - started) / 60_000)} min)`);
      if (!part.success) break;
    }
  }));
  const complete = chunks.every(c => parts[c.i]?.success);
  const requests = chunks.reduce((n, c) => n + (parts[c.i]?.requests ?? 0), 0);
  const through = complete ? record.toBlock : Math.min(...chunks.map(c => (parts[c.i]?.success ? Number.MAX_SAFE_INTEGER : c.from))) - 1;
  const theirs = chunks.flatMap(c => parts[c.i]?.logs ?? []).filter(l => l.blockNumber <= through).map(l => `${l.blockNumber}:${l.logIndex}`).sort();
  const ours = rows.filter(r => r.chain === chain.key && Number(r.id.split(':')[0]) >= fromBlock && Number(r.id.split(':')[0]) <= through).map(r => r.id).sort();
  const exact = theirs.length === ours.length && theirs.every((id, i) => id === ours[i]);
  log(`[${chain.key}] cross-check through ${through}: set B ${theirs.length}, recorded ${ours.length}, ${exact ? 'agree' : 'DIFFER'}; ${requests} requests`);
  return { through: exact ? through : record.crossCheckedThrough, requests, exact, source, hosts: providers.map(u => new URL(u).host) };
}

async function stageCrossCheck(chains: ChainConfig[], out: string, dir: string, maxRequests: number) {
  const { recorded, registrations } = readRecorded(dir);
  const results = await Promise.all(chains.map(chain => crossCheckChain(chain, recorded.chains[chain.key]!, registrations, out, maxRequests)));
  chains.forEach((chain, i) => {
    const result = results[i];
    if (!result) return;
    const record = recorded.chains[chain.key]!;
    record.crossCheckedThrough = result.through;
    record.crossCheck = { source: result.source, hosts: result.hosts, requests: result.requests, agree: result.exact };
  });
  writeRecorded(dir, recorded, registrations, null);
}

/** Compacts the raw stage outputs into chains.json, registrations.csv and endpoints.csv. */
function stageRecord(out: string, dir: string) {
  const chains: Record<string, ChainRecord> = {};
  const registrations: RegistrationRow[] = [];
  const endpoints: EndpointRow[] = [];
  for (const chain of CHAINS) {
    const registry = readJson(join(out, chain.key, 'registry.json'));
    const lookup = readJson(join(out, chain.key, 'lookup.json'));
    const second = (registry.sources as any[]).slice(1);
    const full = second.filter(s => s.ok && s.exact);
    const setB = second.find(s => s.source === 'rpc set B');
    chains[chain.key] = {
      deployBlock: registry.deploy.block, confirmedOn: registry.deploy.confirmed, toBlock: registry.toBlock,
      crossCheckedThrough: full.length > 0 ? registry.toBlock : setB?.exact ? setB.through : registry.deploy.block - 1,
      agree: second.filter(s => s.exact).map(s => s.source), disagree: Object.fromEntries(second.filter(s => s.ok && s.exact === false).map(s => [s.source, s.count])),
    };
    for (const r of registry.registrations as Registration[]) registrations.push({ chain: chain.key, ...r, id: r.id.split(':').slice(0, 2).join(':') });
    for (const e of lookup.endpoints as any[]) endpoints.push({ chain: chain.key, host: e.host, calls: e.calls, correct: e.correct, empty: e.empty, wrong: e.wrong, error: e.error, medianMs: median(e.ms), cors: e.cors.allowed });
  }
  const ens = readJson(join(out, 'ethereum', 'ens.json'));
  const names = ens.names as any[];
  const byName = (ok: (n: any) => boolean) => ens.named - new Set(names.filter(n => !ok(n)).map(n => n.namehash)).size;
  writeRecorded(dir, {
    measuredAt: readJson(join(out, 'ethereum', 'lookup.json')).measuredAt, chains,
    ens: {
      registrants: ens.registrants, named: ens.named, forwardRpcCalls: Math.max(...names.map(n => n.forward.rpc)), ccipReads: names.reduce((n, x) => n + x.forward.ccip, 0),
      resolvesBack: byName(n => n.forward.matches), registryCorrect: byName(n => n.registry.verdict === 'correct'), textRecordsSet: new Set(names.filter(n => n.texts.some((t: any) => t.set)).map(n => n.namehash)).size,
      textKeys: [...new Set(names.flatMap(n => n.texts.map((t: any) => t.key)))], sdkWithName: ens.sdkWithName.error,
    },
  }, registrations, endpoints);
}

// A sender does not wait out a rate limit: lookups record a 429 or a 10 s stall as an error.
const lookupTransport = new PoliteHttp({ minIntervalMs: 275, keyOf: url => providerKey(url.host), max429Retries: 0, timeoutMs: 10_000 });
const PROBE_ORIGIN = 'http://127.0.0.1:8764';
async function cors(url: string): Promise<{ preflight: number; allowed: boolean }> {
  try {
    const response = await fetch(url, {
      method: 'OPTIONS', redirect: 'manual', signal: AbortSignal.timeout(12_000),
      headers: { origin: PROBE_ORIGIN, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type', 'user-agent': USER_AGENT },
    });
    await response.arrayBuffer();
    const h = (name: string) => (response.headers.get(name) ?? '').toLowerCase();
    const lists = (name: string, value: string) => h(name).split(',').some(part => [value, '*'].includes(part.trim()));
    return { preflight: response.status, allowed: response.ok && [PROBE_ORIGIN, '*'].includes(h('access-control-allow-origin')) && lists('access-control-allow-methods', 'post') && lists('access-control-allow-headers', 'content-type') };
  } catch {
    return { preflight: 0, allowed: false };
  }
}

interface Target { registrant: string; schemeId: string; expected: string | null; why: string }

function targetsOf(registrations: Registration[]): Target[] {
  const latest = [...latestEntries(registrations).values()];
  const changed = latest.find(last => registrations.some(r => r.registrant === last.registrant && r.schemeId === last.schemeId && r.metaHash !== last.metaHash));
  const picks = latest.length <= 4 ? latest : [0, 1, 2, 3].map(i => latest[Math.round((i * (latest.length - 1)) / 3)]!);
  const targets: Target[] = [...new Set(changed ? [changed, ...picks] : picks)].slice(0, 5).map(r => ({ registrant: r.registrant, schemeId: r.schemeId, expected: r.metaBytes === 0 ? null : r.metaHash, why: r === changed ? 'changed keys' : r.metaBytes === 0 ? 'cleared' : 'registered' }));
  const scheme1 = latest.find(r => r.schemeId === '1');
  if (scheme1 && !latest.some(r => r.registrant === scheme1.registrant && r.schemeId === '2')) targets.push({ registrant: scheme1.registrant, schemeId: '2', expected: null, why: 'other scheme' });
  targets.push({ registrant: UNREGISTERED, schemeId: '1', expected: null, why: 'unregistered' });
  return targets;
}

async function stageLookup(chain: ChainConfig, out: string) {
  const registry = readJson(join(out, chain.key, 'registry.json'));
  const targets = targetsOf(registry.registrations);
  const endpoints = probeOf(chain.key).endpoints.filter(e => e.chainIdOk === true);
  log(`[${chain.key}] lookup: ${targets.length} targets x 2 over ${endpoints.length} endpoints`);
  const rows = await mapLimit(endpoints, 8, async endpoint => {
    const calls: Array<{ target: number; verdict: LookupVerdict; ms: number; error: string | null }> = [];
    for (let round = 0; round < 2; round++) {
      for (const [i, target] of targets.entries()) {
        const call = await rpc(lookupTransport, endpoint.url, 'eth_call', [{ to: REGISTRY, data: lookupData(target.registrant, target.schemeId) }, 'latest'], hex);
        calls.push({ target: i, verdict: lookupVerdict(call.result, target.expected), ms: Math.round(call.http.ms), error: call.error ? `${call.error.kind}: ${call.error.message.slice(0, 100)}` : null });
      }
    }
    const count = (v: LookupVerdict) => calls.filter(c => c.verdict === v).length;
    const row = {
      host: endpoint.host, getLogs: endpoint.status, silent: silentHosts(chain.key).has(endpoint.host),
      calls: calls.length, correct: count('correct'), empty: count('empty'), wrong: count('wrong'), error: count('error'),
      wrongTargets: [...new Set(calls.filter(c => c.verdict === 'empty' || c.verdict === 'wrong').map(c => c.target))],
      ms: calls.filter(c => c.verdict !== 'error').map(c => c.ms), firstError: calls.find(c => c.error)?.error ?? null, cors: await cors(endpoint.url),
    };
    log(`  ${row.host}: ${row.correct}/${row.calls} correct, ${row.empty} empty, ${row.wrong} wrong, ${row.error} errors, median ${median(row.ms) ?? '-'} ms, CORS ${row.cors.allowed}`);
    return row;
  });
  await writeJson(join(out, chain.key, 'lookup.json'), { chain: chain.key, measuredAt: new Date().toISOString(), registryThrough: registry.toBlock, targets: targets.map(({ expected, ...t }) => ({ ...t, expected })), endpoints: rows });
}

/** Mainnet only: primary names of registrants, then the name -> address -> registry path a sender takes. */
async function stageEns(out: string) {
  const registry = readJson(join(out, 'ethereum', 'registry.json'));
  const lookup = readJson(join(out, 'ethereum', 'lookup.json'));
  const good = (lookup.endpoints as any[]).filter(e => e.correct === e.calls).sort((x, y) => (median(x.ms) ?? 1e9) - (median(y.ms) ?? 1e9));
  const pair = [good[0], good.find(e => providerKey(e.host) !== providerKey(good[0].host))].filter(Boolean);
  const urls = pair.map(e => probeOf('ethereum').endpoints.find(p => p.host === e.host)!.url);
  const counters = { rpc: 0, ccip: 0 };
  const client = (url: string) => createPublicClient({
    chain: mainnet,
    transport: custom({
      async request({ method, params }) {
        counters.rpc++;
        const call = await rpc(transport, url, method, params as unknown[], z.unknown());
        if (call.error) throw Object.assign(new Error(call.error.message), { code: call.error.code ?? -32000, data: (JSON.parse(call.http.text || '{}').error ?? {}).data });
        return call.result;
      },
    }),
    ccipRead: { async request(params) { counters.ccip++; return ccipRequest(params); } },
  });
  const timed = async <T>(fn: () => Promise<T>) => {
    const before = { ...counters };
    const start = performance.now();
    let value: T | null = null;
    let error: string | null = null;
    try { value = await fn(); } catch (e) { error = (e instanceof Error ? e.message.split('\n')[0]! : String(e)).slice(0, 160); }
    return { value, error, ms: Math.round(performance.now() - start), rpc: counters.rpc - before.rpc, ccip: counters.ccip - before.ccip };
  };
  const registrants = [...new Set((registry.registrations as Registration[]).map(r => r.registrant))];
  const latest = latestEntries(registry.registrations);
  const names: any[] = [];
  for (const address of registrants) {
    const r = await timed(() => client(urls[0]!).getEnsName({ address: address as `0x${string}` }));
    if (r.value === null) { if (r.error) log(`  reverse ${address.slice(0, 8)}: ${r.error}`); continue; }
    const name = r.value as string;
    const expected = latest.get(`${address}:1`)?.metaHash ?? null;
    for (const url of urls) {
      const c = client(url);
      const addr = await timed(() => c.getEnsAddress({ name }));
      const lookupCall = await timed(async () => lookupVerdict((await rpc(transport, url, 'eth_call', [{ to: REGISTRY, data: lookupData(String(addr.value ?? UNREGISTERED), '1') }, 'latest'], hex)).result, expected));
      const texts = await Promise.all(['stealth-meta-address[1]', 'com.opaque.meta'].map(async key => ({ key, ...(await timed(() => c.getEnsText({ name, key }))) })));
      const row = {
        namehash: namehash(name), offchain: addr.ccip > 0, host: new URL(url).host, reverse: { ms: r.ms, rpc: r.rpc },
        forward: { ms: addr.ms, rpc: addr.rpc, ccip: addr.ccip, error: addr.error, matches: String(addr.value ?? '').toLowerCase() === address },
        registry: { ms: lookupCall.ms, verdict: lookupCall.value }, texts: texts.map(t => ({ key: t.key, set: typeof t.value === 'string' && t.value.length > 0, ms: t.ms, rpc: t.rpc, ccip: t.ccip, error: t.error })),
      };
      names.push(row);
      log(`  ${name}: forward ${row.forward.ms} ms (${row.forward.rpc} rpc, ${row.forward.ccip} ccip), registry ${row.registry.verdict}, texts ${row.texts.map(t => `${t.key}=${t.set}`).join(' ')}`);
    }
  }
  // The SDK documents ENS names as registrants, but the ABI argument is an address.
  const sdk = await timed(() => getStealthMetaAddress({ clientParams: { publicClient: client(urls[0]!) as any }, ERC6538Address: REGISTRY as `0x${string}`, registrant: 'vitalik.eth' as `0x${string}`, schemeId: 1 }));
  await writeJson(join(out, 'ethereum', 'ens.json'), {
    measuredAt: new Date().toISOString(), hosts: urls.map(u => new URL(u).host), universalResolver: mainnet.contracts.ensUniversalResolver.address,
    registrants: registrants.length, named: new Set(names.map(n => n.namehash)).size, names, sdkWithName: { error: sdk.error, rpc: sdk.rpc },
  });
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { stage: { type: 'string', default: 'registry,lookup,ens' }, chains: { type: 'string' }, output: { type: 'string', default: 'results/sender-lookup' }, data: { type: 'string', default: DATA }, 'max-requests': { type: 'string', default: '60000' } } });
  const chains = values.chains ? values.chains.split(',').map(chainByKey) : CHAINS;
  for (const stage of values.stage.split(',')) {
    if (stage === 'registry') await mapLimit(chains, 4, chain => stageRegistry(chain, values.output).catch((e: unknown) => { log(`[${chain.key}] registry failed: ${e}`); process.exitCode = 1; }));
    else if (stage === 'lookup') await mapLimit(chains, 7, chain => stageLookup(chain, values.output));
    else if (stage === 'refresh') await stageRefresh(chains, values.data);
    else if (stage === 'record') stageRecord(values.output, values.data);
    else if (stage === 'crosscheck') await stageCrossCheck(chains, values.output, values.data, Number(values['max-requests']));
    else if (stage === 'ens') await stageEns(values.output);
    else throw new Error(`unknown stage ${stage}`);
  }
}
