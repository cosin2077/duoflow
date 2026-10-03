# 上游对齐与完整性清单

2026-10-03，两轮分域代码复核。本轮只整理文档，不修改实现、依赖、测试或机器账本。

**结论：已有可构建、可运行的核心链路，但尚不能称为“自身完整且全面对齐”。** 明确阻断包括动态上游漂移、仓库 lint 未通过、Markdown 表格差异；另外有 52 个 Client 区域未完成严格行为差分。实际运行结果见 [qa](../qa.md)，下一轮排序见 [todo](../todo.md)。

## 基线与证据口径

| 对象 | 本轮事实 |
| --- | --- |
| 本项目阅读起点 | `fd0fd75b98f507c602a2d4078ebc5772587bc115`；扩展 `0.73.2`，Server `0.22.0` |
| 本项目并行变化 | 初始干净；期间 `packages/agent-core/src/agent/run-agent.test.ts` 出现他人修改，保留；文档在独立 worktree 整理 |
| 固定上游提交 | `faca17bf28d6188d7095123ac7860730e3dee78b`；Client `0.73.2`，Server `0.22.0` |
| 实际上游工作区 | Client `0.74.0` 未提交且持续变化；审查后期另有 `src/http/openapi.ts` 与 mobile/settings 测试修改。不能称其干净或固定为一份快照 |
| 固定 Client 指纹 | `faa69e02c1a85bba026abb19602b77eb965fe0e18ee4fcff91a7d9a34e043ebc`；73,320 行 |
| 固定工具合同 | 63 个工具，SHA-256 `3a3879c8d77e7c0f1fbbc4d5abc3ddac0a92afd0e50c57c55d73b6cfc6d4811d`；本轮抽取 dirty 上游时仍相同 |
| 固定上游行为测试 | 70 个文件，清单 SHA-256 `c00a22171fdb12f7d6bdacbb3dbd23ca185200461ccc23ad9f00e803e02aa71a`；不是 70 个已完成的双运行时对照 |
| 固定 Server 指纹 | 38 个源文件，SHA-256 `23fafb725e91cd9a26da2867d052ad4bbedfde78e579bff590f5b681b75770a2`；本轮后期 OpenAPI 修改使其漂移 |
| 机器账本 | 39 个文件、92 个区域、固定源行分区 80,483 行；本轮保留原样 |
| **Client 实际账本状态** | **54 个区域：52 mapped、1 oracle-verified、1 native-upgrade-verified、0 unreviewed** |
| Server 实际账本状态 | 38 个区域：36 source-verified、2 native-upgrade-verified；不是 Client 的增强计数 |

此前文档“Client 3 个 native-upgrade-verified”错误地混入了 Server 的两个区域，本轮已纠正。行分区覆盖 100% 仅表示账本范围连续，不代表全部源码被本轮逐行读两遍，更不代表功能、UI 或业务任务 100% 等价。

`mapped` 表示上游区域到本地模块/测试的映射；`oracle-verified` 只表示该区域已有指定双运行时证据；`native-upgrade-verified` 只表示指定原生差异已有证据。本轮未扩大任何账本状态。

## 两轮复核范围

第一轮按入口和能力盘点：五个 workspace 包、432 个生产 TS/TSX 文件（119,609 行）的路径/符号/依赖索引，扩展 29 个 features 域、content/platform/entrypoints、上游 54 个 Client 区域与 38 个 Server 文件。索引用于发现遗漏，不冒充逐行阅读。

第二轮沿链路复查关键实现与失败边界：UI/RPC → Workflow/Provider → Dispatcher/executor → 持久提交/恢复；另外复核 FileSystem/共享存储/Archive、Hooks/Apps、Server/Companion、上游 dirty diff 和测试入口。重点交叉阅读下表模块及对应测试。**未完成全量逐分支双运行时审计、所有测试逐条源码审查和真实生产验收。**

## 能力清单

下表“已有”仅指实现与接线存在；测试证据强度必须结合 qa 和账本。路径以 `apps/extension/src/` 为相对起点，特别注明的路径除外。

