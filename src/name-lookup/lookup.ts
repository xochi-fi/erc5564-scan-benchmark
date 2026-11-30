// `bun run name-lookup --stage lookup`: name -> address -> ERC-6538 entry over the probed Ethereum endpoints, and replays of xochi-sdk's call sequence. Read-only.
import { readFileSync, writeFileSync } from 'node:fs';
import { createPublicClient, decodeAbiParameters, decodeFunctionResult, encodeFunctionData, fallback, http, parseAbi, sha256, toHex, zeroAddress, type Hex, type PublicClient } from 'viem';
import { arbitrum, base, mainnet, optimism, polygon } from 'viem/chains';
import { normalize } from 'viem/ens';
import { PoliteHttp, USER_AGENT } from '../chain-volume/http.ts';
import { providerKey } from '../chain-volume/refresh-state.ts';
import type { ProbeFile } from '../chain-volume/run.ts';
import { readRecorded } from '../sender-lookup/record.ts';
import { REGISTRY, REGISTRY_ABI, latestEntries, validMetaAddress } from '../sender-lookup/registry.ts';
import { percentile, median } from '../shared/stats.ts';
import { pagedLogs, readMany, type Read } from './chain.ts';
import { ENS_ABI, MULTICALL3, MULTICALL_ABI, NFTS, NFT_ABI, TEXT_KEYS, TOPIC, UNIVERSAL_RESOLVER, dnsEncode, keyTopic, metaHash, namehash } from './names.ts';
import { LOOKUP_CSV, LOOKUP_JSON, MODES, lookupCsv, type LookupMeta, type LookupRow, type Mode, type Selection } from './record.ts';

const log = (line: string) => process.stderr.write(`${new Date().toISOString().slice(11, 19)} ${line}\n`);
const SAMPLES = Number(process.env.SAMPLES ?? 9);
const SDK_SAMPLES = Number(process.env.SDK_SAMPLES ?? 12);
const DEADLINE_MS = 2_000;
const TIMEOUT_MS = 10_000;
const POSITIVE_SAMPLES = 3;
const MAX_POSITIVES = 24;
const SDK_REPO = 'xochi-fi/xochi-sdk';
const SDK_FILE = 'packages/widget/src/lib/recipient/index.ts';
/** resolveRecipient as replayed here; `sdk` mirrors these files, and the run stops when SDK main's copy of one differs. */
export const REPLAYS = {
  sdk: { commit: 'e7c70fca04f556ea5755914a00531dfd2870029b', date: '2026-11-29', label: 'PR 272 merged' },
  'sdk-e541fca': { commit: 'e541fca6796df5c72f51e3e3c872165f09b9550c', date: '2026-11-29', label: 'before PR 272' },
} as const;
export const MIRRORED: Record<string, string> = {
  'packages/widget/src/lib/recipient/index.ts': '6921d4f722b7f7065197e25900e9907c52fac83a',
  'packages/widget/src/wagmi.ts': '6f38e2b5bba6821fca7922b676d94b091b98b7ec',
  'packages/widget/src/pages/send/stealthRecipient.ts': '657d4cfc93865dcf3a86ded10bc229b42b766655',
};
/** Read from SDK main at run start: the list parseStealthMetaAddress refuses (packages/signer/src/stealth-receive.ts). */
const COMPROMISED_FILE = 'packages/signer/src/stealth-receive.ts';
let compromised: string[] = [];
/** The SDK's parseStealthMetaAddress on registry bytes: both keys on the curve and a spending key not publicly known. */
const sdkValid = (bytes: string) => validMetaAddress(bytes) && !compromised.includes(`0x${bytes.slice(2, 68).toLowerCase()}`);
// SDK: ERC-6538 chains the widget has clients for (gnosis is off by default), in its order; fallback lists from wagmi.ts.
const SDK_CHAINS = [
  { chain: mainnet, urls: ['https://ethereum-rpc.publicnode.com', 'https://eth.drpc.org'] },
  { chain: base, urls: ['https://base-rpc.publicnode.com', 'https://mainnet.base.org'] },
  { chain: arbitrum, urls: ['https://arbitrum-one-rpc.publicnode.com', 'https://arb1.arbitrum.io/rpc'] },
  { chain: optimism, urls: ['https://optimism-rpc.publicnode.com', 'https://mainnet.optimism.io'] },
  { chain: polygon, urls: ['https://polygon-bor-rpc.publicnode.com', 'https://polygon.drpc.org'] },
];
const SDK_CHAIN_KEYS = ['ethereum', 'base', 'arbitrum', 'optimism', 'polygon'];

