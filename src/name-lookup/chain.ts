// Paged eth_getLogs with any topic filter, and Multicall3 reads at one block.
import { decodeFunctionResult, encodeFunctionData, type Abi, type Hex } from 'viem';
import type { Transport } from '../chain-volume/http.ts';
import { hex, rpc, rpcLogsSchema, toHex, type RpcLog } from '../chain-volume/rpc.ts';
import { MULTICALL3, MULTICALL_ABI } from './names.ts';

export interface TopicFilter { address?: string | string[]; topics: Array<string | string[] | null> }
export interface Paged { ok: boolean; logs: RpcLog[]; requests: number; hosts: string[]; failure: string | null }

/** Whole range first; shrinks on a range, result or timeout error and doubles after three successes; moves to the next endpoint on anything else. */
export async function pagedLogs(transport: Transport, urls: string[], filter: TopicFilter, from: number, to: number, budget = 2_000, log?: (line: string) => void): Promise<Paged> {
  const logs: RpcLog[] = [];
  const hosts = new Set<string>();
  let span = to - from + 1, cursor = from, requests = 0, i = 0, streak = 0, retries = 0;
  while (cursor <= to) {
    if (i >= urls.length || requests >= budget) return { ok: false, logs, requests, hosts: [...hosts], failure: i >= urls.length ? 'every endpoint failed' : 'budget' };
    const end = Math.min(to, cursor + span - 1);
    const call = await rpc(transport, urls[i]!, 'eth_getLogs', [{ ...filter, fromBlock: toHex(cursor), toBlock: toHex(end) }], rpcLogsSchema);
    requests++;
    if (call.result) {
      logs.push(...call.result);
      hosts.add(new URL(urls[i]!).host);
      cursor = end + 1;
      retries = 0;
      // Load-balanced backends cap ranges differently: try a wider span again after a few successes.
      if (++streak >= 3) { span *= 2; streak = 0; }
      continue;
    }
    const e = call.error!;
    streak = 0;
    log?.(`    ${new URL(urls[i]!).host} ${cursor}-${end}: ${e.kind} ${e.message.slice(0, 80)}`);
    if (['range-limit', 'result-limit', 'timeout'].includes(e.kind) && span > 1) span = e.limitHint && e.limitHint < span ? e.limitHint : Math.ceil(span / 2);
    // Another backend behind the same URL may answer: two retries before the next endpoint.
    else if (++retries <= 2) continue;
    else { i++; retries = 0; span = to - cursor + 1; }
  }
  return { ok: true, logs, requests, hosts: [...hosts], failure: null };
}

export const logId = (l: RpcLog) => `${l.blockNumber}:${l.logIndex}`;
export const sameLogs = (a: RpcLog[], b: RpcLog[]) => a.length === b.length && a.map(logId).sort().join() === b.map(logId).sort().join();

export interface Read { target: string; abi: Abi; functionName: string; args?: readonly unknown[] }
type Value = unknown;

/** Multicall3 aggregate3 with allowFailure: a failed or undecodable read is null. */
export async function readMany(transport: Transport, urls: string[], reads: Read[], block: number | 'latest', batch = 300): Promise<{ values: Value[]; requests: number }> {
  const values: Value[] = [];
  let requests = 0;
  for (let start = 0; start < reads.length; start += batch) {
    const part = reads.slice(start, start + batch);
    const data = encodeFunctionData({ abi: MULTICALL_ABI, functionName: 'aggregate3', args: [part.map(r => ({ target: r.target as Hex, allowFailure: true, callData: encodeFunctionData({ abi: r.abi, functionName: r.functionName, args: r.args } as never) }))] });
    let results: readonly { success: boolean; returnData: Hex }[] | null = null;
    for (const url of urls) {
      const call = await rpc(transport, url, 'eth_call', [{ to: MULTICALL3, data }, block === 'latest' ? block : toHex(block)], hex);
      requests++;
      if (call.result) { results = decodeFunctionResult({ abi: MULTICALL_ABI, functionName: 'aggregate3', data: call.result as Hex }); break; }
    }
    if (!results) throw new Error(`multicall failed on every endpoint (${part.length} reads from ${start})`);
    part.forEach((r, j) => {
      const res = results![j]!;
      if (!res.success) { values.push(null); return; }
      try { values.push(decodeFunctionResult({ abi: r.abi, functionName: r.functionName, data: res.returnData } as never)); } catch { values.push(null); }
    });
  }
  return { values, requests };
}
