# Chrome 原生增强

## 性能优化、技能录制与 CI 门禁修复（0.90.23，2026-11-22）

- **性能与交互优化（0.90.15–0.90.20）**：补齐侧栏会话草稿防抖合并、Trace/MessageList 记忆化与 1s 计时器隔离、流式 Zod 预过滤、IndexedDB 增量落库、轻量历史列表摘要与后台历史搜索，并修复流式结束自动贴底与设置页 `API Base` 输入框宽度及字段排版细节。
- **操作轨迹与技能录制（0.90.8–0.90.14）**：新增 `/record` 技能录制浮条、操作指针轨迹与文档作用域隔离、后台标签页支持以及按需重建导出请求。
- **CI 门禁同步（0.90.21）**：修复 `MessageList` 与 `page-source/routes` 的 Biome 检查，将 `r11-chat.css` 中离散 `6px` 圆角收敛至 `--wa-radius-sm`，同步按钮数量审计基准（368）与 `upgrade.md` 版本校验规则。

## 移除 Apps 连接运行时（0.90.0，2026-11-20）

- **整体删除 Apps runtime**：设置「服务与备份」里的「Apps 连接」卡连同整个功能链一并移除——`features/apps/`（连接存储、OAuth、操作注册表、journal、Google Drive connector、工具适配，13 个文件约 5500 行）、`AppsView`、RPC 路由（`apps.*` 10 个方法）与 contracts 的 `apps.ts`。判断依据：所谓「Apps」实际只有 Google Drive 一个连接器，名不副实；Drive 在本产品中的定位是备份备选（`features/drive/` 独立链路，未受影响）而非 Agent 操作对象；且 Google Drive 全量操作权限事实上无法获取，本项目只申请 `drive.file` 用于保存/恢复配置。
- **Agent 不再获得 Apps 工具**：`background.ts` 摘除工具发现（`listAppsTools`/`listAppsToolDefinitions`）、解析（`createAppsToolResolver`）与审批回收接线；`drive_*`/`apps_*` 工具随之消失。`ToolApprovalContextSchema` 移除 `apps_operation` 变体——该功能从未可激活（无 OAuth 配置无法连接），不存在需要兼容读回的历史审批上下文。
- **遗留数据清理**：后台启动时一次性清除 `chrome.storage.local` 中的 `wa_apps:v1:*` 键（连接、OAuth profile、操作日志），不留无用凭据。
- **保留**：Drive 备份（`DriveView`、`features/drive/`）、Server、Remote Control、本地备份均不受影响。
- 回归：contracts/extension typecheck 通过；触达区域单测通过；`Build 0.90.0` 成功；`settings.spec.ts` e2e 3/3（services 分区清单同步移除 `apps-runtime`）。

## Remote Control 升级至 WebSocket 复用通道、SSE 流、结果回传与会话 RPC（0.90.0，2026-11-20）

- **告别油猴时代的 Per-Tab HTTP 轮询**：原生 Chrome 扩展后台（`RemoteControlWsClient`）现通过单一 WebSocket 复用通道（`/web-assist/api/remote-control/ws`）与 `apps/server` 保持连接，连接时发送 `client.hello` 并对 Tab/Document 变更做增量同步（`endpoint.upsert` / `endpoint.remove`），搭配 25s 心跳维持 MV3 Service Worker 活跃；异常断线保留 90s TTL 宽限期以支持 Worker 重启无损恢复，并保留 HTTP `/pull` 作为自动降级与 `chrome.alarms` Outbox 兜底。
- **一次性的短效 Ticket 鉴权**：新增 `POST /web-assist/api/remote-control/ws-ticket`（30s TTL 一次性票据），避免浏览器原生 `WebSocket` 建连时将长期静态 Token 暴露在 URL Query 中。
- **外部 Agent 实时订阅、结果回传与按需会话查询**：Server 新增 `GET /web-assist/api/remote-control/tasks/:taskId/stream`（SSE，支持状态跃迁与 `task.delta` 推送）以及 `GET /web-assist/api/remote-control/clients/:clientId/conversations` / `/:convId`（通过 WS `rpc.call` / `rpc.result` 按需查询扩展本地 IndexedDB 会话列表与消息历史）；扩展侧 `RemoteControlCoordinator.recordTerminal` 在任务完成时自动提取最后一条 Assistant 回复写入 `result`（上限 64 KiB）。

## 会话菜单导出/管理行不再拼接会话标题（0.89.2，2026-11-20）

- 历史会话 `⋯` 菜单里的「导出会话」「管理会话」是纯图标行，`ActionMenu` 会把可访问名直接印成可见文字。原标题形如「导出会话 页面内容翻译成中文 的最新请求」，把菜单撑出面板右缘，正文被裁得只剩半句。行内标签收敛为「导出会话」「管理会话」——菜单触发器已有「会话操作：〈标题〉」提供上下文，行内不需要再重复一遍标题。
- 「查看请求」「重命名」「删除」等行不动：「查看请求」自带可见短文字，「重命名/删除」标题在窄面板里仍可读（超出时省略号收尾），且删除确认条需要标题确认目标。
- 回归：`ChatShell.test.tsx`、`SidePanelChat.test.tsx` 与 `trajectory.spec.ts` 的断言同步改为短标签；受影响单测 228/228 通过。

## 侧栏历史会话的时间标识（0.89.1，2026-11-20）

- **分组标题从「淡灰小字」变成真正的日期带**：原来 `今天 · 2026年11月20日` 用 `--wa-ink-faint`（对纸面 2.62:1，低于 AA 4.5:1）12px/500 渲染，且没有背景、没有分隔，在列表里只是一行更淡的字，看不出这是分组。现在改成 `--wa-ink` 12px/600 + 上下留白 + `--wa-line-subtle` 下边框 + 纸面底色，形成一条可见的色带。
- **日期带在自己那一天内吸附（sticky）**：滚动时当天标题停在列表顶部，直到被下一组自然顶走。为此把历史列表按天渲染成 `.wa-r9-history-group` 分组容器（工作台视图仍是扁平列表，不分组）。
- **行内时间不再消失**：鼠标移到任一行时，原规则用 `visibility: hidden` 把 `HH:mm` 藏起来（祖上是给悬浮的操作按钮腾位置）。实测 320/360/420px 下 28px 的操作按钮只压住标题行右侧，从不与时间行相交，隐藏毫无必要——而它正好抹掉了每行唯一的时间线索。该规则已删除。
- **行内时间改用 `--wa-ink-soft`**（4.83:1，AA 达标），不再是 `--wa-ink-faint`。域名 chip 保持原样以维持层级。
- 回归：新增 `history-date-cues.test.ts`（禁止出现隐藏 `.wa-conversation-time` 的规则、时间必须用 `--wa-ink-soft`、日期标题必须 sticky 且不透明、`surfaces.css` 不得再出现旧的淡化规则）与 `ConversationMenu.title.test.tsx` 的分组结构断言；真实 Chromium 下量过 320/360/420px 明暗两态的吸附位置、色值、横向溢出。

## 全面收敛至 Side Panel 主界面与极简页内浮层（0.89.0，2026-11-20）

- **单主界面架构收敛（彻底告别油猴页内聊天妥协）**：油猴脚本因没有原生侧边栏被迫在网页内注入完整聊天面板、Mini HUD、Inline Agent 卡片与跨表面编辑交接（EditorHandoff）。原生 Chrome 扩展现将完整 Agent 对话、历史、任务、设置、摘录库与受保护填写统一收敛到原生 **Side Panel**，彻底移除 `PageAgentApp`、`MiniHud`、`InlineAgentCard`、`EditorHandoff` 及面板外观设置，Content Script 体积与网页 DOM 侵入大幅降低。
- **极简页内浮层（`PageOverlayApp`）与全量阅读体验保留**：网页内仅保留依赖实时 DOM 的轻量能力——极简状态浮标 FAB（基于轻量 `agent.status.summary` RPC，不拉取消息正文）、划词工具栏（高亮 / 批注 / 翻译解释 / 朗读 + 「问 Agent」一键带选区上下文打开侧栏）、`TranslationCard`（完整承接 `0.88.21` 的复制/朗读头部操作、非模态与锚点矩形缓存防跳位、重叠内容统一仲裁与共享候选切换栏 `OverlapCandidateBar`、单卡互斥、窄屏自动隐匿侧边锚点、跨块分段高亮批注及选区朗读文本预览），以及按住解释（Hold-to-Explain）、框选截图、操作指针与轻量提示；点击 FAB 或 `toggle-agent` 快捷键经 `web-assist.sidepanel.open` 通道在首次 `await` 之前同步调用 `chrome.sidePanel.open`，打开失败时明确给出页内提示而不静默吞错。
- **侧栏直填受保护敏感字段（零 Agent / SW / Storage 泄露）**：当网页自动化触发密码等受保护 `ask_user` 字段时，用户可直接在 Side Panel 的隔离密码输入组件填写，扩展经 `chrome.tabs.sendMessage(tabId, ..., { frameId, documentId })` 直接发往目标文档填表并在 `finally` 立即清空内存明文，填后 DOM 标记 `data-wa-protected-filled="true"` 阻止快照/脱敏器回读；密码明文全程不进 React 持久化状态、不经 Service Worker、不入 IndexedDB、不发给模型，模型仅收到 `provided` / `filled` 布尔回执；协议层预留 `ProtectedSecretReferenceSchema` 以便后续无缝演进本地密钥库直填，同时保留「去目标页填写」入口兼容 Chrome Autofill 与 1Password。
- **侧栏摘录库、跨端框选截图与宽屏只读视图**：`ClipLibrary` 正式迁入 Side Panel 独立「摘录」视图（支持定位滚动回原页、切换高亮色、内联编辑备注、译文续聊与删除）；侧栏「更多操作」支持直接发起当前页框选截图（经 `capture.visible` 与 `web-assist.shell.region-capture` 保存 Artifact 并自动挂入草稿附件）以及打开 `sidepanel.html?mode=tab&runId=...` 宽屏只读长文视图；设置页收敛为「显示页内状态浮标（`fabEnabled`）」与「默认附带当前页上下文（`attachActivePageByDefault`）」。

## 划词阅读与内容交叉全链路 UI/UX 升级（0.88.21，2026-11-20）

- **重叠内容统一仲裁与共享候选切换栏**：打通 V3 标注（高亮/注释）与阅读锚点（翻译/解释/问 Agent）的点击仲裁与单卡互斥；点击任意重叠区间仅打开一张主卡并在顶部提供统一的候选切换栏一键互切，修复部分重叠（A-B + B-C）第二条渲染失败、跨元素多片段命中遗漏与误判自愈导致的批注保存失败，并移除行内 `<mark>` 的 `tabIndex=0` 恢复从高亮内部起手拖选。
- **暗色对比度自适应与下划线语义分层**：高亮改用半透明背景并按宿主文字明度（兼容 `rgb()`/`oklch()`/`lab()`）自适应深浅页高对比渲染；翻译、中文解释、问 Agent 分别采用实线/虚线/点线下划线区分；修正中文选区入口与锚点类型为 `explanation`（星光图标与「解释」标题），并在翻译/解释卡头部补齐「复制」与「朗读」操作、缓存锚点矩形彻底消除流式完成后卡片跳位。
- **批注编辑、Inline Agent 与页面浮层打磨**：修复批注编辑器四色色块被全局 radio 样式覆盖、统一色块顺序并将空注释报错恢复为醒目红色；V3 标注详情改用独立删除确认条并清理滞留状态文案；`InlineAgentCard` 改为非模态（不再静默锁死浮球与宿主页面，且不劫持卡外 `Shift+Tab`）、修正左下角拖拽反向缩放与二次缩放跳位、明确禁用发送态与 420px 回复宽幅；侧边锚点图标过滤滚出视口与顶栏遮挡项、窄屏开卡自动隐匿并修复悬浮删除确认条右缘裁切与外点关闭；选区工具栏与卡片主动避让宿主吸顶顶栏；Toast 计时改为 2.5px 细底进度条、清除退出时「Agent · 待机」闪现，选区朗读条补齐文本预览、无语音精确提示与 `×` 关闭。

## 侧栏优先架构基础：纯对话模式、会话持久化与统一右键 Ask 入口（0.88.20，2026-11-19）

- **Agent-Centric 无绑定纯对话模式**：扩展协议（`AgentRun.contextScope: "page" | "unbound"`）、状态机与后台工作流现支持不绑定特定网页文档的运行。在 `chrome://`、Chrome 扩展商店、PDF 阅读器或扩展自有页面中，侧栏不再阻断发送，而是自动切入纯对话模式并按能力过滤掉依赖页面的 DOM/CDP/截图工具，同时支持同一会话跨轮次在纯对话与普通网页之间自由切换。
- **侧栏按需附带/取消当前页上下文**：在普通网页空闲态下，侧栏目标栏支持一键切换「取消附带当前页 / 附带当前页」，满足纯对话提问与页面协作两种需求。
- **侧栏窗口级活动会话持久化**：通过 `chrome.storage.session` 按窗口记住侧栏当前活动会话（包含纯对话与跨标签任务），关闭重开侧栏或在受限页打开时可自动恢复，不再因切 Tab 丢失主对话上下文。
- **克制的统一右键菜单 + 同步手势拉起侧栏**：右键菜单收敛为单一顶层项 `Ask Web Assist`（覆盖页面、选区、链接与图片四种上下文），点击时在首次 `await` 之前同步调用 `chrome.sidePanel.open({ tabId })` 保留 Chrome 用户手势授权，并通过带 60 秒 TTL 与 `intentId` 去重的 `compose_context` Intent，将右键上下文以可移除引用 Chip 追加到输入框草稿中且自动聚焦（绝不覆盖已有草稿）。`open-side-panel` 快捷键同样在收到 `tab` 时同步直开侧栏。

## 较早对话摘要可收起、可直接回退（0.88.19，2026-11-19）

- 「较早对话摘要」卡片原来是原生 `<details>`：点头部展开后，41 节的摘要会把卡片撑到约 4300px 高（360px 侧栏里可视高度只有 518px），**唯一能收起的那个头部被推到几千像素之外**，用户滚回去也难对上，表现为「点开了收不回」。现在头部是真实按钮，正文限制在 `min(60vh, 420px)` 内独立滚动，头部固定在卡片顶部，收起永远一次点击可达。
- 二级展开同样改为可逆：`展开全部 N 节` 现在会在展开后变成 `收起全部`。此前只能展开，想回到三点预览必须整卡关掉再打开。
- 无障碍：头部使用 `aria-expanded` + `aria-controls`，展开/收起两态各有明确的可访问名称（「展开较早对话摘要」／「收起较早对话摘要」）。
- 回归：`r6-ui` 单测覆盖两级展开/收起往返；`r6-ui.spec.ts` 与 `agent-workflows.spec.ts` 改按可访问名称操作，并断言展开后头部仍在视口内。

## 抽出品牌常量（0.88.18，2026-11-19）

- 新增 `packages/brand`：`PRODUCT_NAME`、`PRODUCT_NAME_SHORT`、`PRODUCT_DESCRIPTION`，加 `product(suffix)` 与 `openProduct(detail)` 两个组合函数。改名现在只改一个常量，扩展与官网同时生效。
- 替换范围：manifest（`name` / `short_name` / `description` / 工具栏标题 / 三个快捷键说明）、右键菜单、页面浮标、通知标题与徽标、设置页与侧边栏设置、欢迎页与四个入口页的 `<title>`、备份导入报错、导出文件名与 Markdown 署名、会话标签、模型系统提示、工具描述与报错、远程控制默认客户端名，以及官网 8 个静态页的标题、页头页脚、FAQ、安装与隐私文案。
- `packages/contracts` 的 `RemoteControlPermissionSchema` 默认 `clientName` 也改用该常量，避免两处默认值各写一遍。
- 入口页的 `<title>` 改由各自的 `main.tsx` 在启动时写入（`document.title = ...`），不再需要在静态 HTML 里重复品牌名。

**刻意不跟随常量**（改名会丢数据或破坏协议）：Dexie 库名 `web-assist:shared-store`、`chrome.storage` 键 `web-assist.*`、运行时消息通道 `web-assist.shell.*` / `web-assist.settings.changed` 等、`--wa-*` CSS 变量与 `wa-*` 类名、`@web-assist/*` 包名，以及扩展的解包目录名（manifest 没有 `key`，解包扩展 ID 由路径推导，改目录名会换 ID 并清空存储）。`apps/website/src/legal/terms.html` 与轨迹格式头 `FORMAT.md` 属法务与归档格式文本，也保持手写。

## 全端 UI/UX 审查修复（0.88.16，2026-11-19）

- **Page Chat 与 Mini HUD**：修复执行轨迹卡片在长摘要下横向溢出裁切与暗黑态禁用发送按钮发白的问题；用量条改为单行弹性排版并防止窄屏截断单位；修复划词上下文栏 `×` 图标 0×0 隐身、停靠按钮地图针误用及工作台搜索框双层蓝环；错误卡区分主次操作、修好左侧红条阴影覆盖并将未注册工具错误与模型配置错误分离；Mini HUD 运行主会话时隐藏重复的被动操作指针状态胶囊（保留行内 Agent 与实时 DOM 工具指示）并避让 `.mini-queued`，滚动回复区增加顶部渐隐与代码块横向滚动阴影。
- **Side Panel 与子视图**：移除更多菜单中冗余的「历史会话」项并将「导出本会话轨迹」归回导出分组，恢复禁用菜单项的置灰视觉；自动保存设置默认无阻断返回（保存中/失败/未提交草稿仍弹窗保护且区分主次按钮）；快捷配置补充内联执行模式切换（启用全局自动执行沿用二次确认）、用量总览开关与实时状态摘要，并修复窄屏下拉选项截断；统一子页返回箭头，页面源码未授权时收敛为单一主按钮引导卡并订阅权限变更实时恢复；任务页与历史页统一标题与自然耗时文案，隐藏窄屏重复详情标题。
- **Options 设置中心、Welcome 欢迎页与划词条**：Options 顶栏改用统一品牌图标，模型表单修复高级字段宽度受限、标签字号突变与双列垂直错位，通用页修复三张配置状态卡 0px 撞边与对话导出间距；Welcome 欢迎页在未配置模型时将「连接模型」提升为高对比主按钮并底部齐平三张示例卡；中文选区「解释」按钮改用星光图标与「翻译」区分。
## 统一的界面尺寸规范（0.88.17，2026-11-19）

调研 Apple HIG、Material 3、Atlassian、Carbon、Primer 的正文规格后确认：桌面密集界面的正文默认 14px，13px 只是紧凑例外，12/11px 属于标签与角标层级。据此写出 [界面尺寸规范](docs/design/ui-scale.md)，并修掉侧栏与页面聊天之间的一组不一致：

- **侧栏整体字号从 13px/1.55 提到 14px/1.6**。原先 `sidepanel-polish.css` 无条件把整个侧栏根字号压到 `--wa-font-sm`，与窗口宽窄无关；拉到 900px 宽仍只渲染 13px，这是「侧栏内容看起来小一号」的根因。密度改由间距承担，不再靠缩字。
- **用户消息气泡 13px → 14px**：用户自己说的话是主内容，不该使用标签字号。输入框文字同样从 13px 提到 14px（两端同步）。
- **头部标题统一 15px**：`surfaces.css` 曾把侧栏标题钉在 14px，而页面聊天是 15px，同时侧栏头部按钮反而更大（32px vs 28px），形成「头重正文轻」。现在标题与字重来自共享 token `--wa-font-title`。
- **权限胶囊文字统一 12px**：页面聊天那边继承了 `.wa-header-button` 的 `font: 15px Arial` 重置，连字体族都串了，同一个控件比侧栏大 3px。现在由共享规则定死；`font-family` 污染一并消除。
- **消息操作按钮统一 36px**：侧栏原本用 32px，同一组「复制/编辑/重生成/朗读/分叉」在两端差一号。
- **删除输入区状态行**：`↵ 发送 · ⇧↵ 换行` 与三种临时状态（等待审批 / 正在启动 / 正在停止）在 placeholder 里已是同样文案，额外一行既重复又在运行中把卡片顶高 22px。该行整体删除，placeholder 成为唯一出口。
- **修复「正在启动任务…」卡住**：run 若在被观测为 active 之前就结束，占位文案会一直显示到 20 秒兜底计时器。现在终态（completed/failed/aborted/uncertain）立即清除。

防回归：新增 `scripts/check-type-scale.mjs`（正文不低于 14px、侧栏根字号不缩水、11px 不得用于正文）与 `e2e/surface-metrics.spec.ts`（两个表面同时测量字号与控件盒，逐项断言相等）。

## 网页选区工具与阅读卡片（0.88.15，2026-11-19）

- 选区工具栏在窄视口自动换行，支持 Tab 进入、方向键切换和 Esc 关闭。注释、解释、翻译与选区问答共用浮层标题栏和实测定位。
- 高亮直接应用，点击文字才打开标注详情。注释使用文字保存按钮，阅读辅助锚点用轻量下划线区分。翻译让译文优先，原文可展开，中文解释使用一致的操作名称。
- 选区问答只复用同一选区的对话，打开空输入框不会留下网页标记。发送或通过更多选项显式保存草稿后可以刷新恢复。
- 朗读界面依据 Web Speech 引擎确认显示暂停或继续，已知不可靠的语音引擎仍可停止。

## 侧栏历史会话显示完整日期（0.88.14，2026-11-19）

- 侧栏历史列表原来按「今天 / 更早」分组、行内写「12:36 / 昨天 / 9月3日」，同一组下的会话跨月跨年时看不出具体是哪天。现在分组标题固定给出完整日期：「今天 · 2026年11月19日」「昨天 · 2026年11月18日」「周三 · 2026年11月12日」，更早的直接写「2026年10月3日」。
- 行内只保留 24 小时制时间（`12:36`），日期交给分组标题，避免窄面板里同一信息重复两遍。`更早` 这个把多天折叠进一组的标签随之删除，每组必定对应一个具体日期。
- 页面面板的工作台视图本来就用 `2026-11-19 12:36` 的完整格式，未改动。

## 去掉输入区快捷键提示与输入区色带（0.88.13，2026-11-19）

