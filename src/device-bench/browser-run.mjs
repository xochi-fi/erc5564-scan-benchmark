// One full page run in a Playwright browser, written as an issue body for `bun run device-bench:record --issue`.
// Inside the Playwright image: node browser-run.mjs URL chromium DEVICE OUT.md
import { writeFileSync } from 'node:fs';
import { chromium, firefox, webkit } from 'playwright';

const [url, engine, device, out] = process.argv.slice(2);
const browser = await { chromium, firefox, webkit }[engine].launch();
const page = await (await browser.newContext()).newPage();
await page.addInitScript(() => { window.open = u => { window.opened = u; return null; }; });
const state = () => page.evaluate(() => document.body.dataset.state);
await page.goto(url);
for (let t = Date.now(); await state() !== 'idle'; ) { if (Date.now() - t > 30000) throw new Error('page not idle'); await page.waitForTimeout(100); }
await page.fill('#device', device);
await page.click('#run');
for (let t = Date.now(); !['done', 'error'].includes(await state()); ) { if (Date.now() - t > 300000) throw new Error('run timed out'); await page.waitForTimeout(500); }
if (await page.isVisible('#confirm')) await page.check('#confirm');
await page.click('#submit');
const sent = JSON.parse(new URL(await page.evaluate(() => window.opened)).searchParams.get('result'));
writeFileSync(out, `### Result JSON\n\n\`\`\`json\n${JSON.stringify(sent, null, 2)}\n\`\`\`\n`);
console.log(browser.version(), sent.browser, sent.runs.map(r => `${r.engine} ${r.msPerAnnouncement}`).join(', '));
await browser.close();
