import { describe, expect, test } from 'bun:test';
import { parseCsv } from '../src/figures/data.ts';
import { renderTables } from '../src/figures/tables.ts';
import { FIGURES, deviceSpread } from '../src/figures/figures.ts';

describe('figures and tables', () => {
  test('parseCsv handles quoted fields, commas and doubled quotes', () => {
    expect(parseCsv('a,b,c\n"x, y","say ""hi""",3\n')).toEqual([{ a: 'x, y', b: 'say "hi"', c: '3' }]);
  });

  test('every table renders from recorded data', () => {
    const files = renderTables();
    expect([...files.keys()].sort()).toEqual(
      ['METHODS.md', 'docs/browser-discovery.md', 'docs/chain-volume.md', 'docs/device-bench.md', 'docs/feed-format.md', 'docs/freshness.md', 'docs/omission-cause.md', 'docs/paged-discovery.md', 'docs/real-announcements.md', 'docs/rpc-recovery.md', 'docs/scan-cost.md', 'docs/shared-feed.md', 'docs/spam-cost.md']);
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

  test('scan figures draw recorded devices, labelling the fastest and slowest per engine past two', () => {
    for (const name of ['scan-vs-volume.svg', 'scan-budget.svg']) {
      const svg = FIGURES[name]!();
      for (const label of ['i7-13700K SDK 0.50 ms', 'Cortex-A76 SDK 1.75 ms', 'iPhone 17 Pro DuckDuckGo SDK 0.54 ms', 'iPhone 17 Pro DuckDuckGo WASM 87 µs', 'i7-13700K Firefox SDK 1.20 ms', '0.87 s run', 'on the i7-13700K line']) expect(svg).toContain(label);
      expect(svg).toContain('clip-path=');
    }
    for (const row of ['>iPhone 17 Pro DuckDuckGo: 56 s SDK, 9 s WASM<', '>i7-13700K Firefox: 2.1 min SDK, 12 s WASM<', '>Cortex-A76: 3.0 min SDK, 5 s native ×4<']) expect(FIGURES['scan-vs-volume.svg']!()).toContain(row);
    const rate = (device: string, ms: number, browser = 'b') => ({ device, machine: device, browser, jit: 'on', engine: 'sdk', ms, count: 10000, scanMs: ms * 10000 });
    const { shown, name, rank } = deviceSpread('sdk', [rate('B', 2), rate('A', 1), rate('A', 1.5, 'c'), rate('C', 3), rate('i7-13700K (Bazzite)', 5)]);
    expect(shown.map(g => `${name(g[0]!)}, ${g.length}, ${rank(g)}`)).toEqual(['i7-13700K b, 1, ', 'A b, 2, fastest of 3', 'C b, 1, slowest of 3']);
  });
});
