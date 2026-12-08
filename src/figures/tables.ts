// `bun run tables`: regenerates result tables from data/ and writes them between
// `<!-- generated:NAME -->` and `<!-- /generated:NAME -->` markers in docs/*.md.
// Pass --check to fail instead of writing when a file would change.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import {
  CHAIN_LABELS, ROOT, browserSamples, num, pagedRepeat, pagedSingle, readCsv, readJson,
  bestRetrieval, chainBaseline, chainLatest, chainRetrieval, perMonth, refreshSnapshots, recoveryReference, recoveryRun, scanCost, scanEngines, perAnnouncement, engineHeadlines, runtimeHeadlines, runtimeEngines, runtimeRate, NODE_LTS, spreadOf, type FeedKey, type Row,
  spamCost, stealthGas, stealthSpends, omissionCause, freshness, liveWeek, realScan, benchResults, benchProxies, realTiming,
  senderLookup, SPAM_CHAIN_ORDER, nameLookup,
  seedDerive, seedRecovery, seedBase, seedWallets,
  backfillCost, recoveryRequestTime, RECOVERY_PACING_MS, seedRescan, seedCensus, publishLag, stealthFeeWindow, RESCAN_PACING_MS, feedVsRpc, fourthProvider, compareRounds, modes, COMPARE_FILES,
} from './data.ts';
import { SHORT_RUN_MS } from './data.ts';
import { DRAFT, META_BYTES } from '../scheme3/scheme3.ts';
import { feedBytes } from '../scheme3/feed-bytes.ts';
import { FRESHNESS_CHAINS } from '../freshness/run.ts';
import { MAX_REQUESTS } from '../freshness/live.ts';
import { ARMS } from '../shared-feed/compare.ts';
import type { Request } from '../shared-feed/remote-format.ts';

import { median } from '../shared/stats.ts';
import { answer as umbraAnswer, costTable as umbraCostTable, shapeTable as umbraShapeTable, roundTripTable as umbraRoundTripTable, why as umbraWhy, facts as umbraFacts } from '../umbra-cost/report.ts';
import { latestEntries } from '../sender-lookup/registry.ts';
import { caughtBy, countedText, loadReasks, loadRechecks, providerKey, reaskCounts, statePerMonth, vantageComparison, type Reask } from '../chain-volume/refresh-state.ts';
import { HOSTS, byMachine, entries, hostByLabel, hostName, hostOf, machineName, norm, runsOf, type Entry } from '../device-bench/recorded.ts';

// ---- formatting ---------------------------------------------------------------

/** `toFixed` rounding (on the binary value) with thousands separators. */
const fixed = (value: number, digits: number) => {
  const [whole, fraction] = value.toFixed(digits).split('.') as [string, string | undefined];
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return fraction === undefined ? grouped : `${grouped}.${fraction}`;
};
/** Shared-feed style: whole milliseconds from 1,000 up, one decimal below. */
const ms = (value: number) => fixed(value, value >= 1000 ? 0 : 1);
const range = (low: string, high: string, dash = '-') => `${low}${dash}${high}`;
const spread = (values: number[], digits: number, dash = '-') => {
  const s = spreadOf(values);
  return `${fixed(s.median, digits)} [${range(fixed(s.min, digits), fixed(s.max, digits), dash)}]`;
};

function table(header: string[], align: ('l' | 'r')[], rows: string[][]): string {
  return [
    `| ${header.join(' | ')} |`,
    `| ${align.map(a => (a === 'r' ? '---:' : '---')).join(' | ')} |`,
    ...rows.map(row => `| ${row.join(' | ')} |`),
  ].join('\n');
}

// ---- scan cost ----------------------------------------------------------------

const ENGINE_LABELS: Record<string, string> = {
  sdk: 'ScopeLift SDK', noble: '@noble/secp256k1 2.3.0, lean loop', curves: '@noble/curves 1.9.1', wasm: 'libsecp256k1 WASM', native: 'libsecp256k1 native',
};
const NODE_VERSIONS = ['26.13.1', '24.22.3', '22.23.5'];
const k = (n: number) => n >= 1e6 ? `${n / 1e6}M` : `${n / 1e3}k`;
function scanEnginesTable() {
  const rows = scanEngines(), runtimes = runtimeEngines();
  const hosts = ['bazzite', 'turing-node-1'];
  const sdk = hosts.map(host => perAnnouncement(rows, host, 'sdk', 1)!);
  // Rows from the runtime sessions divide by that session's Bun SDK run where one exists (the Cortex-A76's 10k), else the Bun headline.
  const session = hosts.map(host => runtimes.filter(r => r.host === host && r.runtime === 'Bun' && r.engine === 'sdk' && r.viewTag));
  const sessionBase = hosts.map((host, i) => session[i]!.length ? runtimeRate(runtimes, host, 'Bun', '1.4.4', 'sdk')! : sdk[i]!);
  const sizes = (host: string, runtime: string, version: string, engine: string) =>
    [...new Set(runtimes.filter(r => r.host === host && r.runtime === runtime && r.version === version && r.engine === engine && r.viewTag).map(r => r.count))];
  const out: string[][] = [];
  const push = (engine: string, runtime: string, threads: number, each: (number | null)[], fixtures: string[], inSession: boolean[]) => {
    if (each.every(value => value === null)) return;
    out.push([ENGINE_LABELS[engine]!, runtime, String(threads), fixtures.join(' / '),
      ...each.flatMap((value, i) => value === null ? ['-', '-'] : [fixed(value * 1e6, 1), `${fixed((inSession[i] ? sessionBase : sdk)[i]! / value, 2)}×`])]);
  };
  for (const engine of ['sdk', 'noble', 'curves', 'wasm', 'native']) {
    for (const threads of [1, 2, 4]) {
      const recorded = hosts.map(host => perAnnouncement(rows, host, engine, threads));
      const bun = recorded.map((value, i) => value ?? (threads === 1 ? runtimeRate(runtimes, hosts[i]!, 'Bun', '1.4.4', engine, true, sizes(hosts[i]!, 'Bun', '1.4.4', engine)[0]) : null));
      push(engine, 'Bun 1.4.4', threads, bun, hosts.map((host, i) => recorded[i] !== null ? '100k, 1M' : sizes(host, 'Bun', '1.4.4', engine).map(k).join(', ') || '-'), recorded.map(value => value === null));
    }
    // One row per fixture size, smallest first: the Cortex-A76 ran 10k and a 100k anchor.
    for (const version of NODE_VERSIONS) {
      const each = hosts.map(host => sizes(host, 'Node', version, engine).sort((x, y) => x - y));
      for (let j = 0; j < Math.max(...each.map(list => list.length)); j++) {
        push(engine, `Node ${version}`, 1, hosts.map((host, i) => each[i]![j] === undefined ? null : runtimeRate(runtimes, host, 'Node', version, engine, true, each[i]![j])),
          each.map(list => list[j] === undefined ? '-' : k(list[j]!)), hosts.map(() => true));
      }
    }
  }
  const notes = hosts.flatMap((host, i) => session[i]!.length === 0 ? [] : [`${hostName(host, 'short')}: Node rows and Bun rows without 1M divide by the Bun SDK run of their session, ${fixed(sessionBase[i]! * 1e6, 1)} µs at ${[...new Set(session[i]!.map(r => kilo(r.count)))].join(', ')}.`]);
  return [table(['Library', 'Runtime', 'Threads', 'Fixtures', `${hostName(hosts[0]!, 'short')}, µs`, 'Speed-up', `${hostName(hosts[1]!, 'short')}, µs`, 'Speed-up'],
    ['l', 'l', 'r', 'l', 'r', 'r', 'r', 'r'], out), ...notes].join('\n\n');
}

/** Outside rates split into what the JS engine, the library and the rest (CPU, VM, harness) contribute, from same-machine runs. */
function jsEnginesTable() {
  const rows = scanEngines(), runtimes = runtimeEngines();
  const { rates } = readJson('data/scan-cost/outside-rates.json') as { rates: Record<string, any>[] };
  const bun = perAnnouncement(rows, 'bazzite', 'sdk', 1)! * 1e3;
  const at = (host: string, version: string, engine: string) => {
    const counts = runtimes.filter(r => r.host === host && r.runtime === 'Node' && r.version === version && r.engine === engine).map(r => r.count);
    return runtimeRate(runtimes, host, 'Node', version, engine, true, Math.min(...counts))! * 1e3;
  };
  return table(['Outside rate', 'Their setup', 'Bun SDK, i7-13700K, ms', '× Node', '× library', 'Same runtime and library, i7-13700K, ms', 'Left to CPU and rest', 'Same, Cortex-A76, ms'],
    ['l', 'l', 'r', 'r', 'r', 'r', 'r', 'r'], rates.map(r => {
      const sdk = at('bazzite', r.node, 'sdk'), curves = at('bazzite', r.node, 'curves');
      return [`[${r.name}](${r.source}) ${fixed(r.ms, 2)} ms`, `Node ${r.node.split('.')[0]}, ${r.library}, ${r.cpu}, ${r.n}`, fixed(bun, 2),
        `${fixed(sdk / bun, 2)}×`, `${fixed(curves / sdk, 2)}×`, `${fixed(curves, 2)} (Node ${r.node})`, `${fixed(r.ms / curves, 2)}×`, fixed(at('turing-node-1', r.node, 'curves'), 2)];
    }));
}

/** The no-view-tag control, Hermes, and what Node and Hermes rates do to the Cortex-A76's 3-minute daily budget. */
function jsEnginesFacts() {
  const rt = runtimeEngines(), budget = 180;
  const ratio = (host: string, runtime: string, version: string, engine: string, count: number) => {
    const on = runtimeRate(rt, host, runtime, version, engine, true, count), off = runtimeRate(rt, host, runtime, version, engine, false, count);
    return on === null || off === null ? null : off / on;
  };
  const span = (host: string, count: number, engines: string[]) => {
    const xs = engines.flatMap(e => [['Bun', '1.4.4'], ['Node', NODE_LTS]].map(([r, v]) => ratio(host, r!, v!, e, count))).filter((x): x is number => x !== null);
    const [lo, hi] = [fixed(Math.min(...xs), 1), fixed(Math.max(...xs), 1)];
    return `${lo === hi ? lo : `${lo}–${hi}`}×`;
  };
  const hermes = benchProxies().filter(p => String(p.runtime).startsWith('hermes')), jscOff = benchProxies().filter(p => p.jit !== 'on' && p.jit !== 'none');
  const h = median(hermes.map(p => p.msPerAnnouncement))!, off = median(jscOff.map(p => p.msPerAnnouncement))!;
  const only = <T,>(xs: T[], what: string) => {
    const set = [...new Set(xs)];
    if (set.length !== 1) throw new Error(`js-engines: ${what} differs: ${set.join(', ')}`);
    return set[0]!;
  };
  const offRuns = only(rt.filter(r => (r.runtime === 'Bun' || r.version === NODE_LTS) && ['noble', 'curves', 'wasm', 'native'].includes(r.engine)).map(r => r.samples), 'runs per no-view-tag fixture');
  const hermesRuns = only(hermes.map(p => p.samples.length as number), 'Hermes runs'), hermesCount = only(hermes.map(p => p.count as number), 'Hermes fixture');
  const a76 = (runtime: string, version: string) => runtimeRate(rt, 'turing-node-1', runtime, version, 'sdk', true, 10000)! * 1e3;
  const bunA76 = runtimeHeadlines().find(x => x.host === 'turing-node-1' && x.runtime === 'Bun')!.sdk * 1e3;
  const perDay = (ms: number) => `~${kilo(Math.round(budget / (ms / 1000) / 100) * 100)}`;
  return [
    `- Without view tags every address must be derived, as Umbra's contract requires: the JS curves then take ${span('bazzite', 100000, ['noble', 'curves'])} and libsecp256k1 ${span('bazzite', 100000, ['wasm', 'native'])} the view-tag time on the i7-13700K (${span('turing-node-1', 10000, ['noble', 'curves'])} and ${span('turing-node-1', 10000, ['wasm', 'native'])} on the Cortex-A76), in Bun and Node ${NODE_LTS}, ${offRuns} runs per fixture; ERC-5564 says view tags save about 6×.`,
    `- [Hermes](https://github.com/facebook/hermes/blob/68272abc6b3079246c1972be443f595be07dde08/doc/Features.md) 1.0.0, React Native's engine, has BigInt, has no WebAssembly global, and its default build has no JIT: ${fixed(h, 1)} ms per announcement on the Cortex-A76 (${hermes.length} engines × ${hermesRuns} runs of ${n0(hermesCount)}), ${fixed(h / off, 1)}× JavaScriptCore with its JIT off ([device bench](device-bench.md)).`,
    `- Derived from those rates: the 3-minute Cortex-A76 [budget](../METHODS.md#decision-budgets) covers ${perDay(bunA76)} SDK scans a day in Bun, ${perDay(a76('Node', NODE_LTS))} in Node ${NODE_LTS} and ${perDay(h)} in Hermes. Node takes ${fixed(a76('Node', NODE_LTS) / a76('Bun', '1.4.4'), 2)}× Bun's time, both at 10k in one session.`,
  ].join('\n');
}

/** What the scan-engine cells rest on: runtime and its engine, the JS curve library, the days, and runs per cell. */
const ENGINE_SHORT: Record<string, string> = { sdk: 'SDK', noble: 'noble', wasm: 'WASM', native: 'native' };
function scanEnginesRuns() {
  const rows = scanEngines().filter(r => !r.run.startsWith('control'));
  const noble = readJson<{ dependencies: Record<string, string> }>('package.json').dependencies['@noble/secp256k1'];
  const runs = (engine: string, runtime: string) => {
    const per = [...new Set(rows.filter(r => r.engine === engine && r.threads === 1 && r.runtime === runtime).map(r => r.host))].map(host => {
      const mine = rows.filter(r => r.host === host && r.engine === engine && r.threads === 1 && r.runtime === runtime);
      const n = (count: number, c: string) => mine.filter(r => r.count === count && r.case === c).reduce((k, r) => k + r.samples, 0);
      return [...new Set(mine.map(r => r.count))].sort((a, b) => a - b).map(c => `${n(c, 'zero')} zero and ${n(c, 'sparse')} sparse at ${kilo(c)}`).join(', ');
    });
    const hosts = [...new Set(rows.filter(r => r.engine === engine && r.threads === 1 && r.runtime === runtime).map(r => r.host))];
    return new Set(per).size === 1 ? per[0]! : per.map((text, i) => `${text} (${hostName(hosts[i]!, 'short')})`).join('; ');
  };
  const runtimes = [...new Set(rows.map(r => r.runtime))];
  const per = (runtime: string) => {
    const each = ['sdk', 'noble', 'wasm', 'native'].map(e => [e, runs(e, runtime)] as const);
    const groups = new Map<string, string[]>();
    for (const [e, text] of each) groups.set(text, [...(groups.get(text) ?? []), ENGINE_SHORT[e]!]);
    return [...groups].map(([text, engines]) => `${list(engines)} ${text}`).join('; ');
  };
  const phone = phoneRun();
  return [...runtimes.map(r => `Runtime: ${r} (${jsEngine(r)}), ${days(...rows.filter(x => x.runtime === r).map(x => x.startedAt))}; the SDK and noble rows use \`@noble/secp256k1\` ${noble}. Runs per cell and host: ${per(r)}.`),
    `The README's ${phone.name} rate is ${phone.browser} (${jsEngine(phone.browser, phone.os)}), n=${phone.sdkRuns} at ${kilo(phone.sdkCount)}, ${phone.day} ([device bench](device-bench.md)).`].join('\n\n');
}

