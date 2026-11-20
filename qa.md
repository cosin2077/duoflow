# 当前验证记录

## 2026-11-20 Remote Control WebSocket / SSE / 会话 RPC 与真实 LLM 实机验证（0.90.0）

完成 Remote Control 传输层从 Per-Tab HTTP 轮询升级为 Per-Client WebSocket 复用通道（含一次性 `ws-ticket` 鉴权、SSE `/tasks/:taskId/stream`、任务终态 `result` 回传、异常断线 90s TTL 恢复与 `/clients/:clientId/conversations` 按需会话 RPC）：

- **契约与扩展单测**：`pnpm --filter @web-assist/contracts test`（80/80 通过）；`pnpm --filter @web-assist/extension exec vitest run src/features/remote-control/`（51/51 通过，含 `ws-client.test.ts`）；`pnpm --filter @web-assist/extension typecheck && pnpm --filter @web-assist/extension build` 通过。
- **Server 校验与集成测试**：`pnpm --filter @web-assist/server verify`（lint + typecheck + build + 248/248 通过，含 `ws-integration.test.mjs`）。
- **实机 Chromium Playwright E2E**：
  - `e2e/remote-control.spec.ts`（MV3 Worker 重启无损恢复）：1/1 通过（12.0s）。
  - 真实 LLM 外部 Agent 实机联调（加载 `.output/chrome-mv3` + 真实 `apps/server` + `aigate-fast` 模型，模拟外部 Agent 依次调用 `GET /clients` → `POST /tasks` → `GET /tasks/:taskId/stream` → `GET /clients/:clientId/conversations` / `/:convId`）：全链路通过（24.0s），SSE 收到真实 LLM 页面摘要 `result`，WS RPC 读回 5 条完整会话消息。

## 2026-11-14 Batch 1 & Batch 2 交互体验与协议对齐验证

完成产品方案与 UX 审查两批改进收敛：

1. **协议与文件系统**：
   - `TOOL_RESULT_PREVIEW_BYTES` (6144) 与 `TOOL_RESULT_PREVIEW_TOKENS` (1500) 扩容对齐上游 `f481192`。
   - `file_system read` 裸 `nextCursor` 游标连续读取放行。
   - `run_js` eval 执行语义与语法错误自愈指引。
   - `agent.files.read` RPC 多窗口分页隔离。
   - `FileWorkspaceDialog` 剥离临时前缀。
   - 定向验证：`artifacts/tool-result.test.ts`、`agent-core/tool-output.test.ts`、`file-system.test.ts`、`enhanced-control/tool.test.ts` 全绿。

2. **页内面板、阅读宽度与操作指针**：
   - 恢复页内自适应宽度 `--wa-reading-width: clamp(560px, calc(56cqi + 192px), 880px)` 与 32px 基础留白，彻底解决 `e2e/r7-page-modes.spec.ts:132` 历史失败（实机 8/8 全绿）。
   - 操作指针区分 `passive` / `interactive` 模式，终态 3 秒淡出；全方向避让浮动面板并保障接管暂停按钮在窄视口下可见（`e2e/operation-pointer.spec.ts` 6/6 全绿，`e2e/frame-operation-pointer.spec.ts` 5/5 全绿）。
   - Inline 摘录失效会话自动清理并自愈重建；跨 `<mark>` 连续选区放行。
   - Composer 0 秒已接受状态即时呈现运行控件；Trace 与审批卡友好格式化。

3. **设置面板、数据导入与服务连接**：
   - 便携备份 v6/v7 导入 DomainError 异常解包，排除陈旧非租约任务假死阻塞（`backup.test.ts`、`surfaces.test.tsx` 全绿）。
   - Options 概览状态卡片可键盘导航直达对应配置段（`ConfigurationStatus.tsx`、`SettingsView.test.tsx` 全绿）。
   - 390px 堆叠状态卡片右边框修复。
   - `ServerView` 探测失败显式输出「Server 连接失败」与红标（`ServerView.test.tsx` 全绿）。
   - `ProviderForm` LLM 自定义 Headers 实时 JSON 校验（`ProviderFormDraft.test.tsx` 全绿）。
   - `LifecycleHooksView` 新建脚本重名自动消歧（`LifecycleHooksView.test.tsx` 全绿）。
   - `SidePanelChat` 扩展内部页友好标签与抑制注入红标（`SidePanelChat.test.tsx` 全绿）。

4. **全套门禁验收**：
   - `pnpm exec biome check --diagnostic-level=error`：0 errors。
   - `pnpm typecheck`：全工作区 6/6 包 0 errors。
   - `node scripts/check-style-tokens.mjs`：PASS。
   - `node scripts/check-button-accessible-names.mjs`：377 个按钮全通过。
   - `pnpm audit:repo` & `pnpm audit:upstream`：PASS。
   - `pnpm --filter @web-assist/extension build`：生产构建成功（0.86.4，8.08 MB）。

## 2026-11-13 设置说明与搜索排版