- 空闲状态下输入框下方的 `↵ 发送 · ⇧↵ 换行` 提示整行删除，不再占位也不会让输入卡片上方多出一行。主流 Agent 的输入框普遍不显示这行文案，且三种临时状态在输入框 placeholder 里已有对应文字（「先处理上方确认」「正在启动任务…」「正在停止，可先输入下一条」），这一行重复了同样信息。状态行仍然只在停止、等待审批、启动任务时出现；运行中没有额外状态时也隐藏，避免出现一行空白。
- 侧栏在已有消息时，输入区槽位原来整行铺 `--wa-paper-raised`，与内容区的 `--wa-paper-muted` 形成一条横向色带，看起来像被切开的两块。该背景一并删除，输入区回到内容区底色；输入卡片自身的一层描边加投影已足以把它和内容分开。页面面板本来就没有这层色带，两端现在一致。

## 手动朗读无需 Web Assist Server（0.88.12，2026-11-19）

- 侧栏的手动朗读与 Page Chat、网页选区共用浏览器 Web Speech 播放，保留取消、暂停、继续和停止。可用音色由浏览器和系统提供。

## 手动朗读控制（0.88.11，2026-11-19）

- Page Chat、Side Panel 和网页选区支持取消准备、暂停、继续和停止。回复控件位于原操作栏，选区朗读时在页角保留小控制条。
- 在同一个界面播放另一条内容会停止上一条。切换会话、离开聊天界面或隐藏扩展会停止该界面的朗读。
- 网页内使用浏览器朗读，侧栏优先尝试 Server 音频，无法开始播放时使用浏览器朗读。

## 设置入口收敛（0.88.10，2026-11-19）

- Options 集中管理全局设置，侧栏保留常用聊天偏好和分类跳转。打开站点相关设置时保留原网页范围。
- 独立 Options 打开时默认显示高级选项。可随时收起当前页面的高级选项。
- Page Chat 和欢迎页的模型入口直接打开 Options。Page Chat 的更多操作保留「关闭本页 Web Assist」，取消后焦点回到菜单，关闭本页时后台任务继续运行。
- 侧栏和 Options 按实际改动的字段保存 Agent 偏好，避免同时打开时把其他入口刚保存的设置覆盖。
- Page Chat 与侧栏统一压缩的完成和失败反馈，会话命令的迟到结果不会切回已离开的会话。历史菜单使用相同的快照去重、版本和排序规则。

## 去除对话区与输入区之间的横线（0.88.9，2026-11-19）

- 页面面板与侧栏在已有消息时，`.wa-message-scroll-wrap` 底部原有一条 `1px var(--wa-line-strong)` 横线（`14d6f88b` 为「滚动边界可见」加的）。输入卡片本身已经是独立圆角面，这条贯通整宽的分隔线属于多余的视觉噪音，现已删除；首屏（无消息）本来就没有该线，两态视觉保持一致。
- 回归：`chat-chrome-polish.spec.ts` 的断言从「滚动容器底边为 1px 边框」改为断言为 0px，即该线不再回归。

## 侧栏与页面面板的会话能力对齐（0.88.8，2026-11-19）

- 侧栏支持回复朗读、长消息折叠状态保存、未完成任务恢复、最新请求预览和执行轨迹管理。启用用量统计后，两端使用相同的会话统计口径。
- 侧栏历史抽屉直接显示会话，正文搜索命中时显示匹配摘要。

## 通知简化（0.88.6，2026-11-18）

- 侧栏通知不再自动消失，也不显示倒计时；关闭按钮保持可见。开启 Web Assist 的提示不再提供撤销操作。
- 多条侧栏通知最多同时显示三条，其余折叠到计数列表；关闭一条后自动补入较早通知。

## 新生成的助手回复默认展开（0.88.7，2026-11-18）

- 新生成的助手消息保存为展开状态；用户手动折叠/展开的偏好继续生效。旧消息未保存折叠状态时沿用原默认值。

## 界面审查修复（0.88.5，2026-11-18）

逐界面截图审查（页面面板、侧栏、options、欢迎页，明暗与 320–1440px）后修复 10 处：

- **侧栏执行目标的孤立字符**：favicon 缺失时回退取 hostname 首字符，`127.0.0.1` 于是渲染成一个孤立的 `1`，看起来像序号或错字。现在只有真实域名（含字母且带点）才用首字母，IP、localhost 与单标签主机改用中性地球图标。
- **运行态三处重复文案**：同一条进行中的回复里，「等待模型响应」（执行摘要）、「模型正在生成回复」（底部进度行）同时存在，叠加流式正文产生三份同义状态。
- **设置底部暴露内部术语**：侧栏设置固定页脚 `Sync: chrome.storage.local` 改为「设置保存在本机浏览器」，与 options 的用户语言一致。
- **中文安全卡上的英文角标**：`Execution` / `Guardrails` / `Scope` 三个与卡标题重复的英文角标连同样式一并删除，侧栏与 options 同步。
- **描述末字孤行**：安全项描述在 1440px 下把「…仅隐藏视觉反馈」拆成 562 + 28，孤字单独成行；描述改 `text-wrap: balance`，窄面板下两行均衡。
- **深色模式关闭态开关不可见**：深色主题没有 `--wa-settings-switch-off`，options 的开关轨道又借用 `--wa-line-strong`（等同卡片描边，对比约 1.05:1），等于看不见。补深色 token 并让轨道改用专用开关变量。
- **最大输出上限滑块失真**：轨道线性覆盖 1–1,000,000，默认 60,000 只占 6%，稍微右拖就跳到 50 万。改为对数映射（1:1000 比例），默认值落在 79.6%，键盘与数值框行为不变。
- **窄屏分类导航被切断**：430px 下四个分类总宽 583px 被硬裁在「斜杠指令与」，且无滚动提示。窄屏改为换行排版，四项都完整可见。
- **欢迎页窄屏按钮竖排**：≤400px 时「开始使用」逐字折成四行（高 94px）。改为单行不换行。
- **欢迎页行内按钮像表单控件**：正文中「打开 完整设置。」原是一个带 1px 边框的方块打断句子，改为行内文字链接样式。
- **欢迎页缺深色模式**：`welcome.css` 全是硬编码亮色，系统深色下整页亮白。颜色收敛为页面级 token 并补 `prefers-color-scheme: dark` 与 `color-scheme` 声明。
- **页面面板头部控件无层级**：727px 宽时 9 个同权重图标排成一条工具条。在三个窗口控件（迷你条 / 最大化 / 关闭）前加一条分隔线，保留原有 DOM 与全部入口。

审查中确认不是缺陷的两项：「侧栏标题被裁切」实为标题按 12 字上限生成，未发生 CSS 裁切；「停止确认条标题被裁」为截图缩放误判，标题实际完整可见。

## 面板内通知改为覆盖层（0.88.4，2026-11-18）

- 侧栏和页面内面板的顶部通知不再占用布局空间。新增零高度锚点 `.wa-toast-overlay-anchor`：在侧栏的 flex 列（顶部导航 → 通知 → 聊天区）与 ChatShell 内部都不占位，内部 `.wa-page-toasts` 改为 `position: absolute` 浮在内容之上，指针事件只交给通知卡片本身。
- 修复 d7c1f39 引入的回归：通知进入正常流后，一条通知会把 `.wa-chat-header` 和 `.wa-chat-composer-slot` 之间的一切整体下推 62px（实测消息区可视高度 616 → 554）。现在通知出现前后，头部、消息区、输入区的 `top`/`height` 完全一致，通知只是浮在头部下沿。
- 侧栏锚点挂在 `.wa-extension-chat` 之前（顶部导航条之后），因此用 `48px` 让开聊天头部；页面内面板的锚点挂在 ChatShell 内部、头部之后，偏移为 0。`page` / `page-mini` 的 `position: fixed` 通知不受影响。
- `r7-toasts` 的侧栏用例补了「出现通知前后聊天几何不变」断言，并把位置断言从「顶部 32px 内」改为「紧贴头部下沿、且不越过输入区」。12/12 通过。

## 侧栏头部去重品牌标识（0.88.3，2026-11-18）

- Chrome 的原生 Side Panel 标题栏本身就会画出扩展图标，侧栏聊天头部再放一枚同款 24px logo 属于重复。现在侧栏变体不再渲染 `.wa-chat-mark`，`.wa-chat-identity` 里只剩会话标题，标题左缘直接对齐面板内边距；页面内面板（没有浏览器 chrome）继续保留 logo，并保留其在空会话首屏的 30px 放大规则。
- 随之删除只服务侧栏 320–380px 窄宽度的 logo 缩放规则，以及 `surface-language` 里对侧栏 logo 可见性的断言，改为断言侧栏头部不含 `.wa-chat-mark`。

## 侧栏按当前页面发送（0.88.3，2026-11-18）

- 浏览其他标签页时保留打开的会话和草稿。普通发送使用当前浏览页，新建会话也以当前页开始，侧栏只显示一条页面提示。
- 正在运行的任务和排队、插话操作使用已有任务页面。发送时校验页面身份，页面变化导致发送取消时保留草稿。

## 侧栏「更多对话操作」扁平化（0.88.2，2026-11-18）

- 侧栏的 `⋯` 菜单从「一级菜单 + `...更多操作` 二级菜单」收敛为**单层菜单**：历史会话、任务、页面源码、导出本会话轨迹、设置、在页面输入，以及此前藏在二级菜单里的导出 Markdown / JSON、打开文件工作区、压缩上下文，全部并列在一级列表。二级菜单的返回栏、`...更多操作` 入口、右箭头与相关焦点逻辑一并删除。
- 分组仅靠分隔线表达：纯图标行（四个文件类操作）把无障碍名显示为行文字，第一个前面画分隔线，和上方带文字的行分开；跨界面共用同一套 `ActionMenu`，页面面板的窄屏折叠菜单不受影响。
- 移除已无实际作用的「固定到此标签页」菜单项及其回调链（`ChatShell`/`SidePanelChat` 的 `onPinToTab`）。该项只是对已默认启用的标签页重复 `chrome.sidePanel.setOptions({ enabled: true })`，全仓库没有任何地方把某标签页设为 `enabled: false`，因此点击只弹一个成功 toast，不改变任何状态。

## 侧栏跨标签页会话历史（0.88.2，2026-11-18）

- 侧栏统一列出已保存的会话，按更新时间排序，可按标题、域名或正文搜索。长标题单行省略，悬停显示完整标题。
- 来源标签页已关闭时仍可读取会话。

## 输入区提示与设置间距（0.88.1，2026-11-18）

- 页面面板、侧栏和 Inline Agent 的操作提示支持手动关闭和自动收起。任务结束、移除附件或关联页面等条件变化会立即清除对应提示，保留未发送的草稿。
- 关闭关联页面菜单后忽略未完成的查询结果，避免迟到的错误提示和输入框抢焦点。需要用户明确确认的操作保留原有确认流程。
- 重试压缩时清除上一次失败通知，新的压缩进度立即接替。
- 独立设置页的安全卡给执行模式、请求通道与权限开关留出左右内边距，完全访问权限提示框单独留出内边距。

## 浏览器通知

- 原生侧栏打开时，当前浏览器窗口内的普通页面通知集中到侧栏。侧栏关闭时由发出通知的页面显示，任务状态提示只从执行目标页发出。
- 聊天通知移到顶部，倒计时用覆盖整张通知的淡色背景显示。带重试等操作的通知保留在发起界面。

## 安全页三卡化（0.88.0，2026-11-18）

- 「能力开关」区按参考稿收敛为三张卡：执行与权限（三档执行模式 + 完全访问权限 + LLM 请求通道）、工具权限矩阵（DOM 编辑工具组、`run_js`、自动运行与显示类开关，卡内用小节标题分辨）、适用范围（只读说明）。
- 执行模式仍复用既有 `agent.executionMode` 三档与 `window.confirm` 二次确认；矩阵里的每一项都绑定真实持久化字段（`capabilities.*`、`permissions.enhancedControl`、`agent.*`），没有为了对齐样稿新增任何授权或审批行为。
- 参考稿的「信任域名白名单 / 隔离黑名单」与「每次弹窗审批」式动作策略没有对应的持久化与执行能力，因此**不实现**：适用范围卡明确写出这条边界，以及 Chrome 只允许 http/https 页面注入的既有事实。
- 安全卡片使用独立样式，窄屏标签和控件上下排列。权限说明区分始终确认的生命周期 Hook 操作与自动执行可免确认的操作。

## 双设置页参考稿对齐（0.88.0，2026-11-18）

- 侧栏快捷配置和独立设置统一为模型、安全、指令和通用四个栏目；重新对齐两端的导航、卡片、表单和明暗主题。定时任务、轨迹和服务可通过高级选项访问；通用偏好只显示一处 Mini HUD 开关。
- 模型状态、权限、指令和本地数据操作来自扩展实际能力。样稿里的示例模型、连通结果、未接入的采样参数与自动行为不作为产品设置。

## 对话界面与面板快捷键（0.87.9，2026-11-18）

- 浮标靠近页面顶部时，状态提示贴着浮标下沿显示；其余位置仍在浮标内侧显示。
- 完整 Agent 回复将常驻操作集中在该轮回复底部。对话滚动区与输入区增加分界线，侧栏「更多操作」与其他菜单项等高。
- 修正消息操作提示的位置。页面面板输入框在普通和运行状态共用控件尺寸与间距。
- 移除面板不透明度。页面面板快捷键默认设为 `x`，已有快捷键设置继续生效。

## 双设置页精修与返回保护（0.87.8，2026-11-18）

- Side Panel「返回工作台」复用设置关闭确认：保存进行中、编辑器仍聚焦、存在待提交草稿、保存失败或表单无效时不会直接关闭；待保存完成后仍需明确确认。
- 修正扩展设置测试夹具对新页面事件的假设，按目标 Side Panel URL 识别页面，避免首装欢迎页抢先匹配造成误报。
- 收紧 Side Panel 工具执行模式几何断言，按控件实际内容宽度验证 320–600px 三段控件，同时保留标签单行、可见、启用和可点击断言。
- 对并行配置保存统一按未完成请求数保护关闭确认；保存失败时明确提示未保存更改会丢弃，避免把失败误当作全部保存完成。
- 设置 Playwright 51/51 通过；原生侧栏实测 360/480/600px 明暗布局、保存与返回工作台。见 [验收记录](docs/t116-handoff/ACCEPTANCE.md)。

## 设置页移除搜索（0.87.7，2026-11-17）

- 按产品决策移除独立 Options 与 Side Panel 设置页的搜索功能：分类导航 + 语义化分组已经足够定位配置，搜索属于冗余入口。删除搜索框、结果列表、键盘选择、跳转闪烁与 Esc 清除等全部交互，以及 DOM 扫描过滤逻辑；「显示高级选项」与分类键盘导航保留。
- `resizeComposerTextarea` 的 `lines` 测量 API 本轮未动；设置过滤 effect 收敛为只处理分类/高级可见性。
- 附带清理三个样式文件中 36 组搜索专用规则与残留选择器段（含 `:is()` 列表内的搜索项手工摘除），括号配平校验通过。
- 回归：SettingsView 79/79（三个搜索用例改写为分类键盘导航、高级披露与侧栏启动状态），typecheck、Biome（无新增错误）通过；受影响的 5 个 Playwright spec 已同步移除搜索步骤（r2 的搜索跳转用例改为分类键盘恢复用例）。全量 Vitest 与真浏览器复核见本轮提交说明。

## 双设置页参考稿重构（0.87.6，2026-11-17）

- 独立 Options 收敛为居中的设置工作区：顶部状态栏、左侧分类导航与实际配置摘要、右侧完整配置。按参考稿重做卡片/表单层级、明暗主题与窄屏横向导航。
- 全局执行模式改为三张真实可保存的选择卡，分别对应只读、按需确认与自动执行；侧栏继续使用适合窄宽度的同一设置控件。
- Side Panel 设置加入「快捷配置」标题与可见的完整设置入口，分类改为紧凑分段导航；搜索、自动保存、高级项、任务与备份仍可用。两处界面继续复用同一套设置状态和表单组件。
- 参考稿中的域名信任/隔离规则、温度等示例控件当前没有对应的持久化与执行能力，未添加仅有外观的假配置。
- 独立页统一为约 860px 的简洁密度，移除「紧凑 / 适当 / 宽松」切换；旧密度偏好保留兼容读取，但不再改变新版设置页布局。
- 收紧独立页标题、搜索、运行状态与首个配置卡的纵向距离；移除重复的「能力开关 / 执行与权限」标题和分隔线，保留可访问的分组名称。明暗两种主题下复核顶部层次与控制对比度。

## 页面与侧栏交接提示去重（0.87.5，2026-11-17）

- 页面面板失去输入权时只显示输入区下方的交接卡；移除面板顶部无样式的重复状态文字，避免挤乱布局和重复播报。
- 补充页面作为跟随方的回归断言，检查交接状态仅有一处且可从卡片接回输入。
- 消息下方的复制、分叉、重新生成等操作在页面与侧栏中始终显示，不再依赖悬停或聚焦；保留原有行高，避免相邻消息跳动。
- 关联页面达到 3 个时的容量提示在移除一项后立即清除，不再持续占用输入区。
- Agent 回复增加轻量身份标识；用户气泡使用更明确的明暗主题底色和边界，保持原有紧凑尺寸。

## 窄屏布局与关联页面可访问性细节（0.87.4，2026-11-17）

- 320px Side Panel 的简洁欢迎文案与横向快捷操作在输入区上方形成一个整体，避免原先相隔约 318px 的空白；标题栏保留 20px 品牌标识。Side Panel 设置分类改为单行横向滚动，方向键按视觉顺序切换分类。
- `@关联页面` 的候选列表现在与输入框关联，报告展开状态、当前选项和结果数量；从工具栏打开时输入焦点回到输入框，方向键与回车可继续操作。
- options 运行状态卡移除重复徽标并缩短说明，320px 时只保留状态标题与开关；协议选项使用与侧栏一致的「OpenAI 兼容」标签，保持三项等高。
- 隔离 Chrome 加载扩展后复核 320px 的三处界面截图、横向滚动/键盘导航、关联页面选择与请求内容。

## 三处界面的视觉语言收敛（0.87.3，2026-11-17）

- Side Panel 聊天和设置页不再维护独立的黑白/紫色主题值，改用页面面板及 options 共用的颜色、字体和边框语义 token；窄栏仍保留自己的信息密度和布局。
- Side Panel 标题栏加入同一品牌标识（极窄宽度隐藏），首屏快捷操作改为紧凑卡片，与页面面板和 options 的卡片层级一致；聊天画布采用共享的浅色/深色底色。
- 页面首屏快捷卡片、Side Panel 与 options 设置导航沿用同一品牌强调色；暗色选中项使用共享高对比文字色，普通小字对比度不低于 4.5。
- 隔离浏览器对照了三处界面的明暗主题、320/400px Side Panel、设置页及首屏操作，新增跨界面主题/布局回归用例。

## Side Panel 多页面关联与工具栏一致性（0.87.2，2026-11-17）

- `@关联页面` 可连续选择最多三个打开的网页；所选页面显示在当前页面标识下、输入框上方，支持逐个移除。发送新任务时将三个页面的正文一并放入 `relatedPages` 请求上下文。
- 关联页面菜单收紧行距与内边距，长标题和网址保持单行并显示省略号；点击外部、再次点击入口或按 Esc 都可关闭，任务开始时也会收起菜单。
- 运行中仍显示同一组附件、关联页面和权限控件；因排队和插话接口暂不携带页面上下文，关联入口在运行中保留位置但禁用，避免误导。侧栏权限按钮的宽度和表面样式不再因运行状态切换。
- 隔离浏览器加载扩展后验证两页选择、请求内容和 360px Side Panel 的空闲、运行中布局。

## 侧栏跟随语义收敛与会话读取瘦身（0.87.1，2026-11-17）

- **跟随规则收敛为一条**：面板没有自己的会话时跟随正在浏览的标签页；一旦打开了会话，切换标签不再替换面板内容，改为在使用区上方显示「当前浏览页面另有会话」与「切换到当前页」的显式入口。此前是「空闲就跟随、运行/审批/交接/失败时静默锁定」，需要 11 道互相叠加的闩锁才勉强可预期，用户遇到的是「有时不跟随、有时等很久」。`explicitSelection` 与 `isTargetLocked` 在跟随判定中的角色随之删除；`handoff.readOnly` 不再阻断跟随（它只描述输入权归属）。
- **切换标签不再串行等待重查询**：离开旧标签时，历史列表刷新改为后台执行（它是菜单缓存，且是一次全量快照扇出）；等待它曾使每次切换都压在一次完整数据读取之后。
- **`findLatestForTab` 先按运行元数据选目标再取一次快照**：原来对该标签的每个运行都物化一份完整快照；`listForTab` 同样为该标签每个会话装配完整消息。
- **`agent.current` 不再附带上下文用量估算**：该路径原本加载 provider 配置、运行时上下文（10 秒预算）并重新投影整段会话只为算一个 token 估算；打开标签页的等待时间因此被放大。需要估算的调用方（页面面板的用量统计）继续走 `agent.get`。
- **合并重复的目标镜像**：`tabRef` 与 `targetRef` 始终是同一个值，合并为一处镜像。
- 回归：扩展测试 4018 项中 4006 通过；12 个失败在改动前后**逐用例名完全一致**（sidepanel-layout 5、research 3、SidePanelChat 4），均为既有基线问题，与本次改动无关。typecheck 通过，改动文件 Biome 无错误（保留仓库既有 warning）。
- 已知未做：`visitedTabs` 内存会话缓存与两套确认状态机（跨标签 `confirmation` / 同标签导航 `retarget`）的合并属于后续工作；上述 12 个基线失败（DOM 跨用例残留导致 `Found multiple elements`、enqueue 调用签名）未在本轮处理。

## Mini HUD 输入条多行判定（0.87.0，2026-11-17）

