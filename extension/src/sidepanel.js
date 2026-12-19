// 侧边栏交互：DS解题界面 + DeepSeek 网页桥接的状态机。
// 没有 API Key，没有 fetch('https://api.deepseek.com')：题目只交给 background.js。

const $ = (id) => document.getElementById(id);
const HISTORY_KEY = 'dsWebHistoryV1';
const SETTINGS_KEY = 'dsWebSettingsV1';
const MAX_SAVED_ITEMS = 12;
const MAX_IMAGE_DIMENSION = 2000;
const MAX_IMAGE_SOURCE_BYTES = 12 * 1024 * 1024;
const MAX_STORED_IMAGE_CHARS = 700000;
const DEFAULT_IMAGE_PROMPT = '请解答图片中的题目，给出清晰的解题步骤和最终答案。';
const STREAM_CLASSES = ['is-streaming', 'is-done', 'is-error', 'is-stopped', 'is-login'];
const BLOCKED_TAGS = new Set([
  'script',
  'style',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'form',
  'textarea',
  'select',
  'option',
  'button',
  'link',
  'meta',
  'base',
  'title',
  'audio',
  'video',
  'source',
  'track',
  'canvas',
  'noscript',
  'template',
  'portal',
  'foreignobject',
]);

const els = {
  app: $('app'),
  prompt: $('prompt'),
  inputShell: $('inputShell'),
  sendBtn: $('sendBtn'),
  attachBtn: $('attachBtn'),
  imagePicker: $('imagePicker'),
  screenshotBtn: $('screenshotBtn'),
  screenshotLabel: $('screenshotLabel'),
  scrollArea: $('scrollArea'),
  chat: $('chat'),
  emptyState: $('emptyState'),
  messages: $('messages'),
  feedbackBtn: $('feedbackBtn'),
  settingsBtn: $('settingsBtn'),
  showWebBtn: $('showWebBtn'),
  thinkingToolBtn: $('thinkingToolBtn'),
  thinkingState: $('thinkingState'),
  newChatBtn: $('newChatBtn'),
  helpToolBtn: $('helpToolBtn'),
  toast: $('toast'),
  settingsModal: $('settingsModal'),
  helpModal: $('helpModal'),
  openDeepSeekBtn: $('openDeepSeekBtn'),
  resetBtn: $('resetBtn'),
  thinkingToggle: $('thinkingToggle'),
  helpOpenWebBtn: $('helpOpenWebBtn'),
  connLed: $('connLed'),
  connTitle: $('connTitle'),
  connDesc: $('connDesc'),
};

const state = {
  busy: false,
  jobId: null,
  currentAssistantId: null,
  conversation: [],
  settings: { thinking: true },
  stopFallbackTimer: null,
  toastTimer: null,
  elementById: new Map(),
  statusRequestId: 0,
  lastFocusedBeforeModal: null,
  capturing: false,
  captureSessionId: null,
  captureTimer: null,
};

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function newId(prefix) {
  const rand =
    (globalThis.crypto && crypto.randomUUID && crypto.randomUUID()) ||
    Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  return `${prefix}-${rand}`;
}

function isNearBottom() {
  const el = els.scrollArea;
  return el.scrollHeight - el.scrollTop - el.clientHeight < 110;
}

function scrollToBottom(force = false) {
  if (!force && !isNearBottom()) return;
  requestAnimationFrame(() => {
    els.scrollArea.scrollTop = els.scrollArea.scrollHeight;
  });
}

function showToast(text, timeout = 2800) {
  clearTimeout(state.toastTimer);
  els.toast.textContent = text;
  els.toast.classList.add('is-visible');
  state.toastTimer = setTimeout(() => {
    els.toast.classList.remove('is-visible');
  }, timeout);
}

