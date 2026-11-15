# 原生 Side Panel 实机体验报告

- **评审员**：sidepanel（N=5）
- **环境**：Chrome for Testing 155.0.8059.12，DISPLAY `:95`，CDP `9335`，独立 profile `/tmp/wa-ux-sidepanel/profile`
- **被测构建**：`apps/extension/.output/chrome-mv3`（0.86.4，buildId `2b0b0418…`，sourceCommit `fe23255`），复制到 `/tmp/wa-ux-sidepanel/ext` 后以 `--load-extension` 加载，未重新构建
- **LLM**：`https://run-aigate.ioplus.tech/openai/v1` + `aigate-fast`（Key 见 `local-LLM-key.md`）
- **侧栏打开方式**：① 工具栏 action（`openPanelOnActionClick: true`，实测有效）；② `chrome.sidePanel.open({tabId})`（实测有效，侧栏内容宽 360px）；③ `chrome-extension://<id>/sidepanel.html` 直接开成普通标签页（用于宽度实验）。**`Alt+Shift+W` 在本机无法触发**（`chrome.commands.getAll()` 三条命令 `shortcut` 全为空，见下）
- **检查方法**：页面内注入 DOM/CSS 量化探针（`getBoundingClientRect` 越界与命中测试 `elementFromPoint`、`scrollWidth>clientWidth`、文本截断、触控目标尺寸、对比度、Tab 顺序、可见 `[role=alert]`），配合截图供协调者目视复核
- **截图目录**：`docs/reviews/ux-20261115/sidepanel/`（未被引用的其余截图归档在 `sidepanel/_extra/`）

---

## 覆盖范围

| 覆盖项 | 结果 |
| --- | --- |
| 欢迎页填 LLM 配置 → 侧栏生效 | ✅ 走通（`02-welcome-filled.png`；保存后变「模型已配置」） |
| 对话 tab（空态、模板、真实任务） | ✅ 3 个真实任务完成（HN 概况 / 列 5 条标题 / Wikipedia 条目概括） |
| 设置 tab | ✅ 进入、分类导航、API Key 附属按钮、自动保存指示 |
| 任务 tab | ✅ 全部站点列表、状态筛选、站点筛选、运行中计数、详情、停止 |
| 源码 tab | ✅ 权限未开启空态、点「开启页面源码权限」跳设置 |
| 侧栏发起任务 → 页内面板同步同一会话 | ✅ 双向一致（页内面板显示同一标题与消息） |
| 任务列表：跨站点 / 站点筛选 / 运行中计数 | ✅ 功能在，但**标题大面积丢失**（P1） |
| 切换浏览器标签页时侧栏跟随 | ⚠️ 普通页→普通页正常；**内部页→普通页会永久卡死**（P1） |
| 扩展内部页 / `chrome://` 提示 | ⚠️ 有提示但状态进入不可恢复的坏态（P1） |
| 窄宽度 320 / 360 / 420 | ✅ DOM 量化检查 0 问题；320 任务标题截断（P2） |
| 侧栏 + 页内面板双开 | ❌ 「在侧栏输入」会切走当前会话（P1） |
| 快捷键 Alt+Shift+W 打开侧栏 | ❌ 未绑定（P2，见条目 8） |
| 控制台 / service worker 错误 | ✅ 全程无 error/warning；`chrome://extensions` 无 Errors 徽标 |

---

## [P1] 从 `chrome://` 或扩展内部页切回普通网页后，侧栏目标与错误横幅永久卡死，发送静默失效

- **现象**：侧栏在普通网页正常工作后，只要用户切到一个 Chrome 内部页（`chrome://newtab`）或扩展页（`options.html`），侧栏出现红色 `读不到这个标签页的会话 / 重试` 横幅；随后**再切回任意普通网页，目标 chip 仍停留在「New Tab」，红色横幅不消失**，输入内容后按 Enter 或点发送按钮**完全没有任何反应**（既不报错、也不发送、草稿还留在框里）。只有手动点「重试」、重载侧栏、或点目标 chip 才恢复。（截图：`106-internal-banner-dom.png`、`128-stuck-send-blocked.png`、`145-fresh-tab-on-internal-page.png`）
- **量化证据**（HN 已是活动标签页时）：
  - `chip = "任务目标：New Tab · N · 当前页面 · newtab"`（浏览器活动页是 `news.ycombinator.com`）
  - `[role=alert]` 常驻 `box=[0,0,360,83]`（把聊天头部从 y=0 挤到 y=83）
  - 按 Enter 后：`taValue` 仍为输入值、`msgCount=0`、`state=就绪`、无新 `[role=alert]`、无 toast → 静默丢弃
  - 回退可用的两种方式：点「重试」后立即恢复正确 chip 与 3 条历史消息；整页 reload 同样恢复
