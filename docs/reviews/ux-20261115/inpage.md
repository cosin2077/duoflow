# Web Assist 页内面板与入口表面 UX 实机体验报告

- **评审员**：inpage（编号 N=3）
- **测试环境**：Chrome MV3 (HEAD fe23255), DISPLAY :93, CDP Port 9343, 独立 Profile
- **LLM 配置**：OpenAI-compatible（Base: `https://run-aigate.ioplus.tech/openai/v1`, Model: `aigate-fast`）
- **测试宿主页**：Hacker News (`news.ycombinator.com`), Example.com, 等
- **报告时间**：2026-11-15
- **截图目录**：`docs/reviews/ux-20261115/inpage/`

---

## 体验概览与覆盖范围

本次评审全面覆盖了 Web Assist Chrome 扩展在网页宿主环境下的全部页内入口与面板交互表面：
1. **FAB 悬浮按钮**：默认就绪状态、悬停 Tooltip 提示、拖拽位移与边缘自动吸附（吸附左/右边界）、状态徽章与关联工具按钮；
2. **面板头部全量图标按钮逐个实测**：
   - 会话切换 / 在侧栏输入 (`wa-r9-secondary-action`)
   - 历史 / 工作台 (`wa-conversation-menu`)
   - 会话重命名交互流
   - 定位 / 停靠面板 (`wa-header-button`)
   - 设置按钮 (`wa-header-button`)
   - 导出会话为 Markdown (`wa-header-button`)
   - 导出会话为 JSON (`wa-header-button`)
   - 打开文件工作区 (`wa-header-button`)
   - 归档 / 压缩上下文 (`wa-header-button`)
   - 最小化为迷你条 (`wa-header-button`)
   - 最大化 / 恢复尺寸 (`wa-header-button`)
   - 关闭面板 (`wa-header-button`)
3. **Mini HUD 模式**：从面板收起至迷你条、答案卡展开与折叠、迷你手柄拖拽位移、还原至全量面板；
4. **面板拖动与八向缩放**：拖动顶部 Header 移动面板、拖动 West（左边框）等 Resize Handle 调整面板宽度；
5. **多窗口分辨率自适应响应式测试**：1600×900、1280×900、900×900、480×900、390×900；
6. **键盘快捷键与 Esc 处理**：输入框有内容失焦、无内容关闭面板、Alt+Shift+A 全局快捷键；
7. **首屏空态与快速开始模板**：预设 Chips 点击直接提问、「管理首屏预设模板」编辑弹窗、添加模板、恢复默认、取消与保存；
8. **消息流式生成与 Markdown 深度渲染**：思考过程折叠/展开、Markdown 复杂表格（多列、行内换行）、TypeScript 高亮代码块、超长文本自动折叠（「展开全文 · 约 297 行」/「收起」）、消息复制即时反馈、语音朗读 TTS、重新生成、消息分叉（Fork 出独立分支会话）；
9. **会话历史工作台**：会话状态筛选（全部/运行中/已完成/未保存）、轨迹导出、单会话 ActionMenu（重命名、删除二次确认等）；
10. **页面刷新与跨站点导航会话保持**：F5 刷新、同源子页面跳转（`/newest`）、跨域跳转（`example.com`）下的面板与会话隔离及持久性。

---

## 问题清单

### ## [P1] Esc 键连续按下无法关闭面板（焦点丢失导致二次 Esc 失效）
- **现象**：当在页内面板输入框（`textarea`）中有输入文字时，用户第一次按 Esc 键，输入框会失焦（`blur`），此时焦点退回到宿主页的 `document.body`；当用户紧接着第二次按 Esc 键期望收起面板时，由于按键事件直接落在宿主页而未进入 ShadowRoot 内部的 `wa-chat-shell`，第二次 Esc 完全被忽略，面板无法收起。（截图：[49-after-esc-1.png](inpage/49-after-esc-1.png)、[50-after-esc-2.png](inpage/50-after-esc-2.png)）
- **复现**：
  1. 点击 FAB 打开页内面板，在底部输入框输入任意文字（如“Testing Esc key handling”）；
  2. 按一次键盘 `Escape`，输入框成功失焦；
  3. 再次按键盘 `Escape`，观察面板状态。
