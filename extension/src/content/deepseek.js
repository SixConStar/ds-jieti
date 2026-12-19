// 运行在 https://chat.deepseek.com 页面里，负责：
//   1. 找到当前版本的输入框并填入题目、提交；
//   2. 尽量开启“深度思考”；
//   3. 轮询最新一条助手消息，把渲染后的安全 HTML 快照回传给侧边栏；
//   4. 判断生成结束、停止生成，以及登录失效 / 常见错误提示。
//
// 这里只操作官方页面已有的 DOM，不调用官网的私有接口，也不读取 cookie。

(() => {
  if (window.top !== window) return;
  if (window.__DEEPSEEK_WEB_BRIDGE__) return;
  window.__DEEPSEEK_WEB_BRIDGE__ = true;

  const VERSION = '0.4.0';
  const BOOT_ID =
    (globalThis.crypto && crypto.randomUUID && crypto.randomUUID()) ||
    'boot-' + Date.now() + '-' + Math.random().toString(36).slice(2);

  const AUTH_PATH_RE = /^\/(sign_in|sign_up|login|forgot_password|mobile_verification)(\/|$)/;
  const QUIET_MS_WITH_STOP_SIGNAL = 2600;
  const QUIET_MS_WITHOUT_STOP_SIGNAL = 4500;
  // 带代码块的回答要留更久的静默期：DeepSeek 先输出 Markdown 文本，代码高亮/逐行 DOM 是稍后才补上的。
  const QUIET_MS_WITH_STOP_SIGNAL_CODE = 4800;
  const QUIET_MS_WITHOUT_STOP_SIGNAL_CODE = 6200;
  const MAX_JOB_MS = 10 * 60 * 1000;
  const KNOWN_ERRORS = [
    '服务器繁忙，请稍后再试',
    '服务器暂时不可用',
    '当前服务异常，请稍后再试',
    '网络异常，请检查你的网络状况',
    '消息未能发送，请检查网络',
    '消息未能发送，请稍后重试',
    '你输入的信息过长，请调整后重试',
    '请完成真人验证后继续',
    '连续访问次数过多，请休息一会儿',
    '消息数量达到上限，请开启新对话',
    '有消息正在生成中，请刷新页面查看',
  ];
  const UPLOAD_STATUS_RE = /上传中|解析中|上传文件|正在上传|文件解析中|Uploading|Parsing/i;
  const UPLOAD_ERROR_PHRASES = [
    '上传失败',
    'Upload failed',
    '文件上传失败',
    '文件解析失败',
    '文件大小超过限制',
    '单个文件大小超过限制',
    '上传文件最多支持',
    '请删除异常文件再发送',
    '未提取到文字',
    'No text extracted',
    '可能违反使用规范',
    'May violate terms',
  ];

  /** @type {null | {id:string, phase:string, finished:boolean, aborted:boolean}} */
  let job = null;
  let tickTimer = null;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function isVisible(el) {
    if (!el || !(el instanceof Element)) return false;
    if (!el.isConnected) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return false;
    const style = getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
  }

  // -------------------------------------------------------------------------
  // 页面状态识别
  // -------------------------------------------------------------------------

  function isLoginPage() {
    if (AUTH_PATH_RE.test(location.pathname)) return true;
    const text = document.body?.innerText || '';
    if (!text) return false;
    const looksLikeAuth =
      text.includes('发送验证码') ||
      text.includes('密码登录') ||
      text.includes('扫码登录') ||
      text.includes('请输入手机号');
    return looksLikeAuth && !findComposer({ includeHidden: true });
  }

  function findComposer(options = {}) {
    const selectors = [
      'textarea[name="user query"]',
      'textarea[placeholder*="DeepSeek"]',
      'textarea[placeholder*="发送消息"]',
      'textarea[placeholder*="Message DeepSeek"]',
      '[contenteditable="true"][role="textbox"]',
      '.ds-textarea textarea',
      'textarea',
    ];
    for (const selector of selectors) {
      const nodes = [...document.querySelectorAll(selector)];
      for (const el of nodes) {
        if (options.includeHidden || isVisible(el)) {
          if (el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
          return el;
        }
      }
    }
    return null;
  }

  function readComposer(el) {
    if (!el) return '';
    if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) return el.value || '';
    return el.innerText || el.textContent || '';
  }

  function findAssistantMain() {
    const nodes = [...document.querySelectorAll('.ds-assistant-message-main-content')];
    for (let i = nodes.length - 1; i >= 0; i -= 1) {
      if (isVisible(nodes[i])) return nodes[i];
    }
    return nodes.length ? nodes[nodes.length - 1] : null;
  }

  function countMessages() {
    return document.querySelectorAll('.ds-message').length;
  }

  function extractAssistant() {
    const main = findAssistantMain();
    if (!main) {
      return { html: '', text: '', hasThinking: false, thinkingSummary: '' };
    }
    const wrapper = main.closest('.ds-message') || main.parentElement;
    let hasThinking = false;
    let thinkingSummary = '';
    if (wrapper) {
      const think = wrapper.querySelector('.ds-think-content');
      hasThinking = Boolean(think);
      if (think) {
        const m = (wrapper.innerText || '').match(/已思考[^\n]{0,40}/);
        if (m) thinkingSummary = m[0].trim();
      }
    }
    return {
      html: main.innerHTML || '',
      text: (main.innerText || '').trim(),
      hasThinking,
      thinkingSummary,
    };
  }

  function hasAssistantActivity() {
    // 思考区可能在折叠状态，用 DOM 是否存在判断，比可见性更可靠；每个任务都会先打开新对话，不会被旧会话干扰。
    return Boolean(document.querySelector('.ds-think-content, .ds-assistant-message-main-content'));
  }

  function getVisibleBodyText() {
    return document.body?.innerText || '';
  }

  function detectKnownError() {
    const text = getVisibleBodyText();
    for (const phrase of KNOWN_ERRORS) {
      if (text.includes(phrase)) return phrase;
    }
    return '';
  }

  function findStopButton() {
    const clickables = [...document.querySelectorAll('button,[role="button"],.ds-button')].filter(
      isVisible
    );
    for (const el of clickables) {
      const attrs = [
        el.getAttribute('aria-label'),
        el.getAttribute('title'),
        el.getAttribute('data-testid'),
        el.getAttribute('data-tooltip'),
      ]
        .filter(Boolean)
        .join(' ');
      const text = (el.innerText || el.textContent || '').trim();
      if (attrs.includes('停止') || attrs.includes('Stop') || attrs === 'stop' || attrs.includes('stop-generation')) {
        return el;
      }
      if (text && text.length <= 12 && (text === '停止' || text === '停止生成' || text === '停止回答' || text === 'Stop')) {
        return el;
      }
    }
    return null;
  }

  function findRightmostComposerButton(composer) {
    if (!composer) return null;
    const cr = composer.getBoundingClientRect();
    let scope = composer.parentElement;
    for (let depth = 0; depth < 12 && scope; depth += 1, scope = scope.parentElement) {
      const candidates = [...scope.querySelectorAll('button,[role="button"],.ds-button')].filter((el) => {
        if (!isVisible(el) || el.contains(composer)) return false;
        const r = el.getBoundingClientRect();
        const near =
          r.bottom >= cr.top - 70 &&
          r.top <= cr.bottom + 130 &&
          r.left >= cr.left - 90 &&
          r.right <= cr.right + 100;
        if (!near) return false;
        const label =
          (el.innerText || '') +
          ' ' +
          (el.getAttribute('aria-label') || '') +
          ' ' +
          (el.getAttribute('data-testid') || '');
        if (/深度思考|联网搜索|上传|附件|图片|文件|新对话|语音|麦克风/.test(label)) return false;
        return true;
      });
      if (candidates.length >= 1 && depth >= 1) {
        candidates.sort((a, b) => {
          const ar = a.getBoundingClientRect();
          const br = b.getBoundingClientRect();
          return br.right - ar.right || br.bottom - ar.bottom;
        });
        return candidates[0];
      }
    }
    return null;
  }

  // -------------------------------------------------------------------------
  // 输入 / 提交 / 深度思考
  // -------------------------------------------------------------------------

  function setComposerText(el, text) {
    el.focus();
    if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, text);
      else el.value = text;
    } else {
      // contenteditable 兜底
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(el);
      selection?.removeAllRanges();
      selection?.addRange(range);
      let inserted = false;
      try {
        inserted = document.execCommand('insertText', false, text);
      } catch {
        inserted = false;
      }
      if (!inserted) el.textContent = text;
    }
    try {
      el.dispatchEvent(
        new InputEvent('input', {
          bubbles: true,
          cancelable: false,
          inputType: 'insertText',
          data: text,
        })
      );
    } catch {
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function makeKeyboardEvent(type, key = 'Enter') {
    const event = new KeyboardEvent(type, {
      key,
      code: key,
      keyCode: 13,
      which: 13,
      charCode: type === 'keypress' ? 13 : 0,
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
    });
    try {
      Object.defineProperty(event, 'keyCode', { get: () => 13 });
      Object.defineProperty(event, 'which', { get: () => 13 });
    } catch {
      // ignore
    }
    return event;
  }

  function dispatchEnter(el) {
    el.focus();
    el.dispatchEvent(makeKeyboardEvent('keydown'));
    el.dispatchEvent(makeKeyboardEvent('keypress'));
    el.dispatchEvent(makeKeyboardEvent('keyup'));
  }

  function isToggleSelected(el) {
    if (!el) return false;
    const root = el.closest('.ds-toggle-button,[aria-pressed],[aria-checked],button,[role="button"]') || el;
    const pressed = root.getAttribute('aria-pressed');
    const checked = root.getAttribute('aria-checked');
    if (pressed === 'true' || checked === 'true') return true;
    const cls = typeof root.className === 'string' ? root.className : '';
    if (/selected|checked|active|enabled|--on|is-on/.test(cls)) return true;
    return false;
  }

  function findThinkingControl() {
    // 优先在语义化按钮里找。
    const clickables = [...document.querySelectorAll('.ds-toggle-button,button,[role="button"]')].filter(isVisible);
    for (const el of clickables) {
      const text = (el.innerText || el.textContent || '').replace(/\s+/g, '');
      if (text === '深度思考' || (text.length <= 8 && text.includes('深度思考'))) return el;
    }
    // 兜底：按精确文本找，再向上找可点击容器。
    try {
      const result = document.evaluate(
        "//*[normalize-space(text())='深度思考']",
        document,
        null,
        XPathResult.ORDERED_NODE_SNAPSHOT_TYPE,
        null
      );
      for (let i = result.snapshotLength - 1; i >= 0; i -= 1) {
        const textEl = result.snapshotItem(i);
        if (!(textEl instanceof Element) || !isVisible(textEl)) continue;
        return (
          textEl.closest('.ds-toggle-button,[aria-pressed],[role="button"],button,[tabindex]') ||
          textEl.parentElement
        );
      }
    } catch {
      // ignore
    }
    return null;
  }

  async function ensureThinkingEnabled(shouldEnable) {
    try {
      const control = findThinkingControl();
      if (!control) return { supported: false, enabled: null, clicked: false };
      const before = isToggleSelected(control);
      if (before === Boolean(shouldEnable)) {
        return { supported: true, enabled: before, clicked: false, before };
      }
      // 官网会记住上一次的“深度思考”状态（或账号默认开启）。设置关闭时必须主动点掉，
      // 不能只是“跳过开启”——否则页面仍会沿着开启状态运行。
      control.click();
      await sleep(300);
      let again = findThinkingControl();
      let after = again ? isToggleSelected(again) : null;
      if (after !== Boolean(shouldEnable)) {
        // 个别版本切换动画/状态提交稍慢，再宽限一小会儿读取最终状态（不重复点击，避免又点回去）。
        await sleep(450);
        again = findThinkingControl();
        after = again ? isToggleSelected(again) : after;
      }
      return { supported: true, enabled: after, clicked: true, before };
    } catch {
      return { supported: false, enabled: null, clicked: false };
    }
  }

  async function waitForComposer(timeoutMs = 20000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (isLoginPage()) return null;
      const composer = findComposer();
      if (composer) return composer;
      await sleep(120);
    }
    return null;
  }

  // -------------------------------------------------------------------------
  // 消息事件
  // -------------------------------------------------------------------------

  function emit(jobId, event) {
    try {
      const ret = chrome.runtime.sendMessage({
        source: 'ds-content',
        type: 'ds.event',
        jobId,
        event,
      });
      if (ret && typeof ret.catch === 'function') ret.catch(() => {});
    } catch {
      // 扩展被重载后旧内容脚本可能失去上下文，静默即可。
    }
  }

  function cleanupJob() {
    if (tickTimer !== null) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
    if (job?.observer) {
      try {
        job.observer.disconnect();
      } catch {
        // ignore
      }
      job.observer = null;
    }
  }

  function finishWithError(code, message, hint = '') {
    if (!job || job.finished) return;
    job.finished = true;
    cleanupJob();
    emit(job.id, { type: 'error', code, message, hint });
  }

  function finishWithDone(snapshot) {
    if (!job || job.finished) return;
    job.finished = true;
    cleanupJob();
    emit(job.id, {
      type: 'done',
      html: snapshot.html,
      text: snapshot.text,
      hasThinking: snapshot.hasThinking,
      thinkingSummary: snapshot.thinkingSummary,
    });
  }

  function tick() {
    if (!job || job.finished || job.ticking) return;
    job.ticking = true;
    job.lastTickAt = Date.now();
    try {
      const now = Date.now();
      if (now - job.startedAt > MAX_JOB_MS) {
        finishWithError('RESPONSE_TIMEOUT', '等待 DeepSeek 回答超时。', '网页可能仍在生成，可打开 DeepSeek 标签页查看。');
        return;
      }
      if (isLoginPage()) {
        finishWithError('LOGIN_REQUIRED', 'DeepSeek 登录态失效了，请重新登录后再试。');
        return;
      }

      const snap = extractAssistant();
      const text = snap.text.trim();
      const hasAnswer = Boolean(snap.html && text);

      if (snap.html !== job.lastHtml || snap.hasThinking !== job.lastHasThinking) {
        job.lastHtml = snap.html;
        job.lastHasThinking = snap.hasThinking;
        job.lastChangeAt = now;
        if (hasAnswer) {
          emit(job.id, {
            type: 'snapshot',
            html: snap.html,
            hasThinking: snap.hasThinking,
            thinkingSummary: snap.thinkingSummary,
          });
        }
      }

      const stopButton = findStopButton();
      const stopSignal = Boolean(stopButton);
      if (stopSignal) job.sawStopSignal = true;

      let stage = 'waiting';
      if (hasAnswer) stage = 'generating';
      else if (snap.hasThinking) stage = 'thinking';
      else if (countMessages() > job.baselineMessages) stage = 'waiting';

      if (stage !== job.lastStage) {
        job.lastStage = stage;
        const labels = {
          waiting: '已发送，等待 DeepSeek 开始回答…',
          thinking: 'DeepSeek 正在进行深度思考…',
          generating: 'DeepSeek 正在作答…',
        };
        emit(job.id, { type: 'status', stage, text: labels[stage] || '' });
      }

      if (!hasAnswer) {
        // 错误提示只需要在没有答案时扫描，频率控制在每 700ms 一次。
        if (now - (job.lastErrorScan || 0) > 700) {
          job.lastErrorScan = now;
          const err = detectKnownError();
          if (err) {
            finishWithError('DEEPSEEK_ERROR', err, 'DeepSeek 网页版当时返回了错误提示，稍后再试或打开 DeepSeek 标签页确认。');
            return;
          }
        }
        // 已出现用户消息却长时间没有思考/回答，给一个明确的失败反馈，避免无限等。
        if (countMessages() > job.baselineMessages && !stopSignal && !snap.hasThinking) {
          if (now - job.lastChangeAt > 90000 && now - job.startedAt > 90000) {
            finishWithError(
              'NO_RESPONSE',
              'DeepSeek 没有开始回答。',
              '可能是网页改版、网络波动或账号被限制。请打开 DeepSeek 标签页查看页面状态。'
            );
          }
        }
        return;
      }

      const quietFor = now - job.lastChangeAt;
      if (stopSignal) {
        // 只要停止按钮还在，就认为还在生成；防止回答较长时中途停顿被误判为结束。
        return;
      }
      // 如果整个过程中一次都没看到“停止生成”按钮（官网可能改了 DOM 标记），
      // 就用更长的静默窗口，避免回答中途停顿被误判成结束。
      // 回答里出现代码块时窗口再延长：DeepSeek 的代码行是渲染后才异步补进 <pre> 的，
      // 过早收尾会只拿到第一行（例如只看到 #include）而丢失“关键答案”正文。
      const hasCodeBlock = /md-code-block|class="[^"]*code-card|<pre[\s>]/i.test(snap.html || '');
      const threshold = job.sawStopSignal
        ? hasCodeBlock
          ? QUIET_MS_WITH_STOP_SIGNAL_CODE
          : QUIET_MS_WITH_STOP_SIGNAL
        : hasCodeBlock
          ? QUIET_MS_WITHOUT_STOP_SIGNAL_CODE
          : QUIET_MS_WITHOUT_STOP_SIGNAL;
      if (quietFor >= threshold) {
        // 收尾前再读一次页面，拿到代码高亮/折叠区等延迟渲染后的最终 DOM。
        finishWithDone(extractAssistant());
      }
    } catch (err) {
      finishWithError(
        'CONTENT_ERROR',
        '读取 DeepSeek 页面时出错：' + (err?.message || String(err)),
        'DeepSeek 可能刚更新了页面结构。可刷新 DeepSeek 标签页再试。'
      );
    } finally {
      if (job) job.ticking = false;
    }
  }

  function stopCurrentJob(jobId) {
    if (!job || job.id !== jobId || job.finished) return;
    job.aborted = true;
    const snap = extractAssistant();
    let btn = findStopButton();
    if (!btn) btn = findRightmostComposerButton(findComposer());
    try {
      btn?.click();
    } catch {
      // ignore
    }
    job.finished = true;
    cleanupJob();
    emit(job.id, {
      type: 'stopped',
      html: snap.html,
      text: snap.text,
      partial: Boolean(snap.text),
    });
  }

  function normalizeForMatch(value) {
    return String(value || '').replace(/\s+/g, '');
  }

  function acknowledgeSent(composer, baselineMessages, promptText = '') {
    // 永远重新找当前输入框：React 重渲染后旧引用可能指向已脱离文档的节点，value 永远不清空。
    const freshComposer = findComposer() || composer;
    if (!freshComposer) return true;
    if (readComposer(freshComposer).trim() === '') return true;
    if (countMessages() > baselineMessages) return true;
    if (findStopButton()) return true;
    if (hasAssistantActivity()) return true;

    // 最通用的“已发送”证据：提示词已经作为用户消息出现在页面正文里
    // （textarea 的 value 不会进入 innerText，所以不会把输入框里待发送的文字误当成已发送）。
    const probe = normalizeForMatch(promptText).slice(0, 24);
    if (probe.length >= 4) {
      const visible = normalizeForMatch(getVisibleBodyText());
      if (visible.includes(probe)) return true;
    }

    // 有些版本/布局没有暴露“停止生成”的无障碍名称，但正文会显示生成阶段文案。
    const text = getVisibleBodyText();
    if (/正在深度思考|深度思考中|思考中\.\.\.|正在搜索|正在生成|停止生成|生成回答中/.test(text)) return true;
    return false;
  }

  // -------------------------------------------------------------------------
  // 图片上传（截图 / 本地图片共用）
  // -------------------------------------------------------------------------

  function dataUrlToFile(dataUrl, name) {
    const comma = dataUrl.indexOf(',');
    if (comma < 0) throw new Error('图片数据格式不正确');
    const head = dataUrl.slice(0, comma);
    const body = dataUrl.slice(comma + 1);
    const mime = (head.match(/^data:([^;]+)/) || [])[1] || 'image/png';
    if (!/;base64/i.test(head)) throw new Error('图片数据没有经过 base64 编码');
    const binary = atob(body);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    const safeName = (name || 'ds-question.png').replace(/[\\/:*?"<>|]+/g, '-');
    return new File([bytes], safeName, { type: mime });
  }

  function findUploadInput(composer) {
    const inputs = [...document.querySelectorAll('input[type="file"]')];
    let best = null;
    let bestScore = -1;
    for (const input of inputs) {
      const accept = (input.getAttribute('accept') || '').toLowerCase();
      const looksImage =
        input.multiple === true ||
        accept === '' ||
        /image|png|jpe?g|webp|gif|bmp|heic|heif|avif/.test(accept);
      if (!looksImage) continue;
      let score = 0;
      if (input.multiple) score += 8;
      if (/png|jpe?g|webp|gif|bmp|heic|heif|avif/.test(accept)) score += 4;
      if (accept.includes('image')) score += 1;
      if (accept.length > 30) score += 2;
      if (input.disabled) score -= 15;
      // 离输入框越近越可能是聊天附件入口（而不是头像控件/弹窗里的上传）。
      let cur = composer;
      let depth = 0;
      let foundDepth = -1;
      while (cur && depth < 14) {
        if (cur.contains(input)) {
          foundDepth = depth;
          break;
        }
        cur = cur.parentElement;
        depth += 1;
      }
      if (foundDepth >= 0) score += 10 - Math.min(foundDepth, 9);
      if (input.closest('[role="dialog"]')) score -= 5;
      if (score > bestScore) {
        bestScore = score;
        best = input;
      }
    }
    return best;
  }

  function countImagePreviewNodes() {
    try {
      return document.querySelectorAll('img[src^="blob:"], img[src^="data:image/"], [style*="blob:"]').length;
    } catch {
      return document.querySelectorAll('img[src^="blob:"], img[src^="data:image/"]').length;
    }
  }

  function detectUploadError() {
    const text = getVisibleBodyText();
    for (const phrase of UPLOAD_ERROR_PHRASES) {
      if (text.includes(phrase)) return phrase;
    }
    return '';
  }

  async function attachImageAndWait(currentJob, image) {
    if (!image || typeof image.dataUrl !== 'string') return { ok: false, code: 'UPLOAD_FAILED', message: '图片数据为空。' };
    const composerBefore = findComposer();
    if (!composerBefore) return { ok: false, code: 'UI_CHANGED', message: '没有找到 DeepSeek 的输入框，无法上传图片。' };
    const input = findUploadInput(composerBefore);
    if (!input) {
      return {
        ok: false,
        code: 'UPLOAD_UNAVAILABLE',
        message: '没有找到 DeepSeek 页面的图片上传入口，网页可能改版了。',
        hint: '可打开 DeepSeek 标签页确认是否能手动上传图片。',
      };
    }

    const stamp = Date.now().toString(36);
    const extMatch = /^data:image\/(png|jpe?g|webp|gif)/i.exec(image.dataUrl);
    const ext = !extMatch ? 'png' : extMatch[1].toLowerCase() === 'jpeg' ? 'jpg' : extMatch[1].toLowerCase();
    const providedName =
      typeof image.name === 'string'
        ? image.name.replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 80)
        : '';
    const fileName = providedName
      ? /\.[a-z0-9]{2,5}$/i.test(providedName)
        ? providedName
        : providedName + '.' + ext
      : 'ds-' + stamp + '.' + ext;
    let file;
    try {
      file = dataUrlToFile(image.dataUrl, fileName);
    } catch (err) {
      return { ok: false, code: 'BAD_IMAGE', message: '截图数据无效：' + (err?.message || String(err)) };
    }

    const beforePreviewCount = countImagePreviewNodes();
    try {
      const dt = new DataTransfer();
      dt.items.add(file);
      input.files = dt.files;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    } catch (err) {
      return {
        ok: false,
        code: 'UPLOAD_FAILED',
        message: '把截图放进 DeepSeek 上传入口时失败：' + (err?.message || String(err)),
      };
    }

    const started = Date.now();
    let sawUploading = false;
    let sawAck = false;
    let idleSince = 0;
    let lastPreviewCount = beforePreviewCount;
    while (Date.now() - started < 32000) {
      if (currentJob.finished) return { ok: false, cancelled: true };
      if (isLoginPage()) {
        return { ok: false, code: 'LOGIN_REQUIRED', message: 'DeepSeek 登录态失效了，请重新登录后再试。' };
      }
      const text = getVisibleBodyText();
      const errorPhrase = detectUploadError();
      if (errorPhrase) {
        let hint = '可以打开 DeepSeek 标签页手动确认上传状态。';
        if (errorPhrase === '未提取到文字' || errorPhrase === 'No text extracted') {
          hint = 'DeepSeek 网页版的上传入口主要提取图片中的文字。请把题目裁剪得更清晰、只保留题干区域再试，纯图形题可在输入框里补充文字描述。';
        } else if (errorPhrase === '可能违反使用规范' || errorPhrase === 'May violate terms') {
          hint = '可以调整截图内容后重试，或者手动在 DeepSeek 页面里提问。';
        }
        return { ok: false, code: 'UPLOAD_FAILED', message: '截图上传没有成功：' + errorPhrase, hint };
      }
      const uploading = UPLOAD_STATUS_RE.test(text);
      if (uploading) {
        sawUploading = true;
        idleSince = 0;
      }
      lastPreviewCount = countImagePreviewNodes();
      const previewAppeared = lastPreviewCount > beforePreviewCount;
      const fileNameShown = text.includes(fileName);
      if (previewAppeared || fileNameShown) sawAck = true;
      if (sawUploading && !uploading) sawAck = true;
      if (sawAck && !uploading) {
        if (!idleSince) idleSince = Date.now();
        // 状态文字可能在“上传中”与“解析中”之间短暂切换；连续空闲 550ms 再认定完成。
        if (Date.now() - idleSince >= 550) {
          return { ok: true, fileName, sawUploading, confidence: previewAppeared || fileNameShown ? 'high' : 'status' };
        }
      }
      // 上传很快时可能来不及出现任何状态文字，也没有可识别的预览节点；再宽限一会儿就继续尝试发送。
      if (!sawAck && !uploading && Date.now() - started > 5000) {
        return { ok: true, fileName, sawUploading, confidence: 'timeout-fallback' };
      }
      await sleep(160);
    }
    return {
      ok: false,
      code: 'UPLOAD_TIMEOUT',
      message: '等待截图上传到 DeepSeek 超时（32 秒）。',
      hint: '网络较慢或网页繁忙时可以稍后重试，或在 DeepSeek 标签页里查看上传状态。',
    };
  }

  async function runAsk(message, currentJob) {
    try {
      let composer = await waitForComposer(22000);
      if (!composer) {
        if (isLoginPage()) {
          currentJob.finished = true;
          emit(currentJob.id, {
            type: 'login_required',
            message: '需要先登录 DeepSeek 网页版，登录后会复用浏览器里的登录态。',
          });
        } else {
          finishWithError(
            'UI_CHANGED',
            '没有在 DeepSeek 页面里找到可用的输入框。',
            'DeepSeek 网页可能改版了，或者页面没有加载完。可以点“查看 DeepSeek 网页”确认。'
          );
        }
        return;
      }

      const options = message.options || {};
      const wantThinking = options.thinking !== false;
      emit(currentJob.id, {
        type: 'status',
        stage: 'preparing',
        text: wantThinking ? '正在开启深度思考模式…' : '正在关闭深度思考模式…',
      });
      // 无论开还是关都去对齐官网的实际开关：官网会记住上次状态/账号默认值，
      // 只处理“开启”会让设置为“已关闭”时页面仍然开着深度思考。
      currentJob.thinking = await ensureThinkingEnabled(wantThinking);
      if (currentJob.finished) return;
      composer = findComposer() || composer;

      if (message.image && typeof message.image.dataUrl === 'string') {
        currentJob.phase = 'uploading';
        emit(currentJob.id, { type: 'status', stage: 'uploading', text: '正在上传截图并等待 DeepSeek 识别…' });
        const upload = await attachImageAndWait(currentJob, message.image);
        if (currentJob.finished) return;
        if (!upload.ok) {
          if (upload.code === 'LOGIN_REQUIRED') {
            currentJob.finished = true;
            cleanupJob();
            emit(currentJob.id, {
              type: 'login_required',
              message: '需要先登录 DeepSeek 网页版，登录后会复用浏览器里的登录态。',
            });
          } else {
            finishWithError(upload.code || 'UPLOAD_FAILED', upload.message || '截图上传失败。', upload.hint || '');
          }
          return;
        }
        if (upload.confidence === 'timeout-fallback') {
          emit(currentJob.id, { type: 'status', stage: 'uploading', text: '未识别到上传状态，继续尝试发送…' });
        } else {
          emit(currentJob.id, { type: 'status', stage: 'uploading', text: '截图已上传，正在提交给 DeepSeek…' });
        }
        await sleep(180);
        composer = findComposer() || composer;
      }

      const baselineMessages = countMessages();
      currentJob.baselineMessages = baselineMessages;
      const hasImage = Boolean(message.image && message.image.dataUrl);
      currentJob.phase = 'typing';
      emit(currentJob.id, { type: 'status', stage: 'typing', text: '正在把题目填入 DeepSeek…' });

      setComposerText(composer, message.text);
      await sleep(180);
      if (currentJob.finished) return;
      composer = findComposer() || composer;
      if (readComposer(composer).trim() !== message.text.trim()) {
        // 某些受控输入框丢字，重试一次。
        setComposerText(composer, message.text);
        await sleep(180);
        composer = findComposer() || composer;
      }
      if (readComposer(composer).trim() !== message.text.trim()) {
        finishWithError('INPUT_FAILED', '题目没有成功写入 DeepSeek 的输入框。', 'DeepSeek 的输入框可能改版了。');
        return;
      }

      // 图片上传可能没有可识别的“上传中...”状态。发送前再检查一次输入区右下角动作按钮：
      // 如果它仍处于禁用态，说明官网还在处理附件，这时按回车会被忽略，要等它就绪。
      if (hasImage) {
        const actionReady = () => {
          const fresh = findComposer() || composer;
          const btn = findRightmostComposerButton(fresh);
          return !btn || (!btn.disabled && btn.getAttribute('aria-disabled') !== 'true');
        };
        if (!actionReady()) {
          emit(currentJob.id, { type: 'status', stage: 'uploading', text: '截图还在处理中，等待 DeepSeek 就绪…' });
          const readyDeadline = Date.now() + 12000;
          while (Date.now() < readyDeadline && !currentJob.finished) {
            const err = detectUploadError();
            if (err) {
              finishWithError(
                'UPLOAD_FAILED',
                '截图上传没有成功：' + err,
                err === '未提取到文字' || err === 'No text extracted'
                  ? '请把题目裁剪得更清晰、只保留题干区域再试，纯图形题可在输入框里补充文字描述。'
                  : '可以打开 DeepSeek 标签页手动确认上传状态。'
              );
              return;
            }
            if (actionReady()) break;
            await sleep(200);
          }
          if (currentJob.finished) return;
        }
      }

      currentJob.phase = 'sending';
      currentJob.lastChangeAt = Date.now();
      composer = findComposer() || composer;
      dispatchEnter(composer);

      const waitForAck = async (ms) => {
        const deadline = Date.now() + ms;
        while (Date.now() < deadline) {
          if (currentJob.finished) return false;
          await sleep(120);
          if (acknowledgeSent(findComposer() || composer, baselineMessages, message.text)) return true;
        }
        return false;
      };

      let acknowledged = await waitForAck(hasImage ? 9000 : 5500);

      if (!acknowledged && !currentJob.finished) {
        const fresh = findComposer() || composer;
        const stillTyped = readComposer(fresh).trim() === message.text.trim();
        if (!stillTyped) {
          acknowledged = true;
        } else if (acknowledgeSent(fresh, baselineMessages, message.text)) {
          acknowledged = true;
        } else {
          // 只有题目还留在输入框里、且页面没有任何“已发送/正在思考”的迹象时才点发送按钮，
          // 避免页面其实已经在生成、只是我们的状态信号没认出来时误点成“停止生成”。
          const btn = findRightmostComposerButton(fresh);
          if (btn && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true') {
            emit(currentJob.id, { type: 'status', stage: 'sending', text: '正在点击 DeepSeek 的发送按钮…' });
            btn.click();
            acknowledged = await waitForAck(hasImage ? 7000 : 5500);
          }
        }
      }

      if (!acknowledged && !currentJob.finished) {
        const finalFresh = findComposer() || composer;
        if (
          readComposer(finalFresh).trim() !== message.text.trim() ||
          acknowledgeSent(finalFresh, baselineMessages, message.text)
        ) {
          acknowledged = true;
        }
      }

      if (!acknowledged) {
        const err = detectKnownError();
        finishWithError(
          'SEND_FAILED',
          err || '题目好像没有发出去。',
          err
            ? 'DeepSeek 网页版返回了上面的提示，稍后再试。'
            : '可打开 DeepSeek 标签页确认输入框和发送按钮是否正常。如果网页其实已经开始回答，请直接查看网页；重新提问会自动开启新对话。'
        );
        return;
      }

      currentJob.phase = 'watching';
      currentJob.lastChangeAt = Date.now();
      currentJob.lastErrorScan = 0;
      currentJob.lastHtml = '';
      currentJob.lastHasThinking = false;
      currentJob.lastStage = '';
      emit(currentJob.id, { type: 'status', stage: 'waiting', text: '已发送，等待 DeepSeek 开始回答…' });
      cleanupJob();
      tickTimer = setInterval(tick, 180);
      // 后台标签页在隐藏超过 5 分钟后，setInterval 可能被浏览器降到每分钟一次。
      // DOM 变化驱动的 MutationObserver 不受同样的定时器节流影响，用它保证长回答仍能及时采集。
      try {
        const observer = new MutationObserver(() => {
          if (!job || job.finished || job.ticking) return;
          if (Date.now() - (job.lastTickAt || 0) < 90) return;
          tick();
        });
        observer.observe(document.body, { childList: true, subtree: true, characterData: true });
        currentJob.observer = observer;
      } catch {
        // MutationObserver 不可用时继续依赖轮询。
      }
      tick();
    } catch (err) {
      finishWithError(
        'CONTENT_ERROR',
        '操作 DeepSeek 页面时出错：' + (err?.message || String(err)),
        '可以刷新 DeepSeek 标签页后重试。'
      );
    }
  }

  // -------------------------------------------------------------------------
  // 与 background 通信
  // -------------------------------------------------------------------------

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message !== 'object') return;

    if (message.type === 'ds.ping') {
      let composer = null;
      try {
        composer = findComposer({ includeHidden: true });
      } catch {
        composer = null;
      }
      sendResponse({
        ok: true,
        version: VERSION,
        bootId: BOOT_ID,
        href: location.href,
        ready: Boolean(composer) && !isLoginPage(),
        loginRequired: isLoginPage(),
        stage: job && !job.finished ? job.phase : 'idle',
      });
      return;
    }

    if (message.type === 'ds.ask') {
      if (job && !job.finished) {
        sendResponse({ ok: false, code: 'BUSY', message: 'DeepSeek 页面还在回答上一个问题。' });
        return;
      }
      if (isLoginPage()) {
        emit(message.jobId, {
          type: 'login_required',
          message: '需要先登录 DeepSeek 网页版，登录后会复用浏览器里的登录态。',
        });
        sendResponse({ ok: true, queued: false });
        return;
      }
      const currentJob = {
        id: message.jobId,
        phase: 'preparing',
        finished: false,
        aborted: false,
        ticking: false,
        startedAt: Date.now(),
        lastChangeAt: Date.now(),
        baselineMessages: countMessages(),
        lastHtml: '',
        lastHasThinking: false,
        lastStage: '',
        lastErrorScan: 0,
        thinking: null,
        sawStopSignal: false,
        lastTickAt: 0,
        observer: null,
      };
      job = currentJob;
      cleanupJob();
      runAsk(message, currentJob);
      sendResponse({ ok: true, queued: true });
      return;
    }

    if (message.type === 'ds.stop') {
      stopCurrentJob(message.jobId);
      sendResponse({ ok: true });
      return;
    }
  });
})();
