# 上游对齐与完整性清单

2026-10-04，通用Oracle、合同索引与源码账本已迁至固定上游 `0.76.8 / 79969d2`；候选运行产物仍明确标注0.75.8，未认定完整新版本发布。

**关键业务链已实施，完整对齐仍未闭环。** 当前Client为28unreviewed、24mapped、1oracle-verified、1native-upgrade-verified；源码变化已退回复核，新增差分不扩大为全部行为等价。上游冲突现已解决，当前目标固定为0.76.8/79969d2；仍保留其他人未提交的attach测试改动。最终结果见 [qa](../qa.md)。

## 当前继续实施

隔离分支 `feature/alignment-0768` 的参考提交为 `79969d2fc28219dc318e0c0534d44f97e6715eab`（Client0.76.8）。已接入任务用量/上下文、20秒短轮询、最大化/恢复、跨Shadow根栈顶Esc和通知投递未确认状态；这是候选实现，未合入main。任务周期已有固定79969d2双运行时差分，功能验证见qa。

本轮新增Tools/Skill指南/Prompt三分区管理，版本CAS、源码/schema遮蔽、文件分页、历史Tool管理与消息诊断脱敏；真实Chrome三次审批与刷新链通过，固定79969d2源码保护新增4项差分；visual-only Oracle显式79969d2/SHA，面板及五分区设置原阈值通过。

Scripts/callable已在下一批候选接入生产注册、版本审批、实际USER_SCRIPT调用和编辑器；同run调用、旧审批拒绝、nested独立审批/owner及编辑重载有Chrome证据，保存为隔离候选；实际超时/停止和旧lifecycleChrome共11/11、Archive元数据回归通过；两轴末轮未见新Scripts阻断。

五分区实现已保存为候选提交c8ea414；Memory本批补齐旧正文/新索引与结构化记录的联合管理、启停/精确删除/内容编辑、分页与inactive搜索、真实审批/lease/CAS、旧草稿拒绝、长正文fileRef、运行时active目录及配置/归档索引保真。固定79969d2两项Memory双运行时差分通过；实际Chrome三项Memory流程通过，包括刷新后下一run排除停用正文。跨Chrome storage/IndexedDB的旧contains批量删除保持每个后端独立提交；第二后端失败返回明确部分完成回执，不声称全局原子。旧hostname Memory路径保留，端口/URL来源导入规范化，冲突来源拒绝覆盖。详见qa。

Esc/长内容下一批已实施：页面与真实options两次Esc、独立确认栈、全局不再提醒保存回执/失败重试；基础键盘层保留轨迹焦点，多笔保存关闭不掩盖旧失败；异步长表格隐藏/刷新/展开有实际Chrome证据，严格设置视觉仍通过。完整工作区2461项通过，详细见qa。

网络流提前退出取消与旧manage_lifecycle_hooks模型入口退休已完成：86项Provider合同、脚本11项Chrome与真实HTTP开放body取消通过。通用固定输入已迁移到79969d2；审计目录改采实际注册常量、排除未注册旧声明，当前69项静态Tool字段/必填零缺口；Guide get视图与长正文fileRef已补。下一步继续28个变化区域复核和24个mapped区域的完整行为差分，并追踪MV3唤醒握手间歇失败。Scripts/callable已有主Agent、nested审批/owner、中止/超时/归档/UI证据，继续区域级复核；不能只改版本号，也不能把本批回归数量换算为全区对齐。

## 当前固定输入