- **期望**：输入框有内容时，第一次 Esc 退出编辑，第二次 Esc 应当顺畅收起/关闭面板（符合 Round 1 第 1.7 项的设计规范）。
- **建议**：
  - 定位到 `apps/extension/src/features/chat/ChatShell.tsx` L945–950：在执行 `target.blur()` 时，焦点退出了整个 ShadowRoot，导致后续键盘事件无法冒泡给 `<section className="wa-chat-shell" onKeyDown={...}>`。
  - 建议在 `target.blur()` 后，将焦点主动转移到页内面板的外层容器上（例如 `panelRef.current?.focus()` 并给容器赋予 `tabIndex={-1}`），或者在 `PageAgentApp.tsx` 中注册 `window` 捕获阶段的 keydown 监听，当面板处于打开状态且未聚焦在内部可编辑元素时，捕获 Escape 并调用 `onClose()`。

---

### ## [P1] 页内面板头部点击「设置」齿轮图标无响应
- **现象**：在页内面板右上方点击齿轮图标「设置」（`button[aria-label="打开设置"]`），浏览器无任何弹窗、未打开侧边栏、也未在新标签页打开 `options.html` 设置页，用户完全无法从页内面板直接进入系统设置。（截图：[53-settings-modal.png](inpage/53-settings-modal.png)）
- **复现**：
  1. 在任意网页打开页内面板；
  2. 点击面板头部右侧的操作按钮「设置」；
  3. 观察浏览器与扩展行为。
- **期望**：点击设置按钮应立刻弹出页内设置抽屉（PublicSettingsModal），或在新标签页打开 `chrome-extension://<id>/options.html`。
- **建议**：
  - 定位到 `apps/extension/entrypoints/background.ts` L3606–3620 与 `apps/extension/src/platform/side-panel.ts` L20–32：
    `openSettings` 内部调用了 `openExtensionSurface(chrome.sidePanel, chrome.runtime, tabId)`，该方法优先尝试调用 `sidePanel.open({ tabId })`。但在 Chrome MV3 架构下，通过 Content Script 的 `chrome.runtime.sendMessage` 间接转发到 background 的调用，**丢失了用户手势（User Gesture）上下文**，导致 Chrome 抛出 `sidePanel.open() may only be called in response to a user action` 错误；而 catch 分支调用的 `runtime.openOptionsPage()` 在某些环境下同样未成功唤起新页面。
  - 建议在页内面板的上下文下，如果当前并非由用户直接点击 Chrome 工具栏 Action 触发，直接调用 `chrome.tabs.create({ url: chrome.runtime.getURL("options.html"), active: true })`，或统一在页内加载轻量配置模态框。

---

### ## [P1] 跨站点导航后，页内工作台仍暴露其他网站的历史会话标题（隔离失效）
- **现象**：用户在站点 A（如 `news.ycombinator.com`）与 Agent 对话产生了关于该网站的会话；随后在该标签页跳转到完全不相关的站点 B（如 `example.com`），打开页内面板的工作台（`wa-conversation-menu`），在会话列表中依然列出了在站点 A 创建的全部会话标题（如「前端深度性能优化与防抖实践」）。这直接打破了 Round 2 第 2.7 项制定的安全与隐私边界——“页内面板仍只列本站，避免在网页上下文暴露其他站点会话标题”。（截图：[62-example-com-workbench.png](inpage/62-example-com-workbench.png)）
- **复现**：
  1. 在 `https://news.ycombinator.com` 打开页内面板并发送消息完成会话；
  2. 在浏览器地址栏输入 `https://example.com` 并跳转；
  3. 在 `example.com` 页面点击 FAB 打开面板，点击头部「工作台」图标；
  4. 查看会话历史列表。
- **期望**：页内面板的工作台应当根据当前页面 Origin 严格过滤会话列表（`conversations.filter(c => c.origin === currentOrigin)`），仅在全局 Side Panel 中才展示全站点会话。
- **建议**：
  - 定位到 `apps/extension/src/features/chat/ConversationMenu.tsx` 与 `PageAgentApp.tsx`：在页内渲染环境（`variant === "page"`）下，传给 `ConversationMenu` 的 `conversations` 数据源必须经过当前 Tab 的 URL origin 过滤，防止跨站点隐私信息泄露。

---

