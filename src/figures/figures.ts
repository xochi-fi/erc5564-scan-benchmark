// `bun run figures`: writes the summary figures (README and docs) to docs/figures/ from data/.
// Pass --check to fail instead of writing when a figure would change.
// Figures carry a short title, minimal axes and direct labels on the key marks only. Exact values
// sit in hover tooltips; sources, scope and caveats go in the Markdown caption under each image.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import {
  CHAIN_LABELS, ROOT, STRATEGIES, chainVolume, consistency, feedBytesLog, feedEvidence, feedControls, feedSummary, num,
  pagedBatched, recoveryReference, recoveryRun, recoveryTimeline, scanCost, engineHeadlines, perAnnouncement, scanEngines, type Strategy,
} from './data.ts';
import { benchLines, chainBaseline, chainCount, compareRounds, COMPARE_FILES, feedAgreed, feedVsRpc, modes, readJson, SHORT_RUN_MS, type BenchLine, type ChainCount } from './data.ts';
import { HOSTS, hostByLabel, hostName, hostOf } from '../device-bench/recorded.ts';
import { stealthLinkage, RECOVERY_PACING_MS } from './data.ts';
import { FAULTS } from './tables.ts';
import { SLOTS, circle, decadeLabel, dotKey, legend, line, linearScale, logScale, rect, svg, text } from './svg.ts';
import { median } from '../shared/stats.ts';

const fmt = (value: number, digits = 0) =>
  value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const kilo = (value: number) => `${fmt(value / 1000)}k`;
const logTick = (d: number) => (d >= 1 ? decadeLabel(d) : String(d));

// A row of ticks, one per real chain, under a log x-axis. Labels alternate above and below the
// row and are spread apart (dodge) with leader lines, so text never overlaps however the ticks crowd.
const labelWidth = (s: string) => s.length * 7.2;
function dodge(want: number[], widths: number[], lo: number, hi: number, gap = 12): number[] {
  let groups = want.map((c, i) => ({ items: [i], left: c - widths[i]! / 2, width: widths[i]! }));
  const place = (g: typeof groups[number]) => {
    let offset = 0;
    const shifts = g.items.map(i => { const s = want[i]! - offset - widths[i]! / 2; offset += widths[i]! + gap; return s; });
    g.width = offset - gap;
    g.left = Math.min(Math.max(shifts.reduce((a, b) => a + b, 0) / shifts.length, lo), hi - g.width);
  };
  for (let merged = true; merged;) {
    merged = false;
    for (let i = 1; i < groups.length; i++) {
      const a = groups[i - 1]!, b = groups[i]!;
      if (a.left + a.width + gap > b.left) {
        groups.splice(i - 1, 2, { items: [...a.items, ...b.items], left: 0, width: 0 });
        place(groups[i - 1]!);
        merged = true;
        break;
      }
    }
  }
  const centers: number[] = [];
  for (const g of groups) {
    let at = g.left;
    for (const i of g.items) { centers[i] = at + widths[i]! / 2; at += widths[i]! + gap; }
  }
  return centers;
}
function tickRow(out: string[], scale: (v: number) => number, W: number, top: number, label: string,
  items: [name: string, value: number, shown: string, tip?: string][], highlight?: string) {
  const sorted = [...items].sort((a, b) => a[1] - b[1]);
  const rowY = top + 38;
  out.push(text(20, top, label, 'small muted'));
  out.push(rect(scale(sorted[0]![1]), rowY - 7, scale(sorted.at(-1)![1]) - scale(sorted[0]![1]), 14, 'band', undefined, ' rx="3"'));
  for (const side of [0, 1]) {
    const picked = sorted.filter((_, i) => i % 2 === side);
    const names = picked.map(([name, , shown]) => `${name} ${shown}`);
    const centers = dodge(picked.map(([, v]) => scale(v)), names.map(labelWidth), 20, W - 20);
    const labelY = side === 0 ? rowY - 22 : rowY + 32;
    picked.forEach(([, v], i) => {
      out.push(line(scale(v), side === 0 ? rowY - 9 : rowY + 9, centers[i]!, side === 0 ? labelY + 5 : labelY - 14, 'axis', ' stroke-width="1"'));
      out.push(text(centers[i]!, labelY, names[i]!, 'small ink', 'middle'));
    });
  }
  for (const [name, v, shown, tip] of sorted) {
    out.push(rect(scale(v) - 1.5, rowY - 8, 3, 16, name === highlight ? 'ink' : 'muted', tip ?? `${label}, ${name}: ${shown}`));
  }
}

// ---- 1. scan time against real announcement volume ----------------------------

const perEach = (s: number) => s < 1e-4 ? `${fmt(s * 1e6, s < 1e-5 ? 1 : 0)} µs` : `${fmt(s * 1e3, 2)} ms`;
// Lines and bands drawn since `from`, clipped to the plot frame; marks and text move above them, unclipped.
function clipSeries(out: string[], from: number, id: string, L: number, T: number, R: number, B: number) {
  const drawn = out.splice(from);
  const series = (s: string) => s.startsWith('<line') || s.startsWith('<polygon');
  out.push(`<clipPath id="${id}"><rect x="${L}" y="${T}" width="${R - L}" height="${B - T}"/></clipPath>`,
    `<g clip-path="url(#${id})">`, ...drawn.filter(series), '</g>', ...drawn.filter(s => !series(s)));
}

// Both scan figures: two panels sharing axes, the ScopeLift SDK as shipped and the fastest engine measured. One line per
// machine and runtime: colour by machine (a browser run on a host takes the host's colour), dash by runtime (Bun solid).
// Marks are measured runs (for a browser, the announcement count it ran); lines extend them per announcement.
const HALO = ' stroke-width="4" paint-order="stroke" stroke-linejoin="round"';
const RUNTIME_DASH = ['7 4', '2 3', '10 3 2 3', '4 2 1 2'];
/** Past this many lines in a panel every run stays, thin, but only hosts, reference machines and the extreme submissions are labelled. */
export const LABEL_ALL_UP_TO = 8;
type Panel = 'sdk' | 'fast';
const PANELS: [Panel, string][] = [['sdk', 'ScopeLift SDK as shipped'], ['fast', 'Fastest engine measured']];
const ENGINE_NAME: Record<string, string> = { sdk: 'SDK', native: 'native', wasm: 'WASM', crypto: 'noble' };
interface RateLine {
  panel: Panel; machine: string; runtime: string; engine: string; threads: number; rate: number; cls: string; dash: string;
  /** A pinned Bun host. */ bun: boolean; /** A machine in HOSTS. */ known: boolean; reference: boolean;
  labelled: boolean; thin: boolean; under: boolean; note: string[]; marks: [n: number, seconds: number, tip: string][];
}
const threadsOf = (l: RateLine) => (l.threads > 1 ? ` ×${l.threads}` : '');
/** The engine is named only where it is not the panel's default (SDK; native under Bun, WASM in a browser). */
const lineLabel = (l: RateLine) => {
  const usual = l.panel === 'sdk' ? 'sdk' : l.bun ? 'native' : 'wasm';
  return `${l.machine} ${l.runtime}${l.engine === usual ? '' : ` ${ENGINE_NAME[l.engine] ?? l.engine}`}${threadsOf(l)} ${perEach(l.rate)}`;
};
const styleOf = (l: RateLine) => ` stroke-width="${l.thin ? (l.under ? 3 : 1.2) : l.under ? 4.5 : 2}"${l.dash ? ` stroke-dasharray="${l.dash}"` : ''}`;

