// Opens an experiment's served page in Playwright's Chromium (once: bun x playwright install chromium).
import { chromium } from 'playwright';

export async function openPage(url: string) {
  // The full Chromium build in headless mode: one download covers it and a headed debug run.
  const browser = await chromium.launch({ channel: 'chromium' });
  const page = await browser.newPage();
  await page.goto(url);
  return {
    driver: `Playwright ${(await import('playwright/package.json', { with: { type: 'json' } })).default.version}, Chromium ${browser.version()}`,
    evaluate: (expression: string) => page.evaluate(expression),
    close: () => browser.close(),
  };
}
