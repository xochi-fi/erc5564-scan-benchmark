import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import {
  backfillCost, blockSeconds, feedComparison, freshness, publishLag, recoveryReference, recoveryRequestTime, recoveryRun, runtimeHeadlines, seedCensus,
  seedRecovery, seedRescan, senderLookup, spamCost, stealthFeeWindow, stealthSpends, REMOTE_HOSTS,
} from '../src/figures/data.ts';
import { cycleEnds, days, jsEngine, kilo, payerCount, phoneRun, renderTables } from '../src/figures/tables.ts';
import { usageHeads } from '../src/stealth-gas/usage-heads.ts';
import { hostByLabel } from '../src/device-bench/recorded.ts';

// Each README finding against the loader values it states, and each new loader against the raw files it reads.
const readme = readFileSync('README.md', 'utf8');
const block = readme.slice(readme.indexOf('<!-- generated:findings -->'), readme.indexOf('<!-- /generated:findings -->'));
const finding = (n: number) => block.split('\n').find(l => l.startsWith(`${n}. `))?.slice(`${n}. `.length) ?? '';
const n0 = (v: number) => Math.round(v).toLocaleString('en-US');
const raw = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const jsonl = (path: string) => readFileSync(path, 'utf8').trim().split('\n').map(l => JSON.parse(l));