/** At most 2 request starts per key in any second; a burst of 2 is allowed, so two parallel reads leave together. */
class Pacer {
  private starts = new Map<string, number[]>();
  constructor(private readonly keyOf: (host: string) => string) {}
  async acquire(host: string, n = 1): Promise<number> {
    const key = this.keyOf(host);
    const t0 = performance.now();
    for (;;) {
      const now = performance.now();
      const recent = (this.starts.get(key) ?? []).filter(t => now - t < 1000);
      if (recent.length + n <= 2) { this.starts.set(key, [...recent, ...Array(n).fill(now)]); return now - t0; }
      await Bun.sleep(Math.max(5, 1000 - (now - recent[0]!)));
    }
  }
}
// Probed endpoints: per provider. The SDK's endpoints: per host, so the five chains' reads can leave together.
const providerPacer = new Pacer(providerKey);
const hostPacer = new Pacer(h => h);
let pacer = providerPacer;

interface Sent { ok: boolean; ms: number; result: Hex | null; error: string | null }
async function post(url: string, method: string, params: unknown[]): Promise<Sent> {
  const t = performance.now();
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': USER_AGENT }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(TIMEOUT_MS) });
    const text = await res.text();
    const ms = performance.now() - t;
    if (!res.ok) return { ok: false, ms, result: null, error: `HTTP ${res.status}` };
    const json = JSON.parse(text);
    if (json.error) return { ok: false, ms, result: null, error: String(json.error.message ?? 'error').slice(0, 100) };
    return { ok: true, ms, result: json.result as Hex, error: null };
  } catch (e) {
    return { ok: false, ms: performance.now() - t, result: null, error: (e instanceof Error ? e.message : String(e)).slice(0, 100) };
  }
}
const ethCall = (url: string, to: string, data: Hex) => post(url, 'eth_call', [{ to, data }, 'latest']);

/** group: where a positive name's entry lives (first SDK chain with a valid one), or 'record only'. */
interface Target { system: string; name: string; textKey: string; node: Hex; group: string }
const target = (system: string, name: string, group = system): Target => ({ system, name, textKey: system === 'ens' ? 'stealth-meta-address[1]' : 'stealth-address-scheme-1', node: namehash(name), group });
const EXAMPLES: Target[] = [target('ens', 'ur.integration-tests.eth'), target('wns', 'eth.wei'), target('gns', 'gns.gwei')];
const nftOf = (system: string) => NFTS.find(n => n.key === system)!;
const ur = (name: string, data: Hex) => encodeFunctionData({ abi: ENS_ABI, functionName: 'resolve', args: [dnsEncode(name), data] });
function addrCall(t: Target): { to: string; data: Hex } {
  if (t.system === 'ens') return { to: UNIVERSAL_RESOLVER, data: ur(t.name, encodeFunctionData({ abi: ENS_ABI, functionName: 'addr', args: [t.node] })) };
  return { to: nftOf(t.system).address, data: encodeFunctionData({ abi: NFT_ABI, functionName: 'resolve', args: [BigInt(t.node)] }) };
}
function textCall(t: Target): { to: string; data: Hex } {
  if (t.system === 'ens') return { to: UNIVERSAL_RESOLVER, data: ur(t.name, encodeFunctionData({ abi: ENS_ABI, functionName: 'text', args: [t.node, t.textKey] })) };
  return { to: nftOf(t.system).address, data: encodeFunctionData({ abi: NFT_ABI, functionName: 'text', args: [BigInt(t.node), t.textKey] }) };
}
const registryCall = (address: string) => ({ to: REGISTRY, data: encodeFunctionData({ abi: REGISTRY_ABI, functionName: 'stealthMetaAddressOf', args: [address as Hex, 1n] }) });
function decodeAddr(t: Target, data: Hex): string {
  if (t.system !== 'ens') return (decodeFunctionResult({ abi: NFT_ABI, functionName: 'resolve', data }) as string).toLowerCase();
  const [inner] = decodeFunctionResult({ abi: ENS_ABI, functionName: 'resolve', data }) as readonly [Hex, string];
  return (decodeAbiParameters([{ type: 'address' }], inner)[0] as string).toLowerCase();
}
function decodeText(t: Target, data: Hex): string {
  if (t.system !== 'ens') return decodeFunctionResult({ abi: NFT_ABI, functionName: 'text', data }) as string;
  const [inner] = decodeFunctionResult({ abi: ENS_ABI, functionName: 'resolve', data }) as readonly [Hex, string];
  return decodeAbiParameters([{ type: 'string' }], inner)[0] as string;
}
const decodeEntry = (data: Hex) => { const b = (decodeFunctionResult({ abi: REGISTRY_ABI, functionName: 'stealthMetaAddressOf', data }) as Hex).toLowerCase(); return b === '0x' ? '' : metaHash(b as Hex); };

