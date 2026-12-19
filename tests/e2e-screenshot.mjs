// 截图功能专项端到端测试：
//   真实 Edge 里放一个普通题目网页（active tab）和一个侧边栏扩展页（inactive tab，模拟 side panel），
//   点“截图” → 页面出现 closed Shadow DOM 选区层 → 鼠标拖动框选 → captureVisibleTab → 裁剪 → 上传到 mock DeepSeek → 回答回传。
// 同时验证：取消截图、Escape、截图被自动发送、用户气泡显示缩略图、图片确实进入 DeepSeek 网页的上传入口。
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { renderMockPage } from './mock-page.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const EXT = path.join(ROOT, 'extension');
const TEST_EXT = path.join(ROOT, '.pw-test-extension-shot');
const OUT = path.join(__dirname, 'screenshots');
const PROFILE = path.join(ROOT, '.pw-profile-e2e-shot');
const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 8788;
const ROOT_URL = `http://127.0.0.1:${PORT}/`;
const QUESTION_URL = ROOT_URL + 'question';

fs.mkdirSync(OUT, { recursive: true });
fs.rmSync(PROFILE, { recursive: true, force: true });
fs.rmSync(TEST_EXT, { recursive: true, force: true });

// 测试版只替换 DeepSeek 地址常量；其余扩展代码与生产一致。
fs.cpSync(EXT, TEST_EXT, { recursive: true });
{
  const manifestPath = path.join(TEST_EXT, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
  manifest.name += ' [E2E-Screenshot]';
  manifest.host_permissions.push(ROOT_URL + '*');
  for (const contentScript of manifest.content_scripts) contentScript.matches.push(ROOT_URL + '*');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  const bgPath = path.join(TEST_EXT, 'src', 'background.js');
  let bg = fs.readFileSync(bgPath, 'utf-8');
  const oldRoot = "const DS_ROOT = 'https://chat.deepseek.com/';";
  const oldHost = "return new URL(url).hostname === 'chat.deepseek.com';";
  if (!bg.includes(oldRoot) || !bg.includes(oldHost)) throw new Error('Could not prepare test extension');
  bg = bg
    .replace(oldRoot, `const DS_ROOT = '${ROOT_URL}';`)
    .replace(oldHost, `return new URL(url).hostname === '127.0.0.1' && new URL(url).port === '${PORT}';`);
  fs.writeFileSync(bgPath, bg, 'utf-8');
}

const TARGET_RECT = { x: 26, y: 190, w: 310, h: 220 };
const SELECTION = { x: 16, y: 180, w: 330, h: 240 };
const QUESTION_PAGE = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <title>在线作业 · 截图测试页</title>
  <style>
    * { box-sizing: border-box; }
    html, body { margin: 0; min-height: 100%; background: #f5f7fc; font-family: "Microsoft YaHei", "Segoe UI", sans-serif; color: #1f2940; }
    .nav { height: 58px; background: #ffffff; border-bottom: 1px solid #e4e9f4; display: flex; align-items: center; padding: 0 24px; color: #4361ae; font-weight: 700; font-size: 18px; }
    .target { position: absolute; left: ${TARGET_RECT.x}px; top: ${TARGET_RECT.y}px; width: ${TARGET_RECT.w}px; height: ${TARGET_RECT.h}px; background: #2563eb; color: #fff; border-radius: 18px; padding: 22px 24px; box-shadow: 0 14px 32px rgba(37, 99, 235, 0.25); }
    .target h1 { margin: 0 0 10px; font-size: 24px; }
    .target p { margin: 0; font-size: 18px; line-height: 1.7; }
    .target .badge { display: inline-block; margin-top: 14px; padding: 3px 10px; border-radius: 999px; background: rgba(255,255,255,0.2); font-size: 13px; }
    .outside { position: absolute; left: 26px; top: 470px; width: 310px; color: #7a86a1; font-size: 14px; line-height: 1.8; }
  </style>
</head>
<body>
  <div class="nav">在线作业 · 高等数学</div>
  <div class="target" id="target">
    <h1>三、解答题</h1>
    <p>求解方程：x² + 1 = 5，并写出完整步骤。</p>
    <span class="badge">拖动框选这一块 · 截图测试</span>
  </div>
  <div class="outside">这是蓝色题目卡片之外的说明文字，不应该出现在裁剪后的截图里。</div>
</body>
</html>`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
function check(name, condition, detail = '') {
  results.push({ name, pass: Boolean(condition), detail });
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
  if (!condition) throw new Error(`Check failed: ${name} ${detail}`);
}

const runtime = { mode: 'normal' };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, ROOT_URL);
  const send = (type, body) => {
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
    res.end(body);
  };
  if (url.pathname === '/question') return send('text/html; charset=utf-8', QUESTION_PAGE);
  if (url.pathname === '/') return send('text/html; charset=utf-8', renderMockPage(runtime.mode));
  res.writeHead(204);
  res.end();
});
await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));

const context = await chromium.launchPersistentContext(PROFILE, {
  executablePath: EDGE,
  headless: true,
  viewport: { width: 390, height: 1250 },
  deviceScaleFactor: 1,
  locale: 'zh-CN',
  args: [
    `--disable-extensions-except=${TEST_EXT}`,
    `--load-extension=${TEST_EXT}`,
    '--no-first-run',
    '--no-default-browser-check',
  ],
});

const problems = [];
try {
  let sw = context.serviceWorkers()[0];
  if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 10000 });
  const extId = new URL(sw.url()).host;

  const panel = await context.newPage();
  panel.on('pageerror', (err) => problems.push('panel pageerror: ' + err.message));
  panel.on('console', (msg) => {
    if (msg.type() === 'error') problems.push('panel console: ' + msg.text());
  });
  await panel.goto(`chrome-extension://${extId}/src/sidepanel.html`, { waitUntil: 'domcontentloaded' });
  await panel.waitForSelector('#screenshotBtn');

  const questionPage = await context.newPage();
  questionPage.on('pageerror', (err) => problems.push('question pageerror: ' + err.message));
  await questionPage.goto(QUESTION_URL, { waitUntil: 'load' });
  await questionPage.bringToFront();
  await sleep(300);
  console.log('Active tab seen by extension page:', await panel.evaluate(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.url));

  const initialShot = await questionPage.screenshot({ path: path.join(OUT, '20-question-page-original.png') });
  check('question page is the active tab', (await questionPage.evaluate(() => document.visibilityState)) === 'visible');
  check('panel initially shows the empty state before screenshot flow', await panel.locator('#emptyState').isVisible());
  check('screenshot button is primary and enabled', (await panel.locator('#screenshotBtn').getAttribute('class')).includes('is-primary') && !(await panel.locator('#screenshotBtn').isDisabled()));

  // --- 1. Full screenshot flow -------------------------------------------------
  await panel.evaluate(() => document.getElementById('screenshotBtn').click());
  await questionPage.waitForSelector('#ds-selection-host', { timeout: 8000 });
  await sleep(120);
  await questionPage.screenshot({ path: path.join(OUT, '21-selection-overlay.png') });
  check('screenshot capture disables screenshot/send controls while selecting', await panel.locator('#screenshotBtn').isDisabled());
  check('screenshot button shows 框选中… while waiting for selection', (await panel.locator('#screenshotLabel').innerText()) === '框选中…');

  // Drag the blue answer card; real pointer events on the closed-shadow overlay.
  await questionPage.mouse.move(SELECTION.x + 2, SELECTION.y + 2);
  await questionPage.mouse.down();
  await questionPage.mouse.move(SELECTION.x + SELECTION.w * 0.5, SELECTION.y + SELECTION.h * 0.6, { steps: 6 });
  await sleep(90);
  await questionPage.screenshot({ path: path.join(OUT, '22-selection-dragging.png') });
  await questionPage.mouse.move(SELECTION.x + SELECTION.w + 2, SELECTION.y + SELECTION.h + 2, { steps: 8 });
  await questionPage.mouse.up();

  // Overlay disappears; background captures and panel crops + auto-submits.
  await questionPage.waitForFunction(() => !document.getElementById('ds-selection-host'), null, { timeout: 5000 });
  check('selection overlay is removed before capture', (await questionPage.locator('#ds-selection-host').count()) === 0);

  // During the job we should see the user's image bubble and then the assistant answer.
  await panel.waitForSelector('.msg.user .user-image', { timeout: 12000 });
  const userBubble = await panel.evaluate(() => {
    const row = [...document.querySelectorAll('.msg.user')].at(-1);
    const img = row.querySelector('.user-image');
    return {
      text: row.querySelector('.user-text')?.textContent || '',
      srcPrefix: img?.getAttribute('src')?.slice(0, 30) || '',
      naturalWidth: img?.naturalWidth || 0,
      naturalHeight: img?.naturalHeight || 0,
      exists: Boolean(img),
    };
  });
  console.log('USER BUBBLE AFTER CAPTURE:', JSON.stringify(userBubble));
  check('cropped screenshot appears in the user bubble', userBubble.exists && userBubble.srcPrefix.startsWith('data:image/png;base64,'));
  check('user bubble uses the default image prompt', userBubble.text.includes('请解答图片中的题目'));
  const cropRatio = userBubble.naturalWidth / userBubble.naturalHeight;
  check(
    'cropped image has the selected region aspect ratio',
    Math.abs(cropRatio - SELECTION.w / SELECTION.h) < 0.03,
    `crop ${userBubble.naturalWidth}x${userBubble.naturalHeight}, ratio ${cropRatio.toFixed(3)}, expected ${(SELECTION.w / SELECTION.h).toFixed(3)}`
  );
  check('cropped image was downscaled only within sensible bounds', userBubble.naturalWidth >= 300 && userBubble.naturalWidth <= 700);

  // Pixel check: the target's solid blue should be preserved (proves overlay dimming was not captured and crop is aligned).
  const pixel = await panel.evaluate(async () => {
    const img = [...document.querySelectorAll('.msg.user .user-image')].at(-1);
    const imgLoaded = img.complete ? Promise.resolve() : new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject; });
    await imgLoaded;
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const sx = Math.round(canvas.width * 0.82);
    const sy = Math.round(canvas.height * 0.84);
    const data = ctx.getImageData(sx, sy, 1, 1).data;
    return { r: data[0], g: data[1], b: data[2], a: data[3], sx, sy };
  });
  console.log('CROPPED PIXEL:', JSON.stringify(pixel));
  check('cropped screenshot has no overlay dimming and aligns to the selected page pixels', pixel.r < 60 && pixel.g > 70 && pixel.g < 130 && pixel.b > 200, JSON.stringify(pixel));

  // Worker page opened in background and received the real file.
  async function findWorkerPage(timeout = 10000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const found = context.pages().find((p) => p.url().startsWith(ROOT_URL) && !p.url().startsWith(QUESTION_URL));
      if (found) return found;
      await sleep(100);
    }
    throw new Error('DeepSeek worker page not found');
  }
  const worker = await findWorkerPage();
  await panel.waitForSelector('.msg.assistant.is-done', { timeout: 25000 });
  const workerState = await worker.evaluate(() => ({
    uploading: window.__MOCK__.uploading,
    attachmentsLeft: window.__MOCK__.attachments,
    lastAttachments: document.querySelector('#messages')?.dataset.lastAttachments,
    lastNames: document.querySelector('#messages')?.dataset.lastAttachmentNames,
    userImages: document.querySelectorAll('.ds-message.mock-user .mock-user-files img').length,
    userText: [...document.querySelectorAll('.ds-message.mock-user')].at(-1)?.innerText || '',
    stopLabel: document.querySelector('#sendButton')?.getAttribute('aria-label'),
  }));
  console.log('WORKER STATE AFTER SCREENSHOT ASK:', JSON.stringify(workerState));
  check('cropped screenshot was inserted into DeepSeek page file input', workerState.lastAttachments === '1' && /^ds-[a-z0-9]+\.png$/.test(workerState.lastNames || ''), JSON.stringify(workerState));
  check('DeepSeek user message contains the uploaded image and default prompt', workerState.userImages === 1 && workerState.userText.includes('请解答图片中的题目'));
  check('upload reached the page before submit (no uploading flag left)', workerState.uploading === false && workerState.attachmentsLeft === 0);
  check('answer streamed back into the panel after screenshot question', (await panel.locator('.msg.assistant.is-done').count()) === 1);
  check('screenshot button returns to idle after sending', (await panel.locator('#screenshotLabel').innerText()) === '截图' && !(await panel.locator('#screenshotBtn').isDisabled()));
  await panel.screenshot({ path: path.join(OUT, '23-screenshot-answer.png') });

  // --- 2. Escape cancels selection and sends nothing -----------------------------
  await panel.evaluate(() => document.getElementById('newChatBtn').click());
  await panel.waitForTimeout(250);
  await panel.evaluate(() => document.getElementById('screenshotBtn').click());
  await questionPage.waitForSelector('#ds-selection-host', { timeout: 8000 });
  await questionPage.keyboard.press('Escape');
  await questionPage.waitForFunction(() => !document.getElementById('ds-selection-host'), null, { timeout: 5000 });
  await panel.waitForFunction(
    () => !document.querySelector('#screenshotBtn').disabled && document.querySelector('#screenshotLabel').textContent === '截图',
    null,
    { timeout: 5000 }
  );
  check('Escape cancels the overlay and restores the screenshot button', (await panel.locator('#screenshotLabel').innerText()) === '截图');
  check('cancelled screenshot created no messages', (await panel.locator('.msg').count()) === 0 && (await panel.locator('#emptyState').isVisible()));

  // --- 3. Tiny accidental drag: overlay stays and lets user retry -------------------
  await panel.evaluate(() => document.getElementById('screenshotBtn').click());
  await questionPage.waitForSelector('#ds-selection-host', { timeout: 8000 });
  await questionPage.mouse.move(60, 60);
  await questionPage.mouse.down();
  await questionPage.mouse.move(62, 62, { steps: 2 });
  await questionPage.mouse.up();
  await sleep(250);
  check('tiny accidental drag keeps the selection overlay open for retry', (await questionPage.locator('#ds-selection-host').count()) === 1);
  await questionPage.keyboard.press('Escape');
  await sleep(250);

  // --- 4. Local image picker uses the same upload path -----------------------------
  const samplePng = path.join(OUT, 'sample-local-question.png');
  // Generate a tiny valid PNG with a minimal 1x1 green pixel via raw bytes.
  const base64Png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  fs.writeFileSync(samplePng, Buffer.from(base64Png, 'base64'));
  await panel.locator('#imagePicker').setInputFiles(samplePng);
  await panel.waitForFunction(
    () => {
      const last = [...document.querySelectorAll('.msg.assistant')].at(-1);
      return Boolean(last && last.classList.contains('is-done'));
    },
    null,
    { timeout: 25000 }
  );
  const localResult = await panel.evaluate(() => ({
    images: document.querySelectorAll('.msg.user .user-image').length,
    assistantDone: document.querySelectorAll('.msg.assistant.is-done').length,
  }));
  const workerAfterLocal = await findWorkerPage();
  const localWorkerState = await workerAfterLocal.evaluate(() => ({
    lastAttachments: document.querySelector('#messages')?.dataset.lastAttachments,
    lastNames: document.querySelector('#messages')?.dataset.lastAttachmentNames,
    userImages: document.querySelectorAll('.ds-message.mock-user .mock-user-files img').length,
  }));
  console.log('LOCAL IMAGE RESULT:', JSON.stringify({ localResult, localWorkerState }));
  check('local image attach shows a thumbnail and completes the answer', localResult.images === 1 && localResult.assistantDone === 1);
  check('local image was uploaded into DeepSeek page file input', localWorkerState.lastAttachments === '1' && /sample-local-question\.png$/.test(localWorkerState.lastNames || ''));
  await panel.screenshot({ path: path.join(OUT, '24-local-image-answer.png') });
} finally {
  console.log(problems.length ? `BROWSER PROBLEMS: ${JSON.stringify(problems)}` : 'No panel/page errors recorded.');
  console.log(`SUMMARY: ${results.filter((r) => r.pass).length}/${results.length} screenshot checks passed`);
  fs.writeFileSync(path.join(OUT, 'results-screenshot.json'), JSON.stringify({ results, problems }, null, 2), 'utf-8');
  await context.close();
  await new Promise((resolve) => server.close(resolve));
}
if (problems.length) process.exitCode = 2;
if (results.some((r) => !r.pass)) process.exitCode = 1;
