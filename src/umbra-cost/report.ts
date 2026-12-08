// Tables for docs/umbra-cost.md, from data/umbra-cost/*.json and the plain-transfer gas in data/stealth-gas/<chain>.json.
// Every fee is repriced at the run's gas price (median of the last 1,024 blocks) and the run day's OP-stack L1 fee for that
// calldata, so rows from different weeks compare; Chainlink ETH and POL prices from the same run.
import { existsSync, readFileSync } from 'node:fs';
import { median } from '../shared/stats.ts';
import { COST_CHAINS, STABLE, type Row } from './run.ts';

const ROOT = new URL('../../', import.meta.url).pathname;
const LABEL: Record<string, string> = { ethereum: 'Ethereum', arbitrum: 'Arbitrum One', optimism: 'OP Mainnet', polygon: 'Polygon PoS', base: 'Base' };

interface Run { chain: string; measuredAt: string; head: number; gasPriceNow: string; toll: string; archiveEdge?: number | null; rows: Row[] }
interface Transfer { measuredAt: string; gasUsed: Record<string, number>; l1: null | { unit: 'gas' | 'wei' } & Record<string, number> }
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
  return { native, gasPrice, weiUsd, per, plain, toll: weiUsd(Number(run.toll)), transferMeasuredAt: transfer.measuredAt };
}


/** Below this many transactions a cell is labelled small and kept out of the headline figures. */
export const MIN_N = 10;
type Cost = { gas: number; fee: number };
const pick = (run: Run, kind: Row['kind'], f: (r: Row) => boolean = () => true) => run.rows.filter(r => r.status && r.kind === kind && f(r));
const n = (count: number) => (count < MIN_N ? `(${count}, small)` : `(${count})`);
const add = (a: Cost, b: Cost): Cost => ({ gas: a.gas + b.gas, fee: a.fee + b.fee });
const ratio = (x: number) => `${fixed(x, x >= 10 ? 0 : 1)}x`;
const range = (xs: number[], f: (x: number) => string) => (Math.min(...xs) === Math.max(...xs) ? f(xs[0]!) : `${f(Math.min(...xs))} to ${f(Math.max(...xs))}`);
const list = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

/** Medians per chain. ERC-5564 sends are like-for-like with Umbra's: a direct announce plus the separate transfer it
 * announces. Sends a smart account or batcher made in one call are kept apart. Small: fewer than MIN_N transactions. */
export function stats(run: Run) {
  const p = pricer(run);
  const medCost = (xs: Cost[]): Cost & { n: number } => ({ gas: med(xs.map(x => x.gas)), fee: med(xs.map(x => x.fee)), n: xs.length });
  const umbraEth = medCost(pick(run, 'umbra-send', r => r.fn === 'sendEth').map(p.per));
  const umbraToken = medCost(pick(run, 'umbra-send', r => r.fn === 'sendToken').map(p.per));
  const relayedRows = pick(run, 'umbra-withdraw', r => r.relayed === true);
  const relayed = medCost(relayedRows.map(p.per));
  const feeRows = relayedRows.filter(r => r.sponsorFee && STABLE.test(r.sponsorFee.symbol));
  const relayerFee = { usd: med(feeRows.map(r => r.sponsorFee!.amount)), n: feeRows.length };
  const markup = med(feeRows.map(r => r.sponsorFee!.amount - p.per(r).fee));
  const announce = (asset: 'eth' | 'token') => medCost(pick(run, 'erc5564-announce', r => r.via === 'announcer' && (asset === 'eth' ? r.asset === 'eth' : r.asset !== 'eth')).map(p.per));
  const oneCall = (asset: 'eth' | 'token') => medCost(pick(run, 'erc5564-announce', r => r.via === 'contract' && (asset === 'eth' ? r.asset === 'eth' : r.asset !== 'eth')).map(p.per));
  const oneCallEth = oneCall('eth'), oneCallToken = oneCall('token'), announceEth = announce('eth'), announceToken = announce('token');
  const ethT = p.plain('ethTransfer'), tokenT = p.plain('erc20Transfer');
  const ercEth = { ...add(announceEth, ethT), n: announceEth.n }, ercToken = { ...add(announceToken, tokenT), n: announceToken.n };
  const fundedSpend = add(ethT, tokenT);
  const umbraTrip = { usd: umbraToken.fee + p.toll + relayerFee.usd, n: Math.min(umbraToken.n, relayerFee.n) };
  const ercTrip = { usd: ercToken.fee + fundedSpend.fee, n: ercToken.n };
  const tokenGas = { umbra: umbraToken.gas + relayed.gas, erc: ercToken.gas + fundedSpend.gas, n: Math.min(umbraToken.n, relayed.n, ercToken.n) };
  return { run, p, umbraEth, umbraToken, relayed, relayerFee, markup, oneCallEth, oneCallToken, ercEth, ercToken, fundedSpend, umbraTrip, ercTrip, tokenGas,
    ethGap: { gas: umbraEth.gas - ercEth.gas, n: Math.min(umbraEth.n, ercEth.n) } };
}
const all = () => runs().map(stats);
const ok = (count: number) => count >= MIN_N;
const cost = (c: Cost & { n: number }) => (c.n === 0 ? '-' : `${fixed(c.gas, 0)}, ${usd(c.fee)} ${n(c.n)}`);

