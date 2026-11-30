// `bun run name-lookup --stage census`: names, primary names, stealth records, expiry, collisions and failure cases. Read-only.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { decodeAbiParameters, encodeFunctionData, parseAbi, toHex, zeroAddress, type Hex } from 'viem';
import { z } from 'zod';
import { PoliteHttp, type Transport } from '../chain-volume/http.ts';
import { providerKey } from '../chain-volume/refresh-state.ts';
import { quantity, rpc, type RpcLog } from '../chain-volume/rpc.ts';
import type { ProbeFile } from '../chain-volume/run.ts';
import { readRecorded } from '../sender-lookup/record.ts';
import { REGISTRY, REGISTRY_ABI, latestEntries } from '../sender-lookup/registry.ts';
import { pagedLogs, readMany, sameLogs, type Paged, type Read, type TopicFilter } from './chain.ts';
import {
  BASE_REGISTRAR, DATA_KEYS, PUBLIC_RESOLVERS, ENS_ABI, ENS_FROM_BLOCK, ENS_REGISTRY, NFTS, NFT_ABI, TEXT_KEYS, TOPIC, UNIVERSAL_RESOLVER,
  byMonth, conventionOf, dnsEncode, ethNode, keyTopic, labelhash, metaHash, namehash, normalisation, parseEnsip30, parseStealthText, sharedLabels,
} from './names.ts';
import { compactJson } from '../sender-lookup/run.ts';
import { CENSUS, type Census, type RecordRow, type Snapshot, type SystemCensus } from './record.ts';

const log = (line: string) => process.stderr.write(`${new Date().toISOString().slice(11, 19)} ${line}\n`);
// 2 requests/s per provider: other runs share these endpoints.
const polite = new PoliteHttp({ minIntervalMs: 500, keyOf: url => providerKey(url.host), timeoutMs: 60_000 });
/** Hard cap on HTTP attempts for one census, 429 retries included. */
const MAX_REQUESTS = Number(process.env.MAX_REQUESTS ?? 6_000);
let sent = 0;
const transport: Transport = {
  request(url, init) {
    if (sent >= MAX_REQUESTS) throw new Error(`census stopped at the ${MAX_REQUESTS}-attempt cap`);
    return polite.request(url, init).then(r => { sent += r.attempts; return r; });
  },
};
/** Exit codes that keep the previous counts: the two endpoint sets disagree, or set B could not be read. */
export const HELD = 3;
export const UNCHECKED = 4;
const DAY = 86_400;
const DATA_ABI = parseAbi(['function data(bytes32 node, string key) view returns (bytes)']);
const BLOCKS_PER_DAY = 7_200;
const GRACE_DAYS = 90;
const CHECK_FROM = 24_000_000;

function endpointSets(): [string[], string[]] {
  const probe = JSON.parse(readFileSync('data/chain-volume/probe/ethereum.json', 'utf8')) as ProbeFile;
  const usable = probe.endpoints.filter(e => e.status === 'usable' && e.chainIdOk === true);
  const span = (e: (typeof usable)[number]) => (e.range?.unbounded ? Number.MAX_SAFE_INTEGER : e.range?.maxOk ?? 0);
  const ranked = [...usable].sort((a, b) => span(b) - span(a));
  const first = providerKey(ranked[0]!.host);
  return [ranked.filter(e => providerKey(e.host) === first).map(e => e.url), ranked.filter(e => providerKey(e.host) !== first && e.servesDeployBlock).map(e => e.url)];
}

const word = (topic: string) => `0x${topic.slice(26)}`.toLowerCase();
const lower = (v: unknown) => (typeof v === 'string' ? v.toLowerCase() : null);
const str = (v: unknown) => (typeof v === 'string' ? v : null);

/** Token holders over time from Transfer logs: the block of the last change to a new holder after the first. */
function lastHandOver(transfers: RpcLog[]): Map<string, number> {
  const holder = new Map<string, string>();
  const changed = new Map<string, number>();
  for (const l of [...transfers].sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex)) {
    const id = BigInt(l.topics[3]!).toString();
    const to = word(l.topics[2]!);
    if (to === zeroAddress) continue;
    const prev = holder.get(id);
    if (prev !== undefined && prev !== to) changed.set(id, l.blockNumber);
    holder.set(id, to);
  }
  return changed;
}