| 能力 | 当前实现入口 | 对齐/完整性判断与下一步 |
| --- | --- | --- |
| 注入/默认入口 | `../entrypoints/{content.content,frame.content,background.ts}`、`features/shell` | 已有 document_start/Shadow/Side Panel；metadata-bootstrap 为原生增强证据区 |
| 主 Agent/Inline/多会话 | `app/PageAgentApp.tsx`、`features/chat`、`features/research/inline-agent.tsx` | 共用 Workflow/草稿；菜单、排序、交互与上游需继续差分 |
| Provider/流式请求 | `packages/agent-core/src/providers`、`agent/run-agent.ts` | OpenAI/Anthropic/Gemini；部分消息、usage、错误/重试 Oracle；完整 framing 和组合超时未完成 |
| 上下文/摘要/校准 | `features/agent/context-summary.ts`、`workflow.ts`、core `context.ts` | 已有预算、分轮摘要、超限校准、部分输出不重放；仍需逐案对照 |
| 运行状态/队列/用户停止 | `features/supervisor`、`features/agent/workflow.ts`、`features/chat/drafts.ts` | 租约、checkpoint、持久 freeze、队列恢复；基本 Worker 恢复 E2E 通过 |
| Auto Steering/失败反思 | `features/agent/{auto-steering-context,failure-reflection}.ts` | 有固定续跑指令、结构化判断、瞬态错误门控；业务成功不能由此推定 |
| 子 Agent/跨 Tab | `features/agent/sub-agent.ts`、`features/runtime/{cross-tab-agent,background-tab-task}.ts` | 资源授权、只读子任务、独立 Run、持久终态回填；复杂跨页场景仍需验收 |
| 工具注册/执行/审批 | `features/agent/tools.ts`、`features/tools/{registry,dispatcher,grants}.ts` | 63 项固定合同检查存在；当前 2 项测试因上游版本漂移失败 |
| DOM 快照/正文/稳定引用 | `content/{dom-snapshot,page-content,executor}.ts` | 有界快照、文本块、引用/文档授权；完整长页、虚拟列表/OOPIF 为差分项 |
| 点击/输入/滚动/上传 | `content/dom-actions.ts`、`features/page-control/cdp/trusted-input.ts` | DOM 与 CDP、敏感字段守卫、文件上传限制；设备与真实站点待验 |
| 鼠标活动 | `content/mouse-activity.ts` | 账本唯一 Client oracle-verified 区；不扩大为全部输入链验收 |
| 网络/console/页面源码 | `content/network-observer.ts`、`features/page-control/cdp`、`features/page-source` | MAIN 持续观察、CDP 日志与源码/source map；跨 target、导航/清理待更广对照 |
| DOM/CSS/UI 修改 | `content/page-modifications.ts`、`features/agent/page-modification-tools.ts` | 白名单、owner 归属与撤销；宿主样式和所有 UI 状态未完整比较 |
| 截图/附件/产物/verify | `features/capture`、`features/artifacts`、`features/agent/file-tools.ts`、`content/sandbox-verifier.ts` | 区域/全页、Artifact、sandbox 静态/运行验证；真实视觉模型与 parser 边界待验 |
| 文件工作区/分支 | `features/agent/{file-system,file-system-tools,workflow}.ts` | 分块、版本、授权、fork remap/回滚；本轮真实扩展分支复制并重读通过 |
| 共享资料/memo/变量 | `features/agent/{shared-store,conversation-state,state-tools}.ts` | namespace/revision/事务、var/Hook state；需真实跨标签和归档差分 |
| Annotation V3/翻译/阅读辅助 | `features/research`、`features/agent/library-tools.ts` | pending/成功/失败标记、锚点、同组重试、删除会话；已实现，不应重列为功能空白 |
| 设置/快捷键/通知 | `features/settings`、`features/notifications`、`platform/storage/settings.ts` | 全局/站点、显示高级、存储变更与回滚；有旧文案残留，见 A05 |
| 自定义工具/页面插件 | `features/extensions/gateway.ts`、`features/runtime/{site-tool-registration,plugins}.ts` | manifest、可信审批、Origin/Document、持久/临时区分；撤权竞态需差分 |
| Lifecycle Hooks | `features/agent/lifecycle-hook*.ts` | MAIN/USER_SCRIPT、state/storage/watch、gmFetch、tools.call、文件分块；真实权限和 Worker 生命周期待验 |
| Skill/演示 | `features/agent/{skill-guides,state-tools}.ts`、`content/skill-recording.ts` | draft/publish/参数脱敏/结构检查/可信步骤；缺独立业务验证记录 |
| 执行轨迹 | `features/trajectory`、`features/settings/TrajectoryView.tsx` | 录制、Provider 帧、ZIP/报告、配额恢复；taskOutcome 仍为 not_evaluated |
| Portable/Archive | `features/backup` | Portable v6 与 Archive v5 分开；hash/闭包/事务回滚；真实双向恢复未验 |
| Drive/Apps | `features/drive`、`features/apps` | 旧 drive.file 备份与 limited/full Apps 连接并存；OAuth broker/journal 已接线，真实 Google 未验 |
| Server 基础服务 | `apps/server/src`、`features/server` | Fastify health/tools/fetch/fs/archive/tts；本轮 217 测试与扩展连接通过；OpenAPI 后续 dirty 漂移 |
| Remote Control | `features/remote-control`、Server `remote-control` | HTTP pull、endpoint/document、导航许可/恢复、handoff/outbox/cancel；非 WebSocket 设计 |
| Server OAuth/VPS | Server `drive-auth`、`vps`、`http/routes` | 可选、配置与审批守卫；本轮未调用生产服务或执行真实 VPS 命令 |
| Companion | `apps/companion/src/{index,protocol,capabilities}` | 协议/目录/HTTP/TTS/backup/dynamic tools 完整入口；26 单测通过，本轮未装用户 Native Host |
| Browser 原生管理 | `features/browser-control`、`downloads`、`clipboard` | tabs/groups/cookies/notifications、共享 Offscreen 下载/剪贴板；不是无限页面权限 |