/** Wall time per announcement (scan-vs-volume) or single-thread CPU time (scan-budget: threads cut wall time, not CPU). */
export function machineLines(cpu: boolean, bench: BenchLine[] = benchLines()): RateLine[] {
  const engines = scanEngines();
  const colours = new Map<string, string>();
  const colourOf = (key: string) => {
    if (!colours.has(key)) colours.set(key, SLOTS[colours.size] ?? 'axis');
    return colours.get(key)!;
  };
  // Reference machines take the first slots in HOSTS order, so a new submission never repaints them.
  for (const h of HOSTS.filter(x => x.reference)) colourOf(h.name);
  const lines: RateLine[] = [];
  const blank = { threads: 1, dash: '', labelled: true, thin: false, under: false };
  scanCost().forEach((h, i) => {
    const head = engineHeadlines()[i]!;
    const def = hostByLabel(head.host)!;
    const base = { ...blank, machine: def.short, runtime: 'Bun', cls: colourOf(def.name), bun: true, known: true, reference: def.reference };
    // The rate is the headline SDK rate the README and hardware table give; the controls are marks.
    lines.push({ ...base, panel: 'sdk', engine: 'sdk', rate: head.sdk, note: [],
      marks: [[1e5, h.before, '100k control before'], [1e5, h.after, '100k control after'], [1e6, h.million, '1M run']] });
    const { engine, threads } = cpu ? { engine: 'native', threads: 1 } : head.best;
    const point = (count: number) => engines.find(r => r.host === head.host && r.engine === engine && r.threads === threads && r.count === count && r.case === 'zero')!.medianMs / 1000;
    lines.push({ ...base, panel: 'fast', engine, threads, note: [],
      rate: cpu ? perAnnouncement(engines, head.host, engine, threads, true)! : head.best.seconds,
      marks: [[1e5, point(1e5), '100k'], [1e6, point(1e6), '1M']] });
  });
  // Device bench submissions. A browser scan is one thread, so its wall time is also its CPU time.
  const dashes = new Map<string, string>();
  for (const b of bench) {
    const def = b.unknown ? undefined : hostOf(b.device);
    const runtime = `${b.browser}${b.jit === 'off' ? ', JIT off' : ''}`;
    if (!dashes.has(runtime)) dashes.set(runtime, RUNTIME_DASH[dashes.size % RUNTIME_DASH.length]!);
    const base = { ...blank, machine: def?.short ?? (b.unknown ? `${b.device}, model unknown` : b.device), runtime, dash: dashes.get(runtime)!,
      cls: colourOf(def?.name ?? b.key), bun: false, known: def !== undefined, reference: def?.reference ?? false };
    const fastest = Object.entries(b.engines).filter(([e]) => e !== 'sdk').sort((x, y) => x[1].ms - y[1].ms)[0];
    for (const [panel, picked] of [['sdk', b.engines.sdk ? ['sdk', b.engines.sdk] as const : undefined], ['fast', fastest]] as const) {
      if (!picked) continue;
      const [engine, run] = picked;
      lines.push({ ...base, panel, engine, rate: run.ms / 1000, marks: [[run.count, run.scanMs / 1000, `${fmt(run.count)} in ${run.browser}`]],
        note: run.scanMs < SHORT_RUN_MS ? [`${fmt(run.scanMs / 1000, 2)} s run`] : [] });
    }
  }
  for (const [panel] of PANELS) {
    const own = lines.filter(l => l.panel === panel);
    // A line within 1.6× of an earlier one says so in its label; within 1.25× it is also drawn wider and underneath.
    own.forEach((l, i) => {
      const apart = (o: RateLine) => Math.abs(Math.log(l.rate / o.rate));
      const on = own.slice(0, i).filter(o => apart(o) < Math.log(1.6)).sort((a, b) => apart(a) - apart(b))[0];
      if (!on) return;
      l.under = apart(on) < Math.log(1.25);
      l.note.push(`${l.under ? 'overlaps' : 'beside'} ${on.machine} ${on.runtime}`);
    });
    if (own.length <= LABEL_ALL_UP_TO) continue;
    const submitted = own.filter(l => !l.known).sort((a, b) => a.rate - b.rate);
    const extremes = [submitted[0], submitted.at(-1)];
    for (const l of own) { l.thin = true; l.labelled = l.known || l.reference || extremes.includes(l); }
  }
  return lines;
}

/** A legend entry under a panel: a sample of the line, its label, and an optional note on the next line. */
type Key = [label: string, cls: string, key: string, style: string, note?: string | undefined];
const keyOf = (l: RateLine): Key => [lineLabel(l), 'label ink', l.cls, styleOf(l), l.note.join(', ') || undefined];
/** Legend entries stacked from y, starting at x; returns the y after the last. */
function keys(out: string[], entries: Key[], x: number, y: number) {
  for (const [label, cls, key, style, note] of entries) {
    out.push(line(x, y - 5, x + 22, y - 5, key, style));
    out.push(text(x + 30, y, label, cls));
    y += note ? 16 : 0;
    if (note) out.push(text(x + 30, y, note, 'small muted'));
    y += 21;
  }
  return y;
}
const keysWidth = (entries: Key[]) => 30 + Math.max(0, ...entries.flatMap(([label, , , , note]) => [label.length * 7.4, (note ?? '').length * 6.8]));

interface ScanSpec {
  id: string; lines: RateLine[]; W: number; top: number; height: number;
  x: [number, number]; y: [number, number]; xLabel: string;
  /** Legend entries shared by both panels (literature lines), listed once under both. */
  shared?: Key[];
  /** Drawn in each panel, clipped, under the rate lines. */
  under?: (out: string[], x: (v: number) => number, y: (v: number) => number) => void;
  /** Drawn in each panel above the lines, unclipped. */
  over?: (out: string[], panel: Panel, own: RateLine[], x: (v: number) => number, y: (v: number) => number, T: number, B: number) => void;
  /** Measured runs as marks: only where the x-axis is the announcement count run. */
  marks: boolean;
}
const PANEL_NOTES: Record<Panel, string> = { sdk: 'as each runtime ships it', fast: 'native on the hosts, WASM in browsers' };
/**
 * The two panels side by side, same x and y scales (y labels on the left one), each with its legend underneath,
 * so the figure stays short and readable at GitHub's README width. Returns the bottom.
 */