describe('README findings', () => {
  test('eight one-sentence findings of about 25 words, each dated, nothing unrendered', () => {
    for (let i = 1; i <= 8; i++) {
      expect(finding(i)).toMatch(/20\d\d-\d\d-\d\d/);
      expect(finding(i).split(/\s+/).length).toBeLessThanOrEqual(35);
    }
    for (const file of renderTables().values()) for (const g of file.match(/<!-- generated:(\S+) -->[\s\S]*?<!-- \/generated:\1 -->/g) ?? []) expect(g).not.toMatch(/NaN|undefined|Infinity/);
  });

  test('1 scan cost: every runtime row and the phone, with engine, date and runs, against the raw samples', () => {
    const f = finding(1), phone = phoneRun();
    for (const h of runtimeHeadlines()) {
      expect(f).toContain(`${(h.sdk * 1e3).toFixed(2)} ms (${hostByLabel(h.host)!.short}, ${h.runtime}`);
      expect(f).toContain(h.days[0]!);
      expect(f).toContain(`n=${h.sdkRuns} at ${h.sdkCounts.map(kilo).join('/')}`);
      // Raw: the median of the SDK samples' ms per announcement.
      const rates = jsonl(`data/scan-cost/engines/${h.host}/sdk-crypto-noble/samples.jsonl`).filter(x => x.engine === 'sdk').map(x => x.scanMs / x.count);
      expect(h.sdkRuns).toBe(rates.length);
      expect(h.sdk * 1e3).toBeCloseTo(rates.sort((a, b) => a - b).reduce((a, b) => a + b, 0) / rates.length, 6);
    }
    expect(f).toContain(`${phone.sdk.toFixed(2)} ms (${phone.name}, ${phone.browser}`);
    expect(f).toContain(`phone n=${phone.sdkRuns} at ${kilo(phone.sdkCount)}`);
    const phoneFile = readdirSync('data/device-bench').filter(x => x.includes('iphone-17-pro') && x.includes('-sdk-'));
    const longest = phoneFile.map(x => raw(`data/device-bench/${x}`)).flatMap(r => r.runs ?? [r]).filter((r: any) => r.engine === 'sdk').sort((a: any, b: any) => b.count - a.count)[0];
    expect(phone.sdk).toBe(longest.msPerAnnouncement);
    expect(f).toContain(jsEngine(phone.browser, phone.os));
    expect(() => jsEngine('Samsung Internet', 'Android')).toThrow();
    expect(jsEngine('Chrome', 'iOS 26')).toBe('JavaScriptCore');
  });

  test('2 Base backfill: requests and summed request time first, paced wall time and workers in the bracket', () => {
    const b = backfillCost('base'), f = finding(2);
    expect(f).toStartWith(`${n0(b.requests)} requests and ${Math.round(b.requestMs / 60_000)} min of summed request time`);
    expect(f).toContain(`${Math.round(b.wallMs / 60_000)} min paced over ${b.workers} workers`);
    expect(f).toContain(b.measuredAt.slice(0, 10));
  });

  test('3 Daybreak: count, windows, recovery and date', () => {
    const { expected, windows, pageBlocks } = recoveryReference(), f = finding(3);
    expect(f).toContain(`returned ${recoveryRun('live-daybreak-single', 'single').observed} of ${expected}`);
    expect(f).toContain(`${windows} replayed ${n0(pageBlocks)}-block windows`);
    expect(f).toContain(`a cross-check found ${recoveryRun('live-daybreak-cross', 'cross').observed}`);
    expect(f).toContain(recoveryRequestTime('live-daybreak-single', 'single').startedAt.slice(0, 10));
  });

  test('4 feed against RPC: a replay of selected windows, each arm with its n and day, against the raw summaries', () => {
    const { feed, rpc } = feedComparison(REMOTE_HOSTS[0]!), f = finding(4);
    expect(feed.ms).toBe(raw('data/shared-feed/remote/bazzite/summary.json').summaries['remote-concurrent-cold'].elapsedMs[0]);
    const ev = raw('data/shared-feed/evidence.json').samples;
    const busy = [1, 2, 3].map(r => { const x = ev[`rpc-cold-${r}`]; return x.requests.reduce((n: number, q: any) => n + q.fetchMs, 0) + x.scanMs + x.verificationMs; }).sort((a, b) => a - b)[1]!;
    expect(rpc.ms).toBeCloseTo(busy, 6);
    expect(f).toStartWith(`${(feed.ms / 1000).toFixed(2)} s wall for two byte-identical feeds on two hosts vs ${(rpc.ms / 1000).toFixed(1)} s of RPC request, scan and verify time, pacing subtracted, replaying ${recoveryReference().windows} selected Base windows`);
    expect(f).toContain(`feed n=${feed.n}, ${feed.startedAt.slice(0, 10)}; RPC n=${rpc.n}, ${rpc.startedAt.slice(0, 10)}`);
    expect(feed.hosts.length).toBe(2);
  });

  test('the two remote feeds are byte-identical trees', () => {
    const files = (d: string) => readdirSync(d, { recursive: true }).map(String).sort();
    const [a, b] = ['data/shared-feed/static/tenderly', 'data/shared-feed/static/sentio'];
    expect(files(a)).toEqual(files(b));
    for (const f of files(a)) if (f.endsWith('.json')) expect(readFileSync(`${a}/${f}`, 'utf8')).toBe(readFileSync(`${b}/${f}`, 'utf8'));
  });

  test('5 spam: the dearest of the priced chains', () => {
    const priced = spamCost().chains.filter(c => c.usdPerAnnouncement !== null);
    const dearest = [...priced].sort((a, b) => b.usdPerAnnouncement! - a.usdPerAnnouncement!)[0]!;
    expect(finding(5)).toStartWith(`$${n0(1e6 * dearest.usdPerAnnouncement!)} a day`);
    expect(finding(5)).toContain(`dearest of ${priced.length} priced mainnets`);
    expect(finding(5)).toContain(new Date(raw(`data/spam-cost/${dearest.chain}.json`).head.timestamp * 1000).toISOString().slice(0, 10));
  });

  test('6 sender lookup: wrong and wrongly empty interpolated, answering endpoints as denominator', () => {
    const { endpoints, recorded } = senderLookup(), sum = (k: 'correct' | 'error' | 'wrong' | 'empty') => endpoints.reduce((n, e) => n + e[k], 0);
    const rows = readFileSync('data/sender-lookup/endpoints.csv', 'utf8').trim().split('\n').slice(1).map(l => l.split(','));
    expect(rows.reduce((n, r) => n + Number(r[3]), 0)).toBe(sum('correct'));
    for (const s of [`${sum('wrong') + sum('empty')} wrong or wrongly empty among ${n0(sum('correct'))}`, `${endpoints.filter(e => e.error < e.calls).length} of ${endpoints.length} keyless endpoints`, `${n0(sum('error'))} calls errored`, recorded.measuredAt.slice(0, 10)]) expect(finding(6)).toContain(s);
  });

  test('7 stealth gas: simulated extra over a transfer at the window median, and linkage by both rule sets', () => {
    const w = stealthFeeWindow(), f = finding(7);
    expect(f).toContain(w.usd < 0.02 ? 'adds under two cents over a token transfer' : `$${w.usd.toFixed(4)}`);
    expect(f).toContain(`median fee to ${new Date(raw('data/spam-cost/ethereum.json').head.timestamp * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`);
    const spends = stealthSpends().filter(r => r.kind === 'erc5564' && r.route !== 'unspent');
    expect(f).toContain(`of ${spends.length} spends to ${days(...Object.values(raw('data/stealth-gas/heads-usage.json') as Record<string, { time: string }>).map(h => h.time))}, ${spends.filter(r => r.link).length} link by our rules, ${spends.filter(r => r.study).length} by the study's`);
  });

  test('heads-usage dates the heads the usage rows record', () => {
    const heads = raw('data/stealth-gas/heads-usage.json') as Record<string, { head: number }>;
    expect(Object.fromEntries(Object.entries(heads).map(([k, v]) => [k, v.head]))).toEqual(usageHeads());
  });

  test('8 seed recovery: published feeds, mainnets apart from Sepolia, the rescan by requests', () => {
    const done = seedCensus().filter(r => r.chain !== 'sepolia' && r.complete), f = finding(8);
    expect(f).toContain(`${seedRecovery().reduce((n, c) => n + c.feed.requests, 0)} GETs read both published feeds of ${seedRecovery().length} chains`);
    expect(f).toContain(`${done.reduce((n, c) => n + c.hit, 0)} of ${done.reduce((n, c) => n + c.of, 0)} addresses on ${done.length} fully scanned mainnets`);
    expect(f).toContain(`a Base log rescan of the oldest address took ${n0(seedRescan().requests)} requests`);
    expect(f).not.toContain('Sepolia');
  });

  test('decision line: the worst lag over branch cycles and both hosts, from the raw file', () => {
    const d = raw('data/freshness/publish-lag.json'), t = d.commits.map((c: any) => Date.parse(c.at) / 1000);
    const main = Object.keys(d.chains).filter(k => k !== 'sepolia');
    const cycles = main.flatMap(k => d.chains[k].published.slice(0, -1).map((p: any, i: number) => t[i + 1] - p.finalizedTime));
    const snaps = d.snapshots.flatMap((s: any) => main.flatMap(k => ['raw', 'jsdelivr'].map(h => s.chains[k][h].secondsBehind)));
    expect(readme).toContain(`ran up to ${(Math.max(...cycles, ...snaps) / 3600).toFixed(1)} h behind`);
    expect(readme).toContain('the hybrid client for that gap is not yet live');
    expect(Math.max(...cycleEnds())).toBe(Math.max(...cycles));
  });
});