// ---- ERC-8441 scheme 3 ---------------------------------------------------------

const S3_ENGINES: Record<string, string> = { js: '@noble/curves 1.9.1 + @noble/post-quantum 0.7.1', wasm: 'tiny-secp256k1 + liboqs-js 0.15.1 (WASM)', native: 'secp256k1 N-API + node:crypto (OpenSSL 3.5)', rust: 'Rust reference 9e05321 (k256, ml-kem 0.3)' };
function scheme3Rows() {
  const base = 'data/scheme3/runs';
  return readdirSync(`${ROOT}${base}`).sort().flatMap(host => readFileSync(`${ROOT}${base}/${host}/samples.jsonl`, 'utf8').trim().split('\n').map(l => ({ host, ...JSON.parse(l) })));
}
/** When each host ran, from runs.json: run times where kept, else the commit that recorded the samples. */
function scheme3Runs() {
  return readdirSync(`${ROOT}data/scheme3/runs`).sort().map(host => {
    const runs = readJson(`data/scheme3/runs/${host}/runs.json`) as { startedAt?: string; finishedAt?: string; finishedBy?: string }[];
    const kept = runs.flatMap(r => [r.startedAt, r.finishedAt].filter((x): x is string => !!x));
    return `${hostName(host, 'short')} ${kept.length ? days(...kept) : `by ${days(...runs.map(r => r.finishedBy!))} (run times not kept)`}`;
  }).join(', ');
}
/** Samples per host, runtime, engine, scheme and fixture; throws unless every cell has the same count. */
function perCell(rows: Record<string, any>[]) {
  const n = new Set(Map.groupBy(rows, r => JSON.stringify([r.host, r.runtime, r.engine, r.scheme, r.case])).values().map(g => g.length));
  if (n.size !== 1) throw new Error(`scheme3: samples per cell differ: ${[...n].join(', ')}`);
  return [...n][0]!;
}
function scheme3Table() {
  const rows = scheme3Rows();
  const rate = (host: string, runtime: string, engine: string, scheme: number) => {
    const xs = rows.filter(r => r.host === host && r.runtime === runtime && r.engine === engine && r.scheme === scheme);
    if (xs.some(r => !r.verified)) throw new Error('scheme3: unverified sample');
    return xs.length ? { ms: median(['zero', 'sparse'].map(c => median(xs.filter(r => r.case === c).map(r => r.msPerAnnouncement))!).filter(x => x != null))!, n: xs.length } : null;
  };
  const keys = [...new Set(rows.map(r => JSON.stringify([r.host, r.runtime, r.engine])))].map(k => JSON.parse(k) as [string, string, string]);
  const order = (k: [string, string, string]) => [k[0], k[1].startsWith('rust') ? 'z' : k[1], Object.keys(S3_ENGINES).indexOf(k[2])].join('|');
  return table(['Host', 'Runtime', 'Engine', 'Scheme 1, µs', 'Scheme 3, µs', 'Scheme 3 / 1', 'Samples'], ['l', 'l', 'l', 'r', 'r', 'r', 'r'],
    keys.sort((a, b) => order(a).localeCompare(order(b))).map(([host, runtime, engine]) => {
      const one = rate(host, runtime, engine, 1), three = rate(host, runtime, engine, 3)!;
      return [hostName(host), engine === 'rust' ? 'Rust 1.91, release' : runtime.replace(/ \(V8 [^)]*\)/, '').replace(/^\w/, (c: string) => c.toUpperCase()), S3_ENGINES[engine]!, one ? fixed(one.ms * 1e3, 1) : '-', fixed(three.ms * 1e3, 1),
        one ? `${fixed(three.ms / one.ms, 2)}×` : '-', `${one ? one.n : 0} / ${three.n}`];
    })) + `\n\nDraft ${DRAFT.split('@')[1]!.slice(0, 7)} (${DRAFT}), ${scheme3Runs()}; ${list([...new Set(rows.map(r => kilo(r.count)))])} ${list([...new Set(rows.map(r => r.case as string))])} fixtures, ${perCell(rows)} fresh processes each; scheme 1 on the pinned [scan-cost](scan-cost.md) fixtures. JS engines hold the expanded decapsulation key; the Rust reference expands it from (d, z) per announcement, as its scanner does. Bun has no native ML-KEM.`;
}
function scheme3Facts() {
  const b = feedBytes(), regs3 = senderLookup().registrations.filter(r => r.schemeId === '3');
  const sizes = [...Map.groupBy(regs3, r => r.metaBytes)].sort(([x], [y]) => y - x)
    .map(([bytes, rs]) => bytes === META_BYTES ? `${rs.length} of this draft's ${n0(bytes)} B` : bytes === 0 ? `${rs.length} cleared` : `${rs.length} of ${n0(bytes)} B`);
  const budget = 60e6, cpu = 180;
  const a76 = scheme3Rows().filter(r => r.host.startsWith('turing') && r.scheme === 3);
  const best = (pred: (r: any) => boolean) => median(a76.filter(pred).map(r => r.msPerAnnouncement))!;
  const js = best(r => r.engine === 'js' && r.runtime.startsWith('bun')), fast = Math.min(...['native', 'rust'].map(e => best(r => r.engine === e)).filter(Number.isFinite));
  return [
    `- A scheme-3 announcement takes ${fixed(b.synthetic.raw, 0)} B raw and ${fixed(b.synthetic.gzip, 0)} B gzip in the [feed format](feed-format.md) (${b.synthetic.rows} seeded rows), against ${fixed(b.scheme1.raw, 0)} and ${fixed(b.scheme1.gzip, 0)} B for scheme 1 (${b.scheme1.rows} Ethereum rows). The 60 MB [feed budget](../METHODS.md#decision-budgets) at 2 × raw falls from ~${fixed(budget / 2 / b.scheme1.raw / 1e3, 0)}k to ~${fixed(budget / 2 / b.synthetic.raw / 1e3, 0)}k a day; the 3-minute Cortex-A76 CPU budget covers ~${fixed(cpu / js, 0)}k a day in pure JS (Bun) and ~${fixed(cpu / fast, 0)}k natively.`,
    `- The draft has no cheaper prefilter. Its view tag hashes the hybrid secret, so every announcement costs one ECDH and one decapsulation (§2.5, Rationale); a tag from the ECDH half alone would skip the KEM, but a quantum adversary could compute it.`,
    `- Sepolia feed A holds ${b.real.rows} scheme-3 announcements of ${n0(b.realLayout[0] + b.realLayout[1])} B (${fixed(b.real.raw, 0)} B raw in the feed) in the superseded layout (${b.realLayout[0]}-byte \`ephemeralPubKey\`, ${b.realLayout[1]}-byte metadata, vector V3-08), which a scanner of this draft skips; [sender lookup](sender-lookup.md) holds ${regs3.length} scheme-3 registrations: ${list(sizes)}.`,
  ].join('\n');
}

// ---- paged discovery ----------------------------------------------------------

const PAGED_HOST_LABELS: Record<string, string> = { bazzite: hostName('bazzite'), turing: `${hostName('turing')} nodes 1-3` };
const SINGLE_HOST: Record<string, string> = { bazzite: 'bazzite', turing: 'turing-node-1' };
const repeatSpread = (row: Row, metric: string, digits: number) => {
  const median = num(row[`${metric}Median`]);
  if (median === null) return '-';
  return `${fixed(median, digits)} [${fixed(num(row[`${metric}Min`])!, digits)}-${fixed(num(row[`${metric}Max`])!, digits)}]`;
};
function singleTotal(row: Row, digits: number) {
  const matches = pagedSingle().filter(s => s.host === SINGLE_HOST[row.host!] && s.count === row.count
    && s.scenario === row.scenario && s.profile === row.profile && s.pageBlocks === row.pageBlocks);
  if (matches.length !== 1) throw new Error(`paged-discovery: ${matches.length} single-run rows for ${JSON.stringify(row)}`);
  return fixed(Number(matches[0]!.totalS), digits);
}
function pagedColdTable() {
  const rows = pagedRepeat().filter(r => r.scenario === 'cold');
  return table(
    ['Host', 'Size', 'Profile', 'Page blocks', 'Network s', 'Scan s', 'Verify s', 'Total s', 'First match s', 'Wallet peak RSS MiB', 'Single-run total s'],
    ['l', 'r', 'l', 'r', 'r', 'r', 'r', 'r', 'r', 'r', 'r'],
    rows.map(r => [
      PAGED_HOST_LABELS[r.host!]!, `${fixed(Number(r.count), 0)}${r.matches === '0' ? ' (zero-match)' : ''}`, r.profile!, r.pageBlocks!,
      repeatSpread(r, 'networkS', 1), repeatSpread(r, 'scanS', 1), repeatSpread(r, 'verifyS', 2), repeatSpread(r, 'totalS', 1),
      repeatSpread(r, 'firstMatchS', 2), repeatSpread(r, 'peakRssMiB', 0), singleTotal(r, 1),
    ]));
}
function pagedCatchupTable() {
  const rows = pagedRepeat().filter(r => r.scenario === 'catchup');
  return table(['Host', 'History', 'Profile', 'Page blocks', 'Total s', 'Verify s', 'Single-run total s'],
    ['l', 'r', 'l', 'r', 'r', 'r', 'r'],
    rows.map(r => [PAGED_HOST_LABELS[r.host!]!, fixed(Number(r.count), 0), r.profile!, r.pageBlocks!,
      repeatSpread(r, 'totalS', 2), repeatSpread(r, 'verifyS', 2), singleTotal(r, 2)]));
}


// ---- chain volume -------------------------------------------------------------

// Curated text the recorded files do not carry: sources compared, dates, indexer notes.
const CHAIN_NOTES: Record<string, { sources: string; perMonth?: string; endpoints?: string; span?: string; indexers: string }> = {
  ethereum: { sources: 'Blockscout v2 = Routescan = RPC (2 endpoint sets)', perMonth: '30-36 in each of the last 3 months',
    indexers: 'Blockscout v2 OK (50/page); Routescan OK (100/page, ~441 blocks behind head); Blockscout etherscan-API timed out (90 s) or 429' },
  base: { sources: 'RPC only (matches both partial runs on their silent-free prefixes)', endpoints: 'on 2026-11-26, 3 of the 11 returned silent empty results',
    indexers: 'Blockscout: Cloudflare challenge (blocked); Basescan/Etherscan: key required' },
  arbitrum: { sources: 'RPC (2 endpoint sets agree)', indexers: 'Blockscout: Cloudflare challenge (blocked)' },
  optimism: { sources: 'Blockscout v2 = Blockscout etherscan-API = RPC', indexers: 'Blockscout (explorer.optimism.io) OK' },
  gnosis: { sources: 'RPC (2 endpoint sets agree)', indexers: 'Blockscout: Cloudflare challenge (blocked)' },
  polygon: { sources: 'RPC (2 endpoint sets agree)', indexers: 'Blockscout: Cloudflare challenge (blocked)' },
  sepolia: { sources: 'Routescan = RPC (2 endpoint sets); **Blockscout has 1,026**', span: 'ethereum-sepolia-rpc.publicnode.com',
    indexers: 'Blockscout v2 and etherscan-API: 13 missing; Routescan OK' },
};
function chainVolumeTable() {
  const summary = readCsv('data/chain-volume/summary.csv');
  const n = (value: number) => fixed(value, 0);
  const duration = (ms: number) => (ms < 100_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`);
  return table(['Chain', 'Deploy block', 'Announcements', 'First - last announcement', 'Per month (since first)',
    'Keyless endpoints: listed / probed / answered getLogs / full history', 'Max span of full-history endpoints, blocks: median [min-max]',
    'Best keyless cold start', 'Naive cold start (chainlist order)', 'Keyless indexers'],
  ['l', 'r', 'l', 'l', 'r', 'l', 'l', 'l', 'l', 'l'],
  summary.map(row => {
    const chain = row.chain!;
    const notes = CHAIN_NOTES[chain]!;
    const retrieve = (strategy: string) => chainRetrieval(chain, strategy);
    const parallel = retrieve('parallel');
    const best = bestRetrieval(chain);
    const naive = retrieve('list-order');
    const date = (time: string | null) => (time ? ` (${time.slice(0, 10)})` : '');
    // Span over endpoints that served the deploy block, as in report.ts; a flagged host is left out of the minimum only.
    const probes = readJson(`data/chain-volume/probe/${chain}.json`).endpoints.filter((p: any) => p.status === 'usable' && p.servesDeployBlock === true);
    const finite = probes.filter((p: any) => !p.range?.unbounded).map((p: any) => ({ host: p.host as string, span: p.range?.maxOk ?? 0 }));
    const whole = probes.length - finite.length;
    const min = Math.min(...finite.filter((p: any) => p.host !== notes.span).map((p: any) => p.span));
    const excluded = finite.find((p: any) => p.host === notes.span);
    const median = row.spanMedianFullArchive === 'whole history' ? 'whole history' : n(Number(row.spanMedianFullArchive));
    const span = `${median} [${n(min)} - ${whole ? 'whole history' : n(Math.max(...finite.map((p: any) => p.span)))}]`
      + (whole ? `; ${whole} took the whole history` : ' (none took the whole history)')
      + (excluded ? ` (one ${excluded.span}-block value excluded: a head-lag artifact, see caveats)` : '');
    const ok = (r: any) => `OK${parallel?.result.success && r === best ? ', parallel' : r.comparison?.exact ? ', exact' : ''}`;
    // A run that reached head but missed rows a later recheck found is incomplete, whatever its success flag says.
    const baselineRows = chainBaseline(chain);
    const rechecks = loadRechecks(`${ROOT}data/chain-volume`, chain).filter(r => r.status === 'agreed');
    const bestCell = baselineRows.rechecked
      ? `INCOMPLETE${parallel?.result.success ? ', parallel' : ''}: ${n(baselineRows.recorded)} of ${n(baselineRows.count)}, ${n(baselineRows.rechecked)} missing without an error; ${n(best.result.requests)} requests, ${duration(best.result.fetchMs)} of request time (${duration(best.result.totalMs)} paced), ${n(best.result.responseBytes / 1024)} KiB; recheck ${rechecks.map(r => r.measuredAt.slice(0, 10)).join(', ')}: ${n(rechecks.flatMap(r => r.sets).reduce((a, s) => a + s.requests, 0))} requests`
      : `${ok(best)}: ${n(best.result.requests)} requests, ${duration(best.result.fetchMs)} of request time (${duration(best.result.totalMs)} paced), ${n(best.result.responseBytes / 1024)} KiB`;
    const naiveCell = naive.result.success
      ? `${ok(naive)}: ${n(naive.result.requests)} requests, ${duration(naive.result.totalMs)} paced`
      : (() => {
        const stopped = Number(/at block (\d+)/.exec(naive.result.failure)![1]);
        const share = (stopped - naive.result.fromBlock) / (naive.result.toBlock - naive.result.fromBlock);
        return `FAILED: ${n(naive.result.requests)}-request budget spent at ${Math.round(share * 100)}% of history (${duration(naive.result.totalMs)} paced, ${n(naive.result.count)} announcements so far)`;
      })();
    // A recheck adds what the backfill missed (canonical/recheck-*.json); the run's own count stays in its cell.
    const baseline = baselineRows;
    const rechecked = baseline.rechecked ? `; ${n(baseline.recorded)} from the backfill + ${n(baseline.rechecked)} (recheck ${rechecks.map(r => r.measuredAt.slice(0, 10)).join(', ')})` : '';
    return [CHAIN_LABELS[chain]!, n(Number(row.deployBlock)), `**${n(baseline.count)}**: ${notes.sources}${rechecked}`,
      `${n(best.result.firstBlock)}${date(best.result.firstTime)} - ${n(best.result.lastBlock)}${date(best.result.lastTime)}`,
      `${(perMonth(best) * baseline.count / baseline.recorded).toFixed(1)}${notes.perMonth ? ` (${notes.perMonth})` : ''}`,
      `${row.endpointsListed} / ${row.endpointsProbed} / ${row.endpointsUsable} / ${row.endpointsFullArchive}${notes.endpoints ? ` (${notes.endpoints})` : ''}`,
      span, bestCell, naiveCell, notes.indexers];
  }));
}

// Weekly refresh: counts and rates move; everything in chainVolumeTable stays the 2026-11-26 recording.
const BASELINE_DATE = '2026-11-26';
const list = (items: string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);
function chainRefreshTable() {
  const latest = refreshSnapshots().at(-1);
  if (latest === undefined) return 'No refresh recorded yet.';
  const n = (value: number) => fixed(value, 0);
  const rows = table(['Chain', `Through the ${BASELINE_DATE} baseline block`, `Latest ${latest.date}`, 'Per month', 'Status', 'Feed check'], ['l', 'r', 'r', 'r', 'l', 'l'],
    Object.keys(CHAIN_LABELS).map(chain => {
      const state = chainLatest(chain);
      const rate = statePerMonth(state);
      const entry = state.latest;
      const status = entry === null || entry.date !== latest.date ? 'not run'
        : entry.status === 'agreed' ? (entry.reason ? `agree (${entry.reason})` : 'agree') : `held: ${entry.reason}`;
      // Against the feed's agreed rows, up to the lower checked block (refresh.ts reconcile); every run records one per chain.
      const check = latest.reconcile?.find(r => r.chain === chain);
      const feed = !check ? 'not run' : check.status === 'skipped' ? `skipped: ${check.reason}`
        : `${check.status === 'reconciled' ? 'same rows' : `DIFFERS: ${check.onlyFeed.length} only in the feed, ${check.onlyRefresh.length} only here`} through ${n(check.through!)}${check.behind ? ` (${check.behind > 0 ? 'feed' : 'refresh'} ${n(Math.abs(check.behind))} blocks behind)` : ''}`;
      return [CHAIN_LABELS[chain]!, n(chainBaseline(chain).count), n(state.count), rate === null ? '-' : rate.toFixed(1), status, feed];
    }));
  // Silent hosts of 2026-11-26, grouped by today's verdict and chain.
  // A host silent now that returned everything in the previous snapshot is silent again, not still silent.
  const before = refreshSnapshots().at(-2);
  const again = (c: { chain: string; host: string }) => before?.silent.some(p => p.chain === c.chain && p.host === c.host && p.verdict === 'returns all') ?? false;
  const hosts = (verdict: string, pick: (c: { chain: string; host: string }) => boolean = () => true) => {
    const byChain = new Map<string, string[]>();
    for (const c of latest.silent.filter(c => c.verdict === verdict && pick(c))) byChain.set(c.chain, [...(byChain.get(c.chain) ?? []), `\`${c.host}\``]);
    return [...byChain].map(([chain, names]) => `${CHAIN_LABELS[chain]} ${names.join(', ')}`).join('; ');
  };
  const lines: string[] = [];
  if (hosts('still silent', c => !again(c))) lines.push(`Still silent on ${latest.date}: ${hosts('still silent', c => !again(c))}.`);
  if (hosts('still silent', again)) lines.push(`Silent again on ${latest.date} after returning everything on ${before!.date}: ${hosts('still silent', again)}.`);
  // Dated by what caught each host (the consistency check or a re-ask), never by a fixed date.
  for (const c of latest.silent.filter(c => c.verdict === 'returns all')) lines.push(`${CHAIN_LABELS[c.chain]} \`${c.host}\` returned every known announcement this time, after empty answers in the ${caughtBy(c)}.`);
  // Intermittent hosts from a re-ask: counts, which a single verdict would flip week to week.
  for (const c of latest.silent.filter(c => c.verdict === 'counted')) {
    lines.push(`One ${CHAIN_LABELS[c.chain]} endpoint (caught by the ${caughtBy(c)}): ${countedText(c)}.`);
  }
  for (const verdict of ['errors', 'inconclusive']) if (hosts(verdict)) lines.push(`${hosts(verdict)}: ${verdict}.`);
  const { columns, rows: differing } = vantageComparison(refreshSnapshots());
  if (columns.length >= 2) lines.push(`${differing.length} endpoint ${differing.length === 1 ? 'check differs' : 'checks differ'} between ${list(columns.map(c => `${c.vantage} (${c.date})`))}.`);
  if (latest.feed) lines.push(`Feed check against the ${latest.feed}.`);
  // Per-endpoint lines live in each runner kind's newest snapshot that has them (older ones are trimmed).
  const whole = columns.length ? columns.map(c => c.date) : refreshSnapshots().filter(s => s.endpoints.length).slice(-1).map(s => s.date);
  if (whole.length) lines.push(`Detail per endpoint and vantage is in ${list(whole.map(d => `[${d}.jsonl](../data/chain-volume/refresh/${d}.jsonl)`))}.`);
  return `${rows}\n\n${lines.join(' ')}`;
}

