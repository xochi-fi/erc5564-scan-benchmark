import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import {
  backfillCost, feedComparison, freshness, publishLag, recoveryReference, recoveryRequestTime, recoveryRun, runtimeHeadlines, seedCensus,
  seedRecovery, seedRescan, senderLookup, spamCost, stealthFeeWindow, stealthSpends, REMOTE_HOSTS,
} from '../src/figures/data.ts';
import { cycleEnds, days, jsEngine, payerCount, phoneRun, renderTables } from '../src/figures/tables.ts';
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
      expect(finding(i).split(/\s+/).length).toBeLessThanOrEqual(40);
    }
    for (const file of renderTables().values()) expect(file).not.toMatch(/NaN|undefined|Infinity/);
  });

  test('1 scan cost: every runtime row and the phone, with engine, date and runs', () => {
    const f = finding(1), phone = phoneRun();
    for (const h of runtimeHeadlines()) {
      expect(f).toContain(`${(h.sdk * 1e3).toFixed(2)} ms (${hostByLabel(h.host)!.short}, ${h.runtime}`);
      expect(f).toContain(h.days[0]!);
      expect(f).toContain(`n=${h.sdkRuns} at ${h.sdkCounts.map(c => `${c / 1000}k`).join('/')}`);
    }
    expect(f).toContain(`${phone.sdk.toFixed(2)} ms (${phone.name}, ${phone.browser}`);
    expect(f).toContain(`phone n=${phone.sdkRuns} at ${phone.sdkCount / 1000}k`);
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
    expect(f).toContain(`found ${recoveryRun('live-daybreak-cross', 'cross').observed}`);
    expect(f).toContain(recoveryRequestTime('live-daybreak-single', 'single').startedAt.slice(0, 10));
  });

  test('4 feed against RPC: wall time against derived RPC time, labelled, with host, n and dates', () => {
    const { feed, rpc } = feedComparison(REMOTE_HOSTS[0]!), f = finding(4);
    expect(f).toStartWith(`${(feed.ms / 1000).toFixed(2)} s wall for two byte-identical feeds from one commit, on two hosts, vs ${(rpc.ms / 1000).toFixed(1)} s of RPC request, scan and verify time, pacing subtracted`);
    for (const s of [hostByLabel(REMOTE_HOSTS[0]!)!.short, `n=${feed.n}, n=${rpc.n}`, days(feed.startedAt, rpc.startedAt)]) expect(f).toContain(s);
  });

  test('5 spam: the dearest of the priced chains', () => {
    const priced = spamCost().chains.filter(c => c.usdPerAnnouncement !== null);
    const dearest = [...priced].sort((a, b) => b.usdPerAnnouncement! - a.usdPerAnnouncement!)[0]!;
    expect(finding(5)).toStartWith(`$${n0(1e6 * dearest.usdPerAnnouncement!)} a day`);
    expect(finding(5)).toContain(`dearest of ${priced.length} priced mainnets`);
  });

  test('6 sender lookup: wrong and wrongly empty interpolated, answering endpoints as denominator', () => {
    const { endpoints, recorded } = senderLookup(), sum = (k: 'correct' | 'error' | 'wrong' | 'empty') => endpoints.reduce((n, e) => n + e[k], 0);
    const rows = readFileSync('data/sender-lookup/endpoints.csv', 'utf8').trim().split('\n').slice(1).map(l => l.split(','));
    expect(rows.reduce((n, r) => n + Number(r[3]), 0)).toBe(sum('correct'));
    for (const s of [`${sum('wrong') + sum('empty')} wrong or wrongly empty among ${n0(sum('correct'))}`, `${endpoints.filter(e => e.error < e.calls).length} of ${endpoints.length} keyless endpoints`, `${n0(sum('error'))} calls errored`, recorded.measuredAt.slice(0, 10)]) expect(finding(6)).toContain(s);
  });

  test('7 stealth gas: the extra over a transfer, dated, and linkage with payers and sample date', () => {
    const w = stealthFeeWindow(), f = finding(7);
    expect(f).toContain(w.usd < 0.02 ? 'adds under two cents over a plain token transfer' : `$${w.usd.toFixed(4)}`);
    const spends = stealthSpends().filter(r => r.kind === 'erc5564' && r.route !== 'unspent');
    expect(f).toContain(`${spends.filter(r => r.link).length} of ${spends.length} spends`);
    expect(f).toContain(`${payerCount(spends)} payers, to ${days(...Object.values(raw('data/stealth-gas/heads-usage.json') as Record<string, { time: string }>).map(h => h.time))}`);
  });

  test('8 seed recovery: published feeds, mainnets apart from Sepolia, the rescan by requests', () => {
    const done = seedCensus().filter(r => r.chain !== 'sepolia' && r.complete), f = finding(8);
    expect(f).toContain(`${seedRecovery().reduce((n, c) => n + c.feed.requests, 0)} GETs for ${seedRecovery().length} chains`);
    expect(f).toContain(`${done.reduce((n, c) => n + c.hit, 0)} of ${done.reduce((n, c) => n + c.of, 0)} addresses on ${done.length} fully scanned mainnets`);
    expect(f).toContain(`a Base log rescan for them is ${n0(seedRescan().requests)} requests per address`);
    expect(f).not.toContain('Sepolia');
  });

  test('decision line: the publish lag before each commit and the tail as a state model', () => {
    const ends = cycleEnds();
    expect(readme).toContain(`ran ${(Math.min(...ends) / 3600).toFixed(1)}–${(Math.max(...ends) / 3600).toFixed(1)} h behind mainnet heads before each publish`);
    expect(readme).toContain('tested state model, not a live client');
  });
});

describe('new loaders against raw data', () => {
  test('backfillCost: requests, request time and idle share from the retrieval file', () => {
    const r = raw('data/chain-volume/canonical/retrieve-base-parallel.json').result, b = backfillCost('base');
    expect([b.requests, b.requestMs, b.wallMs]).toEqual([r.requests, r.fetchMs, r.totalMs]);
    expect(b.idleShare).toBeCloseTo(1 - r.fetchMs / (4 * r.totalMs), 6);
    expect(b.probeRequests).toBe(raw('data/chain-volume/probe/base.json').endpoints.reduce((n: number, e: any) => n + e.requests, 0));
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