- **复现**：1. 普通网页（HN）上侧栏正常；2. 切到 `chrome://newtab`（或 `options.html`）；3. 等 2s 看红色横幅；4. 切回 HN；5. 在侧栏输入任意文字按 Enter。
- **期望**：① 内部页不可用时不应写「读不到这个标签页的会话」（这是**预期内的不可用页**，不是读失败）；② 切回普通页后目标 chip、横幅、composer 可用性都必须自动回到正常态；③ 提交被拒绝时必须有可见反馈（错误卡/toast），不能静默吞掉用户输入。
- **建议定位**（只读查找）：
  - `src/features/sidepanel/SidePanelChat.tsx:534-595`：`loadError` 的写入在 `extensionPage !== undefined` 时已被跳过，但 `chrome://` 页面走的是 `unavailablePageHint`（154-175 行）分支而非 `extensionPage`，于是仍会发起 `source.current()` 并 catch 成 `读不到这个标签页的会话`，把「预期不可用」渲染成「读取失败」。
  - `src/features/sidepanel/SidePanelChat.tsx:1334-1360`：自动跟随 active tab 的 effect 有一长串 guard，其中 `loadError !== undefined` 会直接 return —— 这解释了「切回普通页后不跟随、chip 停在 New Tab」的卡死。应把内部页造成的占位错误与真实 RPC 失败区分开，并在 `browsedTab` 变为 http(s) 时清掉该状态。
  - `src/features/sidepanel/SidePanelChat.tsx:1155-1172`（`onSend` 前的拦截）+ `1062`：`unavailablePageHint(browsedTabRef.current?.url)` 命中时只 `setError(unavailable)`（渲染在 composer 上方的 task-context 里），在 chip 已过期的坏态下用户很难把它和「按了没反应」联系起来。

## [P1] 页内面板接管输入后点「在侧栏输入」，侧栏会切走当前会话（会话看起来"消失"）

- **现象**：HN 任务会话在侧栏可见；打开页内面板后页内接管输入，侧栏显示 `正在网页面板中输入 / 在侧栏输入` 卡片（设计如此）。此时若用户先把浏览器切到别的标签页（例如 Wikipedia），再点侧栏卡片里的「在侧栏输入」，侧栏**不是拿回原会话的输入权，而是把目标改成当前浏览页并加载那边的新会话**：标题从「一句话说明」变成「读取页面并概括条目」，消息数 25 → 3，原 HN 会话在侧栏里消失（仍可从历史抽屉找回，页内面板也还在显示）。用户视角等于"会话丢了"。（截图：`95-repro-1-follower.png`、`97-repro-3-after-takeback.png`、`98-repro-4-history.png`）
- **量化证据**：点「在侧栏输入」后 `+200ms` 起即稳定为 `title=读取页面并概括条目 / firstUser=请读取当前页面… / chip=Web browser - Wikipedia / msgs=3`，即目标 = 当前活动标签页，而非卡片所指的会话目标。
- **复现**：1. HN 上侧栏有会话 A；2. 点 FAB 打开页内面板；3. 浏览器切到 Wikipedia；4. 侧栏点「在侧栏输入」。
- **期望**：「在侧栏输入」= 把**这张卡片所代表的会话**的输入权收回到侧栏，不应改变任务目标；若要跟随到当前页，必须给出明确文案（如「切换到当前页继续」）并保持旧会话可一键返回。
- **建议定位**：`src/features/sidepanel/SidePanelChat.tsx:1372-1398`（`continueElsewhere`）在 `handoff.transfer()` 之后没有任何 target 保护；`use-editor-handoff.ts:222-227` 的 `readOnly` 解除会立刻让 1334 行的自动跟随 effect 生效，从而切目标。可参照 `explicitSelection` 的做法在 takeback 期间设一次性 target 锁。

## [P1] 「任务」列表跨站点时标题大面积显示「未命名任务」/页面标题，且选中后同一行标题会变