/**
 * The re-ask in one line, no host named (the attribution is likely, not proven). Errors are not answers; a host with
 * none is untested. Windows only one host was asked are named as such.
 */
export function reaskLine(r: Reask): string {
  const tally = reaskCounts(r);
  const one = tally.missers.length === 1 ? tally.hosts.find(h => h.host === tally.missers[0])! : null;
  const others = tally.hosts.filter(h => h !== one && h.answered > 0);
  const untested = tally.hosts.filter(h => h.answered === 0);
  const fmtList = (ws: number[]) => ws.map(w => fixed(w, 0)).join(' and ');
  const elsewhere = new Set(tally.hosts.filter(h => h !== one).flatMap(h => h.windows));
  const oneOnly = one ? one.windows.filter(w => !elsewhere.has(w)) : [];
  const shared = [...new Set(tally.hosts.flatMap(h => h.windows))].filter(w => !oneOnly.includes(w)).sort((a, b) => a - b);
  const windows = `windows of ${fmtList(shared)} blocks${oneOnly.length ? ` (${fmtList(oneOnly)} for the one endpoint only)` : ''}`;
  const othersMissed = others.reduce((n, h) => n + h.nearMissed + h.elseMissed, 0);
  const operators = new Set(others.map(h => providerKey(h.host))).size;
  const cause = one
    ? `one endpoint answered short or empty in ${one.nearMissed} of ${one.nearAnswered} re-asks near the missed blocks (${one.elseMissed} of ${one.elseAnswered} elsewhere); ${others.length} other hosts (${operators} operators), ${others.reduce((n, h) => n + h.answered, 0)} answers, ${othersMissed ? `${othersMissed} short or empty` : 'none short or empty'}; likely cause, not proven`
    : tally.missers.length ? 'more than one host answered short or empty; cause not attributable' : 'no host answered short or empty; cause not attributable';
  const skipped = untested.map(h => `one host not tested (${h.errors} of ${h.errors} requests ${h.kinds})`).join(', ');
  return `${tally.hosts.length} hosts, ${windows}: ${cause}${skipped ? `; ${skipped}` : ''}`;
}

/**
 * Per chain with an agreed recheck: what the single keyless pass missed, how the recheck found it, and what a recorded
 * re-ask of the providers showed (reask/). The cause is named only as likely, and only when one host alone missed.
 */
function recheckFindings() {
  const dir = `${ROOT}data/chain-volume`;
  const lines = Object.keys(CHAIN_LABELS).flatMap(chain => {
    const rechecks = loadRechecks(dir, chain).filter(r => r.status === 'agreed');
    const b = chainBaseline(chain);
    if (!b.rechecked) return [];
    const ranges = rechecks.map(r => `${fixed(r.fromBlock, 0)}–${fixed(r.toBlock, 0)}`).join(', ');
    const head = `${CHAIN_LABELS[chain]}: the ${b.measuredAt.slice(0, 10)} keyless backfill missed ${fixed(b.rechecked, 0)} of ${fixed(b.count, 0)}; blocks ${ranges} came back empty without an error. `
      + `A recheck by two disjoint endpoint sets on ${rechecks.map(r => r.measuredAt.slice(0, 10)).join(', ')} found them (${rechecks.map(r => `[recheck](../data/chain-volume/canonical/recheck-${chain}-${r.fromBlock}-${r.toBlock}.json)`).join(', ')}). The backfill kept no per-window provider log.`;
    const reasks = loadReasks(dir, chain);
    if (!reasks.length) return [`${head} Cause not attributable.`];
    const r = reasks.at(-1)!;
    return [`${head} Re-asked on ${r.measuredAt.slice(0, 10)}, ${reaskLine(r)} ([re-ask](../data/chain-volume/reask/${chain}-${r.measuredAt.slice(0, 10)}.json)).`];
  });
  return lines.join('\n\n') || 'No recheck has changed a count.';
}

// ---- browser discovery --------------------------------------------------------

const BROWSER_ENDPOINTS: [string, string, string][] = [
  // [samples.csv endpoint, label, where a failing endpoint stopped]
  ['pocket', 'Pocket', ''],
  ['blockpi', 'BlockPI', ''],
  ['sentio', 'Sentio', ''],
  ['base', 'Base public RPC', 'on the first log page'],
  ['drpc', 'dRPC', 'on the first log page. The body reported a 100-block free-plan limit.'],
  ['blockscout', 'Blockscout RPC', 'on chain ID'],
];
function browserTable() {
  const samples = browserSamples();
  return table(['Endpoint', 'Completed', 'First fixture match (s)', 'Catch-up (s)', 'Browser fetch (s)', 'RPC calls', 'Real completeness'],
    ['l', 'r', 'r', 'r', 'r', 'r', 'l'],
    BROWSER_ENDPOINTS.map(([endpoint, label, where]) => {
      const rows = samples.filter(s => s.endpoint === endpoint);
      const complete = rows.filter(s => s.reachedHead === 'True' && s.exact === 'True');
      const pair = (field: string, digits: number) => {
        const values = (['fresh', 'resume'] as const).map(mode =>
          median(rows.filter(s => s.mode === mode).map(s => num(s[field])).filter((v): v is number => v !== null)));
        return values.some(v => v === null) ? '—' : values.map(v => (digits ? (v! / 1000).toFixed(digits) : String(v))).join(' / ');
      };
      const expected = rows[0]!.realExpected!;
      const failures = new Set(rows.filter(s => s.errorStatus).map(s => `HTTP ${s.errorStatus}`));
      const completeness = complete.length === rows.length
        ? `Exact ${expected}/${expected} in every run`
        : `${Math.max(...rows.map(s => Number(s.realObserved)))}/${expected} seen before ${[...failures].join(', ')} ${where}`;
      return [label, `${complete.length}/${rows.length}`, pair('firstFixtureMatchMs', 3), pair('catchUpMs', 3),
        pair('networkMs', 3), pair('requests', 0), completeness];
    }));
}

// ---- RPC recovery -------------------------------------------------------------

export const LIVE_RECOVERY: [string, string, string][] = [
  ['live-original-probe', 'probe', 'Daybreak, original-width diagnostic'],
  ['live-daybreak-single', 'single', 'Daybreak single'],
  ['live-daybreak-cross', 'cross', 'Daybreak + Tenderly, Sentio fallback'],
  ['live-healthy-single', 'single', 'Tenderly single'],
  ['live-healthy-cross', 'cross', 'Tenderly + Sentio, Pocket on standby'],
];
function recoveryLiveTable() {
  const { expected } = recoveryReference();
  const s = (ms: number) => `${(ms / 1000).toFixed(2)} s`;
  const rows = table(['Live strategy', 'Accepted / expected logs', 'RPC POSTs', 'Third-provider pages', 'Request time, summed', `Wall time, ≥${RECOVERY_PACING_MS} ms between requests`],
    ['l', 'r', 'r', 'r', 'r', 'r'],
    LIVE_RECOVERY.map(([name, mode, label]) => {
      const run = recoveryRun(name, mode);
      const busy = s(recoveryRequestTime(name, mode).requestMs);
      if (mode === 'probe') {
        const pages = readJson(`data/rpc-recovery/${name}-${mode}.json`).windows.length;
        return [label, `${run.observed} / ${expected} observed`, String(run.requests), String(run.fallbackWindows), busy, `${s(run.elapsedMs)} to probe ${pages} pages`];
      }
      return [label, `${run.observed} / ${expected}`, String(run.requests), String(run.fallbackWindows), busy, s(run.elapsedMs)];
    }));
  const single = recoveryRun('live-healthy-single', 'single');
  const dates = [...new Set(LIVE_RECOVERY.map(([name, mode]) => recoveryRequestTime(name, mode).startedAt.slice(0, 10)))].join(', ');
  return `${rows}\n\nOne run per strategy, ${dates}. On one provider the client's gap sets the wall time: ${single.requests} POSTs in a row wait at least ${single.requests - 1} × ${RECOVERY_PACING_MS} ms = ${((single.requests - 1) * RECOVERY_PACING_MS / 1000).toFixed(1)} s. Tenderly + Sentio is set by Sentio's request time; Daybreak + Tenderly by the gap plus ${recoveryRun('live-daybreak-cross', 'cross').fallbackWindows} Sentio fallback pages.`;
}
export const FAULTS: [string, string, string][] = [
  ['fixture-omission-single', 'single', 'Silent omission, single'],
  ['fixture-omission-cross', 'cross', 'Silent omission, cross-check'],
  ['fixture-shared-omission', 'cross', 'Shared silent omission, cross-check'],
  ['fixture-equal-count', 'cross', 'Equal counts with different identities'],
  ['fixture-error-single', 'single', 'HTTP 503, single'],
  ['fixture-error-cross', 'cross', 'HTTP 503, cross-check'],
  ['fixture-gate', 'cross', 'Mismatch with JSON-RPC error on fallback'],
  ['fixture-gate', 'resume', 'Resume after fallback recovers'],
];
function recoveryFaultTable() {
  return table(['Fixture', 'Committed windows', 'Missed in committed windows', 'Expected in pending windows', 'RPC POSTs', 'Third-provider pages', 'Elapsed'],
    ['l', 'r', 'r', 'r', 'r', 'r', 'r'],
    FAULTS.map(([name, mode, label]) => {
      const run = recoveryRun(name, mode);
      const suffix = run.stop ? ' to stop' : mode === 'resume' ? ' after resume' : '';
      return [label, String(run.finalNext), String(run.committedMissing), String(run.unprocessedExpected), String(run.requests),
        String(run.fallbackWindows), `${run.elapsedMs.toFixed(1)} ms${suffix}`];
    }));
}

// ---- shared feed --------------------------------------------------------------

