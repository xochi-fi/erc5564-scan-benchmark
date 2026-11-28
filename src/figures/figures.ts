// `bun run figures`: writes the summary figures (README and docs) to docs/figures/ from data/.
// Pass --check to fail instead of writing when a figure would change.
// Figures carry a short title, minimal axes and direct labels on the key marks only. Exact values
// sit in hover tooltips; sources, scope and caveats go in the Markdown caption under each image.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import {
  CHAIN_LABELS, ROOT, STRATEGIES, bestRetrieval, chainLatest, chainVolume, consistency, feedBytesLog, feedEvidence, feedControls, feedSummary, num,
  pagedRepeat, perMonth, recoveryReference, recoveryRun, recoveryTimeline, REMOTE_HOSTS, remoteSummary, rpcUnpaced, scanCost, engineHeadlines, perAnnouncement, scanEngines, type Strategy,
} from './data.ts';
import { deviceRuns, readJson, SHORT_RUN_MS } from './data.ts';
import { HOSTS, hostByLabel } from '../device-bench/recorded.ts';
import { stealthLinkage } from './data.ts';
import { FAULTS } from './tables.ts';
import { circle, decadeLabel, dotKey, legend, line, linearScale, logScale, rect, svg, text } from './svg.ts';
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

// One encoding for both scan figures: colour per machine, solid for the ScopeLift SDK as shipped, dashed for the
// fastest engine measured on that machine. Marks are measured runs; lines extend them per announcement.
const FASTEST_DASH = ' stroke-dasharray="6 4"';
const HALO = ' stroke-width="4" paint-order="stroke" stroke-linejoin="round"';
interface RateLine { machine: string; engine: string; rate: number; cls: string; fastest: boolean; under?: boolean; note: string[]; marks: [n: number, seconds: number, tip: string][] }
// A line that can coincide with a host's is drawn wider and underneath, so both stay visible.
const styleOf = (l: RateLine) => ` stroke-width="${l.under ? 4.5 : 2}"${l.fastest ? FASTEST_DASH : ''}`;
/** Wall time per announcement (scan-vs-volume) or single-thread CPU time (scan-budget: threads cut wall time, not CPU). */
function machineLines(cpu: boolean): RateLine[] {
  const engines = scanEngines();
  const lines: RateLine[] = [];
  scanCost().forEach((h, i) => {
    const host = engineHeadlines()[i]!;
    const machine = hostByLabel(host.host)!.short, cls = i === 0 ? 's1' : 's2';
    lines.push({ machine, engine: 'SDK', rate: (h.before + h.after) / 2 / 1e5, cls, fastest: false, note: [],
      marks: [[1e5, h.before, '100k control before'], [1e5, h.after, '100k control after'], [1e6, h.million, '1M run']] });
    const { engine, threads } = cpu ? { engine: 'native', threads: 1 } : host.best;
    const point = (count: number) => engines.find(r => r.host === host.host && r.engine === engine && r.threads === threads && r.count === count && r.case === 'zero')!.medianMs / 1000;
    lines.push({ machine, engine: threads === 1 ? engine : `${engine} ×${threads}`, cls, fastest: true, note: [],
      rate: cpu ? perAnnouncement(engines, host.host, engine, threads, true)! : host.best.seconds,
      marks: [[1e5, point(1e5), `${kilo(1e5)}`], [1e6, point(1e6), `${kilo(1e6)}`]] });
  });
  // Browser-run reference machines: SDK solid, WASM (their fastest engine) dashed, each mark the run actually made.
  // A browser scan is one thread, so its wall time is also its CPU time.
  for (const h of HOSTS.filter(x => x.reference && x.browser)) {
    const runs = deviceRuns(h.name);
    const near = (rate: number, fastest: boolean) => lines.find(l => l.fastest === fastest && Math.abs(Math.log(rate / l.rate)) < Math.log(1.25));
    for (const [engine, label, fastest] of [['sdk', 'SDK', false], ['wasm', 'WASM', true]] as const) {
      const run = runs[engine];
      if (!run) continue;
      const rate = run.ms / 1000, on = near(rate, fastest);
      lines.unshift({ machine: h.short, engine: label, rate, cls: 's3', fastest, under: true, marks: [[run.count, run.scanMs / 1000, `${fmt(run.count)} in ${run.browser}`]],
        note: [`in-browser run, ${run.browser.replace(/\s*\d.*$/, '')}`, ...(run.scanMs < SHORT_RUN_MS ? [`${fmt(run.scanMs / 1000, 2)} s`] : []), ...(on ? [`on the ${on.machine} line`] : [])] });
    }
  }
  return lines;
}
/** Bands and lines across [lo, hi] announcements; returns the right-end labels. Call between plotStart and clipSeries. */
function drawRates(out: string[], lines: RateLine[], x: (v: number) => number, y: (v: number) => number, lo: number, hi: number) {
  for (const l of lines) out.push(line(x(lo), y(lo * l.rate), x(hi), y(hi * l.rate), l.cls, styleOf(l)));
  return lines.map(l => [y(hi * l.rate), `${l.machine} ${l.engine} ${perEach(l.rate)}`, 'label ink', l.cls, styleOf(l), l.note.join(', ') || undefined] as EndLabel);
}
type EndLabel = [y: number, label: string, cls: string, key: string, style: string, note?: string | undefined];
const endLabelWidth = (ends: EndLabel[]) => 38 + Math.max(...ends.flatMap(([, label, , , , note]) => [label.length * 7.6, (note ?? '').length * 7]));
/** Labels in a column right of the plot, each with a sample of its line and a leader to the line's end, spread apart. */
function endLabels(out: string[], ends: EndLabel[], R: number, T: number) {
  let lastY = -Infinity;
  for (const [endY, label, cls, key, style, note] of ends.sort((a, b) => a[0] - b[0])) {
    const from = Math.max(endY, T);
    const ly = Math.max(from, lastY + 19);
    out.push(line(R + 2, from, R + 10, ly, 'axis', ' stroke-width="1"'));
    out.push(line(R + 12, ly, R + 32, ly, key, style));
    out.push(text(R + 38, ly + 5, label, cls));
    if (note) out.push(text(R + 38, ly + 21, note, 'small muted'));
    lastY = ly + (note ? 16 : 0);
  }
  return lastY;
}