| 对象 | 当前事实 |
| --- | --- |
| 固定Git | 79969d2fc28219dc318e0c0534d44f97e6715eab；Client0.76.8，Server0.22.0 |
| Client SHA | 3e6eac1a201e9966cda5044e683b3dab5a8f5dc56081341c85a148f5bc43a0c2 |
| 生产静态工具 | 69项；合同377c65ca6a87bcfa2a6be20d384dcf48cbb0e111895f74d645045b054b163c43；字段/必填检查通过，不代表所有行为等价 |
| 行为测试目录 | 74文件；70afb97ac5011a69228846d9fe136350a367f2392388fe49128688dd2264570a |
| 账本范围 | 39文件/92区域/82,512行；Client28unreviewed/24mapped/1oracle/1native，Server36source/2native |
| 未闭环 | 严格source-ledger仍失败：52个Client区域；最新固定基线Chromium116/116通过；MV3握手曾间歇失败，根因未稳定复现；真实Provider/账号范围未明确 |

## 上一轮已验证基线与证据

| 对象 | 本轮事实 |
| --- | --- |
| 起点 | 本地main835d08a；feature/alignment-0758；保留其他工作区 |
| 固定上游 | 56050177388676c92bfb71bd12fb8155b4956a2a；Client0.75.8 / Server0.22.0；Git对象，禁用replace |
| Client指纹 | c20748c4f82f3f4f6193780a4ae7e6e10e7666b4058ca1ba9d4ff09b8b858b3b；74,635行 |
| 工具合同 | 65工具；65c52ae1714285ea840e9a5f76c24175a6c136e4e5a5a8b8dfd3daf0bfcd4339 |
| 行为清单 | 73上游测试文件；c0b8bf62f13f813a8ec2b25b16606d08d60b7a0ee64fc54fcbad7af1948e4923；不是全部双运行时差分 |
| Server指纹 | 38源文件；e1389265d64d24291e1fabb43ded6126fb183dff633ab213d4b811021ed4ffe7；36AST相同、2原生差异 |
| 账本范围 | 39文件、92区域、81,798行范围覆盖 |
| Client状态 | 54区域：52mapped、1oracle-verified、1native-upgrade-verified、0unreviewed |
| 后续变化 | 当前79969d2/0.76.8已可固定读取；未改上游工作区或其未提交测试 |

mapped仅表示源码/路径/证据映射。行覆盖与单测总数不能证明完整行为、全UI状态或全部源码逐行两轮阅读。Server状态也仅适用于固定指纹。

## 本轮实际范围

监控复用runtimeTasks/alarms/DocumentRegistry，保存基线/CAS/命中证据，归档恢复暂停、终态防重启。主Agent最多两次输出长度恢复；原件fileRef/readBytes/stat/path/上传含hash与授权。截图主模型优先内联，辅助视觉要求完整输出。

