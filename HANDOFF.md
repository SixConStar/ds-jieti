# DS解题 · 上下文交接（版本二开发前）

> 新对话开场可直接说：  
> “继续开发 `C:\Users\Lyy15\Desktop\1` 里的「DS解题」。先读 `HANDOFF.md` 和 `README.md`。当前 0.4.2（DS解题品牌；已用 CDP 焦点模拟修后台标签页持续渲染，不再自动跳标签页），不要回退既有功能。版本二准备做：……（写你的需求）。”

## 1. 项目现状

- 产品名：**DS解题**；扩展显示名：**DS解题**（0.4.0 起由旧品牌更名而来，旧品牌全部清理）。
- 形态：Chromium Manifest V3 侧边栏扩展，适用于 Edge / Chrome（Side Panel API）。Edge 159 实测。
- 核心路线：**不走 API、不填 Key**。用浏览器里已登录的 DeepSeek 网页版（`chat.deepseek.com`）当后端，浏览器自动化完成提问并流式回传；网页版免费额度、排队、风控由 DeepSeek 官方决定。
- 当前版本：**0.4.2**（DS解题品牌 + 后台标签页 CDP 焦点模拟持续渲染、不切标签页；含 0.3.1/0.3.2/0.3.3/0.4.0 全部修复）。
- 工作目录：`C:\Users\Lyy15\Desktop\1`
- 源码目录：`extension/`
- 当前安装包：`dist/ds-jieti-0.4.2.zip`
- 当前解压好的加载目录：`dist/ds-jieti-0.4.0/`（目录名保留以兼容 Edge 已加载路径，内容已原地同步为 0.4.2）；Edge 扩展卡片版本应为 0.4.2。
- 旧的 0.3.x 目录/zip 已清理（若个别旧 zip 仍被进程占用，可稍后手动删除，不影响新版本）。

## 2. 用户偏好与硬约束（务必保持）

- **不要广告/会员/推广**：VIP 横幅、公告卡、收起公告、B站下载助手、原插件品牌等全部删除，不要加回来。
- **独立品牌 DS解题**：蓝紫渐变圆角方块 + 白色 `DS` 字母 + 橙色星芒 Logo；口号“有题，就问 DS”；旧品牌名、阶梯 Logo、旧文案不再使用。
- **截图框选是最重要功能**，工具栏最左「截图」做成淡紫主按钮。
- **深度思考开关必须双向对齐**：插件设为“关闭”时，必须主动把官网开启的开关点掉（0.3.3 修复）；设为“开启”时确保打开。
- **代码块必须完整显示**：DeepSeek 代码块异步渲染，收尾要等；把 `.md-code-block` 转成干净 `.code-card`（0.3.2 修复）。
- **发送确认不要误报**：DeepSeek 页面还在思考时，不能先报“题目没发出去”（0.3.1 修复）。
- 用户是中文用户，UI、说明、错误提示都用简体中文。
- 没有明确要求时不要 git commit/push。

## 3. 目录与关键文件

```text
extension/
  manifest.json                 MV3；权限 sidePanel, storage, tabs, scripting, debugger；
                                host_permissions: https://chat.deepseek.com/* + <all_urls>（截图选区所需）
  icons/icon{16,32,48,128}.png  DS 字母星芒图标
  src/
    background.js               后台标签页管理、消息桥、截图会话管理
    content/deepseek.js         仅注入 chat.deepseek.com：DOM 自动化 + 图片上传 + 回答采集
    content/page-visibility.js  仅 chat.deepseek.com、MAIN world、document_start：可见性 shim + rAF/rIC 回退
    content/selection.js        点截图时按需注入当前标签页的 closed Shadow DOM 框选遮罩
    sidepanel.html              无广告 UI
    sidepanel.css               样式
    sidepanel.js                状态机、HTML 清洗、代码块改写、KaTeX、裁剪、历史、设置
    vendor/katex/               KaTeX 0.16.22 CSS/字体
tests/
  e2e.mjs                       主流程 54 项检查
  e2e-screenshot.mjs            截图/本地图片专项 21 项检查
  mock-page.mjs                 本地 mock DeepSeek 页（见下）
  real-login-check.mjs          生产扩展 + 真实官网登录跳转检查（仅未登录路径）
  check-extension-load.mjs      加载扩展、检查 sidePanel 配置
  make-icons.py / make-docs.py  图标与文档截图生成
  test-code-render.mjs          用真实公开分享页 HTML 校验 sanitize+渲染
  share-code.html               真实分享页 DOM 样本
  screenshots/                  测试截图、results.json、results-screenshot.json、日志
docs/                           对比图与精选截图
scripts/package.ps1             打包
reference/                      调研资料（原截图、DeepSeek 前端 bundle 片段等）
README.md                       详细用户文档/修复记录
HANDOFF.md                      本文件
```