describe('new loaders against raw data', () => {
  test('backfillCost: requests, request time and idle share from the retrieval file', () => {
    const r = raw('data/chain-volume/canonical/retrieve-base-parallel.json').result, b = backfillCost('base');
    expect([b.requests, b.requestMs, b.wallMs]).toEqual([r.requests, r.fetchMs, r.totalMs]);
  });

  test('recoveryRequestTime: summed resource timings', () => {
    const r = raw('data/rpc-recovery/live-healthy-single-single.json');
    expect(recoveryRequestTime('live-healthy-single', 'single').requestMs).toBeCloseTo(r.resourceTimings.reduce((n: number, t: any) => n + t.duration, 0), 6);
  });

  test('seedRescan: the timed sample covers the rescan range, span and host', () => {
    const sample = raw('data/seed-recovery/base-latency.json'), scan = raw('data/seed-recovery/base-scan.json').scan;
    expect([sample.from, sample.to, sample.span, sample.host]).toEqual([scan.from, scan.to, scan.span, 'base.gateway.tenderly.co']);
    expect(sample.failures).toBe(0);
    expect(sample.requests).toBe(2 * sample.windows);
    expect(seedRescan().requestMs).toBeCloseTo(scan.requests * sample.meanMs, 0);
    expect(seedRescan().pacingShare).toBeCloseTo(scan.requests * 275 / (scan.minutes * 60_000), 6);
  });

  test('seedCensus: per-chain counts and coverage', () => {
    for (const c of seedCensus()) {
      const t = raw(`data/seed-recovery/${c.chain}.json`).assets.transfers;
      expect(c.hit).toBe(t.addressesWithUnannounced);
      expect(c.covered).toBeCloseTo((t.coveredTo - t.from + 1) / (t.to - t.from + 1), 9);
    }
    expect(seedCensus().find(c => c.chain === 'base')!.complete).toBe(false);
  });

  test('publishLag: gaps from commit times, staleness from block times, a stuck chain flagged', () => {
    const d = raw('data/freshness/publish-lag.json'), lag = publishLag();
    const t = d.commits.map((c: any) => Date.parse(c.at) / 1000);
    expect(lag.gaps).toEqual(t.slice(1).map((x: number, i: number) => x - t[i]));
    const base = lag.chains.find(c => c.chain === 'base')!;
    expect(base.beforeNext[0]).toBe(t[1] - d.chains.base.published[0].finalizedTime);
    for (const c of lag.chains) c.stuck.forEach((s, i) => {
      const low = (k: number) => Math.min(...d.chains[c.chain].published[k].finalized.filter((n: number | null) => n !== null));
      expect(s).toBe(i > 0 && low(i) === low(i - 1));
    });
  });

  test('stealthFeeWindow: the dearest option recomputed from gas, fee and price', () => {
    const gas = raw('data/stealth-gas/ethereum.json').gasUsed, w = stealthFeeWindow();
    const price = w.medianWei / 1e18 * w.ethUsd;
    expect(w.usd).toBeCloseTo((gas.aaCircleFirstUse * 1.1 - gas.erc20Transfer) * price, 8);
    expect(w.fullUsd).toBeCloseTo(gas.aaCircleFirstUse * 1.1 * price, 8);
  });

  test('payer counts: only recorded payers, never for Umbra', () => {
    const rows = readdirSync('data/stealth-gas').filter(f => f.startsWith('usage-')).flatMap(f => jsonl(`data/stealth-gas/${f}`));
    const spent = (kind: string) => rows.filter(r => r.kind === kind && r.route !== 'unspent');
    expect(payerCount(spent('umbra'))).toBeNull();
    expect(payerCount(spent('erc5564'))).toBe(new Set(spent('erc5564').map(r => r.payer).filter(Boolean)).size);
    expect(renderTables().get('docs/stealth-gas.md')!).not.toMatch(/Umbra [^;|]*payer|\(1 payers\)/);
  });

  test('freshness tail polls from the samples', () => {
    for (const c of freshness()) {
      const d = raw(`data/freshness/${c.chain}.json`);
      expect(c.tailPolls).toBe(d.samples.filter((s: any) => s.tail.length).length);
    }
  });
});