function safeStyle(value) {
  if (!value) return false;
  if (/url\s*\(|expression\s*\(|javascript:|@import|behavior\s*:|-moz-binding/i.test(value)) return false;
  return value.length < 2000;
}

function isSafeHref(href) {
  return /^https?:\/\//i.test(href) || /^mailto:/i.test(href);
}

function isSafeImageSrc(src) {
  return /^https?:\/\//i.test(src) || /^data:image\/(png|jpe?g|gif|webp|avif);base64,/i.test(src);
}

/**
 * 只保留回答正文需要的标记结构；脚本、事件属性、危险样式和危险 URL 全部剔除。
 * KaTeX 公式依赖内联 style（如 \vlist 的高度），所以只对 .katex 子树保留受限的 style。
 */
function sanitizeAnswerHtml(dirty) {
  if (!dirty) return '';
  const doc = new DOMParser().parseFromString(`<div id="__ds_sanitize_root__">${dirty}</div>`, 'text/html');
  const root = doc.getElementById('__ds_sanitize_root__');
  if (!root) return '';

  // DeepSeek 当前的代码块不是简单的 <pre><code>：外层是 .md-code-block，
  // 头部带语言标签、复制/下载按钮和装饰 SVG，代码由 .md-code-block pre 内的逐行 span 组成。
  // 我们在自己的面板里把它改写成干净的代码卡片，只保留语言标签和代码内容本身，
  // 丢掉官方按钮/图标（它们在我们的页面里没有事件处理，只会显示成杂乱图标）。
  for (const block of [...root.querySelectorAll('.md-code-block')]) {
    const pre = block.querySelector('pre');
    if (!pre) continue; // Mermaid 图等其它形态保留原结构走通用清洗

    const banner = block.querySelector('.md-code-block-banner');
    let lang = '';
    if (banner) {
      const langEl =
        banner.querySelector('.md-code-block-infostring') ||
        [...banner.querySelectorAll('span')].find(
          (span) => !span.closest('[role="button"], .ds-button, button') && span.textContent.trim()
        );
      lang = (langEl?.textContent || '').trim().slice(0, 24);
    }

    const card = doc.createElement('div');
    card.className = 'code-card';
    const head = doc.createElement('div');
    head.className = 'code-head';
    const langEl = doc.createElement('span');
    langEl.className = 'code-lang';
    langEl.textContent = lang || 'code';
    head.appendChild(langEl);
    card.appendChild(head);

    const newPre = doc.createElement('pre');
    const code = doc.createElement('code');
    code.innerHTML = pre.innerHTML || '';
    newPre.appendChild(code);
    card.appendChild(newPre);
    block.replaceWith(card);
  }

  const walk = (parent, inKatex) => {
    for (const node of [...parent.childNodes]) {
      if (node.nodeType === Node.TEXT_NODE) continue;
      if (node.nodeType !== Node.ELEMENT_NODE) {
        node.remove();
        continue;
      }
      const tag = node.tagName.toLowerCase();
      const isKatex =
        inKatex ||
        (typeof node.className === 'string' && /(^|\s)katex(\s|-|$)/.test(node.className)) ||
        tag === 'math' ||
        tag === 'annotation' ||
        tag === 'semantics' ||
        tag === 'mrow' ||
        tag === 'mi' ||
        tag === 'mo' ||
        tag === 'mn' ||
        tag === 'msup' ||
        tag === 'msub' ||
        tag === 'mfrac' ||
        tag === 'msqrt' ||
        tag === 'mroot' ||
        tag === 'mspace' ||
        tag === 'mtext' ||
        tag === 'mtable' ||
        tag === 'mtr' ||
        tag === 'mtd';

      if (tag === 'input') {
        if ((node.getAttribute('type') || '').toLowerCase() !== 'checkbox') {
          node.remove();
          continue;
        }
        for (const attr of [...node.attributes]) {
          if (!['type', 'checked', 'disabled', 'class'].includes(attr.name.toLowerCase())) {
            node.removeAttribute(attr.name);
          }
        }
        node.setAttribute('disabled', '');
        continue;
      }
      if (BLOCKED_TAGS.has(tag)) {
        node.remove();
        continue;
      }

      for (const attr of [...node.attributes]) {
        const name = attr.name.toLowerCase();
        const value = attr.value || '';
        if (name.startsWith('on') || name === 'srcdoc' || name === 'formaction' || name === 'action' || name === 'ping') {
          node.removeAttribute(attr.name);
          continue;
        }
        if (name === 'style') {
          if (!isKatex || !safeStyle(value)) node.removeAttribute(attr.name);
          continue;
        }
        if (name === 'href' || name === 'xlink:href') {
          if (!isSafeHref(value)) node.removeAttribute(attr.name);
          continue;
        }
        if (name === 'src') {
          if (!isSafeImageSrc(value)) node.removeAttribute(attr.name);
          continue;
        }
        if (name === 'srcset' || name === 'poster' || name === 'background') {
          node.removeAttribute(attr.name);
        }
      }

      if (tag === 'a') {
        const href = node.getAttribute('href') || '';
        if (href) {
          node.setAttribute('target', '_blank');
          node.setAttribute('rel', 'noopener noreferrer nofollow');
        }
      }
      if (tag === 'img') {
        node.setAttribute('loading', 'lazy');
        node.setAttribute('referrerpolicy', 'no-referrer');
      }
      walk(node, isKatex);
    }
  };

  walk(root, false);
  return root.innerHTML;
}

function plainTextFromItem(item) {
  if (item.text) return item.text;
  if (!item.html) return '';
  const holder = document.createElement('div');
  holder.innerHTML = sanitizeAnswerHtml(item.html);
  return (holder.innerText || holder.textContent || '').trim();
}

// ---------------------------------------------------------------------------
// Notices / composer helpers
// ---------------------------------------------------------------------------

function updateEmptyState() {
  const empty = state.conversation.length === 0;
  els.emptyState.hidden = !empty;
  els.chat.dataset.empty = String(empty);
}

function autoGrowPrompt() {
  els.prompt.style.height = 'auto';
  const next = Math.min(132, Math.max(40, els.prompt.scrollHeight));
  els.prompt.style.height = next + 'px';
}

function updateSendButton() {
  const hasText = els.prompt.value.trim().length > 0;
  els.sendBtn.disabled = !state.busy && (state.capturing || !hasText);
  els.sendBtn.classList.toggle('is-busy', state.busy);
  els.sendBtn.classList.toggle('is-active', state.busy || (!state.capturing && hasText));
  const label = state.busy ? '停止生成' : '发送';
  els.sendBtn.title = label;
  els.sendBtn.setAttribute('aria-label', label);
  els.app.dataset.state = state.busy ? 'busy' : hasText ? 'ready' : 'idle';
  updateScreenshotButton();
}

function updateScreenshotButton() {
  const locked = state.busy || state.capturing;
  els.screenshotBtn.disabled = locked;
  els.screenshotBtn.classList.toggle('is-capturing', state.capturing);
  els.screenshotBtn.title = state.capturing ? '正在框选题目区域…' : '截图：在页面上框选题目区域';
  els.screenshotBtn.setAttribute('aria-label', state.capturing ? '正在框选题目区域' : '截图');
  els.screenshotLabel.textContent = state.capturing ? '框选中…' : '截图';
  els.attachBtn.disabled = locked;
  els.newChatBtn.disabled = locked;
}

function updateThinkingTool() {
  const on = Boolean(state.settings.thinking);
  els.thinkingToolBtn.classList.toggle('is-on', on);
  els.thinkingToolBtn.setAttribute('aria-pressed', String(on));
  els.thinkingToolBtn.title = on ? '深度思考：已开启（点击关闭）' : '深度思考：已关闭（点击开启）';
  if (els.thinkingState) els.thinkingState.textContent = on ? '已开启' : '已关闭';
}

// ---------------------------------------------------------------------------
// Conversation rendering
// ---------------------------------------------------------------------------

const ASSISTANT_TEMPLATE = [
  '<div class="assistant-card">',
  '  <div class="assistant-head">',
  '    <span class="assistant-avatar">✦</span>',
  '    <span class="assistant-name">DeepSeek 网页版</span>',
  '    <span class="assistant-status"><span class="status-dot"></span><span class="assistant-status-text"></span></span>',
  '  </div>',
  '  <div class="waiting">',
  '    <span class="typing-dots"><i></i><i></i><i></i></span>',
  '    <span class="waiting-text"></span>',
  '  </div>',
  '  <div class="answer ds-markdown"></div>',
  '  <div class="state-card" hidden>',
  '    <span class="state-icon"></span>',
  '    <div class="state-copy"><strong></strong><p class="state-message"></p><p class="state-hint state-hint-text"></p><div class="state-actions"></div></div>',
  '  </div>',
  '  <div class="assistant-foot" hidden>',
  '    <span class="thinking-chip"></span>',
  '    <div class="actions">',
  '      <button class="link-btn copy-btn" type="button"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg><span>复制答案</span></button>',
  '      <button class="link-btn web-btn" type="button"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6"/><path d="M20 4 10 14"/><path d="M18 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5"/></svg><span>查看网页</span></button>',
  '    </div>',
  '  </div>',
  '</div>',
].join('');

function createAssistantElement(item) {
  const article = document.createElement('article');
  article.className = 'msg assistant';
  article.dataset.id = item.id;
  article.innerHTML = ASSISTANT_TEMPLATE;
  return article;
}

function createUserElement(item) {
  const article = document.createElement('article');
  article.className = 'msg user';
  article.dataset.id = item.id;
  const bubble = document.createElement('div');
  bubble.className = 'user-bubble';
  if (item.image && /^data:image\//i.test(item.image)) {
    const img = document.createElement('img');
    img.className = 'user-image';
    img.src = item.image;
    img.alt = '题目截图';
    bubble.appendChild(img);
  }
  if (item.text) {
    const text = document.createElement('span');
    text.className = 'user-text';
    text.textContent = item.text;
    bubble.appendChild(text);
  }
  article.appendChild(bubble);
  return article;
}

function buildStateActions(item, container) {
  container.replaceChildren();
  const add = (label, primary, handler) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'button-mini' + (primary ? ' primary' : '');
    btn.textContent = label;
    btn.addEventListener('click', handler);
    container.appendChild(btn);
  };

  if (item.status === 'login_required') {
    add('打开 DeepSeek 登录', true, () => openDeepSeekTab());
    add('我已完成登录，重试', false, () => retryAssistant(item));
  } else if (item.status === 'error') {
    add('重试', true, () => retryAssistant(item));
    add('查看 DeepSeek 网页', false, () => openDeepSeekTab());
  } else if (item.status === 'stopped' && !plainTextFromItem(item)) {
    add('重新提问', true, () => retryAssistant(item));
  }
}

function updateAssistantElement(item) {
  let article = state.elementById.get(item.id);
  if (!article) {
    article = createAssistantElement(item);
    state.elementById.set(item.id, article);
    els.messages.appendChild(article);
  }
  article.classList.remove(...STREAM_CLASSES);
  const cls =
    item.status === 'streaming'
      ? 'is-streaming'
      : item.status === 'done'
        ? 'is-done'
        : item.status === 'login_required'
          ? 'is-login'
          : item.status === 'stopped'
            ? 'is-stopped'
            : item.status === 'error'
              ? 'is-error'
              : '';
  if (cls) article.classList.add(cls);

  const statusText = article.querySelector('.assistant-status-text');
  const statusBox = article.querySelector('.assistant-status');
  let statusLabel = '';
  if (item.status === 'streaming') statusLabel = item.stageText || '正在连接 DeepSeek 网页版…';
  else if (item.status === 'done') statusLabel = item.hasThinking ? (item.thinkingSummary || '已完成深度思考') : '已完成';
  else if (item.status === 'stopped') statusLabel = '已停止生成';
  else if (item.status === 'login_required') statusLabel = '需要登录';
  else if (item.status === 'error') statusLabel = '未完成';
  if (statusText.textContent !== statusLabel) {
    statusText.textContent = statusLabel;
    statusBox.title = statusLabel;
  }

  const waiting = article.querySelector('.waiting');
  const waitingText = article.querySelector('.waiting-text');
  const hasHtml = Boolean(item.html);
  waiting.hidden = !(item.status === 'streaming' && !hasHtml);
  if (!waiting.hidden) {
    const text = item.stageText || '正在等待 DeepSeek 开始回答…';
    if (waitingText.textContent !== text) waitingText.textContent = text;
  }

  const answer = article.querySelector('.answer');
  if (item.html) {
    if (answer._sourceId !== item.id || answer._sourceHtml !== item.html) {
      answer.innerHTML = sanitizeAnswerHtml(item.html);
      answer._sourceId = item.id;
      answer._sourceHtml = item.html;
    }
  } else if (answer.innerHTML) {
    answer.innerHTML = '';
    answer._sourceHtml = '';
    answer._sourceId = '';
  }

  const stateCard = article.querySelector('.state-card');
  const stateIcon = article.querySelector('.state-icon');
  const stateTitle = article.querySelector('.state-copy strong');
  const stateMessage = article.querySelector('.state-message');
  const stateHint = article.querySelector('.state-hint-text');
  const stateActions = article.querySelector('.state-actions');
  const showState =
    item.status === 'error' ||
    item.status === 'login_required' ||
    (item.status === 'stopped' && !plainTextFromItem(item));
  stateCard.hidden = !showState;
  if (showState) {
    if (item.status === 'login_required') {
      stateIcon.textContent = '钥';
      stateTitle.textContent = '需要先登录 DeepSeek';
      stateMessage.textContent = item.loginMessage || '在 DeepSeek 官方标签页登录一次，之后会复用浏览器里的登录态。';
      stateHint.textContent = '';
    } else if (item.status === 'error') {
      stateIcon.textContent = '!';
      stateTitle.textContent = item.error?.title || '这次没有拿到回答';
      stateMessage.textContent = item.error?.message || 'DeepSeek 网页版没有返回内容。';
      stateHint.textContent = item.error?.hint || '';
    } else {
      stateIcon.textContent = '■';
      stateTitle.textContent = '已停止生成';
      stateMessage.textContent = '这次没有保留到回答内容，可以重新提一次。';
      stateHint.textContent = '';
    }
    buildStateActions(item, stateActions);
  }

  const foot = article.querySelector('.assistant-foot');
  const chip = article.querySelector('.thinking-chip');
  const canShowFoot = (item.status === 'done' || item.status === 'stopped') && Boolean(item.html || item.text);
  foot.hidden = !canShowFoot;
  if (canShowFoot) {
    const showChip = Boolean(item.hasThinking && item.status === 'done');
    chip.hidden = !showChip;
    if (showChip) chip.textContent = '✦ ' + (item.thinkingSummary || '已深度思考');
    const copyBtn = article.querySelector('.copy-btn');
    const webBtn = article.querySelector('.web-btn');
    copyBtn.onclick = async () => {
      const ok = await copyText(plainTextFromItem(item));
      showToast(ok ? '已复制答案' : '复制失败，可以手动选中答案复制');
    };
    webBtn.onclick = () => openDeepSeekTab();
  }
}

function appendItem(item) {
  let element;
  if (item.role === 'user') {
    element = createUserElement(item);
    state.elementById.set(item.id, element);
    els.messages.appendChild(element);
  } else {
    updateAssistantElement(item);
  }
}

function renderConversation() {
  state.elementById.clear();
  els.messages.replaceChildren();
  for (const item of state.conversation) {
    appendItem(item);
  }
  updateEmptyState();
}

async function persistConversation() {
  const saveable = state.conversation
    .filter((item) => item.role === 'user' || item.status === 'done' || (item.status === 'stopped' && plainTextFromItem(item)))
    .slice(-MAX_SAVED_ITEMS)
    .map((item) => {
      if (item.role === 'user') {
        const saved = { id: item.id, role: 'user', text: item.text, createdAt: item.createdAt };
        if (typeof item.image === 'string' && item.image.length <= MAX_STORED_IMAGE_CHARS) {
          saved.image = item.image;
        }
        return saved;
      }
      return {
        id: item.id,
        role: 'assistant',
        status: item.status,
        html: item.html || '',
        text: item.text || '',
        hasThinking: Boolean(item.hasThinking),
        thinkingSummary: item.thinkingSummary || '',
        createdAt: item.createdAt,
      };
    });
  try {
    await chrome.storage.local.set({ [HISTORY_KEY]: saveable });
  } catch {
    // 存储空间不足时只保留最近一组问答再试一次。
    try {
      await chrome.storage.local.set({ [HISTORY_KEY]: saveable.slice(-4) });
    } catch {
      // 写不进本地历史不影响当前对话。
    }
  }
}

async function persistSettings() {
  try {
    await chrome.storage.local.set({ [SETTINGS_KEY]: state.settings });
  } catch {
    // ignore
  }
}

// ---------------------------------------------------------------------------
// Clipboard / DeepSeek tab
// ---------------------------------------------------------------------------

async function copyText(text) {
  if (!text) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

async function openDeepSeekTab() {
  try {
    const res = await chrome.runtime.sendMessage({ type: 'bridge.showTab' });
    if (!res?.ok) showToast(res?.message || '打开 DeepSeek 标签页失败');
  } catch (err) {
    showToast('后台暂时不可用：' + (err?.message || String(err)));
  }
}

// ---------------------------------------------------------------------------
// Job state machine
// ---------------------------------------------------------------------------

function findAssistantItem(id) {
  return state.conversation.find((item) => item.id === id && item.role === 'assistant');
}

function clearStopFallback() {
  if (state.stopFallbackTimer) {
    clearTimeout(state.stopFallbackTimer);
    state.stopFallbackTimer = null;
  }
}

function finishBusy(jobId) {
  if (state.jobId !== jobId) return;
  clearStopFallback();
  state.busy = false;
  state.jobId = null;
  state.currentAssistantId = null;
  updateSendButton();
}

function handleBridgeEvent(event, jobId = state.jobId) {
  if (!event || !state.busy || !jobId || jobId !== state.jobId) return;
  const item = findAssistantItem(state.currentAssistantId);
  if (!item) return;
  const stick = isNearBottom();

  if (event.type === 'status') {
    if (item.status !== 'streaming') return;
    item.stage = event.stage || item.stage;
    if (event.text) item.stageText = event.text;
    updateAssistantElement(item);
    if (stick) scrollToBottom(true);
    return;
  }

  if (event.type === 'snapshot') {
    if (item.status !== 'streaming') return;
    item.html = event.html || item.html;
    item.hasThinking = Boolean(event.hasThinking);
    item.thinkingSummary = event.thinkingSummary || item.thinkingSummary || '';
    if (!item.stageText || /正在|等待|思考/.test(item.stageText)) item.stageText = 'DeepSeek 正在作答…';
    updateAssistantElement(item);
    scrollToBottom(stick);
    return;
  }

  if (event.type === 'done') {
    item.status = 'done';
    item.html = event.html || item.html || '';
    item.text = event.text || item.text || '';
    item.hasThinking = Boolean(event.hasThinking ?? item.hasThinking);
    item.thinkingSummary = event.thinkingSummary || item.thinkingSummary || '';
    item.stage = '';
    item.stageText = '';
    updateAssistantElement(item);
    finishBusy(jobId);
    persistConversation();
    scrollToBottom(stick);
    return;
  }

  if (event.type === 'stopped') {
    item.status = 'stopped';
    if (event.html) item.html = event.html;
    if (event.text) item.text = event.text;
    item.stage = '';
    item.stageText = '';
    updateAssistantElement(item);
    finishBusy(jobId);
    if (plainTextFromItem(item)) persistConversation();
    scrollToBottom(stick);
    return;
  }

  if (event.type === 'login_required') {
    item.status = 'login_required';
    item.loginMessage = event.message || '';
    item.stage = '';
    item.stageText = '';
    updateAssistantElement(item);
    finishBusy(jobId);
    scrollToBottom(true);
    return;
  }

  if (event.type === 'error') {
    item.status = 'error';
    const titleByCode = {
      BUSY: '上一条问题还在生成',
      EMPTY: '请先输入题目',
      TAB_CLOSED: 'DeepSeek 后台标签页被关闭了',
      LOAD_TIMEOUT: 'DeepSeek 页面加载超时',
      RESPONSE_TIMEOUT: '等待回答超时',
      SEND_FAILED: '题目没有成功发出去',
      INPUT_FAILED: '输入框没有接收题目',
      UI_CHANGED: '没有找到 DeepSeek 的输入框',
      NO_RESPONSE: 'DeepSeek 没有开始回答',
      DEEPSEEK_ERROR: 'DeepSeek 返回了错误提示',
      UPLOAD_FAILED: '截图或图片上传没有成功',
      UPLOAD_UNAVAILABLE: '没有找到图片上传入口',
      UPLOAD_TIMEOUT: '等待图片上传超时',
      BAD_IMAGE: '图片数据处理失败',
      RUNTIME_ERROR: '扩展后台暂时不可用',
      BRIDGE_ERROR: '连接 DeepSeek 网页版失败',
    };
    item.error = {
      code: event.code || 'UNKNOWN',
      title: titleByCode[event.code] || '这次没有拿到回答',
      message: event.message || 'DeepSeek 网页版没有返回内容。',
      hint: event.hint || '',
    };
    item.stage = '';
    item.stageText = '';
    updateAssistantElement(item);
    finishBusy(jobId);
    scrollToBottom(true);
  }
}

function startBridge(text, assistantItem, image = null) {
  const jobId = newId('job');
  state.busy = true;
  state.jobId = jobId;
  state.currentAssistantId = assistantItem.id;
  updateSendButton();

  assistantItem.status = 'streaming';
  assistantItem.stage = 'opening';
  assistantItem.stageText = '正在打开 DeepSeek 网页版…';
  assistantItem.html = '';
  assistantItem.text = '';
  assistantItem.hasThinking = false;
  assistantItem.thinkingSummary = '';
  assistantItem.error = null;
  assistantItem.loginMessage = '';
  updateAssistantElement(assistantItem);
  scrollToBottom(true);

  chrome.runtime
    .sendMessage({
      type: 'bridge.ask',
      jobId,
      text,
      image: image && image.dataUrl ? { dataUrl: image.dataUrl, name: image.name || 'ds-question.png' } : null,
      options: { thinking: state.settings.thinking !== false },
    })
    .then((response) => {
      if (state.jobId !== jobId) return;
      if (!response?.ok) {
        handleBridgeEvent(
          {
            type: 'error',
            code: response?.code || 'BRIDGE_ERROR',
            message: response?.message || '没有启动 DeepSeek 网页连接。',
            hint: response?.code === 'BUSY' ? '等上一条回答结束或先点击停止按钮。' : '',
          },
          jobId
        );
      }
    })
    .catch((err) => {
      if (state.jobId !== jobId) return;
      handleBridgeEvent(
        {
          type: 'error',
          code: 'RUNTIME_ERROR',
          message: '扩展后台暂时联系不上：' + (err?.message || String(err)),
          hint: '可以关闭并重新打开侧边栏，或在扩展管理页重新加载扩展。',
        },
        jobId
      );
    });
}

function startQuestion({ text, image = null }) {
  if (state.busy || state.capturing) return;
  const normalizedText = String(text || '').trim();
  if (!normalizedText) return;
  const normalizedImage =
    image && typeof image.dataUrl === 'string' ? { dataUrl: image.dataUrl, name: image.name || 'ds-question.png' } : null;
  const now = Date.now();
  const userItem = {
    id: newId('user'),
    role: 'user',
    text: normalizedText,
    image: normalizedImage ? normalizedImage.dataUrl : null,
    imageName: normalizedImage ? normalizedImage.name : '',
    createdAt: now,
  };
  const assistantItem = {
    id: newId('assistant'),
    role: 'assistant',
    status: 'streaming',
    question: normalizedText,
    questionImage: normalizedImage,
    html: '',
    text: '',
    hasThinking: false,
    thinkingSummary: '',
    stage: 'opening',
    stageText: '正在打开 DeepSeek 网页版…',
    createdAt: now + 1,
  };
  state.conversation.push(userItem, assistantItem);
  appendItem(userItem);
  appendItem(assistantItem);
  updateEmptyState();

  els.prompt.value = '';
  autoGrowPrompt();
  updateSendButton();
  scrollToBottom(true);
  startBridge(normalizedText, assistantItem, normalizedImage);
}

function submitPrompt() {
  if (state.busy || state.capturing) return;
  const text = els.prompt.value.trim();
  if (!text) {
    els.prompt.focus();
    return;
  }
  startQuestion({ text });
}

function retryAssistant(item) {
  if (state.busy || item.role !== 'assistant') return;
  const text = item.question || '';
  if (!text) {
    showToast('找不到原题内容，请重新输入题目');
    return;
  }
  startBridge(text, item, item.questionImage || null);
}

function stopGeneration() {
  if (!state.busy) return;
  const jobId = state.jobId;
  const item = findAssistantItem(state.currentAssistantId);
  if (item && item.status === 'streaming') {
    item.stage = 'stopping';
    item.stageText = '正在停止生成…';
    updateAssistantElement(item);
  }
  chrome.runtime.sendMessage({ type: 'bridge.stop' }).catch(() => {});
  clearStopFallback();
  // 极端情况下后台标签页在导航中，停止事件可能来不及回传；本地兜底避免按钮永远卡在“停止”。
  state.stopFallbackTimer = setTimeout(() => {
    if (state.jobId !== jobId || !state.busy) return;
    const current = findAssistantItem(state.currentAssistantId);
    handleBridgeEvent(
      {
        type: 'stopped',
        html: current?.html || '',
        text: current?.text || '',
        local: true,
      },
      jobId
    );
  }, 3200);
}

function startNewConversation() {
  if (state.busy || state.capturing) {
    showToast(state.capturing ? '请先完成或取消当前截图，再开始新对话' : '请先停止当前回答，再开始新对话');
    return;
  }
  const hadConversation = state.conversation.length > 0;
  state.conversation = [];
  state.elementById.clear();
  els.messages.replaceChildren();
  updateEmptyState();
  chrome.storage.local.remove(HISTORY_KEY).catch(() => {});
  els.scrollArea.scrollTop = 0;
  els.prompt.focus();
  showToast(hadConversation ? '已开始新对话' : '当前已经是新对话');
}

// ---------------------------------------------------------------------------
// Modals & connection status
// ---------------------------------------------------------------------------

function openModal(id) {
  state.lastFocusedBeforeModal = document.activeElement;
  const modal = $(id);
  if (!modal) return;
  modal.hidden = false;
  const focusable = modal.querySelector('button, input, [tabindex]');
  focusable?.focus({ preventScroll: true });
  if (id === 'settingsModal') refreshConnectionStatus();
  if (id === 'helpModal') refreshConnectionStatus();
}

function closeModal(id) {
  const modal = $(id);
  if (!modal || modal.hidden) return;
  modal.hidden = true;
  if (state.lastFocusedBeforeModal instanceof HTMLElement && document.contains(state.lastFocusedBeforeModal)) {
    state.lastFocusedBeforeModal.focus({ preventScroll: true });
  }
  state.lastFocusedBeforeModal = null;
}

function closeAnyModal() {
  for (const id of ['settingsModal', 'helpModal']) {
    if (!$(id).hidden) closeModal(id);
  }
}

async function refreshConnectionStatus() {
  const requestId = ++state.statusRequestId;
  const connCard = els.connLed.closest('.conn-card');
  connCard.classList.remove('is-ready', 'is-warn', 'is-busy');
  try {
    const res = await chrome.runtime.sendMessage({ type: 'bridge.status' });
    if (requestId !== state.statusRequestId) return;
    if (!res?.ok) throw new Error(res?.message || '状态读取失败');
    if (res.busy) {
      connCard.classList.add('is-busy');
      els.connTitle.textContent = '正在生成回答';
      els.connDesc.textContent = 'DeepSeek 网页版正在后台作答，回答会实时回传到侧边栏。';
    } else if (!res.hasTab) {
      els.connTitle.textContent = '尚未连接';
      els.connDesc.textContent = '第一次发送问题时会自动打开一个 DeepSeek 后台标签页。';
    } else if (res.loginRequired) {
      connCard.classList.add('is-warn');
      els.connTitle.textContent = '需要登录 DeepSeek';
      els.connDesc.textContent = '点下方“查看 DeepSeek 网页”，在标签页里登录一次即可。';
    } else if (res.ready) {
      connCard.classList.add('is-ready');
      els.connTitle.textContent = 'DeepSeek 网页版已就绪';
      els.connDesc.textContent = '每次提问会在后台标签页新建对话，再把答案回传到侧边栏。';
    } else {
      connCard.classList.add('is-warn');
      els.connTitle.textContent = 'DeepSeek 页面正在加载';
      els.connDesc.textContent = '稍等片刻，或打开 DeepSeek 标签页查看页面状态。';
    }
    els.resetBtn.disabled = Boolean(res.busy);
  } catch (err) {
    if (requestId !== state.statusRequestId) return;
    connCard.classList.add('is-warn');
    els.connTitle.textContent = '暂时读不到连接状态';
    els.connDesc.textContent = err?.message || String(err);
    els.resetBtn.disabled = false;
  }
}

async function resetConnection() {
  if (state.busy) {
    showToast('请先停止当前回答，再重置连接');
    return;
  }
  els.resetBtn.disabled = true;
  try {
    const res = await chrome.runtime.sendMessage({ type: 'bridge.reset' });
    showToast(res?.ok ? '连接已重置，下次发送时会重新打开 DeepSeek' : res?.message || '重置失败');
  } catch (err) {
    showToast('重置失败：' + (err?.message || String(err)));
  } finally {
    els.resetBtn.disabled = false;
    refreshConnectionStatus();
  }
}

// ---------------------------------------------------------------------------
// Screenshot capture, cropping, local images
// ---------------------------------------------------------------------------

function loadImageFromDataUrl(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片解码失败'));
    img.src = dataUrl;
  });
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}