function scanVsVolume(): string {
  const lines = machineLines(false);
  const W = 800, L = 96, T = 66, B = 456;
  const ends0 = drawRates([], lines, v => v, v => v, 1, 1e6);
  // The largest real history, Umbra on Polygon PoS, read off each line; listed under the line labels, off the plot.
  const LARGEST = 'Polygon PoS';
  const chains = chainVolume();
  const largest = chains.find(c => CHAIN_LABELS[c.chain] === LARGEST)!.umbra!;
  const duration = (s: number) => (s < 1 ? `${fmt(s, 2)} s` : s < 120 ? `${fmt(s)} s` : `${fmt(s / 60, 1)} min`);
  const byHost = [...lines.filter(l => !l.under), ...lines.filter(l => l.under).sort((a, b) => Number(a.fastest) - Number(b.fastest))];
  const rows = [...new Set(byHost.map(l => l.machine))].map(m => `${m}: ${byHost.filter(l => l.machine === m).map(l => `${duration(largest * l.rate)} ${l.engine}`).join(', ')}`);
  const readoutHead = `Umbra on ${LARGEST} (${fmt(largest)}), grey line:`;
  const R = W - 20 - Math.max(endLabelWidth(ends0), 12 + Math.max(...[readoutHead, ...rows].map(r => r.length * 7)));
  const x = logScale(1, 1e6, L, R);
  const y = logScale(1e-7, 1e4, B, T);
  const out: string[] = [
    text(20, 30, 'Scan time vs announcements', 'title ink'),
    text(20, 54, 'seconds, log scale', 'small muted'),
  ];
  for (const d of x.decades.filter((_, i) => i % 2 === 0)) {
    out.push(line(x.scale(d), T, x.scale(d), B, 'grid'));
    out.push(text(x.scale(d), B + 20, decadeLabel(d), 'small muted', 'middle'));
  }
  for (const d of y.decades.filter((_, i) => i % 2 === 1)) {
    out.push(line(L, y.scale(d), R, y.scale(d), 'grid'));
    out.push(text(L - 8, y.scale(d) + 5, logTick(d), 'small muted', 'end'));
  }
  out.push(line(L, B, R, B, 'axis'), line(L, T, L, B, 'axis'));
  out.push(text(R, B + 40, 'announcements, log scale', 'small muted', 'end'));
  const plotStart = out.length;
  const ends = drawRates(out, lines, x.scale, y.scale, 1, 1e6);
  for (const l of lines) for (const [n, s, what] of l.marks) {
    const tip = `${l.machine}, ${l.engine}, ${what}: ${fmt(s, 3)} s`;
    out.push(l.fastest ? circle(x.scale(n), y.scale(s), 4, `${l.cls} hollow`, tip, ' stroke-width="2"') : circle(x.scale(n), y.scale(s), 4.5, l.cls, tip));
  }

  const lx = x.scale(largest);
  out.push(line(lx, B, lx, y.scale(largest * Math.max(...lines.map(l => l.rate))), 'axis', ' stroke-width="1.5" stroke-dasharray="3 3"'));
  for (const l of lines) out.push(circle(lx, y.scale(largest * l.rate), 3, 'ink', `${l.machine}, ${l.engine}, Umbra on ${LARGEST} (${fmt(largest)}): ${fmt(largest * l.rate, 1)} s`));
  clipSeries(out, plotStart, 'scan-plot', L, T, R, B);
  const below = endLabels(out, ends, R, T) + 40;
  [readoutHead, ...rows].forEach((row, i) =>
    out.push(text(R + 12, below + i * 18, row, i === 0 ? 'small muted' : 'small ink')));

  // Ticks: each real chain's full announcement history, read against the x-axis as a full-history scan.
  out.push(text(20, B + 72, 'Real chains, total announcements to date', 'label ink'));
  // ERC-5564 counts follow the weekly refresh; Umbra stays at the 2026-11-26 recording.
  tickRow(out, x.scale, W, B + 98, 'ERC-5564 Announcer', chains.map(c => { const n = chainLatest(c.chain).count; return [CHAIN_LABELS[c.chain]!, n, fmt(n)]; }));
  tickRow(out, x.scale, W, B + 196, 'Umbra contract',
    chains.filter(c => c.umbra !== null).map(c => [CHAIN_LABELS[c.chain]!, c.umbra!, fmt(c.umbra!)]), LARGEST);
  return svg(W, B + 276, 'Scan time against announcement count, log-log, with each real chain\'s full history', out);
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
    text(20, 30, 'Requests to fetch each chain\'s history', 'title ink'),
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
      const tip = `${CHAIN_LABELS[chain.chain]}, ${label}: ${fmt(run.requests)} requests, ${fmt(run.seconds, 1)} s, ${run.success ? `${fmt(run.count)} logs` : `stopped after ${fmt(run.count)} logs`}`;
      out.push(run.success
        ? rect(L, by, w, barH, cls, tip, ' rx="2"')
        : rect(L + 1, by + 1, w - 2, barH - 2, cls, tip, HOLLOW_BAR));
    });
  });
  return svg(W, B + 56, "Requests to fetch each chain's full history by strategy", out);
}

