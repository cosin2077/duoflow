# 当前架构

2026-12-27 按当前主干核对。安全与权限边界见 [security](security.md)，常见使用场景见 [usecases](usecases.md)。

## 工作区与职责

| 目录 | 职责 / 入口 |
| --- | --- |
| `apps/extension` | WXT + React + TypeScript；[background](../apps/extension/entrypoints/background.ts) 装配后台能力 |
| `packages/agent-core` | Provider 流协议、模型轮次、上下文投影、子任务与恢复分类 |
| `packages/memory-core` | 本地记忆索引、BM25 + RRF 召回、冲突消解与语义整理核心 |
| `packages/contracts` | Zod 合同、ID、消息、工具、Run、设置、远控 WS 帧与持久记录 |
| `packages/brand` | 统一产品品牌名称、描述与文案组合常量 |
| `packages/i18n` | 中英文文案目录与本地化格式化辅助 |
| `apps/server` | Fastify + ws 服务与 `duoflow-mcp` stdio MCP Server；[main](../apps/server/src/main.ts) → [buildApp](../apps/server/src/app.ts) |
| `apps/companion` | Node Native Messaging；[index](../apps/companion/src/index.ts) → framed session → router |
| `apps/website` | 独立官网 Web App（中英文首页、交互演示与安装页） |
| `scripts` | 仓库安全审计、品牌校验、发布打包、安装器与评测夹具 |

模型循环由 **扩展 Service Worker 中的 AgentWorkflow** 启动。原生 **Side Panel** 是唯一主对话与控制表面（含对话、摘录、任务、设置、页面源码与宽屏只读标签页视图），网页内的极简浮层 [PageOverlayApp](../apps/extension/src/app/PageOverlayApp.tsx) 仅承接状态浮标 FAB、划词工具栏、翻译/解释卡片、高亮批注、按住解释、框选截图与操作指针，不各自维护模型循环或聊天面板。

```mermaid
flowchart TD
  UI[Side Panel 主界面 / Options / 极简 PageOverlayApp] --> RPC[消息路由与来源校验]
  RPC --> WF[后台 AgentWorkflow]
  WF --> CORE[Agent Core / Provider]
  WF <--> DB[IndexedDB / Supervisor / 租约]
  WF --> TOOLS[Registry / Dispatcher / Grant]
  TOOLS --> DOM[Content executor / Document binding]
  TOOLS --> CDP[Chrome debugger / tabs / downloads]
  TOOLS --> US[授权的 userScripts]
  TOOLS --> EXT[可选 Server / Companion]
  DB --> UI
```

## 启动与恢复

- 顶层 [content entrypoint](../apps/extension/entrypoints/content.content/index.ts) 在 `document_start` 注入 Shadow DOM 极简页内浮层 [PageOverlayApp](../apps/extension/src/app/PageOverlayApp.tsx)；[frame entrypoint](../apps/extension/entrypoints/frame.content.ts) 为子 frame 安装 executor。站点删除 host 时重挂原 UI。
- Background 装配 Workflow、Supervisor、工具、Memory、Vision Stream、Archive、CDP、远控、调度与通知；模型与网络凭据留在可信扩展侧。
- [DocumentRegistry](../apps/extension/src/features/supervisor/document-registry.ts) 和导航模块绑定 Tab/Frame/Document，阻止旧文档回执提交到新页面。同时 `AgentRun.contextScope` 支持 `"page" | "unbound"`：在受限页（`chrome://`、扩展商店、PDF、扩展页）或用户关闭「附带当前页」时可作为无绑定纯对话运行，并在会话内自由切回普通网页执行。
- Run、ToolCall、事件、队列与会话租约持久化；Worker 可回收，恢复依据持久状态重新决定重试、对账或不确定状态。Side Panel 按窗口在 `chrome.storage.session` 持久化当前活动会话，切 Tab 或受限页均不丢失主上下文。
- `resumeInterruptedRuns` 默认 `false`。自动恢复、文档导航恢复和用户显式恢复是不同入口；用户停止持久冻结会话。`uncertain` 不允许直接 resume。
- [RuntimeStartupGate](../apps/extension/src/features/runtime/runtime-startup.ts) 先清理过期页面 owner，再启动 alarm scheduler；启动失败安排重试。
- 浏览器彻底退出后无后台持续计算承诺。持久记录不是常驻进程。