interface Answer { address: string; text: string; entry: string }
type Verdict = 'correct' | 'empty' | 'wrong' | 'stale' | 'error';
function verdict(got: Answer | null, want: Answer, stale: boolean): Verdict {
  if (!got) return 'error';
  const fields = ['address', 'text', 'entry'] as const;
  if (fields.some(f => got[f] !== want[f] && !(want[f] !== '' && (got[f] === '' || got[f] === zeroAddress)))) return 'wrong';
  if (fields.some(f => got[f] !== want[f])) return 'empty';
  return stale ? 'stale' : 'correct';
}

interface Sample { mode: Mode; verdict: Verdict; ms: number | null; requests: number; roundTrips: number; error: string | null }

/** One lookup in one mode on one endpoint; ms is network time with pacing waits removed. */
async function lookupOnce(url: string, host: string, t: Target, mode: ProbeMode): Promise<Omit<Sample, 'verdict'> & { answer: Answer | null }> {
  const fail = (error: string, requests: number, roundTrips: number) => ({ mode, ms: null, requests, roundTrips, error, answer: null });
  try {
    if (mode === 'sequential') {
      await pacer.acquire(host); const a = await ethCall(url, addrCall(t).to, addrCall(t).data); if (!a.ok) return fail(a.error!, 1, 1);
      await pacer.acquire(host); const x = await ethCall(url, textCall(t).to, textCall(t).data); if (!x.ok) return fail(x.error!, 2, 2);
      const address = decodeAddr(t, a.result!);
      await pacer.acquire(host); const r = await ethCall(url, REGISTRY, registryCall(address).data); if (!r.ok) return fail(r.error!, 3, 3);
      return { mode, ms: a.ms + x.ms + r.ms, requests: 3, roundTrips: 3, error: null, answer: { address, text: decodeText(t, x.result!), entry: decodeEntry(r.result!) } };
    }
    if (mode === 'batched') {
      const calls = [addrCall(t), textCall(t)].map(c => ({ target: c.to as Hex, allowFailure: false, callData: c.data }));
      await pacer.acquire(host); const m = await ethCall(url, MULTICALL3, encodeFunctionData({ abi: MULTICALL_ABI, functionName: 'aggregate3', args: [calls] })); if (!m.ok) return fail(m.error!, 1, 1);
      const [ra, rt] = decodeFunctionResult({ abi: MULTICALL_ABI, functionName: 'aggregate3', data: m.result! }) as readonly { success: boolean; returnData: Hex }[];
      const address = decodeAddr(t, ra!.returnData);
      await pacer.acquire(host); const r = await ethCall(url, REGISTRY, registryCall(address).data); if (!r.ok) return fail(r.error!, 2, 2);
      return { mode, ms: m.ms + r.ms, requests: 2, roundTrips: 2, error: null, answer: { address, text: decodeText(t, rt!.returnData), entry: decodeEntry(r.result!) } };
    }
    await pacer.acquire(host, 2);
    const [a, x] = await Promise.all([ethCall(url, addrCall(t).to, addrCall(t).data), ethCall(url, textCall(t).to, textCall(t).data)]);
    if (!a.ok || !x.ok) return fail((a.error ?? x.error)!, 2, 1);
    const address = decodeAddr(t, a.result!);
    await pacer.acquire(host); const r = await ethCall(url, REGISTRY, registryCall(address).data); if (!r.ok) return fail(r.error!, 3, 2);
    const ms = Math.max(a.ms, x.ms) + r.ms;
    if (ms > DEADLINE_MS) return fail(`past the ${DEADLINE_MS} ms deadline`, 3, 2);
    return { mode, ms, requests: 3, roundTrips: 2, error: null, answer: { address, text: decodeText(t, x.result!), entry: decodeEntry(r.result!) } };
  } catch (e) {
    return fail(`undecodable: ${(e instanceof Error ? e.message : String(e)).slice(0, 80)}`, 0, 0);
  }
}

