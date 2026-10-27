# 油猴与 Chrome 扩展 UI 对齐审查（FAB / 面板 / 设置 / 划词浮层）

> 审查日期：2026-10-27 UTC；类别：comparison；方式：本地源码与样式表静态对照。**未启动浏览器、未运行测试、未修改实现、未提交**。
> 结论均为“读到的代码如此”，不代表真实渲染已验收。

## 摘要

两侧共享同一套品牌与设计令牌（主色 `#5747ee`、纸张色、圆角、暗色主题值完全一致），FAB 的 SVG 取景框、状态机类名与动效也基本同源；差异集中在**信息架构**而非视觉语言。

- 已确认的**结构缺失**（扩展没有对应物）：面板内“已选中上下文”状态条、可配置首屏预设模板（含管理入口）、停止前确认、面板不透明度/外观设置。
- 已确认的**行为差异**：页内设置从“完整设置弹窗”变成“精简页面设置 + 跳转完整设置”；浮层 z-index 相对面板的顺序与油猴相反；FAB 的工具角标在扩展里恒显。
- 已确认的**原生改进**（有意差异，不应回退）：一体化 Composer 卡片、移动端 bottom-sheet、窗口边缘吸附与安全区、对话框语义、导出入口前移。
- 版本基线不同：油猴 `0.83.0`，扩展 `0.81.2`。部分缺口可能是上游近期新增，需产品确认“补实现”而非“回退”。

## 范围与方法

| 项 | 值 |
| --- | --- |
| 油猴 | `/root/web-assist-server/userscript/tampermonkey.web-assist.js`，`SCRIPT_VERSION = "0.83.0"`（:287），SHA-256 `da60515d…311`，Server HEAD `7ad6548`，工作树干净 |
| 扩展 | `/root/web-assist/apps/extension`（`package.json` version `0.81.2`），HEAD `7c578d7`，**工作树有 29 个未提交修改**，本报告针对所读工作树而非纯 HEAD |
| 方法 | 逐文件读取 TSX/CSS 与油猴模板/样式字符串，按模块建对照表；行号均为本次读取位置 |
| 未做 | 截图、真机交互、e2e、单测、类型检查、性能与跨站点验证 |

两侧共同的挂载前提：扩展经 WXT `createShadowRootUi`（`entrypoints/content.content/index.ts:72`，`zIndex: 2147483642`）挂 open Shadow DOM；油猴是 `#webassist-root`（z 2147483640）+ FAB 独立 **closed** Shadow DOM（`:66908-66915`）。后文所有 z-index 比较都在各自 shadow host 内的层叠上下文成立。

---

## 1. FAB 悬浮球

### 1.1 同源部分（可直接视为已对齐）

| 维度 | 油猴 | 扩展 |
| --- | --- | --- |
| 尺寸 / 层级 | 64×64，`z-index:2147483641`（:66913） | 64×64，`z-index:2147483641`（`page-agent-launcher.css:1-6`） |
| 图形 | 64×64 圆角 18 渐变 `#3B82F6→#1D4ED8`、白色四角、黄色圆心 `#FDE047`、打字三点、完成勾、暂停条（:66893-66901） | 同一套 path/圆/坐标（`PageAgentFab.tsx:236-277`），仅 `useId` 生成渐变 id |
| 状态机 | `data-state` idle/running/waiting/done/error/paused、`data-phase`、`data-outcome`、`data-side`、`data-explain-ready`、`data-hidden-tab` | 同名属性齐全（`PageAgentFab.tsx:174-185`），CSS 选择器一一对应（`page-agent-launcher.css:269-425`） |
| 胶囊 | `.af-pill` 右侧/左侧展开、高 36、圆角 18、`aria-live` | 同结构（`PageAgentFab.tsx:186-201`） |
| 审批角标 | `.af-approval` 左上、`9+` 截断 | 同（`PageAgentFab.tsx:289-298`） |
| Alt 提示 | `data-explain-ready` + `alt.hidden`（:67032） | `holdReady` → `af-alt`（`PageAgentFab.tsx:299-303`） |
| 隐藏标签页 | `[data-hidden-tab] *{animation-play-state:paused}` | 同（`page-agent-launcher.css:429-432`） |
| 提示文案 | “Web 助手 · 点击打开，拖动可移动” | “Web Assist · 点击打开，拖动可移动”（品牌已改名） |

### 1.2 差异

