// `bun run device-bench:build [OUT]`: writes the static device bench site (default work/device-bench/): index.html
// paints with a tiny inline boot script, then loads app.js; fixture.js and worker.js load when the user taps Run.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { hexToBytes } from 'viem';
import { generateFixture, loadFixture } from '../shared/fixtures.ts';
import { entries, type Entry } from './recorded.ts';
import type { PackedFixture } from './scan.ts';

export const BENCH_SEED = 'phone-bench:v1';
export const BENCH_COUNT = 10_000;
export const BENCH_MATCH_EVERY = 1_000;
export const PAGE_VERSION = '11';
/** SHA256 of the packed rows of the 10,000-announcement fixture; the record script accepts only this fixture. */
export const BENCH_PACKED_SHA256 = '59eed706f08063ec731f66f6868376f1bef809c5fcb98151850a11badd00720d';
const ROOT = new URL('../../', import.meta.url).pathname;

/** Recorded results in data/device-bench/, built into the page so it compares without fetching anything. */
export function recordedEntries(dir = `${ROOT}data/device-bench/`): Entry[] {
  return entries(readdirSync(dir).filter(f => f.endsWith('.json')).sort().map(f => JSON.parse(readFileSync(dir + f, 'utf8'))));
}

export async function packedFixture(dir: string, count = BENCH_COUNT, matchEvery = BENCH_MATCH_EVERY): Promise<PackedFixture> {
  await generateFixture(dir, { seed: BENCH_SEED, count, matchEvery });
  return packFrom(dir);
}

/** Packs an existing generated fixture directory. */
export async function packFrom(dir: string): Promise<PackedFixture> {
  const { manifest, announcements } = await loadFixture(dir);
  const { count, matchEvery } = manifest;
  const rows = new Uint8Array(count * 110);
  announcements.forEach((a, i) => {
    const parts = [hexToBytes(a.ephemeralPubKey), hexToBytes(a.stealthAddress), hexToBytes(a.metadata)];
    if (parts[0]!.length !== 33 || parts[1]!.length !== 20 || parts[2]!.length !== 57) throw new Error(`row ${i} has unexpected field sizes`);
    rows.set(parts[0]!, i * 110);
    rows.set(parts[1]!, i * 110 + 33);
    rows.set(parts[2]!, i * 110 + 53);
  });
  return {
    seed: BENCH_SEED, count, matchEvery, fixtureSha256: manifest.fixtureSha256,
    packedSha256: createHash('sha256').update(rows).digest('hex'),
    recipient: manifest.recipient as PackedFixture['recipient'], expectedIndices: manifest.expectedIndices,
    rows: Buffer.from(rows).toString('base64'),
  };
}

const STYLE = `
:root { color-scheme: light dark; --fg: #1f2328; --muted: #59636e; --bg: #ffffff; --line: #d1d9e0; --accent: #2a78d6; --ok: #1a7f37; --bad: #cf222e; --hl: #ddf4ff; }
@media (prefers-color-scheme: dark) { :root { --fg: #f0f6fc; --muted: #9198a1; --bg: #0d1117; --line: #2f353d; --accent: #3987e5; --ok: #3fb950; --bad: #f85149; --hl: #0c2d4b; } }
body { font: 16px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: var(--fg); background: var(--bg); margin: 0 auto; max-width: 640px; padding: 16px; }
h1 { font-size: 22px; margin: 0 0 4px; }
label { display: block; margin: 10px 0 4px; color: var(--muted); font-size: 14px; }
input, select, button, textarea { font: inherit; width: 100%; box-sizing: border-box; padding: 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--bg); color: var(--fg); }
button { margin-top: 12px; font-weight: 600; }
button#run, button.primary { background: var(--accent); color: #fff; border-color: var(--accent); font-size: 18px; }
#runs { padding-left: 20px; } #runs li { margin: 4px 0; }
h2 { font-size: 17px; margin: 20px 0 6px; }
table { width: 100%; border-collapse: collapse; font-size: 14px; } th, td { padding: 6px 4px; border-bottom: 1px solid var(--line); text-align: right; }
th:first-child, td:first-child { text-align: left; } td small { display: block; color: var(--muted); }
tr.me { background: var(--hl); font-weight: 600; }
#novelty { font-weight: 600; }
label.check { display: flex; gap: 8px; align-items: center; color: var(--fg); } label.check input { width: auto; }
button:disabled { opacity: 0.45; }
textarea { height: 14em; font: 12px ui-monospace, Menlo, monospace; }
.muted { color: var(--muted); font-size: 14px; }
.row { display: flex; gap: 8px; } .row > * { flex: 1; }
#statusbar { position: sticky; top: 0; background: var(--bg); padding: 10px 0; border-bottom: 1px solid var(--line); display: flex; align-items: center; gap: 10px; font-weight: 600; z-index: 1; }
#dot { width: 14px; height: 14px; border-radius: 50%; background: var(--muted); flex: none; }
body[data-state="running"] #dot { background: var(--accent); animation: pulse 0.9s ease-in-out infinite; }
body[data-state="done"] #dot { background: var(--ok); } body[data-state="error"] #dot { background: var(--bad); }
body[data-state="error"] #message { color: var(--bad); font-weight: 600; }
@keyframes pulse { 0%, 100% { transform: scale(0.7); opacity: 0.5; } 50% { transform: scale(1.15); opacity: 1; } }
#spinner { width: 18px; height: 18px; border: 3px solid var(--line); border-top-color: var(--accent); border-radius: 50%; animation: spin 0.8s linear infinite; display: inline-block; vertical-align: middle; margin-right: 6px; }
@keyframes spin { to { transform: rotate(360deg); } }
progress { width: 100%; height: 18px; }
.ok { color: var(--ok); font-weight: 600; } .bad { color: var(--bad); font-weight: 600; }
details { margin-top: 12px; }`;