/** Main table: one payment's cost per route, chain by chain, at the run day's gas price. */
export function costTable() {
  return table(['Chain', 'Gas price, run day', 'Umbra send, ETH', 'Umbra send, token', 'Umbra toll', 'Umbra withdraw, relayed', 'Relayer fee charged (stablecoins)',
    'ERC-5564 announce + ETH transfer', 'ERC-5564 announce + token transfer', 'ERC-5564 ETH send in one contract call', 'ERC-5564 token send in one contract call', 'ERC-5564 token spend, funded'],
  ['l', 'r', 'r', 'r', 'r', 'r', 'r', 'r', 'r', 'r', 'r', 'r'],
  all().map(s => [LABEL[s.run.chain]!, `${fixed(s.p.gasPrice / 1e9, 4)} gwei`, cost(s.umbraEth), cost(s.umbraToken), usd(s.p.toll), cost(s.relayed),
    s.relayerFee.n ? `${usd(s.relayerFee.usd)} ${n(s.relayerFee.n)}` : '-', cost(s.ercEth), cost(s.ercToken), cost(s.oneCallEth), cost(s.oneCallToken),
    `${fixed(s.fundedSpend.gas, 0)}, ${usd(s.fundedSpend.fee)}`]));
}

/** One token payment end to end as users pay it, and the measured differences. */
export function roundTripTable() {
  return table(['Chain', 'Umbra token payment: send + toll + relayer fee', 'ERC-5564 token payment: announce + transfer + funded spend', 'Umbra toll + relayer fee less the relayer\'s gas', 'Umbra sendEth less ERC-5564 announce + ETH transfer'],
    ['l', 'r', 'r', 'r', 'r'],
    all().map(s => [LABEL[s.run.chain]!, `${usd(s.umbraTrip.usd)} ${n(s.umbraTrip.n)}`, s.ercTrip.n ? `${usd(s.ercTrip.usd)} ${n(s.ercTrip.n)}` : '-',
      s.relayerFee.n ? `${usd(s.p.toll + s.markup)} ${n(s.relayerFee.n)}` : '-', s.ethGap.n ? `${s.ethGap.gas > 0 ? '+' : ''}${fixed(s.ethGap.gas, 0)} gas ${n(s.ethGap.n)}` : '-']));
}

/** '6% to 9% less', '3% more', or a signed range when the chains disagree. */
function tokenDiff(xs: number[]) {
  const pct = (x: number) => `${fixed(Math.abs(x) * 100, 0)}%`;
  if (xs.every(x => x < 0)) return `${range(xs.map(Math.abs), x => pct(x))} less`;
  if (xs.every(x => x > 0)) return `${range(xs, pct)} more`;
  return `between ${fixed(Math.min(...xs) * 100, 0)}% and +${fixed(Math.max(...xs) * 100, 0)}% more`;
}

/** The answer paragraph: every figure from chains whose inputs all have at least MIN_N transactions. */
export function answer() {
  const ss = all();
  const eth = ss.filter(s => ok(s.ethGap.n));
  const token = ss.filter(s => ok(s.tokenGas.n));
  const trip = ss.filter(s => ok(s.umbraTrip.n) && ok(s.ercTrip.n));
  const small = ss.filter(s => !trip.includes(s)).map(s => LABEL[s.run.chain]!);
  const k = (g: number) => `${fixed(g / 1000, 1)}k`;
  return [
    `Gas does not explain the price gap. Umbra's one-call ETH send uses ${range(eth.map(s => s.ethGap.gas), k)} more gas than an ERC-5564 announce plus a separate ETH transfer (${list(eth.map(s => LABEL[s.run.chain]!))}),`,
    `because a contract that sends ETH to an empty address pays the 25,000 new-account charge and a top-level transfer does not.`,
    `For a token payment and its spend, Umbra (send, then a relayed withdrawal) uses ${tokenDiff(token.map(s => s.tokenGas.umbra / s.tokenGas.erc - 1))} gas than ERC-5564 (announce, transfer, then a funded spend) on ${list(token.map(s => LABEL[s.run.chain]!))}.`,
    `What users pay differs more than gas: ${list(trip.map(s => `${LABEL[s.run.chain]} ${usd(s.umbraTrip.usd)} through Umbra against ${usd(s.ercTrip.usd)} for ERC-5564 (${ratio(s.umbraTrip.usd / s.ercTrip.usd)})`))}, at the run day's gas price.`,
    `The difference is Umbra's toll and its relayer's fee, not gas. ${list(small)} lack enough ERC-5564 or Umbra transactions to compare.`,
    `What Umbra offers that ERC-5564 lacks is the in-protocol relayer: the recipient withdraws tokens without holding ETH and without a funding transfer that links the stealth address.`,
  ].join(' ');
}