| # | 差异 | 油猴 | 扩展 | 判断 |
| --- | --- | --- | --- | --- |
| F1 | 工具角标是否显示 | `host.toggleAttribute("data-tools", !!view.tools)` 且 `tools.hidden = !view.tools`（:67024、:67028） | `data-tools=""` 写死、`.af-tools` 始终渲染（`PageAgentFab.tsx:177、280-288`） | **P2**：扩展的齿轮角标常驻，油猴仅在有自定义工具时出现；若是有意（扩展总能进自定义工具设置），应在文档说明并去掉死属性 |
| F2 | 面板打开时 FAB | 仅 `setExpanded(true)` 改 `aria-expanded`，FAB 保持原样可见（:67049、:56479） | `data-expanded` → `opacity:0; visibility:hidden; z-index:2147483639; translateY(16px) scale(.9)`（`page-agent-launcher.css:432-445`） | 有意改进（`upgrade.md` 0.81.0 已记录），保留 |
| F3 | 移动端钳制 | `clamp(0, innerWidth-64)`，无顶部/安全区约束（:66936-66942） | ≤640px 时 y 夹到 `[88, vh-84]`、x 夹到 `[20, vw-84]`，并叠加 `env(safe-area-*)`（`PageAgentFab.tsx:150-172`） | 改进 |
| F4 | 胶囊纵向避让 | 仅左右两侧；靠顶时无处理 | `data-near-top`（y<88）时胶囊改到按钮下方（`page-agent-launcher.css:61-64`） | 改进 |
| F5 | Shadow DOM 模式 | `closed` | `open`（WXT） | **P3**：安全/隔离属性不同；open shadow 允许宿主脚本进入扩展 UI 树。若追求与油猴一致的隔离，可评估 closed/自定义宿主 |
| F6 | 无障碍标签 | “Web 助手”/状态文本（:67038-67040） | “打开 Web Assist…”/“隐藏 Web Assist”（`PageAgentFab.tsx:211-213`） | 文案差异，建议统一为品牌新名 |

`data-outcome` 在两侧都被设置但没有 CSS 消费（扩展 `page-agent-launcher.css` 无该选择器），属对称的历史遗留，不构成差异。

---

## 2. 主面板：Header / Empty State / Composer

### 2.1 结构对照

| 区域 | 油猴 | 扩展 |
| --- | --- | --- |
| 容器 | `#webassist-panel` 400×min(70vh,640)，`right:24 bottom:90`，圆角 14，可拖拽 + 右下 resize 16px（:54322、:55180） | `.wa-page-panel` 默认 400×min(640, 70vh)，随 FAB 弹出、`EDGE_GAP=12`、最小 320×360、resize 24px（`panel-geometry.ts:20-79`；`tokens.css:2802-2823`） |
| 头部 | `.pc-header` padding 10/12；logo 24；标题 14px/600、上限 200px；按钮 **min 28px**；顺序：工作台、新建、更多[文件/压缩/设置/Mini]、最大化、关闭（:68238-68321） | `.wa-chat-header` 同 padding/logo；`h1` **固定 170px**；按钮 **min 36px**；顺序：工作台、新建、更多[导出 MD、导出 JSON、文件、压缩、Mini、设置]、最大化、关闭（`ChatShell.tsx:340-518`） |
| 选中上下文条 | `.pc-selection`：`已选中：…` + 清除，`accent-soft` 底、下边框（:54978、:19275-19286） | **无对应组件**；仅有给 Agent 的环境快照（`PageAgentApp.tsx:2664`） | 
| 附件条 | `.wa-attach-strip` 52px 横向缩略条，位于头部下、消息上（:54849） | `AttachmentTray` 移入 Composer 卡片上方（`Composer.tsx:319-329`） |
| 消息区 | `.pc-messages-wrap > .pc-messages > .pc-msgs-content`，padding 12、gap 10，`content-visibility:auto`（:54354-54372） | `.wa-message-scroll > .wa-message-list`，`tokens.css:459-495`；无 content-visibility，改批量渲染 + `wa-history-load` |
| 统计条 | `.pc-stats-bar` 等宽字体 10.5px，默认隐藏（:54553） | `.wa-usage-summary` 4 列 grid + `<details>` 详情（`ChatShell.tsx:644-689`；`tokens.css:2591-2609`） |
| 回到底部 | 右下 28px **实心强调色**圆钮，`.pc-show` 控制（:54517-54520） | 消息流内 `position:sticky` 2rem **描边**圆钮，未跟随即显示（`MessageList.tsx:771-790`；`tokens.css:641-654`） |
| Composer | `.pc-footer` 三列 grid（附件 | 输入 | 操作），附件 38×38 描边，输入 38 高、圆角 10，停止/发送在 `wa-submit-group`（:54548-54629） | `.wa-composer > .wa-composer-card` 单卡：textarea 44 高，底部 toolbar 内嵌附件（32px 无边框）、深度调研、权限、停止/发送（32px，圆角 8）（`Composer.tsx:339-495`；`tokens.css:1289-1410`） |