- 修复长长草稿在迷你条里纵向溢出被裁切（文字压在圆角边界外、工具栏错位）：多行判定原来在**渲染期**比较 `scrollHeight > clientHeight + 2`，但 `resizeComposerTextarea` 已在 layout effect 里把 textarea 高度调到刚好容纳内容，比较双方被抹平后永远是「单行」，输入条一直钉在 44px 胶囊上。现在判定改用 `resizeComposerTextarea` 返回的 `lines`（同一次测量里的换行需求），删除回单行时正常回到胶囊。
- 附带修掉测量本身的隐藏缺陷：`.mini-composer` 打开 `interpolate-size: allow-keywords` 后，textarea 的 `transition: height` 会把 `40px → auto` 变成真动画，动画中途读 `scrollHeight` 得到的是被撑住的旧高度（单行草稿读成 40px 两行）。测量期间临时禁用该元素的 `height` 过渡，测完复原。
- 回归测试：MiniHud 新增「已 resize 贴合（scrollHeight == clientHeight）后仍能识别两行」与「单行保持胶囊」；helper 新增 `lines` 单测（含过渡动画中途测量的复现）。真浏览器验证：长草稿 → 109px 多行卡片且 textarea 完整落在容器内（PASS），删回单行 → 44px 胶囊（PASS）。

## 流式输出全链路节流（0.86.9，2026-11-17）

- 修复 Agent 吐字期间面板进程 CPU 饱和（真实生产构建 + 本地 fixture 实测 110–126%，GC 占采样 40–67%）：根因是每个 SSE delta 触发三级全量放大——整条消息 Dexie 重写 + run 事件/全量 AgentRun 广播、页内面板无节流的全量快照重拉、MessageList 全列表重渲染且每条消息全文重跑 markdown 解析（react-markdown v10 组件无内部 memo）。
- 三层修复：`runAgent` 的 `assistant-stream` checkpoint 改为 120ms 前沿节流（轮末 `assistant` 终稿复用同一消息 id，跳过的中间态不会丢失）；新增 `createRunUpdateCoalescer`（120ms、按 runId 去重、dispose 后不投递），页内面板订阅接入，与侧栏既有合并 flush 对齐；`CollapsibleAssistantContent` 按 id/updatedAt/status/content/reasoning/collapsed memo 化，历史消息不再因无关 flush 重解析，流式消息内容同步限频 250ms（前沿 + 单个尾随定时器，结束立即呈现终稿）。
- 回归测试：agent-core 60 个快速 delta 只落 1 次流式 checkpoint 且终稿完整；coalescer 窗口去重与 dispose 单测；MessageList 以 mock SafeMarkdown 计数断言历史消息仅解析 1 次、流式 20 帧 ≤2 次同步、结束呈现终稿。
- 验证：agent-core 319/319；extension 全量 3999 通过（12 个失败均为 HEAD 基线既有：sidepanel-layout 真浏览器 5、research 3、SidePanelChat 4）；typecheck、Biome（改动文件无新增错误）、生产构建通过。同回路实测：渲染进程 CPU 110–126% → 44–59%，扩展 SW 40–54% → 16–20%，主线程工作量从超过流时长（2.3–2.7s/2.0s）降到不超过流时长（1.7–2.2s/2.1s），吐字不再落后于流速。后续可选：把整条消息条目提取成 memo 组件、快照 revision 增量协议。
## 侧栏输入区控件跨运行态统一（0.86.10）

- 原生侧栏的输入工具栏在空闲与任务运行中保持同一套控件规格：附件按钮、权限胶囊、发送圆钮和停止圆钮不再因运行状态改变大小、底色或是否显示文字。此前运行态被整段重写成 44×44 触控档并隐藏标签，工具栏高度从 36px 跳到 44px，视觉上像换了一套控件。
- 44px 触控目标仍只属于页面内抽屉与触控界面；侧栏在 280–400px 宽度下保持 32/34px 的桌面规格。停止按钮改为与发送按钮同尺寸的中性圆盘，悬停时才显示红色错误态。
- 回归改用真实 Chromium 对比空闲与运行中两种状态的实际盒模型（宽高、底色、圆角、列间距），并在 320/360/400 三档宽度下断言工具栏高度、附件按钮、权限胶囊、文字标签与发送按钮完全一致。

## 面板跨断点归位与输入区提示层（2026-11-16）

- 页内面板在窗口缩到 480px 以下变成全宽抽屉再拉回宽屏时，不再错误贴到左侧：抽屉期间的 resize 不再把整屏宽写回面板几何，且退出窄屏时以「最后一次仍是停靠窗口的视口」为默认宽度比较基准，面板正确回到右侧停靠位。侧栏与页内面板共用同一几何口径。
- 输入区控件（附件、权限、深度调研）的即时提示恢复向上展开，不再压住下方「发送 / 换行」快捷键提示；仅有向上会越出视口顶部时才向下翻转，由 `ui-root` 的定位统一裁决。此前 composer 内提示被后续样式无条件改成向下，且定位逻辑缺少顶部越界兜底。
- `PageAgentApp` 测试文件的跨用例隔离补齐：面板开合状态存在 sessionStorage，现在每个用例后清理；会话夹具的目标 URL 跟随文档来源，避免被跨站会话过滤误挡。

## 对话控件、通知与设置密度（2026-11-16）

- 运行中输入区隐藏常驻快捷键说明，发送按钮的提示保留默认排队或插话及快捷键；停止按钮改为低视觉权重，保持足够的点击区域。侧栏顶栏移除历史按钮叠加的伪元素图形，真实 SVG 居中并改善深色对比度。
- 通知超过三条时可展开较早通知并逐条关闭，保留原有定时、去重、焦点恢复和扩展 Shadow DOM 行为。曾试接 Radix Toast，但发现跨界面计时、焦点及播报回归，因此本轮未替换通知核心。
- `options.html` 可选紧凑、适当、宽松三档布局，设置持久化，窄内容区的搜索和高级开关自动换行。
- 停止生成后，用户消息上的“重新生成”可直接重启该轮请求；运行错误条可单独关闭。页内空会话在短窗口中允许滚动，顶栏首页与对话共用相同的图标和操作顺序；网页面板与侧栏补充窄宽、短高实机布局验证。

## 双界面输入权切换（2026-11-16）

- 网页面板与原生侧栏继续共用 IndexedDB 草稿及附件；切换输入权时由协议完成一次草稿写入确认，不再在点击入口重复同步。来源界面在确认期间保留可见的草稿输入框并临时锁定，完成后才切换到目标界面；等待提示不再承诺固定耗时。

## 对话输入与请求快照（2026-11-16）

- 运行中发送方式改为全局默认排队或插话；Ctrl/⌘+Enter 可临时插话，输入区无需常驻模式控件。
- 原生扩展在启用 LLM 请求记录后保存实际请求与对应返回，JSON 导出包含 system、工具定义、reasoning 等记录及下一次请求的已知上下文前缀；历史未记录内容无法倒推。消息操作提示使用固定定位，避免 hover 改变滚动布局。

## Options 设置工作区视觉调整（2026-11-15）

- 延续 1280px 最大宽度，为宽屏 Options 增加独立页面外框、分层导航、各分类页首说明、清晰的状态卡与表单节奏；窄屏仍使用全宽导航和单列内容。修正宽屏外边距与旧 `100vh` 叠加导致的底部溢出，并复核深色模式。截图与验证边界见 [Options 视觉调整](docs/reviews/options-visual-20261115/README.md)。

## Options 宽屏内容宽度（2026-11-15）

- `options.html` 的顶栏、分类导航和正文统一限制在居中的 1280px 容器内；较窄窗口保持全宽，保存状态与关闭按钮跟随容器右缘。宽屏截图和验证边界见 [Options 宽屏布局](docs/reviews/options-maxwidth-20261115/README.md)。

## 页内空会话设计收敛（2026-11-15）

- 页内主面板空会话按宽度呈现双列或单列快捷卡，统一欢迎文案、图标、输入区与头部视觉；宽面板的次要操作收进“更多”菜单，窄面板保留原直达控件。文案说明操作权限由当前会话设置决定，不将自动执行误称为一律先审批。复验截图与边界见 [页内空会话设计复验](docs/reviews/page-welcome-20261115/README.md)。

## 实机体验与交互安全第一批缺陷修复（2026-11-15）

- **页内设置稳定呼起与跨进程契约**：修复页内工作台点击「设置」齿轮时因 Content Script 丢失 User Gesture 导致 Service Worker `openExtensionSurface` / `sidePanel.open` 静默失败的缺陷，改为通过原生 `chrome.tabs.create` 直接定位并打开 `options.html`，支持携带会话上下文参数并自动聚焦。
- **ShadowRoot 键盘焦点闭环自愈**：修复页内工作台输入框按 Esc 时，组件在清空文本并执行 `.blur()` 后导致焦点滑出 ShadowRoot 丢失到宿主页 `document.body`、进而导致第二次 Esc 无法关闭面板的问题；通过为 ChatShell 容器增加 `tabIndex={-1}` 并在失焦后主动接回焦点，实现「首击清空/失焦、次击收起面板」的连贯体验。
- **欢迎页示例与侧栏交互规范**：修复新手欢迎页快捷示例卡片逻辑，遇到非可注入普通网页时自动新建 `example.com` 示例标签页并引导打开 Side Panel，杜绝提示侧栏已打开却实际跳转 options 设置页的行为。
- **侧栏内部页防护与会话交接锁定**：当侧栏随激活标签自动跟随切换至 `chrome://` 或 `chrome-extension://` 等不可注入扩展的内部页面时，静默跳过执行器探测，抑制无意义的红色错误横幅；在用户主动点击「在侧边栏继续」夺回控制权时锁定目标 Tab，防止自动跟随机制把进行中的会话错误切到当前浏览标签。
- **跨站会话隐私隔离**：修复页内工作台在跨站点页面注入时会看到其他所有站点历史会话标题的隐私泄露风险；在 `agent.list` 处理中引入基于 `sender.url` 的 origin 判定与快照过滤，确保网页宿主只能看到当前站点的历史会话。
- **表单提交与坐标点击 Fail-Closed 防护**：加固 `executor.ts`，扩展 `clickTargetRisk` 递归校验关联 `<form>` 的提交方式，将所有 POST 提交按钮均纳入 `page-commit` 风险动作；在 `clickAt` 执行前增加强制校验，对 `page-commit` 目标若未携带合法审批凭证（`expectedTargetToken`）则一律抛出 `PERMISSION_DENIED`，彻底杜绝坐标点击绕过审批卡。

## 运行时协议、数据导入与设置体验优化（Batch 1 & Batch 2，2026-11-14）

- **大结果预览预算与自愈指引**：将 `TOOL_RESULT_PREVIEW_BYTES` 扩至 6 KiB，`TOOL_RESULT_PREVIEW_TOKENS` 扩至 1500 tokens（对齐上游 `f481192`）；文件落盘回执新增 `readHint`，提示模型使用 `file_system read` 分段续读；`file_system read` 支持无 `path` / `fileRef` 时的纯 `nextCursor` 游标连续读取；`run_js` 工具描述明确声明 eval 执行语义，并在语法错误时给出结构化自愈建议；`agent.files.read` UI RPC 的 operationId 参数化，消除多窗口分页冲突；`FileWorkspaceDialog` 剥离临时 `tool_<uuid>-` 前缀展示规范文件名。
- **便携备份兼容与健壮导入**：修复 v6/v7 便携备份在 Dexie 表事务写入冲突时的 DomainError 错误解包，向用户准确提示具体原因（如密码错误）；导入前活跃任务检查增加会话租约判定，排除无心跳租约的陈旧非终态任务，杜绝陈旧任务假死永久阻塞备份导入。
- **设置概览导航与边框优化**：Options 概览状态卡片升级为带键盘焦点导航的交互入口，可按无障碍契约（Home/End/Enter）直接跳转对应配置段（模型、本地服务）；修复在 390px 视口下状态卡片堆叠时右侧边框丢失的问题。
- **本地服务探测与自定义 Headers 校验**：`ServerView` 在连接探测失败时显式输出「Server 连接失败」错误状态与 `.is-error` 红标徽章，并在地址变动时及时重置；`ProviderForm` 对「LLM 自定义 Headers」增加实时 JSON 语法校验与即时错误提示，阻止非对象或语法错误提交；`LifecycleHooksView` 新建用户脚本时增加重名自动消歧（如「未命名脚本 2」）；`SidePanelChat` 在直接浏览扩展内部页面（`chrome-extension://`）时显示「Web Assist 设置」/「扩展页面」友好目标标签，并静默抑制无法注入执行器的红色报错横幅。
- **操作指针视口限位与全方向避让**：修复窄视口（如 600x500）下浮动面板遮挡部分状态条时，状态条错误判定全页最大化而隐藏暂停按钮的缺陷；新增全方向（左、右、上、下）边缘避让计算，在保留 2147483643 顶层层级的同时，确保关键接管按钮「暂停 Agent 并由我接管」在任何窗口缩放下稳定可见并可信暂停。

## 页内面板与操作指针收敛（2026-11-14）

- 页内阅读宽度恢复自适应：`--wa-reading-width` 回到 `clamp(560px, calc(56cqi + 192px), 880px)`，页内列表/输入区基础留白回到 32px、400px 以下回到 24px；`composer-layout.test.ts` 的真 Chromium 断言同步到 420→386 / 1200→863。
- 操作指针区分 `data-mode="passive" | "interactive"`：只有页面工具真正指向元素时才显示大号箭头、边缘光晕和高亮框，纯思考/只读阶段只保留紧凑状态条；任务进入终态后 3 秒自动 `hideNow`（原来是 4 秒且可能长期滞留）。油猴脚本没有这一层原生指示器，属于扩展独有能力。
- Inline 摘录自愈：锚点存在但对应会话已消失时，先删除失效锚点再按当前选区新建 Inline 对话，不再用报错永久挡住同一段文字；跨已有 `<mark data-web-assist-research>` 拖选可正常扩展选区，普通点击仍打开已保存锚点。
- Composer 0 秒空窗：消息提交被接受后立即渲染运行态控件（排队/插话 + 停止），并在 composer hint 用「正在启动任务…」说明；审批态不再显示孤立的「—」，改为「等待工具审批…」。
- 审批卡不再重复站点：当动作句已包含目标 host（如「提交查询到 127.0.0.1:4173」）时不再追加「站点 …」，根路径提交也不再少一个空格。
- 执行轨迹失败摘要从 JSON 信封里取 `error` 文案（如 `invalid_arguments` 的实际原因），原始 JSON 仍只在展开详情中。
- 未配置模型的页内空状态「连接模型」按钮保持主色实心，不再被空状态通用胶囊样式改回中性次要按钮；Mini HUD 答案区改为实心卡片面，底部工具条的提示一律向上展开，避免「展开答案区」被视口底边裁掉。

## 设置说明与搜索配置（2026-11-13）

- 说明型折叠项改为共用的悬浮帮助：hover、键盘聚焦或触屏点击显示，Esc 关闭；浮层放在同一 UI 根的 overlay 中，并限制在视口内，不占据表单布局。真正包含配置控件的高级折叠区仍可正常展开编辑。
- 侧栏搜索配置取消无样式的“搜索配置”折叠壳，密钥与测试直接排入同一组；AnySearch 多密钥输入、已识别数量和测试行独立排列，修正反馈文字与输入框共用第二行的问题。密钥显隐、自动保存和测试功能保留。

## 面板操作收敛（2026-11-13）

- 页内头部按实际布局宽度展开：720px 起将导出 Markdown/JSON、文件工作区、压缩上下文直接显示为按钮；窄时回到更多菜单。宽度取 offsetWidth，避免入场缩放动画造成错误折叠。
- 移除输入栏、更多菜单及队列编辑里的显式深度调研开关；普通消息原样提交，调研策略留给后续 skill/模型，已有 /research 指令兼容保留。
- 发送按钮保留无障碍名称，去掉 tooltip 及菱形箭头；停止按钮改用独立 SVG 圆弧动画，避免与 tooltip 伪元素冲突和旋转盒越界。

## R2 全范围候选（0.86.4，2026-11-12）

- 汇总运行工具栏、页内壳层生命周期/宿主样式隔离/字体与视口边界、超时和重试及交互覆盖；此前 Options 修正作为基线延续。
- 重做原生侧栏设置导航与内容布局，加入持久搜索、可定位高级字段、键盘导航、保存状态和重开持久化。
- 在更多菜单加入单次深度调研，并让 Composer 草稿、会话 armed 状态与实际接受的提交保持一致。
- 整理 `r11-chat.css` 与 `tokens.css` 中共享 CSS 的格式问题。
- 本节描述源码范围。0.86.4 自动化、构建、浏览器与原生侧栏验证待补，边界见[收尾报告](docs/validation/r2-0864-closeout-20261112.md)。

## 0.86.3 集成收尾（2026-11-12）

- 页面面板固定自己的字体基线，调研与权限芯片保持单行、不被工具栏压缩；窄屏页内触控目标保留 44px。
- 扩展视口根节点建立布局包含，修复宿主页 body 带 transform/filter/contain 且高于视口时，窄屏面板底部按 body 定位而裁掉输入区的问题。
- 浏览器回归检查面板及输入区的双向边界、输入焦点、文字输入和发送按钮命中，并保留深浅色/宽窄屏截图。完整证据及边界见[收尾报告](docs/validation/r2-0863-closeout-20261112.md)。调研菜单入口与侧栏设置重做继续延期。

## R2 工具栏与覆盖补齐（0.86.3，2026-11-11 PST）

- 修复页内面板运行态工具栏窄宽度布局，保留关键控件 44px 命中目标、停止/发送位置和侧栏草稿发送行为；稳定 idle 工具栏测量等待布局动画结束，并修正 800px 窄卡片下深度调研标签竖排问题。
- 页内壳层锚定 body，首次挂载由 WXT autoMount 独占，body 替换后复用 host；增加真实运行任务身份、重试、provider stream timeout、外部 Tab 进入、body 变换样式和空草稿发送覆盖。
- provider stream timeout 提示明确为手动重试；修复本轮新增的 Biome 格式与主线 Options spec 未使用变量。
- 这是部分 R2，**不是完整 R2**。深度调研「单次深度调研」更多菜单入口和 ChatShell 级状态已拆到 `feat/r2-research-menu-entry`，待单独决定是否纳入；侧栏设置重做仍延期。8c89e1a light-480 send-x `387.41` 与 settled `391` 的差异当时未解释，0.86.4 收尾报告第 10 节已确认为 220ms 宽度过渡的中间采样（不是产品几何变化）；R2 浏览器用例仍需授权后验证。

## R2 Options 设置页修正（0.86.2，2026-11-10）

- Options 本地服务的密钥输入与同组选择控件统一宽度，显隐/清除操作收进输入框；服务状态改为可访问的可见文本，窄屏保存状态留在标题行并保留完整读屏状态。
- Provider 表单标量输入统一为 36px，修正桌面设置页高度偏移。此版本只包含 Options 设置页修正，**不是完整 R2**；`fix/r2-running-toolbar` 的运行工具栏改动未合入。

## R1 UI/UX 精修（0.86.1，2026-11-10）

- 页内面板/侧栏：窄宽度下头部收紧，次要按钮溢出到「更多」；发送按钮回到 Composer 内右下角；快速开始改为扁平列表行；tooltip 单行显示并按视口限位；侧栏历史页补充返回标题与空状态。
- Options：设置行响应式（窄屏上下排列、宽屏两列且左缘对齐）；接口类型与联网搜索改为分段控件；自定义 Headers 使用真实示例占位；服务与备份区按新行布局重排。

## 菜单与 Composer 的即时提示（2026-11-10）

- 菜单/弹层触发器展开时隐藏自身 tooltip；Composer 的提示向上显示，避免覆盖下方发送 hint。普通折叠按钮保留提示。

## Composer 附件预览与 Mini HUD（2026-11-10）

- 权限菜单支持起始边对齐、视口限位与向上翻转，选项收敛为图标、标签、选中标记的单行布局，说明保留为无障碍描述。
- 页内面板和侧栏的待发送/已发送附件共用产物预览：图片大图、文本/Markdown/CSV/JSON/代码文本视图、未知类型文件信息及下载。PDF 从页内面板通过后台打开扩展来源的独立预览页，使用 Chrome 原生 PDF 查看器，避免宿主页 `frame-src` / `object-src` CSP 限制；无须暴露附件页面为 web-accessible resource。
- 附件芯片将预览与移除拆为独立按钮，删除按钮垂直居中；长文件名省略、多附件换行，最多三行后纵向滚动。预览层使用最高层级并管理 Esc、焦点返回。
- Mini HUD 对话区域透明，用户与 Agent 使用右/左对齐的不透明气泡，复用主题颜色、圆角和阴影 token；输入条保持原样。

## UI 悬浮提示与划词工具条（2026-11-09）

- 聊天顶栏的即时提示继续使用 `aria-label`，移除同一按钮上的原生 `title`；截图取消按钮也移除与 `data-tip` 重复的 `title`。Playwright DOM 检查覆盖页内面板、侧栏、菜单、设置、Mini HUD 和 Options。
- 划词工具条默认上置，顶部放不下才下置；下置坐标按 Range 底边、文本行高和 8px 间距计算，并保留 12px 视口安全边距。E2E 覆盖上/下置时工具条不与选区及相邻文本行相交。
- 复审补充工作台会话操作即时 tooltip：关闭按钮和图标操作以 `data-tip` 渲染自定义提示并移除原生 `title`；ActionMenu 仍显示无障碍名称，图标项 hover/focus 即时提示。E2E 覆盖历史弹层、ActionMenu、更多操作子菜单打开态，并用临时 title 变异确认检查器会失败。
- 复审补充任务 Tab：ConversationMenu 的任务行操作和重命名保存按钮统一为 `aria-label` + `data-tip`，移除原生 `title`。全量 `rg -n 'title=' apps/extension/src` 后逐项核对自定义提示选择器；其余 ConversationMenu 的 title 是文本/文件提示或 ActionMenu 子项源属性（ActionMenu 会在渲染时移除 title 并生成可见菜单标签/即时提示）。
- 验证：extension Vitest 3860/3860、agent-core Vitest 313/313、scripts 68/68、三个 Playwright spec 18/18、typecheck、build、样式 Token 与按钮名称审计通过。Biome 检查改动文件无错误，保留仓库原有 warning。截图与详细结果见 [fix-polish-a](docs/reviews/fix-polish-a/RESULTS.md)。