function scanPanels(out: string[], s: ScanSpec): number {
  const L = 84, gap = 30, R2 = s.W - 20;
  const w = (R2 - L - gap) / 2;
  const T = s.top, B = T + s.height;
  const y = logScale(s.y[0], s.y[1], B, T);
  let bottom = 0;
  PANELS.forEach(([panel, title], p) => {
    const left = L + p * (w + gap), right = left + w;
    const x = logScale(s.x[0], s.x[1], left, right);
    const own = s.lines.filter(l => l.panel === panel);
    out.push(text(left, T - 30, title, 'label ink', 'start', ' font-weight="600"'));
    out.push(text(left, T - 12, PANEL_NOTES[panel], 'small muted'));
    // End labels anchored inward, so the left panel's last and the right panel's first never touch.
    const shown = x.decades.filter((_, i) => i % 2 === 0);
    shown.forEach((d, i) => {
      out.push(line(x.scale(d), T, x.scale(d), B, 'grid'));
      out.push(text(x.scale(d), B + 20, decadeLabel(d), 'small muted', d === s.x[0] ? 'start' : i === shown.length - 1 && d === s.x[1] ? 'end' : 'middle'));
    });
    for (const d of y.decades.filter((_, i) => i % 2 === 1)) {
      out.push(line(left, y.scale(d), right, y.scale(d), 'grid'));
      if (p === 0) out.push(text(left - 8, y.scale(d) + 5, logTick(d), 'small muted', 'end'));
    }
    out.push(line(left, B, right, B, 'axis'), line(left, T, left, B, 'axis'));
    out.push(text(right, B + 38, s.xLabel, 'small muted', 'end'));
    const plotStart = out.length;
    s.under?.(out, x.scale, y.scale);
    for (const l of [...own.filter(l => l.under), ...own.filter(l => !l.under)]) {
      out.push(line(x.scale(s.x[0]), y.scale(s.x[0] * l.rate), x.scale(s.x[1]), y.scale(s.x[1] * l.rate), l.cls, styleOf(l)));
    }
    if (s.marks) for (const l of own) for (const [n, sec, what] of l.marks) {
      out.push(circle(x.scale(n), y.scale(sec), l.thin ? 3 : 4.5, l.cls, `${l.machine}, ${l.runtime}, ${ENGINE_NAME[l.engine] ?? l.engine}${threadsOf(l)}, ${what}: ${fmt(sec, 3)} s`));
    }
    s.over?.(out, panel, own, x.scale, y.scale, T, B);
    clipSeries(out, plotStart, `${s.id}-${panel}`, left, T, right, B);
    // Legend under the panel, slowest line first, as the lines stack in the plot.
    const listed = own.filter(l => l.labelled).sort((a, b) => b.rate - a.rate);
    let at = keys(out, listed.map(keyOf), left - 20 + (p === 0 ? 0 : 20), B + 66);
    if (own.some(l => l.thin)) { out.push(text(left - 20 + (p === 0 ? 0 : 20), at, `${own.length} runs, ${listed.length} labelled`, 'small muted')); at += 20; }
    bottom = Math.max(bottom, at);
  });
  if (s.shared?.length) bottom = keys(out, s.shared, 64, bottom + 4);
  return bottom;
}

/** The later source date: ticks take each chain's larger cross-checked count, from the refresh or the feed. */
const latestDate = (counts: ChainCount[]) => counts.map(c => c.at.slice(0, 10)).sort().at(-1)!;
const asOf = (dates: string[]) => {
  const sorted = [...new Set(dates.map(d => d.slice(0, 10)))].sort();
  return sorted.length === 1 ? sorted[0]! : `${sorted[0]} to ${sorted.at(-1)}`;
};

function scanVsVolume(bench?: BenchLine[]): string {
  const lines = machineLines(false, bench);
  const W = 800;
  // The largest real history, Umbra on Polygon PoS, read off every drawn run: SDK, then fastest engine.
  const LARGEST = 'Polygon PoS';
  const chains = chainVolume();
  const largest = chains.find(c => CHAIN_LABELS[c.chain] === LARGEST)!.umbra!;
  const duration = (s: number) => (s < 1 ? `${fmt(s, 2)} s` : s < 120 ? `${fmt(s)} s` : `${fmt(s / 60, 1)} min`);
  const runs = [...new Map(lines.map(l => [`${l.machine}|${l.runtime}`, l])).values()].map(({ machine, runtime }) => {
    const of = (panel: Panel) => lines.find(l => l.panel === panel && l.machine === machine && l.runtime === runtime);
    const [sdk, fast] = [of('sdk'), of('fast')].map(l => (l ? duration(largest * l.rate) : '-'));
    return `${machine} ${runtime.replace(/ ×\d+$/, '')}: ${sdk} / ${fast}`;
  });
  const out: string[] = [
    text(20, 30, 'Scan time vs announcements', 'title ink'),
    text(20, 54, 'seconds, log scale', 'small muted'),
  ];
  let bottom = scanPanels(out, {
    id: 'scan', lines, W, top: 110, height: 250, x: [1, 1e6], y: [1e-6, 1e4], xLabel: 'announcements, log scale', marks: true,
    over: (o, _panel, own, xs, ys, _T, B) => {
      const lx = xs(largest);
      o.push(line(lx, B, lx, ys(largest * Math.max(...own.map(l => l.rate))), 'axis', ' stroke-width="1.5" stroke-dasharray="3 3"'));
      for (const l of own) o.push(circle(lx, ys(largest * l.rate), 2.5, 'ink', `${l.machine}, ${l.runtime}, Umbra on ${LARGEST} (${fmt(largest)}): ${fmt(largest * l.rate, 1)} s`));
    },
  });
  // Every drawn run, two columns: the time to scan the largest real history, SDK / fastest engine.
  out.push(text(20, bottom + 10, `Umbra on ${LARGEST} (${fmt(largest)} announcements, dotted line), SDK / fastest:`, 'small muted'));
  const half = Math.ceil(runs.length / 2);
  runs.forEach((row, i) => out.push(text(i < half ? 20 : W / 2 + 10, bottom + 30 + (i % half) * 18, row, 'small ink')));
  bottom += 30 + half * 18;
  // Ticks: each real chain's full announcement history, on the same announcement scale.
  const x = logScale(1, 1e6, 84, W - 20).scale;
  const top = bottom + 26;
  out.push(text(20, top, 'Real chains, total announcements', 'label ink'));
  const feed = feedAgreed(), counts = chains.map(c => chainCount(c.chain, feed));
  tickRow(out, x, W, top + 26, `ERC-5564 Announcer, agreed by two provider sets as of ${latestDate(counts)}`,
    counts.map(c => [CHAIN_LABELS[c.chain]!, c.count, fmt(c.count), `${CHAIN_LABELS[c.chain]}: ${fmt(c.count)} (${c.source}); refresh ${fmt(c.refresh)}, feed ${c.feed === null ? 'none' : fmt(c.feed)}`]));
  const umbra = chains.filter(c => c.umbra !== null);
  const single = umbra.filter(c => !c.umbraChecked).length;
  const umbraCheck = single === umbra.length ? 'one keyless pass each, not cross-checked (lower bounds)' : single ? `${single} of ${umbra.length} one keyless pass, not cross-checked (lower bounds)` : 'cross-checked';
  tickRow(out, x, W, top + 124, `Umbra contract, ${umbraCheck}, as of ${asOf(umbra.map(c => c.umbraAt!))}`,
    umbra.map(c => [CHAIN_LABELS[c.chain]!, c.umbra!, fmt(c.umbra!)]), LARGEST);
  return svg(W, top + 204, 'Scan time against announcement count, log-log, per machine and runtime, with each real chain\'s full history', out);
}

// ---- 2. cold-start requests per chain by strategy -----------------------------

