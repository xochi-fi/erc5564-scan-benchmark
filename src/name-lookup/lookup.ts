// `bun run name-lookup --stage lookup`: name -> address -> ERC-6538 entry over the probed Ethereum endpoints, and the xochi-sdk sequence. Read-only.
import { readFileSync, writeFileSync } from 'node:fs';
import { createPublicClient, decodeAbiParameters, decodeFunctionResult, encodeFunctionData, fallback, http, parseAbi, zeroAddress, type Hex, type PublicClient } from 'viem';
import { arbitrum, base, mainnet, optimism, polygon } from 'viem/chains';
import { normalize } from 'viem/ens';
import { USER_AGENT } from '../chain-volume/http.ts';
import { providerKey } from '../chain-volume/refresh-state.ts';
import type { ProbeFile } from '../chain-volume/run.ts';
import { readRecorded } from '../sender-lookup/record.ts';
import { REGISTRY, REGISTRY_ABI, latestEntries, validMetaAddress } from '../sender-lookup/registry.ts';
import { percentile, median } from '../shared/stats.ts';
import { ENS_ABI, MULTICALL3, MULTICALL_ABI, NFTS, NFT_ABI, UNIVERSAL_RESOLVER, dnsEncode, metaHash, namehash } from './names.ts';
import { LOOKUP_CSV, LOOKUP_JSON, lookupCsv, type LookupMeta, type LookupRow, type Mode } from './record.ts';

const log = (line: string) => process.stderr.write(`${new Date().toISOString().slice(11, 19)} ${line}\n`);
const SAMPLES = Number(process.env.SAMPLES ?? 9);
const SDK_SAMPLES = Number(process.env.SDK_SAMPLES ?? 12);
const DEADLINE_MS = 2_000;
const TIMEOUT_MS = 10_000;
const SDK = { repo: 'xochi-fi/xochi-sdk', commit: 'e541fca6796df5c72f51e3e3c872165f09b9550c', file: 'packages/widget/src/lib/recipient/index.ts', pr272: 'open' };
// SDK: ERC-6538 chains the widget has clients for (gnosis is off by default), in its order; fallback lists from wagmi.ts.
const SDK_CHAINS = [
  { chain: mainnet, urls: ['https://ethereum-rpc.publicnode.com', 'https://eth.drpc.org'] },
  { chain: base, urls: ['https://base-rpc.publicnode.com', 'https://mainnet.base.org'] },
  { chain: arbitrum, urls: ['https://arbitrum-one-rpc.publicnode.com', 'https://arb1.arbitrum.io/rpc'] },
  { chain: optimism, urls: ['https://optimism-rpc.publicnode.com', 'https://mainnet.optimism.io'] },
  { chain: polygon, urls: ['https://polygon-bor-rpc.publicnode.com', 'https://polygon.drpc.org'] },
];
const SDK_CHAIN_KEYS = ['ethereum', 'base', 'arbitrum', 'optimism', 'polygon'];

/** At most 2 request starts per provider in any second; a burst of 2 is allowed, so two parallel reads leave together. */
class Pacer {
  private starts = new Map<string, number[]>();
  async acquire(host: string, n = 1): Promise<number> {
    const key = providerKey(host);
    const t0 = performance.now();
    for (;;) {
      const now = performance.now();
      const recent = (this.starts.get(key) ?? []).filter(t => now - t < 1000);
      if (recent.length + n <= 2) { this.starts.set(key, [...recent, ...Array(n).fill(now)]); return now - t0; }
      await Bun.sleep(Math.max(5, 1000 - (now - recent[0]!)));
    }
  }
}
const pacer = new Pacer();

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

