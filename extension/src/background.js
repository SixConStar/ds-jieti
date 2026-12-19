// DeepSeek 网页版桥接：管理一个后台专用标签页，把内容脚本采集的回复转发给侧边栏。
// 不调用 DeepSeek API，也不需要任何密钥；使用浏览器里现有的 DeepSeek 登录态。

const DS_ROOT = 'https://chat.deepseek.com/';
const TAB_KEY = 'workerTabId';
const AUTH_PATHS = ['/sign_in', '/sign_up', '/login', '/forgot_password', '/mobile_verification'];
const CONTENT_FILE = 'src/content/deepseek.js';
const SELECTION_FILE = 'src/content/selection.js';
const DEBUGGER_PROTOCOL_VERSION = '1.3';

/** @type {{jobId:string,text:string,image?:{dataUrl:string,name?:string}|null,options:object,tabId:number|null,cancelled:boolean,startedAt:number}|null} */
let activeJob = null;
/** 本扩展通过 chrome.debugger 附加的 worker 标签页。 */
const debuggedTabs = new Set();

/** @type {{id:string,tabId:number,windowId:number,startedAt:number,timer:ReturnType<typeof setTimeout>|null}|null} */
let captureSession = null;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function configureSidePanel() {
  if (!chrome.sidePanel) return;
  chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch(() => {});
  chrome.sidePanel
    .setOptions({ path: 'src/sidepanel.html', enabled: true })
    .catch(() => {});
}

configureSidePanel();
chrome.runtime.onInstalled.addListener(configureSidePanel);

function isFinalEvent(event) {
  return ['done', 'stopped', 'error'].includes(event?.type);
}

async function sendUi(jobId, event) {
  try {
    await chrome.runtime.sendMessage({ type: 'ui.event', jobId, event });
  } catch {
    // 侧边栏已关闭时没有接收方，属正常情况。
  }
}

function clearActiveJob(jobId) {
  if (activeJob && activeJob.jobId === jobId) {
    const tabId = activeJob.tabId;
    activeJob = null;
    releaseBackgroundRender(tabId);
  }
}

// 后台标签页不改变 active 状态，只通过 CDP 的“焦点模拟 + active 生命周期”让浏览器
// 继续为该标签页调度渲染、rAF 和定时器；用户的当前标签页/界面始终不被切走。
async function ensureBackgroundRender(tabId) {
  if (tabId == null || !chrome.debugger) return false;
  let newlyAttached = false;
  if (!debuggedTabs.has(tabId)) {
    try {
      await chrome.debugger.attach({ tabId }, DEBUGGER_PROTOCOL_VERSION);
      debuggedTabs.add(tabId);
      newlyAttached = true;
    } catch (err) {
      const text = String(err?.message || err || '');
      // Service Worker 重启后会丢失内存里的 debuggedTabs，但附加可能仍在；
      // 只有“已经附加”这类错误才继续尝试发送命令。
      if (!/already attached|already being debugged|another debugger/i.test(text)) return false;
    }
  }
  try {
    try {
      await chrome.debugger.sendCommand({ tabId }, 'Page.setWebLifecycleState', { state: 'active' });
    } catch {
      // 某些旧版本没有该命令，下面还有焦点模拟。
    }
    await chrome.debugger.sendCommand({ tabId }, 'Emulation.setFocusEmulationEnabled', { enabled: true });
    debuggedTabs.add(tabId);
    return true;
  } catch {
    if (newlyAttached) {
      debuggedTabs.delete(tabId);
      try {
        await chrome.debugger.detach({ tabId });
      } catch {
        // ignore
      }
    }
    return false;
  }
}

async function releaseBackgroundRender(tabId) {
  if (tabId == null || !debuggedTabs.has(tabId)) return;
  debuggedTabs.delete(tabId);
  try {
    await chrome.debugger.sendCommand({ tabId }, 'Emulation.setFocusEmulationEnabled', { enabled: false });
  } catch {
    // ignore
  }
  try {
    await chrome.debugger.detach({ tabId });
  } catch {
    // 标签页或调试会话已经关闭。
  }
}