const STRATEGY_STYLE: Record<Strategy, [cls: string, label: string]> = {
  'list-order': ['s2', 'Chainlist order'],
  'probe-informed': ['s1', 'Probe-informed'],
  parallel: ['s3', 'Parallel backfill'],
};
const HOLLOW_BAR = ' rx="2" fill-opacity="0.12" stroke-width="2"';
function coldStart(): string {
  const chains = chainVolume();
  const W = 760, L = 120, R = 720, T = 76, rowH = 44, barH = 11;
  const B = T + chains.length * rowH;
  const x = logScale(10, 1e5, L, R);
  const out: string[] = [
    text(20, 30, 'Requests each strategy spent per chain', 'title ink'),
    ...legend(20, 58, STRATEGIES.map(s => STRATEGY_STYLE[s])),
  ];
  // A failed run is drawn hollow, so failure is not shown by color alone.
  const keyX = 20 + STRATEGIES.reduce((a, s) => a + 34 + STRATEGY_STYLE[s][1].length * 7.6, 0);
  out.push(rect(keyX + 1, 58 - 10, 10, 10, 'axis', undefined, ' rx="2" fill="none" stroke-width="2"'), text(keyX + 18, 58, 'stopped early', 'label ink'));
  for (const d of x.decades) {
    out.push(line(x.scale(d), T, x.scale(d), B, 'grid'));
    out.push(text(x.scale(d), B + 20, decadeLabel(d), 'small muted', 'middle'));
  }
  out.push(line(L, B, R, B, 'axis'));
  out.push(text(R, B + 40, 'requests, log scale', 'small muted', 'end'));
  chains.forEach((chain, i) => {
    const top = T + i * rowH + 4;
    out.push(text(L - 10, top + 6 + (chain.runs.length * (barH + 2)) / 2, CHAIN_LABELS[chain.chain]!, 'label ink', 'end'));
    chain.runs.forEach((run, j) => {
      const [cls, label] = STRATEGY_STYLE[run.strategy];
      const by = top + j * (barH + 2);
      const w = x.scale(run.requests) - L;
      // A run that reached head can still be short: the baseline's agreed rechecks say by how much.
      const all = chainBaseline(chain.chain).count;
      const tip = `${CHAIN_LABELS[chain.chain]}, ${label}: ${fmt(run.requests)} requests, ${fmt(run.seconds, 1)} s paced, ${run.success ? `${fmt(run.count)} logs${run.count < all ? ` of ${fmt(all)}, ${fmt(all - run.count)} missed without an error` : ''}` : `stopped after ${fmt(run.count)} logs`}`;
      out.push(run.success
        ? rect(L, by, w, barH, cls, tip, ' rx="2"')
        : rect(L + 1, by + 1, w - 2, barH - 2, cls, tip, HOLLOW_BAR));
      // A complete-looking run that was short says so at its bar's end, not only in its tooltip.
      if (run.success && run.count < all) out.push(text(L + w + 6, by + barH, `${fmt(run.count)} of ${fmt(all)}`, 'small ink'));
    });
  });
  return svg(W, B + 56, "Requests each strategy spent on each chain's history; an incomplete run is labelled with what it found", out);
}

// ---- 3. paged discovery cost breakdown ----------------------------------------

// 100k cold rescans on the public profile: the one size where every page size ran with both verification modes.
// Each host bar is the batched run's network, scan and verify time; the outline is the sequential run's total.
// Device bench runs cannot run the harness (Bun against a local chain), so their rows are modelled: scan from the
// device's measured in-browser rate for the harness's engine, network and verify from the hosts' runs on the same link.
const MODELLED = ' fill-opacity="0.35" stroke-width="1"';
function pagedBreakdown(bench: BenchLine[] = benchLines()): string {
  const rows = pagedBatched().filter(r => r.scenario === 'cold' && r.count === '100000' && r.profile === 'public');
  const count = 100_000;
  const pick = (host: string, pages: string, mode: string) => rows.find(r => r.host === host && r.pageBlocks === pages && r.verifyMode === mode)!;
  const hosts = [...new Set(rows.map(r => r.host!))];
  const pageSizes = [...new Set(rows.map(r => r.pageBlocks!))].sort((a, b) => Number(a) - Number(b));
  // The engine the harness's wallet scanned with, from its samples; device rows need a measured rate for it.
  const engine = JSON.parse(readFileSync(`${ROOT}data/paged-discovery/batched/bazzite/repeat/samples.jsonl`, 'utf8').split('\n')[0]!).engine as string;
  const pages = pageSizes.at(-1)!;
  const link = (field: string) => hosts.reduce((sum, h) => sum + num(pick(h, pages, 'batched')[field])!, 0) / hosts.length;
  const runs = bench.map(b => ({ b, def: b.unknown ? undefined : hostOf(b.device) }));
  const measured = runs.filter(r => r.b.engines[engine]);
  const missing = runs.filter(r => !r.b.engines[engine]).map(r => `${r.def?.short ?? r.b.device} ${r.b.browser}`);
  // The crowding rule of the scan figures: past eight runs, keep known machines and the fastest and slowest submission.
  const bySpeed = measured.filter(r => !r.def).sort((x, y) => x.b.engines[engine]!.ms - y.b.engines[engine]!.ms);
  const devices = measured.length <= LABEL_ALL_UP_TO ? measured : measured.filter(r => r.def || r === bySpeed[0] || r === bySpeed.at(-1));
  const W = 760, L = 200, R = 630, T = 92, rowH = 30, barH = 16, groupGap = 30;
  const groups = hosts.length + (devices.length ? 1 : 0);
  const B = T + hosts.length * pageSizes.length * rowH + devices.length * rowH + groups * groupGap + (devices.length ? 16 : 0) - 10;
  const max = Math.ceil(Math.max(...rows.map(r => num(r.totalSMedian)!), ...devices.map(r => r.b.engines[engine]!.ms / 1000 * count + link('networkSMedian') + link('verifySMedian'))) / 50) * 50;
  const xs = linearScale(0, max, L, R);
  const parts: [string, string, string][] = [['networkSMedian', 's1', 'Network'], ['scanSMedian', 's2', 'Scan'], ['verifySMedian', 's3', 'Verify, batched']];
  const out: string[] = [
    text(20, 30, 'Where a cold rescan spends its time', 'title ink'),
    ...legend(20, 58, parts.map(([, cls, label]) => [cls, label])),
  ];
  const keyX = 20 + parts.reduce((a, [, , label]) => a + 34 + label.length * 7.6, 0);
  out.push(rect(keyX, 58 - 12, 22, 14, 'axis', undefined, ' rx="2" fill="none" stroke-width="1.5"'), text(keyX + 30, 58, 'total with sequential verify', 'label ink'));
  for (let t = 0; t <= max; t += 50) {
    out.push(line(xs(t), T - 8, xs(t), B, 'grid'));
    out.push(text(xs(t), B + 20, fmt(t), 'small muted', 'middle'));
  }
  out.push(line(L, B, R, B, 'axis'));
  out.push(text(R, B + 40, `seconds, ${kilo(count)} announcements, 100 payments, 100 ms RTT`, 'small muted', 'end'));
  const segments = (name: string, top: number, values: [field: string, value: number][], extra: (field: string) => string) => {
    let at = 0;
    for (const [field, value] of values) {
      const [, cls, label] = parts.find(([f]) => f === field)!;
      out.push(rect(xs(at), top, xs(at + value) - xs(at), barH, cls, `${name}, ${label}: ${fmt(value, 2)} s${extra(field) ? ' (modelled)' : ''}`, ` rx="2"${extra(field)}`));
      // 2px surface gap between segments.
      out.push(line(xs(at + value), top, xs(at + value), top + barH, 'gap', ' stroke-width="2"'));
      at += value;
    }
    return at;
  };
  let top = T;
  hosts.forEach(host => {
    out.push(text(20, top + 4, `${hostName(host)}, Bun`, 'label ink', 'start', ' font-weight="600"'));
    top += 14;
    for (const size of pageSizes) {
      const batched = pick(host, size, 'batched'), sequential = pick(host, size, 'sequential');
      const name = `${hostName(host, 'short')}, ${size}-block pages`;
      out.push(text(L - 10, top + barH - 3, `${size}-block pages`, 'label ink', 'end'));
      const seqTotal = num(sequential.totalSMedian)!, total = num(batched.totalSMedian)!;
      // The sequential total as an outline around the bar, so the verify time batching removed shows as empty space.
      out.push(rect(L, top - 3, xs(seqTotal) - L, barH + 6, 'axis', `${name}, sequential verify: ${fmt(num(sequential.verifySMedian)!, 2)} s of ${fmt(seqTotal, 1)} s total`, ' rx="3" fill="none" stroke-width="1.5"'));
      segments(name, top, parts.map(([field]) => [field, num(batched[field])!]), () => '');
      // The outline's meaning is spelled out once, on the first bar.
      out.push(text(xs(seqTotal) + 8, top + barH - 3, `${fmt(total)} s, ${fmt(seqTotal)} s${top === T + 14 ? ' sequential' : ''}`, 'small ink'));
      top += rowH;
    }
    top += groupGap - 14;
  });
  if (devices.length) {
    out.push(text(20, top + 4, `Device bench runs, ${pages}-block pages`, 'label ink', 'start', ' font-weight="600"'));
    out.push(text(20, top + 20, 'scan measured in browser; network and verify modelled', 'small muted'));
    top += 30;
    for (const { b, def } of devices) {
      const run = b.engines[engine]!, name = `${def?.short ?? b.device} ${b.browser}`;
      out.push(text(L - 10, top + barH - 3, name, 'label ink', 'end'));
      const total = segments(name, top, [['networkSMedian', link('networkSMedian')], ['scanSMedian', run.ms / 1000 * count], ['verifySMedian', link('verifySMedian')]],
        field => (field === 'scanSMedian' ? '' : MODELLED));
      out.push(text(xs(total) + 8, top + barH - 3, `~${fmt(total)} s`, 'small ink'));
      top += rowH;
    }
  }
  const notes = [...(missing.length ? [`No ${ENGINE_NAME[engine] ?? engine} run, left out: ${missing.join(', ')}`] : []),
    ...(devices.length < measured.length ? [`${measured.length - devices.length} more device runs in the device bench table`] : [])];
  notes.forEach((n, i) => out.push(text(20, B + 60 + i * 18, n, 'small muted')));
  return svg(W, B + 56 + notes.length * 18 + (notes.length ? 10 : 0), 'Network, scan and verify time for 100k cold rescans: hosts measured with batched and sequential verify, device bench runs with measured scan and modelled network and verify', out);
}

