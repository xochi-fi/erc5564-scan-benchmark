import { describe, expect, test } from 'bun:test';
import { parseCsv } from '../src/figures/data.ts';
import { renderTables } from '../src/figures/tables.ts';
import { FIGURES } from '../src/figures/figures.ts';
import { readdirSync, readFileSync } from 'node:fs';
import { HOSTS, hostName } from '../src/device-bench/recorded.ts';

describe('figures and tables', () => {
  test('parseCsv handles quoted fields, commas and doubled quotes', () => {
    expect(parseCsv('a,b,c\n"x, y","say ""hi""",3\n')).toEqual([{ a: 'x, y', b: 'say "hi"', c: '3' }]);
  });

  test('every table renders from recorded data', () => {
    const files = renderTables();
    expect([...files.keys()].sort()).toEqual(
      ['README.md', 'docs/browser-discovery.md', 'docs/chain-volume.md', 'docs/device-bench.md', 'docs/feed-format.md', 'docs/freshness.md', 'docs/omission-cause.md', 'docs/paged-discovery.md', 'docs/real-announcements.md', 'docs/rpc-recovery.md', 'docs/scan-cost.md', 'docs/seed-recovery.md', 'docs/sender-lookup.md', 'docs/shared-feed.md', 'docs/spam-cost.md', 'docs/stealth-gas.md']);
  });

  test('every figure is a standalone SVG with light and dark styles', () => {
    for (const render of Object.values(FIGURES)) {
      const svg = render();
      expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
      expect(svg).toContain('prefers-color-scheme: dark');
      expect(svg).not.toContain('NaN');
    }
  });

  test('scan-vs-volume names its tick rows and the largest real history', () => {
    const svg = FIGURES['scan-vs-volume.svg']!();
    for (const label of ['Real chains, total announcements to date', 'ERC-5564 Announcer', 'Umbra contract', 'Umbra on Polygon PoS']) {
      expect(svg).toContain(label);
    }
    expect(FIGURES['scan-budget.svg']!()).toContain('Real chains, average announcements per day to date');
  });

  test('scan figures draw the reference machines only: two pinned hosts and the iPhone in a browser', () => {
    for (const name of ['scan-vs-volume.svg', 'scan-budget.svg']) {
      const svg = FIGURES[name]!();
      for (const label of ['i7-13700K SDK 0.50 ms', 'Cortex-A76 SDK 1.75 ms', 'iPhone 17 Pro SDK 0.54 ms', 'iPhone 17 Pro WASM 87 µs', 'in-browser run, DuckDuckGo, on the i7-13700K line', 'clip-path=']) expect(svg).toContain(label);
      for (const absent of ['Firefox', '<polygon']) expect(svg).not.toContain(absent);
    }
    for (const row of ['>i7-13700K: 52 s SDK, 0.87 s native ×4<', '>Cortex-A76: 3.0 min SDK, 5 s native ×4<', '>iPhone 17 Pro: 56 s SDK, 9 s WASM<']) expect(FIGURES['scan-vs-volume.svg']!()).toContain(row);
    expect(HOSTS.filter(h => h.reference).map(h => h.short)).toEqual(['i7-13700K', 'Cortex-A76', 'iPhone 17 Pro']);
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