- **现象**：任务视图按「全部站点」列出 4 条任务，其中 2 条 HN 任务显示为 `未命名任务`；点其中一条后，**两行标题同时改变**（HN 变成 `现在在 Hacker News 上发送这…`，而 Wikipedia 那条从会话标题变成 `Web browser - Wikipedia` 页面标题）。（截图：`142-tasks-untitled.png`、`156-tasks-titles-hn-target.png`、`157-tasks-titles-wiki-target.png`、`158-untitled-row-title-leak.png`）
- **量化证据**：
  - 列表首行 `strong` 文本 `未命名任务`，`button[title]` 只有 URL，无会话标题 tooltip
  - IndexedDB 里这两条会话的真实标题分别是 `现在在 Hacker N…` 与 `一句话说明`（`titleSource=auto`）→ 标题存在但 UI 取不到
  - 点击 HN 行后：`selected target=HN tab`，同一列表里 Wikipedia 两行标题从会话标题 `读取页面并概括条目` 变为页面标题 `Web browser - Wikipedia`
- **根因方向**（只读查找）：`src/app/SidePanelApp.tsx:405-424` 的标题 map 来自 `conversationSource.list()`，而 `agent.list` 后端是 `workflow.listForTab(requireTab(sender))`（`src/features/agent/routes.ts:897-900`、`src/features/agent/workflow.ts:1529-1541`）——**只返回"当前发送方标签页"的会话**。跨站点任务列表里其他标签页的会话永远取不到标题，于是回落到 `displayTitles` 里基于 `chrome.tabs.get` 的页面标题兜底，最终 `未命名任务`。
- **期望**：任务视图既然已跨站点，标题必须来自全量会话记录（`conversations` 表），而不是当前标签页快照；同一行标题在选中前后应稳定不变。
- **建议**：给 `agent.list` 增加一个 `scope: "all"` 变体（或新增 `agent.conversations.titles` 轻量路由），任务视图专用；`displayTitles` 的兜底顺序改为「会话标题 → 首条用户消息 → 页面标题 → 未命名任务」。

## [P2] 侧栏没有常驻的「对话 / 设置 / 任务 / 源码」入口，四视图只能从「更多对话操作」下拉进入，进入后无法横向切换

- **现象**：`.wa-extension-nav`（含四个 tab 按钮）在**所有视图**都带 `hidden` 属性、`display:none`（量化：`box=[0,0,0,0]`，四个按钮 aria 为 对话/打开设置/任务/源码）。侧栏顶部只有：会话标题、新建、`⋯`。要进「任务」必须点 `⋯` → 「任务」；进入后 header 只剩「返回对话」，无法直接去「源码」或「设置」，必须**返回对话 → ⋯ → 目标**（3 次点击、2 层菜单）。这与 `docs/architecture.md`「Side Panel 导航为 对话/设置/任务/源码 四个直达 tab」的描述不一致。（截图：`06-sidepanel-more-menu.png`、`150-tasks-nav-hidden.png`、`151-source-nav-hidden.png`、`149-settings-no-tabbar.png`）
- **量化证据**：chat 视图 `y<56` 内可见的导航类按钮数 = 0；任务/设置/源码视图 = 仅 `返回对话`（源码多一个 `采集当前页源码`）。
- **复现**：进入侧栏 → 点 `⋯` → 任务 → 想去看源码，只有「返回对话」。
- **期望**：要么恢复可见的四个 tab（至少在非 chat 视图显示，便于横向切换），要么把 `⋯` 里「历史会话/任务/页面源码/固定到此标签页/导出/设置」这一坨按功能分组，并把导航项前置。
- **建议定位**：`src/app/ExtensionShell.tsx:60` 的 `<nav ... hidden>`（导航被硬隐藏），以及 `src/features/chat/ChatShell.tsx:750-790` 把「任务/页面源码/设置」放进 ActionMenu。

## [P2] 历史抽屉打开后，头部两组按钮精确重叠，出现两个「新建会话」、两个「更多…」

- **现象**：点会话标题打开历史抽屉后，抽屉自己的 header（返回对话 / 新建会话 / 更多历史操作）与聊天 header（会话标题 / 新建会话 / 更多对话操作）在**同一位置叠在一起**，命中测试里能同时看到两组按钮：
  - `会话标题：打开历史与重命名 ∩ 返回对话 = 24x32px`
  - `新建会话 ∩ 新建会话 = 28x28px`（完全重叠）
  - `更多历史操作 ∩ 更多对话操作 = 28x28px`（完全重叠）
  - `document.querySelectorAll('button[aria-label]')` 重复项：`新建会话` ×2、`切换到 …` ×2、`会话操作：…` ×2
  - 抽屉打开时按 Tab：焦点顺序先走列表项（1→4），再跳到 header 的返回/新建/更多（5→7），再跳到搜索框（8），再回到列表（9…），**焦点在抽屉内绕圈但没有被限制在抽屉内**（`focusables.total=32，inChatShell=32，inDrawer=8`）
