// `bun run stealth-gas:umbra-history [chain…]`: Kovács and Seres heuristic 6.1 over Umbra's TokenWithdrawal history.
// Scans newest first and checkpoints to work/umbra-history/<chain>.json, so a rerun resumes. Linked: the acceptor is
// registered in Umbra's StealthKeyRegistry. A random subset is re-read from a second provider. Read-only, keyless.
// Writes the compact summary data/stealth-gas/umbra-history-<chain>.json.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { decodeFunctionResult, encodeFunctionData, parseAbi, toHex, type Hex } from 'viem';
import { PoliteHttp } from '../chain-volume/http.ts';
import { SPAM_CHAINS } from '../spam-cost/run.ts';
import { SOURCES } from '../real-announcements/fetch.ts';
import { UMBRA } from './run.ts';
import { TOKEN_WITHDRAWAL } from './usage.ts';

const ROOT = new URL('../../', import.meta.url).pathname;
const http = new PoliteHttp({ minIntervalMs: 275 });
const REGISTRY = '0x31fe56609C65Cd0C510E7125f051D440424D38f3';
const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11';
export const UMBRA_DEPLOY: Record<string, number> = { ethereum: 12343914, base: 10761374, arbitrum: 7285883, optimism: 4069556, gnosis: 28237950, polygon: 20750142 };
// Log endpoint and the widest span it serves; Base's Tenderly span is one block, so Base uses Pocket.
export const LOGS: Record<string, { url: string; span: number }> = { ...SOURCES, base: { url: 'https://base.api.pocket.network', span: 10_000 } };
const MAX_REQUESTS = 6_000; // per chain and run (METHODS.md "Live RPC")
const VERIFY = 50;