## 4. 架构与数据流

### 文字问答

`sidepanel` → `background.bridge.ask {jobId,text,options:{thinking},image?}` → 专用后台 DeepSeek 标签页（每次新问题重载首页开新对话）→ `content/deepseek.js` 的 `ds.ask` → 操作页面 DOM → 通过 `ds.event` 回传 `status/snapshot/done/stopped/error/login_required` → `background` 包成 `ui.event` 转发给侧边栏。

### 截图

1. 侧边栏点「截图」：`chrome.tabs.query({active:true,currentWindow:true})` 取题目网页标签页，发 `capture.start{tabId}` 给 background。
2. background 校验 `tab.active` 且 URL 是 `http/https/file`，`chrome.scripting.executeScript` 注入 `selection.js`，发 `selection.start{sessionId}`。
3. `selection.js` 在 closed Shadow DOM 画全屏遮罩（`rgba(15,17,34,.30)` 变暗、提示“拖动框选题目区域 · Esc 取消”、实时 `宽 × 高` 标签）；拖动时四边 `box-shadow` 留亮选区。Esc/右键取消；<6px 误拖保持遮罩重试。
4. 松手：**先移除遮罩**，`selection.result{rect,viewport}` 回传；background 等 90ms 再 `chrome.tabs.captureVisibleTab(windowId,{format:'png'})`；校验目标 tab 仍 active；发 `capture.event{captured,dataUrl,rect,viewport}`。
5. 侧边栏 `cropCapturedScreenshot`：`scaleX = img.naturalWidth/viewport.w`、`scaleY = img.naturalHeight/viewport.h`；裁出 PNG，最长边 ≤2000；带输入框已有文字或默认提示词「请解答图片中的题目，给出清晰的解题步骤和最终答案。」自动提问。用户气泡显示缩略图。
6. 文件进入 `bridge.ask.image`；`deepseek.js` 的 `attachImageAndWait`：找 composer 子树里的 `input[type=file][multiple]`（multiple+accept 等打分）、`DataTransfer` 塞 `File`、派发 `input/change`；等待上传状态结束；再填文字/回车。
7. 回形针本地图片走同一上传路径（`normalizeImageDataUrl` 缩放，PNG/JPG/WebP，≤12MB）。

## 5. DeepSeek 真实 DOM 现状（2026-12，bundle commit 4ca55477 / appVersion 2.10.2）

这些是对齐线上前端 bundle 与公开分享页得到的；改版时优先改 `content/deepseek.js`：