async function canvasToPngDataUrl(canvas) {
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('图片编码失败');
  return readFileAsDataUrl(blob);
}

async function normalizeImageDataUrl(dataUrl, originalType = 'image/png', maxDim = MAX_IMAGE_DIMENSION) {
  const img = await loadImageFromDataUrl(dataUrl);
  const sw = img.naturalWidth || img.width;
  const sh = img.naturalHeight || img.height;
  if (!sw || !sh) throw new Error('图片尺寸无效');
  const scale = Math.min(1, maxDim / Math.max(sw, sh));
  const w = Math.max(1, Math.round(sw * scale));
  const h = Math.max(1, Math.round(sh * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建图片画布');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, w, h);
  if (originalType === 'image/jpeg') {
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
    if (!blob) throw new Error('图片编码失败');
    return readFileAsDataUrl(blob);
  }
  return canvasToPngDataUrl(canvas);
}

async function cropCapturedScreenshot(event) {
  const img = await loadImageFromDataUrl(event.dataUrl);
  const vw = Number(event.viewport?.w);
  const vh = Number(event.viewport?.h);
  if (!Number.isFinite(vw) || !Number.isFinite(vh) || vw < 1 || vh < 1) {
    throw new Error('页面尺寸无效');
  }
  const rect = event.rect || {};
  const scaleX = img.naturalWidth / vw;
  const scaleY = img.naturalHeight / vh;
  const sx = Math.max(0, Math.min(img.naturalWidth - 1, Math.round((Number(rect.x) || 0) * scaleX)));
  const sy = Math.max(0, Math.min(img.naturalHeight - 1, Math.round((Number(rect.y) || 0) * scaleY)));
  const sw = Math.max(1, Math.min(img.naturalWidth - sx, Math.round((Number(rect.w) || 0) * scaleX)));
  const sh = Math.max(1, Math.min(img.naturalHeight - sy, Math.round((Number(rect.h) || 0) * scaleY)));
  if (sw < 2 || sh < 2) throw new Error('选区太小');
  const outScale = Math.min(1, MAX_IMAGE_DIMENSION / Math.max(sw, sh));
  const outW = Math.max(1, Math.round(sw * outScale));
  const outH = Math.max(1, Math.round(sh * outScale));
  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建裁剪画布');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, outW, outH);
  const dataUrl = await canvasToPngDataUrl(canvas);
  return {
    dataUrl,
    name: 'ds-' + Date.now() + '.png',
    width: outW,
    height: outH,
  };
}

function resetCaptureUi() {
  if (state.captureTimer) {
    clearTimeout(state.captureTimer);
    state.captureTimer = null;
  }
  state.capturing = false;
  state.captureSessionId = null;
  updateSendButton();
}

async function startScreenshotCapture() {
  if (state.busy) {
    showToast('请等当前回答结束，再截图。');
    return;
  }
  if (state.capturing) return;
  let tab = null;
  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  } catch {
    tab = null;
  }
  if (!tab || typeof tab.id !== 'number') {
    showToast('没有找到当前网页标签页，请切到题目页面后再试。');
    return;
  }
  const url = tab.url || tab.pendingUrl || '';
  if (url && !/^(https?|file):/i.test(url)) {
    showToast('浏览器内置页面、扩展页面或空白页不支持截图，请切到题目网页后再试。');
    return;
  }

  state.capturing = true;
  state.captureSessionId = null;
  if (state.captureTimer) clearTimeout(state.captureTimer);
  updateSendButton();
  showToast('请在页面上拖动框选题目区域，按 Esc 取消', 3400);

  try {
    const res = await chrome.runtime.sendMessage({ type: 'capture.start', tabId: tab.id });
    if (!res?.ok) {
      resetCaptureUi();
      showToast(res?.message || '无法在当前页面启动截图，请刷新页面后再试。', 3800);
      return;
    }
    state.captureSessionId = res.sessionId;
    state.captureTimer = setTimeout(() => {
      if (!state.capturing) return;
      resetCaptureUi();
      showToast('截图选区等待超时，请重新点击“截图”。', 3200);
    }, 185000);
  } catch (err) {
    resetCaptureUi();
    showToast('启动截图失败：' + (err?.message || String(err)), 3600);
  }
}

async function handleCaptureEvent(message) {
  if (!message || message.type !== 'capture.event') return;
  if (!state.capturing || message.sessionId !== state.captureSessionId) return;
  const event = message.event || {};

  if (event.type === 'cancelled') {
    resetCaptureUi();
    if (event.reason !== 'timeout') showToast('已取消截图');
    return;
  }
  if (event.type === 'error') {
    resetCaptureUi();
    showToast(event.message || '截图失败，请重试。', 3800);
    return;
  }
  if (event.type !== 'captured' || !event.dataUrl) return;

  // 先结束截图等待状态，后续裁剪和提交复用普通图片提问流程。
  resetCaptureUi();
  try {
    const cropped = await cropCapturedScreenshot(event);
    const typed = els.prompt.value.trim();
    startQuestion({
      text: typed || DEFAULT_IMAGE_PROMPT,
      image: { dataUrl: cropped.dataUrl, name: cropped.name },
    });
  } catch (err) {
    showToast('截图处理失败：' + (err?.message || String(err)), 3600);
  }
}

async function handleLocalImageFile(file) {
  if (!file) return;
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
    showToast('支持 PNG、JPG、WebP 格式的图片。');
    return;
  }
  if (file.size > MAX_IMAGE_SOURCE_BYTES) {
    showToast('图片超过 12MB，请换一张小一点或裁剪后再试。');
    return;
  }
  try {
    const raw = await readFileAsDataUrl(file);
    const dataUrl = await normalizeImageDataUrl(raw, file.type, MAX_IMAGE_DIMENSION);
    const typed = els.prompt.value.trim();
    startQuestion({
      text: typed || DEFAULT_IMAGE_PROMPT,
      image: { dataUrl, name: file.name || 'ds-image.png' },
    });
  } catch (err) {
    showToast('读取图片失败：' + (err?.message || String(err)), 3600);
  }
}

