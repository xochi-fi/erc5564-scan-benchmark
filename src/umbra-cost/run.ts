// `bun run umbra-cost [chain…]`: what one stealth payment costs through Umbra and through ERC-5564, from real receipts.
// Per chain: the newest SAMPLE transactions that emit Umbra's Announcement (sends), Umbra's TokenWithdrawal (spends) and
// the ERC-5564 Announcer's Announcement (from the recorded baseline). Each row keeps gas, fee, calldata and event bytes,
// and what the transaction did; no sender or recipient addresses. Also records today's gas price, the L1 data fee each
// OP-stack transaction would pay today, Umbra's toll and Chainlink's ETH and POL prices. Read-only, keyless.
// Writes data/umbra-cost/<chain>.json.
import { mkdirSync, writeFileSync } from 'node:fs';
import { decodeAbiParameters, decodeFunctionData, encodeFunctionData, keccak256, parseAbi, serializeTransaction, toHex, type Hex } from 'viem';
import { PoliteHttp } from '../chain-volume/http.ts';
import { loadBaseline } from '../chain-volume/refresh-state.ts';
import { ANNOUNCEMENT_TOPIC, ANNOUNCER } from '../shared/announcer.ts';
import { SPAM_CHAINS } from '../spam-cost/run.ts';
import { UMBRA } from '../stealth-gas/run.ts';
import { TOKEN_WITHDRAWAL } from '../stealth-gas/usage.ts';
import { LOGS, UMBRA_DEPLOY } from '../stealth-gas/umbra-history.ts';

const ROOT = new URL('../../', import.meta.url).pathname;
const http = new PoliteHttp({ minIntervalMs: 275 });
export const SAMPLE = 60;
export const COST_CHAINS = ['ethereum', 'arbitrum', 'optimism', 'polygon', 'base'] as const;
const MAX_LOG_REQUESTS = 1_500;
// Base runs about five blocks a second since late 2026; publicnode serves 50,000-block spans but only about a month of logs.
const SCAN: Record<string, { url: string; span: number }> = { ...LOGS, base: { url: 'https://base-rpc.publicnode.com', span: 50_000 } };
export const UMBRA_ANNOUNCEMENT = '0x29877766fa2bfe3b90008d6d92f965eca91cbc5757ed775740e460799fb92219';
const TRANSFER = keccak256(toHex('Transfer(address,address,uint256)'));
const ETH_MARKER = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
const GAS_ORACLE = '0x420000000000000000000000000000000000000F';
// Chainlink aggregators: ETH/USD on Ethereum, POL/USD on Polygon.
const PRICE_FEEDS = { eth: ['ethereum', '0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419'], pol: ['polygon', '0xAB594600376Ec9fD91F8e885dADF0CE036862dE0'] } as const;
/** Dollar stablecoins: relayer fees in these count as USD. */
export const STABLE = /^(USDC(\.e)?|USDbC|USDT|USDT0|USD₮0|USDG|DAI)$/;

const UMBRA_ABI = parseAbi([
  'function sendEth(address _receiver, uint256 _tollCommitment, bytes32 _pkx, bytes32 _ciphertext) payable',
  'function sendToken(address _receiver, address _tokenAddr, uint256 _amount, bytes32 _pkx, bytes32 _ciphertext) payable',
  'function withdrawToken(address _acceptor, address _tokenAddr)',
  'function withdrawTokenAndCall(address _acceptor, address _tokenAddr, address _hook, bytes _data)',
  'function withdrawTokenOnBehalf(address _stealthAddr, address _acceptor, address _tokenAddr, address _sponsor, uint256 _sponsorFee, uint8 _v, bytes32 _r, bytes32 _s)',
  'function withdrawTokenAndCallOnBehalf(address _stealthAddr, address _acceptor, address _tokenAddr, address _sponsor, uint256 _sponsorFee, address _hook, bytes _data, uint8 _v, bytes32 _r, bytes32 _s)',
  'function toll() view returns (uint256)',
]);
const ERC20 = parseAbi(['function decimals() view returns (uint8)', 'function symbol() view returns (string)']);
const ORACLE = parseAbi(['function getL1Fee(bytes) view returns (uint256)']);
const FEED = parseAbi(['function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)', 'function decimals() view returns (uint8)']);