/** Why: shape of each call, pooled over chains. Gas without Arbitrum's L1 component. */
export function shapeTable() {
  return table(['Call', 'Transactions', 'Payments per tx', 'Execution gas per payment', 'Calldata bytes (non-zero)', 'Event data bytes per payment', 'Logs per tx'],
    ['l', 'r', 'r', 'r', 'r', 'r', 'r'],
    shapes().map(g => [g.label, String(g.n), fixed(g.payments, 0), fixed(g.gas, 0), `${fixed(g.calldata, 0)} (${fixed(g.nonzero, 0)})`, fixed(g.event, 0), fixed(g.logs, 0)]));
}
function shapes() {
  const rows = runs().flatMap(run => run.rows.filter(r => r.status));
  const groups: [string, string, (r: Row) => boolean][] = [
    ['sendEth', 'Umbra sendEth', r => r.kind === 'umbra-send' && r.fn === 'sendEth'],
    ['sendToken', 'Umbra sendToken', r => r.kind === 'umbra-send' && r.fn === 'sendToken'],
    ['sendOther', 'Umbra send via another contract', r => r.kind === 'umbra-send' && r.via === 'contract'],
    ['onBehalf', 'Umbra withdrawTokenOnBehalf', r => r.kind === 'umbra-withdraw' && r.fn === 'withdrawTokenOnBehalf'],
    ['withdraw', 'Umbra withdrawToken (stealth address pays)', r => r.kind === 'umbra-withdraw' && r.fn === 'withdrawToken'],
    ['announce', 'ERC-5564 announce (direct)', r => r.kind === 'erc5564-announce' && r.via === 'announcer'],
    ['oneCall', 'ERC-5564 announce inside another call', r => r.kind === 'erc5564-announce' && r.via === 'contract'],
  ];
  return groups.flatMap(([key, label, f]) => {
    const xs = rows.filter(f);
    return xs.length === 0 ? [] : [{ key, label, n: xs.length, payments: med(xs.map(r => r.payments)), gas: med(xs.map(r => (r.gasUsed - (r.l1Gas ?? 0)) / r.payments)),
      calldata: med(xs.map(r => r.calldata)), nonzero: med(xs.map(r => r.calldataNonzero)), event: med(xs.map(r => r.eventData / r.payments)), logs: med(xs.map(r => r.logs)) }];
  });
}

