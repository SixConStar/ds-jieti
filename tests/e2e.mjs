import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { renderMockPage, renderLoginPage } from './mock-page.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const EXT = path.join(ROOT, 'extension');
const TEST_EXT = path.join(ROOT, '.pw-test-extension');
const OUT = path.join(__dirname, 'screenshots');
const PROFILE = path.join(ROOT, '.pw-profile-e2e');
const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 8787;
const ROOT_URL = `http://127.0.0.1:${PORT}/`;

fs.mkdirSync(OUT, { recursive: true });
fs.rmSync(PROFILE, { recursive: true, force: true });
fs.rmSync(TEST_EXT, { recursive: true, force: true });

// Playwright 的 BrowserContext.route 拦不到扩展后台 chrome.tabs.create 发起的主文档请求。
// 因此端到端测试复制一份扩展，仅把 DeepSeek 的地址常量指向本地 mock 服务器；其余代码完全一致。
fs.cpSync(EXT, TEST_EXT, { recursive: true });
{
  const manifestPath = path.join(TEST_EXT, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
  manifest.name += ' [E2E]';
  manifest.host_permissions.push(ROOT_URL + '*');
  for (const contentScript of manifest.content_scripts) contentScript.matches.push(ROOT_URL + '*');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  const bgPath = path.join(TEST_EXT, 'src', 'background.js');
  let bg = fs.readFileSync(bgPath, 'utf-8');
  const beforeRoot = "const DS_ROOT = 'https://chat.deepseek.com/';";
  const beforeHost = "return new URL(url).hostname === 'chat.deepseek.com';";
  if (!bg.includes(beforeRoot) || !bg.includes(beforeHost)) {
    throw new Error('Could not prepare test extension: expected constants were not found in background.js');
  }
  bg = bg.replace(beforeRoot, `const DS_ROOT = '${ROOT_URL}';`).replace(
    beforeHost,
    `return new URL(url).hostname === '127.0.0.1' && new URL(url).port === '${PORT}';`
  );
  fs.writeFileSync(bgPath, bg, 'utf-8');
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
function check(name, condition, detail = '') {
  results.push({ name, pass: Boolean(condition), detail });
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
  if (!condition) throw new Error(`Check failed: ${name} ${detail}`);
}

const runtime = { mode: 'normal' };
const problems = [];

const server = http.createServer((req, res) => {
  const url = new URL(req.url, ROOT_URL);
  const sendHtml = (status, body, headers = {}) => {
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...headers });
    res.end(body);
  };
  if (runtime.mode === 'login') {
    if (url.pathname === '/') {
      res.writeHead(302, { location: '/sign_in' });
      res.end();
      return;
    }
    if (url.pathname === '/sign_in') {
      sendHtml(200, renderLoginPage());
      return;
    }
  }
  if (url.pathname === '/' || url.pathname === '') {
    sendHtml(200, renderMockPage(runtime.mode));
    return;
  }
  res.writeHead(204);
  res.end();
});
await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));

const context = await chromium.launchPersistentContext(PROFILE, {
  executablePath: EDGE,
  headless: true,
  viewport: { width: 390, height: 1250 },
  locale: 'zh-CN',
  timezoneId: 'Asia/Shanghai',
  args: [
    `--disable-extensions-except=${TEST_EXT}`,
    `--load-extension=${TEST_EXT}`,
    '--no-first-run',
    '--no-default-browser-check',
  ],
});

let sw = context.serviceWorkers()[0];
if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 10000 });
const extId = new URL(sw.url()).host;
console.log('Extension id:', extId);

const panel = await context.newPage();
panel.on('pageerror', (err) => problems.push('panel pageerror: ' + err.message));
panel.on('console', (msg) => {
  if (msg.type() === 'error') problems.push('panel console: ' + msg.text());
});
await panel.goto(`chrome-extension://${extId}/src/sidepanel.html`, { waitUntil: 'domcontentloaded' });
await panel.waitForSelector('.brand-name');
await panel.waitForTimeout(500);

async function getWorkerPage(timeout = 12000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const found = context.pages().find((p) => p.url().startsWith(ROOT_URL));
    if (found) return found;
    await sleep(100);
  }
  throw new Error('Worker page did not appear');
}

async function currentWorkerPage() {
  const found = context.pages().find((p) => p.url().startsWith(ROOT_URL));
  return found || null;
}

