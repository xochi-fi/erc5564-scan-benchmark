import { describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import {
  backfillCost, blockSeconds, CHAIN_LABELS, feedVsRpc, freshness, publishLag, recoveryReference, recoveryRequestTime, recoveryRun, runtimeHeadlines, runtimeEngines, scanEngines, benchResults, seedCensus,
  seedBase, seedRecovery, seedRescan, senderLookup, spamCost, stealthFeeWindow, stealthSpends, COMPARE_FILES,
} from '../src/figures/data.ts';
import { cycleEnds, days, jsEngine, kilo, loadNote, payerCount, phoneRun, renderTables } from '../src/figures/tables.ts';
import { usageHeads } from '../src/stealth-gas/usage-heads.ts';
import { readSamples } from '../src/shared-feed/remote-format.ts';
import { summarize, verify } from '../src/shared-feed/compare.ts';
import { hostByLabel } from '../src/device-bench/recorded.ts';

// Each README finding against the loader values it states, and each new loader against the raw files it reads.
const readme = readFileSync('README.md', 'utf8');
const block = readme.slice(readme.indexOf('<!-- generated:findings -->'), readme.indexOf('<!-- /generated:findings -->'));
const finding = (n: number) => block.split('\n').find(l => l.startsWith(`${n}. `))?.slice(`${n}. `.length) ?? '';
const n0 = (v: number) => Math.round(v).toLocaleString('en-US');
const raw = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const jsonl = (path: string) => readFileSync(path, 'utf8').trim().split('\n').map(l => JSON.parse(l));

// Rendered once per file: each render reads every recorded file (~0.5 s).
const rendered = renderTables();

describe('README findings', () => {
  // Words of the claim, not counting the trailing page link.
  const words = (f: string) => f.replace(/\s*\(\[[^\]]+\]\([^)]+\)\)\.?$/, '').split(/\s+/).length;
  const page = (f: string) => rendered.get(/\]\((docs\/[^)#]+)/.exec(f)![1]!) ?? readFileSync(/\]\((docs\/[^)#]+)/.exec(f)![1]!, 'utf8');

  test('ten short findings, each linking to a page that carries a date', () => {
    for (let i = 1; i <= 10; i++) {
      const f = finding(i);
      expect(words(f)).toBeLessThanOrEqual(22);
      expect(f).toMatch(/\]\(docs\/[a-z-]+\.md(#[a-z-]+)?\)\)\.$/);
      expect(f).not.toMatch(/20\d\d-\d\d-\d\d|n=\d/);
      expect(page(f)).toMatch(/20\d\d-\d\d-\d\d/);
    }
    expect(block.split(/\s+/).filter(w => !w.includes('](')).length).toBeLessThanOrEqual(190);
    for (const file of rendered.values()) for (const g of file.match(/<!-- generated:(\S+) -->[\s\S]*?<!-- \/generated:\1 -->/g) ?? []) expect(g).not.toMatch(/NaN|undefined|Infinity/);
  });

  test('1 scan cost: every rate with its engine; runtime, date and runs on the scan-cost page, against the raw samples', () => {
    const f = finding(1), phone = phoneRun(), scan = rendered.get('docs/scan-cost.md')!;
    for (const h of runtimeHeadlines()) {
      if (h.runtime === 'Bun') expect(f).toContain(`${(h.sdk * 1e3).toFixed(2)} ms (${hostByLabel(h.host)!.short}`);
      else expect(f).not.toContain(`${(h.sdk * 1e3).toFixed(2)} ms`);
      const dirs = h.runtime === 'Bun' ? [`data/scan-cost/engines/${h.host}/sdk-crypto-noble`]
        : readdirSync(`data/scan-cost/runtimes/${h.host}`).map(run => `data/scan-cost/runtimes/${h.host}/${run}/engines`)
          .filter(d => raw(`${d}/run.json`).environment.runtime.startsWith('node 26.13.1'));
      const samples = dirs.flatMap(d => jsonl(`${d}/samples.jsonl`)).filter(x => x.engine === 'sdk' && (h.runtime === 'Bun' || x.viewTag));
      const byCell = Map.groupBy(samples, x => `${x.count}/${x.matchEvery}`);
      const rates = [...byCell.values()].map(g => g.map(x => x.scanMs / x.count).sort((a, b) => a - b)[Math.floor(g.length / 2)]!);
      expect(h.sdkRuns).toBe(samples.length);
      const mid = rates.sort((a, b) => a - b), m = mid.length % 2 ? mid[(mid.length - 1) / 2]! : (mid[mid.length / 2 - 1]! + mid[mid.length / 2]!) / 2;
      expect(h.sdk * 1e3).toBeCloseTo(m, 6);
      expect(scan).toContain(h.days[0]!);
    }
    expect(f).toContain(`${phone.sdk.toFixed(2)} ms (${phone.name})`);
    expect(f).toContain(`all ${jsEngine(phone.browser, phone.os)}`);
    expect(scan).toContain(`n=${phone.sdkRuns} at ${kilo(phone.sdkCount)}, ${phone.day}`);
    const longest = readdirSync('data/device-bench').filter(x => x.includes('iphone-17-pro') && x.includes('-sdk-')).map(x => raw(`data/device-bench/${x}`))
      .flatMap(r => r.runs ?? [r]).filter((r: any) => r.engine === 'sdk').sort((a: any, b: any) => b.count - a.count)[0];
    expect(phone.sdk).toBe(longest.msPerAnnouncement);
    expect(() => jsEngine('Samsung Internet', 'Android')).toThrow();
    expect(jsEngine('Chrome', 'iOS 26')).toBe('JavaScriptCore');
  });

  test('2 Base backfill: requests and request time from the retrieval file', () => {
    const r = raw('data/chain-volume/canonical/retrieve-base-parallel.json').result;
    expect(finding(2)).toStartWith(`${n0(r.requests)} requests and ${Math.round(r.fetchMs / 60_000)} min of request time`);
    // Cost only: the rows the run missed are on the chain-volume page, not in the finding.
    expect(finding(2)).toBe('16,296 requests and 48 min of request time to backfill Base over keyless RPC ([chain volume](docs/chain-volume.md)).');
  });

  test('3 Daybreak: count and recovery; the page carries runs and date', () => {
    const { expected } = recoveryReference(), f = finding(3);
    expect(f).toContain(`returned ${recoveryRun('live-daybreak-single', 'single').observed} of ${expected}`);
    expect(f).toContain(`a cross-check found all ${recoveryRun('live-daybreak-cross', 'cross').observed}`);
    expect(rendered.get('docs/rpc-recovery.md')!).toContain(`One run per strategy, ${recoveryRequestTime('live-daybreak-single', 'single').startedAt.slice(0, 10)}`);
  });

  // Raw reading of the compare samples, with its own completeness rule: no stop, every page's digest equals the reference,
  // and on one host no request outlasted the 500 ms pacing.
  const rawRounds = (file: string, arm: string) => {
    const ref = new Map<number, string>();
    for (const s of Object.values(readSamples(readFileSync(COMPARE_FILES.all, 'utf8')).samples) as any[])
      if (s.arm === 'rpc' && !s.stop && s.differing?.length === 0) for (const p of s.pages) ref.set(p.index, p.digest);
    return (Object.values(readSamples(readFileSync(file, 'utf8')).samples) as any[]).filter(s => s.arm === arm && !s.stop && s.pages.length === ref.size
      && s.pages.every((p: any) => ref.get(p.index) === p.digest) && (arm !== 'full')
      && !((s.endpoints?.length ?? 0) === 1 && s.requests.some((q: any) => q[7] >= 500 || q.fetchMs >= 500)));
  };
  const med = (xs: number[]) => { const v = [...xs].sort((a, b) => a - b); return (v[(v.length - 1) >> 1]! + v[v.length >> 1]!) / 2; };
  const reqMs = (s: any) => s.requests.reduce((n: number, q: any) => n + q.fetchMs, 0);

  test('4 feed against RPC: sequential request time with both feed modes, and both feeds at once as wall time, against the raw samples', () => {
    const f = finding(4);
    const session = existsSync(COMPARE_FILES.modes) ? COMPARE_FILES.modes : COMPARE_FILES['same-basis'];
    const feed = rawRounds(session, 'feed-seq').map(reqMs).sort((a, b) => a - b), rpc = med(rawRounds(session, 'rpc').map(reqMs));
    const gaps = feed.slice(1).map((x, i) => x / feed[i]!), cut = gaps.indexOf(Math.max(...gaps)) + 1;
    const feedText = gaps[cut - 1]! > 3 ? `${(med(feed.slice(0, cut)) / 1000).toFixed(1)}–${(med(feed.slice(cut)) / 1000).toFixed(1)} s` : `${(med(feed) / 1000).toFixed(1)} s`;
    const atOnce = med(rawRounds(COMPARE_FILES.all, 'feed').map(s => s.elapsedMs));
    expect(f).toStartWith(`${recoveryReference().windows} Base windows, sequential: feed ${feedText}, RPC ${(rpc / 1000).toFixed(1)} s request time; both feeds at once: ${(atOnce / 1000).toFixed(2)} s wall`);
    for (const [name, file] of Object.entries(COMPARE_FILES)) {
      if (!existsSync(file)) continue;
      const d = feedVsRpc(name as keyof typeof COMPARE_FILES);
      for (const [arm, a] of Object.entries(d.arms)) if (arm !== 'full') expect([name, arm, a.n]).toEqual([name, arm, rawRounds(file, arm).length]);
    }
    // A multi-provider arm against the raw samples: the cross-check's median summed request time.
    expect(feedVsRpc('all').arms['rpc-cross']!.requestMs[0]).toBeCloseTo(med(rawRounds(COMPARE_FILES.all, 'rpc-cross').map(reqMs)), 0);
  });

  test('the page states each split arm\'s two modes and the median-range legend', () => {
    const page = rendered.get('docs/shared-feed.md')!;
    expect(page).toContain('Median [min–max] over complete rounds.');
    const b = rawRounds(COMPARE_FILES['same-basis'], 'feed-seq').map(reqMs).sort((x, y) => x - y);
    const fast = b.filter(x => x < 1000), slow = b.filter(x => x >= 1000);
    expect(page).toContain(`B one feed host: ${fast.length} of ${b.length} rounds ${(fast[0]! / 1000).toFixed(2)}–${(fast.at(-1)! / 1000).toFixed(2)} s, ${slow.length} ${(slow[0]! / 1000).toFixed(1)}–${(slow.at(-1)! / 1000).toFixed(1)} s`);
  });

  test('compare samples verify offline; missing host load renders as not recorded; lifetime CPU is named', async () => {
    for (const file of Object.values(COMPARE_FILES)) if (existsSync(file)) expect(await verify(readFileSync(file, 'utf8'))).toEqual([]);
    const text = readFileSync(COMPARE_FILES['same-basis'], 'utf8').trim().split('\n').map(l => { const o = JSON.parse(l); delete o.hostLoad; return JSON.stringify(o); }).join('\n');
    expect(loadNote(summarize(text, 48))).toBe('host load not recorded');
    expect(loadNote(feedVsRpc('same-basis'))).toContain('lifetime (ps pcpu)');
    // A one-host round with a request longer than the pacing is not counted, and is listed with that reason.
    const slow = readFileSync(COMPARE_FILES['same-basis'], 'utf8').trim().split('\n').map((l, i) => {
      if (i === 0) return l;
      const o = JSON.parse(l); if (o.label === 'rpc-1') o.requests[3][7] = 900; return JSON.stringify(o);
    }).join('\n');
    const rpc = summarize(slow, 48).arms.rpc!;
    expect(rpc.n).toBe(8);
    expect(rpc.incomplete).toEqual([{ label: 'rpc-1', stop: 'a request took over 500 ms', observed: 48, differing: [] }]);
  });

  test('the format search cut cold page bytes by the share the page states', () => {
    const log = readFileSync('data/shared-feed/autoresearch/feed-bytes.jsonl', 'utf8').trim().split('\n').map(l => JSON.parse(l));
    const base = log.find((r: any) => r.status === 'baseline').metric, best = Math.min(...log.filter((r: any) => r.status === 'keep').map((r: any) => r.metric));
    expect(readFileSync('docs/shared-feed.md', 'utf8')).toContain(`${(100 * (1 - best / base)).toFixed(1)}%`);
  });

  test('the two remote feeds are byte-identical trees', () => {
    const files = (d: string) => readdirSync(d, { recursive: true }).map(String).sort();
    const [a, b] = ['data/shared-feed/static/tenderly', 'data/shared-feed/static/sentio'];
    expect(files(a)).toEqual(files(b));
    for (const f of files(a)) if (f.endsWith('.json')) expect(readFileSync(`${a}/${f}`, 'utf8')).toBe(readFileSync(`${b}/${f}`, 'utf8'));
  });

  test('5 spam: the dearest priced chain', () => {
    const priced = spamCost().chains.filter(c => c.usdPerAnnouncement !== null);
    const dearest = [...priced].sort((a, b) => b.usdPerAnnouncement! - a.usdPerAnnouncement!)[0]!;
    expect(finding(5)).toStartWith(`$${n0(1e6 * dearest.usdPerAnnouncement!)} a day`);
  });

  test('6 sender lookup: wrong answers and answering endpoints from the raw CSV', () => {
    const rows = readFileSync('data/sender-lookup/endpoints.csv', 'utf8').trim().split('\n').slice(1).map(l => l.split(','));
    const col = (i: number) => rows.reduce((n, r) => n + Number(r[i]), 0);
    // chain,host,calls,correct,empty,wrong,error
    expect(finding(6)).toStartWith(`${col(4) + col(5)} wrong answers in ${n0(col(3))} ERC-6538 lookups from ${rows.filter(r => Number(r[6]) < Number(r[2])).length} keyless endpoints`);
    expect(rendered.get('docs/sender-lookup.md')!).toContain(`Lookups on ${senderLookup().recorded.measuredAt.slice(0, 10)}`);
  });

  test('7 stealth gas: the simulated extra over a transfer, and linkage; fee window and sample date on the page', () => {
    const w = stealthFeeWindow(), f = finding(7);
    expect(f).toContain(w.usd < 0.02 ? 'adds under two cents over a token transfer' : `$${w.usd.toFixed(4)}`);
    const spends = stealthSpends().filter(r => r.kind === 'erc5564' && r.route !== 'unspent');
    expect(f).toContain(`${spends.filter(r => r.link).length} of ${spends.length} spends link to a known address`);
    const p = rendered.get('docs/stealth-gas.md')!;
    expect(p).toContain(`Ethereum on ${w.measuredAt.slice(0, 10)}`);
    expect(p).toContain(`spends (to ${days(...Object.values(raw('data/stealth-gas/heads-usage.json') as Record<string, { time: string }>).map(h => h.time))})`);
  });

  test('heads-usage dates the heads the usage rows record', () => {
    const heads = raw('data/stealth-gas/heads-usage.json') as Record<string, { head: number }>;
    expect(Object.fromEntries(Object.entries(heads).map(([k, v]) => [k, v.head]))).toEqual(usageHeads());
  });

  test('8 seed recovery: published feeds and the oldest-address rescan', () => {
    const f = finding(8);
    expect(f).toContain(`reads both feeds in ${seedRecovery().reduce((n, c) => n + c.feed.requests, 0)} GETs`);
    expect(f).toContain(`${n0(raw('data/seed-recovery/base-scan.json').scan.requests)} requests for the oldest Base address`);
    expect(rendered.get('docs/seed-recovery.md')!).toContain(`Base rescan of the oldest scheme-1 address, ${seedBase().measuredAt.slice(0, 10)}`);
  });

  test('9 name lookup: replay and five-chain batched cost of the names with no entry, from the raw CSV', () => {
    const rows = readFileSync('data/name-lookup/lookup.csv', 'utf8').trim().split('\n').slice(1).map(l => l.split(','));
    const cost = (mode: string) => {
      const r = rows.filter(x => x[0] === 'sdk-endpoints' && x[1] === 'example' && x[3] === mode);
      expect(r.length).toBe(3);
      expect(new Set(r.map(x => `${x[10]}/${x[11]}`)).size).toBe(1);
      return { requests: r[0]![10], roundTrips: r[0]![11] };
    };
    const replay = cost('sdk'), five = cost('batched-5');
    expect(finding(9)).toBe(`Replayed SDK lookup of a name with no entry: ${replay.requests} requests in ${replay.roundTrips} round trips; its five chains batched: ${five.requests} in ${five.roundTrips} ([name lookup](docs/name-lookup.md)).`);
    expect(rendered.get('docs/name-lookup.md')!).toContain(raw('data/name-lookup/lookup.json').measuredAt.slice(0, 10));
  });

  test('10 live week: pooled mainnet p50 from the daily summary', () => {
    const [head, ...rows] = readFileSync('data/freshness/live-week.csv', 'utf8').trim().split('\n').map(l => l.split(','));
    const row = rows.find(r => r[0] === 'week' && r[1] === 'mainnets')!;
    expect(finding(10)).toBe(`The feeds' agreed block trailed mainnet heads by a median ${(Number(row[head!.indexOf('behind_s_p50')]) / 3600).toFixed(1)} h over a live week ([freshness](docs/freshness.md#live-week)).`);
  });

  test('decision line: the feed ran hours behind; figures and dates on the freshness page', () => {
    const d = raw('data/freshness/publish-lag.json'), t = d.commits.map((c: any) => Date.parse(c.at) / 1000);
    const main = Object.keys(d.chains).filter(k => k !== 'sepolia');
    const cycles = main.flatMap(k => d.chains[k].published.slice(0, -1).map((p: any, i: number) => t[i + 1] - p.finalizedTime));
    expect(Math.max(...cycleEnds())).toBe(Math.max(...cycles));
    expect(readme).toContain(`The published feed ran ${Math.max(...cycles) >= 3600 ? 'hours' : 'minutes'} behind head`);
    const week = readFileSync('data/freshness/live-week.csv', 'utf8').trim().split('\n').map(l => l.split(','));
    const m = week[0]!.indexOf('misses');
    const misses = week.filter(r => r[0] === 'week' && Object.keys(CHAIN_LABELS).includes(r[1]!)).reduce((n, r) => n + Number(r[m]), 0);
    expect(readme).toContain(misses ? `disagreed with the feed on ${misses} announcements` : 'saw every announcement the feed later listed');
    expect(rendered.get('docs/freshness.md')!).toContain(`just before the next commit`);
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
    expect([sample.to, sample.span, sample.host]).toEqual([scan.to, scan.span, raw('data/seed-recovery/base-scan.json').host]);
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
    // Raw: the committed aggregate's groups, one row per counted spend.
    const rows = (raw('data/stealth-gas/usage-summary.json').groups as any[]).flatMap(g => Array(g.count).fill(g)).map(g => ({ ...g, payer: g.payer === null ? null : `p${g.payer}` }));
    const spent = (kind: string) => rows.filter(r => r.kind === kind && r.route !== 'unspent');
    expect(payerCount(spent('umbra'))).toBeNull();
    expect(payerCount(spent('erc5564'))).toBe(new Set(spent('erc5564').map(r => r.payer).filter(Boolean)).size);
    expect(rendered.get('docs/stealth-gas.md')!).not.toMatch(/Umbra [^;|]*payer|\(1 payers\)/);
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
    const rows = (raw('data/stealth-gas/usage-summary.json').groups as any[]).flatMap(g => Array(g.count).fill(g)).filter(r => r.kind === 'erc5564' && r.route !== 'unspent');
    const relayed = rows.filter(r => r.route === 'relayed'), onBase = relayed.filter(r => r.chain === 'base');
    const page = rendered.get('docs/stealth-gas.md')!;
    expect(page).toContain(`Of ${relayed.length} relayed spends, ${onBase.length} are on Base and the payer submitted ${onBase.filter(r => r.payerSubmitted).length} of those`);
    const payers = new Set(rows.map(r => r.payer));
    const linkedPayers = new Set(stealthSpends().filter(r => r.kind === 'erc5564' && r.route !== 'unspent' && r.link).map(r => r.payer));
    expect(page).toContain(`come from ${payers.size} payers`);
    expect(page).toContain(`${linkedPayers.size} payers have a linked spend under our rules`);
  });

  test('freshness publishing line: worst Base reading and the requests it computes to', () => {
    const d = raw('data/freshness/publish-lag.json');
    const worst = Math.max(...d.snapshots.flatMap((s: any) => ['raw', 'jsdelivr'].map(h => s.chains.base[h].blocksBehind)));
    const page = rendered.get('docs/freshness.md')!;
    expect(page).toContain(`${n0(worst)} blocks behind`);
    expect(page).toContain(`${Math.ceil(worst / 1000)} tail requests at a 1,000-block cap or ${Math.ceil(worst / 50_000)} at this page's 50,000`);
  });

  test('scan-engines runs line counts samples per engine', () => {
    const page = rendered.get('docs/scan-cost.md')!;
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

describe('the Base rescan publishes its cost, not the address', () => {
  test('no address, hash, block-and-log-index identity, start block or per-address holdings', () => {
    for (const file of ['data/seed-recovery/base-scan.json', 'data/seed-recovery/base-latency.json']) {
      const text = readFileSync(file, 'utf8'), d = JSON.parse(text);
      expect(text).not.toMatch(/0x[0-9a-fA-F]{40}/);
      expect(text).not.toMatch(/0x[0-9a-fA-F]{64}/);
      const keys = JSON.stringify(d, (k, v) => v).match(/"[a-zA-Z]+":/g)!.map(k => k.slice(1, -2));
      for (const banned of ['target', 'block', 'logIndex', 'from', 'blocks', 'transfers', 'lastTransferBlock', 'tokensHeldNow', 'targetHoldings', 'scannedTokensListed', 'heldTokensListed'])
        expect([file, keys.includes(banned)]).toEqual([file, false]);
    }
    expect(JSON.stringify(raw('data/seed-recovery/base-scan.json').scan)).not.toContain('16819551');
  });
});


test('every recorded runtime and browser maps to a JavaScript engine', () => {
  const names = [...scanEngines().map(r => r.runtime), ...runtimeEngines().map(r => r.runtime),
    ...benchResults().map(r => [String(r.browser).replace(/\s*\d[\d.]*.*$/, ''), String(r.os ?? '')] as const)];
  for (const n of names) expect(() => typeof n === 'string' ? jsEngine(n) : jsEngine(n[0], n[1])).not.toThrow();
});

test('every recorded runtime run passed its controls: Bun crypto before and after within 5% of each host\'s control rate', () => {
  for (const host of readdirSync('data/scan-cost/runtimes')) for (const run of readdirSync(`data/scan-cost/runtimes/${host}`)) {
    const rates = ['control-before', 'control-after'].map(p => jsonl(`data/scan-cost/runtimes/${host}/${run}/${p}/samples.jsonl`)[0]).map(x => x.scanMs / x.count);
    const target = host === 'bazzite' ? 0.48 : 1.76;
    for (const r of rates) expect([host, run, Math.abs(r / target - 1) <= 0.05]).toEqual([host, run, true]);
  }
});
