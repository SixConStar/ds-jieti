import { chromium } from 'playwright-core';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extPath = process.env.EXT_PATH ? path.resolve(process.env.EXT_PATH) : path.resolve(__dirname, '..', 'extension');
const browser = process.env.BROWSER || 'edge';
const executablePath =
  browser === 'edge' ? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe' : undefined;
const profile = path.resolve(__dirname, '..', `.pw-profile-load-${browser}`);
fs.rmSync(profile, { recursive: true, force: true });

const context = await chromium.launchPersistentContext(profile, {
  executablePath,
  headless: true,
  viewport: { width: 390, height: 1250 },
  args: [
    `--disable-extensions-except=${extPath}`,
    `--load-extension=${extPath}`,
    '--no-first-run',
    '--no-default-browser-check',
  ],
});
try {
  await new Promise((r) => setTimeout(r, 2500));
  console.log('service workers:', context.serviceWorkers().map((w) => w.url()));
  let [sw] = context.serviceWorkers();
  if (!sw) {
    sw = await context.waitForEvent('serviceworker', { timeout: 8000 }).catch(() => null);
  }
  if (sw) {
    console.log('SW:', sw.url());
    console.log('panel behavior:', await sw.evaluate(() => chrome.sidePanel.getPanelBehavior()).catch((e) => String(e)));
    console.log('panel options:', await sw.evaluate(() => chrome.sidePanel.getOptions({})).catch((e) => String(e)));
    const id = new URL(sw.url()).host;
    const page = await context.newPage();
    await page.goto(`chrome-extension://${id}/src/sidepanel.html`);
    await page.waitForTimeout(1000);
    console.log('sidepanel title:', await page.title());
    console.log('brand:', await page.locator('.brand-name').innerText().catch(() => 'NOT FOUND'));
    await page.screenshot({ path: path.resolve(__dirname, `ui-${browser}-probe.png`) });
  } else {
    console.log('No extension service worker. Extension was not loaded.');
  }
} finally {
  await context.close();
}