会话交互由 [UserInputService](../apps/extension/src/features/agent/user-input.ts) 及 [UserInputCard](../apps/extension/src/features/chat/UserInputCard.tsx) 共用有类型的 notice 消息，不增加独立会话存储。创建后 Core 结束本轮、拒绝同批次后续工具，Workflow 释放运行租约。提交事务接纳同 taskCycleId 答案和唯一新 Run；已接纳但未启动的 created Run 可重试启动，Worker 中断则按确切 physical call 只读对账或在原用户上下文与租约下创建。终态沿既有钩子结束录制和观察 owner；取消/停止/新任务/分叉/备份恢复不继承旧交互权力。密码等受保护字段由 Side Panel 私有封闭控件直接通过 [protected-fill](../apps/extension/src/platform/protected-fill.ts) 经 `chrome.tabs.sendMessage(..., { frameId, documentId })` 注入目标文档填表并立即擦除明文，同时支持跳转目标页填写，原值全程不经 Service Worker、IndexedDB 或 LLM 上下文。

## 工具与执行世界

[tools.ts](../apps/extension/src/features/agent/tools.ts) 注册内置能力；运行时再按配置纳入自定义工具、Skill、页面工具、Server 与 Companion。名称冲突、可用性、风险与执行策略由扩展裁决。

[Dispatcher](../apps/extension/src/features/tools/dispatcher.ts) 在执行前校验定义摘要、权限、模式和精确授权，统一超时/中止；外部内容经 [tool-output](../packages/agent-core/src/agent/tool-output.ts) 转为不可信输入。`read_only`、`guarded`、`autonomous` 和显式 full-access 有不同策略，不能描述为所有写入都会弹窗。

| 执行位置 | 用途 | 边界 |
| --- | --- | --- |
| ISOLATED content script | DOM、选区、快照、研究标记、文档身份 | 页面内容不可信；敏感字段脱敏 |
| MAIN world | 页面 JS、页面桥、网络观察、自定义 Hook | 与网站共享环境，不作为特权可信入口 |
| USER_SCRIPT | 用户代码、授权网络、Hook broker | 独立 world 与执行 grant；受 Chrome 用户脚本开关控制 |
| CDP | 浏览器可信输入、截图、日志、资源/source map | attach 租约、frame/target 绑定、敏感目标和资源限额 |
| Offscreen | 剪贴板、Blob URL 下载 | 共享 coordinator 与持久租约，避免互相关闭宿主 |

Lifecycle Hooks 已有 MAIN/USER_SCRIPT、状态、独立存储、通知、精确 origin 网络、逐 Hook allowlist 的 tools.call、分块文件、存储 watch。入口是 [lifecycle-hooks](../apps/extension/src/features/agent/lifecycle-hooks.ts)，broker 是 [lifecycle-hook-runtime](../apps/extension/src/features/agent/lifecycle-hook-runtime.ts)。主世界不能通过可伪造的页面消息自动取得这些特权；授权绑定 Hook/revision/execution/Tab/Frame/Document，取消、导航和撤权后失效。

## 数据归属

| 数据 | 位置与主要模块 |
| --- | --- |
| 会话、消息、Run、ToolCall、队列、租约、子 Agent、批注、研究锚点、Artifact | 扩展来源 IndexedDB；[database](../apps/extension/src/platform/storage/database.ts)、repositories |
| Provider/搜索/服务设置与凭据 | 可信 `chrome.storage.local`；[SettingsStore](../apps/extension/src/platform/storage/settings.ts) 控制读写 |
| 临时授权、部分敏感调用数据、自动加密备份口令 | `chrome.storage.session` 或受控内存 |
| 会话文件 | [FileSystemService](../apps/extension/src/features/agent/file-system.ts)：workspace、不可变版本、SHA-256 chunks、fileRef |
| 共享资料与 memo | [SharedStore](../apps/extension/src/features/agent/shared-store.ts)：global/site/task namespace、revision 与事务 |
| Provider/工具执行轨迹 | IndexedDB trace/event/payload；[recorder](../apps/extension/src/features/trajectory/recorder.ts)，独立配额与保留期 |
| Server 数据 | Server 自己的租户目录、Archive/FileWorkspace/Remote repository |
| Companion 文件 | 安装时允许的命名目录；备份根目录独立配置 |

`var_*` 与 Hook conversation state 共用会话状态；设置跨 UI 通过 storage 变更传播。恢复跨 IndexedDB/设置两种存储时先保存 pending snapshot，失败补偿；未确认恢复不能被当作已成功。

## 两种备份协议