if (chrome.debugger?.onDetach) {
  chrome.debugger.onDetach.addListener((source) => {
    if (source?.tabId !== undefined) debuggedTabs.delete(source.tabId);
  });
}

async function failJob(jobId, code, message, hint = '') {
  await sendUi(jobId, { type: 'error', code, message, hint });
  clearActiveJob(jobId);
}

// ---------------------------------------------------------------------------
// Chrome API helpers
// ---------------------------------------------------------------------------

async function getSavedTabId() {
  const stored = await chrome.storage.session.get(TAB_KEY);
  return typeof stored[TAB_KEY] === 'number' ? stored[TAB_KEY] : null;
}

async function saveTabId(tabId) {
  await chrome.storage.session.set({ [TAB_KEY]: tabId });
}

async function forgetTabId(tabId) {
  const saved = await getSavedTabId();
  if (tabId === undefined || saved === tabId) {
    await chrome.storage.session.remove(TAB_KEY);
  }
}

async function getTab(tabId) {
  try {
    return await chrome.tabs.get(tabId);
  } catch {
    return null;
  }
}

function isDeepSeekUrl(url) {
  if (!url) return true; // 新标签页尚未提交 URL 时先视为有效
  try {
    return new URL(url).hostname === 'chat.deepseek.com';
  } catch {
    return false;
  }
}

function isAuthUrl(url) {
  if (!url) return false;
  try {
    const path = new URL(url).pathname;
    return AUTH_PATHS.some((p) => path === p || path.startsWith(p + '/'));
  } catch {
    return false;
  }
}

async function getSavedWorkerTab() {
  const id = await getSavedTabId();
  if (id === null) return null;
  const tab = await getTab(id);
  if (!tab) {
    await forgetTabId(id);
    return null;
  }
  if (!isDeepSeekUrl(tab.url)) {
    // 用户把专用标签页拿去做别的事了：不抢回来，另开一个后台标签页。
    await forgetTabId(id);
    return null;
  }
  return tab;
}

async function ensureWorkerTab() {
  const saved = await getSavedWorkerTab();
  if (saved) return { tab: saved, created: false };

  const created = await chrome.tabs.create({
    url: DS_ROOT,
    active: false,
  });
  if (created.id === undefined) throw new Error('浏览器没有返回新标签页 ID');
  await saveTabId(created.id);
  try {
    await chrome.tabs.update(created.id, { autoDiscardable: false });
  } catch {
    // 老版本浏览器不支持 autoDiscardable，可忽略。
  }
  return { tab: created, created: true };
}

