import { describe, expect, test } from 'bun:test';
import { parseCsv } from '../src/figures/data.ts';
import { renderTables } from '../src/figures/tables.ts';
import { FIGURES, deviceBand } from '../src/figures/figures.ts';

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

  test('scan figures draw the hosts as lines and submitted devices as one band per engine', () => {
    for (const name of ['scan-vs-volume.svg', 'scan-budget.svg']) {
      const svg = FIGURES[name]!();
      for (const label of ['i7-13700K SDK 0.50 ms', 'Cortex-A76 SDK 1.75 ms', '2 devices SDK 0.54–1.20 ms', '2 devices WASM 87–115 µs', 'clip-path=']) expect(svg).toContain(label);
      expect(svg).not.toContain('iPhone');
    }
    for (const row of ['>i7-13700K: 52 s SDK, 0.87 s native ×4<', '>Cortex-A76: 3.0 min SDK, 5 s native ×4<']) expect(FIGURES['scan-vs-volume.svg']!()).toContain(row);
    const rate = (machine: string, ms: number) => ({ device: machine, machine, browser: 'b', jit: 'on', engine: 'sdk', ms, count: 10000, scanMs: ms * 10000 });
    expect(deviceBand('sdk', [rate('B', 2), rate('A', 1), rate('A', 1.5), rate('C', 3)])).toEqual({ lo: 0.001, hi: 0.003, n: 3 });
    expect(deviceBand('wasm', [rate('A', 1)])).toBeNull();
  });
});
