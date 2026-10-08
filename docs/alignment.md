# 上游对齐与完整性清单

本轮固定 `c2c8c4798c513d6bd58f08a476cbc8f98bc539c8`：Client **0.77.1** / Server **0.22.1**。主起点`c7b4392`；2026-10-05所有功能分支及本轮开始时的官网/Kimi未提交内容已纳入main。旧分支重复实现由当前机制覆盖，原提交保留在历史中。

**固定0.77.1合同和关键运行链已实施，0.78.13只完成下列局部增量，完整区域行为对齐仍需验收。** 具体运行结果只维护在 [qa](../qa.md)，后续事项见 [todo](../todo.md)。

**可用性结论：核心本地链路可运行，可供内部试用；全面对齐和真实环境可靠性尚未完成验收。** 51个Client区域仍为mapped，不代表缺失51项功能，也不代表这些区域已完整通过。

## 0.78.13新增量（2026-10-07）

已只读核对最新 `8dcf9eecec288abcf55e9ce8f3055e094d0535aa` / Client0.78.13，Server仍0.22.1。账本整体仍固定0.77.1，不以局部增量自动更新版本或继承完成状态。

| 新上游行为 | 当前进展 |
| --- | --- |
| verify_js普通script语法、错误桥未启动拒绝成功、资源失败为error | 已实施；固定实际内嵌Acorn差分和本机真实MV3通过，见qa；区域仍mapped |
| Script/Tool函数解析、审批前预检、共享参数schema与直接/call_tool约束 | 已实施完整支持关键字与固定源码差分；版本/源码/权限/取消继续复验，run_now真实失败传播；本机MV3证据见qa，完整区域仍mapped |
| 会话JSONL及浏览器观察轨迹 | 已随3e0d142合入main0ed8e21：实际请求/聚合响应、分类JSONL压缩ZIP和有界页面观察；两轴及本机MV3已验，完整区域仍mapped，证据见qa |
| 会话行最近LLM请求JSON导出、CSP沙箱viewer | 已合入main0ed8e21；HTTP原文、真实Worker停止后下载、停录拒绝旧请求、沙箱文本预览和原图字节通过本机MV3验证；默认手动开启是登记差异，真实账号与全区域仍待验 |
| 网络安装恢复与编辑区过滤 | ea5d05f已随75c992e合入main，补齐API getter/失败slot/同步ready、头部和采样异常；固定8dc真实DOM/privacy函数及15项本机MV3通过，完整网络region继续mapped |
| 网络概要时序、字节/耗时和长连接归属 | 6913963/731e7d7已随ecc3194合入main：响应到达即记录概要、采样只更新诊断；字符串UTF-8量/有效声明长度/安全错误名经严格后台落盘；按连接保留live owner，error后重连不转移，实际close释放；24项本机MV3通过，完整367行仍待验 |
| 网络参数透明与原生 HTTP | 已合 main af0c862；未知对象零反射、只读 webRequest、nativeHttp 独立来源且 api=unknown，原生 metadata 按事件时 Run/call 固定；存储恢复、预算、Proxy返回和原件采样已复核，证据见 qa |
| 管理工具会话审批 | 用户本轮已明确批准；Main/SidePanel 接线完成，五管理域固定源差分及真实 MV3 回归见 qa；刷新/关闭/切换撤权为明确原生边界，每次仍签精确调用 grant |
| Main/Inline操作指针同步、明确暂停及隐藏撤销、内嵌离线Logo | 768ae9c/74d53dd已随9c5ce32合入main；固定源状态差分及六项本机MV3通过；普通点击/输入不暂停，指针控件视口内定位并避让入口；全区域及真实环境仍待验 |

## 固定基线

| 对象 | 当前证据 |
| --- | --- |
| Client | 74,967行；SHA-256 `03c18612fb7e977d0eb6f5a82c791c05c7c0d92e86889647735bf192a9bcab2e` |
| 实际工具注册表 | 71项；合同SHA-256 `f9a4178ad5100c352520dfd2b9dbc7ea83256f6b29359132ee06bb2990802e7b`；读取真正注册入口，排除退休声明 |
| 上游行为测试输入 | 74文件；SHA-256 `e0c84b748b45718340bab3220cdba22aa8e4787a04c6f7b6f1583d3ff386311d`；不等于全部双运行时差分已完成 |
| Server | 38源文件；SHA-256 `120cdcae351bd1b52f3b13e9ae2cbfb703a0f3c48c9e22861291605d67b24981`；36 AST相同、2登记原生差异 |
| 账本 | 39文件、92区域、82,271行完整范围映射；Client51mapped、1oracle-verified、2native-upgrade-verified；新变更区域重新复核，未自动继承完整行为状态 |
| 可复现性 | 通用合同、surface、ledger和默认Oracle读取同一Git提交并禁用replacement；sibling必须包含该对象 |