AnySearch 密钥控件、识别反馈、测试行分别布局，反馈显式放入第 3 行，修复与 textarea 同处第 2 行造成的重叠。纯说明型 details（字段帮助、诊断详情、存储说明）改为共用 SettingsHelp：hover/focus 显示、Esc 关闭、不占表单高度，浮层限位视口且使用 shared.css 注入 ShadowRoot。密钥显隐、自动保存不变。真正含配置控件的高级区域仍保留折叠。搜索结果跳转优先 focus 实际输入字段，避免说明按钮抢焦点。

验证：ProviderForm/SettingsView 单测 92 项通过；补充含真实 Chromium 设置布局的定向复跑 29 项通过；scripts 68 项、Extension typecheck、Biome check 通过（保留存量 warnings）。相关扩展 E2E 最终 9/9 通过，涵盖侧栏 320/360/400/600px 深浅色、多密钥反馈不重叠、hover/focus/Esc、滚动关闭、键盘焦点保持，以及 options 帮助不改变输入框位置。原生 Chrome 窗口和真实外部搜索 API 未在本轮验证。

干净构建截图与收尾复跑记录见 [docs/reviews/settings-help-20261113/](docs/reviews/settings-help-20261113/README.md)。收尾时在该构建上复跑 settings 单测 186 项、Extension typecheck 与 `settings-help.spec.ts` 2 项。

真实 Chrome 154 复验（同一 0.86.4 产物，非 Chromium-for-testing）：侧栏设置 320/360/400/600px 下输入框与「已识别 N 个 Key」保持 8px 间隙、反馈到「测试搜索」25px、无横向溢出，帮助浮层可见且在视口内，Esc 可关闭，打开浮层不改变分组高度；options 1280px 悬停说明浮层不改变 main 高度。填入无效 Key 点「测试搜索」真实请求 `https://api.anysearch.com/v1/search` 返回 401 并提示「第 1 个 Key：Key 无效」。缺真实 AnySearch 凭据，200 成功路径与限流轮换未验证；原生 Chrome 侧栏外框未能自动唤出，验证取自真实 Chrome 中同源 `sidepanel.html` 渲染。证据见 [docs/reviews/settings-help-20261113/real-chrome/](docs/reviews/settings-help-20261113/real-chrome/)。

## 2026-11-13 面板操作修复

宽头部实际 720px 时展开原更多菜单四项，窄头部仍可打开菜单；显式研究控件已从 Composer、更多菜单、队列编辑移除，原始提示词的 run/会话关联与 researchMode 未自动开启已做真实后台断言。发送键 hover 的 ::before/::after 均不生成内容；停止环通过 SVG stroke-dashoffset 动画实现，运行状态、hover、reduced-motion 和确认停止有真实浏览器断言。

验证：ChatShell/ActionMenu/composer-layout/sidepanel-layout 共 186 项通过（ActionMenu 15 项最终版本单独复跑通过）；scripts 68 项；隔离 production MV3 扩展 E2E 15/15，包含新 panel-control-feedback、R11 侧栏四项、R2 工具栏、宿主样式与经典滚动条、侧栏设置。原生 Chrome 窗口和真实 LLM/OAuth 未在本轮验证。只读子 agent 复核生产差异无源码确认 P0–P2。截图位于 docs/reviews/panel-controls-20261113/。

## 2026-11-12 0.86.4 R2 收尾

最终正式 MV3 build 来源 `a20e863bbf939a908bbf8601d0c6fcc9fa9f155a`，0.86.4、buildId `d036230b8a2be42d`、bundle SHA-256 `d036230b8a2be42d78c90160d8aa199515fb07e4f329f6aafe27f686d64ebcc3`、`sourceDirty:false`。Standards 已复核 Composer/menu armed P2 关闭；280px active fixture 17/17、规则删除负向变异失败/恢复通过，保留 44px 合同。最终 Extension typecheck 通过。两份共享 CSS Biome 0 error/95 warnings、CSSOM 规则归一化一致；12 文件 Biome 0 error/2 warnings。全仓 Biome 仍失败（333 errors/264 warnings；main 对照 340/268，文件集合不同，不作直接差值结论）。Source-ledger progress、surface index、branding、credential、server-parity、style-token 与 accessible-button 审计通过。

Extension 全量单测已 clean rerun：335 文件 / 3915 项两次复跑，第二次全绿（183.8s）；首跑 3897/3901 与后来 `model-processing` 10ms 死线抖动均已单独定性，该抖动已改为 250ms 死线并压力复跑 20/20。Expanded R2 E2E 19 pass/1 个显式 baseline-recording skip；最终固定产物上的设置/研究、运行工具栏和侧栏行为共 10 pass/1 个显式 skip，active-layout 17/17。原生 Chrome Side Panel 完成六类导航、API 搜索、高级设置显隐和 95% 偏好保存/重开。完整 Playwright E2E suite 与真实 LLM/OAuth 未运行。准确范围与边界见[收尾报告](docs/validation/r2-0864-closeout-20261112.md)和[截图证据](docs/reviews/r2-0864-closeout/README.md)。

## 2026-11-12 0.86.3 集成收尾