## 已确认差异与待验收项

| ID / 优先级 | 事实、影响与证据 | 后续完成条件 |
| --- | --- | --- |
| **A01 / P1** 上游漂移 | [baseline](../scripts/audit-upstream-alignment.mjs) 固定 0.73.2，实际 dirty 0.74.0；source/surface 审计失败。后期 Server `src/http/openapi.ts` CSS 变化也令 server-parity 失败 | 固定稳定输入，逐项审阅变更，再同步版本/指纹/账本；不能只更新数字 |
| **A02 / P1** 检查未绿 | Biome 538 errors：502 来自随包 html2canvas-pro minified，其余 36 来自源码/测试/格式等。并非 538 个功能 bug，但阻断既定检查 | 明确 vendor 检查策略并处理自有文件错误；`pnpm check` 实际通过 |
| **A03 / P2** Markdown 表格缺失 | dirty 上游 `mdRenderImpl` 新增 pipe table；[SafeMarkdown](../apps/extension/src/features/chat/SafeMarkdown.tsx) 和研究渲染只接 ReactMarkdown，无 GFM。相同表格输入实测输出 `<p>` | 安全呈现表格、对齐/转义/代码内竖线，Main/Inline/阅读卡一致，窄屏可用 |
| **A04 / P2** 新 UI 增量 | 上游新增 `createActionMenu`、header/list 操作菜单、主题/移动布局/设置重排；扩展维持既有组件。上游工作中，未宣称每一处都是回归 | 稳定后对 Main/Inline/列表/设置逐状态差分并说明原生差异 |
| **A05 / P2** 设置与服务合同残留 | [ServerView](../apps/extension/src/features/settings/ServerView.tsx) 仍写 agent_storage/Archive v4；生产 registry 没有 agent_storage，Server 也不声明 agent_home_v1。现有 adapter 会 capability fail closed，`/storage/files` 实测 404 | 清理或按能力隐藏旧入口，明确 Archive v5 与 Portable v6；不要误把 Server fs 当 Agent Home |
| **A06 / P1 验收** 双运行时证据未完 | Client 52 mapped；局部 Provider/FileSystem/鼠标 Oracle 与各自单测不能替代全部行为差分 | 每区域补同初始状态/输入/可观察结果，失败恢复和适用视觉证据；再更新状态 |
| **A07 / P1 验收** 外部环境未验 | 本轮只跑本机 fixture；生产 Server、真实 Provider/OAuth/Drive、完整 OOPIF/设备/用户浏览器生命周期无新证据 | 在明确环境与授权范围完成端到端验收，记录失败/回滚与残余限制 |
| **A08 / P2** 可复现性 | [complete-tools](../apps/extension/src/features/agent/complete-tools.test.ts) 直接读取 sibling；[浏览器 Oracle](../apps/extension/e2e/oracle/upstream.ts) 的 clientSha256 为 undefined，会执行当次稳定 dirty 源码 | 固定每次比较输入并记录 hash；区分自身回归与追踪最新上游的 Oracle，不能把后者当固定基线结果 |
| **A09 / P3** 模块维护 | background/workflow/PageAgentApp 为数千行，文档此前“薄入口”不实；旧 config/helper/Agent Home 残留仍在代码 | 后续独立评估拆分/清理，保留已有数据与测试合同；本轮不改代码 |