### ## [P2] Markdown 表格表头 HTML `<br>` 标签未解析，显示为裸字符
- **现象**：当大模型输出带换行的 Markdown 表格表头时（例如 `① 强缓存<br>Caching Headers`），Markdown 渲染引擎将 `<br>` 转义为了字面字符 `&lt;br&gt;`，在界面表格第一行中突兀地显示出裸露的 `<br>` 字符，破坏表格排版。（截图：[19-stream-finished.png](inpage/19-stream-finished.png)、[20-message-collapsed.png](inpage/20-message-collapsed.png)）
- **复现**：
  1. 向 Agent 发送包含“请用 Markdown 表格对比 4 种缓存策略，表头包含中文与英文换行”的 Prompt；
  2. 观察生成的表格第一行表头。
- **期望**：表格表头内的标准 `<br>` 或 `<br/>` 标签应被正确解析为换行，或将换行转换为正常的空白/多行展示，不应出现明文 HTML 标签。
- **建议**：
  - 定位到 `apps/extension/src/features/chat/SafeMarkdown.tsx`：在 markdown-it 或安全净化管道中，放行安全的行内换行标签 `<br>`，或在表格解析前将表头内嵌入的 `<br>` / `<br/>` 预处理为可解析格式。

---

### ## [P2] 代码块缺乏独立的「复制代码」快捷按钮
- **现象**：Agent 生成的 TypeScript / JavaScript 等长代码块（单块高度可达数千像素）中，代码块本身没有任何右上角浮动的「复制代码」按钮或语言徽标。用户如果只想复制代码，只能滚动到长消息的最底部去点击整条回复的「复制」按钮，复制得到的是包含整条回答所有文字的冗长文本，极不方便。（截图：[19-stream-finished.png](inpage/19-stream-finished.png)、[21-message-expanded.png](inpage/21-message-expanded.png)）
- **复现**：
  1. 发送 Prompt 请求生成一段代码；
  2. 鼠标悬停在代码块上方或右上角。
- **期望**：每个代码块右上角应常驻或悬停展示「复制」小图标，点击后仅复制该代码块内部纯文本，并呈现“已复制”对勾反馈。
- **建议**：
  - 定位到 `apps/extension/src/features/chat/SafeMarkdown.tsx`：重写 `fence` 规则，为 `<pre><code>` 外部包裹一层带有悬停工具条（包含语言 Label 和 Copy 按钮）的容器。

---

### ## [P2] 网页刷新（F5 / Reload）后面板强行关闭，无法自动恢复开启状态
- **现象**：当用户在页面右侧打开面板并保留有对话上下文时，用户刷新当前页面（F5 或 Ctrl+R），页面重新加载后，面板无条件回到关闭状态，仅右侧留下 FAB 悬浮球；用户必须重新点击 FAB，面板才再度弹出。（截图：[56-after-reload.png](inpage/56-after-reload.png)、[57-after-reload-fab-click.png](inpage/57-after-reload-fab-click.png)）
- **复现**：
  1. 打开页内面板并停留在当前页面；
  2. 刷新当前网页；
  3. 页面渲染完毕后观察。
- **期望**：页面面板的开闭状态与停靠配置应具备当前 Tab 会话级的记忆（Session Retention），在页面刷新后自动保持开启，减少用户重复操作。
- **建议**：
  - 定位到 `apps/extension/src/platform/ui/page-ui-state.ts`：将面板当前的 `open` 状态持久化到 `sessionStorage`（按 Tab 隔离）或通过 `chromeExtensionSource` 保存到 background 的 `tabStates` 中，内容脚本初始化注入时若检测到上次状态为打开，则自动以静默方式恢复展开。

---

### ## [P2] 无语音合成（TTS）能力环境下点击「朗读」无有效引导且界面溢出报错文字
- **现象**：在不支持 Web Speech API / `SpeechSynthesis` 的 Linux 或无音频硬件环境下，用户点击助理消息下方的「朗读」小喇叭图标后，没有播放声音也没有任何即时 Tooltip 提示；在随后进入 Mini HUD 模式时，答案区底部甚至突兀地常驻了一行未美化的文本：“无法朗读这条消息”。（截图：[23-message-speaking.png](inpage/23-message-speaking.png)、[41-mini-hud.png](inpage/41-mini-hud.png)）
- **复现**：
  1. 在无 TTS 环境（如 Xvfb / Linux 无音频驱动环境）下，点击消息底部的「朗读」按钮；
  2. 切换到 Mini HUD 模式观察。