async function submitQuestion(text) {
  await panel.locator('#prompt').fill(text);
  await panel.waitForTimeout(80);
  await panel.locator('#sendBtn').click();
}

async function resetBridge() {
  await panel.evaluate(async () => {
    await chrome.runtime.sendMessage({ type: 'bridge.reset' });
  });
  await panel.waitForTimeout(250);
  // Close any leftover DeepSeek pages created by tests so the next run starts clean.
  for (const p of context.pages()) {
    if (p.url().startsWith(ROOT_URL)) await p.close().catch(() => {});
  }
}

async function lastAssistantState() {
  return panel.evaluate(() => {
    const nodes = [...document.querySelectorAll('.msg.assistant')];
    const el = nodes.at(-1);
    return {
      count: nodes.length,
      cls: el?.className || '',
      statusText: el?.querySelector('.assistant-status-text')?.textContent || '',
      answerText: el?.querySelector('.answer')?.innerText || '',
      answerHtml: el?.querySelector('.answer')?.innerHTML || '',
      stateTitle: el?.querySelector('.state-copy strong')?.textContent || '',
      stateMessage: el?.querySelector('.state-message')?.textContent || '',
      waitingVisible: el ? !el.querySelector('.waiting').hidden : false,
    };
  });
}

// ---------------------------------------------------------------------------
// 1. Rebranded, ad-free empty-state baseline
// ---------------------------------------------------------------------------
await panel.screenshot({ path: path.join(OUT, '01-empty.png') });

const metrics = await panel.evaluate(() => {
  const rect = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  };
  const styles = (sel) => {
    const el = document.querySelector(sel);
    const cs = getComputedStyle(el);
    return {
      fontSize: cs.fontSize,
      lineHeight: cs.lineHeight,
      color: cs.color,
      borderColor: cs.borderColor,
      background: cs.backgroundImage,
    };
  };
  return {
    viewport: { w: innerWidth, h: innerHeight },
    contentWidth: document.querySelector('.scroll-area').clientWidth,
    topbar: rect('.topbar'),
    brandLogo: rect('.brand-logo'),
    brandTag: rect('.brand-tag'),
    emptyState: rect('.empty-state'),
    emptyTitle: rect('.empty-title'),
    toolbar: rect('.toolbar'),
    thinkingPill: rect('#thinkingToolBtn'),
    newChatBtn: rect('#newChatBtn'),
    helpToolBtn: rect('#helpToolBtn'),
    inputShell: rect('.input-shell'),
    sendBtn: rect('.send-btn'),
    attachBtn: rect('.attach-btn'),
    brandFont: styles('.brand-name'),
    brandTagStyle: styles('.brand-tag'),
    emptyTitleStyle: styles('.empty-title'),
    promptStyle: styles('.prompt'),
  };
});
console.log('LAYOUT METRICS:', JSON.stringify(metrics, null, 2));
check('initial UI is empty (no messages)', (await panel.locator('.msg').count()) === 0);
check('initial send button disabled', await panel.locator('#sendBtn').isDisabled());
check('new brand name is shown', (await panel.locator('.brand-name').innerText()) === 'DS解题' && (await panel.title()).startsWith('DS解题'));
check('empty-state welcome is visible and centered', await panel.locator('#emptyState').isVisible());
check(
  'all ad / old-plugin chrome removed from panel',
  (await panel.locator('.promo-banner, .notice-card, .card-black, .card-blue, .card-pink, .bili-cta, .brand-vip, #collapseBtn, #promoBtn, #platformCard').count()) === 0
);
const adWords = await panel.evaluate(() => document.body.innerText);
check('no VIP / 广告 / 原插件 copy remains in UI', !/VIP|升级|B站|原插件|推广|适配你需要的平台/.test(adWords));
check('thinking toggle defaults to on', (await panel.locator('#thinkingToolBtn').getAttribute('aria-pressed')) === 'true' && (await panel.locator('#thinkingState').innerText()) === '已开启');

// ---------------------------------------------------------------------------
// 2. Normal full round-trip: deep-think toggle, send, streaming, final answer
// ---------------------------------------------------------------------------
await panel.locator('#prompt').fill('求解方程 x^2 + 1 = 5，并给出步骤。');
await panel.waitForTimeout(80);
check('typed send button becomes active', (await panel.locator('#sendBtn').getAttribute('class')).includes('is-active'));
await panel.locator('#sendBtn').click();