本轮接手 `00ba372` 候选并修复特殊页面下窄屏输入区裁切，保留 F3 的字体与单行芯片修正。Extension 3910/3910、其他工作区、68 项 scripts、类型检查及 R2 coverage 通过；最终相邻回归、Options、独立双轴复审与构建来源见[收尾报告](docs/validation/r2-0863-closeout-20261112.md)，8 张亲审原图见[截图索引](docs/reviews/r2-0863-closeout/README.md)。两份 CSS 的两处存量格式错误仍存在，不能据定向检查通过称全仓格式全绿。以下较早记录只表示各自当时的范围与状态。

## 2026-11-06 逐区续进：magnet-search、verification-tools 与 dev 实际扩展

磁力搜索124行整区已标native-upgrade-verified。固定上游parity + `magnet-fetch` adapter单测 + 本地真实Server HTTP/Auth/SSRF + dev真实扩展E2E。Server断连信号可贯穿到Node HTTP请求；HTTP状态/截断正确分类；仅传输失败有限重试。

- Extension定向：238项通过；加入 verify sandbox取消unit和Port请求确认/断开生命周期。
- Server定向：11项既有fetch/auth/security测试 + 1项真实HTTP route abort；typecheck通过。
- Browser：通过 `pnpm dev` 运行，加载并核验worktree `.output/chrome-mv3-dev`（不是生产output）。dev构建识别1/1，磁力Server全链E2E 1/1，sandbox abort后移除1/1，sandbox成功/错误/CSP/清理5/5。
- 公网真实索引HTML和成功率未验；受控索引传输不代表公网SLA。单跳16s timeout、Server 200KiB上限与原生UA记入区域review。

verification-tools整区验收通过：production滚动命令取消信号接通；隔离iframe强制即时滚动、禁用snap并回传真实位置，截图按回执坐标拼接。Extension定向121/121，typecheck与Biome通过；`pnpm dev` 加载 `.output/chrome-mv3-dev` 后，development-build、sandbox与取消场景12/12通过，覆盖长页smooth/snap、覆盖层、2D四角像素、Promise拒绝、parsererror和滚动等待中断。单边限制16384px、面积8M、最多256段；超段保留报告并返回visualError。PNG无独立编码字节上限、静态parse5与上游DOMParser/JPEG有明示原生差异，详见验收记录。

当前Client 42 unreviewed + 9 mapped = 51个未完成；Server Logo另1个，机器账本合计52。之后仍依照[续进队列](docs/validation/region-acceptance-20261106.md)逐区完成。

## 2026-11-06 逐区行为与失败恢复验收第一批

逐行复核固定上游7ad6548的magnet-search、verification-tools、result-timeout、usage共558行。磁力和verification-tools已按记录的原生边界完成并独立复核；result-timeout、usage仍未关闭。早前4文件162项定向、extension typecheck/MV3 build、68项脚本测试和上游对齐审计通过；verification-tools最终增量另跑121项与dev E2E 12/12。隔离Chromium结果不是用户Chrome登录态或真实Provider验收。

候选与原始基线的SidePanelChat文件独立复跑均62/62；此前完整扩展回归323文件、3529/3529通过。此次verification-tools改动另做4文件121/121，未重跑全量扩展套件。staged凭据审计通过；命令、原始失败及截图见[完整验收记录](docs/validation/region-acceptance-20261106.md)。Client仍51区未完成，Server Logo另1区，严格完整性审计仍按预期失败；不通过改状态降低门槛。构建来源为4672650+本轮未提交代码（sourceDirty=true），不称干净提交构建。

当前基线见 [alignment](docs/alignment.md)：上游 `7ad6548e6678b47423d71118936c59d99dd37b89`（油猴 Client 0.83.0 / Server 0.23.0），扩展 0.86.10。以下按日期保留各轮实际执行的命令与结论，较早轮次里的基线原文只代表那一轮。

## 2026-11-06 侧栏模型连接引导居中

补齐未配置模型引导的垂直居中与几何断言，保持已配置态左对齐。布局测试 9/9、窄屏扩展 e2e 4/4、脚本测试 68/68，以及 extension typecheck/build 通过。垂直 mutation 能使三条回归断言失败，还原后全绿；Biome 0 error / 26 存量 warning。隔离 Chromium 的真实扩展标签页验证不代表原生侧栏容器或真实模型验收。源码、截图、构建来源和 Claude 只读复核见[收尾记录](docs/reviews/sidepanel-onboarding-center/RESULTS.md)。

## 2026-10-28 Mini HUD 显隐持久化

对齐上游 HEAD `80582db` 的 `miniHudOpen`（该提交在固定基线 7ad6548 之后，仅此一处油猴功能增量）。改动：contracts `miniHudOpen` 默认 true；public settings 读取/补丁/投影与 background 两处 readiness、`ReadinessSchema` 同步暴露；`PageAgentApp` 的 FAB/快捷键切换、`openSurface`、`changeUiMode(→mini)` 持久化显隐（失败回滚并提示"迷你对话开关保存失败，请重试"），`refreshReadiness` 跟随持久化值，移除页面内存 `miniAutoOpened`。