- **期望**：
  1. 若当前运行环境检测到 `window.speechSynthesis` 不可用或无可用语音模型，应将喇叭图标置灰，Tooltip 标注“当前浏览器/系统不支持语音朗读”；
  2. 朗读失败应弹出瞬态 Toast，绝不应在消息内容尾部追加并持久化一条“无法朗读这条消息”的脏文本。
- **建议**：
  - 定位到 `apps/extension/src/features/chat/ChatMessageItem.tsx` 中语音合成逻辑：初始化时使用 `typeof window.speechSynthesis !== "undefined"` 进行能力嗅探；合成异常时走通知管道 `pushChatToast`，避免修改会话正文字符串。

---

### ## [P2] 窄屏移动视口（390px / 480px）下面板顶部留出 108px 空白，垂直空间严重受限
- **现象**：当视口宽度缩小至 480px 或 390px（模拟移动端或小窗并排）时，虽然面板水平宽度自适应到了 100%（`w: 390px` / `w: 480px`），但其顶部坐标固定在了 `y: 108px`（高度被压缩为 792px），面板顶部大面积露出了宿主页面的头部内容。这导致在小屏幕本来就紧张的垂直视野中，底部的输入框、快捷操作与消息列表显得极其拥挤狭窄。（截图：[48-width-390.png](inpage/48-width-390.png)、[48-width-480.png](inpage/48-width-480.png)）
- **复现**：
  1. 将浏览器视口调整为 390×900 或 480×900；
  2. 打开页内面板观察其布局与绝对定位。
- **期望**：在窄屏视口（宽度 < 600px）下，页内面板应当以全屏抽屉（Full-height Drawer）或贴底半屏 Sheet 的形式呈现，`top` 应从 0 开始铺满或占满整个可视区域，头部紧凑排列。
- **建议**：
  - 定位到 `apps/extension/src/content/content.css` / `page-agent.css`：在 `@media (max-width: 640px)` 媒体查询中，覆盖 `.wa-page-panel` 的坐标设定为 `top: 0; left: 0; right: 0; bottom: 0; width: 100vw !important; height: 100vh !important; border-radius: 0;`。

---

### ## [P3] 会话标题不可直接点击重命名，重命名入口隐蔽且层级过深
- **现象**：页内面板顶部中间居中显示当前会话标题（如「前端深度性能优化与防抖实践」），但鼠标单机、双击该标题均无任何交互效果。用户要想修改当前会话名称，必须先点击左侧的汉堡菜单「工作台」图标 -> 在会话列表找到当前行 -> 点击右侧三点更多菜单 -> 在下拉菜单中点击「重命名」图标 -> 才能唤起修改输入框。（截图：[25-rename-check.png](inpage/25-rename-check.png)、[27-session-action-menu.png](inpage/27-session-action-menu.png)、[31-renamed-success.png](inpage/31-renamed-success.png)）
- **复现**：
  1. 打开页内面板；
  2. 尝试单机或双击顶部的 `<h1>` 会话标题。
- **期望**：顶部的会话标题应当是可点击编辑的（如悬停出现铅笔小图标，点击直接就地切换为 `<input>` 允许修改并按 Enter 保存）。
- **建议**：
  - 定位到 `apps/extension/src/features/chat/ChatShell.tsx` L970–995：在 `wa-chat-identity` 中包裹可交互的内联编辑触发器，允许用户快速重命名当前会话。

---

### ## [P3] 最小化为 Mini HUD 时，左侧 FAB 悬浮球依然常驻，产生双重入口
- **现象**：用户在完整面板头部点击「最小化为迷你条」后，右下角顺利渲染了 Mini HUD 条；但与此同时，屏幕左侧（之前拖动放置的位置）的 FAB 悬浮球（`wa-fab af-btn`）依然醒目可见（`rect: { x: 24, y: 370 }`）。屏幕上同时存在两个独立的 Web Assist 浮动入口，点击 FAB 又会打开面板，与 Mini HUD 状态产生竞争。（截图：[41-mini-hud.png](inpage/41-mini-hud.png)、[44-mini-hud-dragged.png](inpage/44-mini-hud-dragged.png)）
- **复现**：
  1. 将 FAB 拖动至屏幕左侧；
  2. 点击 FAB 展开面板；
  3. 点击面板头部最小化按钮进入 Mini HUD 模式；
  4. 观察页面两侧界面。