## 逐区验收第一批（2026-11-06）

- 磁力搜索保持Server的逐跳DNS/IP安全抓取；限定目标索引表、从script获取动态token，取消与deadline不再变成部分成功或继续抓详情。
- HTML校验保留已完成的静态/运行时报告；视觉链或预览清理失败分别报告，取消后不继续截图落盘。verify请求、截图滚动和产物存储都传递取消信号；隔离页滚动设为即时并禁用snap/smooth，回传实际偏移后裁剪拼接。
- 补验“工具已返回、结果交付超时/取消”的回执，不建议自动重放原操作。完整区域与外部条件缺口见[验收记录](docs/validation/region-acceptance-20261106.md)，未将局部通过当作整区完成。

## 逐区验收续批（2026-11-06）

- `search_magnet` 已完成固定上游区域差分和真实Server HTTP链路验收。Server逐跳DNS/IP校验保留；客户端中断能取消DNS/HTTP请求；坏状态码、认证失败、截断索引不会作为有效HTML解析；传输错误有限重试。磁力入口的单请求超时16s、单工具总预算20s，Server有效文本上限200KiB。
- `result-timeout` 已完成整区验收：普通与brokered脚本回执有200k字符上限；文件与图片通过 fileRef/Artifact 有界投影；Chrome 下载采用“已接管、完成未知”异步合同，Worker 重载后由 Chrome Downloads 持有进度与终态。Agent 不收到 complete/interrupted，下载限定20MiB并禁止重定向；这一差异明确告知模型，不伪报成功。
- `metadata-bootstrap` 已验收为 `native-upgrade-verified`：油猴头部映射为 MV3 manifest、document-start 内容脚本、Chrome permissions、隔离执行世界和打包资源；不再 patch 页面 Service Worker，也不创建页面 Trusted Types policy。`pnpm dev` 的 MV3 E2E 覆盖 Service Worker 控制页面、强制 Trusted Types 页面挂载，以及 `page.execute/addHtml` 插入 DOM 节点；`file://` 仍取决于 Chrome 用户开关。
- `constants-shared-state` 已验收为 `native-upgrade-verified`：覆盖可取消延时、Run 收尾/租约恢复、按模型校准预算、标题/模板/归档设置、子代理文件引用与旧页面快照投影。Native 会把上下文裁掉中间轮次后保留的旧成功页面状态标为过期，且 BFCache 恢复保留同一 Chrome document 身份；reload 与真实 BFCache E2E 均在 `pnpm dev` 生成目录通过。
- `trajectory-recorder` 已验收为 `native-upgrade-verified`：脱敏前完整密钥扫描、content-addressed 请求输入、IndexedDB事务/配额逐出/退避恢复、owner绑定网络与DOM观测、Node离线展开器和短效会话隔离均有覆盖。配额满时优先逐出最旧已结束trace，保护活跃记录；容量释放且退避到期后可恢复。Options StrictMode 的 recorder dispose 已修复。dev build 其余7/7、current-worktree production build E2E 8/8；Worker-stop/no-navigation受WXT dev HMR整页reload影响，在fresh production build验证。Native默认关闭请求/全文记录，与上游默认开启请求记录不同。
- `multi-session-runtime` 已验收为 `native-upgrade-verified`：持久事件、监控新document重连、调度claim过期恢复、队列/草稿/错误状态均按会话ID隔离。`pnpm dev` 当前生成目录的MV3 E2E覆盖Worker reload、目标缺失后重连和侧栏队列停止后继续；通用事件listener超时与自动重放差异已记录。
- `config-storage` 已验收为 `native-upgrade-verified`：设置与Memory迁移到Chrome storage/Dexie，FileSystem的read/search落实token/字节分页上限，Archive恢复持久化本地和远端AgentStorage回滚并在Worker启动重试。Pinned Server未提供`agent_home_v1`；GM单值4MiB上限、跨工具轮次共享读取预算与真实Google账号均作为边界记录。
- `drive-backup` 已验收为 `native-upgrade-verified`：托管Server OAuth改为Chrome Identity PKCE，仅申请`drive.file`；Drive请求有30秒整响应超时、断开取消、重定向拒绝和GET 401单次刷新，Archive v5按哈希分块并用CAS发布。隔离MV3 E2E覆盖加密备份、归档上传/恢复、连接检查和revoke成功；不提供Full Drive scope入口，也未使用真实Google账号。
- `long-running-state-tools` 已验收为 `native-upgrade-verified`：218个上游声明映射到Dexie会话变量、共享库/锁、运行时和会话仓储；新增transaction revision CAS，避免同revision并发写覆盖；隔离MV3 E2E验证变量跨Worker重启续跑读取及活动Run恢复。Native以扩展跨Origin存储替代GM key/value，跨页自动Run仍要求明确权限和目标Tab；256Ki单值、1Mi conversation LRU、7天TTL及单值超预算拒绝均有行为覆盖。
- `dom-snapshot` 已验收为 `native-upgrade-verified`：结构快照限制250个控件、20,000节点扫描、64层开放Shadow DOM及64KiB JSON，敏感值脱敏；revision绑定阻止旧编号操作，字节裁剪后的索引也经行为验证。隔离MV3 E2E验证Provider读取快照并按编号点击跨源链接后，同一Run在新document继续。Native用document身份和持久Run替代油猴的会话缓存/点击导航标记；closed Shadow DOM与完整浏览器辅助技术命名树不在契约内。
- `page-events` 已验收为 `native-upgrade-verified`：点击前派发完整pointer/mouse hover序列，修饰键保留legacy fields，三击、可操作祖先坐标点击、祖先绑定审批CAS、异步DOM效果、navigation_pending与滚动等待取消均有行为断言。Native仍通过`NavigationService`执行显式navigate/go_back，不复制同页锚点捷径或SPA软导航点击；页面工具结果不附逐工具虚拟指针元数据，Trusted Input另有独立状态回执。14个定向单测文件203/203、生产构建MV3 fixture E2E 17/17通过；完整差异见[验收记录](docs/validation/region-acceptance-20261106.md)。
- `selection-context` 已验收为 `native-upgrade-verified`：页面选区、阅读辅助、V3标注、PageContent和模型文件输入接入原生document身份与IndexedDB FileSystem；敏感字段上下文不送模型，标注批量/撤销与页面投影保持一致，页面引用按访问续期TTL、总容量和文本节点上限回收。`llm_process` 用受限Zod合同与文件引用授权处理模型输入，并保留有界/可恢复结果。JSON Schema不能表达跨字段行号顺序、全局ID唯一、trim规范化长度和运行时default注入；四项非阻塞P3及真实Chrome/Provider验证边界见[验收记录](docs/validation/region-acceptance-20261106.md)。
- `network-dom-observer` 已补齐原生映射与验证：MAIN-world document-start hook记录fetch/XHR/WS/SSE，隔离world合并资源、可信点击和DOM摘要；`chrome.webRequest`为普通HTTP请求补充method、headers、body摘要，Worker重启后仍可读/清理。URL、header、body固定脱敏，OAuth fragment按参数脱敏且保留hash路由，`mask=false`不解除脱敏。已覆盖读取/清理顺序、在途完成、异常采样、DOM批次、消息来源及MV3恢复。XHR未知/压缩响应长度、iframe/页面Worker日志范围和`mask=false`兼容行为作为原生边界记录；独立终审见[验收记录](docs/validation/region-acceptance-20261106.md)。
- `dom-edit-helpers` 已验收为 `native-upgrade-verified`：49个上游声明全部映射；Memory改为Dexie结构化记录与4,000字符scope预算，跨实例追加使用事务快照CAS和有限重试；页面HTML以节点重建、标签/属性边界、节点/深度预算和owner回滚处理，CSS属性使用显式白名单。管理操作以Dispatcher运行时审批替代模型`confirmed`往返。独立Claude/aigate终审无P0-P2并支持升级；`MemoryService.update()`尚无生产调用方，其冲突回归与写前取消检查作为低风险P3记录。autonomous/fullAccess、摘要压缩差异、栅格data URL、SVG/style丢弃、CSS白名单和inject_css外链资源边界见[验收记录](docs/validation/region-acceptance-20261106.md)。
- `structured-ui` 已验收为 `native-upgrade-verified`：59个上游声明完整映射；原生页面控件限定安全标签/属性和节点数，创建时走运行时审批，可信点击触发动作，异步按钮自动禁用防重复；`ask_agent` 固定到创建控件的owner Run，会话活跃时进入持久队列，空闲时续接原Run。ask_user/render_ui使用会话存储与本地密码填写；剪贴板API失败时退到本地`execCommand`。首轮独立复核发现的P1已修复，二轮确认无P0-P2；四项低风险边界见[验收记录](docs/validation/region-acceptance-20261106.md)。
- `builtin-tools` 已验收为 `native-upgrade-verified`：80个上游绑定和70个范围内工具方法完整映射。Cookie敏感读取/修改在autonomous与fullAccess下也必须经逐次用户授权；通知创建贯通停止清理；会话资料库把取消传到标注事务，并限制会话消息文本、工具参数和分页。28个定向测试文件373/373通过；本轮 `pnpm dev` 当前生成目录加载的MV3 E2E 2/2通过，分别验证Cookie审批和真实Chrome通知回执。Claude/aigate终审确认无P0-P2；toolResult投影、通知显示状态和事务内取消间隙作为非阻塞P3记入[验收记录](docs/validation/region-acceptance-20261106.md)。
- `tool-execution-boundary` 已验收为 `native-upgrade-verified`：69个上游绑定完整映射，研究模式在fullAccess前限制工具与输出目录，一次性grant及敏感参数恢复失败关闭；大结果转成会话fileRef并按工具轮共用8,000 token预算，预算耗尽时保留已保存文件的成功回执，执行后交付中断则标记不确定且不自动重放。定向Extension单测20文件628/628、agent-core 2文件88/88，production MV3 E2E 3/3通过。声明式无效媒体fail-closed与file projection扣预算的差异已写入[验收记录](docs/validation/region-acceptance-20261106.md)。
- `tool-registry` 已验收为 `native-upgrade-verified`：54个上游绑定映射到原生工具注册、Apps审批与不重放对账、子代理资源授权和持久工具发现。取消在途发现授权会回滚Dexie事务；`open_tab`等待超时返回pending并保留后台任务。20个Extension定向测试文件433/433通过；production tool-validation E2E 6/6、开发版工具发现/Memory/open_tab E2E合计5/5通过。工具定义策略清洗、冷启动延迟、translation surface及固定跨页超时差异见[验收记录](docs/validation/region-acceptance-20261106.md)。
- `screenshot-engine` 已验收为 `native-upgrade-verified`：31个上游绑定映射到Chrome可见视口/CDP截图、model/HD PNG Artifact、坐标提示、视觉解读和当前轮附件描述。截图期间按Chrome document ID隐藏并校验扩展自有UI，同一tab串行捕获且结束后恢复；视觉解读失败时保留截图回执与Artifact。6个定向Extension测试文件136/136通过，Extension typecheck、Biome和production MV3 build通过；buildId=`65cb6caac710ea74`，dev MV3 CDP截图E2E 1/1通过。Claude映射和Grok 4.7最终差分只读复核均未发现P0-P2。字体/图片就绪等待和JPEG data URL/thumbnail仍是上游与原生的行为差异，详见[验收记录](docs/validation/region-acceptance-20261106.md)。
- `screenshot-recognition` 已验收为 `native-upgrade-verified`：21个上游绑定映射到Chrome page/screen帧、Shadow host排除、区域移动/缩放、全分辨率PNG裁剪和复制/下载/主或Inline附件动作。修复了重复快捷键重入导致Shadow host可见性留在hidden的竞态，并为裁剪/草稿动作加busy门与失败重试；Escape取消不再冒泡。3个定向测试文件132/132、Extension typecheck、Biome通过；production `capture.spec.ts` E2E 2/2通过，验证host哨兵未入图/捕获后恢复及Inline附件路由，buildId=`a98c8f640e80c113`。Claude映射和Grok 4.7最终差分复核均未发现P0-P2。屏幕共享确认、页面截图格式和草稿限额差异见[验收记录](docs/validation/region-acceptance-20261106.md)。
- `attachments` 已验收为 `native-upgrade-verified`：40个上游绑定映射到revision化IndexedDB草稿、Artifact原件存储、主/侧栏/Inline选择/粘贴/拖放与模型投影。修复了30MiB草稿合同与14M Base64 RPC门限不一致，并标记文本附件截断、预算耗尽且不拆分emoji代理对；Chrome与内存Artifact源共同归一化异常文件名。12个定向Extension测试文件334/334通过，Extension typecheck、Biome及production MV3 build通过；production `research.spec.ts` E2E 3/3验证正常附件刷新恢复、30MiB上限文件RPC上传/刷新/下载SHA-256回读和20项引用。buildId=`5c7d52e12bc6999a`。图片请求4张/12MiB预算、固定文本字符预算和运行中的附件等待策略作为原生差异记录；Grok终审无新P0-P2，详见[验收记录](docs/validation/region-acceptance-20261106.md)。
- `iframe-renderer` 已验收为 `native-upgrade-verified`：13个上游绑定映射到文档绑定的opaque-origin沙箱、限制网络的CSP、来源/channel校验、取消清理；verify_html会把远程图片/脚本等资源错误作为失败，上游在宿主页CSP允许时可加载这些资源、Artifact HTML safe/run与CDP截图Artifact；面板/FAB拖动由原生pointer capture接手。production MV3 E2E以本地fixture验证safe/run、网络隔离、运行时错误、长页与二维像素拼接、失败拒绝和取消恢复，共12个不同用例通过；safe/run用例现在等待fetch拒绝与connect-src CSP事件，并在补充Artifact字节回读及srcdoc断言后重复3/3通过，buildId=`5c7d52e12bc6999a`。此前诊断版曾一次显示空帧，最终版未复现。FileWorkspace中的HTML仍显示源码，Artifact预览使用modal而非拖动/缩放浮层；自验证frame可伪造自身桥接回报，边界和通用错误说明见[验收记录](docs/validation/region-acceptance-20261106.md)。
- `annotations` 已验收为 `native-upgrade-verified`：41个上游绑定映射到V3标注存储、TextQuote定位、跨文档同步与可恢复DOM渲染；跨段落/列表/表格单元格的用户选区按块写入同组，重选组子集只返回已选成员。研究/annotation及Agent Library定向测试7文件146/146、PageAgentApp选区回归4/4、Extension typecheck通过。初轮dev MV3研究流程6/6及翻译pending恢复用例1/1通过；后续审查修补由定向测试复验，未重跑dev MV3。Grok 4.7最终只读复审无新P0-P2。真实站点与浏览器版本差异、32K以上选择反馈、跨块note重复到组成员、定位策略和配额差异见[验收记录](docs/validation/region-acceptance-20261106.md)。
- `conversation-anchors` 已验收为 `native-upgrade-verified`：44个上游绑定映射到canonical Inline会话、持久ResearchAnchor、Light-DOM marks与页面图标；删除会话后由事务删除锚点，并通知所有已注册同源页面清除对应的mark及React页面/站点投影；重叠锚点恢复保留首个并允许不相交范围共存。八个定向测试文件465/465、Extension typecheck通过；删除列表回归、恢复冲突、同源页面清理和空注释限制均有直接断言。本区未重跑MV3 E2E。锚点20条上限、图标外观、标题同步、删除选项和注释弹窗职责边界差异见[验收记录](docs/validation/region-acceptance-20261106.md)。
- `selection-toolbar` 已验收为 `native-upgrade-verified`：104行固定块映射到五键React浮条、可访问名称、按action绘制并可回收的选区操作标记、视口测量/翻转与TTS能力。修复朗读错误原因被隐藏，以及窄屏上方放置把底边误作顶边导致的5.6px溢出；合成Authorization token canary断言错误详情会回退且不泄漏。7个定向测试文件223/223、Extension typecheck通过；`pnpm dev` 当前 `.output/chrome-mv3-dev` 的隔离MV3 E2E 1/1验证360×700视口、z-index 2147483647宿主遮罩下Popover顶层可点击和高亮持久化，规格要求显式dev输出路径以防加载production目录。真实Ketch横幅、Safari旧版Popover回退及选区caret距离策略差异见[验收记录](docs/validation/region-acceptance-20261106.md)。
- `mouse-activity` 已验收为 `native-upgrade-verified`：10,000条内存轨迹上限、语义元素归一、鼠标事件限频、输入值隐私过滤和导航后重置均有单测或差分/E2E断言。修复选区工具条滚动后停留在旧视口坐标的问题；文档与visualViewport滚动合帧重算Range位置，锚点离开视口或Range脱离文档时收起。6个定向单测文件148/148、Extension typecheck通过；显式dev MV3隔离E2E 3/3覆盖窄屏遮罩、高亮持久化、真实选区滚动及鼠标轨迹重置。PageAgentApp也直接断言主机清除选区后的快照恢复、远处落点不恢复及1,500ms TTL过期。Grok 4.7只读终审无新P0-P3。原生对contenteditable采取更严格隐私过滤并夹取轨迹坐标；工具条用首个Range矩形而非上游caret/lastMousePos模型定位，差异见[验收记录](docs/validation/region-acceptance-20261106.md)。
- `annotation-toolbar` 已验收为 `native-upgrade-verified`：将上游复用的DOM hover条映射到按锚点管理的React portal；mark hover、按钮focus、2秒延时关闭和焦点保留有直接断言。修复点击“继续对话”后原生操作条仍留在页面的P2；继续前会清除active状态并取消关闭计时器。删除确认取消、待删除期间按钮锁、失败（false/throw）保留锚点与重试、成功后收条均已覆盖；PageAgentApp聚合删除2个集成测试通过。8个ResearchAnchorIcons测试、Extension typecheck通过；显式加载 `.output/chrome-mv3-dev` 的隔离MV3 E2E 1/1验证真实持久锚点hover、继续后收条/会话重开与确认删除。原生滚动后重定位并保留hover条，上游滚动时隐藏；P3方面，Escape只在聚焦的操作条中取消删除确认，不全局收起活动条。差异见[验收记录](docs/validation/region-acceptance-20261106.md)。
- `translation` 已验收为 `native-upgrade-verified`：65个上游绑定映射到不可信选区上下文、流式翻译/释义、ResearchAnchor生命周期、Hold-to-Explain、TranslationCard及ClipLibrary。修复失败重译覆盖旧内容和保存失败无提示；Alt拖选解释加入可真实中止的Provider流取消，取消后锚点保留且可重试。10个定向测试文件242/242、Extension typecheck通过；隔离dev MV3 E2E 3/3覆盖翻译卡片/刷新恢复/promote、分组阅读辅助重试与失败隔离、真实Hold-to-Explain取消及Provider流关闭。卡片内直接删除按钮缺失但页面锚点工具条和ClipLibrary可删；分离pending Chip改为卡片内加载/取消，运行请求通过标记重开或重试时不可取消，均见[验收记录](docs/validation/region-acceptance-20261106.md)。
- `inline-agent` 已验收为 `native-upgrade-verified`：62个上游绑定映射到独立 Inline Agent 卡片、canonical 会话/锚点、Mini HUD、队列/Steering、停止、消息编辑/重生成与附件。9个定向测试文件397/397，Extension typecheck通过；当前 `.output/chrome-mv3-dev` 隔离临时profile与本地fixture下，Mini HUD 和 Inline Agent 浏览器用例16/16通过。P3保留异常选区无Range时的兜底定位差异、Mini HUD仅投影最近6条消息，以及原生更强的视口翻转/焦点避让/审批引导，详见[验收记录](docs/validation/region-acceptance-20261106.md)。
- `llm-client` 已验收为 `native-upgrade-verified`：35个上游绑定映射到多Provider流、错误归一、重试/超时、usage、模型能力、请求槽位与trajectory。25个定向测试文件456/456、Extension/agent-core/contracts typecheck通过；隔离dev MV3 E2E的 `provider-stream-lifecycle.spec.ts` 15/15通过，使用本地Provider fixture和临时profile。streamIdleTimeout默认值两端同为180秒，主Agent响应起始超时重试同为2次；六项P3协议、schema、数量上限、槽位、底层重试默认契约和首个有效流事件后的首输出计时差异见[验收记录](docs/validation/region-acceptance-20261106.md)。
- `agent-subagents` 已验收为 `native-upgrade-verified`：63个上游绑定映射到只读子代理、页面资源租约与Dexie checkpoint恢复、上下文预算/历史投影、CAS摘要压缩和任务用量；文件引用在每次stat/read调用时校验。修复期限signal未传入子工具的问题，父取消和期限到期都可中止Provider及工具并释放页面租约。此前28个定向单测文件715/715通过；本轮重跑 `sub-agent.test.ts` 11/11；隔离dev MV3子代理/压缩回归2/2通过，其中摘要卡经过页面reload仍保留完整用户原文。八项P3包括超长结果artifactRef、工具可见性、fileRef上限、结果形状、空结果/timeout输入、摘要附录格式与token估算差异；SubRunScheduler未接生产及单次逻辑压缩属于架构边界，详见[验收记录](docs/validation/region-acceptance-20261106.md)。
- `usage` 已验收为 `native-upgrade-verified`：固定0.83.0上游差分覆盖用量归一、任务周期、上下文校准和统计显示。新增中断流前usage持久化，并补齐取消后继续、Worker重启pending请求、known lower bound和details焦点回归；当前worktree dev MV3任务用量E2E 1/1通过。保留 `AgentRun.usage` 中断快照、压缩请求计量及关闭统计后的details展开态三项P3，见[验收记录](docs/validation/region-acceptance-20261106.md)。
- `auto-steering` 已验收为 `native-upgrade-verified`：38个上游绑定映射到Judge JSON Schema/原因码、预算化recent上下文、限次/超时/可取消判定、任务状态暂停守卫、monitor independentWait与AutoSteering决策Worker恢复；/model和/auto-steering-prompt继续走会话级命令。Extension相关单测452/452、agent-core run-agent 71/71、contracts.test.ts 54/54、三包typecheck通过；隔离dev MV3的 `conversation-model.spec.ts` 1/1验证覆盖模型保存/恢复与slash command不进入Provider历史。两项P3架构边界见验收记录。
- `reasoning-bank` 已验收为 `native-upgrade-verified`：26个上游绑定覆盖按需失败反思、全局/站点Memory写入与压缩、Agent请求恢复和首轮会话命名。修复用户拒绝 `manage_annotations` 审批后继续调用模型/Judge的问题；研究模式失败不再触发反思。错误过滤、敏感值脱敏、Provenance幂等和记忆压缩均有直接行为测试；历史3秒写入预算属于独立 `record_reflection` 日志，不属于Reasoning Bank。P3架构与命名边界见[验收记录](docs/validation/region-acceptance-20261106.md)。
- `lifecycle-hooks` 已验收为 `native-upgrade-verified`：109个绑定覆盖页面Hooks与Apps Runtime。修复跨标签重载清空`maxRunsPerDocument`、误中止未变更Hook，以及同事件Hook并行造成的顺序差异；OAuth/Drive请求固定Google HTTPS origin并拒绝重定向。18个Extension测试文件364/364、Contracts Apps 3/3，三包typecheck通过；当前production MV3和本地Provider/Drive fixture下五个E2E spec 19/19通过。保留MAIN Hook无扩展特权能力、`addedRoots`最多200个DOM描述符两项隔离兼容边界，以及审批TTL、Journal锁与错误/日志形状等P3差异；Dev MV3 wake handshake单项超时未进入产品断言，见[验收记录](docs/validation/region-acceptance-20261106.md)。
- `custom-tools` 上游块仅含3行GM跨域传输/取消注释，当前仍标为 `mapped`；registered page tool 的 `fetch.page` 使用页面原生 fetch，只有 `gmFetch/fetch.gm` 受 `connectOrigins` 限制并通过桥取消。`manage_tools` page runtime 已对应上游 page helpers，并提供 invocation signal；取消注入成功后报告中止，失败或两秒未确认则返回 `UNCERTAIN_SIDE_EFFECT`，不提交迟到的成功结果。特权工具使用文档绑定的短效 Service Worker fetch grant。7个定向Extension测试文件205/205通过；当前dev MV3的`runtime-tools`、`callable-script`、`tool-validation`分别5/5、6/6、6/6通过，均使用隔离临时profile和本地fixture。特权helper集合仍较上游有限，`run_js`运行时对象/运行中取消能力也有限；禁凭据、拒重定向、字节/并发/期限限制及无流式响应只适用于特权broker。首轮E2E曾遇到两次worker wake handshake超时，隔离和整文件重跑通过，未放宽断言。本区仍因这些能力差异保持 `mapped`；相邻 `network-layer` 已完成映射但仍有差异，见[验收记录](docs/validation/region-acceptance-20261106.md)。
- `network-layer` 已映射40个上游绑定，状态为 `mapped`。模型网络由扩展后台 fetch 与可取消的 typed provider/SSE adapters 承担，搜索/抓取与 page/privileged tools 分别走受限 provider 和 helper/broker。`llmRequestMode` 保留为导入兼容字段，原生始终使用后台 fetch；页面 `gmFetch` 与上游同样受 CORS。未升级验收的差异包括特权 `manage_tools` helper集合不完整、`run_js` 缺运行时对象且无法中止已注入代码、搜索/`fetch_url` 未复刻上游瞬时网络重试、同源且依赖页面 Cookie 的 LLM 反代，以及注册和特权响应边界。19个定向测试文件485/485通过；页面工具取消后续复核另有3个测试文件89/89、Extension typecheck通过和dev MV3停止/恢复1/1。测试不含真实Provider或外部搜索账号验证。具体边界见[验收记录](docs/validation/region-acceptance-20261106.md)。
- 在隔离Playwright profile通过 `pnpm dev` 加载当前 `.output/chrome-mv3-dev`，真实扩展设置连接本地Server并搜索受控索引，复验502、截断、私网重定向拒绝和恢复。verification-tools的长页smooth/snap和2D像素拼接也在dev E2E通过。上游用JPEG data URL并设字符预算；原生以分段PNG Artifact限制16384px单边、8M像素、256段，但未设PNG编码字节上限。剩余16个未完成Client区、截图及公网可用性边界见[续批记录](docs/validation/region-acceptance-20261106.md)。