type ProbeMode = 'sequential' | 'batched' | 'parallel';

// ---- replays of resolveRecipient by this harness (Bun, viem), through wagmi's default Multicall3 batching ----

const SDK_ABI = parseAbi(['function computeId(string fullName) pure returns (uint256)', 'function resolve(uint256 tokenId) view returns (address)', 'function stealthMetaAddressOf(address registrant, uint256 schemeId) view returns (bytes)']);
interface SdkRun { requests: number; waitMs: number; avatar: string | null }
function sdkClients(run: SdkRun) {
  const fetchFn = async (input: string | URL | Request, init?: RequestInit) => {
    run.requests++;
    run.waitMs += await pacer.acquire(new URL(String(input instanceof Request ? input.url : input)).host);
    return fetch(input, { ...init, headers: { ...(init?.headers as Record<string, string>), 'user-agent': USER_AGENT } });
  };
  // wagmi createConfig: batch { multicall: true }; wagmi.ts: retryCount 2, retryDelay 1000, timeout 10_000.
  return SDK_CHAINS.map(({ chain, urls }) => createPublicClient({ chain, batch: { multicall: true }, transport: fallback(urls.map(u => http(u, { retryCount: 2, retryDelay: 1000, timeout: 10_000, fetchFn }))) }) as PublicClient);
}

/** The SDK's ensRecord: these three reverts mean no record; any other error makes the lookup unavailable. */
async function ensRecord<T>(read: () => Promise<T>): Promise<T | null> {
  try { return await read(); } catch (e) {
    if (/ResolverNotFound|UnsupportedResolverProfile|ReverseAddressMismatch/.test(String(e))) return null;
    throw e;
  }
}

/** resolveRecipient for a name: e541fca reads eth_getCode before each registry read and falls back to the ENS text record; main does neither. */
async function sdkLookup(input: string, clients: PublicClient[], run: SdkRun, replay: keyof typeof REPLAYS): Promise<{ address: string; meta: string | null } | 'not_found'> {
  const before = replay === 'sdk-e541fca';
  const [client] = clients as [PublicClient];
  const kind = input.endsWith('.eth') ? 'ens' : input.endsWith('.gwei') ? 'gns' : 'wns';
  const name = normalize(input);
  let resolved: string | null;
  if (kind === 'ens') resolved = await ensRecord(() => client.getEnsAddress({ name, universalResolverAddress: UNIVERSAL_RESOLVER, strict: true }));
  else {
    const address = nftOf(kind).address as Hex;
    const tokenId = await client.readContract({ address, abi: SDK_ABI, functionName: 'computeId', args: [name] });
    resolved = tokenId ? await client.readContract({ address, abi: SDK_ABI, functionName: 'resolve', args: [tokenId] }) : null;
  }
  if (!resolved) return 'not_found';
  const address = resolved as Hex;
  let registered: string | undefined;
  let failed = false;
  for (const c of clients) {
    try {
      if (before) { const code = await c.getCode({ address: REGISTRY }); if (!code || code === '0x') continue; }
      const bytes = await c.readContract({ address: REGISTRY, abi: SDK_ABI, functionName: 'stealthMetaAddressOf', args: [address, 1n] });
      if (sdkValid(bytes)) { registered = bytes; break; }
    } catch { failed = true; }
  }
  if (!registered && failed) throw new Error('Registry lookup unavailable.');
  let meta = registered ?? null;
  const ensName = kind === 'ens' ? name : before && !registered ? ((await ensRecord(() => client.getEnsName({ address, universalResolverAddress: UNIVERSAL_RESOLVER, strict: true }))) ?? undefined) : undefined;
  if (before && !meta && ensName) {
    const text = await ensRecord(() => client.getEnsText({ name: ensName, key: 'stealth-meta-address[1]', universalResolverAddress: UNIVERSAL_RESOLVER, strict: true }));
    const m = text && /^st:eth:(0x[0-9a-fA-F]{132})$/.exec(text);
    meta = m && sdkValid(m[1]!) ? m[1]! : null;
  }
  // getEnsAvatar's RPC read; the avatar fetch it would make is recorded, not sent.
  if (ensName) {
    const avatar = await client.getEnsText({ name: ensName, key: 'avatar', universalResolverAddress: UNIVERSAL_RESOLVER }).catch(() => null);
    if (avatar) run.avatar = /^https?:/.test(avatar) ? new URL(avatar).host : avatar.split(':')[0]!;
  }
  return { address: address.toLowerCase(), meta: meta ? metaHash(meta.toLowerCase() as Hex) : null };
}