/** Inline boot script: shows each startup step and the details line, loads app.js with a timeout. */
const BOOT = `(function () {
  var V = 'v' + PAGE_VERSION, step = 'page painted';
  function $(id) { return document.getElementById(id); }
  function details() { $('details').textContent = V + ' · step: ' + step + ' · worker: ' + (typeof Worker !== 'undefined' ? 'yes' : 'no') + ' · ' + navigator.userAgent; }
  function fail(message) { document.body.setAttribute('data-state', 'error'); $('state').textContent = 'Error'; $('message').textContent = message; step = 'error: ' + message; details(); }
  window.deviceBoot = { step: function (s) { step = s; details(); }, fail: fail, ready: function () { step = 'ready'; details(); clearTimeout(t); } };
  window.onerror = function (m) { fail('Startup error: ' + m); };
  $('version').textContent = V;
  $('state').textContent = 'Loading';
  $('message').textContent = 'Loading the app (step 1 of 1)…';
  step = 'loading app.js'; details();
  // A cached page may be older than the one served: version.js is never cached and names the served version.
  var v = document.createElement('script');
  v.src = 'version.js?t=' + Date.now();
  v.onload = function () { if (window.SERVED_VERSION && window.SERVED_VERSION !== PAGE_VERSION) { $('stale').hidden = false; $('stale').textContent = 'A newer version (v' + window.SERVED_VERSION + ') is available. Reload the page before running.'; } };
  document.head.appendChild(v);
  var t = setTimeout(function () { fail('app.js did not start within 30 s. Reload; if it stays, read out the details line below.'); }, 30000);
  var s = document.createElement('script');
  s.src = 'app.js?v=' + PAGE_VERSION;
  s.onerror = function () { clearTimeout(t); fail('app.js failed to load. Reload; if it stays, read out the details line below.'); };
  document.head.appendChild(s);
})();`;