验证（本机）：`vitest run src/app/PageAgentApp.test.tsx` 106/106，其中新增 3 例——切换持久化且后续刷新保持隐藏、持久化转 true 时重新显示（跨标签）、保存失败保持可见；`contracts` 74/74（全量默认值 fixture 补 `miniHudOpen: true`）；extension 全量 290 文件 / 2999 用例通过；contracts 与 extension `typecheck` 通过。`biome check` 对 `PageAgentApp.tsx` 报 1654 行折行格式问题，经 `git stash` 对照确认 main 上已存在，与本改动无关，未处理。未运行 Playwright e2e 与真实浏览器手测。

## 2026-10-23 提交前回归修复

2026-10-23 提交前回归修复。范围包含 `cd0fbbe` 之后的 5 个本地提交及现有工作区改动；该轮上游固定在 `515c4a4`。本机只有当前 Codex 执行源码写入，Paseo 交叉审阅限定只读。

## 当前修复

- 侧栏会话权限先保存到 canonical 草稿，再启动首个任务；保存失败不吞错，并重新读取可能已经提交的状态。异步请求返回时检查当前标签页、会话，避免覆盖已切换的界面。
- 初始化 `current()` 读取绑定代际；用户选择权限、发送、新建/选择会话或接收更新后，使旧初始化读取失效，防止晚到的空会话清掉已保存草稿。补充「权限保存后旧读取晚到」和「新会话不被旧读取替换」回归。
- 正文留白只在页面面板需要时设置；保存、恢复原 inline 值与优先级，清理不覆盖宿主后来写入的新值。初始关闭状态不改宿主留白。
- 窗口跨 480px 断点时，同步更新正文让位、页面抽屉及引用计数滚动锁。
- 原生侧栏的输入控件保持 32px；44px 触控规则限定页面内界面，合并重复媒体规则。桌面、抽屉关闭与卸载窗口统一 260ms；三处 toggle 复用纯事件回调。
- 整理本轮相关文件的格式与 import，修复新增 Hook 依赖检查错误，保留思考内容更新时的自动滚动。
- 恢复单次深度调研按钮的可见性，移除错误的屏幕阅读器专用裁剪类，并以研究图标区分默认联网与会话权限；明确对应文档。

## 当前验证

- 11 个定向测试文件 **380 项通过**。新增回归先失败后通过，覆盖侧栏首次只读、权限部分提交失败、旧初始化读取失效、宿主留白/优先级/新值、两个方向的视口断点切换。
- extension 类型检查、正式 MV3 构建通过（最终约 6.71MB，保留 chunk 大小提示）；相关 25 个代码/样式文件 Biome 检查 **0 error / 75 warning**。warning 主要是 CSS specificity 与 `!important`，不将其写成无告警。
- 相对 `cd0fbbe` 的 `git diff --check` 通过。
- 独立 managed-task，Chrome 154，420px 视口，使用当前 `tokens.css` 的 CSS 集成夹具：修复前侧栏附件/权限/发送组/发送按钮为 44px；修复后四者均 32px，页面抽屉同组仍 44px。属于实际浏览器样式测量，不代表完整扩展、真实 Provider 或用户登录态验收。截图与构建日志保留于 `/tmp/web-assist-fixes-Ibh0cB/`；临时 HTTP 服务已停止，task 已释放。
- 深调研裁剪回归使用当前 Composer 的 class 与真实样式表：修复前 Chrome 计算 `clip=rect(0px,0px,0px,0px)`，命中断言失败；修复后 `clip=auto`，侧栏点击成功（32px）、页面抽屉命中成功（44px）。组件测试不证明实际 CSS 点击命中，不将原有 getByRole 测试当作视觉验收。

## Paseo 交叉审阅收尾

- Antigravity（`12f53302-1d36-4f31-a462-ff0f4df607f4`）：复核并确认初始化读取晚到问题；读取代际增量和按钮可见性增量的文字复核均无新确认问题。
- Claude（`e2cd1444-0a8d-46f1-bb2d-43ce8a8fcc26`）：确认深调研按钮被视觉隐藏；恢复可见性、区分研究图标并澄清文档后，最终复核无新确认问题。r2 读取代际复核通过。
- Grok（`f017fce9-aab5-48da-abf2-3b51128341cb`）：确认同一初始化读取竞态；r2 及可见性增量文字复核均无新确认问题。其 JSDOM 可信点击探针未作为产品通过/失败证据。
- 以上是代码/差异复核意见，主验证由本会话执行，不把多模型意见数量当作运行成功证明。最终功能源码与审阅增量一致；原始报告、各版差异、hash、构建日志及截图在 `/tmp/web-assist-fixes-Ibh0cB/`。
- Antigravity 给出最终可见性复核文字后，客户端出现函数调用格式错误，会话显示 error；原始输出保留。只引用其已产出的文字意见，不将该会话记为成功完成工具或端到端验收。
- 本轮修复与交叉审阅已收尾；用户独立修改的 AGENTS.md 保留在工作区。

以下为前轮历史记录，测试数量与证据范围不代替上面的当前验证。