const worker = await getWorkerPage();
await worker.waitForSelector('textarea[name="user query"]', { timeout: 10000 }).catch(() => {});
const workerUrl = worker.url();
console.log('Worker URL after first ask:', workerUrl);

await panel.waitForSelector('.msg.assistant .answer', { timeout: 15000 });
await panel.waitForFunction(
  () => {
    const last = [...document.querySelectorAll('.msg.assistant')].at(-1);
    const el = last?.querySelector('.answer');
    return Boolean(el && el.innerText.trim().length > 10 && last.classList.contains('is-streaming'));
  },
  null,
  { timeout: 12000 }
);
await panel.screenshot({ path: path.join(OUT, '02-streaming.png') });

await panel.waitForSelector('.msg.assistant.is-done', { timeout: 20000 });
const finalState = await lastAssistantState();
console.log('FINAL STATE:', JSON.stringify({ ...finalState, answerHtml: finalState.answerHtml.slice(0, 400) }, null, 2));
check('final assistant marked done', finalState.cls.includes('is-done'));
check('empty state hides once a conversation starts', await panel.locator('#emptyState').isHidden());
check('final answer text includes result', finalState.answerText.includes('x₁ = 2') && finalState.answerText.includes('x₂ = -2'));
check('final answer preserves headings/bold/code', finalState.answerHtml.includes('<strong>') && finalState.answerHtml.includes('<pre>') && finalState.answerHtml.includes('<code>'));
check('KaTeX markup preserved and inline katex style kept', finalState.answerHtml.includes('class="katex"') && finalState.answerHtml.includes('katex-html'));
check('thinking summary surfaced', (await panel.locator('.msg.assistant .thinking-chip').innerText()).includes('已思考'));
check('panel input cleared after send', (await panel.locator('#prompt').inputValue()) === '');
const toggleState = await worker.evaluate(() => {
  const el = document.querySelector('.ds-toggle-button');
  return { pressed: el?.getAttribute('aria-pressed'), text: el?.innerText, url: location.href };
});
check('DeepSeek web thinking toggle was turned on', toggleState.pressed === 'true', JSON.stringify(toggleState));
const workerMockState = await worker.evaluate(() => ({
  userMessages: document.querySelectorAll('.ds-message.mock-user').length,
  finished: document.querySelector('.messages')?.dataset.finished,
  composer: document.querySelector('textarea[name="user query"]')?.value,
  stopButton: document.querySelector('.ds-button')?.getAttribute('aria-label'),
}));
check('question was submitted to the web page', workerMockState.userMessages === 1 && workerMockState.finished === '1', JSON.stringify(workerMockState));
await panel.screenshot({ path: path.join(OUT, '03-answer.png') });

const storedHistory = await panel.evaluate(async () => (await chrome.storage.local.get('dsWebHistoryV1'))['dsWebHistoryV1'] || []);
check('final answer persisted to local history', storedHistory.some((x) => x.role === 'assistant' && x.status === 'done' && (x.text || '').includes('x₁ = 2')));

// metrics while conversation is present
const afterChatLayout = await panel.evaluate(() => {
  const msgs = document.querySelector('.messages').getBoundingClientRect();
  const card = document.querySelector('.assistant-card').getBoundingClientRect();
  const bubble = document.querySelector('.user-bubble').getBoundingClientRect();
  const areas = document.querySelector('.answer').getBoundingClientRect();
  const scroll = document.querySelector('.scroll-area');
  return {
    messages: { x: msgs.x, y: msgs.y, w: msgs.width, h: msgs.height },
    assistantCard: { x: card.x, y: card.y, w: card.width, h: card.height },
    userBubble: { x: bubble.x, y: bubble.y, w: bubble.width, h: bubble.height },
    answer: { x: areas.x, y: areas.y, w: areas.width, h: areas.height },
    scroll: { top: scroll.scrollTop, height: scroll.scrollHeight, client: scroll.clientHeight },
    emptyHidden: document.querySelector('#emptyState').hidden,
  };
});
console.log('AFTER CHAT LAYOUT:', JSON.stringify(afterChatLayout, null, 2));