## 已实施的本轮增量

- Tools / Skills / Memory / System Prompt / Scripts五个独立管理域，版本/revision CAS、主Agent一次审批或显式会话许可、编辑源码/参数/说明遮蔽及原token回写；旧混合工具退休。
- callable脚本同run创建、读取和按需调用；真实文档/源码绑定、嵌套工具审批、停止/超时、归档往返；生命周期不自动执行callable。
- 任务用量持久化、上下文估算、Remote Control 20秒短轮询、最大化/恢复、栈顶Esc、关闭设置确认及偏好保存、延迟布局折叠、通知投递未确认状态。
- 最大输出预算默认60000，可配置1..1000000；按窗口20%收敛。UI/导入导出/管理工具、输入预算和Provider请求使用同一冻结值。
- `compact_history mode=compact/super`在工具组全部结果提交后兑现；批准执行和Worker恢复也在下一主请求前兑现。普通模式保留完整近期轮次及所属用户请求，super全量摘要；原文、文件引用与失败回执保留。
- Gemini不把MAX_TOKENS/SAFETY改成正常工具结束，跨帧保留工具批次标记，传递输出预算；保留Provider调用ID，缺失时跨请求唯一。
- `search_tools`发现与`call_tool`解析绑定运行、文档及定义digest；Core按真实冻结目标重建capability/digest，再进入既有审批和派发。代理流式/截断诊断隐藏源码与所有请求头值。
- FileSystem内部工具/管理结果不进入用户文件列表及工作文件计数；保留Agent读取，分页不前进会明确失败。文件预览/确认复用栈顶Esc和焦点管理。
- Server沙箱初始化握手/有界预检/失败缓存、readiness 503、systemd与内层proc保护；初始化失败无宿主回退。未执行真实VPS命令。
- Provider流的实际EOF末帧、空白DONE与SSE元数据兼容；未收到真实结束标记仍失败。工具参数片段作为生成进度单独传递，完整结束前不派发、中断后不重放；空占位/空正文不延长等待。轨迹包装保留首有效事件和外部观察回调；取消不等待失效传输的回执。Anthropic/Gemini流内错误保留脱敏诊断，Anthropic message_stop关闭开放body。
- 上下文溢出识别覆盖结构化错误码、嵌套错误及真实prompt/completion usage；generic校准与固定上游公式一致。重建请求预留工具/状态/附件固定开销；主请求任何生成进度均阻止外层上下文/图片恢复重放。OpenAI两类输出字段仅在HTTP400明确拒绝当前字段时切换一次，保持预算、messages和session；正常流、鉴权/限流/模型/上下文错误不切换。

- 自动overflow恢复持久化压缩原因/边界，保留当前真实用户请求及原历史；已存摘要在重启后复用。主请求预检和压缩后的完整输入按校准系数与输出预留复检，失败不发送超预算请求；未发出的请求不计入请求用量。

- 0.77.1实际主入口每个请求边界只做一次逻辑压缩；80%软阈值负责触发，最终发送检查使用窗口减输出预留的硬上限。完整历史先进入预算/摘要判断；失败摘要若仍在硬预算内可继续一次请求，真实Provider溢出修复在同一Core run内有界。
- 当前请求、工具、状态和转换附件按本地来源标记归入固定开销，normal尾预算跨Worker保存；来源标记不发送给任何Provider。空闲/请求中的上下文估算包含完整活动历史并使用已保存校准。

## 能力清单

下表“已有”仅指实现与接线存在；测试证据强度必须结合 qa 和账本。路径以 `apps/extension/src/` 为相对起点，特别注明的路径除外。