// ---- 4. who caught what: outcome per strategy, fault and endpoint -------------

type Outcome = 'missing' | 'held' | 'complete';
const OUTCOME_COLUMNS: [Outcome, string, string][] = [
  ['missing', 's2', 'missed logs'],
  ['held', 's1', 'held'],
  ['complete', 's3', 'complete'],
];
function outcomeMatrix(): string {
  const { expected, windows } = recoveryReference();
  interface Row { label: string; outcome: Outcome; verified: boolean; note: string }
  const fromRun = (label: string, name: string, mode: string): Row => {
    const run = recoveryRun(name, mode);
    const outcome: Outcome = run.committedMissing ? 'missing' : run.stop ? 'held' : 'complete';
    const note = outcome === 'missing' ? `${expected - run.committedMissing!}/${expected} found, ended without error`
      : outcome === 'held' ? `stopped at window ${run.finalNext}/${windows}, ${run.unprocessedExpected} pending`
        : `${run.observed}/${expected}`;
    return { label, outcome, verified: mode !== 'single', note: `${note} · ${run.requests} POST` };
  };
  const feed = feedSummary()['dual-cold'];
  const controls = (feedEvidence() as any).samples;
  const c = feedControls();
  const fromFeed = (label: string, outcome: Outcome, gets: number, note: string, verified = true): Row =>
    ({ label, outcome, verified, note: `${note} · ${gets} GET` });
  const groups: [string, Row[]][] = [
    ['Live public RPC, Base', [
      fromRun('Daybreak alone', 'live-daybreak-single', 'single'),
      fromRun('Daybreak × Tenderly, Sentio tiebreak', 'live-daybreak-cross', 'cross'),
      fromRun('Tenderly alone', 'live-healthy-single', 'single'),
      fromRun('Tenderly × Sentio, Pocket standby', 'live-healthy-cross', 'cross'),
    ]],
    ['Injected RPC faults', FAULTS.map(([name, mode, label]) => fromRun(label, name, mode))],
    ['Static feeds, loopback replay', [
      fromFeed('Two feeds', 'complete', median(feed.gets)!, `${median(feed.observed)}/${expected}`),
      fromFeed('One feed that dropped every log', 'missing', c.omit.gets, `${c.omit.observed}/${expected} found, ended without error`, false),
      fromFeed('Empty feed plus a second feed', 'held', c.hold.gets,
        `stopped at group ${controls['omission-hold'].next}/${controls['omission-hold'].limit}, ${expected - c.hold.expected} pending`),
      fromFeed('Resume with corrected source', 'complete', c.resume.gets, `${c.resume.observed}/${expected}`),
      fromFeed('Same identities, altered ABI data', 'held', c.altered.gets,
        `stopped at group ${controls['payload-hold'].next}/${controls['payload-hold'].limit}, ${expected - c.altered.expected} pending`),
    ]],
  ];
  const W = 760, labelEnd = 340, colX = [430, 540, 650], rowH = 26, groupH = 52;
  const out: string[] = [text(20, 30, 'Who missed logs, who held, who recovered', 'title ink')];
  const kx = dotKey(20, 58, 'muted', 'two sources agreed', false, out);
  dotKey(kx, 58, 'axis', 'one source', true, out);
  let y = 92;
  OUTCOME_COLUMNS.forEach(([, , label], i) => out.push(text(colX[i]!, y, label, 'label ink', 'middle')));
  for (const [title, rows] of groups) {
    y += groupH;
    out.push(text(20, y - 8, title, 'label muted'));
    out.push(line(20, y, W - 20, y, 'grid'));
    y -= 4;
    for (const row of rows) {
      y += rowH;
      const col = OUTCOME_COLUMNS.findIndex(([o]) => o === row.outcome);
      const [, cls, outcomeLabel] = OUTCOME_COLUMNS[col]!;
      out.push(text(labelEnd, y + 5, row.label, 'label ink', 'end'));
      for (const x of colX) out.push(circle(x, y, 1.5, 'grid'));
      const tip = `${row.label}: ${outcomeLabel}, ${row.verified ? 'two sources' : 'single source'}; ${row.note}`;
      out.push(row.verified
        ? circle(colX[col]!, y, 7, cls, tip)
        : circle(colX[col]!, y, 6, `${cls} hollow`, tip, ' stroke-width="2.5"'));
    }
  }

  // Panel B: keyless endpoints that answered a known announcement's window with [].
  const CHAINS = ['ethereum', 'base', 'arbitrum', 'optimism', 'gnosis', 'polygon', 'sepolia'];
  const silent = CHAINS.flatMap(consistency).filter(e => e.checks.some(ch => ch.outcome === 'empty'));
  y += groupH + 8;
  out.push(text(20, y - 8, 'Endpoints that answered [] at a known log', 'label muted'));
  out.push(line(20, y, W - 20, y, 'grid'));
  y -= 4;
  const squareX = colX[0]! - 50;
  for (const e of silent) {
    y += rowH;
    out.push(text(labelEnd, y + 5, `${e.host} (${CHAIN_LABELS[e.chain]})`, 'label ink', 'end'));
    e.checks.forEach((ch, i) => {
      const cls = ch.outcome === 'returned' ? 's3' : ch.outcome === 'empty' ? 's2' : 'muted';
      out.push(rect(squareX + i * 20, y - 7, 14, 14, cls, `${e.host}, log ${ch.target}: ${ch.outcome}`, ' rx="2"'));
    });
  }
  y += rowH + 14;
  out.push(...legend(squareX, y, [['s3', 'returned'], ['s2', 'empty []'], ['muted', 'error']]));
  return svg(W, y + 20, 'Outcome of each strategy, injected fault and endpoint recheck', out);
}

