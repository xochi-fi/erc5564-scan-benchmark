// Drives the served page in Playwright WebKit (or another engine): the full benchmark, Cancel, one Advanced run,
// the no-Worker fallback and Submit (window.open is captured, nothing is sent). Usage, inside the Playwright image:
//   node webkit-check.mjs http://127.0.0.1:8790/ [webkit|chromium|firefox] [issues-dir]
// With issues-dir, writes each captured submission as an issue body for `bun run device-bench:record --issue`.
import { writeFileSync } from 'node:fs';
import { chromium, devices, firefox, webkit } from 'playwright';

const [url, engineName = 'webkit', issues] = process.argv.slice(2);
const browser = await { webkit, chromium, firefox }[engineName].launch();
const report = { engine: engineName, version: browser.version(), checks: [] };
const check = (name, ok, detail = null) => { report.checks.push({ name, ok, detail }); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Polls with page.evaluate: waitForFunction evaluates strings, which the page's CSP forbids.
async function waitState(page, states, ms) {
  const end = Date.now() + ms;
  for (;;) {
    const state = await page.evaluate(() => document.body.dataset.state);
    if (states.includes(state)) return state;
    if (Date.now() > end) throw new Error(`state ${state} after ${ms} ms`);
    await sleep(100);
  }
}

// The "new to us" line for a new device, a recorded device in a new browser, and a recorded device and browser.
async function novelty(context) {
  const page = await context.newPage();
  await page.goto(url);
  await waitState(page, ['idle'], 30000);
  const recorded = await page.evaluate(() => window.deviceBench.recorded());
  check('recorded results built into the page', recorded.length > 0 && (await page.$$('#compare tbody tr')).length === recorded.length, recorded.map(e => e.device));
  const line = async (device, browser) => {
    await page.fill('#device', device);
    if (browser) { await page.click('#advanced summary'); await page.fill('#browser', browser); await page.click('#advanced summary'); }
    return { novelty: await page.textContent('#novelty'), submit: await page.textContent('#submit'), runEnabled: !(await page.isDisabled('#run')) };
  };
  const fresh = await line('Nokia 3310');
  check('new device: says it would be the first', fresh.novelty.includes('Yours would be the first') && fresh.submit.includes('first for this device') && fresh.runEnabled, fresh);
  const e = recorded[0];
  const browserName = e.browser.replace(/\s*\d.*$/, '');
  const covered = await line(` ${e.device.toUpperCase()} `, e.browser);
  check('known device and browser: shows the recorded numbers', covered.novelty.startsWith('Already recorded') && /ms\.$/.test(covered.novelty) && covered.submit === 'Submit results', covered);
  const other = await line(e.device, browserName === 'Firefox' ? 'Safari 26' : 'Firefox 140');
  check('known device, new browser: names the new part', other.novelty.includes('but not in') && other.submit.includes('first for this browser'), other);
  await page.close();
}

// A desktop or a guessed iPhone names no model: Submit waits for one, or for an explicit "I don't know".
async function generic(context) {
  await context.addInitScript(() => { window.open = u => { window.opened = u; return null; }; });
  const page = await context.newPage();
  await page.goto(url);
  await waitState(page, ['idle'], 30000);
  await sleep(300);
  const options = await page.$$eval('#machines option', o => o.map(x => x.value));
  check('generic: asks for the CPU or model, suggests hosts and recorded machines', await page.isVisible('#unknown-box') && (await page.textContent('#device-label')).startsWith('CPU or model')
    && options.includes('i7-13700K (Bazzite)') && options.includes('Apple M1 (MacBook)') && (await page.textContent('#known')).includes('threads'), { options, known: await page.textContent('#known'), novelty: await page.textContent('#novelty') });
  await page.click('#advanced summary');
  await page.selectOption('#engine', 'wasm');
  await page.selectOption('#count', '1000');
  await page.click('#run-one');
  await waitState(page, ['done'], 120000);
  const blocked = { disabled: await page.isDisabled('#submit'), need: await page.textContent('#need-model') };
  await page.fill('#device', 'Linux PC');
  check('generic: Submit waits for a model, a generic name is not one', blocked.disabled && blocked.need.includes("I don't know") && await page.isDisabled('#submit'), blocked);
  await page.check('#unknown');
  const unknown = await page.evaluate(() => window.deviceBench.result());
  check('generic: "I don\'t know" records the detected name as unknown', !(await page.isDisabled('#submit')) && unknown.deviceUnknown === true && /PC|Mac|iPhone/.test(unknown.device), { device: unknown.device, deviceUnknown: unknown.deviceUnknown, hints: unknown.detected.hints, suggestion: unknown.detected.suggestion });
  await page.click('#submit');
  const sent = JSON.parse(new URL(await page.evaluate(() => window.opened)).searchParams.get('result'));
  if (issues) writeFileSync(`${issues}/${engineName}-unknown.md`, `### Result JSON\n\n\`\`\`json\n${JSON.stringify(sent, null, 2)}\n\`\`\`\n`);
  await page.uncheck('#unknown');
  await page.fill('#device', 'i7-13700K (Bazzite)');
  const known = { novelty: await page.textContent('#novelty'), result: await page.evaluate(() => window.deviceBench.result()) };
  const firefox = engineName === 'firefox';
  check(`generic: a known machine is recognised (${firefox ? 'same browser' : 'new browser'})`, !(await page.isDisabled('#submit')) && known.result.deviceUnknown === false
    && known.novelty.startsWith(firefox ? 'Already recorded for this machine' : 'Known machine, new browser'), known.novelty);
  const rows = await page.$$eval('#compare tbody tr', r => r.map(x => ({ me: x.className === 'me', text: x.cells[0].textContent })));
  check('generic: this run sits with its machine in the table', Math.abs(rows.findIndex(r => r.me) - rows.findIndex(r => r.text.startsWith('i7-13700K (Bazzite)'))) === 1, rows);
  await page.close();
}

// A WebGL renderer naming a chip or GPU prefills a guess that Submit waits on until the user confirms it.
async function suggested(context, renderer, expectName) {
  await context.addInitScript(r => {
    const real = WebGLRenderingContext.prototype.getParameter;
    WebGLRenderingContext.prototype.getParameter = function (p) { return p === 0x9246 || p === 0x1F01 ? r : real.call(this, p); };
  }, renderer);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(url);
  await waitState(page, ['idle'], 30000);
  await sleep(500);
  const shown = { device: await page.inputValue('#device'), suggestion: await page.textContent('#suggestion') };
  if (!(await page.isVisible('#suggested'))) {
    // Headless browsers without WebGL have no renderer to read: the page must simply ask, without errors.
    const webgl = await page.evaluate(() => !!document.createElement('canvas').getContext('webgl'));
    check(`suggested: no WebGL here (${!webgl}), so no guess and no error`, !webgl && shown.device === '' && errors.length === 0, { shown, webgl, errors });
    return page.close();
  }
  await page.click('#advanced summary');
  await page.selectOption('#engine', 'wasm');
  await page.selectOption('#count', '1000');
  await page.click('#run-one');
  await waitState(page, ['done'], 120000);
  const waiting = { disabled: await page.isDisabled('#submit'), need: await page.textContent('#need-model') };
  await page.check('#confirm');
  const result = await page.evaluate(() => window.deviceBench.result());
  check(`suggested: ${expectName} prefilled as a guess, confirmed before Submit, hints recorded`, shown.device.startsWith(expectName) && shown.suggestion.includes('guess')
    && waiting.disabled && waiting.need.includes('Confirm') && !(await page.isDisabled('#submit')) && result.device.startsWith(expectName)
    && result.detected.hints.renderer === renderer && result.detected.suggestion.includes('guess') && errors.length === 0, { shown, waiting, hints: result.detected.hints, errors });
  await page.close();
}

async function run(context, label, { cancel = false, once = null } = {}) {
  await context.addInitScript(() => { window.open = u => { window.opened = u; return null; }; });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(url);
  await waitState(page, ['idle', 'error'], 30000);
  await sleep(300);
  check(`${label}: idle on load, estimate shown`, await page.textContent('#state') === 'Ready' && (await page.textContent('#estimate')).includes('min at most'), await page.textContent('#estimate'));
  const asks = await page.isVisible('#unknown-box');
  check(`${label}: device prefilled, or the model asked for`, asks || (await page.inputValue('#device')).length > 0, { device: await page.inputValue('#device'), asks, label: await page.textContent('#device-label') });
  if (once) {
    await page.click('#advanced summary');
    await page.selectOption('#engine', once.engine);
    await page.selectOption('#count', once.count);
    await page.click('#run-one');
  } else await page.click('#run');
  await waitState(page, ['running'], 5000);
  check(`${label}: running state visible`, await page.isVisible('#progress-box') && await page.isDisabled('#run') && await page.isVisible('#cancel'));
  const t = Date.now();
  await page.evaluate(() => document.getElementById('elapsed').textContent);
  check(`${label}: page responsive while running`, Date.now() - t < 500, `${Date.now() - t} ms`);
  if (cancel) {
    await sleep(1500);
    await page.click('#cancel');
    check(`${label}: cancel returns to idle`, await page.evaluate(() => document.body.dataset.state) === 'idle');
  } else {
    const started = Date.now();
    await waitState(page, ['done', 'error'], 240000);
    const result = await page.evaluate(() => window.deviceBench.result());
    const runs = result?.runs ?? [];
    check(`${label}: done, every run verified`, await page.evaluate(() => document.body.dataset.state) === 'done' && runs.length > 0 && runs.every(r => r.verified),
      { seconds: Math.round((Date.now() - started) / 1000), runs: runs.map(r => ({ engine: r.engine, count: r.count, scanMs: r.scanMs, ms: r.msPerAnnouncement, worker: r.worker })), notes: await page.$$eval('#runs li', l => l.map(x => x.textContent)) });
    if (!once) check(`${label}: every run lasts over 1.5 s`, runs.every(r => r.scanMs > 1500));
    const table = await page.$$eval('#compare tbody tr', rows => rows.map(r => ({ me: r.className === 'me', sdk: r.cells[1]?.textContent, text: r.cells[0]?.textContent })));
    const sdks = table.map(r => Number(r.sdk)).filter(Number.isFinite);
    check(`${label}: this device highlighted among recorded, fastest first`, table.filter(r => r.me).length === 1 && table.length >= 2 && (once || sdks.every((x, i) => i === 0 || sdks[i - 1] <= x)), table);
    await page.fill('#device', `${label} (edited)`);
    await page.click('#submit');
    const opened = await page.evaluate(() => window.opened);
    const sent = opened && JSON.parse(new URL(opened).searchParams.get('result'));
    check(`${label}: submit opens one issue with every run and the edited name`, opened?.includes('template=device-bench.yml') && sent?.runs.length === runs.length && sent.device === `${label} (edited)`, opened?.length);
    check(`${label}: says what happens next`, (await page.textContent('#shared')).includes('pull request'));
    if (issues && sent) writeFileSync(`${issues}/${engineName}-${label.replace(/\W+/g, '-')}.md`, `### Result JSON\n\n\`\`\`json\n${JSON.stringify(sent, null, 2)}\n\`\`\`\n\n### Credit\n\n- [ ] Record my GitHub handle with the result\n`);
  }
  check(`${label}: no uncaught errors`, errors.length === 0, errors);
  await page.close();
}

await novelty(await browser.newContext());
await suggested(await browser.newContext(), engineName === 'webkit' ? 'ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)' : 'Mesa Intel(R) Graphics (RPL-S)', engineName === 'webkit' ? 'Apple M2' : 'Intel 13th/14th-gen Core desktop');
if (engineName !== 'webkit') await generic(await browser.newContext());
else await generic(await browser.newContext({ ...devices['iPhone 15'] }));
await run(await browser.newContext(), 'full');
if (engineName === 'webkit') await run(await browser.newContext({ ...devices['iPhone 15'] }), 'emulated iPhone 15');
await run(await browser.newContext(), 'cancel', { cancel: true });
await run(await browser.newContext(), 'advanced wasm 100000', { once: { engine: 'wasm', count: '100000' } });
const noWorker = await browser.newContext();
await noWorker.addInitScript(() => { delete window.Worker; });
await run(noWorker, 'no-worker fallback');
await browser.close();
console.log(JSON.stringify(report, null, 2));
process.exitCode = report.checks.every(c => c.ok) ? 0 : 1;