// ---- 3. paged discovery cost breakdown ----------------------------------------

function pagedBreakdown(): string {
  const rows = pagedRepeat().filter(r => r.host === 'bazzite' && r.scenario === 'cold' && r.count === '1000000');
  const order = rows.sort((a, b) => a.profile!.localeCompare(b.profile!) || Number(a.pageBlocks) - Number(b.pageBlocks));
  const W = 760, L = 170, R = 650, T = 76, rowH = 36, barH = 20;
  const B = T + order.length * rowH;
  const max = Math.ceil(Math.max(...order.map(r => num(r.totalSMedian)!)) / 300) * 300;
  const xs = linearScale(0, max, L, R);
  const parts: [string, string, string][] = [['networkSMedian', 's1', 'Network'], ['scanSMedian', 's2', 'Scan'], ['verifySMedian', 's3', 'Verify']];
  const out: string[] = [
    text(20, 30, 'Where a 1M cold rescan spends its time', 'title ink'),
    ...legend(20, 58, parts.map(([, cls, label]) => [cls, label])),
  ];
  for (let t = 0; t <= max; t += 600) {
    out.push(line(xs(t), T, xs(t), B, 'grid'));
    out.push(text(xs(t), B + 20, fmt(t), 'small muted', 'middle'));
  }
  out.push(line(L, B, R, B, 'axis'));
  out.push(text(R, B + 40, 'seconds', 'small muted', 'end'));
  order.forEach((row, i) => {
    const top = T + i * rowH + (rowH - barH) / 2;
    out.push(text(L - 10, top + 15, `${row.profile}, ${row.pageBlocks}-block pages`, 'label ink', 'end'));
    let at = 0;
    for (const [field, cls, label] of parts) {
      const value = num(row[field])!;
      // 2px surface gap between segments.
      out.push(rect(xs(at), top, xs(at + value) - xs(at), barH, `${cls}`, `${row.profile}, ${row.pageBlocks}-block pages, ${label}: ${fmt(value, 1)} s`, ' rx="2"'));
      out.push(line(xs(at + value), top, xs(at + value), top + barH, 'gap', ' stroke-width="2"'));
      at += value;
    }
    out.push(text(xs(at) + 8, top + 15, `${fmt(num(row.totalSMedian)!)} s`, 'label ink'));
  });
  return svg(W, B + 56, 'Network, scan and verify time for a 1M cold rescan', out);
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
    ['Static feeds', [
      fromFeed('Two independent feeds', 'complete', median(feed.gets)!, `${median(feed.observed)}/${expected}`),
      fromFeed('One feed that dropped every log', 'missing', c.omit.gets, `${c.omit.observed}/${expected} found, ended without error`, false),
      fromFeed('Empty feed plus independent feed', 'held', c.hold.gets,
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
  const feed = feedSummary();
  const remote = remoteSummary(REMOTE_HOSTS[0]!)['remote-concurrent-cold'];
  const sec = (ms: number) => `${fmt(ms / 1000, 2)} s`;
  type Place = 'above' | 'below' | 'none';
  interface Point { label: string; requests: number; unit: string; found: number; verified: boolean; time: string; place: Place }
  const live = (label: string, name: string, mode: string, place: Place): Point => {
    const run = recoveryRun(name, mode);
    return { label, requests: run.requests, unit: 'POST', found: run.observed, verified: mode !== 'single', time: `${sec(run.elapsedMs)} paced`, place };
  };
  const one = (values: number[]) => median(values)!;
  const points: Point[] = [
    { label: 'Two feeds', requests: one(remote.gets), unit: 'GET', found: one(remote.observed), verified: true,
      time: `${sec(one(remote.elapsedMs))} over the network (${fmt(one(feed['dual-cold'].elapsedMs), 1)} ms on loopback)`, place: 'above' },
    live('Tenderly alone', 'live-healthy-single', 'single', 'above'),
    // The Bun client run sits one request from the browser run; the shared label covers both.
    { label: 'Tenderly alone, Bun client', requests: one(feed['rpc-cold'].posts), unit: 'POST', found: one(feed['rpc-cold'].observed), verified: false,
      time: `${sec(one(rpcUnpaced(REMOTE_HOSTS[0] === 'bazzite' ? '' : REMOTE_HOSTS[0]).cold.map(row => row.busyMs)))} excluding pacing (${sec(one(feedSummary(REMOTE_HOSTS[0] === 'bazzite' ? '' : REMOTE_HOSTS[0])['rpc-cold'].elapsedMs))} paced)`, place: 'none' },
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
    text(20, 56, `logs accepted, of ${expected}`, 'small muted'),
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
  out.push(text(R, B + 40, 'seconds', 'small muted', 'end'));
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
  const summary = feedSummary();
  const log = feedBytesLog();
  const baseline = log.find(r => r.status === 'baseline')!;
  const kept = log.filter(r => r.status === 'keep');
  const best = kept.reduce((a, b) => (b.metric < a.metric ? b : a));
  const cold = (feedEvidence() as any).samples['dual-cold-1'].requests as any[];
  const rpc = (feedEvidence() as any).samples['rpc-cold-1'].requests as any[];
  const sum = (rows: any[]) => rows.reduce((a, r) => a + r.responseBytes, 0);
  const onePages = sum(cold.filter(r => r.operation === 'page' && r.source === 'feed-1'));
  if (onePages !== baseline.metric) throw new Error(`shared-feed: recorded pages ${onePages} differ from the search baseline ${baseline.metric}`);
  const one = (values: number[]) => median(values)!;
  const bars: [label: string, raw: number, gzip: number | null, cls: string][] = [
    ['RPC, cold', one(summary['rpc-cold'].responseBytes), null, 's2'],
    ['RPC, cold, eth_getLogs only', sum(rpc.filter(r => r.operation === 'eth_getLogs')), null, 's2'],
    ['Two feeds, cold', one(summary['dual-cold'].responseBytes), one(remoteSummary(REMOTE_HOSTS[0]!)['remote-cold'].wireBytes), 's1'],
    ['One feed, cold', baseline.metric, Number(baseline.metrics.cold_gzip_bytes), 's1'],
    ['One feed, cold, optimized', best.metric, Number(best.metrics.cold_gzip_bytes), 's3'],
    ['RPC, warm', one(summary['rpc-warm'].responseBytes), null, 's2'],
    ['Two feeds, warm', one(summary['dual-warm'].responseBytes), one(remoteSummary(REMOTE_HOSTS[0]!)['remote-warm'].wireBytes), 's1'],
  ];
  const W = 760, L = 230, R = 680, T = 76, rowH = 30, barH = 16;
  const max = Math.ceil(Math.max(...bars.map(b => b[1])) / 50000) * 50000;
  const xs = linearScale(0, max, L, R);
  const out: string[] = [
    text(20, 30, 'Response bytes: feeds vs RPC', 'title ink'),
    ...legend(20, 58, [['s2', 'RPC'], ['s1', 'feed'], ['s3', 'feed, optimized'], ['muted', 'gzip / as served']]),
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
    if (gzip !== null) out.push(rect(L, y + barH + 1, xs(gzip) - L, 5, 'muted', `${label}, gzip: ${fmt(gzip)} bytes`));
    out.push(text(xs(raw) + 8, y + barH - 2, kilo(raw), 'small ink'));
    y += rowH;
  }

  // Panel B: the keep/revert format search, one point per iteration.
  const top = B1 + 72, bottom = top + 150;
  const searchMax = Math.ceil(baseline.metric / 10000) * 10000;
  const ix = linearScale(0, log.length - 1, L, R);
  const iy = linearScale(0, searchMax, bottom, top);
  out.push(text(20, top - 22, 'Format search, one feed\'s cold pages', 'label ink'));
  for (const v of [0, searchMax / 2, searchMax]) {
    out.push(line(L, iy(v), R, iy(v), 'grid'));
    out.push(text(L - 10, iy(v) + 5, kilo(v), 'small muted', 'end'));
  }
  for (let t = 0; t < log.length; t += 5) out.push(text(ix(t), bottom + 20, `${t}`, 'small muted', 'middle'));
  out.push(line(L, bottom, R, bottom, 'axis'));
  out.push(text(R, bottom + 40, 'iteration', 'small muted', 'end'));
  // Step line through the best kept size so far; reverted tries are hollow.
  let d = '';
  let current = baseline.metric;
  log.forEach((r, i) => {
    if (r.status !== 'discard') current = r.metric;
    d += `${i === 0 ? 'M' : ' H'}${ix(i).toFixed(1)}${i === 0 ? `,${iy(current).toFixed(1)}` : ` V${iy(current).toFixed(1)}`}`;
  });
  out.push(`<path d="${d}" class="s3" style="fill: none" stroke-width="2"/>`);
  log.forEach((r, i) => {
    const tip = `${r.run}. ${r.description}: ${fmt(r.metric)} bytes, ${r.status}`;
    out.push(r.status === 'discard'
      ? circle(ix(i), iy(r.metric), 4.5, 'axis hollow', tip, ' stroke-width="2"')
      : circle(ix(i), iy(r.metric), 5, r.status === 'baseline' ? 's1' : 's3', tip));
  });
  out.push(text(ix(0) + 10, iy(baseline.metric) - 10, `baseline ${kilo(baseline.metric)}`, 'label ink'));
  out.push(text(ix(log.indexOf(best)), iy(best.metric) + 26, `best ${kilo(best.metric)}`, 'label ink', 'middle'));
  const rx = dotKey(L + 230, top - 22, 's3', 'kept', false, out);
  dotKey(rx, top - 22, 'axis', 'reverted', true, out);
  return svg(W, bottom + 56, 'Response bytes for feed pages and RPC payloads, with the format search', out);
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


function scanBudget(): string {
  const lines = machineLines(true);
  const W = 800, L = 96, T = 66, B = 320;
  const omr: [rate: number, label: string][] = [[PERFOMR2_DETECTOR_S_PER_MESSAGE, 'PerfOMR2 detector'], [DOS_PERFOMR_DETECTOR_S_PER_MESSAGE, 'DoS-PerfOMR detector']];
  const OMR_STYLE = ' stroke-width="1.5" stroke-dasharray="2 3"';
  const omrEnds = (y: (v: number) => number): EndLabel[] => [
    ...omr.map(([rate, label]) => [y(1e7 * rate), label, 'small muted', 'axis', OMR_STYLE] as EndLabel),
    [y(OMR_CLIENT_S), 'DoS-PerfOMR recipient', 'small muted', 'axis', OMR_STYLE]];
  const R = W - 20 - endLabelWidth([...drawRates([], lines, v => v, v => v, 1, 1), ...omrEnds(v => v)]);
  const x = logScale(1e-3, 1e7, L, R);
  const y = logScale(1e-5, 1e6, B, T);
  const out: string[] = [
    text(20, 30, 'CPU per day to scan every announcement', 'title ink'),
    text(20, 54, 'CPU seconds per day, log scale', 'small muted'),
  ];
  for (const d of x.decades.filter((_, i) => i % 2 === 0)) {
    out.push(line(x.scale(d), T, x.scale(d), B, 'grid'));
    out.push(text(x.scale(d), B + 20, decadeLabel(d), 'small muted', 'middle'));
  }
  for (const d of y.decades.filter((_, i) => i % 2 === 1)) {
    out.push(line(L, y.scale(d), R, y.scale(d), 'grid'));
    out.push(text(L - 8, y.scale(d) + 5, logTick(d), 'small muted', 'end'));
  }
  out.push(line(L, B, R, B, 'axis'), line(L, T, L, B, 'axis'));
  out.push(text(R, B + 40, 'announcements per day, log scale', 'small muted', 'end'));
  const plotStart = out.length;
  // Cited OMR costs for comparison (literature, not measured here), grey and dotted.
  for (const [rate] of omr) out.push(line(x.scale(1e-3), y.scale(1e-3 * rate), x.scale(1e7), y.scale(1e7 * rate), 'axis', OMR_STYLE));
  out.push(line(x.scale(1e-3), y.scale(OMR_CLIENT_S), x.scale(1e7), y.scale(OMR_CLIENT_S), 'axis', OMR_STYLE));
  const ends = [...drawRates(out, lines, x.scale, y.scale, 1e-3, 1e7), ...omrEnds(y.scale)];
  // Where the A76 lines pass DoS-PerfOMR's recipient time.
  const [a76, a76Fast] = lines.filter(l => l.machine === 'Cortex-A76');
  for (const [l, dx, dy, anchor] of [[a76!, -8, -10, 'end'], [a76Fast!, 10, 20, 'start']] as const) {
    const cross = OMR_CLIENT_S / l.rate;
    out.push(l.fastest
      ? circle(x.scale(cross), y.scale(OMR_CLIENT_S), 4, 's2 hollow', `A76 ${l.engine} scan passes DoS-PerfOMR recipient runtime at ${fmt(cross, 1)} announcements`, ' stroke-width="2"')
      : circle(x.scale(cross), y.scale(OMR_CLIENT_S), 4, 's2', `A76 ${l.engine} scan passes DoS-PerfOMR recipient runtime at ${fmt(cross, 1)} announcements`));
    out.push(text(x.scale(cross) + dx, y.scale(OMR_CLIENT_S) + dy, `~${fmt(Math.ceil(cross))}/day`, 'small ink gap', anchor, HALO));
  }
  clipSeries(out, plotStart, 'budget-plot', L, T, R, B);
  endLabels(out, ends, R, T);
  // Budget line (an assumption, not a measurement).
  const bx = x.scale(PHONE_BUDGET_PER_DAY);
  out.push(line(bx, T, bx, B, 'axis', ' stroke-width="1.5" stroke-dasharray="4 3"'));
  out.push(text(bx - 8, T + 16, `~${decadeLabel(PHONE_BUDGET_PER_DAY)}/day budget (assumed)`, 'small ink gap', 'end', HALO));
  // Real ERC-5564 rates per chain.
  const chains = chainVolume().map(c => [CHAIN_LABELS[c.chain]!, perMonth(bestRetrieval(c.chain)) / 30.44] as [string, number]);
  out.push(text(20, B + 72, 'Real chains, average announcements per day to date', 'label ink'));
  tickRow(out, x.scale, W, B + 98, 'ERC-5564 Announcer', chains.map(([chain, v]) =>
    [chain, v, fmt(v, v < 0.1 ? 3 : 2), `${chain}: ${fmt(v, 3)} announcements/day; A76 SDK CPU ${fmt(v * a76!.rate * 1000, 1)} ms/day`]));
  return svg(W, B + 180, 'CPU per day to scan announcements against real chain rates and a phone budget', out);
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
    out.push(text(W - 20, top + 16, c.combined ? `Umbra combined ${pct(c.combined.rate)}${c.eth?.sampled ? ` [${pct(c.combined.interval[0])}–${pct(c.combined.interval[1])}]` : ''}${study ? `, ${study}` : ''}` : study, 'small muted', 'end'));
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

export const FIGURES: Record<string, () => string> = {
  'scan-vs-volume.svg': scanVsVolume,
  'cold-start-requests.svg': coldStart,
  'paged-breakdown.svg': pagedBreakdown,
  'outcome-matrix.svg': outcomeMatrix,
  'cost-frontier.svg': costFrontier,
  'live-timeline.svg': liveTimeline,
  'feed-bytes.svg': feedBytes,
  'scan-budget.svg': scanBudget,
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