| 格式 | 用途 | 加密/互操作 |
| --- | --- | --- |
| Portable Backup schemaVersion 7 | 扩展本地导出、旧 Drive Backup、Companion Backup | PBKDF2 + AES-GCM 口令包 version 1；排除凭据；只读写当前格式 |
| Archive v5 | Extension / Server / Drive 分块归档 | manifest、内容 hash、闭包校验、分页；不是 Portable 密文，不承诺内容对存储端不可见 |
| GitHub Encrypted Config Sync | 跨设备配置同步（私有 Gist 多快照） | 客户端 PBKDF2-SHA-256 + AES-256-GCM 端到端加密，仅申请 `gist` 最小权限 |

实现分别位于 [backup/types](../apps/extension/src/features/backup/types.ts)、[backup/archive](../apps/extension/src/features/backup/archive.ts) 和 [extension-archive](../apps/extension/src/features/backup/extension-archive.ts)。模型设置的业务投影与凭据分离，真实跨客户端双向恢复仍待验收。

## 可选服务

- **Server**：API 根默认 `/duoflow/api`；提供 health/tools、fetch/fs、Archive v5、Remote Control（含 Fast Path 标签页 API 与 `sessionKey` 跨页复用）、内置 Web 管理控制台（设备名录、轨迹与最新 LLM 载荷检视、Console Evals 看板与远端评测调度）、`duoflow-mcp` stdio MCP Server、Edge TTS 以及配置启用的 OAuth/VPS。旧 config/state/conversations 及 Agent Home storage 端点不在当前服务中。
- [后台任务与 A2A](background-agent-a2a.md)复用远控执行和持久化，支持跨页回执、受控新标签页、多轮 `contextId` 与人工审批状态。
- **Remote Control**：优先通过单一 Per-Client WebSocket 复用通道（`/duoflow/api/remote-control/ws`，经 30s 一次性 `ws-ticket` 鉴权）进行全量 `client.hello` 与增量 `endpoint.upsert/remove` 同步、实时任务派发/取消、`task.delta` 与终态 `result` 回传、19 项 `conversations.*` / `tabs.*` 双向 RPC 与按需实时运行遥测（`telemetry.watch` / `telemetry.events`）；同时保留原有 `endpoint/document sequence`、`claim/accept`、`navigate/resume`、`handoff`、`event/cancel` 状态机、同队列队头 FIFO 调度锁、异常断线 90s TTL 恢复、持久 Outbox 与 HTTP `/pull` 自动降级；外部调用方可通过 `/tasks/:taskId/stream`（SSE）实时订阅状态。
- **Admin Console WS**：控制台通过 `/duoflow/api/console/ws`（Cookie/Bearer 鉴权 + CSWSH 同源校验 + 出站背压保护）订阅 `clients`、`tasks`、`task:<taskId>`、`trajectories`、`evals`、`eval:<jobId>`、`live-runs`、`live-run:<runId>` 主题，接收实时事件、按需触发扩展遥测并在超时/失联后支持恢复衔接。两套 WS 线协议详见 [WebSocket 双工协议与架构](remote-control-ws-architecture.md)。
- **Vision Stream / Gemini Live**：基于 4-Port 视觉流适配器（`@opendive/stream`）接入实时画面流与 Google Gemini Live 原生双工语音/看屏模式，支持普通对话与 Live 模式的上下文交接及 fail-closed 敏感像素遮罩（详见 [视觉流与混合感知 RFC](architecture/opendive-visual-stream-rfc.md)）。
- **Companion**：Zod Native 协议、命名文件根、公网 HTTP、macOS 系统 TTS、加密备份、非 shell 动态工具。浏览器内任务不依赖它启动。

## 0.98—0.101 架构演进