/** Load during one session, worded for how it was measured. */
export function loadNote(d: ReturnType<typeof feedVsRpc>) {
  const all = Object.values(d.arms), loads = all.every(a => a.load) ? all.flatMap(a => a.load!) : null;
  if (!loads) return 'host load not recorded';
  const measure = (loads[0] as { measure?: string }).measure;
  const cpu = measure === 'interval' ? 'other node or bun processes used more than one core in a 2 s interval'
    : measure === 'lifetime' ? 'other node or bun processes averaged more than one core over their lifetime (ps pcpu)'
    : 'other node or bun processes used more than one core in a 5 s host-log reading taken outside the runner';
  return `1-minute load ${fixed(Math.min(...loads.map(l => l.maxLoad1)), 1)}–${fixed(Math.max(...loads.map(l => l.maxLoad1)), 1)}; in ${loads.filter(l => l.maxOtherCpuPct > 100).length} of ${loads.length} samples ${cpu}`;
}
const SESSIONS = [['modes', 'C'], ['same-basis', 'B'], ['all', 'A']] as const;
const ARM_SHORT: Record<string, string> = { feed: 'feeds at once', 'feed-seq': 'one feed host', 'feed-seq-jsd': 'jsDelivr', rpc: 'one RPC provider', 'rpc-3': 'three providers', 'rpc-cross': 'cross-check', full: 'full history' };
const PUBLISHED_FEED = 'https://raw.githubusercontent.com/';
const presentSessions = () => SESSIONS.filter(([s]) => existsSync(`${ROOT}${COMPARE_FILES[s]}`));
const secs = (ms: number, d = 1) => `${fixed(ms / 1000, d)} s`;
/** "k rounds a–b s, m rounds c–d s" when an arm's rounds split into two modes. */
function modeNote(values: number[]) {
  const m = modes(values);
  if (!m) return null;
  const span = (xs: number[]) => `${fixed(xs[0]! / 1000, xs.at(-1)! < 1000 ? 2 : 1)}–${secs(xs.at(-1)!, xs.at(-1)! < 1000 ? 2 : 1)}`;
  return `${m.fast.length} of ${values.length} rounds ${span(m.fast)}, ${m.slow.length} ${span(m.slow)}`;
}
/** What the recorded per-request details show about an arm's two modes: the CDN's own timer, its sites, addresses and cache status. */
function modeCause(own: { requestMs: number; requests: Request[] }[]) {
  const m = modes(own.map(r => r.requestMs));
  if (!m || !own.some(r => r.requests.some(q => q.detail))) return null;
  const side = (values: number[]) => own.filter(r => values.includes(r.requestMs)).flatMap(r => r.requests);
  const [fast, slow] = [side(m.fast), side(m.slow)];
  const ve = (rs: Request[]) => median(rs.map(q => Number(/VE(\d+)/.exec(String(q.detail?.['x-timer'] ?? ''))?.[1])).filter(Number.isFinite));
  const pops = (rs: Request[]) => new Set(rs.map(q => /-([A-Z]{3})$/.exec(q.servedBy ?? '')?.[1]).filter(Boolean));
  const addrs = (rs: Request[]) => new Set(rs.flatMap(q => ((q.detail?.addrs as string[] | undefined) ?? []).slice(0, 1)));
  const caches = new Set([...fast, ...slow].map(q => q.cache));
  const same = (a: Set<unknown>, b: Set<unknown>) => [...b].every(x => a.has(x));
  const fastVe = ve(fast), slowVe = ve(slow);
  if (fastVe === null || slowVe === null) return null;
  return ` (per GET, the CDN's own timer put a median ${fixed(slowVe, 0)} ms inside the edge in slow rounds against ${fixed(fastVe, 0)} ms; ${same(pops(fast), pops(slow)) && same(addrs(fast), addrs(slow)) ? 'both modes used the same edge sites and addresses' : 'the edge sites or addresses differed between modes'}, cache status ${list([...caches].map(String))})`;
}
/** Feed and RPC sessions: per arm the median [min-max] over complete rounds, and what each number includes. */
function feedVsRpcTable() {
  const known = recoveryReference().expected;
  const host = (u: string) => new URL(u).host;
  const sp = (x: number[]) => (x.every(Number.isFinite) ? `${ms(x[0]!)} [${ms(x[1]!)}–${ms(x[2]!)}]` : '-');
  const rows: string[][] = [], notes: string[] = [], split: string[] = [], short: string[] = [], received = new Map<string, Set<string>>();
  const reason = (stop: string) => stop.replace(/^Error: /, '').replace(/ failed: .*"message":"([^"]*)".*$/, ': $1').replace(/: requested \d+, earliest available (\d+)/, ' below $1');
  for (const [session, tag] of presentSessions()) {
    const d = feedVsRpc(session), rounds = compareRounds(session);
    for (const [arm, a] of Object.entries(d.arms)) {
      const hosts = arm === 'feed' ? d.urls.map(host).join(', ') : arm === 'full' ? host(PUBLISHED_FEED) : (a.endpoints as string[]).map(host).join(', ');
      rows.push([tag, ARMS[arm as keyof typeof ARMS].label, hosts, `${a.n} of ${a.n + a.incomplete.length}`, sp(a.elapsedMs), sp(a.requestMs), sp(a.scanVerifyMs),
        a.n ? fixed(a.requests[0]!, 0) : '-', a.n ? `${fixed(a.bytes[0]!, 0)} / ${a.wireBytes ? fixed(a.wireBytes[0]!, 0) : '-'}` : '-']);
      short.push(...a.incomplete.map((r: any) => `${tag} ${r.label} (${r.stop ? reason(r.stop) : `${r.observed} of ${known}`})`));
      const own = rounds.get(arm) ?? [];
      // Paced arms split on request time; the unpaced arms on wall time.
      const note = modeNote(own.map(r => (arm === 'feed' || arm === 'full' ? r.elapsedMs : r.requestMs)));
      if (note) split.push(`${tag} ${ARM_SHORT[arm]!}: ${note}${modeCause(own) ?? ''}`);
      for (const r of own.flatMap(x => x.requests)) if (r.encoding !== undefined) received.set(ARM_SHORT[arm]!, (received.get(ARM_SHORT[arm]!) ?? new Set()).add(r.encoding ?? 'uncompressed'));
    }
    notes.push(`${tag}: ${utc(String(d.startedAt))}, ${hostName(String(d.host))}${d.cpusAllowed ? `, CPUs ${d.cpusAllowed}` : ''}, ${d.rounds} rounds; ${loadNote(d)}.`);
    if (d.arms.full) notes.push(`${tag} full history: ${d.feedCommit ? `\`feed\` at ${d.feedCommit.slice(0, 7)}, ` : ''}both manifests, then pages from ${list(d.arms.full.pageSources!.map(x => x.replace('feed-', 'feed ').replace(/ ([ab])$/, (_, c: string) => ` ${c.toUpperCase()}`)))} only, one GET at a time.`);
  }
  const pacing = feedVsRpc('all').pacingMs;
  const c = fourthProvider(), recheck = refreshSnapshots().at(-1)?.date;
  const why = (text: string) => text.replace(/^.*"message":"pruned history unavailable: requested \d+, earliest available (\d+)".*$/, 'pruned below $1').replace(/^.*"message":"([^"]*?)(\.| on your).*$/, '$1');
  const failed = (c.candidates as Record<string, any>[]).map(x => `${x.host}: ${x.chainId !== 'ok' ? x.chainId : x.pinnedHead !== 'ok' ? why(x.pinnedHead)
    : x.failed ? `${why(x.firstError)}${x.tried ? ` after ${x.tried} windows` : ''}` : `${x.found} of ${known} without an error`}`);
  const enc = [...received].map(([arm, e]) => `${arm} ${list([...e])}`).join('; ');
  return `${table(['Session', 'Arm', 'Hosts', 'Complete rounds', 'Wall time, ms', 'Request time, summed, ms', 'Scan and verify, ms', 'Requests', 'Bytes: decoded / compressed body'],
    ['l', 'l', 'l', 'r', 'r', 'r', 'r', 'r', 'r'], rows)}\n\n`
    + `- Median [min–max] over complete rounds. ${notes.join(' ')}\n`
    + `- Wall time runs from an arm's first request to its last scan, scan and verify included. Request time sums each request from start to body read. Paced arms start requests to one host at least ${pacing} ms apart and a slower answer overlaps the next, so on several hosts the sum adds requests that ran together; the all-at-once arm is not paced. Paced arms ask for gzip or brotli; encodings received: ${enc}; the all-at-once arm takes the runtime's default, not recorded. Bytes are response bodies; headers and request bodies are not counted.\n`
    + (split.length ? `- Arms whose rounds split into two modes: ${split.join('; ')}.\n` : '')
    + `- ${short.length ? `Rounds that came back short or stopped, left out: ${short.join(', ')}.` : 'Every round found all known announcements.'} No fourth independent keyless provider served every window on ${c.measuredAt.slice(0, 10)} (${failed.join('; ')}${recheck ? `; compare the [${recheck} recheck](chain-volume.md#weekly-refresh)` : ''}). The RPC backfill of Base's full history is on [chain volume](chain-volume.md).`;
}

// ---- feed ---------------------------------------------------------------------

function feedBuildTable() {
  const report = (feed: string) => existsSync(`${ROOT}data/feed/build-${feed}.json`) ? readJson(`data/feed/build-${feed}.json`).chains as any[] : [];
  const builds = { a: report('a'), b: report('b') };
  const verify = readJson<any[]>('data/feed/verify.json');
  const rows = verify.map(result => {
    const side = (i: 0 | 1) => {
      const feed = i ? 'b' : 'a';
      if (result.finalized[i] === null) return null;
      const [head, ...lines] = readFileSync(`${ROOT}data/feed/${feed}/${result.chainId}.jsonl`, 'utf8').trim().split('\n');
      const manifest = JSON.parse(head!);
      const pages = (manifest.pages as { count: number }[]).filter(page => page.count > 0);
      const bodies = lines.map(line => Buffer.from(line));
      const built = builds[feed].find((chain: any) => chain.chain === result.chain);
      const requests: number[] | undefined = built?.requests;
      return { pages: `${pages.length} / ${manifest.pages.length}`, raw: bodies.reduce((sum, body) => sum + body.byteLength, 0),
        gzip: bodies.reduce((sum, body) => sum + gzipSync(body).byteLength, 0),
        requests: requests ? fixed(requests.reduce((x, y) => x + y, 0), 0) : '—' };
    };
    const [a, b] = [side(0), side(1)];
    const n = (v: number | null) => v === null ? 'pending' : fixed(v, 0);
    const agreed = result.pending ? 'pending' : result.disagreement === null ? fixed(result.agreedTo, 0)
      : `${fixed(result.agreedTo, 0)}, then ${result.disagreement.reason} differs`;
    const shown = a ?? b;
    return [CHAIN_LABELS[result.chain]!, `${n(result.announcements[0])} / ${n(result.announcements[1])}`,
      `${n(result.finalized[0])} / ${n(result.finalized[1])}`, shown ? shown.pages.replace(' / ', ' of ') : 'pending',
      shown ? `${fixed(shown.raw / 1000, 1)} / ${fixed(shown.gzip / 1000, 1)}` : 'pending',
      `${a?.requests ?? 'pending'} / ${b?.requests ?? 'pending'}`, agreed];
  });
  return table(['Chain', 'Announcements, A / B', 'Finalized block, A / B', 'Non-empty pages', 'Page kB, raw / gzip',
    'Build requests, A / B', 'Agreed through block'], ['l', 'r', 'r', 'r', 'r', 'r', 'l'], rows);
}

// ---- README summary tables ----------------------------------------------------

/** The JavaScript engine under each runtime or desktop browser; every browser on iOS runs JavaScriptCore. Unmapped names throw. */
export const JS_ENGINE: Record<string, string> = {
  Bun: 'JavaScriptCore', Node: 'V8', Deno: 'V8', Chrome: 'V8', Chromium: 'V8', Edge: 'V8', Firefox: 'SpiderMonkey', Safari: 'JavaScriptCore',
};
export function jsEngine(runtime: string, os = '') {
  if (/\b(iOS|iPadOS|iPhone)\b/i.test(os)) return 'JavaScriptCore';
  const engine = JS_ENGINE[runtime];
  if (!engine) throw new Error(`findings: no JavaScript engine recorded for ${runtime} on ${os || 'a host'}`);
  return engine;
}
/** A day, or the first and last of several, from ISO times. */
export function days(...isos: string[]) {
  const d = [...new Set(isos.map(i => i.slice(0, 10)))].sort();
  const [a, b] = [d[0]!, d.at(-1)!];
  return d.length === 1 ? a : a.slice(0, 8) === b.slice(0, 8) ? `${a} to ${b.slice(8)}` : `${a} to ${b}`;
}
export const kilo = (n: number) => (n % 1e6 === 0 ? `${n / 1e6}M` : n % 1000 === 0 ? `${n / 1000}k` : fixed(n, 0));
/** The phone reference: its fastest browser entry with both an SDK and a WASM rate, the SDK run count and size, the OS and the day. */
export function phoneRun() {
  const label = HOSTS.find(h => h.browser && h.reference)!;
  const e = entries(benchResults()).find(x => hostOf(x.device)?.label === label.label && x.jit === 'on' && x.ms.sdk !== undefined && x.ms.wasm !== undefined);
  if (!e) throw new Error(`findings: no ${label.name} entry with both SDK and WASM rates`);
  const browser = e.browser.replace(/\s*\d[\d.]*.*$/, '');
  const runs = benchResults().flatMap(runsOf).filter(r => hostOf(r.device)?.label === label.label && r.jit === 'on' && r.engine === 'sdk' && r.browser.replace(/\s*\d[\d.]*.*$/, '') === browser);
  // The rate is the longest SDK run (entries()), so n counts the runs of that size.
  const size = Math.max(...runs.map(r => r.count)), behind = runs.filter(r => r.count === size);
  return { name: label.short, browser, os: String(e.os ?? ''), sdk: e.ms.sdk!, wasm: e.ms.wasm!, sdkRuns: behind.length, sdkCount: size,
    day: days(...behind.map(r => String(r.startedAt))) };
}
/** Finding 1: every SDK rate with its machine in the runtime each shares an engine with; runtime, dates and runs are on the scan-cost page. */
export function scanFinding() {
  const phone = phoneRun();
  const rows = [...runtimeHeadlines().filter(h => h.runtime === 'Bun').map(h => ({ machine: hostByLabel(h.host)!.short, engine: jsEngine(h.runtime), sdk: h.sdk * 1e3 })),
    { machine: phone.name, engine: jsEngine(phone.browser, phone.os), sdk: phone.sdk }];
  const one = new Set(rows.map(r => r.engine)).size === 1;
  const rates = rows.map(r => `${fixed(r.sdk, 2)} ms (${r.machine}${one ? '' : `, ${r.engine}`})`);
  return `ScopeLift SDK scan per announcement: ${rates.join(', ')}${one ? `, all ${rows[0]!.engine}` : ''} ([scan cost](docs/scan-cost.md)).`;
}
/** Finding 4: the interleaved session; arms, n, providers and dates are on the shared-feed page. */
function replayFinding(windows: number) {
  // The session with the most rounds of the same-basis pair; a feed arm with two modes prints both.
  const [session] = presentSessions().find(([x]) => feedVsRpc(x).arms['feed-seq'] && feedVsRpc(x).arms.rpc)!;
  const b = feedVsRpc(session), rounds = compareRounds(session), a = feedVsRpc('all').arms.feed!;
  const feedMs = (rounds.get('feed-seq') ?? []).map(r => r.requestMs), m = modes(feedMs);
  const feed = m ? `${fixed(median(m.fast)! / 1000, 1)}–${secs(median(m.slow)!)}` : secs(b.arms['feed-seq']!.requestMs[0]!);
  return `${windows} Base windows, sequential: feed ${feed}, RPC ${secs(b.arms.rpc!.requestMs[0]!)} request time; both feeds at once: ${secs(a.elapsedMs[0]!, 2)} wall ([shared feed](docs/shared-feed.md#feed-against-live-rpc)).`;
}
/** README findings: the claim, its number and the words that stop it being misread; each links to the page that dates it and gives its sample size. */
export function findings(): string[] {
  const b = backfillCost('base');
  const { expected, windows } = recoveryReference();
  const daybreak = recoveryRun('live-daybreak-single', 'single'), cross = recoveryRun('live-daybreak-cross', 'cross');
  const seed = seedRecovery();
  const priced = spamCost().chains.filter(c => c.usdPerAnnouncement !== null), dearest = [...priced].sort((x, y) => y.usdPerAnnouncement! - x.usdPerAnnouncement!)[0]!;
  const { endpoints } = senderLookup();
  const sum = (k: 'correct' | 'error' | 'wrong' | 'empty') => endpoints.reduce((n, e) => n + e[k], 0);
  const w = stealthFeeWindow();
  const spends = stealthSpends().filter(r => r.kind === 'erc5564' && r.route !== 'unspent');
  return [
    scanFinding(),
    `${fixed(b.requests, 0)} requests and ${fixed(b.requestMs / 60_000, 0)} min of request time to backfill Base over keyless RPC ([chain volume](docs/chain-volume.md)).`,
    `Daybreak returned ${daybreak.observed} of ${expected} known Base announcements without an error; a cross-check found ${cross.observed === expected ? `all ${expected}` : cross.observed} ([RPC recovery](docs/rpc-recovery.md)).`,
    replayFinding(windows),
    `$${fixed(1e6 * dearest.usdPerAnnouncement!, 0)} a day buys 1M spam announcements on the dearest mainnet ([spam cost](docs/spam-cost.md)).`,
    `${fixed(sum('wrong') + sum('empty'), 0)} wrong answers in ${fixed(sum('correct'), 0)} ERC-6538 lookups from ${endpoints.filter(e => e.error < e.calls).length} keyless endpoints ([sender lookup](docs/sender-lookup.md)).`,
    `Stealth-address gas adds ${w.usd < 0.02 ? 'under two cents' : `$${w.usd.toFixed(4)}`} over a token transfer; ${spends.filter(r => r.link).length} of ${spends.length} spends link to a known address ([stealth gas](docs/stealth-gas.md)).`,
    `Seed-only restore reads both feeds in ${fixed(seed.reduce((n, c) => n + c.feed.requests, 0), 0)} GETs; unannounced tokens need a log rescan, ${fixed(seedRescan().requests, 0)} requests for the oldest Base address ([seed recovery](docs/seed-recovery.md)).`,
    nameFinding(),
    `The feeds' agreed block trailed mainnet heads by a median ${hours(liveBehind())} over a live week ([freshness](docs/freshness.md#live-week)).`,
  ];
}
/** Finding 9: the replayed SDK sequence for a name with no entry against its five chains batched, both measured on the SDK's endpoints. */
function nameFinding() {
  const { replay, five } = keylessCost();
  return `Replayed SDK lookup of a name with no entry: ${n0(replay.requests)} requests in ${n0(replay.roundTrips)} round trips; its five chains batched: ${n0(five.requests)} in ${n0(five.roundTrips)} ([name lookup](docs/name-lookup.md)).`;
}
const findingsList = () => findings().map((f, i) => `${i + 1}. ${f}`).join('\n');
function decision() {
  const lag = publishLag(), worst = Math.max(...cycleEnds(), ...lag.snapshots.flatMap(sn => Object.entries(sn.chains).filter(([k]) => k !== 'sepolia').map(([, v]) => v.secondsBehind)));
  return ['> **No OMR for ERC-5564 yet.** Wallets fetch a public feed, scan locally, and advance when two feeds agree; at current volume OMR costs servers more than it saves phones.\\',
    `> The published feed ran ${worst >= 3600 ? 'hours' : 'minutes'} behind head; ${liveTail()} ([freshness](docs/freshness.md)).\\`,
    '> [Decision](docs/shared-feed.md#decision)'].join('\n');
}

