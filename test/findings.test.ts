import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  backfillCost, engineHeadlines, feedComparison, freshness, readJson, recoveryReference, recoveryRun, seedCensus, seedRecovery, seedRescan,
  senderLookup, spamCost, stealthFeeWindow, stealthSpends, REMOTE_HOSTS,
} from '../src/figures/data.ts';
import { JS_ENGINE, phoneRun } from '../src/figures/tables.ts';

// Each README finding against the loader values it states: a hand edit or a data change that leaves the sentence stale fails here.
const readme = readFileSync('README.md', 'utf8');
const block = readme.slice(readme.indexOf('<!-- generated:findings -->'), readme.indexOf('<!-- /generated:findings -->'));
const finding = (n: number) => block.split('\n').find(l => l.startsWith(`${n}. `))?.slice(`${n}. `.length) ?? '';
const n0 = (v: number) => Math.round(v).toLocaleString('en-US');
const day = (iso: string) => iso.slice(0, 10);

describe('README findings', () => {
  test('there are eight, each with a date', () => {
    for (let i = 1; i <= 8; i++) expect(finding(i)).toMatch(/20\d\d-\d\d-\d\d/);
  });

  test('1 scan cost: each rate with its machine, runtime and engine, read from data', () => {
    const [i7, a76] = engineHeadlines(), phone = phoneRun(), f = finding(1);
    for (const s of [`${(i7!.sdk * 1e3).toFixed(2)} ms on i7-13700K, Bun (JavaScriptCore)`, `${(a76!.sdk * 1e3).toFixed(2)} ms on Cortex-A76, Bun (JavaScriptCore)`,
      `${phone.sdk.toFixed(2)} ms on ${phone.name}, ${phone.browser} (${JS_ENGINE[phone.browser]})`,
      `i7-13700K Bun ${(i7!.sdk / i7!.wasm).toFixed(1)}× WASM, ${(i7!.sdk / i7!.native).toFixed(1)}× native`,
      `Cortex-A76 Bun ${(a76!.sdk / a76!.wasm).toFixed(1)}× WASM, ${(a76!.sdk / a76!.native).toFixed(1)}× native`,
      `${(phone.sdk / phone.wasm).toFixed(1)}× WASM`, '@noble/secp256k1', 'n=2 per host at 100k']) expect(f).toContain(s);
    expect(f).not.toMatch(/6–15×| only/);
  });

  test('2 Base backfill: requests and summed request time first, paced wall time labelled', () => {
    const b = backfillCost('base'), f = finding(2);
    expect(f).toStartWith(`${n0(b.requests)} requests and ${Math.round(b.requestMs / 60_000)} min of summed request time`);
    for (const s of [day(b.measuredAt), `${n0(b.probeRequests)}-request probe`, `Paced wall time ${Math.round(b.wallMs / 60_000)} min`, `${Math.round(100 * b.idleShare)}% of it idle`]) expect(f).toContain(s);
  });

  test('3 Daybreak: count, windows and runs', () => {
    const { expected, windows } = recoveryReference(), run = recoveryRun('live-daybreak-single', 'single');
    expect(finding(3)).toStartWith(`${run.observed} of ${expected}:`);
    expect(finding(3)).toContain(`${windows} replayed 1,000-block windows`);
  });

  test('4 feed against RPC: a replay of selected windows, each arm with its n and date', () => {
    const { feed, rpc } = feedComparison(REMOTE_HOSTS[0]!), f = finding(4);
    expect(f).toStartWith(`${(feed.ms / 1000).toFixed(2)} s vs ${(rpc.ms / 1000).toFixed(1)} s to replay ${recoveryReference().windows} selected`);
    for (const s of [`n=${feed.n}, ${day(feed.startedAt)}`, `n=${rpc.n}, ${day(rpc.startedAt)}`, 'one feed on two hosts', `${seedRecovery().reduce((n, c) => n + c.feed.requests, 0)} GETs`, 'one after another']) expect(f).toContain(s);
    expect(f).not.toContain('cold rescan');
    expect(feed.n).toBe(9);
    expect(rpc.n).toBe(3);
  });

  test('5 spam: the dearest chain and its fee date', () => {
    const dearest = [...spamCost().chains].sort((a, b) => (b.usdPerAnnouncement ?? 0) - (a.usdPerAnnouncement ?? 0))[0]!;
    expect(finding(5)).toStartWith(`$${n0(1e6 * dearest.usdPerAnnouncement!)} a day`);
    expect(finding(5)).toContain(day(dearest.measuredAt));
  });

  test('6 sender lookup: answers and answering endpoints as denominators', () => {
    const { endpoints, recorded } = senderLookup(), sum = (k: 'correct' | 'error' | 'wrong' | 'empty') => endpoints.reduce((n, e) => n + e[k], 0);
    expect(sum('wrong') + sum('empty')).toBe(0);
    for (const s of [`${n0(sum('correct'))} answers`, `${endpoints.filter(e => e.error < e.calls).length} of ${endpoints.length} keyless endpoints`, `${n0(sum('error'))} calls errored`, day(recorded.measuredAt)]) expect(finding(6)).toContain(s);
  });

  test('7 stealth gas: fee date and range, and linkage under both rule sets with payer clusters', () => {
    const w = stealthFeeWindow(), g = (wei: number) => (wei / 1e9).toFixed(3), f = finding(7);
    expect(w.usd).toBeLessThan(0.02);
    for (const s of [day(w.measuredAt), `${g(w.medianWei)} gwei`, `above ${g(w.capWei)} gwei`, `${g(w.minWei)}–${g(w.maxWei)} gwei`]) expect(f).toContain(s);
    const spends = stealthSpends().filter(r => r.kind === 'erc5564' && r.route !== 'unspent');
    const payers = new Set(spends.map(r => r.payer));
    expect(f).toContain(`${spends.filter(r => r.link).length} of ${spends.length} spends`);
    expect(f).toContain(`${spends.filter(r => r.study).length} under the 2023 study's two heuristics`);
    expect(f).toContain(`${payers.size} payers`);
  });

  test('8 seed recovery: mainnets apart from Sepolia, coverage, and the rescan by requests', () => {
    const done = seedCensus().filter(r => r.chain !== 'sepolia' && r.complete), base = seedCensus().find(r => r.chain === 'base')!, r = seedRescan(), f = finding(8);
    expect(f).toContain(`${done.reduce((n, c) => n + c.hit, 0)} of ${done.reduce((n, c) => n + c.of, 0)} addresses on ${done.length} fully scanned mainnets`);
    expect(f).toContain(`Base ${base.hit} of ${base.of} in ${(100 * base.covered).toFixed(2)}% of its history`);
    expect(f).toContain(`${n0(r.requests)} requests, about ${(r.requestMs / 3_600_000).toFixed(1)} h of request time (${(r.wallMs / 3_600_000).toFixed(1)} h paced)`);
    expect(f).not.toContain('Sepolia');
  });

  test('decision line: the tail polls and announcements it saw', () => {
    const polls = freshness().reduce((n, c) => n + c.tailPolls, 0);
    expect(freshness().reduce((n, c) => n + c.tailLogs, 0)).toBe(0);
    expect(readme).toContain(`tested state model, not a live client; its tail saw no real announcements in ${n0(polls)} live polls`);
  });

  test('the Base rescan request time comes from a timed sample of the same request', () => {
    const sample = readJson('data/seed-recovery/base-latency.json');
    expect(sample.failures).toBe(0);
    expect(sample.requests).toBe(2 * sample.windows);
    expect(seedRescan().requestMs).toBeCloseTo(seedRescan().requests * sample.meanMs, 0);
  });
});