- 输入框：`textarea[name="user query"]`（兜底 placeholder / `[contenteditable=true][role=textbox]`）。设置文字用原生 `HTMLTextAreaElement.prototype.value` setter + `input` 事件；提交用合成 Enter keydown；兜底点输入区右下角按钮。
- 深度思考：`div.ds-toggle-button[aria-pressed="true|false"]`，选中还有 class `ds-toggle-button--selected`，文字“深度思考”。**官网会记住上次状态**；`ensureThinkingEnabled(shouldEnable)` 现在开/关都主动对齐并复查（0.3.3）。
- 消息：`.ds-message`；助手正文 `.ds-assistant-message-main-content`；思考区 `.ds-think-content`。
- 回答采集：`extractAssistant()` 取最后一个可见 `.ds-assistant-message-main-content`，发送其 `innerHTML`/`innerText`。若 `.ds-message` 类名变了也能靠主内容节点工作。
- 停止信号：`findStopButton()` 根据 aria-label/title/data-testid/文本找“停止生成/停止回答/Stop”；真实页面可能没有无障碍名，不能依赖它。
- 发送确认 `acknowledgeSent`: 必须重新 `findComposer()`（旧引用在 React 重渲染后可能是脱管节点）；判据包括输入框清空、`.ds-message` 数增加、findStopButton、思考/正文节点出现、提示词出现在页面可见文本（取前 24 个去空白字符）、正文有“正在深度思考/思考中/停止生成”等。
- 上传入口：输入框所在 composer 子树内隐藏 `input[type=file][multiple]`，accept 含 `.png/.jpg/...`；React handler 读取 files 后会清空 `input.value`，所以不要依赖 `input.files.length`。上传状态可见文案：“上传中... / 解析中... / 文件解析中... / Uploading... / Parsing...”；错误文案：“上传失败 / 未提取到文字 / 可能违反使用规范 / 文件大小超过限制...”等。官方按钮 tooltip 明确写“上传附件（仅识别文字）”，所以截图是 OCR/文字提取路线，纯图形题可能受限，错误会显示为 `UPLOAD_FAILED` 卡片。composer 动作按钮在附件处理中可能禁用。
- 完成后等待：`tick()` 轮询 180ms + MutationObserver（隐藏标签页超过 5 分钟 setInterval 会被节流，DOM 变化仍驱动采集）。`lastChangeAt` 随 `snap.html` 变化刷新。静默阈值：
  - 有停止信号：普通 2.6s；检测到 `<pre>`/代码块 4.8s。
  - 无停止信号：普通 4.5s；有代码块 6.2s。
  - 收尾前再 `extractAssistant()` 取最新 DOM。 
- **代码块**：真实结构 `.md-code-block` > `.md-code-block-banner-wrap` > `.md-code-block-banner`（语言标签 + `role=button.ds-button` 复制/下载 + 装饰 SVG）+ `<pre>`。`<pre>` 里是逐行 `<span>` + 换行文本节点 + 内层 `span.token.*`，且由高亮调度器在主文本停止后**异步补全**（纯 React fallback 的 pre 可能一开始为空/只有首行）。`sidepanel.js` 的 `sanitizeAnswerHtml` 现在会把 `.md-code-block` 改写成：
  `div.code-card > div.code-head > span.code-lang（语言标签） + pre > code（保留 token span innerHTML）`，丢弃官方按钮/SVG 外壳；CSS 有 `.code-card/.code-head/.code-lang/.token.*` 配色。不要改回直接塞官方外壳。
- 后台标签页持续渲染（0.4.2，取代 0.4.1 的切标签页看门狗）：
  - `page-visibility.js` 在 document_start 覆盖 MAIN world 的 `Document.prototype.hidden/visibilityState`（页面自认为 visible），并在标签页真实隐藏时给 `requestAnimationFrame` / `requestIdleCallback` 安装 setTimeout 回退；真实可见性保存在 `__DS_VISIBILITY_SHIM__.reallyHidden()`。页面可见时仍走原生 rAF。
  - `background.js` 在每轮 `runAsk` 发送前调用 `ensureBackgroundRender(tab.id)`：`chrome.debugger.attach({tabId}, '1.3')` → `Page.setWebLifecycleState {state:'active'}` → `Emulation.setFocusEmulationEnabled {enabled:true}`。浏览器继续为这个非 active 的后台标签页调度渲染/rAF/定时器，但 `chrome.tabs` 的 active 标签页完全不变；用户界面不会被切走。`debuggedTabs` 记录本扩展附加的 tab，`chrome.debugger.onDetach` 与 `tabs.onRemoved` 清理。
  - 回答 done/error/stopped 时 `clearActiveJob` → `releaseBackgroundRender(tabId)`：先发 `Emulation.setFocusEmulationEnabled {enabled:false}` 再 `chrome.debugger.detach`。若 attach 被 DevTools/其他调试器占用，`ensureBackgroundRender` 返回 false 并继续用 shim；不自动切标签页。
  - 权限新增 `"debugger"`；调试提示条只出现在隐藏 worker 标签页，用户当前页面不受影响；首次更新需在 Edge 重新加载扩展并接受新增权限。
  - 回归：`tests/mock-page.mjs` 的 `delayed-stream` 模式发送后前 9.5 秒不产出思考/回答 DOM；E2E 验证 shim 注入、`chrome.debugger.getTargets()` 中 worker URL 的 target.attached=true 且 worker tab.active=false、用户原 active tab 全程不变、回答完成、完成后调试器分离。主流程 59/59。
