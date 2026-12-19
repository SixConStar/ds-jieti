// 用未改动的生产扩展访问真实 chat.deepseek.com（隔离的未登录 profile）。
// 期望：扩展识别到官方登录页，并在侧边栏给出“需要先登录 DeepSeek”的卡片。
// 这验证生产 manifest 的 host 权限、内容脚本匹配和真实跳转路径。
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const EXT = path.join(ROOT, 'extension');
const PROFILE = path.join(ROOT, '.pw-profile-real');
const OUT = path.join(__dirname, 'screenshots');
const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
fs.mkdirSync(OUT, { recursive: true });
fs.rmSync(PROFILE, { recursive: true, force: true });

const context = await chromium.launchPersistentContext(PROFILE, {
  executablePath: EDGE,
  headless: true,
  viewport: { width: 390, height: 1250 },
  locale: 'zh-CN',
  args: [
    `--disable-extensions-except=${EXT}`,
    `--load-extension=${EXT}`,
    '--no-first-run',
    '--no-default-browser-check',
  ],
});
try {
  let sw = context.serviceWorkers()[0];
  if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 10000 });
  const extId = new URL(sw.url()).host;
  const panel = await context.newPage();
  const errors = [];
  panel.on('pageerror', (e) => errors.push(e.message));
  await panel.goto(`chrome-extension://${extId}/src/sidepanel.html`, { waitUntil: 'domcontentloaded' });
  await panel.waitForSelector('.brand-name');
  await panel.locator('#prompt').fill('测试：请解方程 x^2=4');
  await panel.locator('#sendBtn').click();
  await panel.waitForSelector('.msg.assistant.is-login', { timeout: 40000 });
  const state = await panel.evaluate(() => {
    const last = [...document.querySelectorAll('.msg.assistant')].at(-1);
    return {
      cls: last.className,
      status: last.querySelector('.assistant-status-text')?.textContent,
      title: last.querySelector('.state-copy strong')?.textContent,
      message: last.querySelector('.state-message')?.textContent,
    };
  });
  const worker = context.pages().find((p) => p.url().includes('chat.deepseek.com'));
  console.log('REAL WORKER URL:', worker?.url());
  console.log('REAL LOGIN STATE:', JSON.stringify(state, null, 2));
  console.log('ERRORS:', errors);
  await panel.screenshot({ path: path.join(OUT, '10-real-login.png') });
  if (!state.cls.includes('is-login') || !worker?.url().includes('/sign_in')) {
    process.exitCode = 1;
  }
} finally {
  await context.close();
}