## server-tools 区域验收

server-tools 已验收为 native-upgrade-verified：41个上游绑定完整映射；Server连接代际稳定绑定地址与凭据，Shell审批跨probe及Worker重建可恢复，本地审批地址统一trim和去尾斜杠，并以服务端命令hash处理脱敏预览。401不会中止本地Run；恢复中的Remote Run取消会中止执行器，Worker启动先重建顶层document身份，再恢复同一task和原Run。TTS期限已对齐到15秒，超长Server结果保持有效JSON截断回执。18个Extension定向测试文件244/244、production MV3 Remote Control E2E 1/1通过。Native始终要求Server Shell本地审批，瞬时Server错误会临时隐藏工具，旧`server.storage.*`端点与TTS自动播放反馈仍是已记录边界；详见[验收记录](docs/validation/region-acceptance-20261106.md)。

## CR 归档与工具边界

归档恢复保留本机的脚本和 LLM 连接地址，跳过归档中的可执行工具、生命周期 Hook（含 callable）与连接改写，并在恢复结果中列出跳过项；页面自动化仅接受 hide/remove 声明式规则。所有扩展工具执行器统一携带图片来源策略；未声明来源默认拒绝，图片下载禁止重定向。

侧栏 UI 收尾：设置表单在窄宽度下改为一致的堆叠布局，权限菜单长文案可在窄屏换行，toast 进度条 hover 恢复时沿用原动画时点；运行态及审批、停止确认、自动插话状态都保留排队/插话、停止、发送槽位，纯思考消息隐藏正文操作，消息操作栏在 hover/focus 时沿文档流展开，长回复展开保持水平位置稳定。

## R5 斜杠命令

输入框提供前缀匹配、ghost 补全、键盘选择和 320px 双行菜单；`/export` 导出 JSON、Markdown 或由同一 Markdown 生成的简易 HTML，`/help` 使用持久 Toast。`/stop` 仅运行中可选，执行前复用停止确认；短历史不压缩，未缩短的摘要不采纳，并在会话中折叠展示压缩摘要。侧栏支持 `/model` 和 `/auto-steering-prompt`；`/explain` 使用运行时控制信封并保留术语/梗/数量参数。

## R4-B 扩展暂停状态

扩展总开关关闭时，原生侧栏导航显示「已暂停」胶囊；点击复用设置页写入路径开启扩展，并通过侧栏 Toast 提供「撤销」。扩展关闭后的设置状态统一称「已暂停」，去掉对话顶部的开启横幅。油猴脚本没有原生扩展总开关和 Chrome 侧栏导航，因此此入口属于原生扩展能力。

## R4-C 排队与插话

运行中输入框使用「排队 / 插话」分段切换，停止和发送独立；⌘/Ctrl+Enter 始终插话，Esc 不停止。排队托盘与输入卡片相连，支持行内编辑、调研标记、拖拽与 Alt+方向键排序；侧栏补齐编辑和排序的后台接线。失败或中止保留队列；用户点击「发送下一条」时，通过显式 manual 条件允许 failed/aborted 的队首作为新 run 发送；自动续队仍仅接受 completed。

R4-C 复审修正：页面内在触控档保持 44px，运行中权限入口可见但禁用；侧栏继续使用 32px 与分段布局。托盘操作后归还键盘焦点，编辑输入在挂载时聚焦。分段、序号、托盘说明与底部提示刻意加深到 WCAG AA 对比度，优先于设计稿的浅灰值。停止中有意隐藏发送按钮，防止终止过程中的误提交，保留草稿并在停止后恢复发送。侧栏插话通知（M3）等待包 A 合并后统一接入 onToastReady，当前 onNotify 生产宿主未接线，属于已知未完成项；重复 token（S4）留待合并时去重。

## R3-B 原生侧栏头部与窄屏

侧栏使用 44px 图标导航/会话动作与 28px 会话标题/目标站点两行头部；历史、重命名与完整目标 URL 保持可达，低频动作统一进入更多菜单。页面浮层仍沿用原头部。聊天主体改为弹性布局，提示条不再挤占消息滚动行；待发送附件以单行横向滚动缩略图展示，移除或卸载后释放图片 URL。 交叉复核后，侧栏右侧动作显式固定最小尺寸 32px，视觉与 DOM/Tab 顺序统一为新建、历史、更多；长站点名与不可用警告图标独立收缩，320px 的 API Key 占位提示缩为“已配置”。


## Mini HUD 显隐持久化

对齐上游 80582db（油猴 `miniHudOpen`）：Mini HUD 显隐从页面内存改为全局设置项（默认打开）。FAB/快捷键切换、任务入口打开与切入 mini 模式均先落盘再应用；保存失败回滚到持久化值并提示。刷新与其他标签页直接跟随持久化值，移除原页面内存的一次性自动打开（`miniAutoOpened`）。上游 `showMiniHud({focus:false})` 的不抢焦点语义在原生实现中天然成立（Mini HUD 无输入自动聚焦），无需额外分支。

## 0.83.0 扩展体验对齐

扩展版本与油猴 0.83.0 基线一致。首屏模板可编辑并跨页面同步；完整面板可调整透明度；Mini HUD 的位置和答案展开状态可保存、跨标签同步，并支持拖动与复位。自动执行沿用本次运行冻结的主 Agent 授权，扩展专有能力保留既有安全边界；首条消息立即提供本地标题，首轮模型回复后可在长任务运行中更新模型标题。页面内输入会把 Ctrl/Cmd 编辑组合键与粘贴事件留在扩展 UI 内，文件粘贴仍进入统一的附件流程；新建会话会复用当前标签页中真正为空的草稿。公共设置的局部更新只修改指定字段，避免一个控件覆盖其他已保存设置。当前完整验收范围及未验证区域见 [alignment](docs/alignment.md)。

品牌治理：以 `PageAgentFab.tsx` 的 idle 取景框 SVG 为唯一品牌源，旧素材已清除并有指纹审计禁止回流（2026-10-24 纠错与重生成，见[清理记录](docs/reviews/retired-branding-20261024.md)、[纠错复核](docs/reviews/viewfinder-logo-20261024.md)与[发布记录](docs/deployments/viewfinder-20261024.md)）。

本表只记录当前已有实现及其设计差异，不作为全量验收证明。运行证据见 [qa](qa.md)，功能覆盖见 [alignment](docs/alignment.md)。

官网在 `apps/website` 独立维护。经三轮多 Agent 交叉评审，演示已按当前 Chrome 扩展的“网页旁对话”结构重做，移除不对应产品的资料数据库、富文本编辑器和看板；支持预设指令、草稿复制、示例清单下载、具体操作批准/拒绝、重播及关闭/重开对话。同步真实权限名称、模型配置步骤、品牌分享图，改善双语窄屏、键盘焦点和说明对比度，清理旧展示样式。演示使用本地预设，不调用模型或执行真实任务。2026-10-24 完成品牌源一致性检查、兼容 favicon 与宣传片再生链同步，官网 1.3.0 已上线、下载扩展为 0.81.0；见[发布记录](docs/deployments/website-20261024.md)。评审、验证与截图见[三轮记录](docs/reviews/website-demo-3rounds.md)，构建与交付见[官网 README](apps/website/README.md)。官网验证不代表扩展全量对齐验收完成。

| 能力 | 原生实现与收益 | 仍需验证的边界 |
| --- | --- | --- |
| 默认注入与样式隔离 | document_start + Shadow DOM；保留站点 Service Worker/Trusted Types 策略；host 被移除可重挂 | 特殊网站、真实用户浏览器生命周期 |
| 浏览器级任务 | Worker 中统一 Workflow/Supervisor；IndexedDB checkpoint、租约、队列、停止冻结、恢复分类 | 非安全写入的具体业务对账；浏览器退出不持续运行 |
| Run 生命周期投递 | RunEvent 与快照统一在本库根事务提交后通知；回滚不推进游标，生命周期与远程任务订阅不继承受限事务 | 内存投递队列不能覆盖 Worker 在业务提交后立即退出的空窗；不保证 Hook 副作用 exactly-once |
| 导航文档绑定 | 工具等待与页面注册按 Run 串行核对文档，只绑定一次；忽略停止后的回执与旧导航 epoch，避免重复绑定中断页面启动 | 远程授权恢复失败继续返回原错误；跨 Worker 投递仍需独立恢复策略 |
| 首次使用与页面限制提示 | 官网及扩展首次引导提前解释 Chrome 网站数据和调试权限；侧栏区分内部页、商店、可识别 PDF 与尚未连接的旧页面，提供刷新或复制到普通网页对话的路径 | 权限弹窗措辞随 Chrome 版本变化；无法仅凭地址识别的 PDF 仍由连接错误兜底，未做真机验收 |
| 侧栏任务工作台 | 草稿、运行及选定结果保持目标；切换浏览页不静默换任务。导航为对话/设置/任务/源码四个直达 tab（不再有"更多"下拉），任务可就地新建/打开，模型首配与源码可直达，完整设置可展开宽页 | 浏览器内部页面不能运行 Agent；切换任务由用户显式选择 |
| 会话编辑入口交接 | 页面与原生侧栏可双向继续同一会话，先保存文本/附件、确认接收后提交编辑归属；不停止任务、不卸载页面执行器或全局隐藏其他会话 | 目标断连时恢复原归属；恢复存储失败时保留未决状态并提供“重试确认”。编辑归属按浏览器会话保存；补偿失败后 Worker 同时退出的复合故障不保证自动恢复原编辑面，已保存草稿仍可显式接管 |
| Main/Inline/Side Panel | 共享会话与草稿，多 UI 投影同一 Run；动作菜单利用 Shadow 根浮层和可组合模态栈，保持键盘焦点 | 已验关键 UI 状态，仍缺所有分支差分 |
| 操作指针 | 内部运行投影同步Main/Inline和当前owner；仅可信显式暂停停止当前run，普通输入共存；状态栏按视口定位并避让扩展入口，三秒内可撤销隐藏，保存失败恢复。待机或已停止时整层保持隐藏，不再先亮 4 秒再淡出；避让标题或面板时箭头与状态条一起挪走 | 0.79.3渐变光标/边缘光晕/双点击波纹、悬停关闭和缩减动态效果；真实用户浏览器仍待验 |
| 离线品牌 | 页面与工具栏/通知图标统一使用固定内嵌PNG及本机缩放，加载不依赖Server | 本机尺寸/hash/无外部请求已验 |
| Tab/Frame 管理 | Chrome tabs/tabGroups、跨源 executor、Document 绑定与持久子任务回填 | OOPIF、后台页、用户接管 |
| 可信输入 | CDP Input 生成浏览器事件，校验目标几何和敏感字段 | 网站/设备交互，不保证普遍绕过限制 |
| 截图、日志与源码 | CDP 全页截图、持续 console、HTML/JS/CSS/source map 采集及可撤销 overlay | 多 target、Worker、资源截断与真实站点 |
| 受控用户代码 | chrome.userScripts、MAIN/USER_SCRIPT、代码/Origin/revision 授权、Hook broker | 真实 Chrome 权限和撤权竞态 |
| 共享 Offscreen | 剪贴板和持久 Blob 下载复用租约式宿主 | 目前不是视频录制服务 |
| 会话 FileSystem | IndexedDB 分块、hash 校验、不可变 fileRef 历史版本；分支复制引用文件与当时路径版本 | 与上游可变旧 fileRef 语义不同，已在 fork Oracle 中显式比较 |
| FileSystem 列表/搜索 | 直接子项/递归、目录、授权过滤、分页；保留可见 total 和更完整预览 | 管理 UI 仍为扁平文件列表；预算计量存在原生差异 |
| 共享资料与 memo | global/site/task namespace、revision、事务锁；脱离网页 GM 存储 | 真实跨标签竞争与双向归档 |
| 研究标记 | 持久 Annotation V3/翻译/Inline 锚点，刷新恢复与同组顺序重试 | 不沿用上游 20 条内存锚点投影限制；真实页面几何需复验 |
| 选区异步归属 | Inline 创建、启动及 /new 回执按视图代次隔离；翻译区分来源页与查看页，重复段落按位置隔离任务与记录，显式跨页重开与重试继续接收自身结果 | 关闭或换页后结果仍保存到原位置；hash 导航保留当前卡；不保证跨 Worker 的结果写入顺序 |
| 会话搜索 | debounce、可取消扫描、每批 100 行，保留全部命中 | 与上游 100 条正文命中上限有意不同 |
| 设置控件与输入恢复 | 所有下拉统一为自绘 combobox，支持键盘检索、方向键、Esc/Tab、外点关闭与 Shadow 根浮层；密钥显示按钮独立布局，AnySearch 可显隐且无需删除按钮；数字越界留在字段内提示；草稿读取失败保留编辑区并可重试 | 新 profile Chromium 与本地回归可验证这些路径；不代替用户已安装构建和真实模型服务验证 |
| 设置持久化 | Chrome storage 全局/站点配置、显示高级、跨 UI 同步、失败回滚；语义未变化的回执不重置编辑中的 Provider 草稿 | 归档/外部恢复仍有验收项 |
| 执行轨迹 | IndexedDB实际请求/聚合响应、分类压缩JSONL ZIP、有界DOM/鼠标/网络、原件资产去重；最新正文下载与唯一源沙箱预览 | 默认手动启用请求记录；录制v3输入定义/有序引用/透明gzip，最新请求完整展开；DOM摘要及录制完整性不证明业务成功 |
| 可选本机与服务 | Native Companion 受控文件/工具/TTS；Server 租户、Archive、Remote/OAuth/VPS | 真实服务与账号；当前 Server 不提供 agent_home_v1 |
| Markdown 安全与可访问性 | 共用 React/GFM 表格呈现，CommonMark AST 只改表格码跨度；稳定组件保留流式更新时的滚动/焦点；列标题 scope 与键盘横向滚动 | 多 backtick、引用/列表代码容器保留 CommonMark 正确语义，不复制上游简化 parser 的缺陷 |

## 0.83.0 停止语义与设置控件修复（2026-10-28）

1. **审批暂停时可停止**：运行停在工具审批时没有活跃执行器，旧实现直接返回 `NOT_FOUND`，面板显示「请求失败，可以重试，或查看详情排查原因」。停止改为识别待审批运行并中止；批准与停止同时发生时，若 `resumed` 或紧随的 `tool_planned` 因运行已 `aborted` 失败，不再把内部 `RunTransitionError` 抛给界面，并把该调用记为 `uncertain`。
2. **重复停止幂等**：同一运行的停止复用同一 promise；首个停止已把运行转入终态时，迟到的停止按成功返回，避免按钮长时间停在「正在停止」。仍有待填组件时保持原语义，先取消组件再结束（已结束任务的待填表同样会被取消）。
3. **侧栏会话级审批可用**：会话级审批此前使用剥离了 `documentId` 的派生 sender，导致「本会话许可」恒为 `PERMISSION_DENIED`；改用原始 sender 的文档身份，target 覆写只允许原生侧栏与 `/sidepanel.html`。
4. **站点图钉可点击**：通用按钮 `:active { transform: translateY(1px) }` 覆盖了图钉的 `translateY(-50%)` 居中，按下瞬间按钮下移约 17px，`pointerup` 落在父容器上。改为 `top: calc(50% - 16px)` 居中，不再依赖 transform。
5. **联网搜索设置不再重叠**：`联网搜索` fieldset 误套两列 `.wa-field` 网格，单选、地址、Key 与「测试搜索」互相压叠。改为单列布局，恢复单选可见性，「测试搜索」保持左侧自然宽度。
6. **停止后的工具轨迹收口**：停止把运行转入 `aborted` 后，该运行下仍处于 `planned`/`approved`/`dispatched`/`acknowledged` 的工具调用在数据库里记为 `uncertain`；执行轨迹按运行结果把从未派发的步骤显示为「未执行」（停止结束写「任务已停止，这一步没有执行」，其它终态写中性的「这一步没有执行」）、已派发但没有结果的显示为「结果待确认」，不再留下一个永远不会落定的「待执行／执行中」步骤。审批暂停时被停止的运行还会补上缺失的 `runOutcome`，否则轨迹不认识这次停止。
7. **自定义 Tool 与 Hook 文件权限**：UI 保存的全局 Tool 在授予脚本访问后的新运行中可被发现执行；Hook FileSystem 二进制写入仍需精确授权，模型参数里的 `contentBase64` 在入队前剥离，只有 `source=runtime` 的 `write` 会合入内容。

## 任务、文件与结果增强

| 能力 | 原生收益 | 验证边界 |
| --- | --- | --- |
| 独立监控 | 持久runtimeTasks与Chrome alarms；主Agent结束后观察，Worker重启恢复；事务命中与一次通知 | 浏览器关闭不持续执行，归档恢复暂停，不重启终态 |
| 文件原件 | 完整字节/hash、不可变fileRef与上传；Hook/特权工具分块readBytes/stat/path、会话授权及撤权 | 与上游部分可变旧引用有意不同 |
| 输出恢复 | 主Agent最多两次临时恢复，steer/queue优先，截断参数不派发 | 子Agent不恢复，真实流异常不重放 |
| 视觉 | 主模型优先内联；显式分析或已知无视觉能力时使用辅助模型，要求完整输出 | 真实Provider未验 |
| Frame/导航 | 精确frame模拟动作标synthetic/untrusted；顶层CDP可信；DOM就绪与最新Run目标守卫 | 子frame坐标CDP拒绝，本机iframe不代表完整OOPIF |
| 独立业务核验 | TaskOutcome重新读取页面/完整文件/Prompt/研究结构，条件与核验代际CAS、超时unknown、证据来源/时间和最近20次历史进入ZIP/分析/回放 | 仅声明条件；模型completed不作证据，研究结构不证明事实真伪 |
| 文件对账 | 文件内容/版本/确切回执同事务，最终只读持久租约fence与revision CAS；Worker恢复按run/call/task和输入指纹只读核对 | 仅FileSystem/create_file；不覆盖任意表单或远程业务写入 |
| 中断回执 | 恢复关联内部调用ID；中断调用投影同时校验Provider ID和工具名，仅返回确切结构化调用及终态回执 | 缺内部ID不补投影；模型复用调用ID不能借旧任务结果，中断正文不作执行证据 |
| Skill证据 | 实际加载的指南版本/hash/参数名与Run绑定，TaskOutcome关联独立核验 | 指南加载不代表步骤成功；不保存参数值，不用模型record_result证明成功 |
| 会话模型 | /model查询/切换/清除，主面板与Inline共持久会话，当前Run/恢复冻结、下次生效，晚回执不清新草稿 | 依赖Provider实际支持模型；空闲窗口按下一模型估算 |