八类实际Chromium业务夹具用独立服务器状态/字节判定，发现并修复控件值遗漏、iframe操作被拒、快照/正文过早读取与导航后旧target；另修聚焦与设置几何。脚本化Provider不能证明真实模型成功率。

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
| 工具注册/执行/审批 | `features/agent/tools.ts`、`features/tools/{registry,dispatcher,grants}.ts` | 65 项固定合同检查存在；固定合同回归已通过；live 漂移单独报告 |
| DOM 快照/正文/稳定引用 | `content/{dom-snapshot,page-content,executor}.ts` | 有界快照、文本块、引用/文档授权；完整长页、虚拟列表/OOPIF 为差分项 |
| 点击/输入/滚动/上传 | `content/dom-actions.ts`、`features/page-control/cdp/trusted-input.ts` | DOM 与 CDP、敏感字段守卫、文件上传限制；设备与真实站点待验 |
| 鼠标活动 | `content/mouse-activity.ts` | 账本唯一 Client oracle-verified 区；不扩大为全部输入链验收 |
| 网络/console/页面源码 | `content/network-observer.ts`、`features/page-control/cdp`、`features/page-source` | MAIN 持续观察、CDP 日志与源码/source map；跨 target、导航/清理待更广对照 |
| DOM/CSS/UI 修改 | `content/page-modifications.ts`、`features/agent/page-modification-tools.ts` | 白名单、owner 归属与撤销；宿主样式和所有 UI 状态未完整比较 |
| 截图/附件/产物/verify | `features/capture`、`features/artifacts`、`features/agent/file-tools.ts`、`content/sandbox-verifier.ts` | 区域/全页、Artifact、sandbox 静态/运行验证；真实视觉模型与 parser 边界待验 |
| 文件工作区/分支 | `features/agent/{file-system,file-system-tools,workflow}.ts` | 分块、版本、授权、fork remap/回滚；本机浏览器分支复制并重读通过 |
| 共享资料/memo/变量 | `features/agent/{shared-store,conversation-state,state-tools}.ts` | namespace/revision/事务、var/Hook state；需真实跨标签和归档差分 |
| Annotation V3/翻译/阅读辅助 | `features/research`、`features/agent/library-tools.ts` | pending/成功/失败标记、锚点、同组重试、删除会话；已实现，不应重列为功能空白 |
| 设置/快捷键/通知 | `features/settings`、`features/notifications`、`platform/storage/settings.ts` | 全局/站点、显示高级、存储变更与回滚；旧服务文案已清理，无效字段会阻止保存并显示状态 |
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
| **A01 / 继续复核** 基线与新漂移 | 当前通用输入/合同/索引/Server AST固定79969d2；产物仍0.75.8候选，52区完整差分未闭环 | busy/尺寸已实施；已补分区管理/可调用脚本/Memory/异步折叠/Esc/流取消；继续区域行为复核，fixed/live分开 |
| **A02 / 已修复** 仓库检查 | 只排除随包 minified vendor；修复自有文件格式、导入和 hook 依赖；Biome 退出 0，保留既有 warnings | 后续新增代码继续遵循既定检查 |
| **A03 / 已修复** Markdown | remark-gfm + CommonMark AST 位置处理，稳定共用表格组件；Main/Inline/阅读卡、代码内竖线、列表/引用、安全 URL，360/1280px 键盘滚动 | CommonMark 多 backtick 和容器语义明确属于原生差异；不复制上游解析缺陷 |
| **A04 / 部分验收** UI | 主面板/会话行菜单、焦点、Tab/非模态栈、主题、窄面板输入布局、模型字段顺序、保存栏通过对应测试与严格视觉 Oracle | 尚非所有 Main/Inline/列表/设置状态的完整逐分支差分；0.75.8busy/尺寸已实施；完整全状态差分仍需补齐 |
| **A05 / 已修复** 服务合同 | ServerView 移除不可用 agent_storage 默认目标 UI；保留已有存储数据；明确 Archive v5；无能力时不宣称 Agent Home | 真实可选服务和数据恢复属于 A07 |
| **A06 / P1 验收** 区域证据 | 52 mapped 保持原状态；已有 FileSystem、Provider、鼠标、usage/反思 Oracle 固定输入，新补 Markdown 与关键 UI 差分 | 逐区域继续补完整可观察行为、失败恢复与适用视觉；不以单测总数或账本行覆盖替代 |
| **A07 / P1 验收** 外部环境 | 已验隔离 Chromium/本机 HTTP fixture；尚无明确真实账号、Provider、Drive、生产服务及测试数据授权范围 | 限定外部目标后运行真实验收；本机 fixture 不证明生产 OAuth/业务结果 |
| **A08 / 已修复** 可复现性 | 工具回归读取固定合同摘要；所有源码 Oracle 读取 `5605017` Git 对象并禁用 replacement；source/surface 同输入，Git replacement 2 项回归 | 运行源码 Oracle 需 sibling Git 仓库包含固定提交；缺输入时报错，不静默跳过 |
| **A09 / P3** 模块维护 | 新增共用菜单/Markdown 组件，未做大规模入口重构或清除旧持久数据 | 大入口拆分独立评估，不把重构当本轮功能验收 |

P1 验收项是完成声明的阻断，不表示已确认可利用漏洞。没有复现的运行问题不写成已确认 bug。

## 有意保留的原生差异

