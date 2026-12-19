# DS解题 · DeepSeek 网页版
大学搜题酱的ai太蠢了，我们做那种既不是题库又难的题的时候 用大学搜题酱会感到乏力 不得不切换到千问或者deepseek网页来问问题
而这个是一个浏览器插件，用deepseek网页端直接解答你的难题
无广告的 Edge / Chrome 侧边栏解题助手，**截图框选提问是核心功能**。  
点击「截图」后直接在当前网页上拖动框选题目区域，松手就会裁剪、上传到官方 [chat.deepseek.com](https://chat.deepseek.com/)、开启深度思考，再把回答流式接回侧边栏。也支持直接输入文字、或用回形针选择本地图片。


- **不调用 API**：没有 API Key，没有按 token 计费。



![DS解题 · 截图提问效果](docs/screenshots/23-screenshot-answer.png)

截图选区：[在网页上拖动框选](docs/screenshots/22-selection-dragging.png) · 空状态：[01-empty.png](docs/screenshots/01-empty.png) · 登录提示：[05-login-required.png](docs/screenshots/05-login-required.png) · 使用说明：[13-help.png](docs/screenshots/13-help.png)

---

## 一、截图功能怎么用

1. 侧边栏保持打开，切到题目所在的网页（文字题、在线试卷、网课页面、PDF 在浏览器里显示的画面都可以尝试）。
2. 点底部工具栏最左边的 **「截图」**（带剪刀图标的淡紫胶囊）。
3. 当前网页会蒙上一层半透明遮罩，并提示“拖动框选题目区域 · Esc 取消”。
4. 鼠标按住拖出一个矩形，框住题干/选项/公式区域；拖动时实时显示选区尺寸，松手即完成。
5. 松手后遮罩自动消失，扩展按你框选的坐标：
   - `chrome.tabs.captureVisibleTab` 截当前可见标签页；
   - 按选区裁剪为 PNG（保持选区比例，最长边最多压到 2000px）；
   - 通过 DeepSeek 网页版自带的隐藏 `input[type=file]` 上传截图，等待页面的“上传中...”/“解析中...”状态结束；
   - 自动发送。默认提示词是「请解答图片中的题目，给出清晰的解题步骤和最终答案。」；如果你在点截图前已经在输入框里写了要求（例如「只给思路」），会用你的文字作为提示词。
6. 侧边栏用户气泡显示截图缩略图 + 提示词，DeepSeek 回答按原方式流式展示、支持 Markdown/KaTeX/复制/查看网页。

操作细节与边界：

- **按 `Esc`、点右键或点选区外取消**：遮罩消失，侧边栏恢复空闲，不会发送任何内容。
- **拖动距离太小（< 6×6 像素）不会误发**：遮罩保留，提示“选区太小，请重新拖动框选”。
- **选区等待 180 秒自动取消**：防止忘记关闭遮罩；后台标签页切换/关闭也会自动取消并提示。
- **只截当前标签页的可见区域**：不会截到浏览器地址栏、侧边栏本身、桌面或其他软件窗口；网页滚动到屏幕外的部分不在本次截选区里。
- **当前页是内置页面**（`edge://`、`chrome://`、扩展页、空白页）时，会提示切换到题目网页。内置 PDF 阅读器或受保护页面可能拒绝注入遮罩，会给出明确提示；把题目放在普通网页/图片里更稳妥。
- **DeepSeek 网页版上传入口的官方说明是“上传附件（仅识别文字）”**：它侧重从图片里提取文字后再回答。截图清晰、仅保留题干区域通常效果最好；纯图形题、几何图或公式识别不佳时，页面可能提示“未提取到文字”，扩展会把这类错误显示出来。此时可以在输入框补一句文字描述，或改用文字提问。
- 截图尺寸按“截图实际像素 ÷ 页面视口 CSS 像素”换算，能兼容 Windows 缩放（125%/150% 等）和浏览器缩放；E2E 在 1× DPR 下验证了像素对齐（裁剪后的目标蓝色 RGB 与页面原色一致，说明遮罩没有进入截图）。

### 0.3.1 修复：网页还在思考时误报“题目没有成功发出去”

0.3.0 在部分真实 DeepSeek 页面布局下，消息其实已经发出并且页面正在思考，但发送确认只看了旧输入框引用、`.ds-message` 数量或“停止生成”无障碍名称，信号没对上就会约 15 秒后误报 `SEND_FAILED`。0.3.1 的修复：

- 确认已发送时**重新查找当前输入框**，不再依赖可能已被 React 替换的旧 textarea 引用；
- 增加通用证据：提示词已出现在页面用户消息正文里、`.ds-think-content` 出现、正文出现“正在深度思考/思考中/停止生成”等生成阶段文案；
- 图片任务在按回车前，如果输入区右下角动作按钮仍处于禁用态，会继续等待上传/解析完成；
- 只有“题目还留在输入框里且页面没有任何已发送/思考迹象”时才点发送按钮，避免把已经在生成的页面误点成“停止生成”；
- 即使 DeepSeek 官方改版了消息外壳类名，也能进入正常监听并接回回答。

对应的回归用例已加入 `tests/e2e.mjs`（quirky 模式：输入框 UI 不清空、没有 `.ds-message` 外壳、没有停止按钮无障碍名，但消息已发出并正在思考）。

### 0.3.2 修复：代码块里的关键答案显示不全

0.3.1 在真实 DeepSeek 回答遇到长代码块时，侧边栏只显示代码语言 `c`、堆叠的“复制/下载”图标和半截 `#include`，真正关键的完整代码不见了。原因有两层：

- DeepSeek 的代码块不是普通 `<pre><code>`，而是 `.md-code-block` 外壳（自带复制/下载按钮、装饰 SVG），实际代码行由高亮渲染器在正文停止后**异步**补进 `<pre>`。旧版在 1.6 秒静默后就收尾，常在高亮补全前截到空/半截代码。
- 我们直接带入官方外壳，但侧边栏里没有对应的 CSS/事件处理，按钮和图标就堆在一起，把真正的代码挤没了。

0.3.2 的修复：

- 回答里出现代码块时延长静默窗口（检测到停止信号时 4.8s；未检测到停止信号时 6.2s），并在收尾前再读一次页面 DOM，等到代码行异步渲染完成；非代码回答的收尾窗口也放宽到 2.6s，减少网页异步渲染造成的截断。
- 清洗回答时把官方 `.md-code-block` 改写成自己的 `.code-card`：只保留语言标签和完整代码（保留逐行高亮 token span），丢掉官方复制/下载按钮、装饰 SVG 等杂物，并补上代码卡片和 token 配色样式。
- 用真实公开分享页的完整回答（3 个代码块、约 7000 字）跑了清洗+渲染校验：清洗后正文 7073 字符，3 个代码块全部变成 `.code-card` 且代码逐行完整；mock 的 `late-code` 回归用例模拟“停止按钮先消失、2.6 秒后代码才补进 `<pre>`”，确认侧边栏能等到完整代码再收尾。代码卡片在侧边栏里的实际效果见 [15-late-code.png](docs/screenshots/15-late-code.png)。

### 0.4.2 修复：后台继续渲染，且不再自动跳转标签页

0.4.1 的 8 秒看门狗会把 DeepSeek 后台标签页切到前台，虽然答案能出来，但会把你正在看的页面/答题界面替换掉，体验不好。0.4.2 移除自动切换标签页逻辑，改用 Chrome 调试协议的焦点模拟让后台标签页继续渲染：

- **CDP 后台焦点模拟**：`background.js` 在发送前通过 `chrome.debugger.attach` 附加到专用 DeepSeek 标签页，发送 `Page.setWebLifecycleState {state:"active"}` 与 `Emulation.setFocusEmulationEnabled {enabled:true}`。浏览器会继续为该后台标签页调度渲染、rAF 和定时器，但 `tab.active` 始终是 `false`，用户的当前标签页/侧边栏界面不会变化。回答完成、出错或停止后自动 `detach` 并关闭焦点模拟。
- **保留可见性 shim**：`src/content/page-visibility.js`（MAIN world、document_start）继续让页面认为自己可见，并在真实隐藏时为 rAF/rIC 提供定时器回退，作为双保险。
- 新增 `debugger` 权限；调试提示条只出现在隐藏的 DeepSeek 工作标签页上，用户当前页面不受影响。首次安装/更新后 Edge 可能提示扩展新增调试权限，点接受/重新加载即可。
- 回归用例 `delayed-stream`：发送后前 9.5 秒页面不更新 DOM，验证 `chrome.debugger` 已附加到非 active 的 worker 标签页、用户当前 active 标签页全程不变、shim 存在、回答正常完成、完成后调试器已分离。主流程 59/59、截图 21/21。

### 0.4.0：品牌更名为 DS解题

- 产品名、扩展名、侧边栏标题、空状态文案、设置/帮助说明、扩展图标全部从旧品牌改为 **DS解题**：新 Logo 为蓝紫渐变圆角方块 + 白色 `DS` 字母 + 橙色星芒，首页标题改为“有题，就问 DS”。
- 工程里的旧名字同步清理：包名 `ds-jieti`、安装包 `dist/ds-jieti-0.4.0.zip`、截图选区遮罩 id `ds-selection-host`、截图生成的文件名前缀 `ds-*.png`、默认图片名 `ds-question.png` 等；不再使用旧名称与阶梯 Logo。
- 本版本不改变功能行为：0.3.1 的发送确认、0.3.2 的完整代码块、0.3.3 的深度思考双向开关全部保留，测试 54/54 + 21/21 通过。
- 安装方式：解压 [ds-jieti-0.4.0.zip](dist/ds-jieti-0.4.0.zip) 得到 `ds-jieti-0.4.0` 目录，在 `edge://extensions/` 移除旧卡片后加载这个新目录（或在加载界面选择该目录），重新固定扩展图标即可；旧的 0.3.x 目录可以删除。

### 0.3.3 修复：插件关闭“深度思考”，官网页面却仍开启

0.3.2 及更早版本只有在设置为“开启”时才会去点击官网的深度思考开关；设置为“关闭”时直接跳过。可是 DeepSeek 官网会记住上一次的状态（账号/会话默认也可能开启），于是侧边栏显示“已关闭”，官网页面仍按开启运行。

0.3.3 改为**双向对齐**：每次提问前都读取页面 `.ds-toggle-button[aria-pressed]` 的真实状态——设置开启但页面关闭就点开；设置关闭但页面开启就主动点掉；两边一致时才跳过。点击后会等待并复查 `aria-pressed` / `ds-toggle-button--selected`，避免动画或状态提交延迟造成误判。该检查对文字、截图、本地图片三种提问方式同样生效。

新增回归用例：mock 页面加载时“深度思考”默认开启，插件侧边栏切到“已关闭”后提问，确认官网开关被点成 `aria-pressed="false"`、去掉选中样式，并且回答正常返回。

### 回形针：本地图片也走同一条链路

输入框左下回形针现在可用：选择本地 **PNG / JPG / WebP**（单张 ≤ 12MB，自动缩到最长边 ≤ 2000px），同样会上传到 DeepSeek 网页版并自动提问；默认提示词同上，输入框已有文字时优先用你的文字。动图 GIF 和文档附件暂未接。

---

## 二、界面与其它功能

### 外观

- 顶栏：新 Logo、DS解题品牌名、淡紫“网页版”标签；「使用说明」、设置齿轮、查看 DeepSeek 网页图标。
- 空状态：居中显示 DS 字母 Logo、“有题，就问 DS”、三个功能标签和“无需 API Key”说明；开始提问后自动隐藏。
- 底部工具栏只保留真实可用的四个入口：
  - **截图**（最左突出显示）：框选当前网页并自动提问。
  - **深度思考**：胶囊开关，显示「已开启 / 已关闭」；每次发送前按此设置去操作 DeepSeek 页面上的对应开关。
  - **新对话**：清空面板里的记录和本地历史，回到空状态；下一次提问时 DeepSeek 侧也会重新新建对话（不改动 DeepSeek 账号历史）。
  - **使用说明**：打开内置帮助（右上书本图标同效）。
- 无旧插件广告元素：VIP 标识/横幅、公告卡、收起公告、B 站下载浮条、关于复刻的弹窗及相关代码均已删除。

### 文字提问与网页桥接

- 后台打开/复用专用 DeepSeek 标签页，每道题重新载入新对话；点击发送后自动填题、提交并接收流式回答。
- 输入框：`Enter` 发送，`Shift+Enter` 换行；生成期间发送按钮变为停止，可保留已生成的部分答案。
- 回答渲染：保留标题、加粗、列表、引用、代码块、表格；内置 KaTeX 0.16.22。
- 回答 HTML 白名单清洗：脚本、`iframe`、表单、事件属性、`javascript:` 链接、非 KaTeX 内联样式等剔除；KaTeX 安全内嵌样式保留。
- 常见错误（服务器繁忙、服务器暂时不可用、网络异常、真人验证等）直接显示在回答卡片；登录失效给出登录入口与“我已完成登录，重试”。
- 本地只保存最近一组问答（≤12 条记录；只有小于 70 万字符的截图缩略图才随历史保存）；「新对话」即清除。

---

## 三、安装

要求：较新的 Microsoft Edge 或 Google Chrome（Chromium ≥ 116，Side Panel API；在 Edge 159 实测）。首次使用需要一个能正常登录 DeepSeek 网页版的网络环境。

1. 解压 [ds-jieti-0.4.2.zip](dist/ds-jieti-0.4.2.zip)。
2. 打开 `edge://extensions/`（Chrome 为 `chrome://extensions/`），开启“开发者模式”。
3. 点“加载解压缩的扩展”，选择解压后的文件夹（里面有 `manifest.json`）。
4. 在扩展页固定「DS解题」图标，点图标打开右侧侧边栏。直接使用本仓库时选择 [extension](extension) 目录。
5. **权限说明**：除了 `chat.deepseek.com`，0.3.x 还申请了 `<all_urls>` 主机权限，用来在你点「截图」时给当前网页绘制选区遮罩并读取可见画面；Edge/Chrome 安装时可能显示“读取和更改所有网站上的数据”的提示，这是截图功能的必要权限。不点截图时，扩展的其他脚本只在 DeepSeek 页面运行。

### 第一次使用

1. 先正常登录 DeepSeek 网页版（首次发送时若未登录，侧边栏会显示“需要先登录 DeepSeek”；点“打开 DeepSeek 登录”，在官方标签页登录/扫码/完成验证后回来点“我已完成登录，重试”）。
2. 切到题目网页，点「截图」→ 拖动框选 → 松手，等回答出现在侧边栏；或者直接输入题目文字发送。
3. 回答生成时保留后台 DeepSeek 标签页即可，不必把它放前台；点「查看 DeepSeek 网页」可手动查看。
4. 某题截图提示“未提取到文字”或选区识别不理想时，收紧选区只留题干，或在输入框用文字补充描述。

---

## 四、工作原理

```text
【截图链路】
当前题目网页(active tab)
   │ 点侧边栏「截图」：sidepanel 查 active tab → background.capture.start
   ▼
background 通过 chrome.scripting.executeScript 注入 selection.js
   │ closed Shadow DOM 全屏遮罩，鼠标拖动框选（不继承页面样式）
   │ 松手/取消 → 移除遮罩 → selection.result{rect, viewport}
   ▼
background 等 90ms 确保遮罩消失 → chrome.tabs.captureVisibleTab(windowId, png)
   │ capture.event{captured, dataUrl, rect, viewport} → sidepanel
   ▼
sidepanel 按 scale = 截图.naturalWidth / viewport.w 裁剪 PNG → 显示缩略图并自动提问
   ▼
background.bridge.ask{text, image} → DeepSeek 后台标签页 content/deepseek.js
   │ 开深度思考 → DataTransfer 塞入隐藏 input[type=file] → 等上传/解析状态
   │ 写提示词 → Enter 提交（失败则点发送按钮）→ 观察回答 DOM
   ▼
回答快照流式回到 sidepanel，KaTeX 渲染/清洗/复制/本地保存
```

【文字链路】`sidepanel → background(标签页管理) → content/deepseek.js(操作 chat.deepseek.com DOM) → 流式事件回传`。

没有 `fetch('https://api.deepseek.com')`，没有 API Key，不读取或上传 cookie；DeepSeek 内容脚本仍只匹配 `https://chat.deepseek.com/*`。选区脚本只在你点截图时按需注入当前标签页。

### 对齐的 DeepSeek 页面结构

来自 2026-12 当前线上资源（`main.6aa7b8201e.js`、commit `4ca55477`、appVersion `2.10.2`）与公开分享页真实 DOM：

| 用途 | 选择器 / 特征 |
|---|---|
| 输入框 | `textarea[name="user query"]`，另有 placeholder / `contenteditable[role=textbox]` 兜底 |
| 深度思考 | 文本为“深度思考”的 `.ds-toggle-button` / `button` / `[role=button]` / `[aria-pressed]`，`aria-pressed="true"` 或带 `--selected` 视为已开启 |
| 上传入口 | `input[type=file][multiple]`，accept 含 `.png/.jpg/.jpeg/.webp/...`，位于输入框所在的 composer 子树内（按 multiple + accept + 与输入框的祖先距离打分） |
| 上传反馈 | 可见文案“上传中... / 解析中... / 文件解析中...”消失；新出现文件名或 `img[src^="blob:"]` / data URL 预览也算确认；错误文案“上传失败 / 未提取到文字 / 可能违反使用规范...”直接转成卡片提示 |
| 助手消息 | `.ds-message`，正文 `.ds-assistant-message-main-content`，思考区 `.ds-think-content` |
| 停止信号 | 含“停止生成 / 停止回答 / Stop”的按钮；未识别到时用 4.5 秒静默兜底 |

如果 DeepSeek 改版：优先改 [extension/src/content/deepseek.js](extension/src/content/deepseek.js)（文字/上传适配）或 [extension/src/content/selection.js](extension/src/content/selection.js)（框选层）；背景桥与 UI 通常不用动。

---

## 五、隐私与边界

- 截图/本地图片会进入你浏览器里登录的 DeepSeek 账号，等同于在官方网页手动上传提问，之后受 DeepSeek 官方隐私政策约束。
- `<all_urls>` 主机权限仅用于点「截图」时的选区注入与可见画面捕获；扩展不把截图发往 DeepSeek 以外的服务器，也不读取你的浏览历史/密码。
- 本地历史最多最近一组问答（≤12 条），图片仅在 data URL ≤70 万字符时随历史保存；点“新对话”或清除扩展数据即删除。
- 网页版免费额度、模型调度、排队、风控、上传入口行为都由官方决定；不要高频并发或对外提供服务。登录验证码/人机验证/风控提示由用户本人完成。
- 回答由网页版模型生成，仍可能出错；答案和公式渲染不替代自行验算。
- 非官方工具，与 DeepSeek、阿里通义等公司没有隶属或背书关系。

---

## 六、验证情况

当前环境没有可用的 DeepSeek 登录账号，所以**真实账号下的逐题自动作答、以及真实登录后截图上传的线上链路未在本机实测**。已完成的验证：

1. **生产扩展 + 真实官网**：未改动的 `extension/` 在隔离的未登录 Edge 里访问真实 `chat.deepseek.com`，官方跳转 `/sign_in`，侧边栏正确显示“需要先登录 DeepSeek”卡片（截图 [10-real-login.png](docs/screenshots/10-real-login.png)）。`chrome.sidePanel` 配置为点击图标打开，实测加载成功。
2. **主流程端到端 59/59 通过**（[tests/e2e.mjs](tests/e2e.mjs)）：新品牌/无广告空状态、旧营销节点清零、完整文字回传、深度思考、新对话重载、登录重试、繁忙错误、停止生成、历史恢复、XSS 清洗、新对话清空、帮助/设置弹窗；**0.3.1 的发送确认回归用例**（已经发出且正在思考，但输入框 UI 没清空 / 消息外壳类名变了 / 停止按钮没有无障碍名称时不再误报）；**0.3.2 的延迟代码渲染回归用例**（代码行在正文结束后 2.6 秒才补入 DOM，仍能等到完整代码并把 `.md-code-block` 转成干净代码卡片）；**0.3.3 的深度思考关闭回归用例**（官网默认开启、插件设置关闭时必须主动点掉页面开关，并正常返回回答）；**0.4.2 的后台持续渲染回归用例**（9.5 秒无 DOM 进度时 chrome.debugger 焦点模拟附加到非 active 的 DeepSeek 标签页、用户当前标签页全程不变、完成后调试器分离）。
   - 另：用真实公开分享页的完整回答 HTML 单独做了渲染校验，3 个代码块均完整保留、正文长度无丢失（`tests/test-code-render.mjs`）。
3. **截图专项端到端 21/21 通过**（[tests/e2e-screenshot.mjs](tests/e2e-screenshot.mjs)），全部在真实 Edge + 临时改造的 mock 环境里跑通：
   - 一个普通题目网页作为 active tab，侧边栏扩展页作为 inactive tab（模拟真实 side panel 的“后台 UI + 活跃网页”关系）；`chrome.tabs.query({active:true,currentWindow:true})` 正确拿到题目网页；
   - 点「截图」后 closed Shadow DOM 遮罩出现，按钮变“框选中…”，截图/发送/新对话禁用；
   - 真实鼠标拖动 → 遮罩移除 → `chrome.tabs.captureVisibleTab` → 裁剪出 330×240 PNG（与选区比例 1.375 完全一致）；裁后取样 RGB(37,99,235) 与页面目标蓝色精确一致，证明遮罩变暗层没有进入截图且裁剪坐标正确；
   - 截图缩略图显示在用户气泡中、默认提示词自动带上；worker DeepSeek 页面真实收到 `input[type=file]` 的 change 事件并收到名为 `ds-*.png` 的文件；在 mock 的“上传中...”期间会被等待，上传完成后才提交并拿回回答；
   - `Esc` 取消遮罩、不产生消息；小于 6px 的误拖保持遮罩可重试；
   - 回形针本地图片读取/缩放/上传并完成回答（mock 页收到 `sample-local-question.png`），与截图共用同一条上传与提交链路；
   - 面板/页面无控制台错误或未捕获异常。
4. **真实登录后的 DOM 事件处理与上传入口**：按当前线上前端资源和公开分享页结构实现；如果真实账号下个别类名/按钮标记有差异，通常只改 `deepseek.js`。DeepSeek 官方上传入口说明是“仅识别文字”，纯图形题或公式可能需要改用文字补充描述，这一点属于网页版自身的行为。

> 测试时与生产代码的唯一差别：复制一份扩展到临时目录，把 `background.js` 里的 DeepSeek 站点地址常量指向本地 mock `http://127.0.0.1:8787/`（截图测试用 8788），并把该本地地址加入权限。其余源码一致。截图测试里的 active/inactive tab 关系模拟真实 side panel，测试环境没有真实侧边栏窗口本身。

运行测试（Node 20+、已安装 Edge；可设置 `EDGE_PATH` 指向其他 `msedge.exe`）：

```powershell
npm install
npm test                     # 主流程 59 项 + 截图专项 21 项，共 80 项
npm run test:core            # 仅主流程
npm run test:screenshot      # 仅截图专项（会在 tests/screenshots 生成 20~24 号截图）
npm run test:real-login      # 真实官网登录跳转检查（联网）
```

逐项结果与截图在 [tests/screenshots/](tests/screenshots/)；关键截图摘录在 [docs/screenshots/](docs/screenshots/)。

---

## 七、打包与目录

```powershell
npm run package
# 生成 dist/ds-jieti-0.4.2.zip
```

```text
extension/                    可直接加载的 MV3 扩展（version 0.4.2）
  manifest.json               name: DS解题；host_permissions 含 chat.deepseek.com 与 <all_urls>
  icons/                      16/32/48/128 DS 字母星芒图标
  src/
    background.js             标签页/消息桥 + 截图会话 + chrome.debugger 后台焦点模拟
    content/deepseek.js       DeepSeek DOM 适配：填题、深度思考、截图上传、流式采集
    content/page-visibility.js MAIN world 可见性 shim + 后台 rAF/rIC 回退
    content/selection.js      按需注入的 closed Shadow DOM 全屏框选层
    sidepanel.html            无广告界面 + 截图按钮 + 本地图片选择器
    sidepanel.css             样式与动画
    sidepanel.js              状态机、HTML 清洗、KaTeX、裁剪、历史、设置
    vendor/katex/             KaTeX CSS 与字体
tests/
  e2e.mjs                     59 项主流程检查
  e2e-screenshot.mjs          21 项截图/本地图片专项检查
  mock-page.mjs               对齐 DeepSeek DOM 的 mock 页（含文件 input 与上传中状态；normal/login/error/slow/xss）
  real-login-check.mjs        生产扩展访问真实官网的登录跳转检查
  check-extension-load.mjs     加载扩展并检查 sidePanel 行为配置
  make-icons.py / make-docs.py 图标生成与截图文档生成
  screenshots/                20~24 为截图专项；01~13 为主流程；results*.json/e2e*.log
docs/                         对比图与精选截图
scripts/package.ps1           打包脚本
reference/                    调研用参考截图与 DeepSeek 前端资源样本（不进扩展包）
```

### 下一阶段建议

1. 用真实账号在加载了扩展的 Edge 里测试 3 个场景：文字题、清晰题干截图、含几何图/公式的截图；确认真实页面的上传速度、识别质量、按钮文案是否与 mock 一致。
2. 如果实际 DeepSeek 上传入口对公式/图形提取效果差，优先考虑接入千问网页（多模态识图）作为第二渠道，或保留 API 视觉模型兜底开关。
3. 添加“截图后先预览再发送”的选项、滚动长截图拼接、以及 PDF 阅读器兼容层。