- 常见错误文案列表见 `content/deepseek.js` 的 `KNOWN_ERRORS` / `UPLOAD_ERROR_PHRASES`。

## 6. 侧边栏 UI / JS 要点

- 无广告空状态：DS 字母 Logo、“有题，就问 DS”、功能标签、`无需 API Key · 使用浏览器里的 DeepSeek 登录态`；有消息时 `#emptyState` 隐藏。
- 工具栏：`#screenshotBtn`（`is-primary`，文案“截图”/capturing 时“框选中…”）→ `#thinkingToolBtn`（胶囊，显示 `#thinkingState` 已开启/已关闭）→ `#newChatBtn`（清本地记录并回空状态）→ 右侧 `#helpToolBtn`；另有 `#attachBtn` + 隐藏 `#imagePicker`。
- 顶栏：品牌 + “网页版”标签、`#feedbackBtn` 使用说明、`#settingsBtn`、分隔线、`#showWebBtn`；设置与帮助弹窗；没有旧广告节点。
- 会话项：`state.conversation`：
  - 用户：`{id,role:'user',text,image?,imageName?,createdAt}`
  - 助手：`{id,role:'assistant',status:'streaming|done|stopped|error|login_required',question,questionImage,html,text,hasThinking,thinkingSummary,stage,stageText,error,loginMessage}`
- 发送：`startQuestion({text,image})` → `startBridge(text, assistantItem, image)`；`bridge.ask` 带 image dataUrl/name；`retryAssistant` 用 `questionImage`。
- 捕获状态：`state.capturing/captureSessionId/captureTimer`；`resetCaptureUi` 清 state；`handleCaptureEvent` 处理 captured/error/cancelled；Escape 取消由 selection.js 发 `selection.result action:cancelled`。
- 截图错误码：`UPLOAD_FAILED`（含“未提取到文字”/“上传失败”等）、`UPLOAD_UNAVAILABLE`、`UPLOAD_TIMEOUT`、`BAD_IMAGE`、`SEND_FAILED`、`INPUT_FAILED`、`UI_CHANGED`、`NO_RESPONSE`、`LOAD_TIMEOUT`、`TAB_CLOSED`、`RUNTIME_ERROR`、`BRIDGE_ERROR` 等；`titleByCode` 在 `handleBridgeEvent`。
- HTML 清洗：白名单外标签移除（script/style/iframe/form/button/textarea 等；checkbox 保留）；事件属性/危险 URL/非 KaTeX style 清理；仅 `.katex` 子树（及 MathML 标签）保留安全内联 style；链接 target=_blank+noopener，图片只允许 http(s)/data:image(png,jpg,gif,webp,avif) base64。
- 复制答案：`plainTextFromItem` + `navigator.clipboard.writeText` 兜底 execCommand；卡片底部有“复制答案”“查看网页”与“已思考（用时 x 秒）”chip。
- 历史：`chrome.storage.local` keys `dsWebHistoryV1`、`dsWebSettingsV1`；最多 12 条；用户图片 ≤700000 字符才随历史保存；新对话清空。
- 设置：`thinking` bool 持久化；每次发请求 options.thinking = state.settings.thinking !== false；设置/工具栏开关同步。

## 7. Background 要点