// ---------------------------------------------------------------------------
// 3. Second question starts a fresh DeepSeek conversation (reload path)
// ---------------------------------------------------------------------------
await worker.evaluate(() => {
  window.__oldDocumentMarker = 'first-chat';
});
await submitQuestion('再帮我解释一下第二步的移项。');
await panel.waitForFunction(
  () => document.querySelectorAll('.msg.assistant.is-done').length === 2,
  null,
  { timeout: 25000 }
);
const workerAfterSecond = await getWorkerPage();
await workerAfterSecond.waitForLoadState('domcontentloaded').catch(() => {});
const freshMarker = await workerAfterSecond.evaluate(() => ({
  oldMarker: window.__oldDocumentMarker ?? null,
  userMessages: document.querySelectorAll('.ds-message.mock-user').length,
  finished: document.querySelector('.messages')?.dataset.finished,
  assistantText: document.querySelector('.ds-assistant-message-main-content')?.innerText || '',
}));
console.log('SECOND TURN WORKER:', JSON.stringify(freshMarker));
check('second ask reloaded into a fresh DeepSeek conversation', freshMarker.oldMarker === null && freshMarker.userMessages === 1 && freshMarker.finished === '1');
check('second answer also completed in panel', (await panel.locator('.msg.assistant.is-done').count()) === 2);
await panel.screenshot({ path: path.join(OUT, '04-two-turns.png') });

// ---------------------------------------------------------------------------
// 4. Login-required path + retry after simulated login
// ---------------------------------------------------------------------------
await resetBridge();
runtime.mode = 'login';
await submitQuestion('登录后请解答：1+1 等于几？');
await panel.waitForSelector('.msg.assistant.is-login', { timeout: 15000 });
const loginState = await lastAssistantState();
console.log('LOGIN STATE:', JSON.stringify(loginState, null, 2));
check('login-required card shown', loginState.statusText.includes('需要登录') && loginState.stateTitle.includes('需要先登录'));
const loginButtons = await panel.locator('.msg.assistant.is-login .state-actions button').allTextContents();
check('login card offers open/login + retry buttons', loginButtons.includes('打开 DeepSeek 登录') && loginButtons.includes('我已完成登录，重试'), JSON.stringify(loginButtons));
await panel.screenshot({ path: path.join(OUT, '05-login-required.png') });

// Simulate the user completing login in the background DeepSeek tab.
const loginWorker = await getWorkerPage();
check('worker tab redirected to official sign-in URL', loginWorker.url().includes('/sign_in'), loginWorker.url());
runtime.mode = 'normal';
await loginWorker.goto(ROOT_URL, { waitUntil: 'domcontentloaded' });
await loginWorker.waitForSelector('textarea[name="user query"]', { timeout: 10000 });
await panel.waitForTimeout(400);
await panel.getByRole('button', { name: '我已完成登录，重试' }).click();
await panel.waitForFunction(
  () => {
    const last = [...document.querySelectorAll('.msg.assistant')].at(-1);
    return last && last.classList.contains('is-done');
  },
  null,
  { timeout: 25000 }
);
check('retry after login completes the answer', (await lastAssistantState()).answerText.includes('x₁ = 2'));

// ---------------------------------------------------------------------------
// 5. DeepSeek busy error surfaces in panel
// ---------------------------------------------------------------------------
await resetBridge();
runtime.mode = 'error';
await submitQuestion('这道题也帮我看一下。');
await panel.waitForSelector('.msg.assistant.is-error', { timeout: 15000 });
const errorState = await lastAssistantState();
console.log('ERROR STATE:', JSON.stringify(errorState, null, 2));
check('DeepSeek server-busy toast is detected and shown', errorState.stateMessage.includes('服务器繁忙') || errorState.answerText.includes('服务器繁忙'));
check('error state clears busy flag and offers retry', !(await panel.locator('#sendBtn').getAttribute('class')).includes('is-busy') && (await panel.locator('.msg.assistant.is-error .state-actions button').allTextContents()).includes('重试'));
await panel.screenshot({ path: path.join(OUT, '06-error.png') });