/** Address and text in one Multicall3 on Ethereum, then the registry on the SDK's five chains at once; first valid entry in the SDK's order. Timed as the replays are. */
async function batchedFive(t: Target): Promise<{ ms: number | null; requests: number; roundTrips: number; answer: { address: string; text: string; meta: string | null } | null; error: string | null }> {
  const urls = SDK_CHAINS.map(c => c.urls[0]!);
  const calls = [addrCall(t), textCall(t)].map(c => ({ target: c.to as Hex, allowFailure: false, callData: c.data }));
  let requests = 0, roundTrips = 0, waitMs = 0;
  const t0 = performance.now();
  const fail = (error: string | null) => ({ ms: null, requests, roundTrips, answer: null, error });
  waitMs += await pacer.acquire(new URL(urls[0]!).host);
  requests++; roundTrips++;
  const m = await ethCall(urls[0]!, MULTICALL3, encodeFunctionData({ abi: MULTICALL_ABI, functionName: 'aggregate3', args: [calls] }));
  if (!m.ok) return fail(m.error);
  try {
    const [ra, rt] = decodeFunctionResult({ abi: MULTICALL_ABI, functionName: 'aggregate3', data: m.result! }) as readonly { success: boolean; returnData: Hex }[];
    const address = decodeAddr(t, ra!.returnData);
    for (const u of urls) waitMs += await pacer.acquire(new URL(u).host);
    requests += urls.length; roundTrips++;
    const entries = await Promise.all(urls.map(u => ethCall(u, REGISTRY, registryCall(address).data)));
    if (entries.some(e => !e.ok)) return fail(entries.find(e => !e.ok)!.error);
    const valid = entries.map(e => (decodeFunctionResult({ abi: REGISTRY_ABI, functionName: 'stealthMetaAddressOf', data: e.result! }) as Hex).toLowerCase()).find(b => sdkValid(b));
    return { ms: performance.now() - t0 - waitMs, requests, roundTrips, answer: { address, text: decodeText(t, rt!.returnData), meta: valid ? metaHash(valid as Hex) : null }, error: null };
  } catch (e) {
    return fail(`undecodable: ${(e instanceof Error ? e.message : String(e)).slice(0, 80)}`);
  }
}

// ---- positive cases, found at run time; only aggregate counts are written or logged ----

/** Names that carry a stealth record and names that resolve to an ERC-6538 registrant with a valid scheme-1 entry on the SDK's chains. */
async function positives(url: string, firstChain: Map<string, string>): Promise<{ targets: Target[]; selection: Selection }> {
  const transport = new PoliteHttp({ minIntervalMs: 500, keyOf: u => providerKey(u.host), timeoutMs: 60_000 });
  const fullName = parseAbi(['function getFullName(uint256 tokenId) view returns (string)']);
  const found: Target[] = [];
  const head = await post(url, 'eth_blockNumber', []);
  if (!head.ok) throw new Error(`positives: no head (${head.error})`);
  const block = Number(BigInt(head.result!));
  const candidates: Record<string, { record: number; entry: number }> = {};
  for (const nft of NFTS) {
    const logs = await pagedLogs(transport, [url], { address: nft.address, topics: [[TOPIC.nameRegistered, TOPIC.textChanged]] }, nft.deployBlock, block);
    if (!logs.ok) throw new Error(`positives: ${nft.key} logs ${logs.failure}`);
    const withRecord = new Set(logs.logs.filter(l => l.topics[0] === TOPIC.textChanged && TEXT_KEYS.map(keyTopic).includes(l.topics[2] as Hex)).map(l => BigInt(l.topics[1]!).toString()));
    const ids = [...new Set(logs.logs.filter(l => l.topics[0] === TOPIC.nameRegistered).map(l => BigInt(l.topics[1]!).toString()))];
    const { values } = await readMany(transport, [url], ids.map(id => ({ target: nft.address, abi: NFT_ABI, functionName: 'resolve', args: [BigInt(id)] }) as Read), block);
    const picked = ids.map((id, i) => ({ id, address: String(values[i] ?? '').toLowerCase() })).filter(x => withRecord.has(x.id) || firstChain.has(x.address));
    candidates[nft.key] = { record: picked.filter(x => withRecord.has(x.id)).length, entry: picked.filter(x => firstChain.has(x.address)).length };
    const names = (await readMany(transport, [url], picked.map(x => ({ target: nft.address, abi: fullName, functionName: 'getFullName', args: [BigInt(x.id)] }) as Read), block)).values;
    picked.forEach((x, i) => { if (typeof names[i] === 'string') found.push(target(nft.key, names[i] as string, firstChain.get(x.address) ?? 'record only')); });
  }
  const addresses = [...firstChain.keys()];
  const reverse = (await readMany(transport, [url], addresses.map(a => ({ target: UNIVERSAL_RESOLVER, abi: ENS_ABI, functionName: 'reverse', args: [a, 60n] }) as Read), block, 40)).values;
  const before = found.length;
  addresses.forEach((a, i) => { const n = (reverse[i] as readonly [string] | null)?.[0]; if (n) found.push(target('ens', n, firstChain.get(a)!)); });
  candidates.ens = { record: 0, entry: found.length - before };
  // Seeded order so a rerun takes the same subset when there are more than MAX_POSITIVES.
  const targets = found.sort((x, y) => metaHash(toHex(x.name)).localeCompare(metaHash(toHex(y.name)))).slice(0, MAX_POSITIVES);
  return { targets, selection: { block, candidates, total: found.length, capped: found.length > MAX_POSITIVES } };
}
/** One digest of the names tested, so a rerun can tell whether it tested the same set without publishing it. */
const digest = (names: string[]) => sha256(toHex([...names].sort().join('\n')));