export async function rpc(url: string, method: string, params: unknown[]): Promise<any> {
  for (let attempt = 0; ; attempt++) {
    const res = await http.request(url, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    let body: any = null;
    try { body = JSON.parse(res.text); } catch { /* retried below */ }
    if (body && 'result' in body) return body.result;
    const transient = res.status === 429 || res.status >= 500 || body?.error?.code === -32005 || !body;
    if (!transient || attempt >= 5) throw Object.assign(new Error(`${method}: ${JSON.stringify(body?.error ?? res.status)}`), { rpcError: body?.error });
    await Bun.sleep(2000 * 2 ** attempt);
  }
}

export interface Checkpoint { chain: string; head: number; lowest: number; requests: number; rows: [number, string, string, string][] } // block, tx, receiver, acceptor

const ETH_TOPIC = '0x000000000000000000000000eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
const UMBRA_ANNOUNCEMENT = '0x29877766fa2bfe3b90008d6d92f965eca91cbc5757ed775740e460799fb92219';
/** Token withdrawals, or ETH payments (Announcement with the native-asset marker as token; the acceptor column is empty). */
export async function scan(chain: string, kind: 'token' | 'eth' = 'token') {
  const file = `${ROOT}work/umbra-history/${chain}${kind === 'eth' ? '-eth' : ''}.json`;
  const topics = kind === 'eth' ? [UMBRA_ANNOUNCEMENT, null, ETH_TOPIC] : [TOKEN_WITHDRAWAL];
  const { url, span: maxSpan } = LOGS[chain]!;
  const deploy = UMBRA_DEPLOY[chain]!;
  const cp: Checkpoint = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8'))
    : { chain, head: Number(BigInt(await rpc(url, 'eth_blockNumber', []))) - 64, lowest: 0, requests: 0, rows: [] };
  if (!cp.lowest) cp.lowest = cp.head + 1;
  let span = maxSpan, used = 0;
  while (cp.lowest > deploy && used < MAX_REQUESTS) {
    const from = Math.max(deploy, cp.lowest - span);
    try {
      used++; cp.requests++;
      const logs = await rpc(url, 'eth_getLogs', [{ address: UMBRA, topics, fromBlock: toHex(from), toBlock: toHex(cp.lowest - 1) }]);
      for (const l of logs) cp.rows.push([Number(BigInt(l.blockNumber)), l.transactionHash.toLowerCase(), `0x${l.topics[1].slice(26)}`, kind === 'eth' ? '' : `0x${l.topics[2].slice(26)}`]);
      cp.lowest = from;
      span = Math.min(maxSpan, span * 2);
    } catch (error) {
      if (span <= 1_000) throw error;
      span = Math.floor(span / 4); // range or result-size limits: narrow and retry
    }
    if (used % 50 === 0) writeFileSync(file, JSON.stringify(cp));
  }
  writeFileSync(file, JSON.stringify(cp));
  return cp;
}

const REGISTRY_ABI = parseAbi(['function stealthKeys(address) view returns (uint256,uint256,uint256,uint256)']);
const MC3_ABI = parseAbi(['struct Call3 { address target; bool allowFailure; bytes callData; }', 'struct Result { bool success; bytes returnData; }',
  'function aggregate3(Call3[] calls) payable returns (Result[])']);
/** Registered in Umbra's StealthKeyRegistry: the spending key word is nonzero (the prefix word reads 3 when unregistered). */
export async function registrants(url: string, addresses: string[]) {
  const out = new Map<string, boolean>();
  let size = 200;
  for (let i = 0; i < addresses.length;) {
    const batch = addresses.slice(i, i + size);
    const data = encodeFunctionData({ abi: MC3_ABI, functionName: 'aggregate3', args: [batch.map(a => ({
      target: REGISTRY as Hex, allowFailure: false, callData: encodeFunctionData({ abi: REGISTRY_ABI, functionName: 'stealthKeys', args: [a as Hex] }) }))] });
    let raw: Hex;
    try { raw = await rpc(url, 'eth_call', [{ to: MULTICALL3, data }, 'latest']); } catch (error) {
      if (size <= 10) throw error;
      size = Math.floor(size / 4); // some providers cap eth_call size
      continue;
    }
    const results = decodeFunctionResult({ abi: MC3_ABI, functionName: 'aggregate3', data: raw });
    results.forEach((r, j) => out.set(batch[j]!, BigInt(`0x${r.returnData.slice(66, 130)}`) !== 0n));
    i += batch.length;
  }
  return out;
}

async function summarize(chain: string, cp: Checkpoint) {
  const { url } = LOGS[chain]!;
  const acceptors = [...new Set(cp.rows.map(r => r[3]))];
  const known = await registrants(url, acceptors);
  const linked = cp.rows.filter(r => known.get(r[3])).length;
  // Re-read a random subset from a second provider: the withdrawal log, and the acceptor's registry entry.
  // Gnosis publicnode and Pocket return null for older receipts; gateway.fm serves them.
  const others = [...SPAM_CHAINS[chain]!.endpoints, ...(chain === 'gnosis' ? ['https://rpc.gnosis.gateway.fm'] : [])].filter(u => new URL(u).host !== new URL(url).host);
  const second = others[0]!;
  const picks = [...cp.rows].sort(() => Math.random() - 0.5).slice(0, VERIFY);
  const again = await registrants(second, [...new Set(picks.map(r => r[3]))]);
  let mismatched = 0, unavailable = 0;
  for (const [, tx, receiver, acceptor] of picks) {
    // Some providers return null for older receipts: try the next one; null everywhere counts as unavailable.
    let receipt: any = null;
    for (const u of others) { receipt = await rpc(u, 'eth_getTransactionReceipt', [tx]).catch(() => null); if (receipt) break; }
    if (!receipt) { unavailable++; continue; }
    const ok = receipt.logs.some((l: any) => l.topics[0] === TOKEN_WITHDRAWAL && l.topics[1].endsWith(receiver.slice(2)) && l.topics[2].endsWith(acceptor.slice(2)));
    if (!ok || again.get(acceptor) !== known.get(acceptor)) mismatched++;
  }
  const deploy = UMBRA_DEPLOY[chain]!;
  return {
    chain, source: new URL(url).host, secondProviders: others.map(u => new URL(u).host), deployBlock: deploy, head: cp.head, scannedFrom: cp.lowest,
    historyShare: (cp.head - cp.lowest + 1) / (cp.head - deploy + 1), complete: cp.lowest <= deploy, requests: cp.requests,
    withdrawals: cp.rows.length, acceptors: acceptors.length, linked, verified: { checked: picks.length, mismatched, unavailable },
  };
}

if (import.meta.main) {
  mkdirSync(`${ROOT}work/umbra-history`, { recursive: true });
  const only = Bun.argv.slice(2).filter(a => !a.startsWith('-'));
  if (Bun.argv.includes('--eth-count')) {
    for (const chain of only.length ? only : Object.keys(UMBRA_DEPLOY)) { const cp = await scan(chain, 'eth'); console.log(chain, 'eth payments', cp.rows.length, 'stealth addresses', new Set(cp.rows.map(r => r[2])).size, 'complete', cp.lowest <= UMBRA_DEPLOY[chain]!, 'requests', cp.requests); }
    process.exit(0);
  }
  for (const chain of only.length ? only : Object.keys(UMBRA_DEPLOY)) {
    const cp = await scan(chain);
    const summary = await summarize(chain, cp);
    writeFileSync(`${ROOT}data/stealth-gas/umbra-history-${chain}.json`, `${JSON.stringify(summary, null, 1)}\n`);
    console.log(JSON.stringify(summary));
  }
}
