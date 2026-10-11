# 上游对齐与完整性清单

本轮固定 **090e9cf41a5eb9161594d59307f532f6e4698b70：Client 0.79.6 / Server 0.23.0**。读取Git对象并禁用replacement，两次完整快照一致后更新机器证据。本项目扩展版本为0.79.6；本轮未push、deploy或修改上游。

当前结论：核心链路具备内部试用基础。已知核验/写入竞态及最新增量已实施，完整区域行为与真实账号/服务验收仍未完成。当前运行证据只维护于[qa](../qa.md)，待办只维护于[todo](../todo.md)。

## 本轮合同与实现

| 合同 | 实现与边界 |
| --- | --- |
| 独立业务结果 | 用户声明page_text、file_sha256、file_absent、system_prompt_sha256或research_delivery；重新读取证据，pass/fail/unknown，scope=declared-conditions。Run completed与模型文案不作证据；research_delivery仅核验交付结构。 |
| 核验时效 | 包括Prompt哈希的整个证据链受20秒预算；持久evaluationId与configurationId防并发旧结果覆盖，开始即绑定确切Run；观察时间保留，结果不是未来状态保证。 |
| 写入与恢复 | FileSystem字节/版本/确切operation receipt共事务，提交时CAS和只读持久lease fence；事务内不recover租约；Worker恢复按run/call/task+输入指纹读对账，不能自动重放未知写入。 |
| 回执关联 | 工具恢复按内部调用ID关联确切回执；补投影中断assistant还需Provider调用ID和工具名一致，缺内部ID不回退全历史匹配；中断正文与reasoning仅留原始历史，不作为已执行证据。审批预检失败提交终态失败回执、不签grant、不派发，模型能够继续处理。 |
| 结果导出 | ZIP、分析、记录回放含条件/证据/时间及每任务最近20次核验历史；缺条件/缺证据任务为unknown，录制完整性与核验分开。 |
| Skill证据 | run_skill_guide记录实际加载版本、指南hash、参数名与Run；TaskOutcome关联同Run/任务/站点的回执。仅证明加载和声明条件，不证明指南所有步骤成功。 |
| 会话交互 | ask_user九类字段与render_ui纯文本Tab/按钮；无HTML/CSS/JS，Main/Inline持久组件与非密码卡片草稿、同任务至多一次接续，等待释放lease。密码先存无原值意图，再在页面本地填写，仅投影provided/filled；新任务/停止/分叉/恢复使旧组件失效。 |
| 操作指针 | 0.79.3渐变光标、边缘光晕、目标描边及双层点击波纹；悬停/焦点显示关闭、3秒撤销和保存失败恢复，缩减动态/强制颜色可用。普通输入不触发接管；仍用Shadow DOM隔离。 |
| 反思日志0.79.6 | record_reflection独立诊断日志：主Agent三模式可写、200条/1MiB、去重与事务租约、凭据脱敏及设置导出；不注入长期记忆或备份，推测不是已验证事实。 |
| 会话权限0.79.6 | Main/Inline四选项、首次消息前保存、图标与radio菜单、可信点击；新任务冻结mode/fullAccess，显式策略不继承全局完全访问，忙碌禁改与保存失败保留；事务接纳revision CAS及旧UI快照防护。 |
| 会话模型 | `/model`查询、`/model <名称>`与`/model --clear`；当前运行及Worker恢复保持启动模型，下一任务使用覆盖；fork继承覆盖；空闲上下文窗口按下一模型估算。 |
| 录制v3 | 实际HTTP输入先脱敏后生成immutable消息/tools定义和有序引用，缺省/空/null/未知字段及Gemini contents保留；按会话及storage scope去重，定义+事件+占用共事务；gzip按实际封装字节计量，瞬态写入有限重试。 |
| ZIP与最近请求 | inputs.jsonl、session.jsonl、tools/dom/mouse/network及assets；附FORMAT.md和校验hash的离线展开脚本。最新请求仍为完整HTTP body，缺引用/损坏拒绝回退旧请求。 |
| Google/Drive逻辑 | OAuth state/回调绑定与PKCE、刷新保留refresh token；修正Drive v3不支持的etag字段，从HTTP头读取ETag，分页缺段/重复cursor拒绝选择资源，超限下载取消流。既有文件拿不到HTTP ETag时拒绝覆盖/删除；授权读取/写入在同Worker队列中串行，断开和换账号后旧回执不能复活连接；本轮不登录或操作Google账号。 |
| 阅读交互 | 注解卡、锚点控件hover/focus保留与延迟关闭；结构化译文/解释拒绝对象、数组或非文字，不将类型错误转换为成功。 |
| Server 0.23.0 | 即时pull、严格请求body不接受waitMs、取消意图在确认前重复返回；activePulls指标、WA_ROOT/WA_PORT、OAuth平坦token合同；未鉴权远程监听保护保留。 |
| 网络与审批 | webRequest只读HTTP metadata与MAIN API观察独立来源；未知参数零反射。Main/SidePanel五管理域显式会话许可，每次仍预检与签精确调用grant，关闭/刷新/切换撤权。 |
| 页面自有控件 | DOM快照排除data-web-assist-owned控件，操作指针不挤占业务元素编号；核验控件占独立auto行，消息区保留弹性空间。 |