interface Target { system: string; name: string; textKey: string; node: Hex }
const TARGETS: Target[] = [
  { system: 'ens', name: 'ur.integration-tests.eth', textKey: 'stealth-meta-address[1]', node: namehash('ur.integration-tests.eth') },
  { system: 'wns', name: 'eth.wei', textKey: 'stealth-address-scheme-1', node: namehash('eth.wei') },
  { system: 'gns', name: 'gns.gwei', textKey: 'stealth-address-scheme-1', node: namehash('gns.gwei') },
];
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
async function lookupOnce(url: string, host: string, t: Target, mode: Exclude<Mode, 'sdk'>): Promise<Omit<Sample, 'verdict'> & { answer: Answer | null }> {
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

// ---- the SDK's sequence at the pinned commit (index.ts resolveRecipient), through wagmi's default Multicall3 batching ----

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

async function sdkLookup(input: string, clients: PublicClient[], run: SdkRun): Promise<{ address: string; meta: string | null } | 'not_found'> {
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
      const code = await c.getCode({ address: REGISTRY });
      if (!code || code === '0x') continue;
      const bytes = await c.readContract({ address: REGISTRY, abi: SDK_ABI, functionName: 'stealthMetaAddressOf', args: [address, 1n] });
      if (validMetaAddress(bytes)) { registered = bytes; break; }
    } catch { failed = true; }
  }
  if (!registered && failed) throw new Error('Registry lookup unavailable.');
  const ensName = kind === 'ens' ? name : !registered ? ((await ensRecord(() => client.getEnsName({ address, universalResolverAddress: UNIVERSAL_RESOLVER, strict: true }))) ?? undefined) : undefined;
  let meta = registered ?? null;
  if (!meta && ensName) {
    const text = await ensRecord(() => client.getEnsText({ name: ensName, key: 'stealth-meta-address[1]', universalResolverAddress: UNIVERSAL_RESOLVER, strict: true }));
    const m = text && /^st:eth:(0x[0-9a-fA-F]{132})$/.exec(text);
    meta = m && validMetaAddress(m[1]!) ? m[1]! : null;
  }
  // getEnsAvatar's RPC read; the avatar fetch it would make is recorded, not sent.
  if (ensName) {
    const avatar = await client.getEnsText({ name: ensName, key: 'avatar', universalResolverAddress: UNIVERSAL_RESOLVER }).catch(() => null);
    if (avatar) run.avatar = /^https?:/.test(avatar) ? new URL(avatar).host : avatar.split(':')[0]!;
  }
  return { address: address.toLowerCase(), meta: meta ? metaHash(meta.toLowerCase() as Hex) : null };
}

// ---- run ----

function hostGate() {
  if (process.env.ALLOW_BUSY_HOST === '1') return;
  const mem = /MemAvailable:\s+(\d+)/.exec(readFileSync('/proc/meminfo', 'utf8'));
  const psi = /some avg10=[\d.]+ avg60=([\d.]+)/.exec(readFileSync('/proc/pressure/cpu', 'utf8'));
  if (Number(mem?.[1] ?? 0) / 1024 ** 2 < 8 || Number(psi?.[1] ?? 99) > 1.0) throw new Error('host gate: busy (set ALLOW_BUSY_HOST=1 to override)');
}

