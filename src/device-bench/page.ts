// Device bench app, loaded as app.js after the static page has painted. The fixture (fixture.js) and the
// workers load only when the user taps Run, each as a visible step with a timeout. If a worker cannot start,
// the JS engines scan on the page in small steps.
import { detectApp, deviceLabel, fromHints, iphoneCandidates, jitGuess, parseUserAgent, suggestModel, type Hints } from './detect.ts';
import { byMachine, HOSTS, isGeneric, machineName, models, novelty, type Entry } from './recorded.ts';
import { runScan, type PackedFixture } from './scan.ts';

declare const PAGE_VERSION: string;
export const REPO = 'xochi-fi/erc5564-scan-benchmark';
const CHUNK = 250;
const FALLBACK_CHUNK = 10;
const FIXTURE_TIMEOUT_MS = 60_000;
const WORKER_TIMEOUT_MS = 30_000;
/** Full benchmark: each engine is timed on CALIBRATE announcements, then run for about TARGET_MS, within BUDGET_MS in all. */
const ENGINES = ['sdk', 'crypto', 'wasm'];
const CALIBRATE = 250;
const TARGET_MS = 5_000;
const BUDGET_MS = 180_000;
const MAX_COUNT = 1_000_000;

type State = 'idle' | 'running' | 'done' | 'error';
type Boot = { step(name: string): void; fail(message: string): void; ready(): void };
type Scan = { scanMs: number; matches: number; expected: number; verified: boolean };
type Run = { engine: string; count: number; chunk: number; worker: boolean; scanMs: number; msPerAnnouncement: number; matches: number; expectedMatches: number; verified: boolean };
const boot = (window as unknown as { deviceBoot: Boot }).deviceBoot;

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const input = (id: string) => $<HTMLInputElement>(id);
const select = (id: string) => $<HTMLSelectElement>(id);
const show = (id: string, on: boolean) => { $(id).hidden = !on; };

let runs: Run[] = [];
let startedAt = '';
let fixture: PackedFixture | null = null;

function setState(state: State, message = '') {
  document.body.dataset.state = state;
  $('state').textContent = { idle: 'Ready', running: 'Running', done: 'Done', error: 'Error' }[state];
  $('message').textContent = message;
  for (const id of ['run', 'run-one']) $<HTMLButtonElement>(id).disabled = state === 'running';
  show('cancel', state === 'running');
  show('progress-box', state === 'running');
  show('share', state !== 'running' && runs.length > 0);
  updateSubmit();
}
function updateSubmit() {
  const done = document.body.dataset.state === 'done';
  $<HTMLButtonElement>('submit').disabled = !done || !runs.length || !runs.every(r => r.verified) || lockdownMismatch() || !modelOk();
  $('need-model').textContent = !done || !runs.length || modelOk() ? '' : awaitingConfirm() ? 'Confirm the suggested CPU or model, or correct it.' : 'Name the CPU or model above, or tick "I don\'t know".';
}

let worker: Worker | null = null;
let rejectPending: ((e: Error) => void) | null = null;
let cancelled = false;
let timer: ReturnType<typeof setInterval> | null = null;
let wakeLock: { release(): Promise<void> } | null = null;
function stop() {
  worker?.terminate(); worker = null;
  rejectPending?.(new Error('cancelled')); rejectPending = null;
  if (timer) clearInterval(timer); timer = null;
  wakeLock?.release().catch(() => {}); wakeLock = null;
}
const fail = (message: string) => { stop(); setState('error', message); boot.step(`error: ${message}`); };
window.addEventListener('error', e => fail(`Page error: ${e.message}`));
window.addEventListener('unhandledrejection', e => fail(`Page error: ${e.reason instanceof Error ? e.reason.message : String(e.reason)}`));