// ---------------------------------------------------------------------------
// 6. Stop generation mid-stream preserves partial answer
// ---------------------------------------------------------------------------
await resetBridge();
runtime.mode = 'slow';
await submitQuestion('请慢慢写一个很长的解答。');
await panel.waitForFunction(
  () => {
    const last = [...document.querySelectorAll('.msg.assistant')].at(-1);
    const el = last?.querySelector('.answer');
    return Boolean(el && el.innerText.trim().length > 10 && last.classList.contains('is-streaming'));
  },
  null,
  { timeout: 15000 }
);
await panel.locator('#sendBtn').click();
await panel.waitForSelector('.msg.assistant.is-stopped', { timeout: 8000 });
const stoppedState = await lastAssistantState();
console.log('STOPPED STATE:', JSON.stringify({ cls: stoppedState.cls, statusText: stoppedState.statusText, answerHead: stoppedState.answerText.slice(0, 120) }, null, 2));
check('stop ends the job and marks it stopped', stoppedState.cls.includes('is-stopped') && stoppedState.statusText.includes('已停止'));
check('partial answer is preserved after stop', stoppedState.answerText.length > 10);
check('worker mock page was actually stopped', await (await getWorkerPage()).evaluate(() => window.__MOCK__.generating === false));
await panel.screenshot({ path: path.join(OUT, '07-stopped.png') });

// ---------------------------------------------------------------------------
// 7. Local UI controls
// ---------------------------------------------------------------------------
await resetBridge();
await panel.locator('#helpToolBtn').click();
await panel.waitForSelector('#helpModal:not([hidden])');
await panel.waitForTimeout(260);
await panel.screenshot({ path: path.join(OUT, '13-help.png') });
const helpText = await panel.locator('#helpModal').innerText();
check('usage modal available from toolbar and references the new brand', helpText.includes('使用说明') && helpText.includes('DS解题') && helpText.includes('chat.deepseek.com') && helpText.includes('新对话'));
await panel.locator('#helpModal .modal-close').click();
check('usage modal closes', await panel.locator('#helpModal').isHidden());
await panel.locator('#thinkingToolBtn').click();
check(
  '深度思考 pill toggles off',
  (await panel.locator('#thinkingToolBtn').getAttribute('aria-pressed')) === 'false' && (await panel.locator('#thinkingState').innerText()) === '已关闭'
);
await panel.locator('#thinkingToolBtn').click();
check(
  '深度思考 pill toggles back on',
  (await panel.locator('#thinkingToolBtn').getAttribute('aria-pressed')) === 'true' && (await panel.locator('#thinkingState').innerText()) === '已开启'
);
await panel.locator('#settingsBtn').click();
await panel.waitForSelector('#settingsModal:not([hidden])');
await panel.waitForTimeout(450);
const settingsText = await panel.locator('#settingsModal').innerText();
check('settings modal reflects connection status and new brand', settingsText.includes('连接与设置') && settingsText.includes('未连接') && settingsText.includes('DS解题'));
await panel.screenshot({ path: path.join(OUT, '08-settings.png') });
await panel.locator('#settingsModal .modal-close').click();
check('settings modal closes', await panel.locator('#settingsModal').isHidden());
await panel.locator('#prompt').fill('x');
await panel.waitForTimeout(80);
check('typing enables the send button', !(await panel.locator('#sendBtn').isDisabled()));
await panel.locator('#prompt').fill('');

// ---------------------------------------------------------------------------
// 8. Reload restores saved history
// ---------------------------------------------------------------------------
await panel.reload({ waitUntil: 'domcontentloaded' });
await panel.waitForSelector('.msg.assistant');
await panel.waitForTimeout(400);
const restored = await panel.evaluate(() => ({
  assistants: document.querySelectorAll('.msg.assistant.is-done').length,
  emptyHidden: document.querySelector('#emptyState').hidden,
  text: [...document.querySelectorAll('.msg.assistant .answer')].map((x) => x.innerText).join('\n').slice(0, 300),
}));
console.log('RESTORED:', JSON.stringify(restored));
check('reopening restores finished conversation from local storage', restored.assistants >= 1 && restored.text.includes('x₁ = 2') && restored.emptyHidden);
await panel.screenshot({ path: path.join(OUT, '09-restored.png') });