### 2.2 空状态

| 项 | 油猴 | 扩展 |
| --- | --- | --- |
| 容器 | `.pc-empty-state` 居中，标题 15px/650 “从当前页面开始”，按钮胶囊 min-height 34（:54531-54537） | `.wa-conversation-empty-state` 同标题、同胶囊高度（`MessageList.tsx:448-479`；`tokens.css:570-608`） |
| 快捷项来源 | `chatSettings.starterTemplates` + 末尾“+”管理对话框（:61935-61969） | **硬编码 3 项**：总结当前页 / 提取要点 / 解释页面，无管理入口 |
| 未配置模型的路径 | 发送被拦截后提示 | 快捷项直接打开设置（`MessageList.tsx:463-468`） |

### 2.3 差异清单

| # | 差异 | 影响 | 判断 |
| --- | --- | --- | --- |
| P1-1 | 面板缺 `.pc-selection` 选中上下文条（显示文本 + 清除） | 用户选中页面文本后，扩展面板里既看不到已带入的上下文，也无法在面板内清除 | **P1**：与油猴功能不对等，且 `upgrade.md` 未记录为有意删除 |
| P1-2 | 首屏预设模板不可配置、无“+”管理 | 油猴可按用户维护快捷指令；扩展固定三条 | **P1/P2**：功能缺口，需产品确认是否纳入 |
| P1-3 | 停止无确认 | 油猴 `openConfirm("确认停止当前任务？…")`（:68433-68445），扩展 `onClick={onStop}` 直接停（`Composer.tsx:421、432`） | **P1**：破坏性动作少一道确认，交互不对等 |
| P2-1 | 头部按钮尺寸 28→36px、标题上限 200→170px | 窄面板更拥挤，标题更早截断 | P2 视觉差异（扩展另有 container query 兜底） |
| P2-2 | 导出入口上移到“更多”菜单（上游在设置内） | 结构变化 | 改进，保留；建议在文档标注 |
| P2-3 | 附件区从独立条移入 Composer | 结构变化 | 改进（与卡片式输入一致），但用户在长会话里少了“点击滚动定位附件”的独立带 |
| P3-1 | 回到底部按钮视觉（实心强调 vs 描边） | 一致性 | P3 |
| P3-2 | 统计条从等宽行改为 4 列 grid | 信息密度 | 改进，保留 |

---

## 3. 设置

### 3.1 打开方式（最大结构差异）

| | 油猴 | 扩展 |
| --- | --- | --- |
| 入口 | 面板头部设置按钮 → 页内 `.pc-overlay` + `.pc-settings-card` 完整设置（`openSettings` :64686-64712） | 面板内 `openSettings` 优先打开 **`SettingsShell`**（“页面设置”精简弹窗，z 2147483647），仅“打开完整设置”才跳 `options.html` / 侧栏设置（`PageAgentApp.tsx:2318-2340、4951-4960`；`SettingsShell.tsx:271-478`） |
| 后果 | 单一完整设置面 | 页内只能改界面模式、密度、历史显示、使用统计、指针、通知等少数项；其余需跳转 |

判断：**有意重构**（`upgrade.md` 侧栏/设置章节有记录），但用户从油猴迁移时会发现“面板里改不到模型/服务”。属产品决策，报告只标注差异。

### 3.2 完整设置（Options/侧栏）与油猴对照