1. Shadow DOM 与原生注入替代上游对站点 Service Worker/Trusted Types 的处理。
2. 不可变 fileRef 保留历史正文；上游部分旧引用跟随当前路径。分叉同时复制被引用版本和路径版本。
3. 会话搜索保留全部命中并分页；研究锚点存 IndexedDB，不沿用 20 条内存投影上限。
4. FileSystem 返回授权范围 total，扫描字节预算/预览有原生实现差异；文件管理 UI 仍扁平。
5. Browser Worker/权限/USER_SCRIPT、Companion、Apps、Archive 各有自己的运行和数据边界。

这些差异须有独立测试并在 [upgrade](../upgrade.md) 中解释，不能靠工具同名或版本相等判定完成。

## 源码账本逐区索引

以下是**当前固定0.76.8账本**的54个Client区域；源变化区域已退回unreviewed，mapped仍不代表完整行为验收。完整上游行号、符号、全部本地/测试路径和复核笔记保留在 [source ledger](upstream-source-ledger.json)；[surface index](upstream-surface-index.json) 保存工具/设置/路由表。

| 区域 | 账本状态 | 本地主要入口 | 后续证据 |
| --- | --- | --- | --- |
| `metadata-bootstrap` | native-upgrade-verified | [index.ts](../apps/extension/entrypoints/content.content/index.ts)、[frame.content.ts](../apps/extension/entrypoints/frame.content.ts) | 保留已有证据，受影响时复验 |
| `constants-shared-state` | unreviewed | [messages.ts](../packages/contracts/src/messages.ts)、[providers.ts](../packages/contracts/src/providers.ts) | 逐项差分/适用视觉与恢复 |
| `trajectory-recorder` | mapped | [recorder.ts](../apps/extension/src/features/trajectory/recorder.ts)、[provider.ts](../apps/extension/src/features/trajectory/provider.ts) | 逐项差分/适用视觉与恢复 |
| `multi-session-runtime` | unreviewed | [conversation-state.ts](../apps/extension/src/features/agent/conversation-state.ts)、[runtime-recovery.ts](../apps/extension/src/features/agent/runtime-recovery.ts) | 逐项差分/适用视觉与恢复 |
| `config-storage` | mapped | [file-system.ts](../apps/extension/src/features/agent/file-system.ts)、[file-system-tools.ts](../apps/extension/src/features/agent/file-system-tools.ts) | 逐项差分/适用视觉与恢复 |
| `drive-backup` | unreviewed | [auth.ts](../apps/extension/src/features/drive/auth.ts)、[client.ts](../apps/extension/src/features/drive/client.ts) | 逐项差分/适用视觉与恢复 |
| `long-running-state-tools` | unreviewed | [workflow.ts](../apps/extension/src/features/agent/workflow.ts)、[state-tools.ts](../apps/extension/src/features/agent/state-tools.ts) | 逐项差分/适用视觉与恢复 |
| `dom-snapshot` | mapped | [dom-snapshot.ts](../apps/extension/src/content/dom-snapshot.ts)、[executor.ts](../apps/extension/src/content/executor.ts) | 逐项差分/适用视觉与恢复 |
| `page-events` | mapped | [operation-pointer.ts](../apps/extension/src/content/operation-pointer.ts)、[dom-actions.ts](../apps/extension/src/content/dom-actions.ts) | 逐项差分/适用视觉与恢复 |
| `selection-context` | unreviewed | [selection-toolbar.tsx](../apps/extension/src/features/research/selection-toolbar.tsx)、[reading-aid-context.ts](../apps/extension/src/features/research/reading-aid-context.ts) | 逐项差分/适用视觉与恢复 |
| `network-dom-observer` | mapped | [network-observer.ts](../apps/extension/src/content/network-observer.ts)、[page-tool-api.ts](../apps/extension/src/content/page-tool-api.ts) | 逐项差分/适用视觉与恢复 |
| `dom-edit-helpers` | unreviewed | [page-modifications.ts](../apps/extension/src/content/page-modifications.ts)、[memory-tools.ts](../apps/extension/src/features/agent/memory-tools.ts) | 逐项差分/适用视觉与恢复 |
| `structured-ui` | unreviewed | [page-modifications.ts](../apps/extension/src/content/page-modifications.ts)、[page-modification-tools.ts](../apps/extension/src/features/agent/page-modification-tools.ts) | 逐项差分/适用视觉与恢复 |
| `magnet-search` | mapped | [research-tools.ts](../apps/extension/src/features/agent/research-tools.ts) | 逐项差分/适用视觉与恢复 |
| `console-capture` | mapped | [console-capture.content.ts](../apps/extension/entrypoints/console-capture.content.ts)、[page-console-capture.ts](../apps/extension/src/content/page-console-capture.ts) | 逐项差分/适用视觉与恢复 |
| `builtin-tools` | unreviewed | [agent-config-tools.ts](../apps/extension/src/features/agent/agent-config-tools.ts)、[agent-status-tools.ts](../apps/extension/src/features/agent/agent-status-tools.ts) | 逐项差分/适用视觉与恢复 |
| `verification-tools` | mapped | [research-verification.ts](../apps/extension/src/features/agent/research-verification.ts)、[file-tools.ts](../apps/extension/src/features/agent/file-tools.ts) | 逐项差分/适用视觉与恢复 |
| `result-timeout` | mapped | [dispatcher.ts](../apps/extension/src/features/tools/dispatcher.ts)、[registry.ts](../apps/extension/src/features/tools/registry.ts) | 逐项差分/适用视觉与恢复 |
| `tool-execution-boundary` | unreviewed | [registry.ts](../apps/extension/src/features/tools/registry.ts)、[dispatcher.ts](../apps/extension/src/features/tools/dispatcher.ts) | 逐项差分/适用视觉与恢复 |
| `server-tools` | unreviewed | [server-tools.ts](../apps/extension/src/features/agent/server-tools.ts)、[config.ts](../apps/extension/src/features/server/config.ts) | 逐项差分/适用视觉与恢复 |
| `tool-registry` | unreviewed | [tools.ts](../apps/extension/src/features/agent/tools.ts)、[drive-adapter.ts](../apps/extension/src/features/agent/drive-adapter.ts) | 逐项差分/适用视觉与恢复 |
| `screenshot-engine` | mapped | [screenshot-limits.ts](../apps/extension/src/features/agent/screenshot-limits.ts)、[page-tools.ts](../apps/extension/src/features/agent/page-tools.ts) | 逐项差分/适用视觉与恢复 |
| `screenshot-recognition` | mapped | [PageAgentApp.tsx](../apps/extension/src/app/PageAgentApp.tsx)、[source.ts](../apps/extension/src/features/capture/source.ts) | 逐项差分/适用视觉与恢复 |
| `attachments` | mapped | [PageAgentApp.tsx](../apps/extension/src/app/PageAgentApp.tsx)、[file-system.ts](../apps/extension/src/features/agent/file-system.ts) | 逐项差分/适用视觉与恢复 |
| `iframe-renderer` | unreviewed | [preview.tsx](../apps/extension/src/features/artifacts/preview.tsx)、[ArtifactView.tsx](../apps/extension/src/features/artifacts/ArtifactView.tsx) | 逐项差分/适用视觉与恢复 |
| `custom-tools` | mapped | [runtime-customization.ts](../apps/extension/src/features/agent/runtime-customization.ts)、[privileged-custom-tool-fetch.ts](../apps/extension/src/features/agent/privileged-custom-tool-fetch.ts) | 逐项差分/适用视觉与恢复 |
| `network-layer` | unreviewed | [openai-compatible.ts](../packages/agent-core/src/providers/openai-compatible.ts)、[anthropic.ts](../packages/agent-core/src/providers/anthropic.ts) | 逐项差分/适用视觉与恢复 |
| `annotations` | mapped | [annotation-renderer.ts](../apps/extension/src/features/research/annotation-renderer.ts)、[annotation-v3.ts](../apps/extension/src/features/research/annotation-v3.ts) | 逐项差分/适用视觉与恢复 |
| `conversation-anchors` | unreviewed | [research-anchors.ts](../apps/extension/src/features/research/research-anchors.ts)、[anchor-deletion.ts](../apps/extension/src/features/research/anchor-deletion.ts) | 逐项差分/适用视觉与恢复 |
| `selection-toolbar` | mapped | [selection-toolbar.tsx](../apps/extension/src/features/research/selection-toolbar.tsx)、[selection-operation-marker.ts](../apps/extension/src/features/research/selection-operation-marker.ts) | 逐项差分/适用视觉与恢复 |
| `mouse-activity` | oracle-verified | [mouse-activity.ts](../apps/extension/src/content/mouse-activity.ts)、[executor.ts](../apps/extension/src/content/executor.ts) | 保留已有证据，受影响时复验 |
| `annotation-toolbar` | mapped | [research-anchor-icons.tsx](../apps/extension/src/features/research/research-anchor-icons.tsx)、[PageAgentApp.tsx](../apps/extension/src/app/PageAgentApp.tsx) | 逐项差分/适用视觉与恢复 |
| `translation` | mapped | [translation.ts](../apps/extension/src/features/research/translation.ts)、[inline-agent.tsx](../apps/extension/src/features/research/inline-agent.tsx) | 逐项差分/适用视觉与恢复 |
| `inline-agent` | mapped | [inline-agent.tsx](../apps/extension/src/features/research/inline-agent.tsx)、[research-anchors.ts](../apps/extension/src/features/research/research-anchors.ts) | 逐项差分/适用视觉与恢复 |
| `llm-client` | mapped | [openai-compatible.ts](../packages/agent-core/src/providers/openai-compatible.ts)、[anthropic.ts](../packages/agent-core/src/providers/anthropic.ts) | 逐项差分/适用视觉与恢复 |
| `agent-subagents` | unreviewed | [sub-agents.ts](../packages/agent-core/src/agent/sub-agents.ts)、[sub-agent.ts](../apps/extension/src/features/agent/sub-agent.ts) | 逐项差分/适用视觉与恢复 |
| `usage` | unreviewed | [workflow.ts](../apps/extension/src/features/agent/workflow.ts)、[usage-counters.ts](../apps/extension/src/features/agent/usage-counters.ts) | 逐项差分/适用视觉与恢复 |
| `auto-steering` | mapped | [auto-steering-context.ts](../apps/extension/src/features/agent/auto-steering-context.ts)、[workflow.ts](../apps/extension/src/features/agent/workflow.ts) | 逐项差分/适用视觉与恢复 |
| `reasoning-bank` | unreviewed | [failure-reflection.ts](../apps/extension/src/features/agent/failure-reflection.ts)、[memory.ts](../apps/extension/src/features/research/memory.ts) | 逐项差分/适用视觉与恢复 |
| `markdown` | mapped | [SafeMarkdown.tsx](../apps/extension/src/features/chat/SafeMarkdown.tsx)、[MessageList.tsx](../apps/extension/src/features/chat/MessageList.tsx) | 逐项差分/适用视觉与恢复 |
| `ui-css` | unreviewed | [tokens.css](../apps/extension/src/styles/tokens.css)、[mount-page-shell.tsx](../apps/extension/src/content/mount-page-shell.tsx) | 逐项差分/适用视觉与恢复 |
| `floating-layout` | unreviewed | [panel-geometry.ts](../apps/extension/src/features/chat/panel-geometry.ts)、[PageAgentApp.tsx](../apps/extension/src/app/PageAgentApp.tsx) | 逐项差分/适用视觉与恢复 |
| `host-accommodation` | unreviewed | [mount-page-shell.tsx](../apps/extension/src/content/mount-page-shell.tsx)、[page-content.ts](../apps/extension/src/content/page-content.ts) | 逐项差分/适用视觉与恢复 |
| `conversation-list` | mapped | [ConversationMenu.tsx](../apps/extension/src/features/chat/ConversationMenu.tsx)、[history-display.ts](../apps/extension/src/features/chat/history-display.ts) | 逐项差分/适用视觉与恢复 |
| `message-render` | unreviewed | [MessageList.tsx](../apps/extension/src/features/chat/MessageList.tsx)、[Trace.tsx](../apps/extension/src/features/chat/Trace.tsx) | 逐项差分/适用视觉与恢复 |
| `stream-render` | unreviewed | [MessageList.tsx](../apps/extension/src/features/chat/MessageList.tsx)、[Trace.tsx](../apps/extension/src/features/chat/Trace.tsx) | 逐项差分/适用视觉与恢复 |
| `tool-render` | mapped | [MessageList.tsx](../apps/extension/src/features/chat/MessageList.tsx)、[Trace.tsx](../apps/extension/src/features/chat/Trace.tsx) | 逐项差分/适用视觉与恢复 |
| `attachment-tray` | unreviewed | [AttachmentTray.tsx](../apps/extension/src/features/chat/AttachmentTray.tsx)、[AttachmentDropZone.tsx](../apps/extension/src/features/chat/AttachmentDropZone.tsx) | 逐项差分/适用视觉与恢复 |
| `settings-ui` | unreviewed | [SettingsShell.tsx](../apps/extension/src/features/settings/SettingsShell.tsx)、[SettingsView.tsx](../apps/extension/src/features/settings/SettingsView.tsx) | 逐项差分/适用视觉与恢复 |
| `conversation-operations` | unreviewed | [Composer.tsx](../apps/extension/src/features/chat/Composer.tsx)、[MessageQueue.tsx](../apps/extension/src/features/chat/MessageQueue.tsx) | 逐项差分/适用视觉与恢复 |
| `custom-tool-modal` | unreviewed | [ExtensionsView.tsx](../apps/extension/src/features/settings/ExtensionsView.tsx)、[PageExtensionsView.tsx](../apps/extension/src/features/settings/PageExtensionsView.tsx) | 逐项差分/适用视觉与恢复 |
| `mount-chat` | unreviewed | [index.ts](../apps/extension/entrypoints/content.content/index.ts)、[frame.content.ts](../apps/extension/entrypoints/frame.content.ts) | 逐项差分/适用视觉与恢复 |
| `lifecycle-hooks` | unreviewed | [lifecycle-hooks-schema.ts](../apps/extension/src/features/agent/lifecycle-hooks-schema.ts)、[lifecycle-hooks.ts](../apps/extension/src/features/agent/lifecycle-hooks.ts) | 逐项差分/适用视觉与恢复 |
| `startup` | mapped | [index.ts](../apps/extension/entrypoints/content.content/index.ts)、[background.ts](../apps/extension/entrypoints/background.ts) | 逐项差分/适用视觉与恢复 |

Server 38 个文件对应的路径与 AST 证据亦在账本中。`auth/auth-tenant` 的回环匿名策略与 `version` 为两个登记原生差异；其余 36 的 source-verified 只适用于固定源文件指纹。本轮固定Server AST通过；后续Client变化不扩大为实时完整对齐。

## 交付验收

- 自身：五个包类型/测试、三应用构建、Biome、仓库审计全部通过；扩展可加载并完成 Agent 工具链。
- 对齐：稳定输入、完整源码映射、逐项双运行时行为与适用视觉对照；原生不同单独说明与测试。
- 运行：导航/Worker/权限/数据恢复、可选服务、目标账号与设备按实际交付范围验收。
- 质量：本轮已确认的阻断关闭、文档事实一致、临时资源清理。未满足时保持“候选实现/部分已验收”。
