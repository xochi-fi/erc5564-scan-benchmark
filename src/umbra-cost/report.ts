// Tables for docs/umbra-cost.md, from data/umbra-cost/*.json and the plain-transfer gas in data/stealth-gas/<chain>.json.
// Every fee is repriced at the run's gas price (median of the last 1,024 blocks) and today's OP-stack L1 fee for that
// calldata, so rows from different weeks compare; Chainlink ETH and POL prices from the same run.
import { existsSync, readFileSync } from 'node:fs';
import { median } from '../shared/stats.ts';
import { COST_CHAINS, type Row } from './run.ts';

const ROOT = new URL('../../', import.meta.url).pathname;
const LABEL: Record<string, string> = { ethereum: 'Ethereum', arbitrum: 'Arbitrum One', optimism: 'OP Mainnet', polygon: 'Polygon PoS', base: 'Base' };
const OP_STACK = new Set(['optimism', 'base']);

interface Run { chain: string; measuredAt: string; head: number; gasPriceNow: string; toll: string; archiveEdge?: number | null; rows: Row[] }
interface Transfer { gasUsed: Record<string, number>; l1: null | { unit: 'gas' | 'wei' } & Record<string, number> }
const read = (path: string) => JSON.parse(readFileSync(`${ROOT}${path}`, 'utf8'));
export const prices = (): { eth: number; pol: number; measuredAt: string } => read('data/umbra-cost/prices.json');
export const runs = (): Run[] => COST_CHAINS.filter(c => existsSync(`${ROOT}data/umbra-cost/${c}.json`)).map(c => read(`data/umbra-cost/${c}.json`));

const fixed = (value: number, digits: number) => {
  const [whole, fraction] = value.toFixed(digits).split('.') as [string, string | undefined];
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return fraction === undefined ? grouped : `${grouped}.${fraction}`;
};
const usd = (v: number) => v === 0 ? '$0' : `$${v >= 0.1 ? fixed(v, 2) : v >= 0.001 ? fixed(v, 4) : v.toExponential(1)}`;
const med = (values: number[]) => median(values) ?? NaN;
function table(header: string[], align: ('l' | 'r')[], rows: string[][]) {
  return [`| ${header.join(' | ')} |`, `| ${align.map(a => (a === 'r' ? '---:' : '---')).join(' | ')} |`, ...rows.map(r => `| ${r.join(' | ')} |`)].join('\n');
}
const day = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);

/** Per-chain pricing: gas and wei to USD at the run's gas price and Chainlink price. */
export function pricer(run: Run) {
  const p = prices();
  const native = run.chain === 'polygon' ? p.pol : p.eth;
  const gasPrice = Number(run.gasPriceNow);
  const transfer: Transfer = read(`data/stealth-gas/${run.chain}.json`);
  const weiUsd = (wei: number) => wei / 1e18 * native;
  /** One payment's share of a transaction: gas (Arbitrum's includes its L1 part) and fee now, L1 fee included. */
  const per = (r: Row) => ({ gas: r.gasUsed / r.payments, fee: weiUsd((r.gasUsed * gasPrice + Number(r.l1FeeNow ?? 0)) / r.payments) });
  /** A plain transfer as its own transaction, from data/stealth-gas: 'ethTransfer' or 'erc20Transfer'. */
  const plain = (key: 'ethTransfer' | 'erc20Transfer') => {
    const l1 = transfer.l1;
    const gas = transfer.gasUsed[key]! + (l1?.unit === 'gas' ? l1[key]! : 0);
    return { gas, fee: weiUsd(gas * gasPrice + (l1?.unit === 'wei' ? l1[key]! : 0)) };
  };
  /** An ERC-5564 payment: a direct announce plus the separate transfer it announces; a contract call is the whole payment. */
  const ercSend = (r: Row) => {
    const a = per(r);
    if (r.via !== 'announcer') return a;
    const t = plain(r.asset === 'eth' ? 'ethTransfer' : 'erc20Transfer');
    return { gas: a.gas + t.gas, fee: a.fee + t.fee };
  };
  return { native, gasPrice, weiUsd, per, plain, ercSend, toll: weiUsd(Number(run.toll)) };
}