| 维度 | 油猴 | 扩展 | 判断 |
| --- | --- | --- | --- |
| 遮罩与容器 | `.pc-overlay` 全屏 `rgba(0,0,0,.4)`，卡片圆角 16、`max-height:85vh`、宽 820（:54716、:54725、:55214） | `.wa-settings-view` 100vh + `--wa-settings-backdrop: rgb(0 0 0 / .4)`，卡片圆角 16、`max-height:calc(100vh-32px)`、`width:min(100%,56rem)`（`surfaces.css:468-562`） | 对齐 |
| 品牌头 | 64px 高、mark 36、名 21px/760、`插件设置`、版本、关闭（:55323-55326） | `min-height:4rem`、mark 2.25rem、`h1` 1.3125rem/760、`插件设置`、`v{version}`、关闭（`SettingsHeader.tsx:19-38`；`surfaces.css:745-786`） | 对齐 |
| 自动保存条 | `.pc-autosave-bar` **通栏**，42px，仅下边框，圆点在左（:55458-55462） | `.wa-save-footer` 42px，但为**描边圆角卡片**，嵌在内容区内（`surfaces.css:3214-3237`） | P3 视觉差异 |
| 搜索/高级/密度工具条 | `grid-template-columns: minmax(180px,1fr) auto minmax(220px,260px)`（:55332） | 同参数（`surfaces.css:623-630`） | 完全对齐 |
| 分类导航 | 7 类：概览/模型/Agent 与安全/交互/自定义扩展/任务/服务与备份（:64176-64185） | 同 7 类、同中文名（`SettingsView.tsx:66-74`；`categoryBySection` :75-93） | 完全对齐 |
| 密度 | compact 600 / medium 820 / spacious 960（:55224-55224+） | compact 45rem(720) / medium 56rem(896) / spacious 57.5rem(920)（`surfaces.css:552-584`） | **P2**：三档宽度均不同，密度切换后的观感与油猴不一致 |
| 配置状态 | 3 列 模型/服务/Google Drive，图标 34（:55346） | 同 3 列同图标（`ConfigurationStatus.tsx:16-60`；`surfaces.css:1139-1181`） | 对齐 |
| 表单栅格 | 标签列 160px（`--pcs-label-column`） | `--wa-settings-label-column: 160px` | 对齐 |
| 扩展子标签页 | `Tools / Skills / System Prompt / JS 脚本 / 记忆`，CSS `repeat(4,…)`（:55402-55406、:68704-68709） | 同 5 项、同 4 列网格（`ExtensionsView.tsx:183-205`；`surfaces.css:2287-2292`） | 对齐（连“5 项塞 4 列”的换行怪癖都一致） |
| 面板外观 / 不透明度 | `pc-panel-opacity` 滑杆 + 实时预览（:68652-68661） | **无 `panelOpacity` 字段与控件**（全仓 grep 为空） | **P1**：功能缺失 |
| 快捷键（划词） | `selTranslateKey/selHighlightKey/selNoteKey`（默认 alt+t/y/n） | 有对应 `shortcuts.translate/highlight/note`（`ShortcutsView.tsx`、`server/config.ts:190`） | 对齐 |

---

## 4. 划词 Selbar 与 Inline 浮层

### 4.1 选区工具条

| 维度 | 油猴 | 扩展 |
| --- | --- | --- |
| 容器 | `.wa-sel-bar` fixed，z **2147483645**，行内 gap 4，padding 3/4，字号 12，圆角 8（:55070-55073） | `.wa-selection-toolbar` fixed，z **2147483001**，`width:min(20rem,…)`、`min-height:2.75rem`、居中，radius `--wa-radius-sm`（`tokens.css:2863-2906`） |
| 动作 | 高亮、注释、翻译、问 Agent、朗读（朗读按 server `tts` 能力显隐，:43505-43534） | 高亮、添加批注、翻译、问这段、朗读（朗读始终显示）（`selection-toolbar.tsx:8-60`） |
| 图标 | 内置 SVG（highlight/messageSquare/globe/chat/volume） | Lucide（Highlighter/PenLine/Languages/MessageSquareText/Volume2） |
| 标签 | 每项 icon+文字 | 高亮/批注/朗读仅图标 + `data-tip` 即时 tooltip；翻译/问这段保留文字（`tokens.css:5018-5045`） |
| 定位 | 以**鼠标落点所在文本行**为锚（`caretRangeFromPoint`），左对齐、gap 6、上方优先（:43599-43601、:43630-43707） | 以选区包围盒**中心**为锚，`top<220` 翻到下方，左侧对齐宽 320（`floating-position.ts:11-27`；`PageAgentApp.tsx:1152-1158`） |
| 入场 | `wa-fade-up-in .16s`（:55188） | 无入场动画（tokens 中未见 selbar animation） |
| 语义 | 无 `role` | `role="toolbar"` + `aria-label=选中文本：…` |
| 站点接管 | 有 hold-to-explain 手势抑制与快照 TTL 1500ms（:4502、:43609-43628） | 仅 `hostSelectionBySite` 开关抑制（`PageAgentApp.tsx:4380`） |