// ---- detection: user agent, client hints, screen size; every field stays editable ----
const ua = navigator.userAgent;
const parsed = parseUserAgent(ua, navigator.maxTouchPoints ?? 0);
const app = detectApp(ua, 'brave' in navigator);
const hasWasm = typeof WebAssembly === 'object';
const candidates = parsed.device === 'iPhone' ? iphoneCandidates(screen.width, screen.height, devicePixelRatio) : [];
const jit = jitGuess(parsed.os, hasWasm);
const detected: Record<string, unknown> = { ...parsed, app, deviceCandidates: candidates, ...jit, uaChModel: null, uaChPlatform: null, uaChPlatformVersion: null };
// A browser cannot see the CPU: desktops detect as "Linux PC (x86-64)" or "Mac", iPhones as a screen-size guess.
// Those ask for the model, suggesting known machines; leaving it unnamed takes an explicit "I don't know".
let fallback = deviceLabel(parsed.device, parsed.arch);
const guess = candidates.length ? `${candidates.join(' or ')} (guess: pick one)` : '';
const needsModel = candidates.length > 0 || isGeneric(fallback);
const unknown = () => needsModel && input('unknown').checked;
const deviceName = () => unknown() ? fallback : input('device').value.trim();
// A suggestion from the browser's hints needs the user's confirmation; a typed name is its own confirmation.
function webglRenderer(): string | null {
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    if (!gl) return null;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER)) || null;
  } catch { return null; }
}
const hintData: Hints = { renderer: needsModel ? webglRenderer() : null, threads: navigator.hardwareConcurrency ?? null, memoryGiB: (navigator as { deviceMemory?: number }).deviceMemory ?? null,
  arch: parsed.arch, bitness: null, model: null, platformVersion: null, screen: `${screen.width}x${screen.height}@${devicePixelRatio}` };
let suggestion: { label: string; name: string } | null = null;
function applySuggestion() {
  const before = suggestion?.name;
  suggestion = needsModel ? suggestModel(parsed.os, hintData) : null;
  Object.assign(detected, { hints: hintData, suggestion: suggestion?.label ?? null });
  const field = input('device');
  if (suggestion && (field.value === '' || field.value === before)) field.value = suggestion.name;
  show('suggested', !!suggestion);
  $('suggestion').textContent = suggestion ? `Suggested from this browser: ${suggestion.label}.` : '';
}
const awaitingConfirm = () => !!suggestion && !unknown() && deviceName() === suggestion.name && !input('confirm').checked;
const modelOk = () => unknown() || (deviceName() !== '' && !(needsModel && isGeneric(deviceName())) && !awaitingConfirm());
if (needsModel) {
  input('device').placeholder = 'e.g. i7-13700K, M2 MacBook Air, Ryzen 7 5800X';
  $('device-label').textContent = 'CPU or model (a browser cannot see it)';
  show('unknown-box', true);
} else input('device').value = fallback;
function suggest() {
  const names = [...(guess ? models(guess).names : []), ...HOSTS.map(h => h.name), ...recorded.filter(e => !e.unknown).map(e => e.device)];
  $('machines').textContent = '';
  for (const name of new Set(names)) $('machines').appendChild(Object.assign(document.createElement('option'), { value: name }));
  $('known').textContent = needsModel ? `Known: ${[input('os').value, detected.arch, navigator.hardwareConcurrency ? `${navigator.hardwareConcurrency} threads` : ''].filter(Boolean).join(', ')}. Pick a suggestion if this machine is listed.` : '';
}
input('unknown').addEventListener('change', () => { input('device').disabled = input('unknown').checked; summarize(); });
input('confirm').addEventListener('change', () => summarize());
input('os').value = [parsed.os, parsed.osVersion].filter(Boolean).join(' ');
select('class').value = parsed.deviceClass;
const prefilled = { device: input('device').value, os: input('os').value };
input('browser').value = app ?? [parsed.browser, parsed.browserVersion].filter(Boolean).join(' ');
select('jit').value = jit.jitGuess;
/** Lockdown Mode removes WebAssembly; picking it while WebAssembly works means Lockdown is not active here. */
const lockdownMismatch = () => select('jit').value === 'off-lockdown' && hasWasm;
// ---- recorded results, built into the page; this device's line and row ----
const recorded: Entry[] = JSON.parse($('recorded').textContent || '[]');
const mine = () => ({ device: unknown() ? fallback : input('device').value.trim() || guess || fallback, os: input('os').value, browser: input('browser').value, jit: select('jit').value });
function compare() {
  const engines = runs.length ? [...new Set(runs.map(r => r.engine))] : ENGINES.filter(e => e !== 'wasm' || hasWasm);
  const n = novelty(recorded, mine(), engines);
  const unnamed = needsModel && !unknown() && !input('device').value.trim() && !guess;
  $('novelty').textContent = unnamed ? 'Name the CPU or model to see whether we have this machine.' : n.text;
  $('novelty').className = n.status === 'covered' ? 'muted' : 'ok';
  $('submit').textContent = n.status === 'covered' ? 'Submit results' : `Submit results (first for this ${({ new: 'device', 'new-browser': 'browser', 'new-engine': 'engine' } as Record<string, string>)[n.status]})`;
  const me: Entry | null = runs.length ? { ...mine(), ms: Object.fromEntries([...runs].sort((a, b) => a.count - b.count).map(r => [r.engine, r.msPerAnnouncement])) } : null;
  const body = $('compare').querySelector('tbody')!;
  body.textContent = '';
  for (const e of byMachine(me ? [...recorded, me] : recorded)) {
    const tr = body.insertRow();
    if (e === me) tr.className = 'me';
    const name = tr.insertCell();
    name.textContent = e === me ? `This device: ${machineName(e)}` : machineName(e);
    const sub = document.createElement('small');
    sub.textContent = `${e.browser}${e.jit === 'on' ? '' : ' · JIT off'}${n.matches.includes(e) ? ' · same machine' : ''}`;
    name.appendChild(sub);
    for (const k of ['sdk', 'crypto', 'wasm']) tr.insertCell().textContent = e.ms[k] === undefined ? '-' : fmt(e.ms[k]);
  }
  if (!body.rows.length) body.insertRow().insertCell().textContent = 'No results recorded yet.';
}
function fmt(x: number) { return x.toFixed(x < 0.1 ? 3 : 2); }