// ---- writer -------------------------------------------------------------------

// ---- spam cost ------------------------------------------------------------------

const gwei = (wei: number) => {
  const g = wei / 1e9;
  return g === 0 ? '0' : g >= 1 ? fixed(g, 0) : g >= 0.001 ? fixed(g, 3) : g.toExponential(1);
};
const usd = (value: number) => (value >= 100 ? `$${fixed(value, 0)}` : value >= 1 ? `$${fixed(value, 2)}` : value >= 0.01 ? `$${fixed(value, 2)}` : `<$0.01`);
function spamTable() {
  const { chains } = spamCost();
  return table(['Chain', 'Gas, direct / batched', 'Base + p10 tip (gwei)', 'Native (USD)', '100k/day', '1M/day', 'Block gas at 1M/day'],
    ['l', 'r', 'r', 'r', 'r', 'r', 'r'],
    chains.map(c => [CHAIN_LABELS[c.chain]!, `${fixed(c.directGas, 0)} / ${fixed(c.batchedGas, 0)}`,
      `${gwei(c.baseFeeWei)} + ${gwei(c.tipWei)}`,
      c.native ? `${c.native} ${c.nativeUsd! >= 1 ? fixed(c.nativeUsd!, 2) : fixed(c.nativeUsd!, 3)}` : 'testnet',
      c.usdPerAnnouncement === null ? 'free' : usd(1e5 * c.usdPerAnnouncement),
      c.usdPerAnnouncement === null ? 'free' : usd(1e6 * c.usdPerAnnouncement),
      c.blockShareAt1M === null ? '—' : `${100 * c.blockShareAt1M >= 0.1 ? fixed(100 * c.blockShareAt1M, 1) : (100 * c.blockShareAt1M).toPrecision(1)}%`]));
}

// ---- stealth gas ------------------------------------------------------------------

const STEALTH_ROWS = [
  { option: 'Fund from another address (ERC-20)', key: 'fund', later: null, live: null, learns: 'Everyone, from the public funding transfer', seen: ['funded'], umbraSeen: ['funded'] },
  { option: 'Umbra relayer (tokens paid through Umbra)', key: 'umbra', later: null, live: 'umbra', learns: 'Relayer: IP, timing, destination', seen: null, umbraSeen: ['relayed'] },
  { option: 'Permit relayer (ERC-2612; Permit2 needs ETH first)', key: 'permit', later: null, live: 'permit', learns: 'Relayer: IP, timing, destination', seen: ['relayed'], umbraSeen: null },
  { option: 'EIP-7702 + Circle paymaster, fee in USDC', key: 'aaCircle', later: 'aaCircleLater', live: '4337', learns: 'Bundler, paymaster; delegate names the wallet', seen: ['4337', '7702'], umbraSeen: null },
  { option: 'Spend received ETH (ETH only)', key: null, later: null, live: null, learns: 'An exchange, if sent there', seen: ['own-eth'], umbraSeen: null },
] as const;
const cents = (value: number) => (value === 0 ? '$0' : value >= 0.1 ? `$${fixed(value, 2)}` : `$${value.toFixed(4)}`);
const tx = (label: string, hash: string) => `[${label}](https://sepolia.etherscan.io/tx/${hash})`;
const usdc = (units: string | number, digits: number) => `${fixed(Number(units) / 1e6, digits)} USDC`;
/** Distinct recorded payers, or null when the rows record none (Umbra spends carry no payer). */
export function payerCount(rows: { payer?: string | null | undefined }[]) {
  const p = new Set(rows.map(r => r.payer).filter((x): x is string => typeof x === 'string' && x.length > 0));
  return p.size === 0 ? null : p.size;
}
const payers = (rows: { payer?: string | null | undefined }[]) => { const n = payerCount(rows); return n === null ? '' : ` (${n} payer${n === 1 ? '' : 's'})`; };
function stealthGasTable() {
  const eth = stealthGas().find(c => c.chain === 'ethereum')!;
  const spends = stealthSpends().filter(r => r.route !== 'unspent');
  /** Spends on these routes (payers), linked by this study's rules, and by Kovács and Seres 6.1 and 6.2 alone. */
  const count = (kind: string, label: string, routes: readonly string[] | null) => {
    if (!routes) return null;
    const of = spends.filter(r => r.kind === kind), hit = of.filter(r => routes.includes(r.route));
    return { seen: `${label} ${hit.length} of ${of.length}${payers(hit)}`, ours: `${label} ${hit.filter(r => r.link).length}`, study: `${label} ${hit.filter(r => r.study).length}` };
  };
  const cells = (row: { seen: readonly string[] | null; umbraSeen: readonly string[] | null }) => {
    const c = [count('erc5564', 'ERC-5564', row.seen), count('umbra', 'Umbra', row.umbraSeen)].filter(x => x !== null);
    return c.length ? (['seen', 'ours', 'study'] as const).map(k => c.map(x => x[k]).join('; ')) : ['-', '-', '-'];
  };
  const all = (kind: string, label: string) => { const of = spends.filter(r => r.kind === kind);
    return { seen: `${label} ${of.length}${payers(of)}`, ours: `${label} ${of.filter(r => r.link).length}`, study: `${label} ${of.filter(r => r.study).length}` }; };
  const live = (test: string) => readJson(`data/stealth-gas/sepolia-${test}.json`);
  const liveCell: Record<string, () => string> = {
    umbra: () => { const u = live('umbra'); return `${usdc(u.sponsorFee, 4)}, ${tx('tx', u.tx)}`; },
    permit: () => { const p = live('permit'); return `${usdc(p.usdcFee, 2)}, self-run, ${tx('tx', p.relayed[0].hash)}`; },
    '4337': () => { const a = live('4337'), c = live('4337-network-fee-candide');
      return `${usdc(a.usdcFee, 2)} via Pimlico ${tx('tx', a.tx)}; ${usdc(c.usdcFee, 6)} via Candide ${tx('tx', c.tx)}`; },
  };
  const [e, u] = [all('erc5564', 'ERC-5564'), all('umbra', 'Umbra')];
  return table(['Option', 'Extra gas, fee on Ethereum', 'Live on Sepolia', 'Who learns the link (inferred)', 'Spends seen on chain', 'Linked, our rules', 'Linked, 6.1 and 6.2 only'],
    ['l', 'r', 'l', 'l', 'l', 'l', 'l'],
    [...STEALTH_ROWS.map(row => {
      const extra = (key: string | null) => (key ? eth.extra[key as keyof typeof eth.extra]! : { gas: 0, usd: 0 });
      const gas = `${fixed(extra(row.key).gas, 0)}${row.later ? ` (${fixed(extra(row.later).gas, 0)} later)` : ''}, ${cents(extra(row.key).usd!)}`;
      return [row.option, gas, row.live ? liveCell[row.live]!() : '-', row.learns, ...cells(row)];
    }), ['All spends, any route', '-', '-', '-', `${e.seen}; ${u.seen}`, `${e.ours}; ${u.ours}`, `${e.study}; ${u.study}`]]);
}

/** The answer's fee line and the relayed-spend line, from the same data as the table. */
function stealthFacts() {
  const w = stealthFeeWindow(), g = (wei: number) => fixed(wei / 1e9, 3);
  const spends = stealthSpends().filter(r => r.kind === 'erc5564' && r.route !== 'unspent');
  const relayed = spends.filter(r => r.route === 'relayed'), onBase = relayed.filter(r => r.chain === 'base');
  const payers = new Map<string, number>();
  for (const r of spends) payers.set(r.payer!, (payers.get(r.payer!) ?? 0) + 1);
  const top = Math.max(...payers.values()), submitted = spends.filter(r => r.link === 'payer submits').length;
  const byPayer = [...payers.keys()].map(p => spends.filter(r => r.payer === p));
  const heads = Object.values(readJson<Record<string, { time: string }>>('data/stealth-gas/heads-usage.json')).map(h => h.time);
  return [
    `- Fees: Ethereum on ${days(w.measuredAt)}, median of ${fixed(w.blocks, 0)} blocks (${g(w.medianWei)} gwei, ETH $${fixed(w.ethUsd, 0)}). The dearest option costs $${w.fullUsd.toFixed(4)} in full and $${w.usd.toFixed(4)} over a plain token transfer; that extra passes two cents above ${g(w.capWei)} gwei, and the window ran ${g(w.minWei)}–${g(w.maxWei)} gwei, under it in ${fixed(w.under, 0)} of ${fixed(w.blocks, 0)} blocks.`,
    `- The ${spends.length} ERC-5564 spends (to ${days(...heads)}) come from ${payers.size} payers, one with ${top}; ${byPayer.filter(g => g.some(r => r.link)).length} payers have a linked spend under our rules and ${byPayer.filter(g => g.some(r => r.study)).length} under 6.1 and 6.2, and ${submitted} spends count as linked only because the payer submitted them. Of ${relayed.length} relayed spends, ${onBase.length} are on Base and the payer submitted ${onBase.filter(r => r.payerSubmitted).length} of those.`,
  ].join('\n');
}

// ---- omission cause -------------------------------------------------------------

const OMISSION_CLASS: Record<string, string> = {
  'base.daybreak-rpc.network': 'No receipts or logs: headers only, `[]` for every filter, `block not found` by hash',
  'rpc.degenprotocol.io': 'Intermittent: one pass drops the 1- and 50-block answers, keeps the 1,000-block one',
  'rpc.baseazul.dev': 'Pruned below block 62.5M, served as `[]`, an error or a partial answer',
  'public.1rpc.io': 'Filter bug: `[]` for one block, found in 50 blocks; receipts and canaries vary',
};
function omissionTable() {
  return table(['Provider', 'Known announcements omitted', 'Receipt missing', 'Omissions with an empty Transfer canary', 'Found by another query', 'Class'],
    ['l', 'r', 'r', 'r', 'r', 'l'],
    omissionCause().map(r => [`${r.host} (${CHAIN_LABELS[r.chain]})`, `${r.omitted}/${r.probes}`, `${r.noReceipt}/${r.probes}`,
      `${r.caught}/${r.omitted}`, `${r.otherSizes}/${r.omitted}`, OMISSION_CLASS[r.host] ?? '?']));
}

// ---- freshness ------------------------------------------------------------------

const minSec = (s: number | null) => (s === null ? '-' : s >= 120 ? `${fixed(s / 60, 1)} min` : `${fixed(s, 0)} s`);
function freshnessTable() {
  return table(['Chain', 'RPC-only and hybrid: mined to seen', 'Feed-only: mined to finalized, median [max]', 'Tail blocks from finalized', 'Tail requests / bytes per poll', 'Reorged heads', 'Samples'],
    ['l', 'r', 'r', 'r', 'r', 'r', 'r'],
    freshness().map(f => [CHAIN_LABELS[f.chain]!, minSec(f.headAgeS), `${minSec(f.finalMedianS)} [${minSec(f.finalMaxS)}]`,
      fixed(f.tailBlocks, 0), `${fixed(f.tailRequests, 0)} / ${fixed(f.tailBytes, 0)}`, String(f.reorgs), `${f.samples}${f.errors ? ` (+${f.errors} failed)` : ''}`]));
}