// ---- run ----

function hostGate() {
  if (process.env.ALLOW_BUSY_HOST === '1') return;
  const mem = /MemAvailable:\s+(\d+)/.exec(readFileSync('/proc/meminfo', 'utf8'));
  const psi = /some avg10=[\d.]+ avg60=([\d.]+)/.exec(readFileSync('/proc/pressure/cpu', 'utf8'));
  if (Number(mem?.[1] ?? 0) / 1024 ** 2 < 8 || Number(psi?.[1] ?? 99) > 1.0) throw new Error('host gate: busy (set ALLOW_BUSY_HOST=1 to override)');
}

/** SDK main when the run starts: its head, and the blob of each file the replay mirrors; stops when one differs. */
async function sdkPin(): Promise<LookupMeta['sdk']['pin']> {
  const get = async (path: string) => {
    const res = await fetch(`https://api.github.com/repos/${SDK_REPO}/${path}`, { headers: { accept: 'application/vnd.github+json', 'user-agent': USER_AGENT } });
    if (!res.ok) throw new Error(`SDK ${path}: HTTP ${res.status}`);
    return (await res.json()) as { sha: string; content?: string };
  };
  const readAt = new Date().toISOString();
  const head = (await get('commits/main')).sha;
  const blobs: Record<string, string> = {};
  for (const [file, want] of Object.entries(MIRRORED)) {
    blobs[file] = (await get(`contents/${file}?ref=${head}`)).sha;
    if (blobs[file] !== want) throw new Error(`SDK main ${head.slice(0, 7)}: ${file} is blob ${blobs[file]!.slice(0, 7)}, the replay mirrors ${want.slice(0, 7)}; update sdkLookup first`);
  }
  const source = Buffer.from((await get(`contents/${COMPROMISED_FILE}?ref=${head}`)).content ?? '', 'base64').toString('utf8');
  const list = /COMPROMISED_STEALTH_SPENDING_PUB_KEYS[^=]*=\s*\[([^\]]*)\]/.exec(source)?.[1];
  if (list === undefined) throw new Error(`SDK main ${head.slice(0, 7)}: no compromised-key list in ${COMPROMISED_FILE}`);
  compromised = [...list.matchAll(/"(0x[0-9a-fA-F]{66})"/g)].map(m => m[1]!.toLowerCase());
  return { head, readAt, blobs, compromisedKeys: compromised.length };
}