2026-10-17 UX review 修复轮。基线 cd0fbbe，未改上游。按 `docs/reviews/web-assist-grok-review.md`（2026-10-17 实机交互审查）逐项核实：7 项确认为真实缺陷并修复，其余为设计行为误报（FAB 吸边、右下角对角 resize 语义、设置灰幕不点关、标题省略宽度取舍）。

## 本轮实施（review 修复）

- 补 `@keyframes wa-pending-pulse` 定义（tokens.css 两处引用此前悬空，等待圆点与待批注 mark 的脉冲不生效）。
- 面板打开时 FAB 退场：`PageAgentFab` 新增 `data-expanded`，CSS 过渡隐藏本体；忙碌 FAB 保持可点的约束不受影响（ expanded 仅由面板开合驱动）。
- 最大化/恢复从硬切改为 220ms 几何过渡；拖拽/resize 期间以 `data-interacting` 关闭过渡保证 1:1 跟手。
- 工作台浮层左溢修复：`.wa-conversation-menu` 在 header 内改 static，popover 锚定 header 行 `right:12px`；原 `right:-6.3rem` 在默认 400px 面板必然越界（按钮组 177px + 浮层 320px > 面板宽）。
- 消息操作条补 `visibility:hidden` 配套 `opacity:0`，消除"Tab 聚焦到不可见按钮"的焦点序缺陷。
- `.wa-action-popover`（更多菜单）补 140ms 入场动画，与工作台 popover 同款。
- 面板 resize 手柄命中区 16×16→24×24（角标视觉不变）。

## 验证（review 修复轮）

- 新增 `PageAgentFab.expanded.test.tsx` 先红后绿（data-expanded 标记）；extension 全量 2764 项通过，0 失败。
- `tsc --noEmit` 通过；正式 MV3 构建通过（6.68MB）。Biome 对改动文件无新增 finding（tokens.css 既有 noImportantStyles 警告、PageAgentApp 既有 import 排序问题在 clean tree 同样存在）。
- 实机 Chromium（Bot Screen :98，chromium-1247 + 新构建加载）：FAB 点击开面板后 FAB 退场；工作台浮层完整收在面板内（修复前"工作台/会话"左缘截字）；最大化/恢复往返正常。等待脉冲、消息操作条 visibility、popover 动画经构建产物断言确认进入 content.js（未逐项实机截图）。
- `pnpm --filter @web-assist/server test` 218 过 1 失败（deploy corepack 夹具），clean tree 同样失败，与本轮无关。
- 顺带核实：本机 Bot Screen Chrome 缺失的 chromium-1247 与 Tampermonkey Beta 已按 AGENTS.md FLEET-BOT-SCREEN 节补装（CFT 155.0.8059.12；TM Beta 5.5.1 官方 CRX 解包，需删 `_metadata` 才能加载）。

2026-10-16。固定上游 **515c4a42649967f8593019dbb00a8869ed46a34e：Client 0.81.0 / Server 0.23.0**；Git replacement 禁用，两次完整对象快照一致。扩展 package/runtime/manifest 同步0.81.0。未修改上游或生产环境。上轮记录见[0.79.12历史](docs/validation/history-20261012-07912.md)。

## 本轮实施

本页关闭二次确认与设置保存队列、文档内存守卫、模态/指针让位；运行任务不停止，其他标签页不隐藏。N3 FAB统一状态与待回复/中断/审批提示、拖拽吸边/取消、键盘与焦点恢复。布局改走文档鉴权公共设置路由，等待持久化回执后验证刷新恢复；修复通用busy样式覆盖FAB、FAB提示盖住面板和发送按钮内边距。

focus/pageshow与克隆favicon恢复、前台异步结果失效。脚本准备目标/资源/授权初始化的超时已先用3项失败夹具复现，再修复取消等待、释放授权与晚到执行隔离；注入前复核租约。模型处理复用同一取消等待函数。

## 验证

- Node/JSDOM/fake-indexeddb：17文件226项定向通过，覆盖改动与脚本、研究、FileSystem、持久交互、模型处理的相邻链路；非全仓测试。
- 固定输入/生成器：20项通过；74工具合同不变，79行为文件；38个Server源文件保持36 AST相同/2原生差异。源码账本39文件/92区域/81475行覆盖完整。
- 类型检查通过；正式MV3构建通过（约6.51MB），保留既有chunk警告。
- 实际Chromium：通知、本页关闭、布局/键盘/窄屏、待回复、视觉对照5项通过；上游启动/设置1项单独复验通过。固定当前与历史Oracle元数据2项通过，共8项相关检查，分批运行。
- 视觉使用冻结0.81.0构建、独立Chromium profile与固定Git对象的GM夹具：64×64 FAB像素差异0；400×631空面板几何一致，像素差异138点（0.0547%，阈值0.1%）。窄屏390×844检查FAB与44px工具按钮未越界、减少动态效果及键盘焦点；没有启动可选Server/Companion。
- 修改文件Biome退出0（4个既有CSS警告），diff检查、凭据审计与索引/账本检查通过。

首次沙箱不能监听127.0.0.1，获准使用本机runner后继续。测试定位按实际菜单menuitem和必填表单label修正；没有强制点击或绕过权限。实际浏览器复现并修复布局调用特权接口和通用busy样式覆盖FAB；保存验证等待真实存储完成后再刷新。