// ---- 5. cost frontier on the pinned Base windows ------------------------------

function costFrontier(): string {
  const { expected } = recoveryReference();
  const a = feedVsRpc('all').arms, b = feedVsRpc('same-basis').arms;
  const sec = (ms: number) => `${fmt(ms / 1000, 2)} s`;
  // The one-host feed's two modes, from the session with the most rounds of it.
  const seq = existsSync(`${ROOT}${COMPARE_FILES.modes}`) ? 'modes' : 'same-basis';
  const feedModes = modes((compareRounds(seq).get('feed-seq') ?? []).map(r => r.requestMs));
  type Place = 'above' | 'below' | 'none';
  interface Point { label: string; requests: number; unit: string; found: number; verified: boolean; time: string; place: Place }
  const live = (label: string, name: string, mode: string, place: Place): Point => {
    const run = recoveryRun(name, mode);
    return { label, requests: run.requests, unit: 'POST', found: run.observed, verified: mode !== 'single', time: `${sec(run.elapsedMs)} paced`, place };
  };
  // Medians of the compare sessions (docs/shared-feed.md): wall time, and summed request time for the paced arms.
  const compare = (label: string, arm: any, unit: string, verified: boolean, place: Place, paced: boolean): Point => ({ label, requests: arm.requests[0], unit,
    found: recoveryReference().expected, verified, place,
    time: paced ? `${sec(arm.requestMs[0])} request time (${sec(arm.elapsedMs[0])} paced), ${arm.n} rounds` : `${sec(arm.elapsedMs[0])} wall, all at once, ${arm.n} rounds` });
  const points: Point[] = [
    compare('Both feeds', a.feed, 'GET', true, 'above', false),
    { ...compare('One feed', feedVsRpc(seq).arms['feed-seq'], 'GET', false, 'below', true),
      ...(feedModes ? { time: `${feedModes.fast.length} rounds ${sec(median(feedModes.fast)!)} and ${feedModes.slow.length} rounds ${sec(median(feedModes.slow)!)} request time, paced` } : {}) },
    live('Tenderly alone', 'live-healthy-single', 'single', 'above'),
    // The Bun client sits on the browser run's point; the shared label covers both.
    compare('Tenderly alone, Bun client', b.rpc, 'POST', false, 'none', true),
    live('Tenderly × Sentio', 'live-healthy-cross', 'cross', 'above'),
    live('Daybreak × Tenderly', 'live-daybreak-cross', 'cross', 'below'),
    live('Daybreak alone', 'live-daybreak-single', 'single', 'above'),
  ];
  const W = 760, L = 70, R = 720, T = 110, B = 310;
  const max = Math.ceil(Math.max(...points.map(p => p.requests)) / 100) * 100;
  const xs = linearScale(0, max, L, R);
  const ys = linearScale(0, expected, B, T);
  const out: string[] = [text(20, 30, 'Requests vs logs found', 'title ink')];
  const kx = dotKey(20, 58, 's3', 'two sources agreed', false, out);
  dotKey(kx, 58, 's2', 'one source', true, out);
  out.push(text(20, 90, `logs found, of ${expected}`, 'small muted'));
  for (let t = 0; t <= max; t += 100) {
    out.push(line(xs(t), T, xs(t), B, 'grid'));
    out.push(text(xs(t), B + 20, fmt(t), 'small muted', 'middle'));
  }
  for (const v of [0, expected]) {
    out.push(line(L, ys(v), R, ys(v), 'grid'));
    out.push(text(L - 8, ys(v) + 5, `${v}`, 'small muted', 'end'));
  }
  out.push(line(L, B, R, B, 'axis'), line(L, T, L, B, 'axis'));
  out.push(text(R, B + 40, 'requests', 'small muted', 'end'));
  for (const p of points) {
    const cls = p.verified ? 's3' : 's2';
    const tip = `${p.label}: ${p.found}/${expected}, ${p.requests} ${p.unit}, ${p.time}`;
    const px = xs(p.requests), py = ys(p.found);
    out.push(p.verified ? circle(px, py, 7, cls, tip) : circle(px, py, 6, `${cls} hollow`, tip, ' stroke-width="2.5"'));
    if (p.place !== 'none') out.push(text(px, p.place === 'above' ? py - 14 : py + 26, p.label, 'label ink', 'middle'));
  }
  return svg(W, B + 56, 'Requests against logs found per strategy on the pinned Base windows', out);
}

// ---- 6. accepted logs over wall time, live -------------------------------------

function liveTimeline(): string {
  const { expected } = recoveryReference();
  const runs: [string, string, string, string][] = [
    ['live-daybreak-single', 'single', 's2', 'Daybreak alone'],
    ['live-healthy-single', 'single', 's3', 'Tenderly alone'],
    ['live-healthy-cross', 'cross', 'axis', 'Tenderly × Sentio'],
    ['live-daybreak-cross', 'cross', 's1', 'Daybreak × Tenderly'],
  ];
  const series = runs.map(([name, mode, cls, label]) => ({ cls, label, ...recoveryTimeline(name, mode) }));
  const W = 760, L = 60, R = 540, T = 76, B = 290;
  const max = Math.ceil(Math.max(...series.map(s => s.elapsedMs)) / 5000) * 5;
  const xs = linearScale(0, max, L, R);
  const ys = linearScale(0, expected, B, T);
  const out: string[] = [
    text(20, 30, 'Logs accepted over time', 'title ink'),
    text(20, 56, `logs accepted, of ${expected}; one run each, ≥${RECOVERY_PACING_MS} ms between a client's requests to one endpoint`, 'small muted'),
  ];
  for (let t = 0; t <= max; t += 10) {
    out.push(line(xs(t), T, xs(t), B, 'grid'));
    out.push(text(xs(t), B + 20, `${t}`, 'small muted', 'middle'));
  }
  for (const v of [0, expected]) {
    out.push(line(L, ys(v), R, ys(v), 'grid'));
    out.push(text(L - 8, ys(v) + 5, `${v}`, 'small muted', 'end'));
  }
  out.push(line(L, B, R, B, 'axis'), line(L, T, L, B, 'axis'));
  out.push(text(R, B + 40, 'seconds of paced wall time', 'small muted', 'end'));
  // End labels sit right of the plot, spread so they never overlap.
  const labelYs = new Map<string, number>();
  const order = [...series].sort((a, b) => b.points.at(-1)!.accepted - a.points.at(-1)!.accepted || a.elapsedMs - b.elapsedMs);
  let lastY = -Infinity;
  for (const s of order) {
    const yEnd = Math.max(ys(s.points.at(-1)!.accepted), lastY + 22);
    labelYs.set(s.label, yEnd);
    lastY = yEnd;
  }
  for (const s of series) {
    let d = `M${xs(0).toFixed(1)},${ys(0).toFixed(1)}`;
    let prev = 0;
    for (const p of s.points) {
      d += ` H${xs(p.ms / 1000).toFixed(1)}`;
      if (p.accepted !== prev) d += ` V${ys(p.accepted).toFixed(1)}`;
      prev = p.accepted;
    }
    d += ` H${xs(s.elapsedMs / 1000).toFixed(1)}`;
    const dash = s.cls === 'axis' ? ' stroke-dasharray="5 3"' : '';
    out.push(`<path d="${d}" class="${s.cls}" style="fill: none" stroke-width="2"${dash}/>`);
    const end = s.points.at(-1)!;
    out.push(circle(xs(s.elapsedMs / 1000), ys(end.accepted), 4, s.cls === 'axis' ? 'muted' : s.cls, `${s.label}: ${end.accepted}/${expected} at ${fmt(s.elapsedMs / 1000, 2)} s`));
    const ly = labelYs.get(s.label)!;
    out.push(line(R + 12, ly, R + 30, ly, s.cls, ` stroke-width="2.5"${dash}`));
    out.push(text(R + 38, ly + 5, s.label, 'label ink'));
  }
  return svg(W, B + 56, 'Logs accepted over wall time for each live strategy', out);
}