export interface Row {
  tx: string; block: number; time: number; status: boolean;
  kind: 'umbra-send' | 'umbra-withdraw' | 'erc5564-announce';
  via: string;              // umbra, announcer, or 'contract' (another contract called it)
  fn: string;               // decoded function name, or the selector
  payments: number;         // announcements (sends, ERC-5564) or withdrawals in the transaction
  asset: 'eth' | 'token' | 'mixed';
  transfers: number;        // ERC-20 Transfer logs
  gasUsed: number; gasPrice: string; l1Fee: string | null; l1Gas: number | null;
  l1FeeNow: string | null;  // OP stack: L1 data fee this calldata would pay at the run's head
  calldata: number; calldataNonzero: number; eventData: number; logs: number;
  relayed?: boolean;        // withdrawals: submitted by someone other than the stealth address
  sponsorFee?: { symbol: string; amount: number } | null;
}

async function rpc(url: string, method: string, params: unknown[]): Promise<any> {
  for (let attempt = 0; ; attempt++) {
    const res = await http.request(url, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    let body: any = null;
    try { body = JSON.parse(res.text); } catch { /* retried below */ }
    if (body && 'result' in body) return body.result;
    const transient = res.status === 429 || res.status >= 500 || body?.error?.code === -32005 || !body;
    if (!transient || attempt >= 5) throw new Error(`${method} ${JSON.stringify(params).slice(0, 100)}: ${JSON.stringify(body?.error ?? res.status)}`);
    await Bun.sleep(2000 * 2 ** attempt);
  }
}
/** First endpoint that answers non-null. */
async function anyRpc(urls: string[], method: string, params: unknown[]) {
  for (const url of urls) {
    const out = await rpc(url, method, params).catch(() => null);
    if (out) return out;
  }
  throw new Error(`${method} ${JSON.stringify(params).slice(0, 100)}: no endpoint answered`);
}
const num = (h: string) => Number(BigInt(h));
const bytes = (h: string) => (h.length - 2) / 2;
const nonzero = (h: string) => { let n = 0; for (let i = 2; i < h.length; i += 2) if (h.slice(i, i + 2) !== '00') n++; return n; };

/** Newest transactions (distinct hashes) emitting `topic` from `address`, scanning back from `head` until SAMPLE or `floor`. */
async function newestTxs(chain: string, address: string, topic: string, head: number, floor: number): Promise<string[]> {
  const { url, span: maxSpan } = SCAN[chain]!;
  const seen: string[] = [];
  let hi = head, span = Math.min(maxSpan, 200_000), used = 0, edge: number | null = null;
  while (seen.length < SAMPLE && hi > floor && used < MAX_LOG_REQUESTS) {
    const from = Math.max(floor, hi - span + 1);
    try {
      used++;
      const logs = await rpc(url, 'eth_getLogs', [{ address, topics: [topic], fromBlock: toHex(from), toBlock: toHex(hi) }]);
      for (const l of [...logs].reverse()) { const h = l.transactionHash.toLowerCase(); if (!seen.includes(h)) seen.push(h); }
      hi = from - 1;
      if (used % 50 === 0) console.log(chain, 'logs', topic.slice(0, 10), 'at block', hi, 'found', seen.length);
      if (logs.length < 20) span = Math.min(maxSpan, span * 2);
    } catch (error) {
      // Keyless publicnode keeps about a month of Base logs; stop at its archive edge with what was found.
      if (/Archive requests require/.test(String(error))) { console.log(chain, 'logs', topic.slice(0, 10), 'archive edge at block', hi, 'found', seen.length); edge = hi; break; }
      if (span <= 1_000) throw error;
      span = Math.floor(span / 4);
    }
  }
  if (edge !== null) edges[`${chain}:${topic}`] = edge;
  return seen.slice(0, SAMPLE);
}
const edges: Record<string, number> = {};

async function measure(chain: string, urls: string[], hash: string, kind: Row['kind'], decimals: Map<string, { symbol: string; decimals: number }>, opStack: boolean): Promise<Row> {
  const [tx, receipt] = [await anyRpc(urls, 'eth_getTransactionByHash', [hash]), await anyRpc(urls, 'eth_getTransactionReceipt', [hash])];
  const block = await anyRpc(urls, 'eth_getBlockByNumber', [receipt.blockNumber, false]);
  const to = (tx.to ?? '').toLowerCase();
  const logs: any[] = receipt.logs;
  const isUmbra = (l: any) => l.address.toLowerCase() === UMBRA.toLowerCase();
  const isAnnouncer = (l: any) => l.address.toLowerCase() === ANNOUNCER;
  const announcements = logs.filter(l => isUmbra(l) && l.topics[0] === UMBRA_ANNOUNCEMENT);
  const withdrawals = logs.filter(l => isUmbra(l) && l.topics[0] === TOKEN_WITHDRAWAL);
  const erc = logs.filter(l => isAnnouncer(l) && l.topics[0] === ANNOUNCEMENT_TOPIC);
  const mine = kind === 'umbra-send' ? announcements : kind === 'umbra-withdraw' ? withdrawals : erc;
  let fn = tx.input.slice(0, 10);
  let args: readonly unknown[] | undefined;
  try { const d = decodeFunctionData({ abi: UMBRA_ABI, data: tx.input }); fn = d.functionName; args = d.args; } catch { /* another contract */ }
  if (to === ANNOUNCER) fn = 'announce';
  // Asset: Umbra's token topic marks ETH; ERC-5564 metadata bytes 1-4 are 0xeeeeeeee for ETH.
  const assets = new Set(mine.map(l => {
    if (kind === 'umbra-send') return l.topics[2].endsWith(ETH_MARKER.slice(2)) ? 'eth' : 'token';
    if (kind === 'umbra-withdraw') return 'token';
    const [, metadata] = decodeAbiParameters([{ type: 'bytes' }, { type: 'bytes' }], l.data);
    return metadata.slice(4, 12) === 'eeeeeeee' ? 'eth' : 'token';
  }));
  const row: Row = {
    tx: hash, block: num(receipt.blockNumber), time: num(block.timestamp), status: receipt.status === '0x1', kind,
    via: to === UMBRA.toLowerCase() ? 'umbra' : to === ANNOUNCER ? 'announcer' : 'contract', fn,
    payments: mine.length, asset: assets.size === 1 ? [...assets][0] as 'eth' | 'token' : 'mixed',
    transfers: logs.filter(l => l.topics[0] === TRANSFER && l.topics.length === 3).length,
    gasUsed: num(receipt.gasUsed), gasPrice: BigInt(receipt.effectiveGasPrice ?? tx.gasPrice).toString(),
    l1Fee: receipt.l1Fee ? BigInt(receipt.l1Fee).toString() : null, l1Gas: receipt.gasUsedForL1 ? num(receipt.gasUsedForL1) : null, l1FeeNow: null,
    calldata: bytes(tx.input), calldataNonzero: nonzero(tx.input), eventData: mine.reduce((s, l) => s + bytes(l.data), 0), logs: logs.length,
  };
  if (kind === 'umbra-withdraw') {
    const stealth = `0x${withdrawals[0].topics[1].slice(26)}`;
    row.relayed = tx.from.toLowerCase() !== stealth;
    row.sponsorFee = null;
    if (args && (fn === 'withdrawTokenOnBehalf' || fn === 'withdrawTokenAndCallOnBehalf')) {
      const token = (args[2] as string).toLowerCase();
      if (!decimals.has(token)) {
        const call = async (functionName: 'decimals' | 'symbol') => rpc(urls[0]!, 'eth_call', [{ to: token, data: encodeFunctionData({ abi: ERC20, functionName }) }, 'latest']);
        const symbol = decodeAbiParameters([{ type: 'string' }], await call('symbol'))[0];
        decimals.set(token, { symbol, decimals: num(await call('decimals')) });
      }
      const t = decimals.get(token)!;
      row.sponsorFee = { symbol: t.symbol, amount: Number(args[4] as bigint) / 10 ** t.decimals };
    }
  }
  if (opStack) {
    const unsigned = serializeTransaction({ type: 'eip1559', chainId: SPAM_CHAINS[chain]!.chainId, nonce: num(tx.nonce), to: tx.to, value: BigInt(tx.value), data: tx.input,
      gas: BigInt(tx.gas), maxFeePerGas: BigInt(tx.maxFeePerGas ?? tx.gasPrice), maxPriorityFeePerGas: BigInt(tx.maxPriorityFeePerGas ?? tx.gasPrice) },
    { r: `0x${'11'.repeat(32)}`, s: `0x${'22'.repeat(32)}`, yParity: 0 });
    row.l1FeeNow = BigInt(await rpc(urls[0]!, 'eth_call', [{ to: GAS_ORACLE, data: encodeFunctionData({ abi: ORACLE, functionName: 'getL1Fee', args: [unsigned] }) }, 'latest'])).toString();
  }
  return row;
}

async function price(feed: readonly [string, string]) {
  const url = SPAM_CHAINS[feed[0]]!.endpoints[0]!;
  const call = async (functionName: 'latestRoundData' | 'decimals') => rpc(url, 'eth_call', [{ to: feed[1], data: encodeFunctionData({ abi: FEED, functionName }) }, 'latest']);
  const [, answer] = decodeAbiParameters([{ type: 'uint80' }, { type: 'int256' }], await call('latestRoundData'));
  return Number(answer) / 10 ** num(await call('decimals'));
}

async function run(chain: string) {
  const { endpoints, opStack } = SPAM_CHAINS[chain]!;
  const head = num(await rpc(endpoints[0]!, 'eth_blockNumber', [])) - 64;
  const fees = await rpc(endpoints[0]!, 'eth_feeHistory', ['0x400', toHex(head), [50]]);
  const prices = fees.baseFeePerGas.slice(0, -1).map((b: string, i: number) => BigInt(b) + BigInt(fees.reward[i][0])).sort((a: bigint, b: bigint) => (a < b ? -1 : 1));
  const toll = BigInt(await rpc(endpoints[0]!, 'eth_call', [{ to: UMBRA, data: encodeFunctionData({ abi: UMBRA_ABI, functionName: 'toll' }) }, toHex(head)]));
  const sends = await newestTxs(chain, UMBRA, UMBRA_ANNOUNCEMENT, head, UMBRA_DEPLOY[chain]!);
  const withdraws = await newestTxs(chain, UMBRA, TOKEN_WITHDRAWAL, head, UMBRA_DEPLOY[chain]!);
  const baseline = loadBaseline(`${ROOT}data/chain-volume`, chain).identities;
  const announces = [...new Set(baseline.map(i => i.split(':').at(-1)!.toLowerCase()).reverse())].slice(0, SAMPLE);
  const decimals = new Map<string, { symbol: string; decimals: number }>();
  const rows: Row[] = [];
  for (const [kind, list] of [['umbra-send', sends], ['umbra-withdraw', withdraws], ['erc5564-announce', announces]] as const) {
    for (const hash of list) rows.push(await measure(chain, endpoints, hash, kind, decimals, opStack));
    console.log(chain, kind, list.length);
  }
  return {
    chain, measuredAt: new Date().toISOString(), head, sample: SAMPLE, source: { logs: new URL(SCAN[chain]!.url).host, receipts: endpoints.map(u => new URL(u).host) },
    gasPriceNow: prices[prices.length >> 1].toString(), gasPriceWindow: [prices[0].toString(), prices.at(-1).toString()], toll: toll.toString(), archiveEdge: edges[`${chain}:${UMBRA_ANNOUNCEMENT}`] ?? edges[`${chain}:${TOKEN_WITHDRAWAL}`] ?? null, rows,
  };
}

if (import.meta.main) {
  const only = Bun.argv.slice(2).filter(a => !a.startsWith('-'));
  mkdirSync(`${ROOT}data/umbra-cost`, { recursive: true });
  // A rerun of some chains keeps the earlier price snapshot unless --prices asks for a new one.
  if (only.length === 0 || Bun.argv.includes('--prices')) {
    const usd = { eth: await price(PRICE_FEEDS.eth), pol: await price(PRICE_FEEDS.pol), measuredAt: new Date().toISOString() };
    writeFileSync(`${ROOT}data/umbra-cost/prices.json`, `${JSON.stringify(usd)}\n`);
  }
  await Promise.all((only.length ? only : COST_CHAINS).map(async chain => {
    const out = await run(chain);
    writeFileSync(`${ROOT}data/umbra-cost/${chain}.json`, `${JSON.stringify(out, null, 0).replaceAll('},{', '},\n{')}\n`);
    console.log(chain, 'rows', out.rows.length);
  }));
}