// ---------------------------------------------------------------------------
// 9. Answer HTML sanitizer: scripts / event handlers / javascript: links stripped
// ---------------------------------------------------------------------------
runtime.mode = 'xss';
await submitQuestion('请展示渲染安全测试。');
await panel.waitForFunction(
  () => {
    const last = [...document.querySelectorAll('.msg.assistant')].at(-1);
    return Boolean(last && last.classList.contains('is-done') && last.querySelector('.answer')?.innerText.includes('渲染安全测试'));
  },
  null,
  { timeout: 20000 }
);
const sanitized = await panel.evaluate(() => {
  const answer = [...document.querySelectorAll('.msg.assistant .answer')].at(-1);
  return {
    scripts: answer.querySelectorAll('script').length,
    imgOnerror: answer.querySelector('#evil-img')?.getAttribute('onerror') ?? null,
    imgSrc: answer.querySelector('#evil-img')?.getAttribute('src') ?? null,
    linkHref: answer.querySelector('#evil-link')?.getAttribute('href') ?? null,
    redStyle: answer.querySelector('#red-text')?.getAttribute('style') ?? null,
    katexStyle: answer.querySelector('#safe-katex')?.getAttribute('style') ?? null,
    globals: window.__panelXss ?? null,
    text: answer.innerText.slice(0, 80),
  };
});
console.log('SANITIZER RESULT:', JSON.stringify(sanitized));
check('sanitizer strips <script> from answer HTML', sanitized.scripts === 0);
check('sanitizer strips img event handler and unsafe src', sanitized.imgOnerror === null && sanitized.imgSrc === null);
check('sanitizer strips javascript: links', sanitized.linkHref === null);
check('sanitizer strips inline style outside KaTeX', sanitized.redStyle === null);
check('sanitizer keeps safe inline style inside KaTeX', Boolean(sanitized.katexStyle && sanitized.katexStyle.includes('height')));
check('no injected script ran inside the panel', sanitized.globals === null);
await panel.screenshot({ path: path.join(OUT, '11-sanitized-answer.png') });

// ---------------------------------------------------------------------------
// 10. 新对话 clears only local panel state and brings the empty state back
// ---------------------------------------------------------------------------
await panel.locator('#newChatBtn').click();
await panel.waitForTimeout(300);
const cleared = await panel.evaluate(async () => {
  const stored = (await chrome.storage.local.get('dsWebHistoryV1'))['dsWebHistoryV1'];
  return {
    messages: document.querySelectorAll('.msg').length,
    emptyHidden: document.querySelector('#emptyState').hidden,
    emptyVisible: Boolean(document.querySelector('#emptyState').offsetParent),
    stored: stored ?? null,
  };
});
console.log('NEW CHAT RESULT:', JSON.stringify(cleared));
check('新对话 clears messages and restores empty state', cleared.messages === 0 && cleared.emptyHidden === false && cleared.emptyVisible === true);
check('新对话 removes saved local history', cleared.stored === null || (Array.isArray(cleared.stored) && cleared.stored.length === 0));
await panel.screenshot({ path: path.join(OUT, '12-new-chat.png') });

// ---------------------------------------------------------------------------
// 11. Regression: message actually sent / page thinking, but DOM signals are quirky
//     (stale-looking composer value, no .ds-message wrapper, no accessible stop label)
//     Must NOT falsely report SEND_FAILED or click the generating button as "send".
// ---------------------------------------------------------------------------
runtime.mode = 'quirky';
await submitQuestion('回归测试：方程 x^2 + 1 = 5 的解是多少？');
await panel.waitForFunction(
  () => {
    const last = [...document.querySelectorAll('.msg.assistant')].at(-1);
    return Boolean(last && (last.classList.contains('is-done') || last.classList.contains('is-error')));
  },
  null,
  { timeout: 25000 }
);
const quirkyState = await lastAssistantState();
console.log('QUIRKY ACK REGRESSION:', JSON.stringify({ cls: quirkyState.cls, status: quirkyState.statusText, stateMessage: quirkyState.stateMessage, answerHead: quirkyState.answerText.slice(0, 80) }));
check('quirky DOM does not cause false “题目没有成功发出去”', quirkyState.cls.includes('is-done') && !quirkyState.cls.includes('is-error'));
check('quirky DOM answer still streams back correctly', quirkyState.answerText.includes('x₁ = 2'));
const quirkyWorker = await getWorkerPage();
const quirkyWorkerState = await quirkyWorker.evaluate(() => ({
  finished: document.querySelector('.messages')?.dataset.finished,
  dsMessages: document.querySelectorAll('.ds-message').length,
  quirkyUsers: document.querySelectorAll('.mock-user-quirky').length,
  quirkyAssistants: document.querySelectorAll('.mock-assistant-quirky').length,
  composerStillFilled: document.querySelector('textarea[name="user query"]')?.value || '',
  thinkingContentPresentAtEnd: Boolean(document.querySelector('.ds-think-content')),
}));
console.log('QUIRKY WORKER:', JSON.stringify(quirkyWorkerState));
check('quirky regression actually exercised the no-.ds-message / non-cleared-composer path', quirkyWorkerState.finished === '1' && quirkyWorkerState.dsMessages === 0 && quirkyWorkerState.quirkyUsers === 1 && quirkyWorkerState.composerStillFilled.length > 0);