- **阅读序 DOM 快照、KV Cache 前缀稳定化与基准体系（0.98—0.101.11）**：`page_snapshot` 升级为阅读序结构化大纲与增量 `*` diff；引入三层 Prompt 投影（稳定前缀 + 追加历史 + 瞬态运行尾）、滞回图像裁剪与共享前缀压缩，将公开基准 KV Cache 命中率提升至 `92.35% / 93.27%`（未命中输入 token 下降 `27%–30%`），并配套 Tier 1–4 评测金字塔（见 [公开基准评测报告](evals/reports/public-benchmarks-0.101.11.md)）。
- **实时视觉流与 Gemini Live 双工通道（0.99.5—0.101.14）**：通过独立的 4-Port 视觉流核心 `@opendive/stream` 接入 `hybrid` / `live` 视觉流与 Google Gemini Live WebSocket 双工语音/看屏模式，内置 offscreen 帧差、fail-closed 敏感输入像素遮罩与普通/Live 上下文交接。
- **本地语义记忆与多源搜索路由（0.101.5—0.101.20）**：抽离独立包 `packages/memory-core` 负责本地记忆检索（BM25 + RRF 融合、冲突消解与程序化经验召回）；联网搜索支持多服务主备路由、按需跨服务回退与会话级健康冷却。
- **Server 管理控制台、Console Evals 与 Fast Path 远控（0.101.10—0.101.21 / server 0.29—0.30）**：内置 Web 管理控制台（轨迹时间线与最新 LLM 请求载荷检视、多设备持久名录、设备权限策略与父子执行链、Console Evals 可视化与 SSE 评测派发），补齐无标签页直连对话、多轮 A2A `contextId`、Fast Path 标签页 API / MCP 工具及 `sessionKey` 跨页复用。

## 0.89—0.97 架构演进

- **单主界面收敛（0.89.0）**：完整对话、历史、任务、设置、摘录库与受保护填写统一收敛至原生 **Side Panel**，彻底移除早期 `PageAgentApp`、`MiniHud`、`InlineAgentCard` 与 `EditorHandoff`；网页内仅保留极简 [PageOverlayApp](../apps/extension/src/app/PageOverlayApp.tsx)（状态浮标 FAB、划词工具栏、翻译/解释卡片、高亮批注、按住解释、框选截图与操作指针）。
- **纯对话模式与会话体验（0.88.20—0.89.2）**：支持无文档绑定的 `contextScope: "unbound"` 纯对话并在同一会话内自由切回网页执行；Side Panel 按窗口在 `chrome.storage.session` 持久化活动会话；最后选择的权限保存为新会话默认并在 Run 启动时冻结；历史列表按天分组并提供 sticky 日期带。
- **Remote Control WebSocket 化（0.90.0）**：扩展后台通过 `RemoteControlWsClient` 与 `apps/server` 建立单一复用 WebSocket 连接（`ws-ticket` 一次性票据鉴权 + 25s 心跳 + 异常断线 90s TTL 恢复 + HTTP `/pull` 降级），支持任务终态 `result` 自动回传、SSE `/tasks/:taskId/stream` 实时流及 `/clients/:clientId/conversations` 按需会话 RPC。
- **UI/UX 工程统一与大文件模块化拆分（0.97.99—0.97.107）**：建立 `platform/ui` 共享基础原语与统一表面引导；将设置页收敛为声明式 [settings-registry.ts](../apps/extension/src/features/settings/settings-registry.ts) + [use-settings-controller.ts](../apps/extension/src/features/settings/use-settings-controller.ts) + 侧栏快捷配置 [SidePanelQuickSettings.tsx](../apps/extension/src/features/settings/SidePanelQuickSettings.tsx) 并清理不可达分支；将任务视图独立至 [RunsView.tsx](../apps/extension/src/features/runs/RunsView.tsx)；将 [PageOverlayApp.tsx](../apps/extension/src/app/PageOverlayApp.tsx) 拆分为 `app/overlay/` 下 6 个低耦合 Hook/Helper 模块，并对 `SidePanelChat`、`MessageList`、`ChatShell`、`ConversationMenu` 完成职责拆分。

## 当前工程边界

源码按模块组织，原 5,900+ 行的 `PageAgentApp.tsx` 已拆分为精简的 [PageOverlayApp.tsx](../apps/extension/src/app/PageOverlayApp.tsx) + `app/overlay/`，设置与对话核心容器（`SettingsView`、`SidePanelApp`、`SidePanelChat`、`MessageList`、`ChatShell`、`ConversationMenu`）已完成阶段性解耦；但 `background.ts` 与 `workflow.ts` 仍各有数千行，不能写成“入口只含薄装配”，后续拆分优先保留现有合同。

Rich text 使用 `react-markdown` + `remark-gfm`，包含安全表格容器及链接/图片 URL 守卫；未接入 `rehype-raw`/`rehype-sanitize`，原始 HTML 不作为可执行标记渲染。演示步骤录制和录制v3已实现；TaskOutcome按用户声明条件独立读取证据，历史结果进入ZIP/分析/回放，Skill加载版本与核验Run关联。rrweb/视频及通用外部写入对账仍属后续增强。