结论：动作集合对齐（朗读门控不同），**锚点算法不同**：长选区/多行选区时油猴贴着鼠标所在行，扩展贴包围盒中心，体感会明显不同（P2）。

### 4.2 Inline 浮层

| 维度 | 油猴 `.wa-inline-chat` | 扩展 `.wa-inline-agent` |
| --- | --- | --- |
| 尺寸/层级 | 560×420，z 2147483645（:55136） | 默认 320×280，最大 640，可拖拽 resize，z 2147483001（`tokens.css:3050-3061`；`PageAgentApp.tsx:515-535`） |
| 语义 | `role="region" aria-label="Inline Agent"`（:45133-45134） | `role="dialog" aria-modal="true"`（`inline-agent.tsx:275-280`） |
| 标题 | “问 Agent” | “选区对话，不是当前主会话”（更明确，属改进） |
| 头部动作 | 打开主会话 + 关闭（:45135） | 打开主会话（仅在有结果时）+ 关闭（`inline-agent.tsx:304-322`） |
| 选中文本条 | `.wa-inline-sel` 11px 单行省略（:55145） | `.wa-inline-selection` 单行省略 + hover title（`tokens.css:3123-3133`） |
| 消息体 | `.wa-inline-msgs` 自绘气泡（:55148、:55155-55156） | 复用完整 `MessageList`（工具卡、审批、错误、排队都在内）（`inline-agent.tsx:350-400`） |
| 回到底部 | 独立 24px 圆钮（:55160-55163） | 由 `MessageList` 的 `.wa-scroll-to-bottom` 提供（容器 `max-height:18rem; overflow:hidden`，`tokens.css:3277-3282`） |
| 与主面板关系 | 单 Agent 布局下打开面板会 `hideInlineChat()`（:56462） | `avoidMainPanelOverlap` 把浮层挪开而不是隐藏（`PageAgentApp.tsx:515-535`） |
| 输入区 | 三列：附件 | 输入 | 操作（含深度调研/权限/停止/发送）（:55139-55145） | 同三列（`tokens.css:3151-3160`；`inline-agent.tsx:590-660`） |

### 4.3 翻译卡（顺带核对）

`wa-xlate-card`：油猴 340px、`max-height:60vh`、z 3645（:55096）；扩展 416px 默认、min 280 / max 600、radius .75rem、z 2147483001（`tokens.css:3286-3300`）。结构与分节一致，尺寸与层级不同。

---

## 5. 层级（z-index）总表

| 元素 | 油猴 | 扩展 | 相对关系 |
| --- | --- | --- | --- |
| 根 | 2147483640 | 2147483640（shadow host 2147483642） | 一致 |
| FAB | 2147483641 | 2147483641 | 一致 |
| 面板 | 2147483641 | 2147483642 | 扩展更高 |
| 选区/Inline/翻译浮层 | 2147483645 | **2147483001** | **相对面板的顺序相反** |
| 页内设置 | 2147483646 | 2147483647（SettingsShell）/ 页面级 `wa-settings-view` | 扩展最高 |
| 会话下拉 | 2147483647 | 弹层类 2147483647 | 接近 |
| 确认弹层 | 2147483648 | 2147483647 | 扩展无独立最高确认层 |
| Toasts | 2147483648 右上 | 2147483004 左下 | 位置与层级都不同 |

油猴在源码里显式写了层级契约（:54216）：`root < fab/面板 < 回到底部 < 浮层 < 弹窗 < 下拉 < 确认 < toasts`。

扩展的实际顺序是：浮层（3001）**低于**面板（3642），即面板会盖住选区条/Inline/翻译卡。这是 **P2** 级差异：
- 若浮层定位在面板覆盖区域，扩展里会被面板遮住；油猴不会。
- 另：扩展的 `SettingsShell` 与 `Select` 弹层同为 2147483647，靠 DOM 顺序决胜；设置内的下拉没有被单独抬高，属潜在风险（P3）。

---

## 6. 问题清单

### P1（功能/交互不对等，建议确认后补）

1. **面板缺选中上下文条**：油猴有 `已选中：…` + 清除（:19275-19286、:54978），扩展无 UI，仅把上下文交给 Agent。
2. **首屏预设不可配置**：油猴 `starterTemplates` + “+”管理对话框；扩展固定 3 条硬编码 chip。
3. **停止无确认**：油猴弹确认框；扩展立即停止（主面板与 Inline 皆然）。
4. **面板外观/不透明度设置缺失**：油猴有 `panelOpacity` + 预览；扩展无该字段。