const hours = (s: number) => `${fixed(s / 3600, 1)} h`;
const utc = (iso: string) => { const d = new Date(iso).toISOString(); return `${d.slice(0, 10)} ${d.slice(11, 16)} UTC`; };
const hRange = (xs: number[]) => `${fixed(Math.min(...xs) / 3600, 1)}–${hours(Math.max(...xs))}`;
/** Mainnet staleness on the branch just before each next commit. */
export function cycleEnds() {
  const lag = publishLag();
  return lag.chains.filter(c => c.chain !== 'sepolia').flatMap(c => c.beforeNext);
}
function freshnessFacts() {
  const f = freshness(), lag = publishLag(), span = FRESHNESS_CHAINS.base!.maxSpan;
  const mainnets = lag.chains.filter(c => c.chain !== 'sepolia'), sepolia = lag.chains.find(c => c.chain === 'sepolia');
  const fresh = mainnets.flatMap(c => c.atCommit.filter((_, i) => !c.stuck[i]));
  const stuck = mainnets.flatMap(c => c.stuck.flatMap((x, i) => (x ? [`${CHAIN_LABELS[c.chain]} at ${utc(lag.commits[i]!.at)}`] : [])));
  const cdn = lag.snapshots.filter(x => x.host === 'jsdelivr'), cdnMain = cdn.flatMap(x => Object.entries(x.chains).filter(([k]) => k !== 'sepolia').map(([, v]) => v.secondsBehind));
  const worst = [...lag.snapshots].sort((a, b) => b.chains.base!.blocksBehind - a.chains.base!.blocksBehind)[0]!, base = worst.chains.base!;
  const polls = f.reduce((n, c) => n + c.tailPolls, 0), logs = f.reduce((n, c) => n + c.tailLogs, 0);
  const steps = f.map(c => c.steps);
  const mins = (xs: number[]) => `${fixed(Math.min(...xs) / 60, 0)}–${fixed(Math.max(...xs) / 60, 0)} min`;
  return [
    `- Headers: ${utc(f[0]!.from).replace(' UTC', '')}–${new Date(f[0]!.to).toISOString().slice(11, 16)} UTC, one keyless endpoint per chain, a sample every 12 s; finality medians rest on ${Math.min(...steps)} to ${Math.max(...steps)} steps per chain. The tail returned ${logs === 0 ? 'no' : fixed(logs, 0)} announcement${logs === 1 ? '' : 's'} in ${fixed(polls, 0)} polls.`,
    `- Publishing: ${lag.commits.length} \`feed\` commits from ${utc(lag.commits[0]!.at)} to ${utc(lag.commits.at(-1)!.at)}, ${hRange(lag.gaps)} apart, against a ${lag.cron.split(' ')[1]!.replace('*/', '')}-hour cron. On the branch, mainnet feeds trailed head by ${mins(fresh)} when published and ${hRange(cycleEnds())} just before the next commit${stuck.length ? ` (${list(stuck)} did not advance)` : ''}${sepolia ? `; Sepolia by ${hRange(sepolia.beforeNext)}` : ''}. jsDelivr, which caches the branch for ${fixed(lag.cdnCacheS.jsdelivr / 3600, 0)} h, served mainnets ${hRange(cdnMain)} behind (${cdn.length} snapshots). Worst Base reading: ${fixed(base.blocksBehind, 0)} blocks behind on ${worst.host === 'jsdelivr' ? 'jsDelivr' : 'the branch'} at ${utc(worst.measuredAt)}, which computes to ${fixed(Math.ceil(base.blocksBehind / 1000), 0)} tail requests at a 1,000-block cap or ${fixed(Math.ceil(base.blocksBehind / span), 0)} at this page's ${fixed(span, 0)} ([data](../data/freshness/publish-lag.json)).`,
    `- The hybrid client is a tested state model, not a live client: a reorg in the tail drops the pending match on the next poll and leaves the checkpoint at the last finalized block ([\`hybrid.ts\`](../src/freshness/hybrid.ts)).`,
  ].join('\n');
}

const live = (day: string, source: string) => liveWeek().find(r => r.day === day && r.source === source)!;
const hm = (s: number | null) => (s === null ? '-' : s >= 7200 ? hours(s) : minSec(s));
const pct = (r: Record<string, number | null>, k: string) => `${hm(r[`${k}_p50`]!)} [${hm(r[`${k}_p90`] ?? null)}, ${hm(r[`${k}_max`]!)}]`.replace(' [-, ', ' [');
/** Mainnet staleness of the published feed over the live week, p50 seconds. */
export const liveBehind = () => live('week', 'mainnets').behind_s_p50!;
/** The live week's tail against the feed, every chain. */
function liveTail() {
  const rows = Object.keys(CHAIN_LABELS).map(c => live('week', c)), misses = rows.reduce((n, r) => n + r.misses!, 0);
  return `over a live week an RPC tail from its last block ${misses ? `disagreed with the feed on ${n0(misses)} announcements` : 'saw every announcement the feed later listed'}`;
}
const lower = (polls: number, p50: number | null) => (polls ? `${n0(polls)} (${n0(p50!)})` : '0');
const LIVE_CHAINS = (): Record<string, any>[] => Object.keys(CHAIN_LABELS).map(c => ({ chain: c, ...live('week', c) }));
function liveTable() {
  return table(['Chain', 'Agreed block behind head, p50 [p90, max]', 'Polls with B / A lower (p50 blocks)', 'Seen in tail / listed by feed', 'Listed after tail, p50 [max]', 'Misses', 'Short tails', 'RPC failed / not sent'],
    ['l', 'r', 'r', 'r', 'r', 'r', 'r', 'r'],
    Object.keys(CHAIN_LABELS).map(c => {
      const r = live('week', c);
      return [CHAIN_LABELS[c]!, pct(r, 'behind_s'), `${lower(r.b_behind_polls!, r.b_behind_blocks_p50!)} / ${lower(r.a_behind_polls!, r.a_behind_blocks_p50!)}`, `${n0(r.tail_found!)} / ${n0(r.feed_listed!)}`, pct(r, 'feed_after_tail_s'), n0(r.misses!), n0(r.short_tails!),
        `${n0(r.failed!)} / ${n0(r.not_sent!)}`];
    }));
}
function liveDaysTable() {
  const days = [...new Set(liveWeek().map(r => r.day))].filter(d => d !== 'week');
  return table(['Day (UTC)', 'Polls', 'Mainnet agreed block behind head, p50 [max]', 'Publishes, raw / jsDelivr', 'jsDelivr cache age, p50 [max]', 'Requests failed / not sent'],
    ['l', 'r', 'r', 'r', 'r', 'r'],
    days.map(d => {
      const p = live(d, 'poll'), m = live(d, 'mainnets'), raw = live(d, 'raw'), jsd = live(d, 'jsd');
      return [d, n0(p.polls!), `${hm(m.behind_s_p50!)} [${hm(m.behind_s_max!)}]`, `${n0(raw.publishes!)} / ${n0(jsd.publishes!)}`,
        `${hm(jsd.cache_age_s_p50!)} [${hm(jsd.cache_age_s_max!)}]`, `${n0(p.failed!)} / ${n0(p.not_sent!)}`];
    }));
}
function liveFacts() {
  const p = live('week', 'poll'), raw = live('week', 'raw'), jsd = live('week', 'jsd'), chains = LIVE_CHAINS();
  // A feed that is the lower one in most polls, by more than half the agreed block's lag to head.
  const held = chains.flatMap(r => (['b', 'a'] as const).filter(f => r[`${f}_behind_polls`]! * 2 > r.polls! && r[`${f}_behind_blocks_p50`]! * 2 > r.behind_blocks_p50!)
    .map(f => ({ ...r, f, other: f === 'b' ? 'A' : 'B' }) as Record<string, any>));
  const short = chains.reduce((n, r) => n + r.short_tails!, 0), budget = chains.reduce((n, r) => n + r.short_at_budget!, 0);
  return [
    `- The agreed block is the lower of feeds A and B. ${held.map(r => `${CHAIN_LABELS[r.chain]}'s was feed ${r.f.toUpperCase()}'s in ${n0(r[`${r.f}_behind_polls`]!)} of ${n0(r.polls!)} polls, ${n0(r[`${r.f}_behind_blocks_p50`]!)} blocks below feed ${r.other} at p50, more than its ${n0(r.behind_blocks_p50!)}-block p50 lag to head: the ${CHAIN_LABELS[r.chain]} row measures feed ${r.f.toUpperCase()}.`).join(' ')}`.trim(),
    `- ${n0(p.polls!)} polls every 10 min, ${utc(p.from as string)} to ${utc(p.to as string)}, from one host ([pacing](../METHODS.md#live-rpc), [daily rows](../data/freshness/live-week.csv)). A poll averaged ${n0(p.requests! / p.polls!)} requests and ${fixed(p.bytes! / p.polls! / 1e3, 0)} kB.`,
    `- The mainnet manifest jsDelivr served was built ${hm(jsd.build_age_s_p50!)} before the poll at p50; the same path on raw GitHub held the same or a newer build, ${hm(raw.build_age_s_p50!)} old at p50 (newer in ${n0(raw.newer_builds!)} of ${n0(raw.build_pairs!)} polls). "Seen in tail" leaves out the first poll, which found announcements already waiting. ${budget === short ? `Every short tail stopped at the ${MAX_REQUESTS}-request budget` : `${n0(budget)} of ${n0(short)} short tails stopped at the ${MAX_REQUESTS}-request budget, the rest at a failed endpoint`} before reaching the feed's block; the next poll started again from there.`,
  ].join('\n');
}

// ---- real announcements ---------------------------------------------------------

function realScanTable() {
  const rows = realScan().chains;
  const d = (c: typeof rows[number], k: string) => fixed(c.defects[k] ?? 0, 0);
  const total = (f: (c: typeof rows[number]) => number) => fixed(rows.reduce((n, c) => n + f(c), 0), 0);
  return table(['Chain', 'Announcements', 'Decoded', 'Scheme ≠ 1', 'Scheme 1, bad key', 'Scheme 1, no view tag', 'Scheme 1, 65-byte key', '`crypto` engine throws', 'SDK batch'],
    ['l', 'r', 'r', 'r', 'r', 'r', 'r', 'r', 'l'],
    [...rows.map(c => [CHAIN_LABELS[c.chain]!, fixed(c.announcements, 0), fixed(c.parsed, 0), d(c, 'other-scheme'), d(c, 'bad-key'), d(c, 'no-view-tag'),
      fixed(c.scheme1KeyBytes['65'] ?? 0, 0), fixed(c.crypto.errors, 0), c.sdkWholeBatch.ok && c.sdkThrowsAlone.length === 0 ? 'completes' : 'throws']),
    ['All', total(c => c.announcements), total(c => c.parsed), total(c => c.defects['other-scheme'] ?? 0), total(c => c.defects['bad-key'] ?? 0),
      total(c => c.defects['no-view-tag'] ?? 0), total(c => c.scheme1KeyBytes['65'] ?? 0), total(c => c.crypto.errors), rows.every(c => c.sdkWholeBatch.ok) ? 'completes' : 'throws']]);
}

function realTimingTable() {
  const file = realTiming('turing-node-3') as ReturnType<typeof realTiming> & { measuredAt: string; chains: { chain: string; announcements: number }[] };
  const t = file.timing;
  // The timing's input set, against today's scan: a chain whose count moved since is named under the table.
  const now = realScan().chains;
  const moved = file.chains.filter(c => now.find(x => x.chain === c.chain)!.announcements !== c.announcements)
    .map(c => `${CHAIN_LABELS[c.chain]} ${fixed(c.announcements, 0)} of ${fixed(now.find(x => x.chain === c.chain)!.announcements, 0)}`);
  const each = (ms: number[], n: number) => { const s = spreadOf(ms.map(v => v / n)); return `${fixed(s.median, 3)} [${fixed(s.min, 3)}-${fixed(s.max, 3)}]`; };
  return table(['Host', 'Input', 'Announcements', 'ms each, median [min-max]'], ['l', 'l', 'r', 'r'], [
    [hostName('turing-node-3'), 'Real, scheme 1 without defects', fixed(t.clean, 0), each(t.cleanMs, t.clean)],
    [hostName('turing-node-3'), 'Synthetic, same count', fixed(t.clean, 0), each(t.syntheticMs, t.clean)],
    [hostName('turing-node-3'), 'Real, all (defects throw early)', fixed(t.all, 0), each(t.allMs, t.all)],
  ]) + (moved.length ? `\n\nTimed ${file.measuredAt.slice(0, 10)} on the announcements recorded then: ${moved.join(', ')}.` : '');
}

// ---- batched verification ---------------------------------------------------------

function pagedBatchedTable() {
  const rows = readCsv('data/paged-discovery/batched.csv');
  const key = (r: Row) => [r.host, r.count, r.scenario, r.pageBlocks].join('|');
  const groups = new Map<string, Row[]>();
  for (const r of rows) groups.set(key(r), [...(groups.get(key(r)) ?? []), r]);
  const cell = (r: Row | undefined, m: string, digits: number) => (r ? `${fixed(num(r[`${m}Median`])!, digits)} [${fixed(num(r[`${m}Min`])!, digits)}-${fixed(num(r[`${m}Max`])!, digits)}]` : 'pending');
  return table(['Host', 'Size', 'Scenario', 'Page blocks', 'Payments', 'Verify s, sequential', 'Verify s, batched', 'Total s, sequential', 'Total s, batched', 'Tainted'],
    ['l', 'r', 'l', 'r', 'r', 'r', 'r', 'r', 'r', 'r'],
    [...groups.values()].map(g => {
      const seq = g.find(r => r.verifyMode === 'sequential'), bat = g.find(r => r.verifyMode === 'batched');
      const r = (seq ?? bat)!;
      return [({ bazzite: hostName('bazzite'), turing: `${hostName('turing')} nodes 2-3` } as Record<string, string>)[r.host!] ?? r.host!, fixed(Number(r.count), 0), r.scenario === 'cold' ? 'cold rescan' : '64-block catch-up', r.pageBlocks!, r.matches!,
        cell(seq, 'verifyS', 2), cell(bat, 'verifyS', 2), cell(seq, 'totalS', 1), cell(bat, 'totalS', 1), `${Number(seq?.tainted ?? 0) + Number(bat?.tainted ?? 0)}/${Number(seq?.n ?? 0) + Number(bat?.n ?? 0)}`];
    }));
}

// ---- device bench ----------------------------------------------------------------

const benchMs = (x: number) => fixed(x, x < 0.1 ? 3 : 2);

/** Proxy runs: the page's code in Bun on a Cortex-A76 node, the stand-in for a phone without the JIT. */
function benchTable() {
  const rows = benchProxies();
  return table(['Host', 'Runtime', 'JIT', 'Engine', 'Announcements', 'ms per announcement'], ['l', 'l', 'l', 'l', 'r', 'r'],
    rows.map(r => [hostName(r.host), `${r.runtime} (${r.runtime.startsWith('hermes') ? 'Hermes' : 'JavaScriptCore'})`,
      r.jit === 'on' ? 'on' : r.jit === 'none' ? 'none (built without, `HERMESVM_ALLOW_JIT=0`)' : 'off (`BUN_JSC_useJIT=0`)', r.engine,
      `${fixed(r.count, 0)}${r.samples ? ` × ${r.samples.length}` : ''}${r.scanMs < SHORT_RUN_MS ? ` (${fixed(r.scanMs / 1000, 2)} s run)` : ''}`, benchMs(r.msPerAnnouncement)]));
}