function summarize() {
  $('summary').textContent = `${select('class').selectedOptions[0]?.text} · ${input('os').value} · ${input('browser').value} · JIT ${select('jit').value}. Change these under Advanced.`;
  $('jit-warning').textContent = lockdownMismatch() ? 'Lockdown Mode is not active in this browser: WebAssembly still works. Results labelled this way cannot be submitted.' : '';
  if (runs.length) refreshResult();
  suggest();
  compare();
  updateSubmit();
}
for (const id of ['device', 'os', 'browser', 'class', 'jit', 'notes']) $(id).addEventListener('input', summarize);
for (const id of ['class', 'jit']) $(id).addEventListener('change', () => { summarize(); if (document.body.dataset.state === 'done') setState('done', $('message').textContent ?? ''); });
$('jit-reason').textContent = `Prefilled: ${jit.jitReason}.`;
$('candidates').textContent = candidates.length ? 'iPhones do not report their model; the suggestions share your screen size.' : '';
const hints = (navigator as unknown as { userAgentData?: { getHighEntropyValues(k: string[]): Promise<Record<string, string>> } }).userAgentData;
hints?.getHighEntropyValues(['model', 'platform', 'platformVersion', 'architecture', 'bitness']).then(v => {
  detected.uaChModel = v.model || null; detected.uaChPlatform = v.platform || null; detected.uaChPlatformVersion = v.platformVersion || null;
  const h = fromHints(parsed.os, v);
  if (h.arch) { detected.arch = h.arch; fallback = deviceLabel(parsed.device, h.arch); }
  // Overwrite only what the user has not edited yet.
  const device = input('device'), os = input('os');
  if (!needsModel && device.value === prefilled.device) device.value = v.model || fallback;
  Object.assign(hintData, { arch: h.arch ?? hintData.arch, bitness: v.bitness || null, model: v.model || null, platformVersion: v.platformVersion || null });
  applySuggestion();
  if (h.osVersion && os.value === prefilled.os) os.value = `${parsed.os} ${h.osVersion}`;
  summarize();
}).catch(() => {});
applySuggestion();
summarize();
$('signals').textContent = `${ua} · screen ${screen.width}×${screen.height} @${devicePixelRatio}x · ${navigator.hardwareConcurrency ?? '?'} cores · WebAssembly ${hasWasm ? 'yes' : 'no'}`;
$('estimate').textContent = `Runs ${hasWasm ? 'sdk, crypto and wasm' : 'sdk and crypto'} for about ${TARGET_MS / 1000} s each: under ${hasWasm ? 30 : 20} s on most devices, ${BUDGET_MS / 60_000} min at most.`;

// ---- loading on demand, each step visible and timed ----
let fixturePromise: Promise<PackedFixture> | null = null;
function loadFixture(): Promise<PackedFixture> {
  const w = window as unknown as { FIXTURE?: PackedFixture };
  if (w.FIXTURE) return Promise.resolve(w.FIXTURE);
  fixturePromise ??= new Promise<PackedFixture>((resolve, reject) => {
    const s = document.createElement('script');
    const t = setTimeout(() => reject(new Error(`fixture.js did not load within ${FIXTURE_TIMEOUT_MS / 1000} s`)), FIXTURE_TIMEOUT_MS);
    s.onload = () => { clearTimeout(t); w.FIXTURE ? resolve(w.FIXTURE) : reject(new Error('fixture.js loaded but defined no fixture')); };
    s.onerror = () => { clearTimeout(t); reject(new Error('fixture.js failed to load')); };
    s.src = `fixture.js?v=${PAGE_VERSION}`;
    document.head.appendChild(s);
  }).catch(e => { fixturePromise = null; throw e; });
  return fixturePromise;
}

