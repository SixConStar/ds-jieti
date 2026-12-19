// 在 E2E 测试里冒充 https://chat.deepseek.com 的登录后页面。
// DOM 的语义标记对齐真实 DeepSeek 当前结构：
//   textarea[name="user query"] / .ds-toggle-button[aria-pressed] /
//   .ds-message / .ds-think-content / .ds-assistant-message-main-content
import katex from 'katex';

function jsonForScript(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028|\u2029/g, '');
}

export function renderMockPage(mode = 'normal') {
  const katexHtml = katex.renderToString('x^2+1=5', { throwOnError: false, output: 'htmlAndMathml' });
  const fragments = [
    `<p class="ds-markdown-paragraph"><strong>答案：选 B。</strong>由方程可解得 <span>${katexHtml}</span>，因此 <strong>x = ±2</strong>。</p>`,
    `<p class="ds-markdown-paragraph">下面是关键步骤：</p><ol><li><span class="katex"><span class="katex-html" style="height:1em">x</span></span><sup>2</sup> = 4，所以 x = 2 或 x = -2。</li><li>代回原式检验：<code>2^2 + 1 = 5</code> 成立。</li></ol>`,
    `<pre><code>def solve(x):\n    return x ** 2 + 1 == 5</code></pre><p class="ds-markdown-paragraph">若题目还有其他条件，可以继续追问。</p>`,
    `<p class="ds-markdown-paragraph">✅ 最终答案：<strong>x₁ = 2，x₂ = -2</strong>。</p>`,
  ];

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <title>DeepSeek - 探索未至之境</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: "Microsoft YaHei", "Segoe UI", sans-serif; background: #fff; color: #1f1f24; }
    .layout { display: flex; min-height: 100vh; }
    .side { width: 220px; background: #f7f8fb; padding: 18px; color: #586174; font-size: 14px; }
    .logo { font-weight: 700; color: #4d6bfe; font-size: 22px; margin-bottom: 26px; }
    .new-chat { border: 1px solid #dfe4f2; background: #fff; border-radius: 12px; padding: 8px 12px; text-align: center; margin-bottom: 18px; }
    main { flex: 1; max-width: 840px; margin: 0 auto; padding: 48px 28px 160px; }
    .welcome { color: #475066; text-align: center; margin-top: 80px; font-size: 26px; font-weight: 600; }
    .sub { color: #9aa3b5; text-align: center; margin-top: 8px; }
    .messages { display: flex; flex-direction: column; gap: 18px; }
    .ds-message { font-size: 16px; line-height: 1.7; }
    .ds-message.mock-user { background: #eef2ff; border-radius: 14px; padding: 10px 14px; align-self: flex-end; max-width: 78%; white-space: pre-wrap; }
    .mock-user-files { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 6px; }
    .mock-user-files img { width: 90px; height: 64px; object-fit: cover; border-radius: 8px; border: 1px solid #dfe4f2; background: #fff; }
    .mock-attachments { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 8px; }
    .mock-attachment { display: flex; align-items: center; gap: 7px; padding: 5px 8px; border: 1px solid #dfe4f2; border-radius: 10px; background: #f7f8fc; color: #52607a; font-size: 12px; }
    .mock-attachment img { width: 38px; height: 38px; object-fit: cover; border-radius: 6px; border: 1px solid #dfe4f2; }
    .mock-status { color: #5a6dff; font-weight: 600; }
    .ds-thought { color: #8a93a6; font-size: 13px; margin-bottom: 8px; }
    .ds-think-content { margin-top: 8px; padding-left: 14px; border-left: 2px solid #e6e8f0; color: #7d8699; white-space: pre-wrap; }
    .ds-assistant-message-main-content { padding: 2px 0; }
    .ds-assistant-message-main-content .ds-markdown-paragraph { margin: 0 0 10px; }
    pre { background: #f5f6fa; padding: 12px 14px; border-radius: 10px; overflow-x: auto; }
    .composer-wrap { position: fixed; left: 220px; right: 0; bottom: 0; padding: 18px 28px 26px; background: linear-gradient(180deg, rgba(255,255,255,0), #fff 28%); }
    .composer { max-width: 780px; margin: 0 auto; border: 1px solid #dce2f0; border-radius: 20px; background: #fff; box-shadow: 0 8px 30px rgba(30, 50, 100, .06); padding: 14px 14px 10px; }
    textarea[name="user query"] { width: 100%; height: 54px; border: 0; outline: 0; resize: none; font: inherit; font-size: 16px; line-height: 1.5; color: #1f1f24; }
    .composer-actions { display: flex; align-items: center; justify-content: space-between; margin-top: 6px; }
    .toggles { display: flex; gap: 8px; }
    .ds-toggle-button { padding: 5px 11px; border: 1px solid #dfe4f2; border-radius: 14px; color: #52607a; font-size: 13px; cursor: pointer; user-select: none; }
    .ds-toggle-button.ds-toggle-button--selected { background: #eef2ff; border-color: #7b8cff; color: #3d51d9; font-weight: 600; }
    button.ds-button { border: 1px solid #dfe4f2; background: #fff; border-radius: 14px; padding: 5px 14px; font-size: 13px; cursor: pointer; }
    button.ds-button.is-stop { background: #eef2ff; border-color: #7b8cff; color: #3d51d9; }
    .ds-toast { position: fixed; top: 24px; left: 50%; transform: translateX(-50%); background: #20253a; color: #fff; padding: 9px 16px; border-radius: 10px; font-size: 14px; z-index: 10; }
  </style>
</head>
<body>
  <div class="layout">
    <aside class="side">
      <div class="logo">deepseek</div>
      <div class="new-chat">开启新对话</div>
      <div>今天</div>
    </aside>
    <main>
      <div class="messages" id="messages"></div>
      <div class="welcome" id="welcome">今天有什么可以帮到你？</div>
      <div class="sub" id="sub">我是 DeepSeek，可以帮你解答问题</div>
    </main>
  </div>
  <div class="composer-wrap">
    <div class="composer">
      <div class="mock-attachments" id="attachments"></div>
      <textarea name="user query" placeholder="给 DeepSeek 发送消息 "></textarea>
      <input type="file" id="uploadInput" multiple accept=".pdf,.docx,.png,.jpg,.jpeg,.webp,.gif" style="display:none">
      <div class="composer-actions">
        <div class="toggles">
          <div class="ds-toggle-button" role="button" tabindex="0" aria-pressed="false"><span>深度思考</span></div>
          <div class="ds-toggle-button" role="button" tabindex="0" aria-pressed="false"><span>联网搜索</span></div>
        </div>
        <button class="ds-button" id="sendButton" type="button" aria-label="发送消息">↑</button>
      </div>
    </div>
  </div>
  <script>
    (() => {
      const MODE = ${JSON.stringify(mode)};
      const FRAGMENTS = ${jsonForScript(fragments)};
      const messages = document.getElementById('messages');
      const welcome = document.getElementById('welcome');
      const sub = document.getElementById('sub');
      const textarea = document.querySelector('textarea[name="user query"]');
      const sendButton = document.getElementById('sendButton');
      const uploadInput = document.getElementById('uploadInput');
      const attachmentsEl = document.getElementById('attachments');
      const toggles = [...document.querySelectorAll('.ds-toggle-button')];
      if (MODE === 'thinking-default-on') {
        // 回归模式：模拟官网记住/默认开启“深度思考”，用户设置关闭时插件必须主动点掉它。
        toggles[0].setAttribute('aria-pressed', 'true');
        toggles[0].classList.add('ds-toggle-button--selected');
      }
      let composerText = '';
      let generating = false;
      let timers = [];
      let attachments = [];
      let uploading = false;

      function renderAttachments() {
        attachmentsEl.innerHTML = '';
        for (const att of attachments) {
          const chip = document.createElement('div');
          chip.className = 'mock-attachment';
          if (att.dataUrl) {
            const img = document.createElement('img');
            img.src = att.dataUrl;
            img.alt = att.name;
            chip.appendChild(img);
          }
          const name = document.createElement('span');
          name.textContent = att.name;
          chip.appendChild(name);
          if (!att.done) {
            const status = document.createElement('span');
            status.className = 'mock-status';
            status.textContent = '上传中...';
            chip.appendChild(status);
          }
          attachmentsEl.appendChild(chip);
        }
      }

      uploadInput.addEventListener('change', () => {
        const files = Array.from(uploadInput.files || []);
        uploadInput.value = '';
        if (!files.length) return;
        uploading = true;
        for (const file of files) {
          const item = { name: file.name, dataUrl: '', done: false };
          attachments.push(item);
          const reader = new FileReader();
          reader.onload = () => {
            item.dataUrl = String(reader.result || '');
          };
          reader.readAsDataURL(file);
        }
        renderAttachments();
        // 模拟官网的 上传中... -> 完成 过程；上传期间回车不会发送。
        setTimeout(() => {
          uploading = false;
          for (const att of attachments) att.done = true;
          renderAttachments();
        }, 420);
      });

      // 模拟受控组件：必须收到 input 事件才认为值发生变化。
      textarea.addEventListener('input', () => {
        composerText = textarea.value;
      });

      function clearTimers() {
        for (const t of timers) clearTimeout(t);
        timers = [];
      }
      function later(fn, ms) {
        const t = setTimeout(fn, ms);
        timers.push(t);
        return t;
      }
      function setStop(stop) {
        // no-stop 模式故意不暴露“停止生成”无障碍名称，用来测试静默兜底判定。
        if (MODE === 'no-stop' || MODE === 'quirky') {
          sendButton.classList.toggle('is-stop', stop);
          return;
        }
        sendButton.classList.toggle('is-stop', stop);
        sendButton.setAttribute('aria-label', stop ? '停止生成' : '发送消息');
      }
      function setGenerating(value) {
        generating = value;
        setStop(value);
      }
      for (const toggle of toggles) {
        const activate = () => {
          const next = toggle.getAttribute('aria-pressed') !== 'true';
          toggle.setAttribute('aria-pressed', String(next));
          toggle.classList.toggle('ds-toggle-button--selected', next);
        };
        toggle.addEventListener('click', activate);
        toggle.addEventListener('keydown', (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            activate();
          }
        });
      }

      function addAnswerShell() {
        const wrapper = document.createElement('div');
        wrapper.className = MODE === 'quirky' ? 'mock-assistant-quirky' : 'ds-message mock-assistant';
        wrapper.innerHTML = '<div class="ds-thought">已思考（用时 3 秒）<div class="ds-think-content"><div class="ds-markdown"><p>先整理条件，再选择合适的方法求解。</p></div></div></div><div class="ds-assistant-message-main-content ds-markdown"></div>';
        messages.appendChild(wrapper);
        return wrapper.querySelector('.ds-assistant-message-main-content');
      }

      function stopGeneration() {
        if (!generating) return;
        clearTimers();
        generating = false;
        setStop(false);
        const wrapper = messages.querySelector('.mock-assistant:last-child .ds-thought');
        if (wrapper) wrapper.insertAdjacentHTML('afterend', '<div class="ds-stopped-note" style="color:#8a93a6;font-size:12px">已停止生成</div>');
      }

      function finishGeneration() {
        clearTimers();
        generating = false;
        setStop(false);
        messages.dataset.finished = '1';
      }

      function submit() {
        if (generating || uploading) return;
        const text = composerText.trim();
        const sentAttachments = attachments.slice();
        if (!text && !sentAttachments.length) return;
        if (MODE === 'quirky') {
          // 回归模式：模拟“消息已经发出、页面已开始思考，但输入框 UI 没清空 / 消息外壳类名变了 /
          // 停止按钮没有无障碍名称”的官网变体；旧版确认逻辑会误报“题目没发出去”。
          textarea.value = text;
          composerText = text;
        } else {
          textarea.value = '';
          composerText = '';
        }
        welcome.style.display = 'none';
        sub.style.display = 'none';
        const user = document.createElement('div');
        user.className = MODE === 'quirky' ? 'mock-user-quirky' : 'ds-message mock-user';
        if (sentAttachments.length) {
          const filesBox = document.createElement('div');
          filesBox.className = 'mock-user-files';
          for (const att of sentAttachments) {
            if (!att.dataUrl) continue;
            const img = document.createElement('img');
            img.src = att.dataUrl;
            img.alt = att.name;
            filesBox.appendChild(img);
          }
          user.appendChild(filesBox);
        }
        const textBox = document.createElement('div');
        textBox.textContent = text;
        user.appendChild(textBox);
        messages.appendChild(user);
        messages.dataset.lastAttachments = String(sentAttachments.length);
        messages.dataset.lastAttachmentNames = sentAttachments.map((a) => a.name).join(',');
        attachments = [];
        renderAttachments();
        setGenerating(true);
        if (MODE === 'error') {
          later(() => {
            setGenerating(false);
            const toast = document.createElement('div');
            toast.className = 'ds-toast';
            toast.setAttribute('role', 'alert');
            toast.textContent = '服务器繁忙，请稍后再试';
            document.body.appendChild(toast);
          }, 500);
          return;
        }
        if (MODE === 'slow') {
          later(() => {
            const main = addAnswerShell();
            let i = 0;
            const appendNext = () => {
              if (i >= FRAGMENTS.length) return;
              main.insertAdjacentHTML('beforeend', FRAGMENTS[i]);
              i += 1;
              later(appendNext, 800);
            };
            appendNext();
          }, 800);
          return;
        }
        if (MODE === 'xss') {
          const nasty =
            '<p class="ds-markdown-paragraph">渲染安全测试 ' +
            '<img id="evil-img" src="x" onerror="window.__panelXss=1"> ' +
            '<a id="evil-link" href="javascript:window.__panelXss=2">坏链接</a> ' +
            '<span id="red-text" style="color:red">彩色文字</span> ' +
            '<span class="katex" id="safe-katex" style="height:1em;color:blue"><span class="katex-html">OK</span></span>' +
            '<scr' + 'ipt id="evil-script">window.__panelXss=3</scr' + 'ipt></p>';
          later(() => {
            const main = addAnswerShell();
            main.insertAdjacentHTML('beforeend', nasty);
            later(() => {
              if (generating) finishGeneration();
            }, 250);
          }, 200);
          return;
        }
        if (MODE === 'late-code') {
          // 回归模式：正文先说完、停止按钮先消失，DeepSeek 的代码卡片在稍后才把逐行代码补进 <pre>。
          // 旧版 1.6s 静默结束会只抓到空的/不完整的代码块。
          later(() => {
            if (!generating) return;
            const main = addAnswerShell();
            main.insertAdjacentHTML(
              'beforeend',
              '<p class="ds-markdown-paragraph">最终答案如下：</p>' +
                '<div class="md-code-block md-code-block-light">' +
                '<div class="md-code-block-banner-wrap"><div class="md-code-block-banner md-code-block-banner-lite">' +
                '<div class="mock-code-banner"><span class="md-code-block-infostring">c</span>' +
                '<span role="button" class="ds-button"><span>复制</span></span>' +
                '<span role="button" class="ds-button"><span>下载</span></span></div>' +
                '</div></div>' +
                '<pre id="latePre"></pre>' +
                '<svg width="12" height="12"><path d="M0 0h12v12z"></path></svg>' +
                '</div>' +
                '<p class="ds-markdown-paragraph">关键点说明：下面展示的代码才是完整答案。</p>'
            );
            later(() => {
              if (generating) finishGeneration();
            }, 500);
            // 用原生 setTimeout，故意不受 finishGeneration 的 clearTimers 影响。
            setTimeout(() => {
              const pre = document.getElementById('latePre');
              if (pre) {
                pre.innerHTML =
                  '<span><span class="token comment">// 图书馆借阅完整代码</span></span>\\n' +
                  '<span>#include &lt;stdio.h&gt;</span>\\n' +
                  '<span><span class="token keyword">int</span> main() {</span>\\n' +
                  '<span>    printf(<span class="token string">"图书借阅测试"</span>);</span>\\n' +
                  '<span>    <span class="token keyword">return</span> 0;</span>\\n' +
                  '<span>}</span>';
              }
              if (main.isConnected) {
                main.insertAdjacentHTML('beforeend', '<p class="ds-markdown-paragraph" id="late-code-done">代码已完整渲染。</p>');
              }
            }, 2600);
          }, 320);
          return;
        }
        if (MODE === 'delayed-stream') {
          // 回归模式：模拟“后台标签页暂停渲染”，发送后 9.5 秒内页面完全不产出思考/回答 DOM。
          // 旧逻辑下侧边栏会一直等待；0.4.1 的看门狗应临时激活 DeepSeek 标签页，完成后切回原标签页。
          later(() => {
            if (!generating) return;
            const main = addAnswerShell();
            main.insertAdjacentHTML('beforeend', FRAGMENTS.join(''));
            later(() => {
              if (generating) finishGeneration();
            }, 300);
          }, 9500);
          return;
        }
        // 正常模式：先出现思考态，再流式输出正文。
        later(() => {
          if (!generating) return;
          const main = addAnswerShell();
          let i = 0;
          const appendNext = () => {
            if (!generating) return;
            if (i >= FRAGMENTS.length) {
              later(() => {
                if (generating) finishGeneration();
              }, 250);
              return;
            }
            main.insertAdjacentHTML('beforeend', FRAGMENTS[i]);
            i += 1;
            if (i === 1) {
              // 让首段正文出现后再继续；正文停顿 300ms 也不应被误判为结束。
              later(appendNext, 300);
            } else {
              later(appendNext, 120);
            }
          };
          later(appendNext, 80);
        }, 320);
      }

      textarea.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
          event.preventDefault();
          submit();
        }
      });
      sendButton.addEventListener('click', () => {
        if (generating) stopGeneration();
        else submit();
      });
      window.__MOCK__ = {
        get generating() { return generating; },
        get uploading() { return uploading; },
        get attachments() { return attachments.length; },
        get composerText() { return composerText; },
      };
    })();
  </script>
</body>
</html>`;

  return html;
}

export function renderLoginPage() {
  return `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>DeepSeek - 探索未至之境</title></head>
<body>
  <main style="max-width:380px;margin:80px auto;font-family:'Microsoft YaHei',sans-serif">
    <h1 style="color:#4d6bfe">deepseek</h1>
    <input placeholder="请输入手机号" style="display:block;width:100%;padding:12px;margin:8px 0">
    <input placeholder="请输入验证码" style="display:block;width:100%;padding:12px;margin:8px 0">
    <button style="display:block;width:100%;padding:12px;margin:8px 0;background:#4d6bfe;color:#fff;border:0;border-radius:8px">登录</button>
    <p>密码登录　扫码登录</p>
    <p>注册登录即代表已阅读并同意我们的用户协议与隐私政策</p>
  </main>
</body>
</html>`;
}