## 本轮 CR 与提交前验证

基线为2dbd366，实施代码分别提交为043ab7c（脚本取消）与dad000a（扩展对齐），审查本轮全部未提交改动，按code-review的规范与需求两轴分别复核。需求轴未发现新增确认缺陷；规范轴确认1项P2：前台普通正文变化无条件触发全局favicon查询。10次正文分批追加先复现10次全页查询，修复后为0；按MutationRecord筛选图标变化，保留待恢复状态及focus/pageshow强恢复，并补晚插入克隆图标回归。该证据是DOM查询次数，不表示已测得真实Chrome卡顿。

CR修复后17文件228项定向检查、20项固定输入/生成器检查及tsc通过；正式MV3构建通过。沿用上方上一轮的Chromium/Oracle记录，本次CR没有重跑全部浏览器或外部环境验收。规范轴修复经独立只读复核；严格完整性边界不提升。CR构建日志已按确切路径清理，本轮未另行启动浏览器或本机服务。

## 边界与资源

Client 42 unreviewed / 9 mapped / 3 native；51个区域仍缺整区行为/恢复/适用视觉，原鼠标Oracle因新hash降级；Server 34 source / 3 native / 1 unreviewed。严格完成审计继续应当失败。未访问真实Provider、用户Chrome登录态、Google/Drive或生产Server，未验Linux/systemd/Bubblewrap与真实外部归档恢复。标签焦点/favicon改动的证明来自定向DOM测试，不代表全部站点CSP已验。

只使用仓库依赖、本机HTTP和独立临时Chromium profile；旧trusted-input-reliability工作区保留。测试profile和HTTP服务随fixture关闭；本任务5个临时产物目录及构建日志已按确切路径删除并核验不存在。正式扩展构建保留在apps/extension/.output/chrome-mv3。

## Mini HUD（2026-10-25）

- `pnpm --filter @web-assist/contracts test`：73 项通过；`uiMode` 默认 `full`、非法值被拒。
- `pnpm --filter @web-assist/extension test`：275 文件 2837 项通过（含新增 13 项 mini-hud 与 2 项 PageAgentApp 集成用例）。
- `pnpm --filter @web-assist/extension typecheck`：0 error。
- 已覆盖：过滤投影只保留 user/assistant 正文；答案区几何三条 clamp 边界；折叠控件在折叠后仍可点；折叠期间新结论点亮圆点；Enter 发送、Shift+Enter 换行、IME 组合态不误发；运行中才显示停止；`uiMode=mini` 启动自动展开且不渲染完整面板；切回完整面板确实打开面板；晚到 readiness 不覆盖用户刚切换的模式。
- 未覆盖（需真实浏览器手测）：真实站点窄屏与深浅色视觉、流式增长时答案区跟随精度、FAB 拖动过程中的实时跟随、`prefers-reduced-motion` 下的流光静止。

## Mini HUD 第二轮审查修复（2026-10-25）

- 修复运行中提交会以同一 conversationId 重新 start、导致 `conversations.save` 删除历史消息的缺陷；mini 运行中改为 enqueue。
- 外部（设置页/其他标签页）切到 mini 时收起完整面板；FAB 的 `expanded` 按 `uiMode` 计算，避免 HUD 入口被隐藏。
- HUD 内显示待审批提示（含跳转完整面板）与 agent 错误，不再只有 FAB 状态。
- 保存失败回滚 `uiMode` 与面板可见性，并恢复跟随 readiness；不再一次性永久闩锁。
- 保留 `background-tab-outcome` 消息，仅过滤 notice。
- 折叠提醒改为按末条 assistant 内容增长判断，流式更新可点亮。
- 全量：275 文件 2843 项通过；typecheck 0 error。既有 `reflection-log` 容量用例在 main 上同样失败，非本分支引入。

## 2026-10-27 清理批次（死代码、样式、文档、上游快照）