- **期望**：当 Mini HUD 模式激活（`uiMode === "mini"`）时，FAB 应当自动隐藏（如同全屏面板打开时一样），仅在用户彻底关闭 Mini HUD 后再恢复 FAB。
- **建议**：
  - 定位到 `apps/extension/src/app/PageAgentApp.tsx`：调整 FAB 的渲染可见性控制，将 `uiMode === "mini"` 纳入 FAB 隐藏条件。

---

### ## [P3] 头部与 FAB 缺乏全局快捷键（Alt+Shift+A / Esc）的即时文案提示
- **现象**：虽然扩展在 `manifest.json` 中配置了 `commands.toggle-agent: Alt+Shift+A`，但无论是在 FAB 悬停 Tooltip、面板关闭按钮悬停 Tooltip、还是空态界面中，都未向用户明示该快捷键。大部分新用户完全不知道可以通过 `Alt+Shift+A` 快速呼出和隐藏面板。（截图：[06-fab-hover.png](inpage/06-fab-hover.png)、[10-panel-opened.png](inpage/10-panel-opened.png)）
- **复现**：
  1. 悬停 FAB 按钮，查看提示文案（“Web Assist · 点击打开，拖动可移动”）；
  2. 悬停关闭按钮，查看提示文案（“关闭”）。
- **期望**：提示文案中应补全标准按键说明，例如“点击打开 (Alt+Shift+A)”、“关闭 (Esc)”。
- **建议**：
  - 定位到 `PageAgentApp.tsx` 与 `ChatShell.tsx`，在 Tooltip 文本常量中加入平台自适应快捷键提示（Windows/Linux 显示 `Alt+Shift+A`，Mac 显示 `⌥⇧A`）。

---

## 总体评价

Web Assist 的页内交互表面设计成熟度很高，具备很强的前端架构与工程完成度：
1. **动画与拖拽体验极佳**：FAB 的平滑拖动与左右屏幕边缘自动吸附（Snap-to-edge）手感非常舒适；面板的 Header 拖动位移以及八向（N/NE/E/SE/S/SW/W/NW）边框缩放平滑流畅，完全具备原生桌面级浮动窗口的质感；
2. **长文本折叠机制优秀**：对于超长输出（如 300 行深度优化长文），内置了「展开全文 · 约 297 行」的折叠卡片，有效避免了一次性滚屏导致的视线丢失；
3. **会话分叉（Fork）与工作台体系完备**：消息级别的「分叉」按钮能直接基于当前历史派生出独立分支会话（如自动重命名为“... · 分支”），且所有会话都能在工作台中以清晰的时间线溯源与管理；
4. **空态预设卡片编辑功能实用**：首屏空态下的推荐 Prompt 不仅能直接一键提问，还提供了完备的“管理首屏预设模板”弹窗，允许用户自由自定义增删改。

---

## 前 5 优先改进建议

1. **【P1 · 交互阻断】修复 Esc 连续按下无法收起面板的焦点流失问题**：在输入框失焦后将焦点锁在面板根容器上，确保二次 Esc 顺畅收起面板；
2. **【P1 · 核心受损】修复页内面板点击「设置」无响应问题**：改用确定性更高的 `chrome.tabs.create` 打开独立设置页，或内联展示页面轻量设置；
3. **【P1 · 隐私边界】严格落实页内面板工作台的历史会话站点隔离**：页内面板仅列出当前域名下的会话，坚决不在网页上下文暴露其他站点的会话标题；
4. **【P2 · 渲染视觉】修复 Markdown 表格内 `<br>` 转义与增加代码块独立复制按钮**：放行表头安全换行标签，并在每段代码块右上角添加专属 Copy 按钮；
5. **【P2 · 状态恢复】支持网页刷新（F5）后的面板展开状态自动恢复**：通过 sessionStorage 记住当前标签页面板的展开与尺寸状态，提升日常频繁刷新页面时的使用连贯性。