// ---- 7. bytes on the wire: feed pages against RPC payloads --------------------

function feedBytes(): string {
  const log = feedBytesLog();
  const baseline = log.find(r => r.status === 'baseline')!;
  const kept = log.filter(r => r.status === 'keep');
  const best = kept.reduce((a, b) => (b.metric < a.metric ? b : a));
  const a = feedVsRpc('all').arms, b = feedVsRpc('same-basis').arms;
  // Decoded and compressed response bodies, medians of the compare sessions; the format search's encodings below them.
  const bars: [label: string, raw: number, gzip: number | null, cls: string][] = [
    ['RPC, one provider', b.rpc!.bytes[0]!, b.rpc!.wireBytes?.[0] ?? null, 's2'],
    ['One feed host', b['feed-seq']!.bytes[0]!, b['feed-seq']!.wireBytes?.[0] ?? null, 's1'],
    ['Two feeds, two hosts', a.feed!.bytes[0]!, a.feed!.wireBytes?.[0] ?? null, 's1'],
    ['One feed, format search start', baseline.metric, Number(baseline.metrics.cold_gzip_bytes), 's1'],
    ['One feed, optimized', best.metric, Number(best.metrics.cold_gzip_bytes), 's3'],
  ];
  const W = 760, L = 230, R = 680, T = 76, rowH = 30, barH = 16;
  const max = Math.ceil(Math.max(...bars.map(b => b[1])) / 50000) * 50000;
  const xs = linearScale(0, max, L, R);
  const out: string[] = [
    text(20, 30, 'Response bytes: feeds vs RPC', 'title ink'),
    ...legend(20, 58, [['s2', 'RPC'], ['s1', 'feed'], ['s3', 'feed, optimized'], ['muted', 'compressed body']]),
  ];
  const B1 = T + 8 + bars.length * rowH;
  for (let t = 0; t <= max; t += 50000) {
    out.push(line(xs(t), T + 4, xs(t), B1, 'grid'));
    out.push(text(xs(t), B1 + 20, kilo(t), 'small muted', 'middle'));
  }
  let y = T + 10;
  for (const [label, raw, gzip, cls] of bars) {
    out.push(text(L - 10, y + barH - 2, label, 'label ink', 'end'));
    out.push(rect(L, y, xs(raw) - L, barH, cls, `${label}: ${fmt(raw)} bytes`, ' rx="2"'));
    if (gzip !== null) out.push(rect(L, y + barH + 1, xs(gzip) - L, 5, 'muted', `${label}, compressed: ${fmt(gzip)} bytes`));
    out.push(text(xs(raw) + 8, y + barH - 2, kilo(raw), 'small ink'));
    y += rowH;
  }
  out.push(text(R, B1 + 40, 'bytes', 'small muted', 'end'));
  return svg(W, B1 + 56, 'Response bytes for feed pages and RPC payloads', out);
}

// ---- 8. daily scan budget -----------------------------------------------------

// Literature values from data/shared-feed/omr-schemes.json (eprint 2024/510 Table 1, 1 thread), and one
// assumption: the daily announcement volume at which a phone-class feed budget runs out.
const PHONE_BUDGET_PER_DAY = 1e5;
const OMR = Object.fromEntries((readJson('data/shared-feed/omr-schemes.json').schemes as { scheme: string; detectorMs: number[]; recipientMs: number }[])
  .map(r => [r.scheme, r]));
const OMR_CLIENT_S = OMR['DoS-PerfOMR']!.recipientMs / 1000;
const DOS_PERFOMR_DETECTOR_S_PER_MESSAGE = OMR['DoS-PerfOMR']!.detectorMs[0]! / 1000;
const PERFOMR2_DETECTOR_S_PER_MESSAGE = OMR['PerfOMR2']!.detectorMs[0]! / 1000;


function scanBudget(bench?: BenchLine[]): string {
  const lines = machineLines(true, bench);
  // The rate where the Cortex-A76 lines meet DoS-PerfOMR's recipient time goes in their labels: no text inside the plot.
  for (const l of lines.filter(x => x.bun && x.machine === 'Cortex-A76')) l.note.push(`meets DoS-PerfOMR recipient at ~${fmt(Math.ceil(OMR_CLIENT_S / l.rate))}/day`);
  const W = 800;
  // Cited OMR costs (literature, not measured here): grey, one dash pattern each.
  const omr: [rate: number, label: string, dash: string][] = [[PERFOMR2_DETECTOR_S_PER_MESSAGE, 'PerfOMR2 detector, server CPU', '2 3'], [DOS_PERFOMR_DETECTOR_S_PER_MESSAGE, 'DoS-PerfOMR detector, server CPU', '7 3']];
  const RECIPIENT_DASH = '1 4';
  const grey = (dash: string) => ` stroke-width="1.5" stroke-dasharray="${dash}"`;
  const out: string[] = [
    text(20, 30, 'CPU per day to scan every announcement', 'title ink'),
    text(20, 54, 'CPU seconds per day, log scale; grey: OMR from the literature, timed on a server CPU, not a phone', 'small muted'),
  ];
  const bottom = scanPanels(out, {
    id: 'budget', lines, W, top: 110, height: 250, x: [1e-3, 1e7], y: [1e-5, 1e6], xLabel: 'announcements per day, log scale', marks: false,
    shared: [...omr.map(([, label, dash]) => [label, 'small muted', 'axis', grey(dash)] as Key), ['DoS-PerfOMR recipient, server CPU', 'small muted', 'axis', grey(RECIPIENT_DASH)]],
    under: (o, xs, ys) => {
      for (const [rate, , dash] of omr) o.push(line(xs(1e-3), ys(1e-3 * rate), xs(1e7), ys(1e7 * rate), 'axis', grey(dash)));
      o.push(line(xs(1e-3), ys(OMR_CLIENT_S), xs(1e7), ys(OMR_CLIENT_S), 'axis', grey(RECIPIENT_DASH)));
    },
    over: (o, panel, own, xs, ys, T, B) => {
      // Where the Cortex-A76 line passes DoS-PerfOMR's recipient time.
      const a76 = own.find(l => l.bun && l.machine === 'Cortex-A76')!;
      const cross = OMR_CLIENT_S / a76.rate;
      o.push(circle(xs(cross), ys(OMR_CLIENT_S), 4, a76.cls, `Cortex-A76 ${ENGINE_NAME[a76.engine]} scan passes DoS-PerfOMR recipient runtime at ${fmt(cross, 1)} announcements`));
      // Budget line (an assumption, not a measurement).
      const bx = xs(PHONE_BUDGET_PER_DAY);
      o.push(line(bx, T, bx, B, 'axis', ' stroke-width="1.5" stroke-dasharray="4 3"'));
      if (panel === 'sdk') o.push(text(bx - 6, T + 16, `~${decadeLabel(PHONE_BUDGET_PER_DAY)}/day budget (assumed)`, 'small ink gap', 'end', HALO));
    },
  });
  // Real ERC-5564 rates per chain: first announcement to the newest agreed count.
  const feed = feedAgreed(), counts = chainVolume().map(c => chainCount(c.chain, feed));
  const a76 = lines.find(l => l.panel === 'sdk' && l.bun && l.machine === 'Cortex-A76')!;
  const x = logScale(1e-3, 1e7, 84, W - 20).scale;
  const top = bottom + 26;
  out.push(text(20, top, 'Real chains, average announcements per day', 'label ink'));
  tickRow(out, x, W, top + 26, `ERC-5564 Announcer, first announcement to ${latestDate(counts)}`, counts.map(c => {
    const v = c.count / ((Date.parse(c.at) - Date.parse(c.firstTime)) / 86400_000), chain = CHAIN_LABELS[c.chain]!;
    return [chain, v, fmt(v, v < 0.1 ? 3 : 2), `${chain}: ${fmt(v, 3)} announcements/day; Cortex-A76 SDK CPU ${fmt(v * a76.rate * 1000, 1)} ms/day`];
  }));
  return svg(W, top + 106, 'CPU per day to scan announcements, per machine and runtime, against real chain rates and an assumed phone budget', out);
}