// ---------------------------------------------------------------------------
// Event bindings
// ---------------------------------------------------------------------------

els.prompt.addEventListener('input', () => {
  autoGrowPrompt();
  updateSendButton();
});

els.prompt.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  if (!state.busy) submitPrompt();
});

els.prompt.addEventListener('focus', () => els.inputShell.classList.add('is-focus'));
els.prompt.addEventListener('blur', () => els.inputShell.classList.remove('is-focus'));

els.sendBtn.addEventListener('click', () => {
  if (state.busy) {
    stopGeneration();
    return;
  }
  submitPrompt();
});

els.settingsBtn.addEventListener('click', () => openModal('settingsModal'));
els.feedbackBtn.addEventListener('click', () => openModal('helpModal'));
els.helpToolBtn.addEventListener('click', () => openModal('helpModal'));
els.showWebBtn.addEventListener('click', () => openDeepSeekTab());
els.openDeepSeekBtn.addEventListener('click', () => openDeepSeekTab());
els.helpOpenWebBtn.addEventListener('click', () => openDeepSeekTab());
els.resetBtn.addEventListener('click', resetConnection);
els.newChatBtn.addEventListener('click', startNewConversation);
els.screenshotBtn.addEventListener('click', startScreenshotCapture);
els.attachBtn.addEventListener('click', () => {
  if (state.busy) {
    showToast('请等当前回答结束，再上传图片。');
    return;
  }
  if (state.capturing) return;
  els.imagePicker.value = '';
  els.imagePicker.click();
});
els.imagePicker.addEventListener('change', () => {
  const file = els.imagePicker.files && els.imagePicker.files[0];
  els.imagePicker.value = '';
  if (file) handleLocalImageFile(file);
});
els.thinkingToolBtn.addEventListener('click', () => {
  state.settings.thinking = !state.settings.thinking;
  els.thinkingToggle.checked = state.settings.thinking;
  updateThinkingTool();
  persistSettings();
  showToast(state.settings.thinking ? '深度思考：已开启' : '深度思考：已关闭');
});
els.thinkingToggle.addEventListener('change', () => {
  state.settings.thinking = els.thinkingToggle.checked;
  updateThinkingTool();
  persistSettings();
});