export async function census(since: number | null) {
  const [setA, setB] = endpointSets();
  log(`set A ${setA.map(u => new URL(u).host).join(', ')}; set B ${setB.map(u => new URL(u).host).join(', ')}`);
  const heads: number[] = [];
  for (const set of [setA, setB]) {
    for (const url of set) { const h = await rpc(transport, url, 'eth_blockNumber', [], quantity); if (h.result) { heads.push(h.result); break; } }
  }
  if (heads.length < 2) throw new Error('no head on one set');
  const toBlock = process.env.TO_BLOCK ? Number(process.env.TO_BLOCK) : Math.min(...heads) - 75;
  const block = await rpc(transport, setA[0]!, 'eth_getBlockByNumber', [toHex(toBlock), false], z.object({ timestamp: quantity }));
  const now = block.result!.timestamp;
  let requests = 0;
  const EVENTS = [['registered', TOPIC.nameRegistered], ['renewed', TOPIC.nameRenewed], ['subdomain', TOPIC.subdomainRegistered], ['primary', TOPIC.primaryNameSet], ['transfer', TOPIC.transfer]] as const;
  // One query per NameNFT for all five events; set B checks stealth records from CHECK_FROM, set A alone covers earlier blocks.
  const filters: Array<{ name: string; filter: TopicFilter; from: number; checkFrom: number; check?: TopicFilter }> = NFTS.map(nft => ({ name: nft.key, filter: { address: nft.address, topics: [EVENTS.map(([, t]) => t)] }, from: nft.deployBlock, checkFrom: nft.deployBlock }));
  const keyTopics = [...TEXT_KEYS, ...DATA_KEYS].map(keyTopic);
  const recordTopics = [[TOPIC.textChanged, TOPIC.textChangedWithValue, TOPIC.dataChanged], null, keyTopics];
  // Some keyless backends refuse a filter without an address: set B checks the NameNFTs and the ENS Public Resolvers.
  const checked = [...NFTS.map(n => n.address), ...PUBLIC_RESOLVERS];
  filters.push({ name: 'stealth-records', filter: { topics: recordTopics }, from: ENS_FROM_BLOCK, checkFrom: CHECK_FROM, check: { address: checked, topics: recordTopics } });

  const got = new Map<string, RpcLog[]>();
  const disagree: string[] = [];
  const unchecked: string[] = [];
  // REUSE_LOGS=1 rereads the raw logs of an earlier run at the same block from results/.
  const cache = (name: string) => `results/name-lookup/${name}-${toBlock}.json`;
  await Promise.all(filters.map(async f => {
    const cached: [Paged, Paged] | null = process.env.REUSE_LOGS === '1' && existsSync(cache(f.name)) ? JSON.parse(readFileSync(cache(f.name), 'utf8')) : null;
    const [a, b] = cached ?? await Promise.all([pagedLogs(transport, setA, f.filter, f.from, toBlock), pagedLogs(transport, setB, f.check ?? f.filter, f.checkFrom, toBlock, 2_000, log)]);
    mkdirSync('results/name-lookup', { recursive: true });
    writeFileSync(cache(f.name), JSON.stringify([a, b]));
    requests += a.requests + b.requests;
    if (!a.ok) throw new Error(`${f.name}: set A ${a.failure}`);
    const inCheck = (l: RpcLog) => l.blockNumber >= f.checkFrom && (!f.check || (f.check.address as string[]).includes(l.address.toLowerCase()));
    const agree = b.ok && sameLogs(a.logs.filter(inCheck), b.logs);
    if (!b.ok) unchecked.push(`${f.name} (set B ${b.failure})`);
    else if (!agree) disagree.push(`${f.name} (A ${a.logs.length}, B ${b.logs.length})`);
    log(`  ${f.name}: ${a.logs.length} logs (${a.requests} requests), set B ${b.ok ? `${b.logs.length} from ${f.checkFrom} (${b.requests} requests on ${b.hosts.join(', ')})` : b.failure}${agree ? '' : ' DIFFERS'}`);
    if (f.name === 'stealth-records') got.set(f.name, a.logs);
    else for (const [name, topic] of EVENTS) got.set(`${f.name}:${name}`, a.logs.filter(l => l.topics[0] === topic));
  }));
  const reads = async (list: Read[], batch = 300) => { const r = await readMany(transport, setA, list, toBlock, batch); requests += r.requests; return r.values; };

  // ERC-6538 entries: latest per registrant from the sender-lookup record.
  const { registrations } = readRecorded();
  const live = [...latestEntries(registrations.filter(r => r.chain === 'ethereum' && r.schemeId === '1')).values()].filter(r => r.metaBytes > 0);
  const mainnetEntry = new Map(live.map(r => [r.registrant, Number(r.id.split(':')[0])]));
  // Latest entry per chain, registrant and scheme: one chain's entry must not overwrite another's.
  const perChain = [...latestEntries(registrations.map(r => ({ ...r, registrant: `${r.chain}:${r.registrant}` }))).values()].filter(r => r.metaBytes > 0);
  const liveOn = new Map<string, Set<string>>();
  for (const r of perChain) { const [chain, address] = r.registrant.split(':') as [string, string]; liveOn.set(address, (liveOn.get(address) ?? new Set()).add(chain)); }
  const registrants = [...liveOn.keys()];
  const registrantSplit = { mainnet: registrants.filter(a => [...liveOn.get(a)!].some(c => c !== 'sepolia')).length, sepoliaOnly: registrants.filter(a => [...liveOn.get(a)!].every(c => c === 'sepolia')).length };

  const systems: Record<string, SystemCensus> = {};
  // "Keeps keys": a live valid scheme-1 entry on a mainnet, the keys a payer would use.
  const keyed = new Set(perChain.filter(r => !r.registrant.startsWith('sepolia:') && r.schemeId === '1' && r.validKeys).map(r => r.registrant.split(':')[1]!));
  const snap: Snapshot = { date: '', toBlock, since: since ?? toBlock, records: 0, systems: {} };
  const resolvedBy = new Map<string, Map<string, string>>();
  const firsts: Record<string, Array<{ label: string; registrant: string }>> = {};
  const stale: Record<string, [number, number]> = {};

  for (const nft of NFTS) {
    const registered = got.get(`${nft.key}:registered`)!;
    const first = new Map<string, { label: string; owner: string; block: number }>();
    for (const l of registered) {
      const id = BigInt(l.topics[1]!).toString();
      if (first.has(id)) continue;
      const [label] = decodeAbiParameters([{ type: 'string' }, { type: 'uint256' }], l.data as Hex);
      first.set(id, { label, owner: word(l.topics[2]!), block: l.blockNumber });
    }
    const subs = [...new Set(got.get(`${nft.key}:subdomain`)!.map(l => BigInt(l.topics[1]!).toString()))];
    const subSet = new Set(subs);
    // NameRegistered fires for subnames too.
    const tops = [...first.keys()].filter(id => !subSet.has(id));
    const tokenReads = (ids: string[], fn: string) => ids.map(id => ({ target: nft.address, abi: NFT_ABI, functionName: fn, args: [BigInt(id)] }) as Read);
    const [expires, resolved, subResolved] = [await reads(tokenReads(tops, 'expiresAt')), await reads(tokenReads(tops, 'resolve')), await reads(tokenReads(subs, 'resolve'))];
    const primarySetters = [...new Set(got.get(`${nft.key}:primary`)!.map(l => word(l.topics[1]!)))];
    const primary = await reads(primarySetters.map(a => ({ target: nft.address, abi: NFT_ABI, functionName: 'reverseResolve', args: [a] })));
    const registrantNames = await reads(registrants.map(a => ({ target: nft.address, abi: NFT_ABI, functionName: 'reverseResolve', args: [a] })));
    const exp = expires.map(v => Number(v ?? 0n));
    const byId = new Map<string, string>();
    tops.forEach((id, i) => byId.set(id, lower(resolved[i]) ?? zeroAddress));
    subs.forEach((id, i) => byId.set(id, lower(subResolved[i]) ?? zeroAddress));
    resolvedBy.set(nft.key, new Map(tops.map((id, i) => [first.get(id)!.label, lower(resolved[i]) ?? zeroAddress])));
    firsts[nft.key] = tops.map(id => ({ label: first.get(id)!.label, registrant: first.get(id)!.owner }));
    // Names that resolve to an ERC-6538 registrant whose entry predates the name's last hand-over.
    const handOver = lastHandOver(got.get(`${nft.key}:transfer`)!);
    const toRegistrant = [...byId].filter(([, a]) => mainnetEntry.has(a));
    stale[nft.key] = [toRegistrant.filter(([id, a]) => (handOver.get(id) ?? 0) > mainnetEntry.get(a)!).length, toRegistrant.length];
    systems[nft.key] = {
      names: tops.length, subdomains: subs.length, renewed: new Set(got.get(`${nft.key}:renewed`)!.map(l => l.topics[1])).size,
      primaryNames: primary.filter(v => str(v)).length, registrantsNamed: [registrantNames.filter(v => str(v)).length, registrants.length],
      expired: exp.filter(e => e > 0 && e <= now).length, expiry: byMonth(exp.filter(e => e > 0)),
      normalisation: normalisation(tops.map(id => first.get(id)!.label)),
    };
    snap.systems[nft.key] = { names: tops.length, expired: systems[nft.key]!.expired!, ...sinceBaseline(got.get(`${nft.key}:transfer`)!, got.get(`${nft.key}:renewed`)!, snap.since, new Set(tops), keyed) };
    log(`[${nft.key}] ${tops.length} names, ${subs.length} subdomains, ${systems[nft.key]!.primaryNames} primary names, ${systems[nft.key]!.expired} expired`);
  }

  // Stealth records on any resolver or NameNFT.
  const keyOf = new Map([...TEXT_KEYS, ...DATA_KEYS].map(k => [keyTopic(k), k]));
  const nftOf = new Map(NFTS.map(n => [n.address, n]));
  const recLogs = got.get('stealth-records')!;
  const latest = new Map<string, RpcLog>();
  for (const l of recLogs) latest.set(`${l.address.toLowerCase()}:${l.topics[1]}:${l.topics[2]}`, l);
  const records: RecordRow[] = [];
  for (const l of latest.values()) {
    const emitter = l.address.toLowerCase();
    const node = l.topics[1] as Hex;
    const key = keyOf.get(l.topics[2] as Hex)!;
    const nft = nftOf.get(emitter);
    const isData = l.topics[0] === TOPIC.dataChanged;
    let current: Hex | null = null, target: string | null = null, reachable = true;
    if (nft) {
      const [text, addr] = await reads([{ target: emitter, abi: NFT_ABI, functionName: 'text', args: [BigInt(node), key] }, { target: emitter, abi: NFT_ABI, functionName: 'resolve', args: [BigInt(node)] }]);
      current = parseStealthText(str(text) ?? '');
      target = lower(addr);
    } else {
      const [resolver] = await reads([{ target: ENS_REGISTRY, abi: ENS_ABI, functionName: 'resolver', args: [node] }]);
      // Stranded: the registry now points the node at another resolver, so resolution never reads this record.
      reachable = lower(resolver) === emitter;
      const [value, addr] = await reads([
        isData ? { target: emitter, abi: DATA_ABI, functionName: 'data', args: [node, key] } : { target: emitter, abi: ENS_ABI, functionName: 'text', args: [node, key] },
        { target: emitter, abi: ENS_ABI, functionName: 'addr', args: [node] },
      ]);
      current = isData ? parseEnsip30(str(value) ?? '') : parseStealthText(str(value) ?? '');
      target = lower(addr);
    }
    const [entry] = target && target !== zeroAddress ? await reads([{ target: REGISTRY, abi: REGISTRY_ABI, functionName: 'stealthMetaAddressOf', args: [target, 1n] }]) : [null];
    const registry = str(entry) && entry !== '0x' ? metaHash(entry as Hex) : null;
    const vsRegistry: RecordRow['vsRegistry'] = current === null ? 'cleared or malformed' : registry === null ? 'no registry entry' : registry === metaHash(current) ? 'equal' : 'differs';
    const row = records.find(r => r.system === (nft?.key ?? 'ens') && r.convention === conventionOf(key) && r.reachable === reachable && r.vsRegistry === vsRegistry);
    if (row) row.count++;
    else records.push({ system: nft?.key ?? 'ens', convention: conventionOf(key), reachable, vsRegistry, count: 1 });
  }
  // Counts only: a line per record would identify it in a public job log.
  for (const r of records) log(`  records ${r.system} ${r.convention} ${r.reachable ? 'reachable' : 'stranded'}, ${r.vsRegistry}: ${r.count}`);

  // .eth names of the same labels, and ERC-6538 registrants' ENS primary names.
  const shared = sharedLabels(firsts.wns!, firsts.gns!);
  const ethAddr = await reads(shared.shared.map(label => {
    const name = `${label}.eth`;
    return { target: UNIVERSAL_RESOLVER, abi: ENS_ABI, functionName: 'resolve', args: [dnsEncode(name), encodeFunctionData({ abi: ENS_ABI, functionName: 'addr', args: [namehash(name)] })] } as Read;
  }), 40);
  let threeWay = 0, threeDiffer = 0, anyDiffer = 0;
  shared.shared.forEach((label, i) => {
    const r = ethAddr[i] as readonly [Hex, string] | null;
    const eth = r ? (decodeAbiParameters([{ type: 'address' }], r[0])[0] as string).toLowerCase() : zeroAddress;
    const set = [eth, resolvedBy.get('wns')!.get(label)!, resolvedBy.get('gns')!.get(label)!].filter(a => a !== zeroAddress);
    if (new Set(set).size > 1) anyDiffer++;
    if (set.length === 3) { threeWay++; if (new Set(set).size > 1) threeDiffer++; }
  });
  const reverse = await reads(registrants.map(a => ({ target: UNIVERSAL_RESOLVER, abi: ENS_ABI, functionName: 'reverse', args: [a, 60n] }) as Read), 40);
  const ensNames = registrants.map((a, i) => ({ address: a, name: (reverse[i] as readonly [string] | null)?.[0] ?? '' })).filter(n => n.name);
  // .eth second-level names only: the BaseRegistrar token is the labelhash.
  const ensToRegistrant = ensNames.filter(n => mainnetEntry.has(n.address) && /^[^.]+\.eth$/.test(n.name));
  let ensStale = 0;
  for (const n of ensToRegistrant) {
    const id = labelhash(n.name.slice(0, -4));
    const t = await pagedLogs(transport, setA, { address: BASE_REGISTRAR, topics: [TOPIC.transfer, null, null, id] }, ENS_FROM_BLOCK, toBlock);
    requests += t.requests;
    if ((lastHandOver(t.logs).get(BigInt(id).toString()) ?? 0) > mainnetEntry.get(n.address)!) ensStale++;
  }
  stale.ens = [ensStale, ensToRegistrant.length];

  // ENS .eth names registered for a year that ended inside or past the 90-day grace period.
  const sample = async (daysAgo: number) => {
    const at = toBlock - Math.round((365 + daysAgo) * BLOCKS_PER_DAY);
    const r = await pagedLogs(transport, setA, { address: BASE_REGISTRAR, topics: [TOPIC.ensNameRegistered] }, at, at + 1_800);
    requests += r.requests;
    const ids = [...new Set(r.logs.map(l => BigInt(l.topics[1]!)))];
    const [exp, resolvers] = [await reads(ids.map(id => ({ target: BASE_REGISTRAR, abi: ENS_ABI, functionName: 'nameExpires', args: [id] }))), await reads(ids.map(id => ({ target: ENS_REGISTRY, abi: ENS_ABI, functionName: 'resolver', args: [ethNode(id)] })))];
    const lapsed = ids.map((id, i) => ({ id, exp: Number(exp[i] ?? 0n), resolver: lower(resolvers[i]) ?? zeroAddress })).filter(n => n.exp > 0 && n.exp <= now);
    const addrs = await reads(lapsed.map(n => ({ target: n.resolver, abi: ENS_ABI, functionName: 'addr', args: [ethNode(n.id)] })));
    const rows = lapsed.map((n, i) => ({ grace: now < n.exp + GRACE_DAYS * DAY, resolves: n.resolver !== zeroAddress && (lower(addrs[i]) ?? zeroAddress) !== zeroAddress }));
    return { registrations: ids.length, fromBlock: at, rows };
  };
  const windows = [await sample(45), await sample(135)];
  const lapsed = windows.flatMap(w => w.rows);
  const grace = lapsed.filter(r => r.grace), past = lapsed.filter(r => !r.grace);

  // Where DNS-imported and offchain .eth names point; nothing is sent to a gateway.
  const ensip10 = async (name: string) => {
    const [resolver] = await reads([{ target: ENS_REGISTRY, abi: ENS_ABI, functionName: 'resolver', args: [namehash(name)] }]);
    const r = lower(resolver) ?? zeroAddress;
    const [wildcard] = r === zeroAddress ? [null] : await reads([{ target: r, abi: ENS_ABI, functionName: 'supportsInterface', args: ['0x9061b923'] }]);
    return { name, resolver: r, wildcard: wildcard === true };
  };
  const offchain = [await ensip10('com'), await ensip10('offchaindemo.eth')];

  systems.ens = { names: null, subdomains: null, renewed: null, primaryNames: null, registrantsNamed: [ensNames.length, registrants.length], expired: null, expiry: {}, normalisation: null };
  const result: Census = {
    measuredAt: new Date().toISOString(), toBlock, timestamp: now, requests, registrants: registrantSplit, hosts: { a: setA.map(u => new URL(u).host), b: setB.map(u => new URL(u).host) }, disagree, unchecked,
    systems, records,
    collisions: { shared: shared.shared.length, differentFirst: shared.differentFirst, threeWay, threeDiffer, anyDiffer },
    failures: {
      handOverAfterEntry: stale,
      ensLapsed: { windows: windows.map(w => ({ fromBlock: w.fromBlock, registrations: w.registrations })), grace: [grace.filter(r => r.resolves).length, grace.length], past: [past.filter(r => r.resolves).length, past.length] },
      offchain,
    },
    history: [],
  };
  if (disagree.length) log(`set B disagrees on ${disagree.join('; ')}`);
  snap.date = result.measuredAt.slice(0, 10);
  snap.records = recLogs.length === 0 ? 0 : latest.size;
  result.history = [snap];
  return result;
}