export async function stageLookup() {
  hostGate();
  const probe = JSON.parse(readFileSync('data/chain-volume/probe/ethereum.json', 'utf8')) as ProbeFile;
  const only = process.env.HOSTS?.split(',');
  const all = probe.endpoints.filter(e => e.chainIdOk === true).map(e => ({ url: e.url, host: e.host }));
  const endpoints = only ? all.filter(e => only.includes(e.host)) : all;
  // Reference: two providers must give the same answer for every target.
  const refHosts = (process.env.REFERENCE ?? 'gateway.tenderly.co,ethereum-rpc.publicnode.com').split(',').map(h => all.find(e => e.host === h)!);
  const want = new Map<string, Answer>();
  for (const t of TARGETS) {
    const answers = [];
    for (const e of refHosts) answers.push((await lookupOnce(e.url, e.host, t, 'sequential')).answer);
    if (!answers[0] || JSON.stringify(answers[0]) !== JSON.stringify(answers[1])) throw new Error(`${t.name}: reference endpoints disagree`);
    want.set(t.system, answers[0]);
    log(`reference ${t.name}: ${answers[0].address}, text ${answers[0].text ? 'set' : 'empty'}, registry ${answers[0].entry || 'empty'}`);
  }
  const heads: Array<{ t: number; head: number }> = [];
  const rows: LookupRow[] = [];
  const modes: Array<Exclude<Mode, 'sdk'>> = ['sequential', 'batched', 'parallel'];
  await Promise.all(endpoints.map(async e => {
    const samples = new Map<string, Sample[]>();
    for (let round = 0; round < SAMPLES; round++) {
      await pacer.acquire(e.host);
      const h = await post(e.url, 'eth_blockNumber', []);
      const head = h.ok ? Number(BigInt(h.result!)) : null;
      const t = performance.now();
      const newest = Math.max(0, ...heads.filter(x => x.t <= t).map(x => x.head));
      if (head !== null) heads.push({ t, head });
      const stale = head !== null && newest - head > 2;
      for (const target of TARGETS) {
        for (const [i] of modes.entries()) {
          const mode = modes[(i + round) % modes.length]!;
          const s = await lookupOnce(e.url, e.host, target, mode);
          const key = `${target.system}:${mode}`;
          samples.set(key, [...(samples.get(key) ?? []), { ...s, verdict: verdict(s.answer, want.get(target.system)!, stale) }]);
        }
      }
    }
    for (const [key, list] of samples) {
      const [system, mode] = key.split(':') as [string, Mode];
      const count = (v: Verdict) => list.filter(s => s.verdict === v).length;
      const ms = list.filter(s => s.ms !== null).map(s => s.ms!);
      rows.push({ host: e.host, system, mode, samples: list.length, correct: count('correct'), empty: count('empty'), wrong: count('wrong'), stale: count('stale'), error: count('error'), requests: median(list.map(s => s.requests))!, roundTrips: median(list.map(s => s.roundTrips))!, medianMs: ms.length ? Math.round(median(ms)!) : null, p90Ms: ms.length ? Math.round(percentile(ms, 0.9)!) : null });
    }
    const errs = [...samples.values()].flat().filter(s => s.error);
    log(`  ${e.host}: ${[...samples.values()].flat().filter(s => s.verdict === 'correct').length} correct of ${[...samples.values()].flat().length}${errs.length ? `; first error ${errs[0]!.error}` : ''}`);
  }));

  // SDK replay: expected meta-address is the first valid live scheme-1 entry in its chain order.
  const { registrations } = readRecorded();
  const latest = latestEntries(registrations.map(r => ({ ...r, registrant: `${r.chain}:${r.registrant}` })));
  const sdkWant = (address: string) => {
    for (const chain of SDK_CHAIN_KEYS) { const e = latest.get(`${chain}:${address}:1`); if (e && e.validKeys) return e.metaHash; }
    return null;
  };
  const avatars = new Set<string>();
  for (const target of TARGETS) {
    const list: Sample[] = [];
    for (let i = 0; i < SDK_SAMPLES; i++) {
      const run: SdkRun = { requests: 0, waitMs: 0, avatar: null };
      const t = performance.now();
      let v: Verdict, error: string | null = null;
      try {
        const got = await sdkLookup(target.name, sdkClients(run), run);
        const ref = want.get(target.system)!;
        const expected = sdkWant(ref.address);
        v = got === 'not_found' ? 'empty' : got.address !== ref.address ? 'wrong' : got.meta === expected ? 'correct' : got.meta === null ? 'empty' : 'wrong';
      } catch (e) { v = 'error'; error = (e instanceof Error ? e.message : String(e)).split('\n')[0]!.slice(0, 100); }
      if (run.avatar) avatars.add(run.avatar);
      list.push({ mode: 'sdk', verdict: v, ms: v === 'error' ? null : performance.now() - t - run.waitMs, requests: run.requests, roundTrips: run.requests, error });
    }
    const ms = list.filter(s => s.ms !== null).map(s => s.ms!);
    const count = (v: Verdict) => list.filter(s => s.verdict === v).length;
    rows.push({ host: 'sdk', system: target.system, mode: 'sdk', samples: list.length, correct: count('correct'), empty: count('empty'), wrong: count('wrong'), stale: 0, error: count('error'), requests: median(list.map(s => s.requests))!, roundTrips: median(list.map(s => s.roundTrips))!, medianMs: ms.length ? Math.round(median(ms)!) : null, p90Ms: ms.length ? Math.round(percentile(ms, 0.9)!) : null });
    log(`  sdk ${target.name}: ${count('correct')}/${list.length} correct, median ${median(list.map(s => s.requests))} requests, ${ms.length ? Math.round(median(ms)!) : '-'} ms${list.find(s => s.error) ? `; ${list.find(s => s.error)!.error}` : ''}`);
  }

  const order = (r: LookupRow) => `${['ens', 'wns', 'gns'].indexOf(r.system)}:${['sdk', 'sequential', 'batched', 'parallel'].indexOf(r.mode)}:${r.host}`;
  rows.sort((a, b) => order(a).localeCompare(order(b)));
  if (only) { console.log(lookupCsv(rows)); return; }
  writeFileSync(LOOKUP_CSV, lookupCsv(rows));
  const meta: LookupMeta = {
    measuredAt: new Date().toISOString(), vantage: 'bazzite', samples: SAMPLES, deadlineMs: DEADLINE_MS, pacing: '≤2 request starts per provider per second; waits excluded from ms',
    targets: TARGETS.map(t => ({ system: t.system, name: t.name, textKey: t.textKey, text: want.get(t.system)!.text !== '', registry: want.get(t.system)!.entry !== '' })),
    sdk: { ...SDK, avatarHosts: [...avatars] },
  };
  writeFileSync(LOOKUP_JSON, `${JSON.stringify(meta, null, 1)}\n`);
  log(`wrote ${LOOKUP_CSV} (${rows.length} rows)`);
}