async function pingTab(tabId, timeoutMs = 1200) {
  let timer;
  try {
    const result = await Promise.race([
      chrome.tabs.sendMessage(tabId, { type: 'ds.ping' }).catch(() => null),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
    return result && result.ok ? result : null;
  } finally {
    clearTimeout(timer);
  }
}

async function injectContentScript(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: [CONTENT_FILE],
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * 等待新文档下的内容脚本就绪。
 * @param {number} tabId
 * @param {string|null} oldBootId 导航前旧文档的 bootId，用来避开旧页面的残留响应
 * @param {{timeoutMs?: number, shouldCancel?: () => boolean}} opts
 */
async function waitForFreshDocument(tabId, oldBootId, opts = {}) {
  const timeoutMs = opts.timeoutMs ?? 45000;
  const deadline = Date.now() + timeoutMs;
  let injectionAttempted = false;
  let lastTab = null;

  while (Date.now() < deadline) {
    if (opts.shouldCancel?.()) return { cancelled: true };
    lastTab = await getTab(tabId);
    if (!lastTab) return { error: 'TAB_CLOSED' };

    const url = lastTab.url || lastTab.pendingUrl || '';
    if (isAuthUrl(url)) {
      return { loginRequired: true, tab: lastTab };
    }

    const pong = await pingTab(tabId);
    if (pong) {
      const fresh = oldBootId === null || pong.bootId !== oldBootId;
      if (fresh) {
        if (pong.loginRequired) {
          return { loginRequired: true, tab: lastTab, bootId: pong.bootId };
        }
        if (pong.ready && lastTab.status === 'complete') {
          return { loginRequired: false, tab: lastTab, bootId: pong.bootId };
        }
      }
    } else if (lastTab.status === 'complete' && !injectionAttempted) {
      injectionAttempted = true;
      await injectContentScript(tabId);
      await sleep(120);
      continue;
    }
    await sleep(160);
  }

  return { error: 'LOAD_TIMEOUT', tab: lastTab };
}

async function navigateToNewChat(tabId, oldBootId, jobId) {
  try {
    await chrome.tabs.update(tabId, { url: DS_ROOT });
  } catch {
    return { error: 'TAB_CLOSED' };
  }
  return waitForFreshDocument(tabId, oldBootId, {
    shouldCancel: () => activeJob?.jobId === jobId && activeJob.cancelled === true,
  });
}

// ---------------------------------------------------------------------------
// Ask flow
// ---------------------------------------------------------------------------

async function runAsk(job) {
  const { jobId } = job;
  const stillCurrent = () => activeJob?.jobId === jobId;
  const cancelled = () => !stillCurrent() || activeJob.cancelled === true;
  const finishCancelled = async () => {
    await sendUi(jobId, { type: 'stopped', reason: 'cancelled' });
    clearActiveJob(jobId);
  };

  try {
    await sendUi(jobId, { type: 'status', stage: 'opening', text: '正在打开 DeepSeek 网页版…' });

    const { tab, created } = await ensureWorkerTab();
    job.tabId = tab.id;
    if (cancelled()) {
      await finishCancelled();
      return;
    }

    let readiness;
    if (isAuthUrl(tab.url)) {
      readiness = { loginRequired: true, tab };
    } else if (created) {
      await sendUi(jobId, { type: 'status', stage: 'connecting', text: '正在等待 DeepSeek 页面加载…' });
      readiness = await waitForFreshDocument(tab.id, null, { shouldCancel: cancelled });
    } else {
      const oldPong = await pingTab(tab.id);
      const oldBootId = oldPong?.bootId ?? null;
      await sendUi(jobId, { type: 'status', stage: 'refreshing', text: '正在开启新的 DeepSeek 对话…' });
      readiness = await navigateToNewChat(tab.id, oldBootId, jobId);
    }

    if (cancelled() || readiness.cancelled) {
      await sendUi(jobId, { type: 'stopped', reason: 'cancelled' });
      clearActiveJob(jobId);
      return;
    }

    if (readiness.error === 'TAB_CLOSED') {
      await forgetTabId(tab.id);
      await failJob(jobId, 'TAB_CLOSED', 'DeepSeek 后台标签页被关闭了。', '再次发送即可自动重开。');
      return;
    }
    if (readiness.loginRequired) {
      await sendUi(jobId, {
        type: 'login_required',
        message: '需要先登录 DeepSeek 网页版。登录一次后会复用浏览器里的登录态。',
      });
      clearActiveJob(jobId);
      return;
    }
    if (readiness.error) {
      await failJob(
        jobId,
        readiness.error,
        '等待 DeepSeek 页面加载超时。',
        '可以点击下方按钮打开 DeepSeek 标签页看看是否被登录、验证或网络提示挡住。'
      );
      return;
    }

    if (cancelled()) {
      await finishCancelled();
      return;
    }
    // 让浏览器继续渲染这个后台 DeepSeek 标签页（不改变当前 active 标签页）。
    const renderFocusReady = await ensureBackgroundRender(tab.id);
    if (!renderFocusReady) console.warn('DS解题：后台渲染加速未能启用，将继续使用可见性 shim 尝试渲染。');
    await sendUi(jobId, { type: 'status', stage: 'typing', text: '正在把题目填入 DeepSeek…' });

    let accepted;
    try {
      accepted = await chrome.tabs.sendMessage(tab.id, {
        type: 'ds.ask',
        jobId,
        text: job.text,
        image: job.image || null,
        options: job.options || {},
      });
    } catch (err) {
      accepted = null;
    }

    if (!accepted?.ok) {
      await failJob(
        jobId,
        accepted?.code || 'SEND_FAILED',
        accepted?.message || '没有成功把题目发给 DeepSeek 页面。',
        'DeepSeek 可能刚更新了页面结构。可先打开 DeepSeek 标签页手动看一眼。'
      );
    }
  } catch (err) {
    if (stillCurrent()) {
      if (activeJob.cancelled) {
        await finishCancelled();
      } else {
        await failJob(
          jobId,
          'BRIDGE_ERROR',
          '连接 DeepSeek 网页版时出错：' + (err?.message || String(err)),
          '可在设置里点“重置连接”再试。'
        );
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Status helpers for the settings / login UI
// ---------------------------------------------------------------------------

async function getBridgeStatus() {
  const saved = await getSavedWorkerTab();
  if (!saved) {
    return {
      ok: true,
      hasTab: false,
      ready: false,
      loginRequired: false,
      busy: Boolean(activeJob),
    };
  }
  const pong = await pingTab(saved.id, 900);
  return {
    ok: true,
    hasTab: true,
    tabId: saved.id,
    url: saved.url,
    title: saved.title || '',
    ready: Boolean(pong?.ready),
    loginRequired: Boolean(pong?.loginRequired || isAuthUrl(saved.url)),
    busy: Boolean(activeJob),
    page: pong?.stage || '',
  };
}

async function showWorkerTab() {
  let tab = await getSavedWorkerTab();
  if (!tab) {
    tab = await chrome.tabs.create({ url: DS_ROOT, active: true });
    if (tab.id !== undefined) {
      await saveTabId(tab.id);
    }
    return tab;
  }
  try {
    await chrome.tabs.update(tab.id, { active: true });
  } catch {
    // ignore
  }
  try {
    await chrome.windows.update(tab.windowId, { focused: true });
  } catch {
    // ignore
  }
  return tab;
}

async function resetConnection() {
  const jobId = activeJob?.jobId;
  const tabId = activeJob?.tabId;
  if (activeJob) {
    activeJob.cancelled = true;
    if (tabId != null) {
      chrome.tabs.sendMessage(tabId, { type: 'ds.stop', jobId }).catch(() => {});
    }
  }
  activeJob = null;
  const tabs = [];
  const savedId = await getSavedTabId();
  if (savedId !== null) {
    const tab = await getTab(savedId);
    if (tab && isDeepSeekUrl(tab.url)) tabs.push(savedId);
  }
  // 也清理之前遗留、当前已不被记录的同一来源的普通后台标签页是不可靠的，因此只关专用那个。
  await forgetTabId();
  for (const id of tabs) {
    chrome.tabs.remove(id).catch(() => {});
  }
  return { ok: true, closed: tabs.length };
}

// ---------------------------------------------------------------------------
// Screenshot capture: on-page selection overlay -> captureVisibleTab -> sidepanel crop
// ---------------------------------------------------------------------------

async function notifyCapture(sessionId, event) {
  try {
    await chrome.runtime.sendMessage({ type: 'capture.event', sessionId, event });
  } catch {
    // 侧边栏关闭时没有接收方。
  }
}

function clearCaptureSession(session) {
  if (session?.timer) clearTimeout(session.timer);
  if (captureSession && captureSession.id === session?.id) captureSession = null;
}

async function startCapture(message) {
  const tabId = message?.tabId;
  if (typeof tabId !== 'number') {
    return { ok: false, message: '没有找到当前标签页，请切到题目网页后再试。' };
  }
  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    return { ok: false, message: '当前标签页已经关闭了。' };
  }
  if (!tab.active) {
    return { ok: false, message: '请先切换到要截图的题目页面，再点“截图”。' };
  }
  const url = tab.url || tab.pendingUrl || '';
  if (!/^(https?|file):/i.test(url)) {
    return { ok: false, message: '浏览器内置页面、扩展页面或空白页不支持截图，请切到题目网页后再试。' };
  }

  // 一次只保留一个选区；新请求会顶掉旧的。
  if (captureSession) clearCaptureSession(captureSession);

  const sessionId =
    (globalThis.crypto && crypto.randomUUID && crypto.randomUUID()) ||
    'capture-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);

  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: [SELECTION_FILE],
    });
  } catch (err) {
    return {
      ok: false,
      code: 'INJECT_FAILED',
      message: '当前页面不允许绘制截图选区（可能是内置 PDF 阅读器、受保护页面或未开启文件访问权限的本地文件）。可以先在普通网页上使用，或把题目所在网页切到前台再试。',
    };
  }

  const session = {
    id: sessionId,
    tabId,
    windowId: tab.windowId,
    startedAt: Date.now(),
    timer: null,
  };
  captureSession = session;

  try {
    const started = await chrome.tabs.sendMessage(tabId, { type: 'selection.start', sessionId });
    if (!started?.ok) throw new Error('selection overlay did not start');
  } catch {
    clearCaptureSession(session);
    return { ok: false, message: '无法在当前页面启动框选，请刷新页面后再试。' };
  }

  // 忘记框选时自动清理遮罩与面板的等待状态。
  session.timer = setTimeout(async () => {
    if (captureSession && captureSession.id === sessionId) {
      captureSession = null;
      try {
        await chrome.tabs.sendMessage(session.tabId, { type: 'selection.cancel' });
      } catch {
        // ignore
      }
      await notifyCapture(sessionId, { type: 'cancelled', reason: 'timeout' });
    }
  }, 180000);

  return { ok: true, sessionId };
}

async function handleSelectionResult(message, sender, sendResponse) {
  const session = captureSession;
  if (!session || sender.tab?.id !== session.tabId || message.sessionId !== session.id) {
    sendResponse({ ok: false, stale: true });
    return;
  }

  if (message.action === 'cancelled') {
    clearCaptureSession(session);
    await notifyCapture(session.id, { type: 'cancelled' });
    sendResponse({ ok: true });
    return;
  }

  if (message.action !== 'selected' || !message.rect || !message.viewport) {
    sendResponse({ ok: false });
    return;
  }

  const vw = Number(message.viewport.w);
  const vh = Number(message.viewport.h);
  if (!Number.isFinite(vw) || !Number.isFinite(vh) || vw < 1 || vh < 1) {
    clearCaptureSession(session);
    await notifyCapture(session.id, { type: 'error', message: '截图失败：无法读取页面尺寸。' });
    sendResponse({ ok: false });
    return;
  }

  const rx = Math.max(0, Math.min(vw, Number(message.rect.x) || 0));
  const ry = Math.max(0, Math.min(vh, Number(message.rect.y) || 0));
  const rw = Math.max(0, Math.min(vw - rx, Number(message.rect.w) || 0));
  const rh = Math.max(0, Math.min(vh - ry, Number(message.rect.h) || 0));
  if (rw < 6 || rh < 6) {
    clearCaptureSession(session);
    await notifyCapture(session.id, { type: 'error', message: '选区太小，请重新截图并拖动框选。' });
    sendResponse({ ok: true });
    return;
  }

  clearCaptureSession(session);
  sendResponse({ ok: true });

  // 选区层已在内容脚本发送消息前移除；等一帧确保页面重绘后再截可见区域。
  (async () => {
    try {
      await sleep(90);
      const activeTab = await chrome.tabs.get(session.tabId);
      if (!activeTab.active) throw new Error('请保持题目页面为当前标签页');
      const dataUrl = await chrome.tabs.captureVisibleTab(session.windowId, { format: 'png' });
      await notifyCapture(session.id, {
        type: 'captured',
        dataUrl,
        rect: { x: Math.round(rx), y: Math.round(ry), w: Math.max(1, Math.round(rw)), h: Math.max(1, Math.round(rh)) },
        viewport: { w: vw, h: vh, dpr: Number(message.viewport.dpr) || 1 },
        tabId: session.tabId,
      });
    } catch (err) {
      await notifyCapture(session.id, {
        type: 'error',
        code: 'CAPTURE_FAILED',
        message: '截图失败：' + (err?.message || '请确认题目页面处于当前标签页后重试'),
      });
    }
  })();
}

// ---------------------------------------------------------------------------
// Message router
// ---------------------------------------------------------------------------

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== 'object') return;

  if (message.type === 'ds.event' && message.source === 'ds-content') {
    if (sender.tab?.id !== undefined && activeJob?.jobId === message.jobId && activeJob.tabId == null) {
      activeJob.tabId = sender.tab.id;
    }
    const event = message.event || {};
    sendUi(message.jobId, event);
    if (isFinalEvent(event)) clearActiveJob(message.jobId);
    try {
      sendResponse({ ok: true });
    } catch {
      // ignore
    }
    return;
  }

  if (message.type === 'selection.result') {
    handleSelectionResult(message, sender, sendResponse);
    return true;
  }

  if (message.type === 'capture.start') {
    startCapture(message)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, message: err?.message || String(err) }));
    return true;
  }

  if (message.type === 'bridge.ask') {
    if (activeJob) {
      sendResponse({
        ok: false,
        code: 'BUSY',
        message: '上一条问题还在生成，请先等待或点击停止。',
      });
      return;
    }
    const text = typeof message.text === 'string' ? message.text.trim() : '';
    if (!text) {
      sendResponse({ ok: false, code: 'EMPTY', message: '请先输入题目。' });
      return;
    }
    const jobId = String(message.jobId || crypto.randomUUID());
    activeJob = {
      jobId,
      text,
      image:
        message.image && typeof message.image === 'object' && typeof message.image.dataUrl === 'string'
          ? { dataUrl: message.image.dataUrl, name: message.image.name || 'question.png' }
          : null,
      options: message.options || {},
      tabId: null,
      cancelled: false,
      startedAt: Date.now(),
    };
    const job = activeJob;
    runAsk(job);
    sendResponse({ ok: true, jobId });
    return;
  }

  if (message.type === 'bridge.stop') {
    if (!activeJob) {
      sendResponse({ ok: true, idle: true });
      return;
    }
    activeJob.cancelled = true;
    const { jobId, tabId } = activeJob;
    if (tabId != null) {
      chrome.tabs.sendMessage(tabId, { type: 'ds.stop', jobId }).catch(() => {});
    }
    sendResponse({ ok: true, jobId });
    return;
  }

  if (message.type === 'bridge.status') {
    getBridgeStatus()
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, message: err?.message || String(err) }));
    return true;
  }

  if (message.type === 'bridge.showTab') {
    showWorkerTab()
      .then((tab) => sendResponse({ ok: true, tabId: tab?.id }))
      .catch((err) => sendResponse({ ok: false, message: err?.message || String(err) }));
    return true;
  }

  if (message.type === 'bridge.reset') {
    resetConnection()
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, message: err?.message || String(err) }));
    return true;
  }

  if (message.type === 'bridge.ping') {
    sendResponse({ ok: true, busy: Boolean(activeJob) });
    return;
  }
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  debuggedTabs.delete(tabId);
  const saved = await getSavedTabId();
  if (saved === tabId) {
    await forgetTabId(tabId);
  }
  if (captureSession && captureSession.tabId === tabId) {
    const session = captureSession;
    clearCaptureSession(session);
    await notifyCapture(session.id, {
      type: 'error',
      code: 'TAB_CLOSED',
      message: '要截图的页面被关闭了，截图已取消。',
    });
  }
  if (activeJob && activeJob.tabId === tabId) {
    const jobId = activeJob.jobId;
    activeJob = null;
    await sendUi(jobId, {
      type: 'error',
      code: 'TAB_CLOSED',
      message: 'DeepSeek 后台标签页被关闭了。',
      hint: '再次发送即可自动重开。',
    });
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (!captureSession || captureSession.tabId !== tabId) return;
  if (changeInfo.status !== 'loading') return;
  const session = captureSession;
  clearCaptureSession(session);
  notifyCapture(session.id, {
    type: 'error',
    code: 'PAGE_CHANGED',
    message: '页面发生了变化，截图已取消，请重新点击“截图”。',
  });
});