/** Starts worker.js or worker-wasm.js and waits for its hello; null when workers are missing, blocked or silent. */
function startWorker(engine: string): Promise<Worker | null> {
  return new Promise(resolve => {
    let w: Worker;
    try {
      if (typeof Worker === 'undefined') return resolve(null);
      w = new Worker(`${engine === 'wasm' ? 'worker-wasm.js' : 'worker.js'}?v=${PAGE_VERSION}`);
    } catch { return resolve(null); }
    const t = setTimeout(() => { w.terminate(); resolve(null); }, WORKER_TIMEOUT_MS);
    w.onmessage = e => { if ((e.data as { type?: string })?.type === 'hello') { clearTimeout(t); resolve(w); } };
    w.onerror = e => { e.preventDefault(); clearTimeout(t); w.terminate(); resolve(null); };
  });
}

/** One engine, ready to scan any count: in a worker, or for JS engines on the page. Null when it cannot run here. */
async function openEngine(engine: string, fx: PackedFixture): Promise<{ worker: boolean; chunk: number; scan(count: number, progress: (done: number) => void): Promise<Scan> } | null> {
  if (engine === 'wasm' && !hasWasm) return null;
  boot.step(`starting ${engine} worker`);
  const w = await startWorker(engine);
  if (w) {
    worker = w;
    return { worker: true, chunk: CHUNK, scan: (count, progress) => new Promise<Scan>((resolve, reject) => {
      rejectPending = reject;
      w.onmessage = (e: MessageEvent<Scan & { type: string; done?: number; message?: string }>) => {
        if (e.data.type === 'progress') progress(e.data.done!);
        else if (e.data.type === 'done') resolve(e.data);
        else if (e.data.type === 'error') reject(new Error(`Scan error: ${e.data.message}`));
      };
      w.onerror = e => { e.preventDefault(); reject(new Error(`Worker error: ${e.message || 'unknown'}`)); };
      w.postMessage({ fixture: fx, engine, count, chunk: CHUNK });
    }) };
  }
  if (engine === 'wasm') return null;
  return { worker: false, chunk: FALLBACK_CHUNK, scan: async (count, progress) => {
    const r = await runScan(fx, engine, count, FALLBACK_CHUNK, progress, () => cancelled);
    return { scanMs: r.scanMs, matches: r.matches.length, expected: r.expected.length, verified: r.verified };
  } };
}

function note(text: string, bad = false) {
  const li = document.createElement('li');
  li.textContent = text;
  if (bad) li.className = 'bad';
  $('runs').appendChild(li);
}

/** Runs each engine in turn. count null: calibrate, then size the run to TARGET_MS within what is left of BUDGET_MS. */
async function bench(engines: string[], fixedCount: number | null) {
  cancelled = false; runs = []; compare(); $('runs').textContent = ''; $('shared').textContent = '';
  setState('running', 'Loading the test data…');
  const bar = $<HTMLProgressElement>('bar');
  bar.max = engines.length; bar.value = 0;
  const t0 = performance.now();
  timer = setInterval(() => { $('elapsed').textContent = `${((performance.now() - t0) / 1000).toFixed(1)} s`; }, 100);
  try { wakeLock = await (navigator as unknown as { wakeLock?: { request(t: string): Promise<{ release(): Promise<void> }> } }).wakeLock?.request('screen') ?? null; } catch { wakeLock = null; }
  try { boot.step('loading fixture'); fixture = await loadFixture(); } catch (e) { return fail(e instanceof Error ? e.message : String(e)); }
  startedAt = new Date().toISOString();
  $('message').textContent = 'Scanning. Keep this tab open and in front until it finishes.';
  for (const [i, engine] of engines.entries()) {
    if (cancelled) return;
    const part = (f: number, label: string) => { bar.value = i + f; $('count-done').textContent = `${engine} (${i + 1} of ${engines.length}): ${label}`; };
    part(0, 'starting');
    const s = await openEngine(engine, fixture);
    if (cancelled) { worker?.terminate(); worker = null; return; }
    if (!s) { note(`${engine}: skipped, ${engine === 'wasm' && !hasWasm ? 'no WebAssembly' : 'needs a Web Worker'}`); continue; }
    try {
      let count = fixedCount;
      if (count === null) {
        boot.step(`calibrating ${engine}`);
        const cal = await s.scan(CALIBRATE, d => part(0.1 * d / CALIBRATE, 'calibrating'));
        if (!cal.verified) throw new Error(`${engine} failed the oracle check while calibrating`);
        const rate = cal.scanMs / CALIBRATE;
        const left = (BUDGET_MS - (performance.now() - t0)) / (engines.length - i);
        if (1000 * rate > left) { note(`${engine}: skipped, too slow for the ${BUDGET_MS / 60_000} min cap`); continue; }
        count = Math.min(MAX_COUNT, Math.max(1000, Math.round(Math.min(TARGET_MS, left) / rate / 1000) * 1000));
      }
      const n = count;
      boot.step(`scanning ${engine} (${s.worker ? 'worker' : 'main thread'})`);
      const r = await s.scan(n, d => part((fixedCount === null ? 0.1 : 0) + (fixedCount === null ? 0.9 : 1) * d / n, `${d.toLocaleString()} of ${n.toLocaleString()}`));
      const run: Run = { engine, count: n, chunk: s.chunk, worker: s.worker, scanMs: Number(r.scanMs.toFixed(1)), msPerAnnouncement: Number((r.scanMs / n).toFixed(4)), matches: r.matches, expectedMatches: r.expected, verified: r.verified };
      runs.push(run);
      note(`${engine}: ${fmt(r.scanMs / n)} ms per announcement over ${n.toLocaleString()} (${(r.scanMs / 1000).toFixed(1)} s), ${r.verified ? 'oracle ok' : 'ORACLE FAILED'}`, !r.verified);
    } catch (e) {
      if (cancelled) return;
      return fail(e instanceof Error ? e.message : String(e));
    } finally {
      worker?.terminate(); worker = null; rejectPending = null;
    }
  }
  stop();
  refreshResult();
  compare();
  const ok = runs.length > 0 && runs.every(r => r.verified);
  setState('done', !runs.length ? 'No engine could run here.' : ok ? 'Submit sends every run above in one GitHub issue.' : 'An oracle check failed: do not submit.');
  boot.step('done');
}