- 顶部常量：`DS_ROOT = 'https://chat.deepseek.com/'`、`TAB_KEY`、`CONTENT_FILE`、`SELECTION_FILE`。**测试会字符串替换 `DS_ROOT` 和 hostname 判断**，重构时保留这两处或同步改测试。
- `ensureWorkerTab`：用 `chrome.storage.session.workerTabId` 记住专用后台标签页，`chrome.tabs.create({active:false})`，`autoDiscardable:false`；`getSavedWorkerTab` 只接受 hostname 为 DeepSeek 的 tab（测试 copy 改 127.0.0.1:8787/8788）。
- 每个问题 `navigateToNewChat` → `tabs.update(url:DS_ROOT)` → `waitForFreshDocument` 通过 content `ds.ping` 的 `bootId` 确认是新文档、`ready` 且 tab complete；若路径为 `/sign_in` 等返回 loginRequired。
- `activeJob` 记录 `{jobId,text,image,options,tabId,cancelled}`；`runAsk` 在取消点走 `finishCancelled`（发 stopped，清 activeJob）。
- `ds.event` 来自 content 会转发 `ui.event`；`done/stopped/error` 清 activeJob；后台 SW 重启后仍会转发 content 的后续事件，但 `activeJob` 丢失，`bridge.stop` 此时只回 idle；侧边栏有 3.2s 停止兜底。
- 截图消息：`capture.start` → `startCapture`；`selection.result` → `handleSelectionResult`；`capture.event` 回传；`tabs.onRemoved`/`tabs.onUpdated(status loading)` 自动取消截图并告知面板；`selection.js` 侧 180s 超时自动取消；侧边栏另有 185s 本地兜底重置。
- `configureSidePanel`: `chrome.sidePanel.setPanelBehavior({openPanelOnActionClick:true})` + setOptions path；manifest `side_panel.default_path`。
- `<all_urls>` 主机权限是为了截图遮罩和 `captureVisibleTab`；content script 只声明匹配 `chat.deepseek.com`，`selection.js` 是点截图时按需注入。

## 8. 已修复的问题与回归测试（都别回退）

| 版本 | 问题 | 修复/回归 |
|---|---|---|
| 0.3.1 | 官网页还在思考，侧边栏约 15s 后误报 SEND_FAILED | 重新取输入框、增加提示词出现/思考区/阶段文案证据、上传后检查动作按钮是否禁用、只在文本仍在且无迹象时点发送、收尾更宽容。E2E `quirky` 模式 |
| 0.3.2 | 代码块只显示 `#include`/半截，复制下载图标堆叠 | 代码静默阈值延长（带停止信号 4.8s / 无 6.2s；普通 2.6/4.5）；收尾前重新提取；`.md-code-block`→`.code-card`。E2E `late-code` 模式；`tests/test-code-render.mjs` 真实分享页校验（3 个代码块、正文约 7073 字符） |
| 0.3.3 | 插件关闭深度思考，官网仍开启 | `ensureThinkingEnabled(shouldEnable)` 改为双向主动对齐，读 `aria-pressed` + `--selected`，点击后等待复查；不再只在开启时处理。E2E `thinking-default-on` 模式 |
| 0.4.0 | 用户要求更名为 DS解题，UI/文件名全部改 | 新品牌 DS解题、新 DS 星芒 Logo、空状态“有题，就问 DS”；package/release 改 `ds-jieti`，zip `ds-jieti-0.4.0.zip`，安装目录 `dist/ds-jieti-0.4.0/`；selection id 改 `ds-selection-host`，截图文件名前缀 `ds-*.png`；测试与文档同步。功能逻辑不变 |
| 0.4.2 | 后台标签页不渲染时 0.4.1 看门狗会直接切到 DeepSeek 网页，把用户正在看的页面替换掉 | 移除自动切标签页/看门狗；`ensureBackgroundRender` 用 chrome.debugger + `Page.setWebLifecycleState active` + `Emulation.setFocusEmulationEnabled` 让后台标签页持续渲染，结束时 detach；保留 MAIN-world shim。E2E `delayed-stream`，主流程 59/59、截图 21/21，共 80 项 |

主流程测试 59/59、截图专项 21/21，共 80/80。

## 9. 测试系统（版本二修改后必须同步维护）