// ---------------------------------------------------------------------------
// 12. Regression: DeepSeek fills code block DOM asynchronously after answer text stops.
//     Must wait for code completion and convert .md-code-block into a clean readable code card.
// ---------------------------------------------------------------------------
runtime.mode = 'late-code';
await submitQuestion('请给出图书馆借阅程序的完整代码。');
await panel.waitForFunction(
  () => {
    const last = [...document.querySelectorAll('.msg.assistant')].at(-1);
    return Boolean(last && (last.classList.contains('is-done') || last.classList.contains('is-error')));
  },
  null,
  { timeout: 35000 }
);
const lateState = await lastAssistantState();
const lateCodeDom = await panel.evaluate(() => {
  const last = [...document.querySelectorAll('.msg.assistant')].at(-1);
  const answer = last.querySelector('.answer');
  const card = answer.querySelector('.code-card');
  return {
    codeCards: answer.querySelectorAll('.code-card').length,
    rawBlocksLeft: answer.querySelectorAll('.md-code-block').length,
    roleButtonsInAnswer: answer.querySelectorAll('[role="button"], .ds-button').length,
    lang: card?.querySelector('.code-lang')?.textContent || '',
    codeText: card?.querySelector('pre code')?.innerText || '',
    svgCountInAnswer: answer.querySelectorAll('svg').length,
  };
});
console.log('LATE CODE REGRESSION:', JSON.stringify({ cls: lateState.cls, status: lateState.statusText, code: lateCodeDom }));
check('late-rendered code is awaited before finishing (not just #include/empty pre)', lateState.cls.includes('is-done') && lateCodeDom.codeText.includes('#include <stdio.h>') && lateCodeDom.codeText.includes('图书借阅测试') && lateCodeDom.codeText.includes('return 0;'));
check('answer still contains the surrounding text after the code block', lateState.answerText.includes('关键点说明') && lateState.answerText.includes('下面展示的代码才是完整答案'));
check('DeepSeek .md-code-block is converted to a clean code card (no raw banner buttons/SVG junk)', lateCodeDom.codeCards === 1 && lateCodeDom.rawBlocksLeft === 0 && lateCodeDom.roleButtonsInAnswer === 0 && lateCodeDom.svgCountInAnswer === 0 && lateCodeDom.lang === 'c');
await panel.screenshot({ path: path.join(OUT, '15-late-code.png') });

// ---------------------------------------------------------------------------
// 13. Regression: plugin setting “深度思考 已关闭” must actively switch OFF the
//     official page toggle when DeepSeek opens with thinking already enabled.
// ---------------------------------------------------------------------------
runtime.mode = 'thinking-default-on';
if ((await panel.locator('#thinkingToolBtn').getAttribute('aria-pressed')) === 'true') {
  await panel.locator('#thinkingToolBtn').click();
}
check(
  'plugin setting shows 深度思考 已关闭 before asking',
  (await panel.locator('#thinkingToolBtn').getAttribute('aria-pressed')) === 'false' && (await panel.locator('#thinkingState').innerText()) === '已关闭'
);
await submitQuestion('关闭深度思考测试：1+1 等于几？');
await panel.waitForFunction(
  () => {
    const last = [...document.querySelectorAll('.msg.assistant')].at(-1);
    return Boolean(last && (last.classList.contains('is-done') || last.classList.contains('is-error')));
  },
  null,
  { timeout: 30000 }
);
const offState = await lastAssistantState();
const offWorker = await getWorkerPage();
const offToggle = await offWorker.evaluate(() => ({
  pressed: document.querySelector('.ds-toggle-button')?.getAttribute('aria-pressed'),
  selectedClass: document.querySelector('.ds-toggle-button')?.classList.contains('ds-toggle-button--selected'),
  text: document.querySelector('.ds-toggle-button')?.innerText || '',
  finished: document.querySelector('.messages')?.dataset.finished,
}));
console.log('THINKING-OFF REGRESSION:', JSON.stringify({ cls: offState.cls, toggle: offToggle }));
check('answer still completes with plugin thinking setting off', offState.cls.includes('is-done') && offState.answerText.includes('x₁ = 2') && offToggle.finished === '1');
check('official page 深度思考 toggle was actively turned OFF when page started with it ON', offToggle.pressed === 'false' && offToggle.selectedClass === false && offToggle.text.includes('深度思考'));