- **复现**：侧栏点会话标题 → 观察头部；用 Tab 走查。（截图：`104-drawer-overlaps-header.png`、`105-drawer-tab-order.png`）
- **期望**：抽屉打开时对下层聊天 header 设 `inert` / `aria-hidden`，或干脆复用同一个 header 只替换按钮组；抽屉内做焦点圈闭（focus trap），Esc 关闭后焦点回到标题按钮。
- **建议定位**：`src/features/chat/ConversationMenu.tsx` 的头部渲染 + `src/features/chat/ChatShell.tsx:660-800`（两者各自渲染 header 操作）。

## [P2] 「确认执行页面」提示条把关键说明压成 100px，用户读不到为什么被拦

- **现象**：目标页 ≠ 当前浏览页时，composer 上方出现提示条，长句「当前浏览页面与任务目标不同，请确认执行页面。」的 `span` 只有 **100px** 宽（`scrollWidth 264`，`overflow:hidden + ellipsis + nowrap`），实际只能看到约前 10 个字，且**没有 `title` 属性**，无法悬停看全文；两个按钮占了 130px + 82px。提示条本身与 composer 之间只有 0px 间距（`noticeBox bottom=697`，`composer top=741`，中间是 page-context 行），视觉上像被挤扁。（截图：`134-confirm-notice-measured.png`、`132-confirm-notice-clipped.png`）
- **量化证据**：`noticeBox=[12,669,336,28]`，`span clientW=100 / scrollW=264`，`max-height:32px`（`src/styles/surfaces.css:4350-4378`），`titleAttr=null`
- **期望**：允许提示条换行成 2 行（`max-height` 放宽 / `white-space: normal`），或至少给 span 加 `title`；两个动作按钮文案对齐（「在 X 上执行」vs「切换到当前页」语义差别要说明）。
- **建议**：`src/features/sidepanel/SidePanelChat.tsx:1428-1440` + `src/styles/surfaces.css:4350-4377`。

## [P2] 内部页空态仍展示 4 个「快速开始」模板，点击后自带一段重复的报错文本，Enter 无反应

- **现象**：在扩展内部页/`chrome://` 页打开侧栏，空态照常给出「总结这个页面 / 帮我填写表单 / 翻译成中文 / 提取页面数据」4 个 chip。点「总结这个页面」会把文本填进输入框，同时页面上出现**同一条长文案两次**（`[role=alert]` 与 `.wa-message-notice` 内容完全相同：`浏览器内部页不支持页面读取与操作。…`）；再按 Enter 无任何反应。而目标 chip 上的警示只是一个 12×12 的 `role=img` 图标，主信息藏在 `aria-label` 里。（截图：`145-fresh-tab-on-internal-page.png`、`146-template-chip-on-internal-page.png`）
- **期望**：内部页上应做**空态替换**（不要展示只能失败的动作），或者把 chip 置灰并在点击时给出「当前页面不可用，打开普通网页后重试」的一条清晰提示；同一条错误不要渲染两份。
- **建议定位**：`src/features/sidepanel/SidePanelChat.tsx:1530-1540`（chip 警示只有图标）、`1425-1470`（`isUnavailableError(error)` 与 `unavailablePageHint` 双路渲染同一条文案）。

## [P2] `Alt+Shift+W` 打不开侧栏：manifest 的 suggested_key 在本机全部未绑定

- **现象**：`chrome.commands.getAll()` 返回 `_execute_action`/`open-side-panel`/`toggle-agent` 三条命令的 `shortcut` 均为空字符串；`chrome.sidePanel.getPanelBehavior() = {openPanelOnActionClick:true}` 正常，所以**只能点工具栏图标**打开侧栏。xdotool 向浏览器窗口发 `alt+shift+w` 无任何反应（对照：`ctrl+t` 可正常新开标签页，说明按键注入本身有效）。
- **复现**：新 profile 加载扩展 → `chrome://extensions/shortcuts` 或 `chrome.commands.getAll()` 查看。
- **期望**：若产品在文档/设置页承诺 `Alt+Shift+W`，应能实际生效（suggested_key 只有在"全新安装且无冲突"时才被 Chrome 采纳；`--load-extension` 场景常见不生效）。建议：设置页「快捷键」明确区分「建议值」与「当前生效值」，并提供一键打开 `chrome://extensions/shortcuts` 的引导。
- **建议定位**：`apps/extension/wxt.config.ts:66-75`、`src/features/settings/ShortcutsView.tsx:205-215`。