// ---- stealth gas: linked spends per chain ----------------------------------------

const pct = (v: number) => `${fmt(100 * v)}%`;
function stealthLinked(): string {
  const chains = stealthLinkage();
  const W = 760, L = 196, R = 480, T = 84, groupH = 104, rowH = 24, barH = 14;
  const x = linearScale(0, 1, L, R);
  const B = T + chains.length * groupH;
  const out: string[] = [
    text(20, 30, 'Stealth spends linked to a known address, per chain', 'title ink'),
    ...legend(20, 58, [['s2', 'linked'], ['band', 'not linked']]),
    line(232, 53, 252, 53, 's3', ' stroke-width="2.5" stroke-dasharray="4 3"'),
    text(258, 58, '2023 study (Kovács and Seres), all Umbra withdrawals', 'label ink'),
  ];
  for (const t of [0, 0.25, 0.5, 0.75, 1]) {
    out.push(line(x(t), T, x(t), B - 8, 'grid'));
    out.push(text(x(t), B + 10, pct(t), 'small muted', 'middle'));
  }
  chains.forEach((c, i) => {
    const top = T + i * groupH;
    const sampled = !c.eth ? '' : c.eth.sampled ? `sampled ${fmt(c.eth.examined)} of ${fmt(c.eth.addresses)} addresses` : 'all addresses';
    out.push(text(20, top + 16, CHAIN_LABELS[c.chain]!, 'label ink', 'start', ' font-weight="600"'));
    const study = c.study === null ? '' : `2023: ${fmt(100 * c.study, 1)}%`;
    const bounds = c.combined && c.eth?.unresolved ? `; unresolved as none or all linked: ${pct(c.combined.unresolvedBounds[0])}–${pct(c.combined.unresolvedBounds[1])}` : '';
    out.push(text(W - 20, top + 16, c.combined ? `Umbra combined ${pct(c.combined.rate)}${c.eth?.sampled ? ` [${pct(c.combined.interval[0])}–${pct(c.combined.interval[1])}]` : ''}${bounds}${study ? `, ${study}` : ''}` : study, 'small muted', 'end'));
    const rows: [string, { n: number; linked: number } | null, string][] = [
      ['ERC-5564 spends', c.erc5564, 'ERC-5564'],
      ['Umbra token withdrawals', c.token, 'Umbra tokens, full history'],
      [c.eth?.sampled ? 'Umbra ETH (sampled)' : 'Umbra ETH', c.eth, `Umbra ETH, ${sampled}`],
    ];
    rows.forEach(([label, v, tip], j) => {
      const y = top + 28 + j * rowH;
      out.push(text(L - 10, y + 12, label, 'small ink', 'end'));
      if (!v) { out.push(text(x(0), y + 12, 'run pending', 'small muted')); return; }
      // ETH rows draw the stratum-weighted estimate; labels keep the raw counts.
      const share = j === 2 && c.eth ? c.eth.rate : v.n ? v.linked / v.n : 0;
      if (v.n) {
        out.push(rect(x(0), y, x(share) - x(0), barH, 's2', `${CHAIN_LABELS[c.chain]}, ${tip}: ${fmt(v.linked)} of ${fmt(v.n)} linked`, ' rx="2"'));
        out.push(rect(x(share), y, x(1) - x(share), barH, 'band', undefined, ' rx="2"'));
        out.push(line(x(share), y, x(share), y + barH, 'gap', ' stroke-width="2"'));
      }
      const unresolved = j === 2 && c.eth?.unresolved ? `, ${fmt(c.eth.unresolved)} unresolved` : '';
      out.push(text(R + 10, y + 12, v.n ? `${fmt(v.linked)} of ${fmt(v.n)}${unresolved}` : 'none spent', 'small ink'));
      if (j === 2 && c.eth?.sampled && v.n) {
        const [lo, hi] = c.eth.interval;
        out.push(line(x(lo), y + barH / 2, x(hi), y + barH / 2, 'axis', ' stroke-width="2"'));
        for (const e of [lo, hi]) out.push(line(x(e), y + 3, x(e), y + barH - 3, 'axis', ' stroke-width="2"'));
      }
      if (j > 0 && c.study !== null) out.push(line(x(c.study), y - 3, x(c.study), y + barH + 3, 's3', ' stroke-width="2.5" stroke-dasharray="4 3"'));
    });
  });
  return svg(W, B + 30, 'Share of ERC-5564 and Umbra spends linked to a known address, per chain', out);
}

// ---- writer -------------------------------------------------------------------

export { scanVsVolume, scanBudget, pagedBreakdown };
export const FIGURES: Record<string, () => string> = {
  'scan-vs-volume.svg': () => scanVsVolume(),
  'cold-start-requests.svg': coldStart,
  'paged-breakdown.svg': () => pagedBreakdown(),
  'outcome-matrix.svg': outcomeMatrix,
  'cost-frontier.svg': costFrontier,
  'live-timeline.svg': liveTimeline,
  'feed-bytes.svg': feedBytes,
  'scan-budget.svg': () => scanBudget(),
  'stealth-linked.svg': stealthLinked,
};

if (import.meta.main) {
  const check = process.argv.includes('--check');
  const dir = `${ROOT}docs/figures/`;
  mkdirSync(dir, { recursive: true });
  let stale = 0;
  for (const [name, render] of Object.entries(FIGURES)) {
    const content = render();
    let current = '';
    try { current = readFileSync(dir + name, 'utf8'); } catch { /* new figure */ }
    if (current === content) continue;
    stale++;
    if (check) console.error(`docs/figures/${name} is out of date; run bun run figures`);
    else { writeFileSync(dir + name, content); console.log(`wrote docs/figures/${name}`); }
  }
  if (check && stale) process.exitCode = 1;
}