const HARDWARE_ENGINES: [engine: string, label: string][] = [['sdk', 'SDK'], ['curves', '@noble/curves'], ['wasm', 'WASM'], ['native', 'native']];
const HARDWARE_ROWS = 10;
/** How much faster the row's best engine is than its SDK. */
const speedUp = (ms: Record<string, number>) => {
  const best = Math.min(...HARDWARE_ENGINES.map(([engine]) => ms[engine] ?? Infinity));
  return ms.sdk === undefined || !Number.isFinite(best) ? '-' : `${fixed(ms.sdk / best, 1)}×`;
};
/** README hardware view: the benchmark hosts (pinned Bun) and submitted devices, grouped by machine, fastest machine first. */
function hardwareTable() {
  const runtimes = runtimeEngines();
  const version = (h: { host: string; runtime: string }) => h.runtime === 'Node' ? NODE_LTS : '1.4.4';
  const hosts: Entry[] = runtimeHeadlines().map(h => {
    const curves = runtimeRate(runtimes, h.host, h.runtime, version(h), 'curves');
    // Node's SDK ran at more than one size on some hosts: print the smallest, the size its other engines ran, as scan-cost does.
    const sdk = h.runtime === 'Node' ? runtimeRate(runtimes, h.host, 'Node', NODE_LTS, 'sdk', true, Math.min(...h.sdkCounts))! : h.sdk;
    return { device: hostByLabel(h.host)!.name, os: '', browser: `${h.runtime} ${version(h)} (pinned)`, jit: 'on',
      ms: { sdk: sdk * 1e3, ...(curves === null ? {} : { curves: curves * 1e3 }), ...(h.wasm === null ? {} : { wasm: h.wasm * 1e3 }), ...(h.native === null ? {} : { native: h.native * 1e3 }) } };
  });
  const all = byMachine([...hosts, ...entries(benchResults())]);
  const shown = all.slice(0, HARDWARE_ROWS);
  const rows = shown.map((e, i) => [i > 0 && !e.unknown && !shown[i - 1]!.unknown && norm(shown[i - 1]!.device) === norm(e.device) ? '' : machineName(e),
    `${e.browser}${e.jit === 'on' ? '' : ', JIT off'}`, ...HARDWARE_ENGINES.map(([engine]) => e.ms[engine] === undefined ? '-' : benchMs(e.ms[engine]!)), speedUp(e.ms)]);
  const more = all.length > HARDWARE_ROWS ? ` Top ${HARDWARE_ROWS} of ${all.length} rows; all submissions are in [data/device-bench](data/device-bench/).` : '';
  return `${table(['Machine', 'Runtime', ...HARDWARE_ENGINES.map(([, label]) => `${label}, ms`), 'Speed-up'], ['l', 'l', 'r', 'r', 'r', 'r', 'r'], rows)}${more ? `\n\n${more.trim()}` : ''}`;
}

// ---- umbra -----------------------------------------------------------------------

function umbraTable() {
  return table(['Chain', 'Umbra deploy block', 'Umbra announcements', 'First - last', 'Check'], ['l', 'r', 'r', 'l', 'l'],
    Object.keys(CHAIN_LABELS).flatMap(chain => {
      for (const strategy of ['probe-informed', 'parallel']) {
        const file = `data/chain-volume/umbra/retrieve-${chain}-${strategy}.json`;
        if (!existsSync(`${ROOT}${file}`)) continue;
        const run = readJson(file);
        if (!run.result.success) continue;
        // Not cross-checked by identity (no second set, no identities stored): a lower bound, as the Base ERC-5564 miss showed.
        const ref = readJson(`data/chain-volume/umbra/reference-${chain}.json`).reference;
        const check = run.comparison?.exact ? 'matches the reference set'
          : `one keyless pass, not cross-checked: a lower bound${ref ? `; ${ref.source.split(' ')[0]} counts ${fixed(ref.count, 0)}` : ''}`;
        return [[CHAIN_LABELS[chain]!, fixed(run.deployBlock, 0), fixed(run.result.count, 0), `${run.result.firstTime.slice(0, 10)} - ${run.result.lastTime.slice(0, 10)}`, check]];
      }
      return [];
    }));
}

// ---- OMR schemes (literature) ------------------------------------------------------

function omrTable() {
  const { source, schemes: rows } = readJson('data/shared-feed/omr-schemes.json') as { source: string; schemes: Record<string, any>[] };
  return table(['Scheme', 'Detector ms/msg, 1 / 2 threads', 'Recipient ms', 'Clue bytes', 'DoS-resistant'], ['l', 'r', 'r', 'r', 'l'],
    rows.map(r => [`[${r.scheme}](${r.paper})`, `${r.detectorMs[0]} / ${r.detectorMs[1]}`, String(r.recipientMs), fixed(r.clueBytes, 0), r.dosResistant])) + `\n\n${source}`;
}

function privacyTable() {
  const { sources, paths } = readJson('data/shared-feed/privacy.json') as { sources: string; paths: Record<string, string>[] };
  return table(['Path', 'Who learns', 'What'], ['l', 'l', 'l'], paths.map(r => [r.path!, r.who!, r.what!])) + `\n\n${sources}`;
}

// ---- sender lookup ------------------------------------------------------------

const answers = (eps: { correct: number; error: number; wrong: number; empty: number }[]) =>
  (['correct', 'error', 'wrong', 'empty'] as const).map(k => fixed(eps.reduce((n, e) => n + e[k], 0), 0)).join(' / ');
function senderLookupTable() {
  const { recorded, registrations, endpoints } = senderLookup();
  const rows = SPAM_CHAIN_ORDER.map(chain => {
    const c = recorded.chains[chain]!;
    const regs = registrations.filter(r => r.chain === chain);
    const eps = endpoints.filter(e => e.chain === chain);
    const answered = eps.filter(e => e.error < e.calls);
    const share = (c.crossCheckedThrough - c.deployBlock + 1) / (c.toBlock - c.deployBlock + 1);
    return [CHAIN_LABELS[chain]!, fixed(regs.length, 0), fixed(new Set(regs.map(r => r.registrant)).size, 0), `${fixed(100 * share, 0)}%`,
      String(eps.length), String(answered.length), String(eps.filter(e => e.correct === e.calls).length), answers(eps), fixed(median(answered.map(e => e.medianMs!))!, 0)];
  });
  const answered = endpoints.filter(e => e.error < e.calls);
  rows.push(['All', '', '', '', String(endpoints.length), String(answered.length), String(endpoints.filter(e => e.correct === e.calls).length), answers(endpoints), fixed(median(answered.map(e => e.medianMs!))!, 0)]);
  return `${table(['Chain', 'Registrations', 'Registrants', 'Blocks cross-checked', 'Endpoints', 'Answered', 'All correct', 'Calls: correct / error / wrong / empty', 'Median lookup, ms'],
    ['l', 'r', 'r', 'r', 'r', 'r', 'r', 'r', 'r'], rows)}\n\nLookups on ${recorded.measuredAt.slice(0, 10)}, every probed endpoint, each target twice. Correct answers include the empty ones expected for unregistered addresses; empty counts only wrongly empty answers.`;
}

function senderFacts() {
  const { recorded, registrations } = senderLookup();
  const latest = SPAM_CHAIN_ORDER.flatMap(chain => [...latestEntries(registrations.filter(r => r.chain === chain)).values()]);
  const changed = latest.filter(l => registrations.some(r => r.chain === l.chain && r.registrant === l.registrant && r.schemeId === l.schemeId && r.metaHash !== l.metaHash)).length;
  const partial = SPAM_CHAIN_ORDER.filter(chain => recorded.chains[chain]!.crossCheckedThrough < recorded.chains[chain]!.toBlock).map(chain => CHAIN_LABELS[chain]!);
  return [
    `- Of ${latest.length} entries, ${changed} changed keys, ${latest.filter(l => l.validKeys === false).length} hold invalid scheme-1 keys and ${latest.filter(l => l.metaBytes === 0).length} were cleared. The registry returns the newest with no age; cleared, unregistered and wrong-scheme lookups all return empty ([registrations](../data/sender-lookup/registrations.csv)).`,
    '- Name to address, and the stealth records on names, including draft ENSIP-30: [name lookup](name-lookup.md).',
    ...(partial.length ? [`\nCaveat: past the cross-checked share on ${list(partial)}, counts rest on one endpoint set.`] : []),
  ].join('\n');
}

// ---- name lookup -----------------------------------------------------------------

const SYSTEMS = [['ens', '.eth'], ['wns', '.wei'], ['gns', '.gwei']] as const;
const pair = ([x, n]: [number, number]) => `${n0(x)} of ${n0(n)}`;
const short = (a: string) => `\`${a.slice(0, 6)}…${a.slice(-4)}\``;
const sdkRows = () => nameLookup().lookup.filter(r => r.host === 'sdk-endpoints');
/** The example names (none has an entry or a record) on the SDK's endpoints: medians over the three names. */
export function keylessCost() {
  const of = (mode: string) => {
    const rows = sdkRows().filter(r => r.set === 'example' && r.mode === mode);
    return { requests: median(rows.map(r => r.requests))!, roundTrips: median(rows.map(r => r.roundTrips))!, ms: median(rows.map(r => r.medianMs!))!, samples: rows.reduce((n, r) => n + r.samples, 0), correct: rows.reduce((n, r) => n + r.correct, 0) };
  };
  return { replay: of('sdk'), before: of('sdk-e541fca'), five: of('batched-5') };
}
/** The probed endpoints, Ethereum registry only: answering endpoints, verdicts, latency; found names split by whether the probe can check their entry. */
export function probedSummary() {
  const rows = nameLookup().lookup.filter(r => r.host !== 'sdk-endpoints');
  const hosts = [...new Set(rows.map(r => r.host))];
  const answering = hosts.filter(h => rows.some(r => r.host === h && r.error < r.samples));
  const sum = (f: (r: (typeof rows)[number]) => number, list: typeof rows) => list.reduce((n, r) => n + f(r), 0);
  const examples = rows.filter(r => r.set === 'example');
  // Ethereum-first and record-only names have a non-empty Ethereum expectation; the others only an address.
  const checkable = rows.filter(r => r.set === 'positive' && ['ethereum', 'record only'].includes(r.system) && answering.includes(r.host));
  const timed = (mode: string) => { const ms = examples.filter(r => r.mode === mode && r.medianMs !== null); return { ms: median(ms.map(r => r.medianMs!))!, endpoints: new Set(ms.map(r => r.host)).size }; };
  return {
    hosts: hosts.length, answering: answering.length, complete: hosts.filter(h => rows.filter(r => r.host === h).every(r => r.error === 0)).length,
    samples: sum(r => r.samples, examples), correct: sum(r => r.correct, examples), wrongEmpty: sum(r => r.wrong + r.empty, examples), stale: sum(r => r.stale, examples), errors: sum(r => r.error, examples),
    checkable: { samples: sum(r => r.samples, checkable), correct: sum(r => r.correct, checkable), wrongEmpty: sum(r => r.wrong + r.empty, checkable), errors: sum(r => r.error, checkable) },
    positiveWrongEmpty: sum(r => r.wrong + r.empty, rows.filter(r => r.set === 'positive')),
    batched: timed('batched'), sequential: timed('sequential'),
  };
}
/** Found names per group, from the SDK-endpoint replay rows. */
function foundGroups() {
  const { meta } = nameLookup();
  return sdkRows().filter(r => r.set === 'positive' && r.mode === 'sdk').map(r => ({ group: r.system, names: Math.round(r.samples / meta.positiveSamples), correct: r.correct, samples: r.samples }));
}
const chainName = (g: string) => (g === 'record only' ? 'a record, no entry' : CHAIN_LABELS[g] ?? g);
/** The avatar clause, from the recorded count; the replay never contacts the host. */
export function avatarClause(hosts: number) {
  return hosts === 0 ? 'No tested name has an avatar record.' : `${n0(hosts)} found ${hosts === 1 ? 'name has an avatar record; its host was' : 'names have avatar records; their hosts were'} read, not contacted.`;
}

function nameAnswer() {
  const { meta } = nameLookup();
  const { replay, five } = keylessCost();
  const found = foundGroups();
  const [main] = meta.sdk.replays;
  return `Replaying the SDK's call sequence at \`${main!.commit.slice(0, 7)}\`, a name with no ERC-6538 entry takes ${n0(replay.requests)} requests in ${n0(replay.roundTrips)} round trips, about ${n0(replay.ms)} ms; its five chains batched take ${n0(five.requests)} requests in ${n0(five.roundTrips)}, about ${n0(five.ms)} ms. `
    + `${n0(found.reduce((n, g) => n + g.correct, 0))} of ${n0(found.reduce((n, g) => n + g.samples, 0))} replayed lookups of ${n0(meta.positives)} found names with a record or an entry returned it.`;
}

function nameLookupTable() {
  const { meta, census } = nameLookup();
  const rows = sdkRows();
  const cell = (list: typeof rows) => {
    if (!list.length) return '-';
    const ms = median(list.filter(r => r.medianMs !== null).map(r => r.medianMs!));
    return `${n0(median(list.map(r => r.requests))!)} req, ${n0(median(list.map(r => r.roundTrips))!)} RT, ${ms === null ? '-' : `${n0(ms)} ms`}`;
  };
  const right = (list: typeof rows) => `${n0(list.reduce((n, r) => n + r.correct, 0))}/${n0(list.reduce((n, r) => n + r.samples, 0))}`;
  const modes = ['sdk', 'sdk-e541fca', 'batched-5'] as const;
  const line = (label: string, learns: string, list: typeof rows) => [label, learns, ...modes.map(m => cell(list.filter(r => r.mode === m))), modes.map(m => right(list.filter(r => r.mode === m))).join(', ')];
  const hash = 'RPC provider: the namehash, which registration logs reverse; the replay sends the name (`computeId`)';
  const learns: Record<string, string> = { ens: 'RPC provider: the name and record key; with an avatar record, the avatar host', wns: hash, gns: hash };
  const out = meta.targets.map(t => line(`\`${t.name}\`, no entry`, learns[t.system]!, rows.filter(r => r.set === 'example' && r.system === t.system)));
  const found = foundGroups();
  for (const g of found) out.push(line(`${n0(g.names)} found ${g.names === 1 ? 'name' : 'names'}, ${g.group === 'record only' ? chainName(g.group) : `entry first on ${chainName(g.group)}`}`, 'as above, by system', rows.filter(r => r.set === 'positive' && r.system === g.group)));
  const resolver = (name: string) => census.failures.offchain.find(o => o.name === name);
  const at = (o: ReturnType<typeof resolver>, what: string) => (o ? `${what} ${short(o.resolver)}${o.wildcard ? ', ENSIP-10' : ''}` : what);
  out.push(['Offchain `.eth`', `RPC provider, then the gateway operator: name and client IP (${at(resolver('offchaindemo.eth'), '`offchaindemo.eth` resolver')})`, 'not run', 'not run', 'not run', '-']);
  out.push(['DNS name', `RPC provider, then the DNSSEC gateway operator (${at(resolver('com'), '`.com` resolver')})`, 'not run', 'not run', 'not run', '-']);
  const [main, before] = meta.sdk.replays;
  const none = ['arbitrum', 'optimism', 'polygon'].filter(c => !found.some(g => g.group === c)).map(c => CHAIN_LABELS[c]!);
  return table(['Name', 'Who learns the name (read from call data and source)', `Replay, SDK \`${main!.commit.slice(0, 7)}\``, `Replay, \`${before!.commit.slice(0, 7)}\` (before PR 272)`, 'Batched, same five chains', 'Expected answers, by column'],
    ['l', 'l', 'r', 'r', 'r', 'r'], out)
    + `\n\nSDK endpoints, ${hostName(meta.vantage)}, ${meta.measuredAt.slice(0, 10)}: medians of ${meta.sdkSamples} runs per public name and ${meta.positiveSamples} per found name; mirrored files as on SDK main \`${meta.sdk.pin.head.slice(0, 7)}\` (${meta.sdk.pin.readAt.slice(0, 10)}). ${avatarClause(meta.sdk.avatarHosts)}${none.length ? ` No found name has its first entry on ${none.length < 2 ? none.join("") : `${none.slice(0, -1).join(", ")} or ${none.at(-1)}`}.` : ''}`;
}