- `npm test` = `node tests/e2e.mjs && node tests/e2e-screenshot.mjs`。
- `npm run test:core` 只跑主流程；`npm run test:screenshot` 只跑截图；`npm run test:real-login` 跑未登录真实官网跳转检查；`npm run package` 打 zip。
- 环境：Node 20+、已安装 Edge（默认 `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`，可 `EDGE_PATH` 覆盖）。`playwright-core` + `katex` 在 devDependencies/dependencies（见 package.json）。
- Playwright 的 `context.route` 拦不到扩展后台 `chrome.tabs.create` 的主文档请求，所以两个 E2E 都临时复制扩展到 `.pw-test-extension*`，只替换 `background.js` 的 `DS_ROOT` 为本地 mock `http://127.0.0.1:8787/`（主流程）/`8788/`（截图），把本地地址加入 manifest 权限；其余代码一致。E2E 结束清理临时目录（若调试中断可手动删 `.pw-*`）。
- `tests/mock-page.mjs` 模式：`normal`、`login`、`error`、`slow`、`xss`、`quirky`（不 `.ds-message`、不清输入框、无停止无障碍名）、`late-code`（2.6s 后补代码行）、`thinking-default-on`（默认开启深度思考）、`delayed-stream`（9.5s 后才产出思考/回答 DOM，用于后台渲染回归）。mock 文件输入在 `.composer` 内 `#uploadInput[multiple]`，change 后显示“上传中...”420ms，提交用户消息带 `.mock-user-files img` 并记录 `#messages.dataset.lastAttachments/lastAttachmentNames`。
- 截图 E2E：在真实 Edge 中打开普通题目页（active tab）+ 侧边栏扩展页（inactive tab，模拟 side panel 关系）。`chrome.tabs.captureVisibleTab` 真实执行；选蓝卡区域 330×240 → 裁后图片 330×240，取像素 RGB(37,99,235) 与页面一致（验证遮罩没有进图、坐标对齐）；worker mock 收到 `ds-*.png`/`sample-local-question.png` 文件。Escape 取消/微小拖动测试都在内。
- 真实官网检查只覆盖未登录跳 `/sign_in` 并显示登录卡片；**真实 DeepSeek 登录账号下的端到端行为没有自动化实测**（用户已经在实际使用并反馈了五轮 bug，均已按真实 DOM/浏览器行为原因修复）。版本二若改 DeepSeek 交互，务必保持上述防御逻辑，并优先让用户实测验证。
- 如果新增自动化：每次测试启动独立 profile，结束后清理 `.pw-profile-*`；不要拿用户真实 Edge profile。

## 10. 常见坑 / 修改注意

- 不要抢占用户其他标签页：worker tab 只由 `storage.session.workerTabId` 记录，截图捕获用 panel 当前 active tab；`showWorkerTab` 仅用户点击时激活。
- 旧历史回答不会重新渲染：`chrome.storage.local` 里存的是当时抓到的 HTML；修复代码块/样式后，旧记录仍是旧 HTML，必须让用户点“新对话”重新问（或重载时重新清洗也只是旧数据）。UI 上的“重置连接”只关闭 worker tab，不清历史。
- 用户更新步骤（0.4.0 改名后路径变了）：在 `edge://extensions/` **移除旧的 0.3.x 卡片** → “加载解压缩的扩展”选择新目录 `dist/ds-jieti-0.4.0/` → 固定「DS解题」图标 → 点开侧边栏。之后更新若目录不变，重载卡片即可；旧 worker 页面还跑旧脚本，可关掉或“重置连接”。
- 真实页面可能继续小改：上传按钮/状态文案、思考 toggle 类名、停止按钮名、代码块异步渲染仍是最脆的 4 处；改选择器后必须让 E2E 覆盖并让用户实测。
- `selection.js` 在 injected isolated world 里只保留一个 `active` 遮罩；closed shadow；`window.addEventListener('keydown'/'wheel'/'contextmenu', capture)`；选取发送消息后先 remove host 再发消息；background 等 90ms 捕获。不要让 page CSS 影响遮罩（host 全用 inline !important）。
- 上传时提醒：DeepSeek 官网当前上传 tooltip 是“上传附件（仅识别文字）”，纯图形/几何图/复杂公式可能 OCR 不佳或返回“未提取到文字”；若版本二要做“真视觉”，可考虑千问网页多模态或 API 视觉兜底（但用户此前偏好不花钱/不 API）。
- 代码高亮：`sanitizeAnswerHtml` 只对 `.katex` 子树保留 style；新增代码卡片不要依赖官方 style；token 颜色在 sidepanel.css `.token.*`。
- 任何版本升级同步：`extension/manifest.json` version、`src/content/deepseek.js` VERSION、`package.json` version、`package-lock.json` 顶层/根包 version、`scripts/package.ps1` 默认输出名、README 版本/测试数/包名、docs 截图。打包后可把新包解压或同步到用户安装目录。
- 不要删 `tests/share-code.html` 与 `reference/deepseek-web/share-code-info.json`：`tests/test-code-render.mjs` 依赖它们。
- 代码块 `.md-code-block` 的 `CodeInfoRow` 在真实线上用 hash 类名，但语言文本是 banner 内第一个非按钮 span；transform 已这样取。Mermaid 无 `<pre>` 时跳过转换。
- 历史/设置键名和消息协议要兼容；版本二加 provider 时建议保留 `bridge.ask/ui.event/capture.event` 协议，把 provider 选择放进 options 或 bridge 层，别把现有 DeepSeek 路径改坏。