describe('generated fact lines against raw data', () => {
  test('stealth-gas payer and relay facts', () => {
    const rows = readdirSync('data/stealth-gas').filter(f => f.startsWith('usage-')).flatMap(f => jsonl(`data/stealth-gas/${f}`)).filter(r => r.kind === 'erc5564' && r.route !== 'unspent');
    const relayed = rows.filter(r => r.route === 'relayed'), onBase = relayed.filter(r => r.chain === 'base');
    const page = renderTables().get('docs/stealth-gas.md')!;
    expect(page).toContain(`Of ${relayed.length} relayed spends, ${onBase.length} are on Base and the payer submitted ${onBase.filter(r => r.spendFrom === r.payer).length} of those`);
    const payers = new Set(rows.map(r => r.payer));
    const linkedPayers = new Set(stealthSpends().filter(r => r.kind === 'erc5564' && r.route !== 'unspent' && r.link).map(r => r.payer));
    expect(page).toContain(`come from ${payers.size} payers`);
    expect(page).toContain(`${linkedPayers.size} payers have a linked spend under our rules`);
  });

  test('freshness publishing line: worst Base reading and the requests it computes to', () => {
    const d = raw('data/freshness/publish-lag.json');
    const worst = Math.max(...d.snapshots.flatMap((s: any) => ['raw', 'jsdelivr'].map(h => s.chains.base[h].blocksBehind)));
    const page = renderTables().get('docs/freshness.md')!;
    expect(page).toContain(`${n0(worst)} blocks behind`);
    expect(page).toContain(`${Math.ceil(worst / 1000)} tail requests at a 1,000-block cap or ${Math.ceil(worst / 50_000)} at this page's 50,000`);
  });

  test('scan-engines runs line counts samples per engine', () => {
    const page = renderTables().get('docs/scan-cost.md')!;
    const sdk = jsonl('data/scan-cost/engines/bazzite/sdk-crypto-noble/samples.jsonl').filter(x => x.engine === 'sdk');
    const zero = sdk.filter(x => x.matchEvery === 0).length, sparse = sdk.length - zero;
    expect(page).toMatch(new RegExp(`SDK[^;]* ${zero} zero and ${sparse} sparse at 100k`));
  });

  test('block time comes from recorded headers', () => {
    const d = raw('data/freshness/base.json').samples.filter((s: any) => s.latest.block);
    const [a, b] = [d[0].latest.block, d.at(-1).latest.block];
    expect(blockSeconds('base')).toBeCloseTo((b.timestamp - a.timestamp) / (b.number - a.number), 9);
    expect(blockSeconds('base')).toBeLessThan(1);
  });
});