/** Why, as bullets with generated figures. */
export function why() {
  const g = Object.fromEntries(shapes().map(x => [x.key, x]));
  const ss = all();
  const withdrawals = runs().flatMap(r => r.rows.filter(x => x.kind === 'umbra-withdraw'));
  const op = runs().filter(r => r.chain === 'optimism' || r.chain === 'base');
  const l1 = op.flatMap(r => { const p = pricer(r); return r.rows.filter(x => x.l1FeeNow).map(x => p.weiUsd(Number(x.l1FeeNow))); });
  // Event bytes cost 8 gas each; calldata 16 per non-zero byte and 4 per zero byte.
  const a = g.announce!, u = g.sendEth!;
  const eventGas = (a.event - u.event) * 8, callGas = (a.nonzero - u.nonzero) * 16 + ((a.calldata - a.nonzero) - (u.calldata - u.nonzero)) * 4;
  const direct = ss.filter(s => ok(s.oneCallToken.n) && ok(s.ercToken.n));
  const escrow = ss.filter(s => ok(s.umbraToken.n) && ok(s.ercToken.n));
  const sp = (run: Run, kind: Row['kind']) => { const t = run.rows.filter(r => r.kind === kind).map(r => r.time); return `${day(Math.min(...t)).slice(0, 7)} to ${day(Math.max(...t)).slice(0, 7)}`; };
  const relayer = ss.filter(s => ok(s.relayerFee.n));
  return [
    `- One call against two. \`sendEth\` moves ETH from inside a contract, so it pays 9,000 for the value transfer and 25,000 for creating the account, where a second transaction costs 21,000. With tokens, one call saves the second transaction's 21,000 base, but \`sendToken\` spends it on escrow: \`transferFrom\` into Umbra, then a fresh \`tokenPayments\` slot (about 22,100). The withdrawal clears the slot and moves the tokens again.`,
    `- Token sends in one call, gas per payment against a direct announce plus a token transfer. ERC-5564 through a smart account or batcher: ${list(direct.map(s => `${LABEL[s.run.chain]} ${fixed(s.oneCallToken.gas, 0)} against ${fixed(s.ercToken.gas, 0)}`))}. Umbra's \`sendToken\`: ${list(escrow.map(s => `${LABEL[s.run.chain]} ${fixed(s.umbraToken.gas, 0)} against ${fixed(s.ercToken.gas, 0)}`))}.`,
    `- Event and calldata size. Umbra's \`Announcement\` carries ${fixed(u.event, 0)} bytes of data (amount, \`pkx\`, ciphertext) in three topics. A direct ERC-5564 announcement carries a median ${fixed(a.event, 0)}: ABI offsets and lengths, a 33-byte ephemeral key, and metadata that repeats the token and amount the transfer already shows. The extra log bytes cost about ${fixed(eventGas, 0)} gas and the extra calldata about ${fixed(callGas, 0)}.`,
    `- Toll and relayer. Umbra takes the toll from the send's \`msg.value\`. Its relayer submits \`withdrawTokenOnBehalf\` and keeps \`sponsorFee\` in the token. ${withdrawals.filter(x => x.relayed).length} of the ${withdrawals.length} sampled withdrawals were relayed. Relayer fee against the gas it paid, the fee as charged and the gas repriced at the run day's gas price: ${list(relayer.map(s => `${LABEL[s.run.chain]} ${usd(s.relayerFee.usd)} against ${usd(s.relayed.fee)} at ${fixed(s.p.gasPrice / 1e9, 4)} gwei (${ratio(s.relayerFee.usd / s.relayed.fee)}; withdrawals ${sp(s.run, 'umbra-withdraw')})`))}.`,
    `- L1 data fees. On OP Mainnet and Base each transaction's L1 data fee at the run day's blob price is a median ${usd(med(l1))}, at most ${usd(Math.max(...l1))} over ${l1.length} transactions. A two-transaction ERC-5564 send pays it twice, which does not change the ranking.`,
  ].join('\n');
}

export function facts() {
  const p = prices();
  const transferDate = pricer(runs()[0]!).transferMeasuredAt.slice(0, 10);
  const lines = [`- Prices: Chainlink ETH ${usd(p.eth)}, POL ${usd(p.pol)} on ${p.measuredAt.slice(0, 10)}. Cells give median gas per payment, its fee at the run day's gas price, and the transactions behind it; "small" marks fewer than ${MIN_N}, kept out of the answer above.`,
    `- Plain ETH and ERC-20 transfer gas, and on OP Mainnet and Base their L1 data fee, come from [stealth-gas](stealth-gas.md), measured ${transferDate}. Arbitrum gas includes its L1 component at the time each transaction ran.`];
  for (const run of runs()) {
    const span = (kind: Row['kind']) => { const t = run.rows.filter(r => r.kind === kind).map(r => r.time); return t.length ? `${day(Math.min(...t))} to ${day(Math.max(...t))}` : 'none'; };
    const w = run.rows.filter(r => r.kind === 'umbra-withdraw');
    const relayed = w.filter(r => r.relayed).length;
    const symbols = [...new Set(w.flatMap(r => (r.sponsorFee ? [r.sponsorFee.symbol] : [])))].join(', ');
    const erc = run.rows.filter(r => r.kind === 'erc5564-announce').length;
    lines.push(`- ${LABEL[run.chain]}: Umbra sends ${span('umbra-send')}, withdrawals ${span('umbra-withdraw')} (${relayed} of ${w.length} relayed; fee tokens ${symbols || 'none'}), ${erc} ERC-5564 announcement transactions ${span('erc5564-announce')}${erc < 60 ? ', every one on the chain' : ''}; ${run.toll === '0' ? 'no toll' : `toll ${fixed(Number(run.toll) / 1e18, 6)} ${run.chain === 'polygon' ? 'POL' : 'ETH'}`}${run.archiveEdge ? `; Umbra logs only back to block ${fixed(run.archiveEdge, 0)}, where the keyless log archive used ends` : ''}.`);
  }
  return lines.join('\n');
}

if (import.meta.main) console.log([answer(), costTable(), roundTripTable(), shapeTable(), why(), facts()].join('\n\n'));