- 基线 `e0068ef`（origin/main）。分三批删除 5 个无引用模块和 0.4.1 油猴快照，清理 CSS 死规则、官网重复脚本项与文档过时描述，并修复部分过时的 E2E 断言和文档链接。会话分支的文件引用、重映射和游标失效逻辑从 `workflow.ts` 提取至独立模块，函数体不变。
- `pnpm typecheck`：0 error。此前 `tokens.test.ts` 的 `possibly undefined` 在基线已存在，本轮一并修正。
- 提取后重跑 `pnpm test`：扩展 290 文件 2996 项、scripts 47 项、Server 219 项、contracts 74 项、agent-core 291 项、Companion 26 项和 website 2 项通过；`pnpm build` 的 MV3 构建成功（保留大 chunk 提示）。全量单测首次复跑时，Server 3 MiB 请求体用例出现一次 `fetch failed / EPIPE`；该用例单独重跑和随后全量重跑均通过，不把首次失败省略。`pnpm branding:check`、`pnpm audit:upstream`、`pnpm audit:source-ledger:progress`、`pnpm audit:upstream:index` 均通过。
- 完整 Playwright 首轮对 `c4e1245` 使用两个 worker（配置默认一个）：218 项中 162 通过、56 失败。失败名称见[首轮失败索引](docs/reviews/cleanup-20261027-e2e-failures.json)。至少 9 项 `upstream-oracle` 失败是本机缺少 Playwright Chromium headless shell；其他失败不能全部归因于这一环境问题。首轮命令使用管道，测试结果以上述 Playwright 汇总为准，不把管道最后命令的退出码当作成功。
- 使用独立构建的基线 `e0068ef` 对照首轮失败：排除 9 个缺少 headless shell 的 `upstream-oracle` 用例后，47 项在基线也失败。第一次批量对照中断，没有完整汇总；其中 44 项保留了 Playwright 失败现场，余下 3 项单独运行并取得 JSON 汇总。基线批次使用清理版的 settings 与 reflection-permissions 测试，其余使用基线测试；逐项结果记录在上述失败索引。两边都失败不等于原因相同：隔离 Native Companion 最初在基线因 host bundle 未构建而卡于安装；补构建后，基线与清理版均卡在将 macOS TTS 文案用于 Linux 的断言。已按平台修正该测试，Linux 下实际文件读写、加密备份恢复和撤销权限用例通过；macOS 未重验。没有把 9 项缺组件的测试归因于基线。
- 针对审阅指出的覆盖收缩，恢复设置页到任务页的切换检查，以及工作台打开时跨断点缩放的检查；窄侧栏测试按七个分类分别检查三个宽度、分类内的区段、其他分类的隐藏状态及外层服务和 Companion 展开后的边界。五张 Linux 窄侧栏区域图中，模型、能力和自定义扩展的长图被滚动容器裁切；现额外使用七张有重叠的滚动视口截图，并检查三处默认可见区域从上到下均被覆盖。新旧截图在清理版与基线构建中以相同浏览器和阈值比较通过。任务、服务、同分类的其他区域及折叠内容没有截图基准，480/600px 只检查可见性和几何边界；未在 macOS 重验或生成新增截图。
- 文件处理提取后，`workflow`、`fork-parity`、`routes` 三份单测合计 169 项通过；会话分支文件写入、复制和读取的 Playwright 用例在新构建和 `e0068ef` 基线均通过。该 E2E 先悬停消息才操作隐藏的分叉按钮。
- 审阅补证：Linux Companion 测试进一步断言 TTS 返回 `NOT_FOUND: TTS is unavailable`，并重跑通过；侧栏截图也在 `build-info.json` 标明来源为干净基线 `e0068ef` 的构建上重跑通过。三次定向运行的输出见[验证日志](docs/reviews/cleanup-20261027-targeted-verification.txt)。
- 完整回归还包含停止相关用例失败。此清理批次没有修改停止逻辑，也没有证明用户报告的「请求失败／一直正在停止」已解决；失败原因尚待单独定位。

## 2026-10-28 停止语义、侧栏审批与设置控件（0.83.0 对齐后）