## 固定输入证据

| 对象 | 当前固定证据 |
| --- | --- |
| Client源码 | SHA256 `1671c64725cce42febc986007067c0d8d8615ebba645207dee35ce5080053f52` |
| 实际工具合同 | 74项；SHA256 `9e303582eb45908e32c3993ac5b972344594d701cb0328e55a0218d94055f099` |
| 上游行为文件 | 78文件；SHA256 `a73d837a9be8be568cdd3362d25d7dc498ede83b7b5b2ed1c4940585ee3366b1`；不是已全部双运行时验收 |
| Server源码 | 38文件；SHA256 `7bcbda7d5019d5c0df33c11223d427262f611b284e2de8cdaba343ec23893954`；36运行AST相同、2登记原生差异 |
| 源码账本 | 39文件、92区域、81,300行；Client41unreviewed/11mapped/1oracle/1native；Server36source/2native |
| 历史Oracle | 原0.77.1网络/console/Archive比较显式固定c2c8c47；新默认Oracle固定0.79.6，历史通过不继承到新源码 |

机器细节见[source ledger](upstream-source-ledger.json)与[surface index](upstream-surface-index.json)。人工清单保留本地入口供复核，变动区域不继承旧完成状态；mapped仅证明源码/路径映射。全面完成必须每区包含可观察行为、失败恢复及适用视觉证据。

## 原生差异

Shadow DOM和原生document_start注入；不可变fileRef历史；研究锚点持久化与不限20条投影；会话搜索分页保留命中；浏览器权限、USER_SCRIPT、Companion及Apps独立授权。LLM正文录制仍默认由用户手动开启。范围与收益见[upgrade](../upgrade.md)。

原生扩展仍不能访问Chrome保护页面；浏览器退出不持续运行；本地fixture不证明真实OAuth、用户登录态或Linux隔离；实际OOPIF另有本轮定向证据。任意外部业务写入没有通用自动对账能力。

## Client逐区清单

