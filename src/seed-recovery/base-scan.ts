// `bun run seed-recovery:base`: live, read-only, keyless, resumable (state in work/seed-recovery/base-scan.json).
// The first scheme-1 Base stealth address in the recorded feed: Transfer logs to it, page by page from its
// announcement block, up to SHARE of the history (rerun to continue); then the alternatives a wallet has:
// token-list balance sweeps through Multicall3 and keyless indexers.
// Writes the cost and the all-address token-list sweep to data/seed-recovery/base-scan.json; the target's identity and what it
// received or holds go only to the git-ignored work/seed-recovery/base-scan-full.json.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { decodeFunctionResult, encodeFunctionData, parseAbi, type Hex } from 'viem';
import { PoliteHttp } from '../chain-volume/http.ts';
import { decodePage, manifestSchema, pagePath, type Row } from '../feed/format.ts';
import { reader } from '../feed/verify.ts';

const ROOT = new URL('../../', import.meta.url).pathname;
const STATE = `${ROOT}work/seed-recovery/base-scan.json`;
// Tenderly's keyless cap. Pocket serves 50,000 blocks only with a contract address in the filter; the rest
// cap at 1,000 or fewer, rate-limit, or omit logs silently (docs/chain-volume.md).
const TENDERLY = 'https://base.gateway.tenderly.co';
const SPAN = 1_000;
const SHARE = Number(process.env.SHARE ?? 0.12);
/** The feed's agreed block in data/seed-recovery/base.json. */
const TO = 63_389_864;
const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11';
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const TRANSFER_1155 = ['0xc3d58168c5ae7397731d063d5bbf3d657854427343f4c083240f7aacaa2d0f62', '0x4a39dc06d4c0dbc64b70af90fd698a233a518aa5d07e595d983b8c0526c8f7fb'];
const TOKEN_LISTS = { uniswap: 'https://tokens.uniswap.org', coingecko: 'https://tokens.coingecko.com/base/all.json' };
const abi = parseAbi([
  'function aggregate3((address target, bool allowFailure, bytes callData)[] calls) payable returns ((bool success, bytes returnData)[])',
  'function balanceOf(address) view returns (uint256)',
]);

/** Minimum gap between request starts. */
export const PACING_MS = 275;
const http = new PoliteHttp({ minIntervalMs: PACING_MS, timeoutMs: 60_000 });
const hex = (n: number) => `0x${n.toString(16)}`;
const topic = (a: string) => `0x${a.slice(2).toLowerCase().padStart(64, '0')}`;
const chunks = <T>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

interface State {
  target: { block: number; logIndex: number; address: string }; cursor: number; ms: number;
  requests: number; failures: number; logs: Record<string, [number, string]>;
}