| 能力 | 当前实现入口 | 对齐/完整性判断与下一步 |
| --- | --- | --- |
| 注入/默认入口 | `../entrypoints/{content.content,frame.content,background.ts}`、`features/shell` | 已有 document_start/Shadow/Side Panel；metadata-bootstrap 为原生增强证据区 |
| 主 Agent/Inline/多会话 | `app/PageAgentApp.tsx`、`features/chat`、`features/research/inline-agent.tsx` | 共用 Workflow/草稿；菜单、排序、交互与上游需继续差分 |
| Provider/流式请求 | `packages/agent-core/src/providers`、`agent/run-agent.ts` | OpenAI/Anthropic/Gemini；固定上游末帧/空白DONE/元数据和部分消息/usage/错误 Oracle；工具参数进度与零重放、原生错误及实际HTTP关闭已验；全输入 framing 与组合超时仍未完成 |
| 上下文/摘要/校准 | `features/agent/context-summary.ts`、`workflow.ts`、core `context.ts` | 已有预算、分轮摘要、超限校准；固定上游错误/usage/校准差分及生成后零恢复重放已验。通用溢出已生成持久摘要后重建并按硬上限复检，失败保留原文且仅允许硬预算内的有界请求；摘要中实际Worker重启/已保存摘要幂等恢复已验，全案对照仍未完成 |
| 运行状态/队列/用户停止 | `features/supervisor`、`features/agent/workflow.ts`、`features/chat/drafts.ts` | 租约、checkpoint、持久 freeze、队列恢复；基本 Worker 恢复 E2E 通过 |
| Auto Steering/失败反思 | `features/agent/{auto-steering-context,failure-reflection}.ts` | 有固定续跑指令、结构化判断、瞬态错误门控；业务成功不能由此推定 |
| 子 Agent/跨 Tab | `features/agent/sub-agent.ts`、`features/runtime/{cross-tab-agent,background-tab-task}.ts` | 资源授权、只读子任务、独立 Run、持久终态回填；复杂跨页场景仍需验收 |
| 工具注册/执行/审批 | `features/agent/tools.ts`、`features/tools/{registry,dispatcher,grants}.ts` | 71 项实际注册合同检查通过；固定/live指纹分开核验 |
| DOM 快照/正文/稳定引用 | `content/{dom-snapshot,page-content,executor}.ts` | 有界快照、文本块、引用/文档授权；完整长页、虚拟列表/OOPIF 为差分项 |
| 点击/输入/滚动/上传 | `content/dom-actions.ts`、`features/page-control/cdp/trusted-input.ts` | DOM 与 CDP、敏感字段守卫、文件上传限制；设备与真实站点待验 |
| 鼠标活动 | `content/mouse-activity.ts` | 账本唯一 Client oracle-verified 区；不扩大为全部输入链验收 |
| 网络/console/页面源码 | `content/network-observer.ts`、`features/page-control/cdp`、`features/page-source` | MAIN持续观察，固定区域差分补强与实际MV3九项网络/Worker/BFCache通过；点击唯一selector、渲染文本和可写API描述符修复；失败槽/八类getter/同步ready和最新编辑区过滤已补齐；同源iframe拒绝是明确原生差异；完整区域及跨target组合仍待验 |
| DOM/CSS/UI 修改 | `content/page-modifications.ts`、`features/agent/page-modification-tools.ts` | 白名单、owner 归属与撤销；宿主样式和所有 UI 状态未完整比较 |
| 截图/附件/产物/verify | `features/capture`、`features/artifacts`、`features/agent/file-tools.ts`、`content/sandbox-verifier.ts` | 区域/全页、Artifact、sandbox 静态/运行验证；真实视觉模型与 parser 边界待验 |
| 文件工作区/分支 | `features/agent/{file-system,file-system-tools,workflow}.ts` | 分块、版本、授权、fork remap/回滚；本机浏览器分支复制并重读通过 |
| 共享资料/memo/变量 | `features/agent/{shared-store,conversation-state,state-tools}.ts` | namespace/revision/事务、var/Hook state；需真实跨标签和归档差分 |
| Annotation V3/翻译/阅读辅助 | `features/research`、`features/agent/library-tools.ts` | pending/成功/失败标记、锚点、同组重试、删除会话；已实现，不应重列为功能空白 |
| 设置/快捷键/通知 | `features/settings`、`features/notifications`、`platform/storage/settings.ts` | 全局/站点、显示高级、存储变更与回滚；旧服务文案已清理，无效字段会阻止保存并显示状态 |
| 自定义工具/页面插件 | `features/extensions/gateway.ts`、`features/runtime/{site-tool-registration,plugins}.ts` | manifest、可信审批、Origin/Document、持久/临时区分；撤权竞态需差分 |
| Lifecycle Hooks | `features/agent/lifecycle-hook*.ts` | MAIN/USER_SCRIPT、state/storage/watch、gmFetch、tools.call、文件分块；真实权限和 Worker 生命周期待验 |
| Skill/演示 | `features/agent/{skill-guides,state-tools}.ts`、`content/skill-recording.ts` | draft/publish/参数脱敏/结构检查/可信步骤；缺独立业务验证记录 |
| 执行轨迹 | `features/trajectory`、`features/settings/TrajectoryView.tsx` | 实际请求/聚合响应、分类压缩JSONL ZIP、浏览器观察、配额恢复；旧帧历史可读，新增不保存SSE帧；taskOutcome仍为not_evaluated，全区域和真实账号待验 |
| Portable/Archive | `features/backup` | Portable v6 与 Archive v5 分开；hash/闭包/事务回滚；真实双向恢复未验 |
| Drive/Apps | `features/drive`、`features/apps` | 旧 drive.file 备份与 limited/full Apps 连接并存；OAuth broker/journal 已接线，真实 Google 未验 |
| Server 基础服务 | `apps/server/src`、`features/server` | Fastify health/tools/fetch/fs/archive/tts；本轮 224 测试与扩展连接通过；38文件固定AST对照 |
| Remote Control | `features/remote-control`、Server `remote-control` | HTTP pull、endpoint/document、导航许可/恢复、handoff/outbox/cancel；非 WebSocket 设计 |
| Server OAuth/VPS | Server `drive-auth`、`vps`、`http/routes` | 可选、配置与审批守卫；本轮未调用生产服务或执行真实 VPS 命令 |
| Companion | `apps/companion/src/{index,protocol,capabilities}` | 协议/目录/HTTP/TTS/backup/dynamic tools 完整入口；26 单测通过，本轮未装用户 Native Host |
| Browser 原生管理 | `features/browser-control`、`downloads`、`clipboard` | tabs/groups/cookies/notifications、共享 Offscreen 下载/剪贴板；不是无限页面权限 |