const row = (host: string, set: string, system: string, mode: Mode, list: Sample[]): LookupRow => {
  const count = (v: Verdict) => list.filter(s => s.verdict === v).length;
  const ms = list.filter(s => s.ms !== null).map(s => s.ms!);
  return { host, set, system, mode, samples: list.length, correct: count('correct'), empty: count('empty'), wrong: count('wrong'), stale: count('stale'), error: count('error'), requests: median(list.map(s => s.requests))!, roundTrips: median(list.map(s => s.roundTrips))!, medianMs: ms.length ? Math.round(median(ms)!) : null, p90Ms: ms.length ? Math.round(percentile(ms, 0.9)!) : null };
};

export async function stageLookup() {
  hostGate();
  const pin = await sdkPin();
  const probe = JSON.parse(readFileSync('data/chain-volume/probe/ethereum.json', 'utf8')) as ProbeFile;
  const only = process.env.HOSTS?.split(',');
  const all = probe.endpoints.filter(e => e.chainIdOk === true).map(e => ({ url: e.url, host: e.host }));
  const endpoints = only ? all.filter(e => only.includes(e.host)) : all;
  const refHosts = (process.env.REFERENCE ?? 'gateway.tenderly.co,ethereum-rpc.publicnode.com').split(',').map(h => all.find(e => e.host === h)!);
  // First SDK chain, in its order, where an address has a live valid scheme-1 entry.
  const { registrations } = readRecorded();
  const latest = latestEntries(registrations.map(r => ({ ...r, registrant: `${r.chain}:${r.registrant}` })));
  const firstChain = new Map<string, string>();
  for (const chain of [...SDK_CHAIN_KEYS].reverse()) for (const e of latest.values()) if (e.registrant.startsWith(`${chain}:`) && e.schemeId === '1' && e.validKeys) firstChain.set(e.registrant.slice(chain.length + 1), chain);
  const metaOf = (address: string) => { const c = firstChain.get(address); return c ? latest.get(`${c}:${address}:1`)!.metaHash : null; };
  const { targets: pos, selection } = await positives(refHosts[0]!.url, firstChain);
  log(`positive names: ${pos.length} (${[...new Set(pos.map(p => p.group))].map(g => `${g} ${pos.filter(p => p.group === g).length}`).join(', ')})`);
  // Reference: two providers must give the same answer for every target.
  const want = new Map<Target, Answer>();
  for (const t of [...EXAMPLES, ...pos]) {
    const answers = [];
    for (const e of refHosts) answers.push((await lookupOnce(e.url, e.host, t, 'sequential')).answer);
    if (!answers[0] || JSON.stringify(answers[0]) !== JSON.stringify(answers[1])) throw new Error(`${EXAMPLES.includes(t) ? t.name : 'a positive name'}: reference endpoints disagree`);
    want.set(t, answers[0]);
  }
  const positive = pos.filter(t => want.get(t)!.text !== '' || want.get(t)!.entry !== '' || metaOf(want.get(t)!.address) !== null);
  log(`positives with a record or entry at the reference: ${positive.length}; examples: ${EXAMPLES.map(t => `${t.name} text ${want.get(t)!.text ? 'set' : 'empty'}, entry ${want.get(t)!.entry ? 'set' : 'empty'}`).join('; ')}`);

  const heads: Array<{ t: number; head: number }> = [];
  const rows: LookupRow[] = [];
  const modes: ProbeMode[] = ['sequential', 'batched', 'parallel'];
  await Promise.all(endpoints.map(async e => {
    const samples = new Map<string, Sample[]>();
    const add = (key: string, s: Sample) => samples.set(key, [...(samples.get(key) ?? []), s]);
    for (let round = 0; round < SAMPLES; round++) {
      await pacer.acquire(e.host);
      const h = await post(e.url, 'eth_blockNumber', []);
      const head = h.ok ? Number(BigInt(h.result!)) : null;
      const t = performance.now();
      const newest = Math.max(0, ...heads.filter(x => x.t <= t).map(x => x.head));
      if (head !== null) heads.push({ t, head });
      const stale = head !== null && newest - head > 2;
      for (const tg of [...EXAMPLES, ...(round === 0 ? positive : [])]) {
        for (const [i] of modes.entries()) {
          const mode = modes[(i + round) % modes.length]!;
          const s = await lookupOnce(e.url, e.host, tg, mode);
          add(`${EXAMPLES.includes(tg) ? `example:${tg.system}` : `positive:${tg.group}`}:${mode}`, { ...s, verdict: verdict(s.answer, want.get(tg)!, stale) });
        }
      }
    }
    for (const [key, list] of samples) { const [set, system, mode] = key.split(':') as [string, string, Mode]; rows.push(row(e.host, set, system, mode, list)); }
    log(`  ${e.host}: ${[...samples.values()].flat().filter(s => s.verdict === 'correct').length} correct of ${[...samples.values()].flat().length}`);
  }));

  // On the SDK's own endpoints, per host: both replays and the five-chain batched lookup, same names, same n.
  pacer = hostPacer;
  const avatars = new Set<string>();
  const sdkSamples = new Map<string, Sample[]>();
  const sdkAdd = (key: string, s: Sample) => sdkSamples.set(key, [...(sdkSamples.get(key) ?? []), s]);
  for (const tg of [...EXAMPLES, ...positive]) {
    const ref = want.get(tg)!, expected = metaOf(ref.address);
    const key = (mode: Mode) => EXAMPLES.includes(tg) ? `example:${tg.system}:${mode}` : `positive:${tg.group}:${mode}`;
    for (let i = 0; i < (EXAMPLES.includes(tg) ? SDK_SAMPLES : POSITIVE_SAMPLES); i++) {
      for (const replay of Object.keys(REPLAYS) as Array<keyof typeof REPLAYS>) {
        const run: SdkRun = { requests: 0, waitMs: 0, avatar: null };
        const t = performance.now();
        let v: Verdict;
        try {
          const got = await sdkLookup(tg.name, sdkClients(run), run, replay);
          v = got === 'not_found' ? 'empty' : got.address !== ref.address ? 'wrong' : got.meta === expected ? 'correct' : got.meta === null ? 'empty' : 'wrong';
        } catch { v = 'error'; }
        if (run.avatar) avatars.add(run.avatar);
        sdkAdd(key(replay), { mode: replay, verdict: v, ms: v === 'error' ? null : performance.now() - t - run.waitMs, requests: run.requests, roundTrips: run.requests, error: null });
      }
      const b = await batchedFive(tg);
      const v: Verdict = !b.answer ? 'error' : b.answer.address !== ref.address || (b.answer.text !== ref.text && ref.text !== '') ? 'wrong' : b.answer.meta === expected ? 'correct' : b.answer.meta === null ? 'empty' : 'wrong';
      sdkAdd(key('batched-5'), { mode: 'batched-5', verdict: v, ms: b.ms, requests: b.requests, roundTrips: b.roundTrips, error: b.error });
    }
  }
  for (const [key, list] of sdkSamples) { const [set, system, mode] = key.split(':') as [string, string, Mode]; rows.push(row('sdk-endpoints', set, system, mode, list)); }
  for (const r of rows.filter(r => r.host === 'sdk-endpoints')) log(`  sdk endpoints ${r.set} ${r.system} ${r.mode}: ${r.correct}/${r.samples} correct, ${r.requests} requests, ${r.roundTrips} round trips, ${r.medianMs ?? '-'} ms`);

  const order = (r: LookupRow) => `${r.set}:${r.system}:${MODES.indexOf(r.mode)}:${r.host}`;
  rows.sort((a, b) => order(a).localeCompare(order(b)));
  if (only) { console.log(lookupCsv(rows)); return; }
  writeFileSync(LOOKUP_CSV, lookupCsv(rows));
  const meta: LookupMeta = {
    measuredAt: new Date().toISOString(), vantage: 'bazzite', samples: SAMPLES, sdkSamples: SDK_SAMPLES, positiveSamples: POSITIVE_SAMPLES, deadlineMs: DEADLINE_MS, pacing: '≤2 request starts per provider (probed endpoints) or per host (SDK endpoints) per second; waits excluded from ms',
    targets: EXAMPLES.map(t => ({ system: t.system, name: t.name, textKey: t.textKey, text: want.get(t)!.text !== '', registry: want.get(t)!.entry !== '' })),
    positives: positive.length,
    selection: { ...selection, digest: digest(positive.map(t => t.name)), withEthereumExpectation: positive.filter(t => want.get(t)!.text !== '' || want.get(t)!.entry !== '').length },
    sdk: { repo: SDK_REPO, file: SDK_FILE, pin, replays: Object.entries(REPLAYS).map(([mode, r]) => ({ mode, ...r })), avatarHosts: [...avatars].length },
  };
  writeFileSync(LOOKUP_JSON, `${JSON.stringify(meta, null, 1)}\n`);
  log(`wrote ${LOOKUP_CSV} (${rows.length} rows)`);
}