## [P2] 320px 窄侧栏：任务标题与提示文案被截断，且没有全文 tooltip

- **现象**：320px 下任务列表行标题 `用一句话说明这个网页是做什么的。不要点击…`：`strong scrollWidth=273 > clientWidth=259` 溢出；`button[title]` 只有 URL，**没有会话标题的 tooltip**，用户无法得知被截断的完整任务名。同类截断还有 240px 下的目标 chip（`当前页面 · Web Assist 扩展页面 175>164`，240px 已低于侧栏实际最小宽度，仅作参考）。（截图：`116-tasks-320.png`、`115-chat-240.png`；运行中队列卡见 `141-tasks-with-queue.png`）
- **期望**：行标题加 `title={完整标题}`（优先取会话标题）；或允许两行（已有 `-webkit-line-clamp:2` 的样式可复用）。
- **建议**：`src/features/runs/RunList.tsx:60-80`。

## [P3] 其他打磨项

1. **`⋯` 菜单里「更多操作」项高 22px**（其余项 34px），低于 24px 最小点击目标：`box=[135,251,214,22]`。`src/features/chat/ChatShell.tsx` ActionMenu 的次级项样式。
2. **源码视图「搜索源码」按钮 16×28px**（图标按钮宽度仅 16px），位于输入框左侧，命中区偏小：`box=[24,189,16,28]`。`src/styles/r11-data.css:490-505`。
3. **运行中切到别的标签页时，目标 chip 仍写「当前页面 · news.ycombinator.com」**，而活动标签页已是 `en.wikipedia.org`——「当前页面」这个措辞在"目标锁定"场景下会误导；建议改成「目标页面」或「已锁定页面」。（截图证据见会话记录；chip 文本量化值 `任务目标：Hacker News · 当前页面 · news.ycombinator.com`，同刻 `chrome.tabs.query({active:true})` = `en.wikipedia.org`）
4. **「开启页面源码权限」跳转后落点正确但缺少"我在哪"**：跳到设置 → 分类=「扩展」，`页面源码` 分组确实在首屏（`y=277`，高 146）可点，但没有任何高亮/聚焦提示，用户从源码视图跳过来不知道该点哪个开关。建议给目标 section 加一次性 outline 或 `scrollIntoView` + 焦点。
5. **设置页 `API Key` 的「显示」按钮绝对定位叠在输入框内**（`input` 右边 44px padding 已补偿，文本不被遮挡，`overlap=32x32` 属预期设计），但它在 Tab 顺序里紧跟输入框、位置与视觉不符，读屏用户体验略怪；可考虑给输入框 `aria-describedby` 说明该开关。
6. **`.wa-set-body` 在 DOM 中存在两份**（一份 `hidden` 的旧布局、一份活跃），导致自动化与可能的读屏读取到 `没有匹配的设置…` 幽灵文本（`setBodies[0].box=[0,0,0,0]` 但 `innerText` 非空）。虽然视觉不可见，但 `innerText` 泄漏到 DOM 查询路径，建议只保留一份。
7. **草稿在 side panel reload 后保留** ✅（`草稿：不要太长` 在重载后仍在）；但切到内部页时草稿被清空（`taValue: "草稿：不要太长" → ""`），如果该会话仍存在，属于意外丢失，建议核对 `visitedTabs` 的草稿保存时机。

---

## 正向确认（这些做得不错，不要回退）

