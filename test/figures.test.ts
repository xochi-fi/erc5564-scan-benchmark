import { describe, expect, test } from 'bun:test';
import { CHAIN_LABELS, benchLines, benchResults, chainCount, chainLatest, feedAgreed, parseCsv, refreshSnapshots } from '../src/figures/data.ts';
import { renderTables } from '../src/figures/tables.ts';
import { FIGURES, pagedBreakdown, scanBudget, scanVsVolume } from '../src/figures/figures.ts';
import { readdirSync, readFileSync } from 'node:fs';
import { HOSTS, hostName } from '../src/device-bench/recorded.ts';

describe('figures and tables', () => {
  test('parseCsv handles quoted fields, commas and doubled quotes', () => {
    expect(parseCsv('a,b,c\n"x, y","say ""hi""",3\n')).toEqual([{ a: 'x, y', b: 'say "hi"', c: '3' }]);
  });

  test('every table renders from recorded data', () => {
    const files = renderTables();
    expect([...files.keys()].sort()).toEqual(
      ['README.md', 'docs/browser-discovery.md', 'docs/chain-volume.md', 'docs/device-bench.md', 'docs/feed-format.md', 'docs/freshness.md', 'docs/js-engines.md', 'docs/name-lookup.md', 'docs/omission-cause.md', 'docs/paged-discovery.md', 'docs/real-announcements.md', 'docs/rpc-recovery.md', 'docs/scan-cost.md', 'docs/scheme3.md', 'docs/seed-recovery.md', 'docs/sender-lookup.md', 'docs/shared-feed.md', 'docs/spam-cost.md', 'docs/stealth-gas.md', 'docs/umbra-cost.md']);
  });

  test('every figure is a standalone SVG with light and dark styles', () => {
    for (const render of Object.values(FIGURES)) {
      const svg = render();
      expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
      expect(svg).toContain('prefers-color-scheme: dark');
      expect(svg).not.toContain('NaN');
    }
  });

  test('scan-vs-volume dates its tick rows', () => {
    const svg = FIGURES['scan-vs-volume.svg']!();
    for (const label of ['Real chains, total announcements', 'ERC-5564 Announcer, agreed by two provider sets as of 20', 'Umbra contract, one keyless pass each, not cross-checked (lower bounds), as of 2026-11-26', 'Umbra on Polygon PoS']) {
      expect(svg).toContain(label);
    }
    // The refresh state follows the newest snapshot, not an older one.
    const newest = refreshSnapshots().at(-1)!;
    for (const [chain, entry] of Object.entries(newest.chains)) if (entry.status === 'agreed') expect(chainLatest(chain).throughBlock).toBe(entry.toBlock!);
  });

  test('each chain tick takes the larger of the refresh and feed counts, never the smaller', () => {
    const feed = feedAgreed();
    const svg = FIGURES['scan-vs-volume.svg']!();
    for (const chain of Object.keys(CHAIN_LABELS)) {
      const c = chainCount(chain, feed);
      expect(c.count).toBe(Math.max(chainLatest(chain).count, feed.counts.get(chain) ?? 0));
      expect(svg).toContain(`>${CHAIN_LABELS[chain]} ${c.count.toLocaleString('en-US')}<`);
    }
    // Either source can be the larger one.
    const base = chainLatest('base').count;
    expect(chainCount('base', { at: '2099-01-01T00:00:00Z', counts: new Map([['base', base + 5]]), since: new Map() })).toMatchObject({ count: base + 5, source: 'feed' });
    expect(chainCount('base', { at: '2099-01-01T00:00:00Z', counts: new Map([['base', base - 5]]), since: new Map() })).toMatchObject({ count: base, source: 'refresh' });
    // A feed count is dated by when its agreed block last increased, when verify.json says so.
    expect(chainCount('base', { at: '2099-01-01T00:00:00Z', counts: new Map([['base', base + 5]]), since: new Map([['base', '2026-11-20T00:00:00Z']]) }).at).toBe('2026-11-20T00:00:00Z');
    const budget = FIGURES['scan-budget.svg']!();
    for (const label of ['Real chains, average announcements per day', 'ERC-5564 Announcer, first announcement to 20']) expect(budget).toContain(label);
  });

  test('scan figures draw every device bench run in two panels, coloured by machine', () => {
    for (const name of ['scan-vs-volume.svg', 'scan-budget.svg']) {
      const svg = FIGURES[name]!();
      for (const label of ['ScopeLift SDK as shipped', 'Fastest engine measured', 'clip-path=',
        '>i7-13700K Bun 0.48 ms<', '>Cortex-A76 Bun 1.75 ms<', '>iPhone 17 Pro DuckDuckGo 0.54 ms<', '>iPhone 17 Pro DuckDuckGo 87 µs<',
        '>i7-13700K Firefox 1.20 ms<', '>i7-13700K Firefox 0.11 ms<', '>overlaps i7-13700K Bun<']) expect(svg).toContain(label);
      for (const b of benchLines()) expect(svg).toContain(` ${b.browser} `);
      // The Firefox run on the i7-13700K takes the host's colour.
      expect(svg).toMatch(/class="s1" stroke-width="[\d.]+" stroke-dasharray="2 3"/);
      expect(svg).not.toContain('<polygon');
    }
    // The Umbra-on-Polygon readout lists every drawn run, SDK / fastest.
    for (const row of ['>i7-13700K Bun: 50 s / 0.87 s<', '>Cortex-A76 Bun: 3.0 min / 5 s<', '>iPhone 17 Pro DuckDuckGo: 56 s / 9 s<', '>i7-13700K Firefox: 2.1 min / 12 s<']) expect(FIGURES['scan-vs-volume.svg']!()).toContain(row);
    expect(FIGURES['scan-budget.svg']!()).toContain('DoS-PerfOMR recipient');
    expect(HOSTS.filter(h => h.reference).map(h => h.short)).toEqual(['i7-13700K', 'Cortex-A76', 'iPhone 17 Pro']);
  });

  test('past eight lines a panel keeps every run, thin, and labels hosts, references and the extremes', () => {
    const run = (device: string, browser: string, sdk: number) => ({ device, browser, jit: 'on', startedAt: device, runs: [
      { engine: 'sdk', count: 4000, msPerAnnouncement: sdk, scanMs: 4000 * sdk }, { engine: 'wasm', count: 4000, msPerAnnouncement: sdk / 10, scanMs: 400 * sdk }] });
    const extra = [['Pixel 9', 3], ['Galaxy S24', 2.5], ['ThinkPad X1', 0.9], ['Steam Deck', 2.2], ['Mac mini M4', 0.3], ['Moto G', 6]] as const;
    const bench = benchLines([...benchResults(), ...extra.map(([d, ms]) => run(d, 'Chrome 140.0', ms))]);
    for (const svg of [scanVsVolume(bench), scanBudget(bench)]) {
      expect(svg).toContain('>11 runs, 7 labelled<');
      for (const label of ['>Mac mini M4 Chrome 0.30 ms<', '>Moto G Chrome 6.00 ms<', '>i7-13700K Firefox 1.20 ms<', '>iPhone 17 Pro DuckDuckGo 0.54 ms<']) expect(svg).toContain(label);
      for (const absent of ['>Pixel 9 Chrome 3.00 ms<', '>Galaxy S24 Chrome 2.50 ms<', '>ThinkPad X1 Chrome 0.90 ms<']) expect(svg).not.toContain(absent);
      // Every run is still drawn, thin; new machines take the next palette slots, which the style then defines.
      expect(svg.match(/stroke-width="1.2"/g)!.length).toBeGreaterThanOrEqual(16);
      for (const cls of ['s4', 's8']) expect(svg).toContain(`.${cls} {`);
    }
    // The Umbra readout still lists every drawn run, labelled or not.
    for (const [device] of extra) expect(scanVsVolume(bench)).toContain(`>${device} Chrome: `);
  });

  test('paged-breakdown: hosts measured, batched with the sequential total outlined; device runs modelled and marked', () => {
    const svg = FIGURES['paged-breakdown.svg']!();
    for (const label of ['Where a cold rescan spends its time', 'Verify, batched', 'total with sequential verify', 'i7-13700K (Bazzite), Bun', 'Cortex-A76 (Turing RK1), Bun',
      'scan measured in browser; network and verify modelled', '>iPhone 17 Pro DuckDuckGo<', '>i7-13700K Firefox<']) expect(svg).toContain(label);
    expect(svg.match(/ s sequential</g)!.length).toBe(1);
    expect(svg.match(/fill="none" stroke-width="1.5"><title>/g)!.length).toBe(8);
    // Modelled segments are drawn lighter and say so; the measured scan is not.
    expect(svg.match(/\(modelled\)<\/title>/g)!.length).toBe(2 * benchLines().filter(b => b.engines.sdk).length);
    // A device without a run of the harness's engine is left out, by name.
    const extra = pagedBreakdown(benchLines([...benchResults(), { device: 'Pixel 9', browser: 'Chrome 140.0', jit: 'on', runs: [{ engine: 'wasm', count: 1000, msPerAnnouncement: 0.2, scanMs: 200 }] }]));
    expect(extra).toContain('No SDK run, left out: Pixel 9 Chrome');
  });

  test('feed-bytes keeps the byte bars and drops the format search', () => {
    const svg = FIGURES['feed-bytes.svg']!();
    expect(svg).toContain('One feed, optimized');
    for (const absent of ['Format search', 'iteration', 'reverted']) expect(svg).not.toContain(absent);
  });

  test('hosts go by one name: generated from HOSTS, and hand-written prose uses the same forms', () => {
    const files = ['README.md', 'METHODS.md', 'data/README.md', ...readdirSync('docs').filter(f => f.endsWith('.md')).map(f => `docs/${f}`)];
    for (const f of files) {
      // Data labels in code and link targets stay; the OS (Bazzite 45) and board (Turing Pi RK1) are not host names.
      const prose = readFileSync(f, 'utf8').replace(/```[\s\S]*?```/g, '').replace(/`[^`]*`/g, '').replace(/\]\([^)]*\)/g, ']')
        .replace(/\(Bazzite\)|Bazzite 45|\(Turing RK1\)|Turing Pi RK1|Rockchip RK3588/g, '');
      expect([f, prose.match(/\b(Bazzite|Turing|RK3588)\b.{0,30}/gi)]).toEqual([f, null]);
    }
    expect(hostName('turing-node-3')).toBe('Cortex-A76 (Turing RK1) node 3');
    expect(hostName('bazzite', 'short')).toBe('i7-13700K');
    const methods = readFileSync('METHODS.md', 'utf8');
    for (const h of HOSTS) expect(methods).toContain(h.name);
  });
});