/**
 * After the baseline block: top-level names that reach a holder other than their last one, by transfer or by a mint
 * after expiry (re-registration burns and mints), those whose previous holder keeps an ERC-6538 entry, and renewals.
 */
export function sinceBaseline(transfers: RpcLog[], renewals: RpcLog[], since: number, tops: Set<string>, keyed: Set<string>) {
  const holder = new Map<string, string>();
  const moved = new Set<string>(), withKeys = new Set<string>();
  for (const l of [...transfers].sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex)) {
    const id = BigInt(l.topics[3]!).toString(), to = word(l.topics[2]!);
    if (!tops.has(id) || to === zeroAddress) continue;
    const prev = holder.get(id);
    holder.set(id, to);
    if (l.blockNumber <= since || prev === undefined || prev === to) continue;
    moved.add(id);
    if (keyed.has(prev)) withKeys.add(id);
  }
  const renewed = new Set(renewals.filter(l => l.blockNumber > since && tops.has(BigInt(l.topics[1]!).toString())).map(l => l.topics[1]));
  return { ownerChanged: moved.size, handedOverWithKeys: withKeys.size, renewed: renewed.size };
}

export async function stageCensus() {
  const prior = existsSync(CENSUS) ? (JSON.parse(readFileSync(CENSUS, 'utf8')) as Census) : null;
  const result = await census(prior?.history[0]?.since ?? null);
  if (prior && result.disagree.length) { log(`census held: the endpoint sets disagree on ${result.disagree.join('; ')}`); process.exitCode = HELD; return; }
  if (prior && result.unchecked?.length) { log(`census held: ${result.unchecked.join('; ')}`); process.exitCode = UNCHECKED; return; }
  result.history = [...(prior?.history ?? []).filter(h => h.date !== result.history[0]!.date), ...result.history];
  mkdirSync('data/name-lookup', { recursive: true });
  writeFileSync(CENSUS, `${compactJson(result)}\n`);
  log(`census: ${result.requests} requests; wrote ${CENSUS}`);
}