| 区域 | 当前账本状态 | 本地入口 | 剩余验收 |
| --- | --- | --- | --- |
| `metadata-bootstrap` | unreviewed | [index.ts](../apps/extension/entrypoints/content.content/index.ts)、[frame.content.ts](../apps/extension/entrypoints/frame.content.ts) | 完整行为/恢复/适用视觉 |
| `constants-shared-state` | unreviewed | [messages.ts](../packages/contracts/src/messages.ts)、[providers.ts](../packages/contracts/src/providers.ts) | 完整行为/恢复/适用视觉 |
| `trajectory-recorder` | unreviewed | [recorder.ts](../apps/extension/src/features/trajectory/recorder.ts)、[provider.ts](../apps/extension/src/features/trajectory/provider.ts) | 完整行为/恢复/适用视觉 |
| `multi-session-runtime` | unreviewed | [conversation-state.ts](../apps/extension/src/features/agent/conversation-state.ts)、[runtime-recovery.ts](../apps/extension/src/features/agent/runtime-recovery.ts) | 完整行为/恢复/适用视觉 |
| `config-storage` | unreviewed | [file-system.ts](../apps/extension/src/features/agent/file-system.ts)、[file-system-tools.ts](../apps/extension/src/features/agent/file-system-tools.ts) | 完整行为/恢复/适用视觉 |
| `drive-backup` | unreviewed | [auth.ts](../apps/extension/src/features/drive/auth.ts)、[client.ts](../apps/extension/src/features/drive/client.ts) | 完整行为/恢复/适用视觉 |
| `long-running-state-tools` | unreviewed | [workflow.ts](../apps/extension/src/features/agent/workflow.ts)、[state-tools.ts](../apps/extension/src/features/agent/state-tools.ts) | 完整行为/恢复/适用视觉 |
| `dom-snapshot` | mapped | [dom-snapshot.ts](../apps/extension/src/content/dom-snapshot.ts)、[executor.ts](../apps/extension/src/content/executor.ts) | 完整行为/恢复/适用视觉 |
| `page-events` | unreviewed | [operation-pointer.ts](../apps/extension/src/content/operation-pointer.ts)、[dom-actions.ts](../apps/extension/src/content/dom-actions.ts) | 完整行为/恢复/适用视觉 |
| `selection-context` | unreviewed | [selection-toolbar.tsx](../apps/extension/src/features/research/selection-toolbar.tsx)、[reading-aid-context.ts](../apps/extension/src/features/research/reading-aid-context.ts) | 完整行为/恢复/适用视觉 |
| `network-dom-observer` | unreviewed | [network-observer.ts](../apps/extension/src/content/network-observer.ts)、[page-tool-api.ts](../apps/extension/src/content/page-tool-api.ts) | 完整行为/恢复/适用视觉 |
| `dom-edit-helpers` | unreviewed | [page-modifications.ts](../apps/extension/src/content/page-modifications.ts)、[memory-tools.ts](../apps/extension/src/features/agent/memory-tools.ts) | 完整行为/恢复/适用视觉 |
| `structured-ui` | unreviewed | [page-modifications.ts](../apps/extension/src/content/page-modifications.ts)、[page-modification-tools.ts](../apps/extension/src/features/agent/page-modification-tools.ts) | 完整行为/恢复/适用视觉 |
| `magnet-search` | mapped | [research-tools.ts](../apps/extension/src/features/agent/research-tools.ts) | 完整行为/恢复/适用视觉 |
| `console-capture` | native-upgrade-verified | [console-capture.content.ts](../apps/extension/entrypoints/console-capture.content.ts)、[page-console-capture.ts](../apps/extension/src/content/page-console-capture.ts) | 完整行为/恢复/适用视觉 |
| `builtin-tools` | unreviewed | [agent-config-tools.ts](../apps/extension/src/features/agent/agent-config-tools.ts)、[agent-status-tools.ts](../apps/extension/src/features/agent/agent-status-tools.ts) | 完整行为/恢复/适用视觉 |
| `verification-tools` | unreviewed | [research-verification.ts](../apps/extension/src/features/agent/research-verification.ts)、[file-tools.ts](../apps/extension/src/features/agent/file-tools.ts) | 完整行为/恢复/适用视觉 |
| `result-timeout` | unreviewed | [dispatcher.ts](../apps/extension/src/features/tools/dispatcher.ts)、[registry.ts](../apps/extension/src/features/tools/registry.ts) | 完整行为/恢复/适用视觉 |
| `tool-execution-boundary` | unreviewed | [registry.ts](../apps/extension/src/features/tools/registry.ts)、[dispatcher.ts](../apps/extension/src/features/tools/dispatcher.ts) | 完整行为/恢复/适用视觉 |
| `server-tools` | mapped | [server-tools.ts](../apps/extension/src/features/agent/server-tools.ts)、[config.ts](../apps/extension/src/features/server/config.ts) | 完整行为/恢复/适用视觉 |
| `tool-registry` | unreviewed | [tools.ts](../apps/extension/src/features/agent/tools.ts)、[drive-adapter.ts](../apps/extension/src/features/agent/drive-adapter.ts) | 完整行为/恢复/适用视觉 |
| `screenshot-engine` | unreviewed | [screenshot-limits.ts](../apps/extension/src/features/agent/screenshot-limits.ts)、[page-tools.ts](../apps/extension/src/features/agent/page-tools.ts) | 完整行为/恢复/适用视觉 |
| `screenshot-recognition` | mapped | [PageAgentApp.tsx](../apps/extension/src/app/PageAgentApp.tsx)、[source.ts](../apps/extension/src/features/capture/source.ts) | 完整行为/恢复/适用视觉 |
| `attachments` | unreviewed | [PageAgentApp.tsx](../apps/extension/src/app/PageAgentApp.tsx)、[file-system.ts](../apps/extension/src/features/agent/file-system.ts) | 完整行为/恢复/适用视觉 |
| `iframe-renderer` | unreviewed | [preview.tsx](../apps/extension/src/features/artifacts/preview.tsx)、[ArtifactView.tsx](../apps/extension/src/features/artifacts/ArtifactView.tsx) | 完整行为/恢复/适用视觉 |
| `custom-tools` | mapped | [runtime-customization.ts](../apps/extension/src/features/agent/runtime-customization.ts)、[privileged-custom-tool-fetch.ts](../apps/extension/src/features/agent/privileged-custom-tool-fetch.ts) | 完整行为/恢复/适用视觉 |
| `network-layer` | unreviewed | [openai-compatible.ts](../packages/agent-core/src/providers/openai-compatible.ts)、[anthropic.ts](../packages/agent-core/src/providers/anthropic.ts) | 完整行为/恢复/适用视觉 |
| `annotations` | mapped | [annotation-renderer.ts](../apps/extension/src/features/research/annotation-renderer.ts)、[annotation-v3.ts](../apps/extension/src/features/research/annotation-v3.ts) | 完整行为/恢复/适用视觉 |
| `conversation-anchors` | unreviewed | [research-anchors.ts](../apps/extension/src/features/research/research-anchors.ts)、[anchor-deletion.ts](../apps/extension/src/features/research/anchor-deletion.ts) | 完整行为/恢复/适用视觉 |
| `selection-toolbar` | mapped | [selection-toolbar.tsx](../apps/extension/src/features/research/selection-toolbar.tsx)、[selection-operation-marker.ts](../apps/extension/src/features/research/selection-operation-marker.ts) | 完整行为/恢复/适用视觉 |
| `mouse-activity` | oracle-verified | [mouse-activity.ts](../apps/extension/src/content/mouse-activity.ts)、[executor.ts](../apps/extension/src/content/executor.ts) | 完整行为/恢复/适用视觉 |
| `annotation-toolbar` | unreviewed | [research-anchor-icons.tsx](../apps/extension/src/features/research/research-anchor-icons.tsx)、[PageAgentApp.tsx](../apps/extension/src/app/PageAgentApp.tsx) | 完整行为/恢复/适用视觉 |
| `translation` | unreviewed | [translation.ts](../apps/extension/src/features/research/translation.ts)、[inline-agent.tsx](../apps/extension/src/features/research/inline-agent.tsx) | 完整行为/恢复/适用视觉 |
| `inline-agent` | unreviewed | [inline-agent.tsx](../apps/extension/src/features/research/inline-agent.tsx)、[research-anchors.ts](../apps/extension/src/features/research/research-anchors.ts) | 完整行为/恢复/适用视觉 |
| `llm-client` | unreviewed | [openai-compatible.ts](../packages/agent-core/src/providers/openai-compatible.ts)、[anthropic.ts](../packages/agent-core/src/providers/anthropic.ts) | 完整行为/恢复/适用视觉 |
| `agent-subagents` | unreviewed | [sub-agents.ts](../packages/agent-core/src/agent/sub-agents.ts)、[sub-agent.ts](../apps/extension/src/features/agent/sub-agent.ts) | 完整行为/恢复/适用视觉 |
| `usage` | mapped | [workflow.ts](../apps/extension/src/features/agent/workflow.ts)、[usage-counters.ts](../apps/extension/src/features/agent/usage-counters.ts) | 完整行为/恢复/适用视觉 |
| `auto-steering` | unreviewed | [auto-steering-context.ts](../apps/extension/src/features/agent/auto-steering-context.ts)、[workflow.ts](../apps/extension/src/features/agent/workflow.ts) | 完整行为/恢复/适用视觉 |
| `reasoning-bank` | unreviewed | [failure-reflection.ts](../apps/extension/src/features/agent/failure-reflection.ts)、[memory.ts](../apps/extension/src/features/research/memory.ts) | 完整行为/恢复/适用视觉 |
| `markdown` | mapped | [SafeMarkdown.tsx](../apps/extension/src/features/chat/SafeMarkdown.tsx)、[MessageList.tsx](../apps/extension/src/features/chat/MessageList.tsx) | 完整行为/恢复/适用视觉 |
| `ui-css` | unreviewed | [tokens.css](../apps/extension/src/styles/tokens.css)、[mount-page-shell.tsx](../apps/extension/src/content/mount-page-shell.tsx) | 完整行为/恢复/适用视觉 |
| `floating-layout` | mapped | [panel-geometry.ts](../apps/extension/src/features/chat/panel-geometry.ts)、[PageAgentApp.tsx](../apps/extension/src/app/PageAgentApp.tsx) | 完整行为/恢复/适用视觉 |
| `host-accommodation` | unreviewed | [mount-page-shell.tsx](../apps/extension/src/content/mount-page-shell.tsx)、[page-content.ts](../apps/extension/src/content/page-content.ts) | 完整行为/恢复/适用视觉 |
| `conversation-list` | unreviewed | [ConversationMenu.tsx](../apps/extension/src/features/chat/ConversationMenu.tsx)、[history-display.ts](../apps/extension/src/features/chat/history-display.ts) | 完整行为/恢复/适用视觉 |
| `message-render` | unreviewed | [MessageList.tsx](../apps/extension/src/features/chat/MessageList.tsx)、[Trace.tsx](../apps/extension/src/features/chat/Trace.tsx) | 完整行为/恢复/适用视觉 |
| `stream-render` | unreviewed | [MessageList.tsx](../apps/extension/src/features/chat/MessageList.tsx)、[Trace.tsx](../apps/extension/src/features/chat/Trace.tsx) | 完整行为/恢复/适用视觉 |
| `tool-render` | unreviewed | [MessageList.tsx](../apps/extension/src/features/chat/MessageList.tsx)、[Trace.tsx](../apps/extension/src/features/chat/Trace.tsx) | 完整行为/恢复/适用视觉 |
| `attachment-tray` | unreviewed | [AttachmentTray.tsx](../apps/extension/src/features/chat/AttachmentTray.tsx)、[AttachmentDropZone.tsx](../apps/extension/src/features/chat/AttachmentDropZone.tsx) | 完整行为/恢复/适用视觉 |
| `settings-ui` | unreviewed | [SettingsShell.tsx](../apps/extension/src/features/settings/SettingsShell.tsx)、[SettingsView.tsx](../apps/extension/src/features/settings/SettingsView.tsx) | 完整行为/恢复/适用视觉 |
| `conversation-operations` | unreviewed | [Composer.tsx](../apps/extension/src/features/chat/Composer.tsx)、[MessageQueue.tsx](../apps/extension/src/features/chat/MessageQueue.tsx) | 完整行为/恢复/适用视觉 |
| `custom-tool-modal` | unreviewed | [ExtensionsView.tsx](../apps/extension/src/features/settings/ExtensionsView.tsx)、[PageExtensionsView.tsx](../apps/extension/src/features/settings/PageExtensionsView.tsx) | 完整行为/恢复/适用视觉 |
| `mount-chat` | unreviewed | [index.ts](../apps/extension/entrypoints/content.content/index.ts)、[frame.content.ts](../apps/extension/entrypoints/frame.content.ts) | 完整行为/恢复/适用视觉 |
| `lifecycle-hooks` | unreviewed | [lifecycle-hooks-schema.ts](../apps/extension/src/features/agent/lifecycle-hooks-schema.ts)、[lifecycle-hooks.ts](../apps/extension/src/features/agent/lifecycle-hooks.ts) | 完整行为/恢复/适用视觉 |
| `startup` | mapped | [index.ts](../apps/extension/entrypoints/content.content/index.ts)、[background.ts](../apps/extension/entrypoints/background.ts) | 完整行为/恢复/适用视觉 |