document.addEventListener('click', (event) => {
  const target = event.target.closest?.('[data-close]');
  if (target) closeModal(target.getAttribute('data-close'));
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    closeAnyModal();
    return;
  }
  // Ctrl/Cmd+K 聚焦输入框，和常见搜索入口保持一致。
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    els.prompt.focus();
  }
});

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === 'ui.event' && message.jobId === state.jobId) {
    handleBridgeEvent(message.event, message.jobId);
  }
  if (message?.type === 'capture.event') {
    handleCaptureEvent(message);
  }
});

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

async function boot() {
  try {
    const stored = await chrome.storage.local.get([HISTORY_KEY, SETTINGS_KEY]);
    const settings = stored[SETTINGS_KEY];
    if (settings && typeof settings === 'object') {
      state.settings = {
        thinking: settings.thinking !== false,
      };
    }
    const savedHistory = stored[HISTORY_KEY];
    if (Array.isArray(savedHistory)) {
      state.conversation = savedHistory
        .filter((item) => item && typeof item === 'object' && ['user', 'assistant'].includes(item.role))
        .map((item) => {
          if (item.role === 'user') {
            return {
              id: item.id || newId('user'),
              role: 'user',
              text: String(item.text || ''),
              image: typeof item.image === 'string' && /^data:image\//i.test(item.image) ? item.image : null,
              imageName: '',
              createdAt: item.createdAt || Date.now(),
            };
          }
          return {
            id: item.id || newId('assistant'),
            role: 'assistant',
            status: ['done', 'stopped'].includes(item.status) ? item.status : 'stopped',
            question: '',
            html: typeof item.html === 'string' ? item.html : '',
            text: typeof item.text === 'string' ? item.text : '',
            hasThinking: Boolean(item.hasThinking),
            thinkingSummary: item.thinkingSummary || '',
            stage: '',
            stageText: '',
            error: null,
            loginMessage: '',
            createdAt: item.createdAt || Date.now(),
          };
        });
    }
  } catch {
    // 读取失败时按全新面板启动。
  }

  els.thinkingToggle.checked = state.settings.thinking !== false;
  updateThinkingTool();
  updateSendButton();
  renderConversation();
  if (state.conversation.length) {
    requestAnimationFrame(() => scrollToBottom(true));
  }
  autoGrowPrompt();
}

boot();