const pick = (run: Run, kind: Row['kind'], f: (r: Row) => boolean = () => true) => run.rows.filter(r => r.status && r.kind === kind && f(r));
const cell = (xs: { gas: number; fee: number }[]) => xs.length === 0 ? '-' : `${fixed(med(xs.map(x => x.gas)), 0)}, ${usd(med(xs.map(x => x.fee)))} (${xs.length})`;
const STABLE = /^(USDC(\.e)?|USDbC|USDT0?|DAI)$/i;

/** Main table: one payment's cost per route, chain by chain. */
export function costTable() {
  const rows = runs().map(run => {
    const p = pricer(run);
    const send = (asset: 'eth' | 'token') => pick(run, 'umbra-send', r => r.asset === asset).map(p.per);
    const relayed = pick(run, 'umbra-withdraw', r => r.relayed === true);
    const fees = relayed.flatMap(r => (r.sponsorFee && STABLE.test(r.sponsorFee.symbol) ? [r.sponsorFee.amount] : []));
    const erc = pick(run, 'erc5564-announce');
    const ercEth = erc.filter(r => r.asset === 'eth').map(p.ercSend), ercToken = erc.filter(r => r.asset !== 'eth').map(p.ercSend);
    const spend = p.plain('erc20Transfer'), fund = p.plain('ethTransfer');
    return [LABEL[run.chain]!, `${fixed(p.gasPrice / 1e9, 4)} gwei`, cell(send('eth')), cell(send('token')), usd(p.toll),
      cell(relayed.map(p.per)), fees.length ? `${usd(med(fees))} (${fees.length})` : '-',
      cell(ercEth), cell(ercToken), `${fixed(spend.gas + fund.gas, 0)}, ${usd(spend.fee + fund.fee)}`];
  });
  return table(['Chain', 'Gas price now', 'Umbra send, ETH', 'Umbra send, token', 'Umbra toll', 'Umbra withdraw, relayed', 'Relayer fee charged (stablecoins)', 'ERC-5564 send, ETH', 'ERC-5564 send, token', 'ERC-5564 token spend, funded'],
    ['l', 'r', 'r', 'r', 'r', 'r', 'r', 'r', 'r', 'r'], rows);
}

/** Why: shape of each call, pooled over chains. Gas without Arbitrum's L1 component. */
export function shapeTable() {
  const all = runs().flatMap(run => run.rows.filter(r => r.status).map(r => ({ ...r, chain: run.chain })));
  const groups: [string, (r: Row) => boolean][] = [
    ['Umbra sendEth', r => r.kind === 'umbra-send' && r.fn === 'sendEth'],
    ['Umbra sendToken', r => r.kind === 'umbra-send' && r.fn === 'sendToken'],
    ['Umbra send via another contract', r => r.kind === 'umbra-send' && r.via === 'contract'],
    ['Umbra withdrawTokenOnBehalf', r => r.kind === 'umbra-withdraw' && r.fn === 'withdrawTokenOnBehalf'],
    ['Umbra withdrawToken (stealth address pays)', r => r.kind === 'umbra-withdraw' && r.fn === 'withdrawToken'],
    ['ERC-5564 announce (direct)', r => r.kind === 'erc5564-announce' && r.via === 'announcer'],
    ['ERC-5564 announce inside another call', r => r.kind === 'erc5564-announce' && r.via === 'contract'],
  ];
  return table(['Call', 'Transactions', 'Payments per tx', 'Execution gas per payment', 'Calldata bytes (non-zero)', 'Event data bytes per payment', 'Logs per tx'],
    ['l', 'r', 'r', 'r', 'r', 'r', 'r'],
    groups.flatMap(([label, f]) => {
      const xs = all.filter(f);
      if (xs.length === 0) return [];
      return [[label, String(xs.length), fixed(med(xs.map(r => r.payments)), 0), fixed(med(xs.map(r => (r.gasUsed - (r.l1Gas ?? 0)) / r.payments)), 0),
        `${fixed(med(xs.map(r => r.calldata)), 0)} (${fixed(med(xs.map(r => r.calldataNonzero)), 0)})`, fixed(med(xs.map(r => r.eventData / r.payments)), 0), fixed(med(xs.map(r => r.logs)), 0)]];
    }));
}