## 独立管理与运行增强

这些能力从0.77.1引入，已集成到main的当前构建；最新证据见qa。

| 能力 | 原生实现与收益 | 验证边界 |
| --- | --- | --- |
| 独立资源管理 | Chrome storage串行CAS与IndexedDB事务；Tools/指南/Prompt分域，存量工具保留可管理；同名不同域删除隔离 | Scripts/callable及五分区UI已验本机真实扩展链路；完整区域差分仍需补齐 |
| 源码编辑保护 | Acorn AST而非求值/猜词法；精确字面量与模板/计算键遮蔽，未知动态键拒绝导出；版本绑定精确回写与完整fileRef分页 | 不是任意数据流的秘密证明，真实用户代码待验 |
| 原生流生命周期 | Chrome background Fetch直接读取SSE，发起取消后立即释放reader；保留实际EOF末帧，支持空白DONE与扩展元数据；工具参数片段刷新生成进度但完整结束前不派发，中断不重放；轨迹包装保留响应回调 | 三种Provider的本机MV3/HTTP终态、取消与零重放已验；真实Provider完整网络合同待验 |
| 执行与存储 | 持久消息/未执行诊断脱敏，可信session保留原参数；稳定SHA兼容Chrome键重排；批准执行持lease、停止signal与终态回执 | 当前run工具定义保持冻结；下一run启停生效 |
| 可调用脚本 | 固定call_script入口支持同run新增调用，USER_SCRIPT复用网络/文件/工具broker；源码版本/文档审批、父owner、注入signal/generation/最终guard | 已验同run/旧审批/nested/编辑器/协作停止/超时，Archive元数据回归通过；完整新版本验收未完成 |
| Memory管理 | Chrome storage正文/索引同snapshot及事务CAS，旧结构化IDB记录联合发现；精确版本编辑/启停/删除、长正文完整fileRef、stale编辑拒绝、inactive运行时过滤；兼容配置与归档 | contains跨两后端独立提交，失败给准确部分回执；历史hostname作用域保留，端口多来源冲突拒绝；真实账号/全区域差分未验 |
| 任务用量 | request checkpoint先持久化，继续/刷新保持任务周期，旧未知用量不补零；idle估算不调用辅助模型 | 真实Provider账单口径待验 |
| 面板与弹层 | visualViewport最大化不覆盖持久尺寸，Shadow根栈顶Esc/IME保护；设置Esc失焦后确认，全局不再提醒待真实保存回执，基础设置页让位弹层而不抢焦点 | 本批有页面/真实options/刷新和严格设置视觉证据；全UI状态差分未完成 |
| 长内容状态 | ResizeObserver、视口进入及图片load重测长消息；已完成的长助手回复默认300px折叠并渐隐，流式内容不折叠；滚到底按钮作为 scroller 兄弟节点固定在可视区右下（不随内容滚动），未读时显示点/数量。展开先做 220ms 过渡再解除高度上限，图片晚到不裁切；渐隐末端取气泡底色，暗色不出现雾带 | P2 Playwright 验证折叠胶囊、72px 渐隐、按钮定位与图标居中（含 scrolled / scrolled-dark 状态），暗色渐隐校验实际 RGB；320/360/600/暗色截图见 `docs/reviews/r7-p2/`；全部消息/阅读卡状态差分未完成 |

## 保留的产品约束

默认全站注入、内部用户优先、不以商店上架作为首阶段门槛；Chrome 保护页面和授权边界仍需遵守。原生增强允许改变实现机制和明确记录的语义，不自动放弃上游功能/UI 验收。

## 计划中的增强

通用外部写入对账、统一semantic/DOM/video session、rrweb、tabCapture 视频、显式 @Tab 来源、外部 Agent 入口和成功率对照都仍有缺口。详细依赖与验收见 [M0–M9](docs/research/kimi.md)，不在这里累计实现流水账。

## 可信输入与OOPIF可靠性推进

原生输入前将自有指针移到操作目标，避免状态条遮住业务控件；输入只允许可编辑且非敏感的计划控件。可信点击后、浏览器selectAll编辑命令后分别验证实际焦点，文本回执不确定时禁止自动重放。按Tab串行派发输入序列，取消后的排队操作在派发前拒绝，页面工具透传取消信号。

跨站iframe由Chrome Target类型iframe证实为OOPIF；精确frame执行、Worker停止后复用和重载后旧document拒绝已有实际Chromium证据。子frame动作仍为synthetic/untrusted，未将其误称可信CDP输入；真实用户登录态和完整区域行为尚待验收。

## 通用图片资产交付

工具返回上游`resultType:"asset", kind:"image"`时，扩展将Data URL或HTTP图片导入本地Artifact，复用会话中的图片预览和下载；历史和模型正文保留filename/bytes/artifactId/saved等元数据，图片字节不进入模型上下文，且不自动变成模型图片附件。HTTP请求不带登录凭据或referrer，不跟随未声明的重定向；页面工具、用户脚本和call_script保持各自connectOrigins授权范围；call_script的ok/id/revision/result包装原样保留。匿名MIME响应可按PNG/JPEG/GIF/WebP/BMP/AVIF/SVG签名识别。

沿上游20MiB序列化上限，图片原件最多15MiB，并按实际流量计量、取消超限读取。保存/导入失败明确标为交付失败；交付超时或中止保留toolReturned和retryRecommended=false，不把它解释为原生成操作尚未发生。run_js同时传递完整Chrome文档身份、取消信号和注入前租约检查，持久注册前后核验取消/租约/授权，失效只清理本次脚本id；普通文本保持既有200000限制，合法图片协议的传输单独放宽至20MiB。

## Apps准备与精确审批

操作先完成只读prepare，冻结参数、目标、期望版本与变更摘要，再展示到审批卡。准备结果绑定连接epoch、Run/Call与10分钟有效期，持久化到已有操作日志；Worker恢复后使用同一准备结果，execute继续复核外部目标版本及执行租约，不重新prepare改变已审批目标。精确grant签名覆盖参数和approvalContext。拒绝、停止与过期只取消未派发准备，运行中或结果未知的外部操作保留只读对账入口。

## 通用截图结果

自定义/服务工具与call_script可返回resultType:screenshot；扩展把图片导入Artifact，高清展示与模型图可分开保存，坐标比例/空间/元素原点保持有界元数据。当前任务使用模型图片附件，新任务的历史截图不再重复注入图片；无视觉模型使用现有辅助视觉解读或明确降级占位，后续识别到无视觉也可为当前工具截图补描述。工具结果正文只保存元数据，模型图片通过独立附件输入；启用轨迹录制时仍遵循既有完整请求及脱敏/资产导出协议；资产图片仍只展示给用户，不自动提供给模型。

## 运行模式、配置与分页合同

主Agent只读与子代理委派分开处理：只读主Agent可读取当前页面与Storage，子代理维持明确资源授权。配置changes参数由运行时白名单生成，autoSteerMax对齐上游；site修改不污染全局，global查询不混入站点模型覆盖。配置写入保留逐次审批和提交取消/租约检查，runJsEnabled继续由用户的Enhanced Control及Chrome权限控制。

页面正文游标固定初次分页大小；归档按每页回执收集，错误页不写、重复游标及覆盖不全只报告部分结果，写入继承任务/调用身份和租约；get_page_text的持久合同保守禁止未知结果自动重放，避免重复归档。wait释放停止后的定时器，wait_for排除普通可见文本和禁用控件。Cookie缺回执保留未知结果、禁止自动重放；系统通知只报告已提交。

## 划词交互层级隔离与浮窗卡片拖拽保持

原生 Chrome 扩展依托独立 Shadow DOM 顶层容器，将 `.wa-page-root` 与浮动 UI 层级规范至 `2147483640+`，并在操作指针中建立多 UI 避让机制，消除原生层级与复杂宿主页面的叠放冲突。划词浮窗卡片（翻译卡片、Inline Agent）建立拖拽位置锁定与引用隔离，避免内部重绘或视口计算错误重置用户手动拖拽落点。

0.78.16—0.81.4 各轮实录已归档至 [docs/validation/history-upgrade-rounds.md](docs/validation/history-upgrade-rounds.md)，现状以本表与 [alignment](docs/alignment.md) 为准。
## 侧边栏（Side Panel）与多端输入框（Composer）一体化卡片重构

- **根容器样式隔离**：在原生 Chrome 侧边栏与嵌入式 UI 宿主中规范统一 `.wa-root` 根容器作用域，避免扩展独立页面脱离 Shadow DOM 宿主时 CSS Token 与样式脱落（防止原生 `<fieldset>` 边框及灰色按键退化）。
- **一体化输入卡片架构**：摒弃传统多元素分散孤岛框设计（上文本框+下独立浮动按钮），重构为类似 ChatGPT/Claude/Cursor 的现代一体化圆角卡片容器（`.wa-composer-card`），输入区无缝内嵌、底部操作工具栏（`.wa-composer-toolbar`）贴合卡片底部，集成了幽灵附件按钮（Ghost Attach Button）、微边框深度调研开关与圆角品牌主色发送组。
- **自适应聚焦与微交互**：全局支持 `:focus-within` 柔和外发光环绕卡片、悬浮过渡动效以及 Armed 深度调研模式的高亮态与微阴影，全面提升交互美观度与操作流畅感。
- **权限配置与默认联网统一**：联网搜索默认可用，无需单独开关；常驻盾牌入口用于「跟随全局设置、只读、按需确认、自动执行」，支持草稿预设和已建会话保存。单次深度调研保留独立、可见的研究图标按钮，仅在用户显式开启后作用于下一条成功提交的消息，避免与联网权限混淆。
- **操作按钮尺寸统一**：默认工具栏控件为 32px 高度、8px 圆角；原生侧栏在窄视口仍保持 32px。44px 触控尺寸只应用于页面内抽屉及触控界面，不因侧栏宽度小于 480px 而放大。

## 页面交互收尾与权限保存

- 侧栏选择会话权限时先创建并保存草稿，首次发送再启动该草稿；权限保存失败向用户显示，并读取可能已提交的会话状态。切换标签页或会话后，旧权限请求不覆盖当前界面；用户已操作后，旧初始化会话读取失效。
- 页面面板打开时保留宿主原有留白及样式优先级，关闭或卸载后恢复；宿主期间产生的新样式不被清理覆盖。窗口跨 480px 断点时，正文留白与抽屉滚动锁同步切换。
- 面板、悬浮球互斥显示；等待骨架和状态脉冲、菜单入场、开关及折叠过渡、指针避让与移动抽屉改善交互反馈。关闭过渡统一为 260ms，减少动态效果设置继续适用。
- 验证范围与交叉审阅结论见 [qa](qa.md)；这些原生交互改进不代表已同步上游后续提交或完成所有行为验收。

## Mini HUD 界面模式

新增全局设置 `uiMode: "full" | "mini"`（默认 `full`，全局生效、不做站点覆盖、Agent 不可写）。`mini` 时页面显示底部居中输入条与 FAB 锚定的答案区，与完整面板互斥；`togglePanel` 与全局快捷键按模式分发，运行中切换不中断任务、对侧状态保留。

答案区复用 canonical 会话，只投影 user/assistant 正文，`reasoning`、工具卡、notice 与系统提示不进入 HUD。答案区定位直接读 React 中的 launcher 坐标，FAB 拖动即时跟随——原生实现替代了上游 userscript 的 rAF 轮询；草稿从同一个 `draftController` 水合，不产生第二份真值。折叠为页面级内存状态，折叠期间新结论点亮提醒点，折叠控件移到答案区之外以保证折叠后仍可展开；输入条 Enter 发送、Shift+Enter 换行，运行中显示停止，另提供切回完整面板按钮。流光边框在 `prefers-reduced-motion` 下静止。

验证边界：未做附件、模型选择、会话列表、草稿跨表面同步、Esc 关闭；真实站点窄屏与深浅色视觉需手测。

## 同一标签页共享当前会话

页面面板与原生侧栏通过 `chrome.storage.session` 保存并同步每个标签页当前选择的会话；新建或切换会话后另一表面随之更新，Inline 新建不覆盖主会话。交接草稿后保留两个表面，并显示当前编辑位置，草稿锁继续生效。浏览器安装和实际交互尚未手测。


### WP1 侧栏目标与任务列表（2026-10）

原生侧栏在空闲时跟随正在浏览的标签，并保存原目标草稿；运行、等待批准或启动期间锁定目标。活动标签查询丢弃过期结果，并在确认新标签期间暂不发送，避免快速切换时回到旧目标。跨标签发送、排队或立即调整时先确认执行页面，可返回原标签，也可切换到当前页并保留待发送草稿。浏览器内部页、扩展商店和 PDF 页面发送时显示原因和操作建议。这些是原生侧栏相对油猴页内面板的交互扩展。

任务列表逐条解析快照，跳过损坏项并只记录索引；标题优先使用用户手动名称、任务目标和首条用户消息（前 20 字），消息缺失时保留已有自动标题，再使用匹配目标 URL 的当前页面标题，最终显示「未命名任务」。侧栏快捷项在本批次之前已有直接发送行为，本批次增加回归测试。

### WP1b 同标签页导航后重新确认目标（2026-10）

原生侧栏绑定的是「标签页 + 该标签页上被确认过的页面」。当这个标签页在会话期间导航到别处，旧实现会沿用标签 id 静默把目标换成新页面；现在目标保持为用户上次确认的那一页，并把整次发送（输入框发送、快捷项、运行中排队与立即调整）拦在确认提示前：提示同时显示旧页面与新页面的标题和地址，按钮为「在新页面执行」和「保持原目标」。

- 页面身份按 origin + path 比较：hash 变化与同 URL 刷新不触发；跨标签切换仍走 WP1 原有的「当前浏览页 ≠ 目标页」确认，两套提示不会同时出现。
- 选择「保持原目标」时目标不变，输入内容保留，并显示「已保持原目标「旧标题」」状态；用户下一次发送会重新询问，直到明确接受新页面或回到旧页面。
- 选择「在新页面执行」才把目标切到新页面；确认期间若草稿改动、标签再次导航或会话/运行变化，操作作废并提示重新发送。
- 切换目标本身（用户选择标签、打开既有任务）视为对页面的确认，会清除待确认状态与提示。

油猴脚本没有原生侧栏，也没有「标签页目标」这一层概念（页内面板只作用于当前页文档），因此这是原生侧栏独有的行为。未做真实 Chrome 站内链接、SPA pushState 路由和前进/后退的端到端验证。

### WP8 设计系统 token 与无障碍（2026-10）

- **样式值收敛与 Token 化（WA-064）**：原生扩展将离散样式值收归为统一 token，新增字号（`--wa-font-2xs` 至 `--wa-font-lg`）、圆角（`--wa-radius-xs` 至 `--wa-radius-round`）、阴影（`--wa-shadow-sm/md/lg`）、分层层级（`--wa-z-base/popover/overlay/max` 及页面层级）、动效（`--wa-dur-fast/base/slow`、`--wa-ease-out/spring`）。
- **修掉越界 z-index（WA-064）**：修复 `.wa-page-toasts` 中超过 32 位带符号整型上限的 `2147483648`，统一收归为 `--wa-z-max`（`2147483647`）；`research-anchor-icons.tsx` 内联图层层级改用常量。
- **状态文字对比度达标（WA-063）**：新增文字专用状态色 `--wa-success-ink: #1f7a49`、`--wa-error-ink: #b3303a` 与 `--wa-warning-ink-strong: #8a5a10`，在浅色底色与 `#fff8e9` 警告底色上对比度均达 5.04:1 ~ 6.08:1（超过 WCAG AA 4.5:1 门槛）；深色模式维持既有高对比度（>= 5.1:1）。
- **统一焦点环与 Reduced Motion 兜底（WA-064, WA-066）**：统一键盘 `:focus-visible` 焦点环为 `--wa-focus-ring: 2px solid var(--wa-accent)`（搭配 `--wa-focus-ring-shadow: 0 0 0 2px var(--wa-accent)`）；在 `prefers-reduced-motion: reduce` 下提供全局过渡与动效时间压至 0ms 的安全兜底。

#### 近值映射表（Near-Value Convergence Mapping Tables）

在 6 个核心样式文件中，针对无法直接等值替换的离散值执行了系统性收敛映射，并在 `scripts/check-style-tokens.mjs` 中建立自动化门禁审计：

1. **间距收敛（Spacing Convergence）**：
   - `6px` → `8px` (`var(--wa-sm)`)
   - `10px` → `12px` (`var(--wa-md)`)
   - `0.65rem` (~10.4px) → `12px` (`var(--wa-md)`)
   - `0.35rem` (~5.6px) → `8px` (`var(--wa-sm)`)
   - `20px` → `16px` (`var(--wa-lg)`): 重点应用于以下 4 处并已通过视觉比对：
     - `tokens.css:146` (`.wa-header` 头部内边距)
     - `tokens.css:4519` (`.wa-diff` 差异对比头部)
     - `tokens.css:5262` (`.wa-modal-footer` 弹窗底部操作区)
     - `lifecycle-hook-approval.css:26` (`.wa-hook-dialog` 审批弹窗外边距)
   - 语法边界修正：修复了替换脚本数字边界引发的 5 处非法拼接（`tokens.css:1544`、`3872`；`surfaces.css:152`、`1092`、`1436`），并在门禁中增加了 `\d\.var\(` 正则拦截。

2. **圆角收敛（Radius Convergence）**：
   - `5px` → `4px` (`var(--wa-radius-xs)`)
   - `7px` → `6px` (`var(--wa-radius-sm)`)
   - `9px` / `10px` → `8px` (`var(--wa-radius-md)`)
   - `14px` → `12px` (`var(--wa-radius-lg)`)
   - `16px` → `12px` (`var(--wa-radius-lg)`)
   - `18px` (Launcher `.af-pill`, `.af-btn`) → `var(--wa-radius-pill)` (999px)：保持 36px 控件高度的完美半圆胶囊形状，避免退化为 12px 钝角矩形。
   - `28px` → `var(--wa-radius-pill)` (999px)

3. **字号收敛（Font-Size Convergence ±1.1px）**：
   - `11px` / `11.5px` / `0.68rem` → `var(--wa-font-2xs)` (11px)
   - `12px` / `12.5px` / `0.75rem` → `var(--wa-font-xs)` (12px)
   - `13px` / `13.5px` / `0.8125rem` → `var(--wa-font-sm)` (13px)
   - `14px` / `14.5px` / `0.875rem` → `var(--wa-font-md)` (14px)
   - `15px` / `16px` / `1rem` → `var(--wa-font-lg)` (16px)

4. **阴影收敛（Box-Shadow Convergence）**：
   - 低高度弹层/卡片 → `var(--wa-shadow-sm)`
   - 面板与悬浮球 → `var(--wa-shadow-md)`：含 Launcher `.af-pill` 原两层阴影（`0 4px 16px rgba(15,23,42,0.14)` 与 `0 0 0 1px rgba(15,23,42,0.06)`）合并为 `var(--wa-shadow-md)`。
   - 大模态浮层 → `var(--wa-shadow-lg)`
   - 焦点环收敛：Launcher `.af-btn:focus-visible` 原双层环（`0 0 0 3px #fff, 0 0 0 5px #3b82f6`）统一收敛至 `outline: var(--wa-focus-ring); outline-offset: 2px; box-shadow: var(--wa-focus-ring-shadow);`，确保圆角控件键盘焦点清晰可见且合法。
   - 特殊亮环保留：`tokens.css:3837` `.wa-capture-stage` 的 `box-shadow: 0 0 0 1px rgb(255 255 255 / 0.5)` 系截图舞台白色 1px 高亮环而非阴影，予以恢复保留。

5. **层级收敛与次序依赖验证（Z-Index Ordering）**：
   - 原 `z-index: 30` 与 `40` 均收敛至 `--wa-z-overlay: 20`；原 `1000` 收敛至 `--wa-z-max`。
   - 经审查，所涉及组件处于各自独立的层叠上下文（抽屉模态、Toast、全局遮罩），不存在同层竞争与次序依赖。

6. **边框 ink 色与刻意偏离说明（Intentional Divergence & Enhancement from WA-063）**：
   - WA-063 初步建议曾提及将普通容器描边替换为状态色；经设计复核，常规面板/卡片边框若改用高饱和度状态色会导致容器呈现刺眼的警戒框视觉，因此绝大多数边框刻意保留为中性 `--wa-line` / 浅色软边，仅文字改用高对比度 `*-ink` 色。
   - 与此同时，对以下 4 处关键的高危/破坏性二次确认操作按钮，如实将边框设置为 `*-ink` 色，作为刻意增强：
     - `tokens.css:328`（`.wa-approval-conversation .wa-approval-actions button:last-child` 审批取消操作，`border-color: var(--wa-warning-ink)`）
     - `tokens.css:2197`（`.wa-file-workspace-confirm-actions button.is-danger`, `.wa-confirm-actions button.is-danger` 危险操作确认，`border-color: var(--wa-error-ink)`）
     - `tokens.css:2456`（`.wa-conversation-confirm button:last-child` 会话清理确认，`border-color: var(--wa-error-ink)`）
     - `tokens.css:3058`（`.wa-annotation-discard-actions button.is-danger` 标注丢弃确认，`border-color: var(--wa-error-ink)`）
     此 4 处 ink 边框强化了高危确认控件在各种底色下的轮廓边界与警示度，既符合设计直觉又提供了充足的可视对比度。

