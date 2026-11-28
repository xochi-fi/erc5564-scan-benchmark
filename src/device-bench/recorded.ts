// Recorded results as the page shows them: one entry per device, browser and JIT, and whether this device is new.
// Pure, so the build (from data/device-bench) and the page share it.

export interface Entry { device: string; os: string; browser: string; jit: string; ms: Record<string, number> }
export interface Mine { device: string; os: string; browser: string; jit: string }

/** One row per run, device fields copied onto each. */
export const runsOf = (r: Record<string, any>): Record<string, any>[] =>
  Array.isArray(r.runs) ? r.runs.map((x: Record<string, any>) => ({ ...r, runs: undefined, ...x })) : [r];

export const norm = (s: string) => s.toLowerCase().replace(/\(guess[^)]*\)/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
/** The browser's name without its version. */
const family = (browser: string) => norm(browser.replace(/\s*\d[\d.]*.*$/, ''));
const browserKey = (b: string, jit: string) => `${family(b)}|${jit === 'on' ? 'on' : 'off'}`;
/** Fastest first by the SDK, then crypto, then wasm. */
const rank = (ms: Record<string, number>) => ms.sdk ?? ms.crypto ?? ms.wasm ?? Infinity;

/** Per device, browser and JIT, each engine's longest run (steadier than short ones). */
export function entries(results: Record<string, any>[]): Entry[] {
  const groups = new Map<string, { entry: Entry; counts: Record<string, number> }>();
  const fresh = (r: Record<string, any>) => ({ entry: { device: r.device, os: r.os, browser: r.browser, jit: r.jit, ms: {} as Record<string, number> }, counts: {} as Record<string, number> });
  for (const r of results.flatMap(runsOf)) {
    const key = `${norm(r.device)}|${browserKey(r.browser, r.jit)}`;
    const g = groups.get(key) ?? fresh(r);
    if ((g.counts[r.engine] ?? 0) <= r.count) { g.counts[r.engine] = r.count; g.entry.ms[r.engine] = r.msPerAnnouncement; }
    groups.set(key, g);
  }
  return [...groups.values()].map(g => g.entry).sort((a, b) => rank(a.ms) - rank(b.ms));
}
export const sortEntries = (list: Entry[]) => [...list].sort((a, b) => rank(a.ms) - rank(b.ms));

/** The models a device field names: iPhone screen guesses list several ("iPhone 17, 17 Pro, 16 Pro (guess: pick one)"). */
export function models(device: string): { names: string[]; guess: boolean } {
  const guess = /\(guess/.test(device);
  if (!guess) return { names: [device.trim()], guess };
  const names = device.replace(/\(guess[^)]*\)/, '').split(/,| or /).map(s => s.trim()).filter(Boolean)
    .map(s => /^iphone/i.test(s) ? s : `iPhone ${s}`);
  return { names, guess };
}

const list = (xs: string[]) => xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`;
const fmt = (x: number) => x.toFixed(x < 0.1 ? 3 : 2);

/** One line on what the recorded results already cover for this device, browser and engines. */
export function novelty(recorded: Entry[], mine: Mine, engines: string[]): { status: 'new' | 'new-browser' | 'new-engine' | 'covered'; text: string; matches: Entry[] } {
  const { names, guess } = models(mine.device);
  const wanted = new Set(names.map(norm));
  const sameDevice = recorded.filter(e => wanted.has(norm(e.device)));
  if (!sameDevice.length) return { status: 'new', matches: [], text: guess ? `No result yet for any of: ${names.join(', ')}. Yours would be the first.` : 'We have no result for this device yet. Yours would be the first.' };
  const which = guess ? ` (${list([...new Set(sameDevice.map(e => e.device))])})` : '';
  const jitOff = mine.jit !== 'on' && mine.jit !== 'unknown';
  const sameBrowser = sameDevice.filter(e => browserKey(e.browser, e.jit) === browserKey(mine.browser, jitOff ? 'off' : 'on'));
  const browser = `${mine.browser.replace(/\s*\d[\d.]*.*$/, '') || 'this browser'}${jitOff ? ' with the JIT off' : ''}`;
  if (!sameBrowser.length) return { status: 'new-browser', matches: sameDevice, text: `We have this device${which}, but not in ${browser}. Yours would be the first there.` };
  const have = new Set(sameBrowser.flatMap(e => Object.keys(e.ms)));
  const missing = engines.filter(e => !have.has(e));
  if (missing.length) return { status: 'new-engine', matches: sameBrowser, text: `We have this device${which} in ${browser}, but not ${list(missing)}.` };
  const ms = sameBrowser[0]!.ms;
  return { status: 'covered', matches: sameBrowser, text: `Already recorded for this device${which} in ${browser}: ${engines.map(e => `${e} ${fmt(ms[e]!)}`).join(', ')} ms.` };
}