// ---- the submission: every run with the device fields as they are now ----
function submission(): Record<string, unknown> | null {
  if (!runs.length || !fixture) return null;
  return {
    kind: 'device-bench', pageVersion: PAGE_VERSION, startedAt,
    device: deviceName(), deviceUnknown: unknown(), deviceClass: select('class').value, os: input('os').value.trim(), browser: input('browser').value.trim(),
    jit: select('jit').value, notes: input('notes').value.trim() || null,
    detected, userAgent: ua, screen: { width: screen.width, height: screen.height, devicePixelRatio },
    hardwareConcurrency: navigator.hardwareConcurrency ?? null, webAssembly: hasWasm, secureContext: window.isSecureContext,
    seed: fixture.seed, fixtureSha256: fixture.fixtureSha256, packedSha256: fixture.packedSha256, runs,
  };
}
const refreshResult = () => { $<HTMLTextAreaElement>('result').value = JSON.stringify(submission(), null, 2); };

$('run').addEventListener('click', () => bench(ENGINES, null));
$('run-one').addEventListener('click', () => bench([select('engine').value], Number(select('count').value)));
$('cancel').addEventListener('click', () => { cancelled = true; stop(); runs = []; compare(); setState('idle', 'Cancelled.'); boot.step('cancelled'); });

// ---- sharing: nothing leaves the device unless the user clicks one of these ----
const json = () => $<HTMLTextAreaElement>('result').value;
$('submit').addEventListener('click', () => {
  const s = submission();
  if (!s) return;
  const url = `https://github.com/${REPO}/issues/new?template=device-bench.yml&title=${encodeURIComponent(`Device bench: ${String(s.device)}`)}&result=${encodeURIComponent(JSON.stringify(s))}`;
  window.open(url, '_blank', 'noopener');
  $('shared').textContent = 'GitHub opens with everything filled in: press Create. A check then validates the results and opens a pull request that records them.';
});
$('copy').addEventListener('click', async () => {
  const box = $<HTMLTextAreaElement>('result');
  try { await navigator.clipboard.writeText(json()); $('shared').textContent = 'Copied.'; }
  catch { box.focus(); box.select(); try { document.execCommand('copy'); $('shared').textContent = 'Copied.'; } catch { $('shared').textContent = 'Open Result JSON and copy it by hand.'; } }
});
$('download').addEventListener('click', () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([json()], { type: 'application/json' }));
  a.download = `device-bench-${Date.now()}.json`;
  a.click();
});

(window as unknown as { deviceBench: unknown }).deviceBench = { recorded: () => recorded, result: submission, state: () => document.body.dataset.state };
setState('idle', 'Tap Run and keep this tab in front until it finishes.');
boot.ready();