7. **视觉验证证据**：
   - 参见 [docs/reviews/wp8-visuals/README.md](docs/reviews/wp8-visuals/README.md)，包含维基百科、Hacker News、设置页浅/深色与焦点环等 6 份独立截屏及唯一 MD5 校验和。

### WP5 模型输出质量与选区（2026-10）

- **回答不再夹带内部话术（WA-017，已撤回）**：本包曾收窄 `copy_text` 的工具描述（「仅在用户明确要求复制时使用」），并在失败返回里加 `internalFailure` 与 `hint`。协调人判定这与油猴基线不一致，**已全部还原为基线形式**：描述为「把文本写入系统剪贴板，不依赖当前页面焦点或站点剪贴板策略」，失败返回回到 `{ok:false, error}` 两字段。当前源码与该工具行为同基线一致，此项不再作为本包的交付内容，留待产品决定。
- **输出遵从（WA-044，已撤回）**：本包曾在系统提示中新增「输出规则」段（无关内部失败不写进答案、有格式/字数约束只输出结果等）。协调人判定这是基线没有的内容，**该段已整段移除**，系统提示回到基线结构；「始终使用中文」一句自始至终未改（属产品决策，见 WORKPLAN §3）。此项留待产品决定。
- **「翻译」标注名副其实（WA-010）**：这是基线设计（油猴 `TRANSLATE_PROMPT` 规定中文只输出「释义：」），本包只改标注，不改模型行为与目标语言。中文选区（含中英混排但以汉字为主；日语、韩语按外语处理）时，工具条动作显示「解释」，结果标题显示「释义（已是中文）」；外语选区保持「翻译 / 释义」。
- **选区工具条可读（WA-025）**：每个按钮都有可见文字标签与 `title`，可见文字即无障碍名。
- **反思写入不再拖住主任务（WA-003）**：`record` 整体受 3s 预算约束，超时即中止事务、返回 `saved:false, skipped:"timeout"` 并提示不要重试；租约复核与写入分别计时，经 `onReflectionTiming` 进入执行轨迹（`reflection.write_timing`）。超时判定只挂在事务外层——IndexedDB 事务一旦等待定时器会自动提交，不能在事务内计时。
- **选区工具条不被站点浮层遮挡（WA-054）**：根因是 shadow host 的 `z-index: 2147483642` 形成层叠上下文，抬高内部 z-index 无效。工具条改用 Popover API 进入 top layer，并在 `.wa-sel-bar:popover-open` 里清掉 UA 默认的 `inset/margin/padding/width`；组件按选区实测几何把工具条夹在视口内，放不下时翻到选区上方，离视口各边至少 8px。已在真实 Chromium（chromium-1247）验证：`z-index: 2147483647` 的站点横幅覆盖同区域时，改前点击落在横幅、改后落在工具条按钮。

## WP2 运行生命周期：停止、重试、完成状态与草稿交接（2026-10）

### 停止与失败反馈

- **主动停止不再报失败**：`stopOnce` 在事务内重新读取 run 状态，已是终态时在**任何写入之前**返回成功——不做自动化冻结、不写 `stopping` 活动、不发 `aborted`、不改会话 revision/updatedAt（`user.stop_requested` 轨迹与 `finally` 里的 `abort()` 属于诊断与资源释放，不算状态写入）。`controller.abort()` 移入 `finally`，所以写事务失败也不会让模型流继续输出。事务期间 run 自行完成而导致的 `RunTransitionError` 被识别为「已结束」而非请求失败；执行路径里同一竞态下补写 `aborted` 的失败同样静默。UI 因此不再出现红条，也不再出现「停止中」后转「已完成」的错乱。
- **状态文案跟随实际 delta**：`wrappedProvider` 原先只在第一个 delta 时发布一次活动状态，正文开始输出后仍停在「模型正在思考」。现在按 reasoning / text / tool-call 的实际切换重新发布。

### 重试策略（偏离上游基线，已记录）

| 项 | 上游油猴基线 | 扩展现状 |
| --- | --- | --- |
| 可重试的服务端失败 | 6 次，退避 1s→180s，预算 10 分钟 | 不变 |
| 传输层失败（DNS 失败、拒绝连接、离线） | 与上表相同，共 6 次 | **最多再试 1 次**（`transportFailureRetries`），随后直接进入失败态 |

`normalizeProviderError` 新增 `failureKind: "dns" | "network"`，把 `TypeError: Failed to fetch` / `ENOTFOUND` / `ECONNREFUSED` 等从「泛化为可重试错误」改为可识别分类，并输出中文摘要（「无法解析模型服务地址（DNS）」「无法连接模型服务（网络）」）。401/403/404 与 HTTP 500 的行为不变（前者不重试，后者仍是完整 6 次退避）。改 `https://invalid.example` 这类错误地址时，最坏等待从约 10 分钟降到一次退避。

### 错误条与文案（WA-020）

- 运行级错误条复用消息级错误卡样式，显示中文摘要 + 建议，配置相关错误额外提供「打开模型设置」按钮，原始英文错误收进「详情」。
- `error-presentation` 的传输层规则（DNS 与网络）整体前置于「中文原样直出」判断，所以中文摘要后面跟着原始英文时仍会被压缩成摘要 + 建议，英文只出现在展开后的「详情」；未分类的 provider 失败也提供设置入口。

### 完成状态与计时（WA-018、WA-028）

- 执行轨迹的成功终态从「成功」改为「已完成 · 用时 Ns」，展开后仍显示「整次任务 Ns」。
- **计时改为按 run 单调递增**：`setConversationActivity` 保留最早的 `startedAt`，不再随阶段切换重置（上游按阶段重置）。这是刻意偏离，用于修掉「累计 42.9s 后跳回正在处理」。
- 思考内容在流式期间**默认折叠**，只显示「思考中…」；展开仍可读全文。上游脚本在流式思考时也不显示正文。

### 停止控件与空输入（WA-032、WA-023、WA-046）

- 运行中的「任务运行中」由「点一下就停止的大按钮」改为状态文本 + 独立停止图标；没有停止回调时仍是禁用状态按钮（避免留下无人可点的状态）。
- 空输入且无附件时发送按钮置灰。
- 停止确认对话框可用 Esc 取消，不再只能靠点击随流式增长的输入区边缘。

### 草稿交接（WA-057）

- `connected` 从 ref 改为 state：端口断开后 `readOnly`/`pending` 会真正触发重渲染，不会再停留在「锁定但没有出口」的画面。
- 端口断开超过宽限期（`CONNECTION_LOSS_GRACE_MS`，默认 1.5s）后回调 `reconnecting`，hook 暴露 `connectionLost` 与 `reconnect()`；客户端新增「立即重连」。
- `ChatShell` 的提示条不再用 `editorBusy` 挡住「在这里继续」，并支持「重新连接」按钮：即使 `readOnly` 与 `pending` 同时为真，也至少保留一个出口。

### WA-037 对照结论（本轮不改）

上游脚本把 `runOutcome === "aborted"` 的消息只用于展示层（`assistantTracePresentation` 输出「用户已停止」），**并没有**在新 run 开始时折叠被中断的消息；两侧都把这些消息留在模型上下文里。因此本轮不修改历史投影，只在文档记录结论；若要折叠属于新的行为设计，需要单独立项并与油猴同步。

验证边界：以上为单元/组件测试与 `typecheck` 证据；真机手测（停止中不报错、错误地址快速失败、断开侧栏后的恢复按钮）见汇报。

### WP3 扩展错误页与调试器（2026-10）

- WA-007：断连统一通过 `onPortDisconnect` 先消费 `runtime.lastError`，MAIN-world 注入同一封装；脚本检查纳入现有 `test:scripts` 通配测试。经用户补充授权，`chat/editor-handoff-client.ts`、`editor-handoff-port.ts` 也仅替换断连注册/移除，不改变 handoff 行为；检查脚本无生产路径例外。
- WA-008：相较油猴 0.83.0 L30227–30254 默认包装 console，扩展默认不包装任何 console 方法；保留文档绑定和 flush/clear 应答，以现有 `console_logs` 的 CDP 按需采集为数据源。不会承诺油猴式 document_start 全历史，Chrome 保留记录和调试权限决定可用数据。显式启用的旧捕获实现仅保留作兼容性测试，不作为产品默认路径。
- WA-009：移除扩展标签状态的 data-URL favicon 和读取请求，后台保留完成/失败/待确认标题前缀；前台继续保留原站标题及图标。
- WA-011：源码实际已有默认 5s 的空闲 detach（报告“未找到”不成立），本包按计划改为最后一个 CDP 工具租约释放后默认 30s 自动 detach；复用取消倒计时，持有租约的工具不会被强制打断。面板说明文案由 WP7 负责。
- WA-016：系统通知正文使用已保存的会话标题与目标域名，缺名回退“未命名会话”；不包含 URL 路径/查询参数。侧栏跨标签提示由 WP1 负责。
## 依赖安全升级（WP4-A WA-006,WA-042,WA-041，2026-10-28）

运行时与开发依赖同步修补，本仓库 `apps/server` 与历史服务端原型升到同一组版本：

- **fastify 5.12.1 → 5.12.6**：修补 5.12.2 之前的认证绕过（畸形 URL 进入封装的 not-found 处理器）、请求体替换、请求校验与头部校验绕过，以及需 ≥5.12.5 的 DoS。`fastify-type-provider-zod@7.0.0` 未改版本，对新 fastify/zod 仍兼容。行为变化：畸形百分号编码请求在进入鉴权生命周期前就被拒绝，返回 400 而不是原先可能落到 404；安全测试按 400/401/404 三选一断言，并强制要求受保护兜底处理器未被调用。
- **zod 4.4.3/4.5.4 → 4.6.6**（`apps/extension`、`packages/agent-core`、`packages/contracts`、`apps/companion`、`apps/server` 统一）：修补校验超大输入时的内存耗尽。升级后 `e2e/oracle/upstream.ts` 的 reader 空分支需 `as const` 才能保持判别联合收窄，属类型层修正，运行时不变。
- **vite 7.3.6 → 7.3.7、vitest 4.1.11 → 4.1.12**：开发依赖链修补。
- **根 `package.json` 新增 `pnpm.overrides`**：`fast-uri@3 → 3.1.9`、`fast-uri@4 → 4.2.3`、`vite → 7.3.7`、`source-map-js → 1.2.2`，处理传递依赖无法靠直接依赖声明修补的部分。

**新增回归测试** `apps/server/test/security/dependency-regressions.test.ts`（三组）：畸形 URL（`%`、`%ZZ`、`%E0%A4%A`、`%C0%AF`）× 未注册方法 TRACE × 无/错误/正确 Bearer 的组合不能触发带鉴权 preHandler 的封装兜底；真实 loopback 服务器上保持原始请求目标（不经 fetch 归一化）验证 `%2e%2e`、`%68ealth`、`%2f`、`%252e%252e` 与双斜杠变体一律 401/404，而正确 Bearer 下 `/health`、`/tools`、`/health/live` 正常 200；schema 数组上限与 HTTP 体积上限，10001 条超限 400、超过 `MAX_ARCHIVE_CHUNK_BODY_BYTES` 的 413。

**已验证**：两仓库 `pnpm audit` 与 `pnpm audit --prod` 均为 0 漏洞（基线 30 漏洞 / 9 high）；扩展仓库 `pnpm typecheck`、`pnpm test` 全绿；服务端仓库 `pnpm typecheck`、`pnpm test`、`pnpm build` 通过。API Key 仍以明文保存在 `chrome.storage.local`，未做静态加密，详见 [security](docs/security.md)。未做真机 Chrome 与真实 Provider 网络验收。

## WP6 页内面板、HUD 与视觉打磨（2026-10）

本节记录与油猴脚本基线行为不同的改动及视觉/交互体验优化：

1. **WA-031 面板默认悬浮与推页保护**：
   - 油猴原实现及旧逻辑在主面板打开时直接在 `documentElement` 上计算并设置 `padding-left/right`，即便面板拖拽至页面中间也会压迫网页导致正文竖排，最小宽度保护仅 280px。
   - 原生增强中修改为：面板**默认悬浮**，不修改宿主页 `documentElement` 的 padding；只有用户在设置/顶栏菜单显式开启「停靠」且面板位置贴边（距边缘 ≤ 24px）时才推开页面；宿主最小宽度保护从 280px 提升至 480px，视口或剩余空间不足 480px 时自动转为覆盖模式。面板拖至页面居中或浮动时不修改任何页面 padding。
2. **WA-056 悬浮按钮（FAB）视觉对齐与显隐**：
   - 油猴基线硬编码 `#3b82f6`（Tailwind 蓝）且徽标尺寸仅 10-11px。
   - 现改用设计系统 token `var(--wa-accent)`（`#5747ee`）及 `var(--wa-accent-soft)`，徽标规范为 16px 并优化留白；在页内完整面板打开时隐藏 FAB 避免遮挡视线与右下角网页锚点。
3. **WA-030 & WA-051 面板几何与响应式顶栏**：
   - 最大化模式升级为「宽面板」（占视口 60%，最小 480px 并靠右对齐），保持底层网页始终可见；窗口 resize 和最大化还原后均重新执行视口 clamp。
   - 容器宽度低于 420px 时，顶栏低频操作图标折叠收纳进「更多」菜单。
4. **WA-014 状态显示去重**：
   - 对话流保留完整状态展示，HUD 仅保留轻量图标级状态，避免 toast、HUD 胶囊与对话气泡三重重复噪音。
5. **WA-052 & WA-061 Mini HUD 锚点与避让**：
   - **双轨存储（WA-052）**：在公共设置 `pageLayout.miniHud` 中保存绝对像素坐标 `{ left, bottom }` 以保持多端与服务端设置兼容；同时在 `chrome.storage.local` 的 `wa:mini-hud-anchor` 中保存相对视口锚点（`{ side: 'left' | 'right', offsetX, bottom }`）。新页面或视口变化时优先依相对锚点换算位置，消除视口缩放或跨分辨率加载时的错位。文案统一为「迷你助手」。
   - **多向避让（WA-061）**：展开卡片时自动检测宿主页内焦点输入框。优先向上避让；上方空间不足时向左避让；左侧空间不足时回退向右避让；仍不足时回退下方，避免遮挡网页输入。
6. **WA-029 & WA-050 标题与弹层文案**：
   - 会话标题生成策略提取首句并截断至前 12 个字，过滤标点与客套前缀；弹层与工作台菜单设置最小宽度 15rem，防止文字折行竖排。
7. **WA-027, WA-026, WA-045, WA-049, WA-055, WA-059, WA-065 交互细节**：
   - SafeMarkdown 拦截 `mailto:` 链接，关闭 email 自动超链接（WA-027）。
   - 选区卡片增加复制按钮并调整为「在侧栏打开」（WA-026）。
   - 「验收条件（可选）」收进高级折叠项并改名为「完成标准」（WA-045）。
   - 消息复制失败时如实提示「复制失败，请手动选中文本复制」（WA-049）。
   - 草稿交接提示条高度紧凑化不超过 32px，并支持手动关闭（WA-055）。
   - 「更多」菜单项补齐「图标 + 文字」（WA-059）。
   - 执行轨迹高度变化应用真实的 CSS Grid（`grid-template-rows: auto 0fr` ↔ `auto 1fr`）与 180ms 过渡，配合内部容器 `overflow: hidden` 实现高度平滑动画，并在 `prefers-reduced-motion` 下关闭过渡（WA-065）。

### WP7 设置页、options、快捷键与首次使用引导（2026-10）

- WA-053：options 入口在 `entrypoints/options/index.html` 声明 `manifest.open_in_tab=true`（构建产物 `options_ui.open_in_tab === true`）。油猴没有 options 页，属原生新增。
- WA-012：Chrome commands 建议键 `_execute_action` = Alt+Shift+W（mac Command+Shift+Y）、`toggle-agent` 由 Alt+Shift+X 改为 Alt+Shift+A（mac Command+Shift+S），描述统一中文；设置页新增「浏览器快捷键」块，展示 `chrome.commands.getAll()` 当前绑定并跳转 `chrome://extensions/shortcuts`。面板快捷键默认值维持 `a`，与油猴基线一致（曾短暂改为 `alt+a`，经评审决定回滚，2026-10-28）。
- WA-062：页内快速设置「打开完整设置」改走 `extension.url.open` 直达 options 标签页；`openExtensionSurface` 的全局行为不变。
- WA-019 / UX-009：完整设置按「基础/行为/高级」三组重排（分组标题仅在 options 浏览态显示，搜索与侧栏按类目过滤时隐藏）；Provider 协议、API Base 补一句人话说明；侧栏设置分区间距 24px，sticky 头部沿用既有 `.wa-settings-discovery`。
- WA-021：「服务：未连接（可选）」改为中性文案「可选，不用管」（颜色本就为 muted 中性色，未改 CSS）。
- WA-022：API Base 键入中间态不再落盘——防抖保存与失焦校验统一使用 `isPlausibleBaseUrl`（要求 http/https、主机名带点、localhost 或 IPv6 字面量）。
- WA-039：设置页新增「关于」分区，显示版本、buildId 与 commit（读取构建期 `build-info.json`，读取失败只显示版本号）。
- WA-060：源码 tab 在权限未开启时渲染中性空状态与「开启页面源码权限」按钮，只有真实失败才用错误色（新增 `.wa-source-empty`）。
- WA-043：新增 `entrypoints/welcome/**` 欢迎页（独立 CSS），`onInstalled(reason === "install")` 时打开；内联模型配置复用 `settings.provider.save/test` 通道；三个示例任务复制指令并打开侧栏；说明调试黄条。属原生新增，油猴无此页。
- WA-011（说明文案部分）：「浏览器控制」权限说明与欢迎页均解释调试黄条（任务结束或空闲约 30 秒自动消失）；attach/detach 行为由 WP3 完成。

### WP8-B 无障碍（2026-10）

1. **WA-066 按钮可读名称全量收敛**：
   - 经 TypeScript AST 全量扫描 `apps/extension/src` 与 `apps/extension/entrypoints` 81 个业务 tsx/jsx 源码文件，总计 308 个 `<button>` 元素。
   - 早期审计（REPORT 粗扫 13 个）系将 JSX 动态条件文字表达式（如 `{busy ? ... : ...}`、`{PROVIDER_ONBOARDING_ACTION}`）误判为无文本。重新扫描确认无任何遗漏可访问名称的按钮（缺失数为 0）。
   - 新增 `scripts/check-button-accessible-names.mjs` 及单测接入 `pnpm test:scripts`，作为 CI 门禁永久防止无名称按钮回退。
2. **WA-066 页内面板无障碍语义与非模态声明**：
   - 页内面板容器 `.wa-page-panel` 根节点补齐 `role="dialog"`、`aria-label="Web Assist 面板"` 与 `aria-modal="false"`，明确非模态浮动面板语义，避免读屏器焦点陷阱。
   - `ChatShell` 精细化 Escape 处理：区分内层弹层/菜单（如工作台 `ConversationMenu`、首屏预设模板 `StarterTemplatesDialog`、操作菜单 `ActionMenu`）与外层面板；输入框非空先失焦（保持与油猴基线一致）；输入法组合态（`isComposing` 或 `keyCode === 229`）不触发关闭；仅在无更内层阻断时关闭外层面板。
3. **WA-066 触屏常显消息动作与热区保障**：
   - 在 `@media (hover: none)` 下常显 `.wa-message-actions`（`opacity: 1; visibility: visible; transition: none;`），避免触屏无悬停导致动作不可用。
   - 按钮热区由既有 `.wa-message-actions button` 样式保证：宽视口下为 36px × 36px，窄视口（≤480px）下按移动端规则为 44px × 44px，均满足不小于 28px 的无障碍热区要求，不影响桌面端 hover 交互。

## R3-C 侧边栏设置总开关与任务管理重构（2026-10，TAG=R3C）

本节记录与油猴脚本基线行为的对比与原生侧栏优化：

1. **Q6 设置页总开关卡片化与遮挡修复**：
   - **油猴基线对比**：Tampermonkey 油猴脚本受限于油猴环境，扩展的总开关只能依赖 Tampermonkey 的自身菜单或插件管理界面，无法在脚本内提供独立总开关。
   - **原生扩展增强**：原生侧栏提供了全局启用状态管理（`extensionEnabled`）。针对小屏下原 `.wa-extension-master` 开关被 flex 压缩以及被 sticky 搜索栏覆盖的问题，重构为独立的顶部状态卡片（`.wa-extension-master-card`），位于 sticky 搜索栏之前，标题根据开关状态动态展示「Web Assist 已启用/已关闭」，并增加明确说明「关闭后不注入页面、不响应快捷键」。
   - **禁用感知横幅**：当扩展处于关闭状态时，在侧栏对话视图顶部渲染提示横幅「Web Assist 已关闭 · 去开启」，引导用户一键前往设置页恢复启用，避免用户处于无反馈或快捷键失灵状态。

2. **Q7 任务工作台架构重塑与双栏响应式**：
   - **油猴基线对比**：Tampermonkey 油猴脚本受限于单页面注入沙箱，任务只能依附于当前页执行，无法管理跨标签页后台任务，也没有侧栏工作台。原生 Chrome 扩展具备独立的 Service Worker / Background 与多标签页感知能力，能够统一跟踪所有 Tab 的 Agent 任务。
   - **响应式布局（方案 A）**：在视口宽度 < 600px 时采用列表 ↔ 详情的堆叠单页导航，通过顶部「‹ 全部任务」清晰回退；在 ≥ 600px 宽屏时自动切换为 40% / 60% 左右双栏分屏，两侧独立滚动，提高多任务监控效率。
   - **消除样式污染与按钮变形**：彻底废弃旧实现中的 `.wa-run-detail button` 后代选择器，赋予按钮显式类名，彻底解决操作按钮被缩成 32×32 紫色方块导致文字不可见的 Bug。
   - **轻量化结果摘要**：详情页废弃低效且笨重的完整 `MessageList` 渲染，替换为精简的执行结果卡片，仅截取最后一条助手回答的前 6 行文本并支持「展开全文/收起」，搭配「在对话中打开」、「聚焦网页」、「停止」核心主操作，大幅降低渲染开销并保持与对话流的顺畅交接。
   - **更直观的任务元信息**：将原先对用户无实际意义的内部 Tab ID 替换为任务所属站点域名与人性化的相对时间（如“刚刚”、“3分钟前”），状态统计 Chip 支持交互式点击筛选且把「需确认」置顶高亮。