// ---------------------------------------------------------------------------
// 14. Regression: hidden/background DeepSeek tab must keep rendering without switching tabs.
//     - MAIN-world visibility shim must be present at document_start.
//     - CDP focus emulation (chrome.debugger) must attach to the inactive worker tab and keep
//       the user's active tab untouched; debugger detaches when the answer finishes.
//     - The mock delays all thinking/answer DOM for 9.5s so no progress events arrive early.
// ---------------------------------------------------------------------------
runtime.mode = 'delayed-stream';
const beforeActive = await panel.evaluate(async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return { id: tab?.id ?? null, url: tab?.url ?? '' };
});
check('before the stalled ask, the active tab is not the DeepSeek worker', !String(beforeActive.url).startsWith('http://127.0.0.1:8787/'));
await submitQuestion('后台渲染焦点模拟回归：1+1 等于几？');
await panel.waitForFunction(
  async () => {
    const targets = await chrome.debugger.getTargets();
    return targets.some((target) => target.attached && String(target.url).startsWith('http://127.0.0.1:8787/'));
  },
  null,
  { timeout: 6000 }
);
const duringFocus = await panel.evaluate(async () => {
  const active = await chrome.tabs.query({ active: true, currentWindow: true });
  const all = await chrome.tabs.query({});
  const worker = all.find((tab) => String(tab.url).startsWith('http://127.0.0.1:8787/'));
  const targets = await chrome.debugger.getTargets();
  return {
    activeId: active[0]?.id ?? null,
    workerActive: worker?.active ?? null,
    workerId: worker?.id ?? null,
    attached: targets.filter((target) => target.attached).map((target) => target.url || ''),
  };
});
console.log('BACKGROUND FOCUS EMULATION:', JSON.stringify(duringFocus));
check(
  'debugger focus emulation attaches to the background tab while the user tab stays active',
  duringFocus.workerActive === false && duringFocus.activeId === beforeActive.id && duringFocus.attached.some((url) => url.startsWith('http://127.0.0.1:8787/'))
);
const stalledWorker = await getWorkerPage();
const shimInfo = await stalledWorker.evaluate(() => ({
  hasShim: Boolean(window.__DS_VISIBILITY_SHIM__),
  visibility: document.visibilityState,
  hidden: document.hidden,
  nativeVisibilityState: window.__DS_VISIBILITY_SHIM__?.reallyHidden?.() ?? null,
}));
console.log('STALLED RENDER SHIM:', JSON.stringify(shimInfo));
check('MAIN-world visibility shim is installed before page scripts', shimInfo.hasShim && shimInfo.visibility === 'visible' && shimInfo.hidden === false);
await panel.waitForFunction(
  () => {
    const last = [...document.querySelectorAll('.msg.assistant')].at(-1);
    return Boolean(last && (last.classList.contains('is-done') || last.classList.contains('is-error')));
  },
  null,
  { timeout: 35000 }
);
const delayedState = await lastAssistantState();
check('answer completes with the background tab never becoming active', delayedState.cls.includes('is-done') && delayedState.answerText.includes('x₁ = 2'));
await panel.waitForFunction(
  async () => {
    const targets = await chrome.debugger.getTargets();
    return !targets.some((target) => target.attached && String(target.url).startsWith('http://127.0.0.1:8787/'));
  },
  null,
  { timeout: 6000 }
);
const afterState = await panel.evaluate(async () => {
  const active = await chrome.tabs.query({ active: true, currentWindow: true });
  const all = await chrome.tabs.query({});
  const worker = all.find((tab) => String(tab.url).startsWith('http://127.0.0.1:8787/'));
  return { activeId: active[0]?.id ?? null, workerActive: worker?.active ?? null };
});
check(
  'user tab stays active through completion and the debugger detaches cleanly',
  afterState.activeId === beforeActive.id && afterState.workerActive === false
);

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------
if (problems.length) {
  console.log('BROWSER PROBLEMS:', problems);
} else {
  console.log('No panel console/page errors recorded.');
}
const passed = results.filter((r) => r.pass).length;
console.log(`SUMMARY: ${passed}/${results.length} checks passed`);
fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({ metrics, results, problems }, null, 2), 'utf-8');

await context.close();
await new Promise((resolve) => server.close(resolve));
if (problems.length) process.exitCode = 2;