## 完成声明的边界

| 项目 | 状态与后续要求 |
| --- | --- |
| A01 固定最新基线 | 已实施0.77.1/0.22.1增量和统一机器证据；未来上游变化另审阅，不只更新hash |
| A02/A03/A05/A08 | 检查、安全Markdown、服务合同和固定输入机制保持；本轮受影响项已复验 |
| A04 UI | 已覆盖管理五域、设置/Esc、面板、用量和文件交互；仍不宣称所有Main/Inline/列表分支等价 |
| A06 源码区域 | mapped仅为源码/路径/证据映射；严格完成需要每区可观察行为、失败恢复及适用视觉对照 |
| A07 外部环境 | 本机扩展/HTTP/脚本化Provider证据不能代替真实Provider、OAuth/Drive、生产Server和用户Chrome/OOPIF |
| A09 模块维护 | 大入口重构独立评估；本轮清除已退休入口，不删除用户旧持久数据 |

## 有意保留的原生差异

1. Shadow DOM 与原生注入替代上游对站点 Service Worker/Trusted Types 的处理。
2. 不可变 fileRef 保留历史正文；上游部分旧引用跟随当前路径。分叉同时复制被引用版本和路径版本。
3. 会话搜索保留全部命中并分页；研究锚点存 IndexedDB，不沿用 20 条内存投影上限。
4. FileSystem 返回授权范围 total，扫描字节预算/预览有原生实现差异；文件管理 UI 仍扁平。
5. Browser Worker/权限/USER_SCRIPT、Companion、Apps、Archive 各有自己的运行和数据边界。

这些差异须有独立测试并在 [upgrade](../upgrade.md) 中解释，不能靠工具同名或版本相等判定完成。

## 源码账本逐区索引

以下是**固定0.77.1账本**的54个Client区域；mapped不表示完整行为验收。完整上游行号、符号、全部本地/测试路径和复核笔记保留在 [source ledger](upstream-source-ledger.json)；[surface index](upstream-surface-index.json) 保存工具/设置/路由表。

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
| `console-capture` | native-upgrade-verified | [console-capture.content.ts](../apps/extension/entrypoints/console-capture.content.ts)、[page-console-capture.ts](../apps/extension/src/content/page-console-capture.ts) | 完整30行差分、MAIN 500条与实际Worker恢复/clear/导航；额外跨target/文件权限仍待验 |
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

Server 38 个文件对应的路径与 AST 证据亦在账本中。`auth/auth-tenant` 的回环匿名策略与 `version` 为两个登记原生差异；其余 36 的 source-verified 只适用于固定源文件指纹。本轮固定Server AST通过；后续Client变化不扩大为实时完整对齐。

## 交付验收

- 自身：五个包类型/测试、三应用构建、Biome、仓库审计全部通过；扩展可加载并完成 Agent 工具链。
- 对齐：稳定输入、完整源码映射、逐项双运行时行为与适用视觉对照；原生不同单独说明与测试。
- 运行：导航/Worker/权限/数据恢复、可选服务、目标账号与设备按实际交付范围验收。
- 质量：本轮已确认的阻断关闭、文档事实一致、临时资源清理。未满足时保持“候选实现/部分已验收”。