async function rpc(s: State | null, url: string, method: string, params: unknown[]) {
  const res = await http.request(url, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  if (s) s.requests++;
  let body: any = {};
  try { body = JSON.parse(res.text); } catch { /* non-JSON */ }
  if (body.result === undefined) {
    if (s) s.failures++;
    throw new Error(`${method}: ${JSON.stringify(body.error ?? res.networkError ?? res.status).slice(0, 160)}`);
  }
  return body.result;
}

const filters = (address: string) => [[TRANSFER, null, topic(address)], [TRANSFER_1155, null, null, topic(address)]];
async function page(s: State, topics: unknown[], from: number, to: number): Promise<[string, number, string][]> {
  for (let attempt = 0; ; attempt++) {
    try {
      return (await rpc(s, TENDERLY, 'eth_getLogs', [{ topics, fromBlock: hex(from), toBlock: hex(to) }]))
        .map((l: any) => [`${l.transactionHash}:${Number(l.logIndex)}`, Number(l.blockNumber), l.address.toLowerCase()]);
    } catch (e) { if (attempt >= 3) throw e; }
  }
}

async function balances(holders: string[], tokens: string[]) {
  const calls = holders.flatMap(h => tokens.map(t => ({ target: t as Hex, allowFailure: true, callData: encodeFunctionData({ abi, functionName: 'balanceOf', args: [h as Hex] }), h, t })));
  const held: { h: string; t: string }[] = [];
  let requests = 0;
  const start = performance.now();
  for (const batch of chunks(calls, 500)) {
    const data = encodeFunctionData({ abi, functionName: 'aggregate3', args: [batch.map(({ target, allowFailure, callData }) => ({ target, allowFailure, callData }))] });
    requests++;
    const out = decodeFunctionResult({ abi, functionName: 'aggregate3', data: await rpc(null, TENDERLY, 'eth_call', [{ to: MULTICALL3, data }, 'latest']) }) as readonly { success: boolean; returnData: Hex }[];
    out.forEach((r, i) => {
      if (r.success && r.returnData.length === 66 && BigInt(r.returnData) > 0n) held.push({ h: batch[i]!.h, t: batch[i]!.t });
    });
  }
  return { calls: calls.length, requests, ms: Math.round(performance.now() - start), held };
}
async function indexers(address: string) {
  const probes = {
    'Blockscout v2': `https://base.blockscout.com/api/v2/addresses/${address}/token-balances`,
    'Routescan': `https://api.routescan.io/v2/network/mainnet/evm/8453/etherscan/api?module=account&action=tokentx&address=${address}`,
    'Etherscan v2, no key': `https://api.etherscan.io/v2/api?chainid=8453&module=account&action=tokentx&address=${address}`,
  };
  const out: Record<string, string> = {};
  for (const [name, url] of Object.entries(probes)) {
    const r = await http.request(url, { method: 'GET' });
    out[name] = r.cloudflareChallenge ? 'Cloudflare challenge' : `HTTP ${r.status}: ${r.text.replace(/\s+/g, ' ').slice(0, 80)}`;
  }
  return out;
}

/** What the repository keeps: the rescan's cost, the sweep over every address, and the indexers' answers; nothing about the target's own activity. */
export function published(r: any) {
  const { to, scannedTo, share, span, requests, failures, minutes, fullHistoryRequests } = r.scan;
  const { tokens, holders, calls, requests: uRequests, seconds, holdings, holdersWithBalance } = r.tokenLists.uniswap;
  const { tokens: cTokens, requests: cRequests, seconds: cSeconds } = r.tokenLists.coingecko;
  return { measuredAt: r.measuredAt, host: new URL(TENDERLY).host,
    // No start block: with `to` it would name the target's announcement block; the request counts carry the range.
    scan: { to, scannedThrough: scannedTo, share, span, requests, failures, minutes, fullHistoryRequests },
    tokenLists: { uniswap: { tokens, holders, calls, requests: uRequests, seconds, holdings, holdersWithBalance }, coingecko: { tokens: cTokens, requests: cRequests, seconds: cSeconds } },
    indexers: r.indexers };
}

if (import.meta.main) {
  mkdirSync(`${ROOT}work/seed-recovery`, { recursive: true });
  const feed = reader(`${ROOT}data/feed/a`)(8453);
  const manifest = manifestSchema.parse(JSON.parse(await feed('manifest.json')));
  const rows: Row[] = [];
  for (const p of manifest.pages) if (p.count) rows.push(...decodePage(await feed(pagePath(p)), p.from, p.to));
  const scheme1 = rows.filter(r => BigInt(r.topics[0]) === 1n);
  const holders = [...new Set(scheme1.map(r => `0x${r.topics[1].slice(26)}`))];
  const first = scheme1[0]!;
  const s: State = existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8'))
    : { target: { block: first.block, logIndex: first.logIndex, address: `0x${first.topics[1].slice(26)}` }, cursor: first.block, ms: 0, requests: 0, failures: 0, logs: {} };
  const stop = Math.min(TO, s.target.block + Math.ceil(SHARE * (TO - s.target.block + 1)) - 1);
  for (let n = 0; s.cursor <= stop; n++) {
    const t = performance.now(), end = Math.min(stop, s.cursor + SPAN - 1);
    for (const f of filters(s.target.address)) for (const [id, block, token] of await page(s, f, s.cursor, end)) s.logs[id] = [block, token];
    s.cursor = end + 1; s.ms += performance.now() - t;
    if (n % 100 === 0 || s.cursor > stop) {
      writeFileSync(STATE, JSON.stringify(s));
      console.log(`${(100 * (s.cursor - s.target.block) / (TO - s.target.block + 1)).toFixed(2)}%`, Object.keys(s.logs).length, s.requests, s.failures);
    }
  }
  const received = [...new Set(Object.values(s.logs).map(([, token]) => token))];
  const heldNow = await balances([s.target.address], received);
  const lists: Record<string, string[]> = {};
  for (const [name, url] of Object.entries(TOKEN_LISTS)) {
    const body = JSON.parse((await http.request(url, { method: 'GET' })).text);
    lists[name] = [...new Set<string>(body.tokens.filter((t: any) => t.chainId === 8453).map((t: any) => t.address.toLowerCase()))];
  }
  const uniswapAll = await balances(holders, lists.uniswap!);
  const coingeckoTarget = await balances([s.target.address], lists.coingecko!);
  const listed = new Set(lists.coingecko);
  const result = {
    measuredAt: new Date().toISOString(),
    target: { block: s.target.block, logIndex: s.target.logIndex, note: 'first scheme-1 Base announcement in data/feed/a; scanned from its announcement block' },
    scan: {
      from: s.target.block, to: TO, scannedTo: s.cursor - 1, share: (s.cursor - s.target.block) / (TO - s.target.block + 1), span: SPAN,
      requests: s.requests, failures: s.failures, minutes: Math.round(s.ms / 6000) / 10, fullHistoryRequests: 2 * Math.ceil((TO - s.target.block + 1) / SPAN),
      transfers: Object.keys(s.logs).length, lastTransferBlock: Math.max(0, ...Object.values(s.logs).map(([b]) => b)), tokens: received.length, tokensHeldNow: heldNow.held.length,
    },
    tokenLists: {
      uniswap: { tokens: lists.uniswap!.length, holders: holders.length, calls: uniswapAll.calls, requests: uniswapAll.requests, seconds: Math.round(uniswapAll.ms / 100) / 10,
        holdings: uniswapAll.held.length, holdersWithBalance: new Set(uniswapAll.held.map(x => x.h)).size },
      coingecko: { tokens: lists.coingecko!.length, requests: coingeckoTarget.requests, seconds: Math.round(coingeckoTarget.ms / 100) / 10,
        targetHoldings: coingeckoTarget.held.length, scannedTokensListed: received.filter(t => listed.has(t)).length, heldTokensListed: heldNow.held.filter(x => listed.has(x.t)).length },
    },
    indexers: await indexers(s.target.address),
  };
  writeFileSync(`${ROOT}work/seed-recovery/base-scan-full.json`, `${JSON.stringify(result)}\n`);
  writeFileSync(`${ROOT}data/seed-recovery/base-scan.json`, `${JSON.stringify(published(result))}\n`);
  console.log(JSON.stringify(result, null, 1));
}