### P2（明显偏差，建议排期）

5. **浮层 z-index 低于面板**，与油猴相反；面板覆盖处浮层不可见。附带：toasts 位置/层级不同。
6. **FAB 工具角标恒显**：`data-tools=""` 写死、按钮常渲染；油猴按 `view.tools` 门控。
7. **设置密度三档宽度不一致**（600/820/960 vs 720/896/920）。
8. **选区工具条锚点算法不同**（鼠标行 vs 包围盒中心），长选区体感差异明显；同时缺入场动画、朗读未按能力门控、动作文案（注释/问 Agent vs 添加批注/问这段）不同。
9. **页内设置降级为精简面板**：面板里改不到模型/服务等主要项，需跳转；与油猴“面板内完整设置”不对等（可能为有意设计，需产品确认）。
10. **自动保存条样式**：通栏 bar → 描边卡片。

### P3（细节/一致性）

11. 头部按钮 28→36px、标题上限 200→170px。
12. 附件区从独立缩略条移入 Composer，失去“点击定位附件”的独立入口。
13. 回到底部按钮：实心强调色 28px vs 描边 sticky 2rem。
14. Inline 默认尺寸 560×420 → 320×280；`role=region` → `role=dialog aria-modal=true`（若无焦点陷阱，`aria-modal` 语义偏强）。
15. FAB shadow DOM `closed` → `open`，宿主脚本可达扩展 UI 树。
16. 翻译卡 340→416px。
17. `data-outcome` 两侧都设置但都无样式消费（对称遗留）。

---

## 7. 已确认的原生改进（不应回退）

这些差异与 `upgrade.md` 记录一致，属“原生实现优于油猴妥协”，保留并在文档中显式标注：

- **一体化 Composer 卡片**：`focus-within` 外发光、32px 工具栏、卡片内附件与权限，替代三列 grid 孤岛。
- **移动端 bottom-sheet**：`≤480px` 变手势可拖的 sheet（`--wa-sheet-height`、`data-sheet-dragging`、320ms 入场），替代油猴固定 80vh 全宽。
- **面板几何**：按 FAB 弹出、视口钳制、`MIN 320×360`、拖拽/缩放几何实时 1:1（`data-interacting` 关闭过渡）。
- **FAB 打开面板即退场**，窄屏安全区约束、`data-near-top` 胶囊避让。
- **无障碍**：工具条 `role=toolbar`、Inline `dialog`、关闭/停止均有明确 `aria-label` 与标题。
- **导出入口前移**（Markdown/JSON 在头部菜单），Inline 复用完整消息渲染（工具卡/审批/排队）。
- **设置页信息架构保留上游 7 分类与 5 子标签**，搜索/高级/密度工具条参数逐字对齐。
- **设计令牌与暗色主题值与油猴完全一致**（`#5747ee`、`#fdfdff`、`#222534`、`#393d4f` 等），视觉语言没有分叉。

---

## 8. 未验证边界

- 全部结论基于源码/CSS 静态阅读；**未在真实 Chromium 中渲染比对**，像素级尺寸、字体回退、`@container` 实际触发点均未实测。
- 扩展工作树有 29 个未提交修改，本次读取的是工作树，不是可复现的单一提交；若需交叉评审，应固定 commit 后重跑。
- 未验证：站点 CSS 冲突、OOPIF 内浮层定位、移动端安全区实机、暗色模式下浮层与面板的对比度。
- 版本差（0.83.0 vs 0.81.2）意味着上游较新的功能可能尚未移植；P1-2、P1-4 需先确认是否为“上游新功能”再决定补实现。

## 9. 建议的下一步

1. 产品确认 P1 四项：上下文条、首屏预设、停止确认、面板不透明度——补实现或写入“有意不做”。
2. 修正 P2-5 层级：把选区/Inline/翻译浮层提到面板之上，并建立与油猴同构的注释化层级表（含确认层、toasts）。
3. P2-6 工具角标改为按能力/开关门控，或删除死属性并说明常显理由。
4. P2-7 对齐三档设置宽度（建议直接沿用 600/820/960）。
5. P2-8 评估把选区工具条锚点改为“鼠标行优先、包围盒兜底”，与油猴手感一致。
6. 补一次真实浏览器对照：FAB 各状态、空态、窄屏 sheet、浮层与面板重叠、设置密度三档截图各一张，附到本文件。