- **空态**：`有什么可以帮你？` + 4 个带副标题的模板 chip（`总结这个页面 / 提炼要点与结论`）层级清晰，「编辑」可进模板管理。（`05-sidepanel-chat-empty-360.png`）
- **真实任务质量**：3 个真实任务全部一次跑通（HN 页面概况、5 条标题列表、Wikipedia 条目概括），首字延迟可接受，`读取页面内容 · 1 步` 的工具摘要对人可读。（`13-task-done.png`）
- **运行态信息**：`运行中 / 就绪` 状态胶囊、`模型正在思考 · 已运行 2 秒`、composer 占位符切换为 `继续补充指令`、`排队 / 插话` 模式切换、`排队 1 / 当前任务完成后依次发送` 队列卡、`停止任务 → 停止当前任务？已生成的内容会保留 → 确认停止` 两步确认后消息末尾出现「已停止」标记，整条链路清晰。（`120-queued-state.png`、`121-stop-confirm.png`、`124-stop-confirm-dialog.png`、`125-after-stop.png`）
- **运行中锁定目标**：任务运行中切走标签页，侧栏不会把目标切走、不会丢运行状态（只有 P3 的文案措辞问题）。
- **窄宽度**：320 / 360 / 420 三档 DOM 量化检查 0 问题（无横向溢出、无重叠、无对比度不足、无过小点击目标）。
- **Markdown**：313px 宽下表格 `scrollWidth == clientWidth == 313`，包在 `.wa-table-scroll` 内不撑破布局。（`118-markdown-table-360.png`）
- **设置页**：`更改会自动保存` 在 360px 收成 `自动保存`（11px，对比度 7.73:1 达标），分级导航（模型/Agent 与安全/交互/扩展/任务/备份）在 360px 下两行铺满、无溢出。（`107-settings-affix-360.png`）
- **源码视图**：权限未开启时给出「这是默认状态，不是错误」的中性说明 + 明确的开启入口，措辞比早期版本好。（`136-source-view-360.png`；点「开启页面源码权限」后的设置落点：`111-source-permission-click.png`、`144-settings-extensions-category.png`）
- **任务视图**：站点筛选下拉实测可用（`全部站点（3）/ en.wikipedia.com（2）/ news.ycombinator.com（1）`，点选后列表与详情同步过滤）；运行中计数 `运行中 1` 与 `⋯` 菜单里的 `1 运行中` 一致。
- **控制台干净**：全程 side panel + service worker 无 error/warning；`chrome://extensions` 无 Errors。

---

## 总体评价

侧栏的**单会话主流程已接近可用产品**：空态、真实任务、运行态反馈、队列/插话、停止确认、窄宽度布局都合格，四个视图的内容本身也做得完整（任务筛选/站点筛选/详情、源码权限门、设置分类）。问题集中在**状态机与信息架构**这两条纵轴上：

1. 侧栏的"当前目标"状态太脆弱——一个预期内的不可用页（`chrome://`）就能把它推进不可自我恢复的坏态，并且失败是**静默**的（P1-1）。
2. 双面板交接（handoff）在"浏览页 ≠ 任务页"时会把用户正在看的会话切走，观感上等于丢会话（P1-2）。
3. 任务视图已经跨站点了，但标题仍按"当前标签页"取，导致列表大面积「未命名任务」且选中后标题会变（P1-3）。
4. 四个视图没有可见入口，`⋯` 是唯一通路且进入后不能横向切换（P2-1）——这直接放大了上面三条的严重度（用户想绕开坏态时连"回任务列表"都要点三次）。

按当前状态，**不建议宣布侧栏"完成"**：P1 三条都在最常见的操作路径上（切标签页、双开、看任务列表），且 P1-1 会让侧栏在某次"顺手看下新标签页"之后彻底失去发送能力，用户很难自己定位原因。

## 前 5 优先建议

1. **修 P1-1（静默死锁）**：把"内部页/扩展页不可用"与"读取失败"分成两种状态；`browsedTab` 变回 http(s) 时强制清 `loadError`；任何被 `onSend` 拒绝的提交都必须给出可见反馈（会话内错误卡/toast），不允许静默吞输入。这是唯一会造成"侧栏从此无法发送"的问题，优先级最高。
2. **修 P1-2（takeback 切走会话）**：`continueElsewhere` 只转移输入权，不改目标；若产品确实想"跟随当前页"，必须换文案（「切换到当前页继续」）并保留一键回原会话。
3. **修 P1-3（跨站点标题）**：任务视图标题改用全量会话记录（新增轻量 titles 路由或 `agent.list` 的 `scope:"all"`），并固定"同一行标题不随选中变化"。
4. **补 P2-1（四视图入口）**：至少在非 chat 视图显示可见的 对话/设置/任务/源码 切换条，让用户能从「任务」直接去「源码/设置」，不必退回对话再走 `⋯`。
5. **修 P2-2（抽屉头部双重叠）**：抽屉打开时对下层 header 设 `inert` + `aria-hidden`，并做焦点圈闭；顺手消掉重复的 `新建会话`/`更多…` aria-label，否则读屏用户会听到两组同名按钮。