function nameCensusTable() {
  const { census } = nameLookup();
  const s = census.systems;
  const cell = (key: string, f: (c: (typeof s)[string]) => string) => (s[key] ? f(s[key]!) : '-');
  const per = (f: (key: string) => string) => SYSTEMS.map(([key]) => f(key));
  const recs = (key: string, convention: string) => {
    const r = census.records.filter(x => x.system === key && x.convention === convention);
    const n = (f: (x: (typeof r)[number]) => boolean = () => true) => r.filter(f).reduce((a, x) => a + x.count, 0);
    if (n() === 0) return '0';
    const parts = [['equal', 'equal'], ['differs', 'differ'], ['no registry entry', 'no entry'], ['cleared or malformed', 'cleared']] as const;
    const reach = parts.filter(([v]) => n(x => x.reachable && x.vsRegistry === v)).map(([v, w]) => `${n(x => x.reachable && x.vsRegistry === v)} ${w}`);
    const stranded = parts.filter(([v]) => n(x => !x.reachable && x.vsRegistry === v)).map(([v, w]) => `${n(x => !x.reachable && x.vsRegistry === v)} stranded, ${w}`);
    return `${n()}: ${[...reach, ...stranded].join('; ')}`;
  };
  const cliff = (key: string) => cell(key, c => { const [m, v] = Object.entries(c.expiry).sort((x, y) => y[1] - x[1])[0]!; return `${n0(v)} in ${m}`; });
  const differs = census.records.filter(r => r.vsRegistry === 'differs').reduce((a, r) => a + r.count, 0);
  const { collisions: k, failures: f } = census;
  const reg = census.registrants;
  const rows: string[][] = [
    ['Names, top-level (subnames)', ...per(key => cell(key, c => (c.names === null ? 'not enumerated' : `${n0(c.names)} (${n0(c.subdomains!)})`)))],
    ['Primary names set', ...per(key => cell(key, c => (c.primaryNames === null ? '-' : n0(c.primaryNames))))],
    [`ERC-6538 registrants with a primary name (${n0(reg.mainnet)} on a mainnet, ${n0(reg.sepoliaOnly)} Sepolia only)`, ...per(key => cell(key, c => pair(c.registrantsNamed)))],
    ['Text `stealth-address-scheme-1`', ...per(key => recs(key, 'stealth-address-scheme-1'))],
    ['Text `stealth-meta-address[1]`', ...per(key => recs(key, 'stealth-meta-address[1]'))],
    ['Text `com.opaque.meta`', ...per(key => recs(key, 'com.opaque.meta'))],
    ['ENSIP-30 data record', ...per(key => recs(key, 'ensip-30'))],
    ['Largest expiry month, renewals applied; expired so far', '-', ...['wns', 'gns'].map(key => `${cliff(key)}; ${n0(s[key]!.expired!)}`)],
    ['Labels ENSIP-15 rejects (changes)', '-', ...['wns', 'gns'].map(key => cell(key, c => `${n0(c.normalisation!.rejected)} (${n0(c.normalisation!.changed)})`))],
    ['Labels on both .wei and .gwei (different first registrant)', '-', `${n0(k.shared)} (${n0(k.differentFirst)})`, ''],
    ['Labels on all three resolving to different addresses', `${n0(k.threeDiffer)} of ${n0(k.threeWay)}`, '', ''],
    ['Names resolving to a mainnet registrant, last handed over after its entry (derived)', ...per(key => pair(f.handOverAfterEntry[key]!))],
    ['Reachable on-name record that differs from the registry', differs === 0 ? 'none found' : n0(differs), '', ''],
    ['Lapsed .eth names still resolving: in grace, past grace', `${pair(f.ensLapsed.grace)}, ${pair(f.ensLapsed.past)}`, 'zero at expiry (contract)', ''],
  ];
  const { recorded } = senderLookup();
  return table(['Census', '.eth', '.wei', '.gwei'], ['l', 'r', 'r', 'r'], rows)
    + `\n\nEthereum mainnet at block ${n0(census.toBlock)}, ${census.measuredAt.slice(0, 10)}; registrations as recorded ${(recorded.refreshedAt ?? recorded.measuredAt).slice(0, 10)}; ${n0(f.ensLapsed.windows.reduce((n, w) => n + w.registrations, 0))} lapsed .eth registrations sampled.`;
}

function nameFacts() {
  const { census, meta } = nameLookup();
  const wns = census.systems.wns!;
  const [cliffMonth, cliffCount] = Object.entries(wns.expiry).sort((x, y) => y[1] - x[1])[0]!;
  const first = census.history[0]!, last = census.history.at(-1)!;
  const moved = ['wns', 'gns'].reduce((n, k) => n + last.systems[k]!.ownerChanged, 0), keyed = ['wns', 'gns'].reduce((n, k) => n + last.systems[k]!.handedOverWithKeys, 0);
  const p = probedSummary(), c = p.checkable;
  const checkableNames = foundGroups().filter(g => ['ethereum', 'record only'].includes(g.group)).reduce((n, g) => n + g.names, 0);
  const other = meta.positives - checkableNames;
  const monthName = new Date(`${cliffMonth}-01T00:00:00Z`).toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  return [
    `- Probed endpoints, ${meta.measuredAt.slice(0, 10)}, Ethereum registry only: ${n0(p.answering)} of ${n0(p.hosts)} answered, ${n0(p.complete)} every lookup; the public names had ${n0(p.errors)} errors and ${n0(p.wrongEmpty)} wrong or empty answers in ${n0(p.samples)} lookups, batched median ${n0(p.batched.ms)} ms over ${n0(p.batched.endpoints)} endpoints. The ${n0(checkableNames)} found names with an Ethereum entry or record: ${n0(c.correct)} right, ${n0(c.wrongEmpty)} wrong or empty, ${n0(c.errors)} errors in ${n0(c.samples)}; the other ${n0(other)} can fail only on the address ([lookup.csv](../data/name-lookup/lookup.csv)).`,
    `- ${n0(cliffCount)} of ${n0(wns.names!)} .wei names expire in ${monthName}, and anyone can renew any name. From block ${n0(first.since)} the weekly census counts names that reach a new holder while the previous one keeps a mainnet scheme-1 entry${last.date === first.date ? '' : `: ${n0(keyed)} of ${n0(moved)} by ${last.date}`} ([census](../data/name-lookup/census.json)).`,
  ].join('\n');
}

// ---- seed recovery ---------------------------------------------------------------

function seedRecoveryTable() {
  const chains = seedRecovery(), scan = seedBase().scan;
  const sum = (f: (c: Record<string, any>) => number) => chains.reduce((n, c) => n + f(c), 0);
  const n = (v: number) => fixed(v, 0);
  const sec = (ms: number) => `${fixed(ms / 1000, 1)} s`;
  const meta = (k: string) => sum(c => c.assets.metadata[k] ?? 0);
  const scheme1 = sum(c => Object.values(c.assets.metadata as Record<string, number>).reduce((x, y) => x + y, 0));
  return table(['Step', 'From seed alone', 'Cost', 'What breaks it'], ['l', 'l', 'l', 'l'], [
    ['Keys', 'depends', 'One signature or none', 'Each wallet derives its own keys'],
    ['Announcements, both feeds', 'yes', `${sum(c => c.feed.requests)} GETs, ${sec(sum(c => c.feed.fetchMs))} for ${chains.length} chains one after another`, 'Published blocks only ([freshness](freshness.md))'],
    ['Scan, SDK', 'yes', sec(sum(c => c.feed.scanMs)), 'Other scheme ids ([real announcements](real-announcements.md))'],
    ['Native balances, announced tokens', 'yes', `${sum(c => c.assets.native.requests + c.assets.announcedTokens.requests)} Multicall3 requests`, `${n(meta('token') + meta('token, 54-byte layout'))} of ${n(scheme1)} announcements name a token`],
    ['Unannounced tokens', 'no', `Base, one address: ${baseCost(scan)}`, censusCell()],
  ]);
}

/** Mainnets apart from Sepolia, and any chain whose Transfer pass stopped short with the share it covered. */
function censusCell() {
  const rows = seedCensus(), main = rows.filter(r => r.chain !== 'sepolia');
  const done = main.filter(r => r.complete), partial = main.filter(r => !r.complete), test = rows.filter(r => r.chain === 'sepolia');
  const sum = (xs: typeof rows, k: 'hit' | 'of') => n0(xs.reduce((a, r) => a + r[k], 0));
  return [`${sum(done, 'hit')} of ${sum(done, 'of')} addresses on ${done.length} fully scanned mainnets got one`,
    ...partial.map(r => `${CHAIN_LABELS[r.chain]} ${n0(r.hit)} of ${n0(r.of)} in ${fixed(100 * r.covered, 2)}% of its history`),
    ...test.map(r => `Sepolia ${n0(r.hit)} of ${n0(r.of)}`)].join('; ');
}

/** Requests first, then request time from the timed sample, then paced wall time; an unfinished scan gives its share so far. */
const baseCost = (scan: Record<string, any>) => {
  if (scan.share < 1) return `${n0(scan.requests)} requests for ${fixed(100 * scan.share, 0)}% of one address so far`;
  const r = seedRescan();
  return `${n0(r.requests)} requests, about ${fixed(r.requestMs / 3_600_000, 1)} h of request time (${fixed(r.wallMs / 3_600_000, 1)} h paced; the client's ${RESCAN_PACING_MS} ms floor between request starts sets ${fixed(100 * r.pacingShare, 0)}% of it)`;
};

function seedBaseLine() {
  const { scan, tokenLists: { uniswap } } = seedBase();
  const r = seedRescan();
  const done = seedRecovery().filter(c => c.chain !== 'sepolia' && c.assets.transfers.complete);
  const total = (f: (c: Record<string, any>) => number) => done.reduce((n, c) => n + f(c), 0);
  return `Wallets, cheapest first: name the token in the announcement metadata; at restore, sweep a token list through Multicall3 (${n0(uniswap.requests)} requests for the ${n0(uniswap.holders)} Base addresses in the repo's recorded feed A; the census read ${n0(seedRecovery().find(c => c.chain === 'base')!.assets.stealthAddresses)} from the published feed); rescan logs only on request.\n\n`
    + `Base rescan of the oldest scheme-1 address, ${r.measuredAt.slice(0, 10)}, one provider, ${n0(r.span)}-block pages, two filters: ${n0(scan.failures)} failed requests. `
    + `Request time is ${n0(r.requests)} × the mean of ${n0(r.sample.n)} timed requests (${fixed(r.sample.meanMs, 0)} ms, ${r.sample.measuredAt.slice(0, 10)}). No keyless Base indexer answered. A list sweep checks only listed tokens; the Transfer-log census found ${n0(total(c => c.assets.transfers.unannouncedPairs))} token-address pairs no announcement names, at ${n0(total(c => c.assets.transfers.addressesWithUnannounced))} of ${n0(total(c => c.assets.stealthAddresses))} addresses on ${done.length} fully scanned mainnets.`;
}

function seedWalletsLine() {
  const rows: Record<string, any>[] = seedWallets();
  const keys = (n: number) => list(rows.filter(r => r.distinctKeysAcrossChains === n).map(r => r.wallet.replace(/ \(.*\)$/, '').replace('ScopeLift SDK example', 'the SDK example')));
  return `Wallet code run offline${rows.every(r => r.signersAgree) ? ', same keys under viem and ethers' : ''}: ${keys(7)} give 7 key pairs on 7 chains, ${keys(1)} one; Fluidkey also needs its PIN.`;
}
const n0 = (v: number) => fixed(v, 0);

const TABLES: Record<string, [file: string, render: () => string]> = {
  'scan-engines': ['docs/scan-cost.md', scanEnginesTable],
  'js-engines': ['docs/js-engines.md', jsEnginesTable],
  'js-engines-facts': ['docs/js-engines.md', jsEnginesFacts],
  'scan-engines-runs': ['docs/scan-cost.md', scanEnginesRuns],
  scheme3: ['docs/scheme3.md', scheme3Table],
  'scheme3-facts': ['docs/scheme3.md', scheme3Facts],
  'paged-cold': ['docs/paged-discovery.md', pagedColdTable],
  'paged-catchup': ['docs/paged-discovery.md', pagedCatchupTable],
  'chain-volume': ['docs/chain-volume.md', chainVolumeTable],
  'chain-volume-refresh': ['docs/chain-volume.md', chainRefreshTable],
  umbra: ['docs/chain-volume.md', umbraTable],
  'chain-volume-rechecks': ['docs/chain-volume.md', recheckFindings],
  'browser-discovery': ['docs/browser-discovery.md', browserTable],
  'recovery-live': ['docs/rpc-recovery.md', recoveryLiveTable],
  'recovery-faults': ['docs/rpc-recovery.md', recoveryFaultTable],
  'omr-schemes': ['docs/shared-feed.md', omrTable],
  privacy: ['docs/shared-feed.md', privacyTable],
  'shared-feed': ['docs/shared-feed.md', feedVsRpcTable],
  'spam-cost': ['docs/spam-cost.md', spamTable],
  'stealth-gas': ['docs/stealth-gas.md', stealthGasTable],
  'stealth-gas-facts': ['docs/stealth-gas.md', stealthFacts],
  'omission-cause': ['docs/omission-cause.md', omissionTable],
  'freshness': ['docs/freshness.md', freshnessTable],
  'freshness-facts': ['docs/freshness.md', freshnessFacts],
  'freshness-live': ['docs/freshness.md', liveTable],
  'freshness-live-days': ['docs/freshness.md', liveDaysTable],
  'freshness-live-facts': ['docs/freshness.md', liveFacts],
  'paged-batched': ['docs/paged-discovery.md', pagedBatchedTable],
  'device-bench': ['docs/device-bench.md', benchTable],
  hardware: ['README.md', hardwareTable],
  decision: ['README.md', decision],
  findings: ['README.md', findingsList],
  'real-scan': ['docs/real-announcements.md', realScanTable],
  'real-timing': ['docs/real-announcements.md', realTimingTable],
  'sender-lookup': ['docs/sender-lookup.md', senderLookupTable],
  'sender-lookup-facts': ['docs/sender-lookup.md', senderFacts],
  'name-lookup-answer': ['docs/name-lookup.md', nameAnswer],
  'name-lookup': ['docs/name-lookup.md', nameLookupTable],
  'name-census': ['docs/name-lookup.md', nameCensusTable],
  'name-lookup-facts': ['docs/name-lookup.md', nameFacts],
  feed: ['docs/feed-format.md', feedBuildTable],
  'seed-recovery': ['docs/seed-recovery.md', seedRecoveryTable],
  'seed-recovery-base': ['docs/seed-recovery.md', seedBaseLine],
  'seed-recovery-wallets': ['docs/seed-recovery.md', seedWalletsLine],
  'umbra-cost-answer': ['docs/umbra-cost.md', umbraAnswer],
  'umbra-cost': ['docs/umbra-cost.md', umbraCostTable],
  'umbra-cost-why': ['docs/umbra-cost.md', umbraWhy],
  'umbra-cost-shape': ['docs/umbra-cost.md', umbraShapeTable],
  'umbra-cost-round-trip': ['docs/umbra-cost.md', umbraRoundTripTable],
  'umbra-cost-facts': ['docs/umbra-cost.md', umbraFacts],
};

export function renderTables(): Map<string, string> {
  const files = new Map<string, string>();
  for (const [name, [file, render]] of Object.entries(TABLES)) {
    const text = files.get(file) ?? readFileSync(`${ROOT}${file}`, 'utf8');
    const open = `<!-- generated:${name} -->`;
    const close = `<!-- /generated:${name} -->`;
    const start = text.indexOf(open);
    const end = text.indexOf(close);
    if (start < 0 || end < start) throw new Error(`${file}: missing ${open} … ${close}`);
    files.set(file, `${text.slice(0, start + open.length)}\n${render()}\n${text.slice(end)}`);
  }
  return files;
}

if (import.meta.main) {
  const check = process.argv.includes('--check');
  let stale = 0;
  for (const [file, text] of renderTables()) {
    if (readFileSync(`${ROOT}${file}`, 'utf8') === text) continue;
    stale++;
    if (check) console.error(`${file} is out of date; run bun run tables`);
    else { writeFileSync(`${ROOT}${file}`, text); console.log(`wrote ${file}`); }
  }
  if (check && stale) process.exitCode = 1;
}