P1 验收项是完成声明的阻断，不表示已确认可利用漏洞。没有复现的运行问题不写成已确认 bug。

## 有意保留的原生差异

1. Shadow DOM 与原生注入替代上游对站点 Service Worker/Trusted Types 的处理。
2. 不可变 fileRef 保留历史正文；上游部分旧引用跟随当前路径。分叉同时复制被引用版本和路径版本。
3. 会话搜索保留全部命中并分页；研究锚点存 IndexedDB，不沿用 20 条内存投影上限。
4. FileSystem 返回授权范围 total，扫描字节预算/预览有原生实现差异；文件管理 UI 仍扁平。
5. Browser Worker/权限/USER_SCRIPT、Companion、Apps、Archive 各有自己的运行和数据边界。

这些差异须有独立测试并在 [upgrade](../upgrade.md) 中解释，不能靠工具同名或版本相等判定完成。

## 源码账本逐区索引

以下是**固定 0.73.2 账本**的 54 个 Client 区域，非对 dirty 0.74.0 的新验收。完整上游行号、符号、全部本地/测试路径和复核笔记保留在 [source ledger](upstream-source-ledger.json)；[surface index](upstream-surface-index.json) 保存工具/设置/路由表。

| 区域 | 账本状态 | 本地主要入口 | 后续证据 |
| --- | --- | --- | --- |
| `metadata-bootstrap` | native-upgrade-verified | [index.ts](../apps/extension/entrypoints/content.content/index.ts)、[frame.content.ts](../apps/extension/entrypoints/frame.content.ts) | 保留已有证据，受影响时复验 |
| `constants-shared-state` | mapped | [messages.ts](../packages/contracts/src/messages.ts)、[providers.ts](../packages/contracts/src/providers.ts) | 逐项差分/适用视觉与恢复 |
| `trajectory-recorder` | mapped | [recorder.ts](../apps/extension/src/features/trajectory/recorder.ts)、[provider.ts](../apps/extension/src/features/trajectory/provider.ts) | 逐项差分/适用视觉与恢复 |
| `multi-session-runtime` | mapped | [conversation-state.ts](../apps/extension/src/features/agent/conversation-state.ts)、[runtime-recovery.ts](../apps/extension/src/features/agent/runtime-recovery.ts) | 逐项差分/适用视觉与恢复 |
| `config-storage` | mapped | [file-system.ts](../apps/extension/src/features/agent/file-system.ts)、[file-system-tools.ts](../apps/extension/src/features/agent/file-system-tools.ts) | 逐项差分/适用视觉与恢复 |
| `drive-backup` | mapped | [auth.ts](../apps/extension/src/features/drive/auth.ts)、[client.ts](../apps/extension/src/features/drive/client.ts) | 逐项差分/适用视觉与恢复 |
| `long-running-state-tools` | mapped | [workflow.ts](../apps/extension/src/features/agent/workflow.ts)、[state-tools.ts](../apps/extension/src/features/agent/state-tools.ts) | 逐项差分/适用视觉与恢复 |
| `dom-snapshot` | mapped | [dom-snapshot.ts](../apps/extension/src/content/dom-snapshot.ts)、[executor.ts](../apps/extension/src/content/executor.ts) | 逐项差分/适用视觉与恢复 |
| `page-events` | mapped | [operation-pointer.ts](../apps/extension/src/content/operation-pointer.ts)、[dom-actions.ts](../apps/extension/src/content/dom-actions.ts) | 逐项差分/适用视觉与恢复 |
| `selection-context` | mapped | [selection-toolbar.tsx](../apps/extension/src/features/research/selection-toolbar.tsx)、[reading-aid-context.ts](../apps/extension/src/features/research/reading-aid-context.ts) | 逐项差分/适用视觉与恢复 |
| `network-dom-observer` | mapped | [network-observer.ts](../apps/extension/src/content/network-observer.ts)、[page-tool-api.ts](../apps/extension/src/content/page-tool-api.ts) | 逐项差分/适用视觉与恢复 |
| `dom-edit-helpers` | mapped | [page-modifications.ts](../apps/extension/src/content/page-modifications.ts)、[memory-tools.ts](../apps/extension/src/features/agent/memory-tools.ts) | 逐项差分/适用视觉与恢复 |
| `structured-ui` | mapped | [page-modifications.ts](../apps/extension/src/content/page-modifications.ts)、[page-modification-tools.ts](../apps/extension/src/features/agent/page-modification-tools.ts) | 逐项差分/适用视觉与恢复 |
| `magnet-search` | mapped | [research-tools.ts](../apps/extension/src/features/agent/research-tools.ts) | 逐项差分/适用视觉与恢复 |
| `console-capture` | mapped | [console-capture.content.ts](../apps/extension/entrypoints/console-capture.content.ts)、[page-console-capture.ts](../apps/extension/src/content/page-console-capture.ts) | 逐项差分/适用视觉与恢复 |
| `builtin-tools` | mapped | [agent-config-tools.ts](../apps/extension/src/features/agent/agent-config-tools.ts)、[agent-status-tools.ts](../apps/extension/src/features/agent/agent-status-tools.ts) | 逐项差分/适用视觉与恢复 |
| `verification-tools` | mapped | [research-verification.ts](../apps/extension/src/features/agent/research-verification.ts)、[file-tools.ts](../apps/extension/src/features/agent/file-tools.ts) | 逐项差分/适用视觉与恢复 |
| `result-timeout` | mapped | [dispatcher.ts](../apps/extension/src/features/tools/dispatcher.ts)、[registry.ts](../apps/extension/src/features/tools/registry.ts) | 逐项差分/适用视觉与恢复 |
| `tool-execution-boundary` | mapped | [registry.ts](../apps/extension/src/features/tools/registry.ts)、[dispatcher.ts](../apps/extension/src/features/tools/dispatcher.ts) | 逐项差分/适用视觉与恢复 |
| `server-tools` | mapped | [server-tools.ts](../apps/extension/src/features/agent/server-tools.ts)、[config.ts](../apps/extension/src/features/server/config.ts) | 逐项差分/适用视觉与恢复 |
| `tool-registry` | mapped | [tools.ts](../apps/extension/src/features/agent/tools.ts)、[drive-adapter.ts](../apps/extension/src/features/agent/drive-adapter.ts) | 逐项差分/适用视觉与恢复 |
| `screenshot-engine` | mapped | [screenshot-limits.ts](../apps/extension/src/features/agent/screenshot-limits.ts)、[page-tools.ts](../apps/extension/src/features/agent/page-tools.ts) | 逐项差分/适用视觉与恢复 |
| `screenshot-recognition` | mapped | [PageAgentApp.tsx](../apps/extension/src/app/PageAgentApp.tsx)、[source.ts](../apps/extension/src/features/capture/source.ts) | 逐项差分/适用视觉与恢复 |
| `attachments` | mapped | [PageAgentApp.tsx](../apps/extension/src/app/PageAgentApp.tsx)、[file-system.ts](../apps/extension/src/features/agent/file-system.ts) | 逐项差分/适用视觉与恢复 |
| `iframe-renderer` | mapped | [preview.tsx](../apps/extension/src/features/artifacts/preview.tsx)、[ArtifactView.tsx](../apps/extension/src/features/artifacts/ArtifactView.tsx) | 逐项差分/适用视觉与恢复 |
| `custom-tools` | mapped | [runtime-customization.ts](../apps/extension/src/features/agent/runtime-customization.ts)、[privileged-custom-tool-fetch.ts](../apps/extension/src/features/agent/privileged-custom-tool-fetch.ts) | 逐项差分/适用视觉与恢复 |
| `network-layer` | mapped | [openai-compatible.ts](../packages/agent-core/src/providers/openai-compatible.ts)、[anthropic.ts](../packages/agent-core/src/providers/anthropic.ts) | 逐项差分/适用视觉与恢复 |
| `annotations` | mapped | [annotation-renderer.ts](../apps/extension/src/features/research/annotation-renderer.ts)、[annotation-v3.ts](../apps/extension/src/features/research/annotation-v3.ts) | 逐项差分/适用视觉与恢复 |
| `conversation-anchors` | mapped | [research-anchors.ts](../apps/extension/src/features/research/research-anchors.ts)、[anchor-deletion.ts](../apps/extension/src/features/research/anchor-deletion.ts) | 逐项差分/适用视觉与恢复 |
| `selection-toolbar` | mapped | [selection-toolbar.tsx](../apps/extension/src/features/research/selection-toolbar.tsx)、[selection-operation-marker.ts](../apps/extension/src/features/research/selection-operation-marker.ts) | 逐项差分/适用视觉与恢复 |
| `mouse-activity` | oracle-verified | [mouse-activity.ts](../apps/extension/src/content/mouse-activity.ts)、[executor.ts](../apps/extension/src/content/executor.ts) | 保留已有证据，受影响时复验 |
| `annotation-toolbar` | mapped | [research-anchor-icons.tsx](../apps/extension/src/features/research/research-anchor-icons.tsx)、[PageAgentApp.tsx](../apps/extension/src/app/PageAgentApp.tsx) | 逐项差分/适用视觉与恢复 |
| `translation` | mapped | [translation.ts](../apps/extension/src/features/research/translation.ts)、[inline-agent.tsx](../apps/extension/src/features/research/inline-agent.tsx) | 逐项差分/适用视觉与恢复 |
| `inline-agent` | mapped | [inline-agent.tsx](../apps/extension/src/features/research/inline-agent.tsx)、[research-anchors.ts](../apps/extension/src/features/research/research-anchors.ts) | 逐项差分/适用视觉与恢复 |
| `llm-client` | mapped | [openai-compatible.ts](../packages/agent-core/src/providers/openai-compatible.ts)、[anthropic.ts](../packages/agent-core/src/providers/anthropic.ts) | 逐项差分/适用视觉与恢复 |
| `agent-subagents` | mapped | [sub-agents.ts](../packages/agent-core/src/agent/sub-agents.ts)、[sub-agent.ts](../apps/extension/src/features/agent/sub-agent.ts) | 逐项差分/适用视觉与恢复 |
| `usage` | mapped | [workflow.ts](../apps/extension/src/features/agent/workflow.ts)、[usage-counters.ts](../apps/extension/src/features/agent/usage-counters.ts) | 逐项差分/适用视觉与恢复 |
| `auto-steering` | mapped | [auto-steering-context.ts](../apps/extension/src/features/agent/auto-steering-context.ts)、[workflow.ts](../apps/extension/src/features/agent/workflow.ts) | 逐项差分/适用视觉与恢复 |
| `reasoning-bank` | mapped | [failure-reflection.ts](../apps/extension/src/features/agent/failure-reflection.ts)、[memory.ts](../apps/extension/src/features/research/memory.ts) | 逐项差分/适用视觉与恢复 |
| `markdown` | mapped | [SafeMarkdown.tsx](../apps/extension/src/features/chat/SafeMarkdown.tsx)、[MessageList.tsx](../apps/extension/src/features/chat/MessageList.tsx) | 逐项差分/适用视觉与恢复 |
| `ui-css` | mapped | [tokens.css](../apps/extension/src/styles/tokens.css)、[mount-page-shell.tsx](../apps/extension/src/content/mount-page-shell.tsx) | 逐项差分/适用视觉与恢复 |
| `floating-layout` | mapped | [panel-geometry.ts](../apps/extension/src/features/chat/panel-geometry.ts)、[PageAgentApp.tsx](../apps/extension/src/app/PageAgentApp.tsx) | 逐项差分/适用视觉与恢复 |
| `host-accommodation` | mapped | [mount-page-shell.tsx](../apps/extension/src/content/mount-page-shell.tsx)、[page-content.ts](../apps/extension/src/content/page-content.ts) | 逐项差分/适用视觉与恢复 |
| `conversation-list` | mapped | [ConversationMenu.tsx](../apps/extension/src/features/chat/ConversationMenu.tsx)、[history-display.ts](../apps/extension/src/features/chat/history-display.ts) | 逐项差分/适用视觉与恢复 |
| `message-render` | mapped | [MessageList.tsx](../apps/extension/src/features/chat/MessageList.tsx)、[Trace.tsx](../apps/extension/src/features/chat/Trace.tsx) | 逐项差分/适用视觉与恢复 |
| `stream-render` | mapped | [MessageList.tsx](../apps/extension/src/features/chat/MessageList.tsx)、[Trace.tsx](../apps/extension/src/features/chat/Trace.tsx) | 逐项差分/适用视觉与恢复 |
| `tool-render` | mapped | [MessageList.tsx](../apps/extension/src/features/chat/MessageList.tsx)、[Trace.tsx](../apps/extension/src/features/chat/Trace.tsx) | 逐项差分/适用视觉与恢复 |
| `attachment-tray` | mapped | [AttachmentTray.tsx](../apps/extension/src/features/chat/AttachmentTray.tsx)、[AttachmentDropZone.tsx](../apps/extension/src/features/chat/AttachmentDropZone.tsx) | 逐项差分/适用视觉与恢复 |
| `settings-ui` | mapped | [SettingsShell.tsx](../apps/extension/src/features/settings/SettingsShell.tsx)、[SettingsView.tsx](../apps/extension/src/features/settings/SettingsView.tsx) | 逐项差分/适用视觉与恢复 |
| `conversation-operations` | mapped | [Composer.tsx](../apps/extension/src/features/chat/Composer.tsx)、[MessageQueue.tsx](../apps/extension/src/features/chat/MessageQueue.tsx) | 逐项差分/适用视觉与恢复 |
| `custom-tool-modal` | mapped | [ExtensionsView.tsx](../apps/extension/src/features/settings/ExtensionsView.tsx)、[PageExtensionsView.tsx](../apps/extension/src/features/settings/PageExtensionsView.tsx) | 逐项差分/适用视觉与恢复 |
| `mount-chat` | mapped | [index.ts](../apps/extension/entrypoints/content.content/index.ts)、[frame.content.ts](../apps/extension/entrypoints/frame.content.ts) | 逐项差分/适用视觉与恢复 |
| `lifecycle-hooks` | mapped | [lifecycle-hooks-schema.ts](../apps/extension/src/features/agent/lifecycle-hooks-schema.ts)、[lifecycle-hooks.ts](../apps/extension/src/features/agent/lifecycle-hooks.ts) | 逐项差分/适用视觉与恢复 |
| `startup` | mapped | [index.ts](../apps/extension/entrypoints/content.content/index.ts)、[background.ts](../apps/extension/entrypoints/background.ts) | 逐项差分/适用视觉与恢复 |

Server 38 个文件对应的路径与 AST 证据亦在账本中。`auth/auth-tenant` 的回环匿名策略与 `version` 为两个登记原生差异；其余 36 的 source-verified 只适用于固定源文件指纹。当前 OpenAPI dirty 已使其中一项失效，不能继续报告“当前 Server 全部 parity 通过”。

## 交付验收

- 自身：五个包类型/测试、三应用构建、Biome、仓库审计全部通过；扩展可加载并完成 Agent 工具链。
- 对齐：稳定输入、完整源码映射、逐项双运行时行为与适用视觉对照；原生不同单独说明与测试。
- 运行：导航/Worker/权限/数据恢复、可选服务、目标账号与设备按实际交付范围验收。
- 质量：本轮已确认的阻断关闭、文档事实一致、临时资源清理。未满足时保持“候选实现/部分已验收”。