- 基线 `origin/main` `26ed57d`，分支 `fix/open-issues-20261028`。三批修复覆盖用户报告的「请求失败，可以重试，或查看详情排查原因」与「一直显示正在停止」、站点图钉点不动、联网搜索设置重叠，以及自定义 Tool 发现与 Hook 文件写入权限边界。
- 停止：运行停在工具审批时没有活跃执行器，旧实现直接返回 `NOT_FOUND`，界面上就是「请求失败」。现在按待审批状态判断并可停止；`stoppingRuns` 复用同一 promise，运行已终态时迟到的停止按成功返回。批准与停止同时发生时，只有当 `resumed` 或紧随其后的 `tool_planned` 因运行已 `aborted` 而失败才静默返回，并把该工具调用记为 `uncertain`；其它 `RunTransitionError` 仍按原错误抛出。两条路径各有单测覆盖。待填组件仍先取消再结束，已结束任务的待填表也一样取消。
- 侧栏审批：会话级审批改回原始 sender 的 `documentId`，此前派生 sender 恒缺该字段，导致「本会话许可」永远 `PERMISSION_DENIED`。target 覆写只允许原生侧栏与 `/sidepanel.html`，普通页、`options.html` 与外来扩展仍被拒。
- 站点图钉：通用按钮 `:active { transform: translateY(1px) }` 覆盖了图钉的 `translateY(-50%)`，按下瞬间按钮下移约 17px，`pointerup` 落到父容器，图钉点不动。改为 `top: calc(50% - 16px)` 居中。
- 联网搜索：fieldset 误套两列 `.wa-field` 网格，单选、地址、Key 与「测试搜索」互相压叠。改为单列，恢复单选可见性，「测试搜索」保持左侧自然宽度。
- `pnpm typecheck`：0 error。`pnpm test`：290 文件 3006 项通过。首次全量有 1 项失败（`user-input` 的「expires pending components on stop」），是我把终态短路放到待填取消之前引入的顺序问题；调整后 `workflow`+`user-input` 160 项通过，最终全量 3006 项通过（含 `resumed` 与 `tool_planned` 两个停批准竞态用例）。
- `pnpm build`：MV3 成功，版本 0.83.0，产物 6.85 MB。E2E 使用该构建、隔离 profile 与本机 fixture Provider（`127.0.0.1`）：settings 与站点图钉 14 项、停止/user-input/tool-save-discovery 11 项、service-worker/callable/pointer 14 项在最终构建上通过；page-shell/markdown/callable/reflection/manager/notifications 27 项与 research/agent-workflows/service-worker/task-outcome 26 项在合并 main 后的构建上通过，两者只差最后一处停止路径顺序。
- `settings-site-scope.spec.ts` 用真实鼠标在 360px 与 1280px 点击图钉，断言站点 override 保存为 `site-draft`、全局模型仍是 `e2e-agent`；修复前同一用例失败。`settings-search-layout.spec.ts` 覆盖 options 360/805/1280 与 340px 侧栏：控件不重叠、四个搜索源切换并持久化、SearXNG 地址可见，且不出现「全局配置保存失败，请重试」。四张 settings 快照按新布局更新，更新模式通过后用普通模式复跑通过。
- `tool-save-discovery` 首跑失败原因在测试侧：harness 的 `toolCalls()` 走 IndexedDB `getAll()`，按字符串主键返回，`at(-1)` 不是最新一条，轮询读到了上一次运行的旧结果，而产品侧已经停在目标工具审批。改为先按 `run.list` 找出本次新运行，再用 `runId` 过滤工具调用：禁用运行要求每条搜索都是 `count:0` 且不含工具名，启用运行要求出现该工具并最终 committed。按新写法重复 2 次通过，没有放宽断言。
- 停止后的工具轨迹：停止把运行转入 `aborted` 后，该运行下仍为 `planned`/`approved`/`dispatched`/`acknowledged` 的工具调用在数据库里记为 `uncertain`（事务内逐条重读，已被派发完成并写成 `committed` 的调用不会被旧快照覆盖）；消息上的 `toolCalls` 保持停止前的状态，由 `Trace` 按运行结果渲染：从未派发的步骤显示「未执行」，已派发但没有结果的显示「结果待确认」。审批暂停的运行没有走 `finalizeLatestAssistant`，消息缺 `runOutcome`，停止时补写 `aborted`，否则轨迹仍会停在「待执行」。收口在 `onRunTerminal` 之前执行，失败时记一条 `tool.settle_failed` 轨迹事件而不是静默吞掉。
- 单测证据：审批暂停时停止用例断言数据库为 `uncertain` 且消息补上 `runOutcome: "aborted"`；单独移除补写后该用例失败。已批准执行中停止用例的 `uncertain` 由 `resolveApproval` 自己的 abort 分支写入，不构成收口的独立证据。`Trace.test.tsx` 四条覆盖未派发→`cancelled`（停止结束「任务已停止，这一步没有执行」、其它终态中性「这一步没有执行」）、已派发→`uncertain`、流式仍为 `pending`；移除 Trace 改动后第一条失败。
- 端到端证据：`manual-stop.spec.ts` 的「等待页面审批时停止」现在断言该次 `press_key` 调用在库里是 `uncertain`，并在展开执行轨迹后看到「未执行」与「原因：任务已停止，这一步没有执行」，覆盖停止 → 数据库 → 消息 → 轨迹整条链路。
- 联网搜索布局的选择器特异性：单列规则加上 `.wa-field`（`.wa-provider-form .wa-field.wa-search-settings`），把特异性从 (0,2,0) 提到 (0,3,0)，与侧栏 `.wa-settings-sidepanel .wa-provider-form .wa-field` 打平，靠源序更靠后生效。当前两处都是单列，`settings.spec.ts` 的 360px 窄侧栏快照（`maxDiffPixelRatio` 0.002）与 340px 侧栏几何用例都通过。
- 本批验证：`pnpm typecheck` 0 error；`pnpm test` 全绿（extension 291 文件 3010 项，含新增 `Trace.test.tsx` 四条；scripts 47、Server 219、contracts 74、agent-core 291、Companion 26、website 2）。`pnpm build` 版本 0.83.0、6.85 MB，从干净提交树构建：`build-info.json` 记 `sourceCommit 091689ecf3fe`（HEAD）、`sourceDirty false`、`buildId d47afc6457f0dfdd`。在该构建上，`manual-stop` 与 `settings-search-layout` 6 项、`settings`/`page-shell`/`task-outcome` 等 24 项 E2E 通过。此前同一批次构建（`sourceCommit 854f820`）上跑 `visual-oracle.spec.ts` 仍是 9 项全部失败，失败名单与上一段逐条一致；`upstream-oracle.spec.ts` 11 项里 2 项通过，另外 9 项因本机缺 Playwright `chrome-headless-shell` 无法启动浏览器，属环境缺失，不是产品差异。`091689e` 只改 `Trace` 的说明文字与一条单测，不涉及这些快照的表面。
- 未验证：真实 Provider/OAuth、Chrome 原生侧栏窗口、macOS。用户报告「请求失败／一直正在停止」的原始浏览器会话没有逐步重放，结论来自同一路径的停止语义修复与新增用例。