export function html(recorded: Entry[] = []): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; worker-src 'self'; child-src 'self'; style-src 'unsafe-inline'; connect-src 'none'; img-src 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Device bench</title><style>${STYLE}</style></head><body data-state="idle">
<h1>ERC-5564 device bench <span id="version" class="muted"></span></h1>
<p class="muted">Times a stealth-address scan on this device. Test data only; nothing leaves the device unless you submit it.</p>
<p id="stale" class="bad" hidden></p>
<div id="statusbar" role="status" aria-live="polite"><span id="dot"></span><span id="state">Loading</span></div>
<p id="message" class="muted">If this text stays, JavaScript did not start: read out the details line at the bottom.</p>
<label for="device" id="device-label">Device</label><input id="device" autocomplete="off" list="machines"><datalist id="machines"></datalist>
<p id="suggested" hidden><span id="suggestion"></span> <label class="check"><input type="checkbox" id="confirm"> That's right</label></p><p id="known" class="muted"></p><label id="unknown-box" class="check" hidden><input type="checkbox" id="unknown"> I don't know</label>
<p id="summary" class="muted"></p><p id="novelty"></p><p id="candidates" class="muted"></p><p id="jit-warning" class="bad"></p>
<div class="row"><button id="run">Run full benchmark</button><button id="cancel" hidden>Cancel</button></div>
<p id="estimate" class="muted"></p>
<div id="progress-box" hidden><p><span id="spinner"></span><span id="count-done"></span> · <span id="elapsed"></span></p><progress id="bar" value="0" max="1"></progress></div>
<ul id="runs"></ul>
<div id="share" hidden>
<button id="submit" class="primary" disabled>Submit results</button><p id="need-model" class="bad"></p>
<div class="row"><button id="copy">Copy</button><button id="download">Download</button></div>
<p id="shared" class="muted"></p>
<details><summary class="muted">Result JSON</summary><textarea id="result" readonly></textarea></details>
</div>
<h2>Recorded devices</h2>
<table id="compare"><thead><tr><th>Device</th><th>sdk</th><th>crypto</th><th>wasm</th></tr></thead><tbody></tbody></table>
<p class="muted">ms per announcement, fastest first. Updated when a submission is merged.</p>
<details id="advanced"><summary>Advanced</summary>
<div class="row"><div><label for="os">OS</label><input id="os" autocomplete="off"></div><div><label for="browser">Browser</label><input id="browser" autocomplete="off"></div></div>
<div class="row"><div><label for="class">Class</label><select id="class"><option value="phone">Phone</option><option value="tablet">Tablet</option><option value="laptop/desktop">Laptop or desktop</option><option value="unknown">Unknown</option></select></div>
<div><label for="jit">JavaScript JIT</label><select id="jit"><option value="on">On (normal)</option><option value="off-lockdown">Off: iOS Lockdown Mode</option><option value="off-other">Off: other</option><option value="unknown">Unknown</option></select></div></div>
<p id="jit-reason" class="muted"></p>
<label for="notes">Notes (charging, low power mode, CPU model)</label><input id="notes" autocomplete="off">
<div class="row"><div><label for="engine">Engine</label><select id="engine"><option value="crypto">crypto</option><option value="sdk">sdk</option><option value="wasm">wasm (libsecp256k1)</option></select></div>
<div><label for="count">Announcements</label><select id="count"><option value="1000">1,000</option><option value="10000">10,000</option><option value="100000">100,000</option></select></div></div>
<button id="run-one">Run once</button>
</details>
<details><summary class="muted">What this page reads</summary><p class="muted">To suggest a CPU or model: the user agent and its client hints (architecture, bitness, model, platform version), the WebGL renderer (GPU or Apple chip), thread count, device memory, screen size and pixel ratio. Nothing is stored or sent except the result you submit, which records these hints so a maintainer can correct a wrong label.</p><p class="muted" id="signals"></p></details>
<p class="muted" id="details" style="word-break: break-all">JavaScript has not run.</p>
<script type="application/json" id="recorded">${JSON.stringify(recorded).replace(/</g, '\\u003c')}</script>
<script>var PAGE_VERSION = ${JSON.stringify(PAGE_VERSION)};
${BOOT}</script>
</body></html>
`;
}

// tiny-secp256k1's browser loader imports the .wasm as a module; swap in a loader that reads wasm-bytes.js.
const wasmLoader: import('bun').BunPlugin = {
  name: 'tiny-secp256k1-wasm',
  setup(build) {
    build.onResolve({ filter: /wasm_loader(\.browser)?\.js$/ }, () => ({ path: `${ROOT}src/device-bench/wasm-loader.ts` }));
  },
};

async function bundle(entry: string): Promise<string> {
  const build = await Bun.build({ entrypoints: [`${ROOT}src/device-bench/${entry}`], target: 'browser', format: 'iife', minify: true, define: { PAGE_VERSION: JSON.stringify(PAGE_VERSION) }, plugins: [wasmLoader] });
  const [artifact] = build.outputs;
  if (!build.success || !artifact) throw new Error(build.logs.join('\n'));
  return artifact.text();
}

/** The site's files by name. */
export async function site(fixture: PackedFixture): Promise<Record<string, string>> {
  return {
    'index.html': html(recordedEntries()),
    'app.js': await bundle('page.ts'),
    'worker.js': await bundle('worker.ts'),
    'version.js': `self.SERVED_VERSION = ${JSON.stringify(PAGE_VERSION)};\n`,
    'fixture.js': `self.FIXTURE = ${JSON.stringify(fixture)};\n`,
    'worker-wasm.js': `importScripts('wasm-bytes.js?v=${PAGE_VERSION}');\n${await bundle('worker-wasm.ts')}`,
    'wasm-bytes.js': `self.SECP256K1_WASM = ${JSON.stringify(Buffer.from(await Bun.file(`${ROOT}node_modules/tiny-secp256k1/lib/secp256k1.wasm`).arrayBuffer()).toString('base64'))};\n`,
  };
}

if (import.meta.main) {
  const out = (Bun.argv[2] ?? `${ROOT}work/device-bench`).replace(/\/?$/, '/');
  const fixtureDir = `${ROOT}work/device-bench/fixture`;
  await mkdir(out, { recursive: true });
  // Reuse a fixture generated earlier; the packed digest below proves it is the pinned one.
  let fixture: PackedFixture;
  try { fixture = await packFrom(fixtureDir); } catch {
    await rm(fixtureDir, { recursive: true, force: true });
    await mkdir(`${ROOT}work/device-bench`, { recursive: true });
    fixture = await packedFixture(fixtureDir);
  }
  if (fixture.packedSha256 !== BENCH_PACKED_SHA256) throw new Error(`packed fixture ${fixture.packedSha256} differs from the pinned ${BENCH_PACKED_SHA256}`);
  for (const [name, body] of Object.entries(await site(fixture))) {
    await writeFile(`${out}${name}`, body);
    console.log(`wrote ${out}${name} (${(body.length / 1024).toFixed(0)} kB)`);
  }
}