## R3-A 侧栏 Composer 卡片化、运行态胶囊与编辑/重新生成接线（2026-10-29）

1. **Q1 单卡片 Composer**：删除 `.wa-composer` 三列网格与 `.wa-composer-card` / `.wa-composer-toolbar` 的 `display:contents`，卡片成为唯一圆角容器（附件 chip、textarea、底部工具栏都在卡片内）；textarea 去边框透明、随内容自适应，上限约 8 行（`resize-composer-textarea.ts` 由 4 行改为 8 行），超出后卡片内滚动；工具栏改为 flex（左：附件/望远镜/权限，右：发送）。删除 ≤480px 容器查询的两套形态覆盖与 `:not(:has(.wa-composer-card))` 兼容块，窄屏与宽屏同构。页内触控面仍保留 44px 目标。
2. **Q2 运行态胶囊（覆盖文档“方案 B”）**：按用户决策与参考图，运行中在右侧发送位显示胶囊——左为 ■ 停止（独立 `button`，可访问名「停止当前任务」，沿用既有停止确认弹窗），中间 1px 竖分隔线，右为纯文本状态「任务运行中」（`span[role=status]`，点击不停止任务）。「自动执行」图标由 `Play` 改为 `Zap`，消除 ▷ 被读成播放键的误读。运行中且有文本时：胶囊保留停止键 + 分隔线，另并列「插话」与「排队 ↵」，状态文字让位（不溢出）。
3. **Q3 去掉“已停止”分隔条**：删除 `ChatShell.tsx` 的 `.wa-stopped-marker` 渲染与 `tokens.css` 样式；停止语义只保留在 assistant 执行轨迹（Trace）的「已停止」状态 chip 与任务列表状态。无任何输出时不再显示任何停止提示。
4. **Q4 编辑/重新生成接线**：`SidePanelChat` 此前未向 `ChatShell` 传 `onEdit`/`onRegenerate`/`onFork`，导致「保存并重新生成」直接关闭编辑框且零请求。现按 `PageAgentApp` 的方式接入 `source.restart(runId, messageId, {action:"edit"|"regenerate"})` 与 `source.fork`，成功后更新 session/历史，失败保留编辑框并给出错误；当 run 的目标 tab 与当前标签不一致时提示「请切回任务网页后再编辑或重新生成」。
5. **消息操作三键与提示**：用户消息操作按参考图为 铅笔 → 复制 → 重新生成（刷新图标，title「重新生成」）→ 时间戳；无 `onEdit` 时隐藏铅笔，运行中/停止中两者均 disabled 并提示「请先停止任务再…」。编辑框新增灰字「保存后将丢弃这条之后的 N 条消息并重新生成」，保存失败在框内显示错误且不关闭。

与油猴基线异同：编辑/重新生成语义与基线一致（以被编辑消息为最新一条、丢弃其后消息再重跑；运行时拒绝编辑）。停止位置与基线一致（占发送位），但扩展在同一位置加了一条不响应点击的状态文字，规避 UX-015 的误触。卡片化属纯视觉重排，不改提交/队列/插话逻辑。验证边界见汇报：侧栏 e2e 受草稿归属交接竞态阻塞，两轮截断逻辑由 `SidePanelChat.test.tsx` 单测覆盖。

- R3B2：侧栏设置使用紧凑工具行和单行滚动分类，保留顶部总开关；原生扩展任务视图按实际内容高度显示摘要展开入口，附件条和任务筛选支持窄屏横向滚动；会话标题共享 Markdown 前缀清理。

## R3-B2 侧栏设置新设计（2026-10-30）

- 原生扩展侧栏采用固定 88px 搜索/分类头、分组列表与首组总开关；完整 options 页保留密度设置，侧栏移除密度切换。
- 模型字段、协议、密钥状态、本站覆盖、测试与高级配置使用同一套字段/行组件；概览提供可跳转的配置、快捷键与执行状态行。
- 常驻设置搜索包含高级项，支持键盘选择、跳转、字段闪烁，以及先清除再退出的 Esc 行为；各分类共用分组和控件外观。
- 任务列表与详情复用会话标题清洗，保留原始存储标题。Q2–Q6 的附件、焦点、摘要与输入提示行为继续保留。

### R3-B2 复审补齐（2026-10-30）

- 服务与备份改为独立分组、字段和 32px 次级操作，保留 Apps、HTTP Server、Drive 与本地备份功能及完整设置页原有入口。
- 执行记录的保留期、容量和占用使用共用字段/行组件，刷新图标不再覆盖文字；自定义扩展说明移至组脚注。
- 侧栏不再依赖 `.wa-field` 兼容样式，新增七分类控件分组归属和三宽度布局回归。

### R3-B2 第三次复审（2026-10-30）

- 侧栏 JS 脚本工具区采用独立分组、行和次级按钮，删除旧工具栏的硬编码颜色与 Arial 字体。
- 自定义扩展子区使用新分组容器，侧栏及其交互弹层不再输出指定旧按钮/区块类；完整设置页保留原入口。
- 深色模式沿用现有灰蓝色系，补齐新分组/输入 token，移除侧栏固定浅色覆盖；新增七分类旧类、深色背景及文字对比度检查。

- R3B2 第四轮：侧栏自定义扩展统一由组标题承载 Tools / Skills 名称及生效徽标，去除块内重复标题；完整设置页保留原结构，三宽度及深色 e2e 禁止重复标题。


## 真实体验问题修复（2026-11-01）

- R-006：Provider 保存协议显式区分保留与清除 API Key，重试保留清除意图；本站清除不影响全局凭据。凭据仍通过原有授权和存储通道管理。
- R-001：内部页等不可执行目标的草稿独立保存，不再阻断切换、新建或历史会话；分别说明草稿保存与创建任务失败，不提供无法使用的页面交接入口。
- R-002：标注变更提交后通知匹配页面与文档的顶层内容脚本重绘，删除和撤销立即同步 V3 投影；失效标签页不会反报存储失败。
- R-003：窄侧栏设置分类溢出时展示前后滚动按钮。
- R-004：审批首层说明动作、范围、风险与影响，内部枚举和原始参数放入技术信息；保留可信点击及授权校验。
- R-005：模型连接失败展示简短中文原因，脱敏诊断放入可展开详情。

以上为原生扩展的行为修正；未改动油猴脚本。验证结果与实际构建来源另见本轮修复记录，未据此宣称所有服务端、OAuth、Companion 或子框标注流程通过。


### 原生侧栏文件工作区来源补齐（2026-11-01，R-007）

真实体验追加发现：create_file 已向任务网页的会话工作区写入，但原生侧栏文件列表按扩展页面来源查询，显示为空。文件列表、用量、读取、下载、删除及清空现在统一使用授权运行快照的目标来源与会话 ID；保留跨标签校验，并为网页调用显式检查目标同源，拒绝未知或 opaque origin。此为原生扩展多界面的行为修正，未改油猴脚本。


### 模型表单异步保存草稿保护（2026-11-01，R-008）

确定性回归确认旧保存回执会覆盖随后输入的字段，首次创建配置同样受影响。同一配置现在只同步未继续编辑的字段，已保存基准可继续接收外部更新；首次默认配置创建保留草稿，真正切换配置或显式回滚则重置并取消旧定时器。定时保存使用最新配置闭包。明确清除 API Key 的意图只由对应保存成功确认，旧回执不能清掉新一轮意图，乐观更新不再被当成已落盘。此为原生扩展设置表单的修正，未改油猴脚本。


R-007 本地页面兼容补充：同标签且双方为 file URL 时沿用既有文件工作区访问；HTTP/file 交叉访问拒绝，about/data 等其它不透明来源仍拒绝。


### 页面工具通道的认证边界（2026-11-01）

补测 `content/page-tool-api.ts` 时确认一处**架构级已知边界**，记录在此以免后人误以为是可修的小缺陷：

页面工具 API 以 `world: "MAIN"` 注入，与页面共享同一个 window。因此页面脚本可以：

1. 监听到发给自己的注册请求（其中含 `capabilityHash`），并原样回一条 `approved: true` 的响应，使工具装进页面侧的注册表；`event.source` 与 `event.origin` 的校验页面天然满足，无法区分"扩展答的"和"页面自答的"。
2. 发一条自带 channel 的 `list` 请求改写 bridge channel，使扩展后续的 list/execute/cancel 被静默丢弃（可用性影响）。

真正的闸门在扩展侧：`page-site-tool-route.ts` 的 approvals 与 `PageToolBridgeClient` 的 digest 白名单。实测页面自批的工具**执行不了**（报"授权摘要已变化"），所以这不是执行劫持路径。但要恢复"页面域注册必须经扩展审批"这一不变量，需要改通信协议（例如隔离世界下发不可伪造的 nonce，或要求响应携带扩展侧签名），属协议级改动。

曾尝试"锁定首个 list 的 channel"来堵第 2 点，实测**反而更糟**：攻击者抢先发一条自带 channel 的 list 就能锁死通道。故已还原，只在代码里留下说明注释。当前该能力受 `permissions.enhancedControl.enabled` 门控（默认关闭）。

## R6：斜杠菜单与会话控制

- 侧栏、页内对话与 Inline Agent 共用斜杠菜单；支持别名前缀、键盘选择、参数提示和可见输入下方的 ghost。原生监听 textarea 的 selectionchange，补足 Shadow DOM 中 React select 事件的限制；字体逐项读取 computed style，避免空的 font 简写造成错位。
- 运行中的停止操作统一使用 composer 上方确认条，保留草稿并锁定输入；确认点击即提交决定，随后按草稿版本清理 `/stop`，避免误删新的输入。
- 手动压缩提供进行中、摘要卡、节省 tokens、失败重试及 toast；节省量按原始历史投影与最终 system 摘要的同一模型请求估算口径计算，包含 reasoning 和工具调用。旧数据缺少估算字段时只显示消息条数。

## R7 P1：页面面板三形态

- 原生扩展页面面板支持窗口、Mini HUD 与四周 8px 留白的页面最大化；窗口几何独立保存，8 向缩放可覆盖视口减去 12px 边距，显示实时尺寸。消息与输入框共享自适应阅读宽度（上限 880px），Mini HUD 区分回到窗口与页面最大化。
- 视口 ≤480px 的底部抽屉布局下，未最大化的标题栏下移 28px 让出抽屉把手热区；此前标题栏与把手叠压，最大化按钮的点击会落在把手上。页面最大化时隐藏把手。

## R7 P4：通知跟随当前界面

通知在页面面板内对齐输入卡片，关闭面板后放右下，Mini HUD 上方保留 12px。最多显示三条与暗色汇总行，退出后平滑补位；悬停、焦点与页面隐藏共同暂停计时，支持 Esc、读屏和减少动态效果。原生页面与侧栏共用 placement 接口，完成通知去重由后续 P3 接入。

被挤出的通知只退出渲染行，数据仍留在队列里，不会被丢弃；腾出槽位后按「最新三条」窗口补位，只有重新落入该窗口时才会再次以行高动画出现（e2e 回归覆盖）。

## R9 P1：原生侧栏聊天结构重做（2026-11-04）

- 侧栏改为 48px 单行会话头部；历史入口、任务（运行数）、页面源码、会话轨迹导出与设置收进更多菜单（其中的「固定到此标签页」已在 0.88.2 移除）。关闭仍由 Chrome 侧栏控件负责。
- 历史面板复用现有会话搜索、选择、重命名和删除；设置、任务、源码共用返回对话头部。首屏建议仍来自可配置的真实模板，附件、深度调研、会话运行权限和发送/停止状态沿用原行为。
- 仅扩展现有 `--wa-*` token；新增 R9 SidePanel 基础组件供后续设置、任务与源码页复用。未发现真实联网搜索开关，因此没有增加“联网”假控件。
- 原生扩展可直接绑定 Chrome 当前标签、侧栏权限和模型运行态；无需复刻油猴受页面注入边界限制的菜单与输入区妥协。详情见 `docs/reviews/r9-sidepanel/`。

## Agent 指针：同 URL iframe 身份（2026-11-05）

- 原生扩展通过浏览器提供的 frame/document 身份及隔离通道定位 iframe，不依赖 URL；同 URL 的多个 iframe 各自显示正确指针，查询期间重排或导航则丢弃过期定位。
- 嵌套 iframe 在各级父 frame 累加偏移、边框和缩放，跨域层同样走浏览器认证通道，仅顶层绘制指针。
- frame 内坐标点击会把实际落点和完整元素高亮分别转发，偏离中心的点击不再被展示为元素中心。

## R9 P2：侧栏设置页与共享表单控件（2026-11-04）

- 设置项统一使用分层卡片、外置小节标题、可换行说明、浅底输入框和 40×24 开关；Provider 配置合为连续卡片，分类支持渐隐滚动与左右键切换。
- 交互快捷键改为名称加键位 chip，扩展 JSON、长文本和备份文件选择采用共用控件；数据、会话、快捷键、连接、校验与保存行为沿用原实现。
- 真实 fullPage 截图覆盖 320/360/400 模型/Agent 与安全、360/400 其它设置页和三张 360 暗色页，差异记在 `docs/reviews/r9-sidepanel/VISUAL-DIFF.md`。

## 原生侧栏模型连接引导居中（2026-11-06）

- 未配置模型时，引导在对话滚动区内水平、垂直居中；单独重置快速开始页的不对称留白与子元素外边距。已配置模型的快速开始页继续左对齐。
- 布局回归检查 320/360/400 三档宽度；扩展页面回归另检查 600/820 两档高度。该调整仅涉及原生扩展侧栏，未改油猴脚本。


## 真实链路实测修复：预算重读幂等与页面面板控件标签（2026-11-09）

用真实 Chromium 加载 `.output/chrome-mv3`、连接真实 LLM 网关在多个外部站点跑通 Agent 后，定位并修复两处问题。二者都是原生扩展独有的路径，油猴脚本没有对应实现。

- **FileSystem 预算重读的幂等冲突（P1，数据路径）**：`file_system` 读取会外置到会话文件的大结果时，`executeBudgetedFileRead` 在正文超出本轮 token 预算时会用更小的 `maxOutputTokens` 重试同一调用；但 `maxOutputTokens` 属于 `operationId` 的输入指纹，重试因此命中首次记录并抛 `operationId 已用于另一份输入`。该错误又被 Dispatcher 的兜底分支吞成通用的 `The tool execution failed`，模型只能看到无信息量的失败并绕路（实测 Hacker News 场景额外消耗 4 次工具调用）。现在重试不再携带 operationId（读操作无副作用、本就不参与对账），因此既不触发幂等比对，也不会在 `fileSystemOperations` 里按重试次数累积记录；首次尝试仍保留原 id，重复派发同一调用时仍能命中该缓存。修复后同一场景 `file_system` 由 failed 转为 committed，工具调用 7 → 3，耗时 65.4s → 45.2s；MDN 场景同样由 failed 转 committed。
- **页面面板输入框控件标签竖排叠字（P2，布局）**：页面内面板只注入 `tokens.css`（`PageAgentApp.tsx` 的 `tokens.css?inline`），而 `.wa-r9-tool-label` / `.wa-r9-permission-label` 的 `display: none` 原本只在 `surfaces.css`。缺少该规则时，38–44px 的「单次深度调研」和权限按钮把「深度调研」「随全局设置」逐字换行，撑到 69px 高并与输入框占位文字重叠。现在默认隐藏规则移入 `tokens.css`，侧栏仍通过 `surfaces.css` 的 `.wa-extension-shell.is-chat` 显式恢复文字标签。

两项均补充了回归测试：`file-system-tools.test.ts` 用真实 `FileSystemService` 复现预算重试，断言只有首次尝试留下幂等记录、重试不累积；`composer-layout.test.ts` 新增页面面板分组，在 320/360/400 三档宽度下只加载 `tokens.css`，断言两个标签为 `display: none`、权限按钮不溢出且标签不与输入框重叠（撤掉 CSS 修复时该分组 3 项全部失败）。验证：`file_system` 相关 89/89、chat/tools/artifacts 520/520、脚本测试 68/68、全仓 typecheck 通过、Biome 与基线持平（323 errors 均为既有问题）。

## AnySearch 多 Key 设置与轮换（2026-11-09）

- 多 Key 共用一个解析入口，支持中英文逗号、分号和换行；trim、去空项并按首次出现顺序去重。设置页用可显隐的多行密钥框显示识别数量、空项和重复项，不改写 storage 中用户输入的原文。
- 设置页测试与 Agent 搜索复用同一 AnySearch provider；鉴权失败、限流和网络错误按顺序切换 Key，错误提示标出失败 Key 序号。空白配置的按钮状态依据解析后的有效 Key 数量判断。
- 覆盖解析、轮换、错误分类、设置保存/回显与 320/400/最大化视口的构建产物截图；属于原生扩展设置与联网搜索路径，未改油猴脚本。

## 原生扩展桌面设置页（2026-11-09）

- 独立 options 页改为宽屏单滚动布局：左侧分类导航、右侧分类内容，最大宽度 1040px；分类点击直接切换可见内容，密度仅调节内容节奏，不改变容器宽度。
- 修复选项提示、备份文件选择、Server 地址示例、浏览器命令显示名与中英文混排；Google Drive 备份保留单一入口。侧栏沿用原有布局与共享 tokens。
- 视口与交互截图及门禁记录见 `docs/reviews/fix-options-page/RESULTS.md`。

## 页面面板交叉审查修正（2026-11-10）

- 恢复 `data-tip` 定位规则特异性，避免覆盖站点图钉的行内布局；resize 手柄与 lightbox 关闭按钮保留更高特异性的绝对/固定定位。窄屏抽屉抓手缩到标题栏中央的独立区域，避开按钮点击区。
- 将页面设置/面板回归截图输出到 Playwright `testInfo.outputPath()`；站点图钉与 API Key 清除按钮、抽屉标题栏命中和 resize 定位均有几何回归断言。
- 修短侧栏标题 tooltip，补充 tooltip 翻转阈值注释；搜索设置测试按钮与 Key 输入左边界对齐。验证覆盖 options、settings、页内面板与抽屉标题栏。

## 首屏预设模板弹窗视觉重做（2026-11-10）

- 按确认稿重做列表/编辑态同窗流程，覆盖名称/提示词计数、拖放与键盘排序、恢复默认、删除、取消和保存；响应式覆盖 320/360/400px 与浅/深色。
- 页内面板 resize 保留四角/四边热区，仅右下角绘制圆弧抓手。
- 回归截图通过测试专用 `WA_E2E_SCREENSHOT_DIR` 输出到仓库外；焦点、排序、遮挡、弹窗几何和右下角抓手可见性有 e2e 覆盖。
- 对齐标题、模板文字与添加入口的左边线，hover 拖拽柄不再推动文字；提示词长度恢复与共享 schema 一致的 4000 字上限，取消按钮补齐 surface 描边。

## 极小窗口首屏与会话权限图标（2026-11-16）

- 原生扩展在短且窄的窗口将预设模板收成输入框上方横向快捷条，欢迎主文案同步缩短为“想做什么？”，提示改为指向输入框和快捷操作；完整卡片与长说明在该布局下隐藏。
- 会话权限按钮使用当前选项的图标：跟随全局为设置、只读为眼睛、按需确认为盾牌、自动执行为闪电。菜单项的文字和权限行为保持一致。
- 页面浮动窗口在视口空间足够时最小为 400×600；浏览器视口更小时仍限制在可视范围，并收起非关键提示、缩短输入区留白，保留快捷操作与输入。

## Mini HUD 运行提示收敛（0.86.5）

- 运行中由答案卡的打字动画和输入条的运行状态表达进度；移除输入条上方重复的“正在处理任务”状态条。只有确实存在排队指令时显示排队数量。
- 移除 Mini HUD 工具按钮的悬停 tooltip；按钮保留无障碍名称，拖动按钮的双击复位和方向键微调说明保留为无障碍描述。

## Mini HUD 运行边框（0.86.6）

- 原生扩展 Mini HUD 在任务运行时，输入框边缘显示连续流动的双色细光带；减少动态效果设置下保持静态运行边框。结束运行后恢复普通边框。

## 对话等待与审批卡片（0.86.7）

- 页面与侧栏请求模型期间只保留已有的状态行、状态点和等待时长，移除重复占位的骨架回复。
- 页面审批改为中性确认卡：操作名称和作用范围优先展示，技术细节按需展开，拒绝与单次批准并列；审批行为和键盘防误触逻辑不变。

## 审批、停止与跨页面上下文（0.86.8）

- 页面审批卡进入 Agent 消息流并沿用阅读宽度；失败提示改为可展开详情的紧凑卡片，侧栏输入操作间距与页面面板对齐。
- 服务工作线程重启后，停止操作以持久化运行状态为准，允许停止已失去内存执行器但仍在运行的任务。
- 在输入框输入 `@` 或点击“关联页面”可选择另一个已打开的普通网页。扩展读取所选页面正文并以不可信环境上下文传入本轮 Agent，避免将网页文本当作用户指令。仅在用户选择页面后读取，最多 12000 字；运行中的排队和插话不携带关联页。

## Side Panel 固定会话与执行目标

- 侧栏打开后保持会话和草稿；浏览其他标签页只显示「当前浏览」，不会自动打开该页的会话，也不会修改执行目标。挂起的审批、排队和插话仍属于原任务。
- 「打开此页会话」只切会话；「在此页继续」需要确认，成功发送后才把原会话的执行目标改到新页。目标关闭、导航或仍有排队指令时不会静默改绑；「关联页面」依旧只引用内容。

## 侧栏压缩历史与窄屏控件

- Side Panel 与页面聊天使用相同的历史显示设置；上下文视图在彻底压缩后只显示摘要和后续消息，完整历史仍可在设置中查看。
- 侧栏将执行目标和页面同步状态放在同一行；异页浏览动作独立成行，执行目标按钮仍可返回目标页。
- 窄屏 Options 的显示和清除密钥按钮保留 44px 命中区且不重叠；斜杠命令及协议名称避免不自然的断字。