/** One token payment end to end, as users pay it, and the part of Umbra's price that is not gas. */
export function roundTripTable() {
  return table(['Chain', 'Umbra: send + toll + relayer fee', 'ERC-5564: send + funded spend', 'Umbra toll + relayer margin over gas', 'One-call ETH send minus two-transaction ERC-5564 send'], ['l', 'r', 'r', 'r', 'r'],
    runs().map(run => {
      const p = pricer(run);
      const send = med(pick(run, 'umbra-send', r => r.asset === 'token').map(r => p.per(r).fee));
      const relayed = pick(run, 'umbra-withdraw', r => r.relayed === true);
      const fees = relayed.flatMap(r => (r.sponsorFee && STABLE.test(r.sponsorFee.symbol) ? [r.sponsorFee.amount] : []));
      const margin = med(relayed.flatMap(r => (r.sponsorFee && STABLE.test(r.sponsorFee.symbol) ? [r.sponsorFee.amount - p.per(r).fee] : [])));
      const erc = med(pick(run, 'erc5564-announce', r => r.asset !== 'eth').map(r => p.ercSend(r).fee));
      const spend = p.plain('erc20Transfer').fee + p.plain('ethTransfer').fee;
      // ETH: Umbra's sendEth against a direct announce plus a separate ETH transfer (announce rows of any asset, priced as ETH).
      const two = pick(run, 'erc5564-announce', r => r.via === 'announcer').map(r => p.ercSend({ ...r, asset: 'eth' }).gas);
      const one = pick(run, 'umbra-send', r => r.fn === 'sendEth').map(r => p.per(r).gas);
      return [LABEL[run.chain]!, usd(send + p.toll + med(fees)), Number.isNaN(erc) ? '-' : usd(erc + spend), usd(p.toll + margin),
        two.length && one.length ? `${med(one) - med(two) > 0 ? '+' : ''}${fixed(med(one) - med(two), 0)} gas` : '-'];
    }));
}

export function facts() {
  const p = prices();
  const lines = [`- Prices: Chainlink ETH ${usd(p.eth)}, POL ${usd(p.pol)} on ${p.measuredAt.slice(0, 10)}. Cells give median gas per payment, its fee at today's gas price, and the transactions behind it.`];
  for (const run of runs()) {
    const span = (kind: Row['kind']) => { const t = run.rows.filter(r => r.kind === kind).map(r => r.time); return t.length ? `${day(Math.min(...t))} to ${day(Math.max(...t))}` : 'none'; };
    const w = run.rows.filter(r => r.kind === 'umbra-withdraw');
    const relayed = w.filter(r => r.relayed).length;
    const symbols = [...new Set(w.flatMap(r => (r.sponsorFee ? [r.sponsorFee.symbol] : [])))].join(', ');
    lines.push(`- ${LABEL[run.chain]}: Umbra sends ${span('umbra-send')}, withdrawals ${span('umbra-withdraw')} (${relayed} of ${w.length} relayed; fee tokens ${symbols || 'none'}), ERC-5564 announcements ${span('erc5564-announce')}; toll ${fixed(Number(run.toll) / 1e18, 6)} ${run.chain === 'polygon' ? 'POL' : 'ETH'}${run.archiveEdge ? `; Umbra logs only back to block ${fixed(run.archiveEdge, 0)}, where keyless publicnode's archive ends (Pocket's quota ran out first)` : ''}.`);
  }
  return lines.join('\n');
}

if (import.meta.main) console.log([costTable(), shapeTable(), roundTripTable(), facts()].join('\n\n'));