## 11. 版本二可考虑的方向（尚未决定，新对话里先问用户）

1. **接入千问网页版**（用户最早提过想用千问网页版省钱）：新增 `content/qianwen.js` web 适配器/Provider 接口、侧边栏切换或自动选路；要处理通义千问 DOM、登录页、上传入口/视觉能力、停止按钮、消息节点；注意国内/国际域名和登录态。截图是核心，千问网页若支持多模态识图可能比 DeepSeek 网页“仅识别文字”的截图效果更好。
2. **截图体验增强**：截图后先预览/确认再发送（现在是松手即自动发送）；可选放大镜/像素级调整；滚动长截图；PDF 阅读器/内置页面兼容；截图后把默认提示词显示出来可编辑再发。
3. **API 兜底（可选）**：DeepSeek 当前（2026-12 官方文档）模型 `deepseek-flash` 支持视觉（图片 URL/base64）、`deepseek-v4-pro` 不支持视觉；用户一直想零成本，API 只作失败兜底或难题升级时需重新确认。不要把 key 打进客户端，走 relay。
4. **多轮追问/上下文**：当前每题重载新对话；版本二可保留同一 DeepSeek 会话继续追问、导出、多题识图分栏/错题本等。
5. **更稳的网页版适配**：把四个脆点（输入框/深度思考/上传/停止+代码块）抽出 provider 适配器；加“诊断/页内自检”按钮；对网页版改版更耐摔。
6. **发布/打包**：如果对外分发，换成自己的非官方说明、遵守站点条款、不要把 `<all_urls>` 和登录态用于未授权用途；个人自用保持现状即可。

## 12. 当前可直接复现的验证命令

```powershell
cd C:\Users\Lyy15\Desktop\1
npm test                    # 54 + 21 = 75 项；约 1~2 分钟
npm run test:core           # 54 项主流程
npm run test:screenshot     # 21 项截图/本地图片
npm run test:real-login     # 真实官网未登录跳转（联网，约 10s）
npm run package             # dist/ds-jieti-0.4.2.zip
node tests/test-code-render.mjs   # 真实分享页 HTML 的代码块清洗/渲染校验（写日志到 stdout）
```

关键交付物：`extension/`、`dist/ds-jieti-0.4.2.zip`、`dist/ds-jieti-0.4.0/`（内容 0.4.2）、`README.md`、`docs/ui-comparison.png`、`docs/screenshots/`（含 15-late-code.png、21-selection-overlay.png、23-screenshot-answer.png 等）。

最后更新：2026-12-19，版本 0.4.2（DS解题 + 后台 CDP 焦点模拟持续渲染，不切标签页）。
