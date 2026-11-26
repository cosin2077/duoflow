# DuoFlow 插件化 Agent Harness 架构演进 RFC

> **状态**：Draft（契约锁定版，待评审后按 Milestone 1–5 渐进落地）  
> **基准版本**：`@duoflow/extension` `0.95.61`（Chrome MV3, `minimum_chrome_version: "138"`）  
> **底层插件内核**：直接采用 **Cordis (`@cordisjs/core`)**，架构模式借鉴 `deepseek-ai/deepseek-harness`（`dsh`）并面向 Chrome MV3 三端拓扑深度适配  
> **配套参考**：[当前架构](../architecture.md)、[安全与权限边界](../security.md)、[验收与 Agent Eval](../agent-evaluation.md)、[UI/UX 规范](../design/README.md)

---

## 目录

1. [背景、量化现状与目标 / 非目标](#1-背景量化现状与目标--非目标)
2. [核心架构原则与 Chrome MV3 适配约束](#2-核心架构原则与-chrome-mv3-适配约束)
3. [内核与核心服务契约（`@duoflow/kernel` + Cordis）](#3-内核与核心服务契约duoflowkernel--cordis)
4. [统一插件模型、三轨交付与既有定制系统收敛](#4-统一插件模型三轨交付与既有定制系统收敛)
5. [Run ↔ Tab 所有权与隔离契约（根治跨 Tab `navigate` 串扰）](#5-run--tab-所有权与隔离契约根治跨-tab-navigate-串扰)
6. [Content Script 瘦身与按需激活（`2.0 MB → < 150 KB`）](#6-content-script-瘦身与按需激活20-mb---150-kb)
7. [现有代码逐模块改动点清单（Migration Map）](#7-现有代码逐模块改动点清单migration-map)
8. [分阶段落地路线（Milestone 1–5）与回滚边界](#8-分阶段落地路线milestone-15与回滚边界)
9. [全链路验收测试与自动化门禁矩阵](#9-全链路验收测试与自动化门禁矩阵)
10. [开放问题与风险对策](#10-开放问题与风险对策)

---

## 1. 背景、量化现状与目标 / 非目标

### 1.1 为什么现在必须做架构级演进

DuoFlow 已从早期油猴原型演进为全功能 Chrome MV3 原生浏览器 Agent，当前主干（`0.95.61`）非测试源码规模已达 **250,807 LOC**，涵盖 `apps/extension/src/features/` 下 **30 个特性目录**、**92 个 `defineTool(` 内置工具**、**46 张 Dexie IndexedDB 数据表** 以及 **108 个 Playwright E2E 规格**。

在功能快速堆叠的同时，单体装配架构已触及明显的工程与运行期瓶颈（以下数据均按 `0.95.61` 实测核对）：

| 维度 | 量化现状 | 核心痛点 |
|---|---|---|
| **God Files** | `workflow.ts`（7,550 行）、`background.ts`（4,895 行）、`SidePanelChat.tsx`（2,756 行）、`file-system.ts`（2,333 行）、`annotation-renderer.ts`（2,219 行）、`SettingsView.tsx`（2,166 行）、`executor.ts`（2,150 行）；CSS 侧 `tokens.css`（8,389 行）、`surfaces.css`（7,834 行） | 新增一个业务功能必须修改 5–8 个核心文件；`background.ts` 靠约 15 个延迟赋值 `let` 变量硬拆循环依赖；`AgentWorkflow` 混杂 11 个不相关职责簇。 |
| **构建产物与页内开销** | MV3 输出总计 **8.8 MB**；其中 `background.js` **2,375 KB**、`content-scripts/content.js` **2,020 KB**、`content-scripts/frame.js` **1,010 KB**、`page-tools.js` **190 KB** | 每个 `<all_urls>` 顶层页面在 `document_start` 同步解析 **2.0 MB** JS（内含 379 KB 全量 CSS 字符串、完整 Dexie 46 表、完整 `acorn`、全量 i18n 词典与 React）；**每个 `<iframe>`** 也同步解析 **1.0 MB** JS（竟因静态导入链路把 `react-dom/server` + `react-markdown` + `unified` + `acorn` 打包进所有子 frame）。 |
| **定制体系碎片化** | 存在 **6 套并行的脚本/工具/页面定制机制**（`manage_tools`、`skills` 表、`manage_scripts`/`call_script`、`lifecycle-hooks.v1`、`window.duoflowAgent`/`site-tool-registration`、`page_source_overlay_apply`）及 **3 套锚定覆盖层** | 存储分裂在 `chrome.storage.local` 多个 key 与 Dexie `skills`/`globalState`/`runtimePlugins`/`pageSourceOverlays` 中；DOM 生命周期观察器在 `content/runtime.ts` 中被重复实例化两遍；安全模型与审批契约彼此割裂。 |
| **跨 Tab 隔离与并发缺陷** | Side Panel 切 Tab 继续会话、`agent.restart`、`navigate` 工具、`rebindActiveDocument`、iframe 注册及内存态 `this.active` 占用检查存在 **5 类交叉漏点**（见第 5 节） | 在 `x.com` 运行任务 A、在 `b.com` 运行任务 B 期间切换标签页，任务 B 触发 `navigate` 可直接劫持用户正在浏览的 `x.com` 标签页。 |
| **UI 耦合与硬编码** | `SettingsView.tsx` 无条件挂载 17+ 分区并用 DOM `querySelectorAll("[data-settings-section]")` 隐藏；`slash-commands.ts` 硬编码 13 个命令；`PageOverlayApp.tsx` 硬编码 10 个页内浮层/监听 | 无法按功能开关真正卸载后台服务与 UI 入口，也无法让外部或内置能力以统一插件方式注册设置页、消息卡片、斜杠命令与浮层。 |

### 1.2 演进目标（Goals）

1. **微内核 + 全内置插件化（Dogfooding）**：引入 **Cordis (`@cordisjs/core`)** 作为统一扩展内核，将 30 个内置功能拆解为**依赖注入、可独立开关、零残留释放（`ctx.effect`）**的标准内置插件；核心只保留最小生命周期与原语服务。
2. **Scope 树与严格 Run ↔ Tab 隔离**：引入 `dsh-scope` 模式（`ScopeKey` + `ScopedLayers` + `scopeTarget`）并结合 Chrome `TabLease` / `TabHandle` 强契约，**在 Milestone 1 即彻底根治跨 Tab `navigate` 串扰与文档重绑缺陷**。
3. **契约化能力边界（Capability Seams）**：严格分离「核心抽象接口」「服务提供者（Provider）」「策略/治理消费者（Policy/Consumer）」，让工具审批、权限降级、隐私脱敏、KV-Cache 稳定 Prompt 组装、事件持久化投影全部通过标准中间件/钩子组合，而非硬编码在 `dispatcher.ts` 与 `workflow.ts` 中。
4. **Content Script 极致瘦身**：将 `content.js` 从 **2,020 KB 降至 `< 150 KB`**、`frame.js` 从 **1,010 KB 降至 `< 120 KB`**，通过 `activationEvents` + 动态分包 + `chrome.scripting` / `userScripts` 按需激活，显著降低常规浏览网页的 CPU 与内存占用。
5. **统一插件体系与三轨交付**：将既有 6 套定制能力收敛为统一 `DuoFlowPlugin` 模型（声明式 L1 / MCP·Server·Companion L2 / `userScripts`·MV3 `sandbox` L3），兼顾 Chrome Web Store 合规性与用户极客定制能力。
6. **渐进迁移与零回归**：全过程保持现有用户数据（Dexie 46 表 + `chrome.storage.local` + Portable Backup v7 / Archive v5）无缝兼容，每个 Milestone 独立可交付、可回滚、有强制自动化门禁。

### 1.3 明确非目标（Non-Goals）

- **不复刻 Node.js 进程模型**：Chrome MV3 Service Worker 无法 `fork()` 子进程或随意动态加载远端 JS 模块；不引入 `worker_threads` / `node:*` 依赖，不模仿 `dsh` 的 `cordis-host-runner` 子进程宿主。
- **不违反 Chrome Web Store 远端代码政策**：不提供从公网拉取并直接执行未审核 JS 的「云端代码商店」。第三方扩展严格走声明式 L1、远端/本地进程协议 L2（MCP / Companion / Server）、或用户本地显式导入且受权限闸门控制的 L3（`chrome.userScripts` / MV3 `sandbox`）。
- **不在本轮重构中重写 `packages/agent-core` Provider 协议或更换 React / Dexie / WXT 技术栈**：聚焦内核、边界、插件契约与解耦拆分，复用已验证的 `packages/agent-core`、`@duoflow/contracts` 与 Dexie 引擎。
- **不破坏现有单一 Side Panel 主界面定位**：继续坚持 0.89 确立的「原生 Side Panel 为唯一主对话表面，`PageOverlayApp` 仅保留极简页内交互」原则。

---

## 2. 核心架构原则与 Chrome MV3 适配约束

### 2.1 为什么直接选用 Cordis（`@cordisjs/core`）

通过对 `deepseek-ai/deepseek-harness` 内置 `vendor/cordis` 与 `vendor/cosmokit` 源码的逐行核验，确认 Cordis 天然适合 Chrome MV3 扩展环境：

1. **零 Node.js 运行期依赖**：`@cordisjs/core` 与 `cosmokit` 运行时代码包含 **0 个 `node:*` 导入**，不依赖 `process`、`fs`、`path` 或 Node `Buffer`（`cosmokit` 的 `Binary` 自动回退至浏览器原生 `Uint8Array` + `btoa`/`atob`）。仅依赖 `@standard-schema/spec`（纯类型）与 `cosmokit`，使用纯 ES2021 特性（`Proxy`、`Symbol`、`WeakRef`、`AggregateError`），在 MV3 Service Worker、Side Panel、Options、Offscreen 与 Content Script 中均 100% 原生运行。
2. **已验证的工程原语**：
   - `ctx.provide(name, value)` / `ctx.service(name, ServiceClass)`：强类型服务注册与全局可观测就绪事件。
   - `static inject = ['tools', 'sessions']`：基于 Proxy 的严格依赖注入强制校验（未声明依赖不可访问，避免隐式全局耦合）；当上游服务重启或卸载时自动级联停用/重启下游插件。
   - `ctx.effect(callback)`：LIFO（后进先出）资源回收机制，返回 disposer 函数即可保证插件禁用、热重载或 Run/Tab 结束时，所有 `chrome.*` 监听器、事件订阅、UI Slot、工具注册、定时任务与租约 **零残留清理**。
   - `ctx.on` / `ctx.parallel` / `ctx.serial` / `ctx.bail` / `ctx.waterfall`：覆盖通知广播、短路拦截、数据流管道四类组合语义。
   - 原生支持 **Standard Schema V1**（与项目已采用的 `zod@4.6.6` 无缝对接）做插件配置校验。
3. **体积极小**：核心运行时压缩后仅 ~15 KB，对 Service Worker 冷启动（`< 50 ms` 目标）几乎零负担。

> **选型落地说明**：优先通过 npm 依赖引入 `@cordisjs/core`（锁定精确版本，并由 `pnpm build` + Vitest 验证零 Node polyfill 注入）；若上游发布版与 Zod v4 或 ESM tree-shaking 存在细微兼容差异，可通过薄适配层 `packages/kernel` 封装导出，业务插件仅从 `@duoflow/kernel` 导入类型与原语，确保内核可维护性。

### 2.2 借鉴 `dsh` 的五大核心模式与 MV3 差异对照

| 架构维度 | `deepseek-harness` (`dsh`) 实现 | DuoFlow Chrome MV3 适配方案 |
|---|---|---|
| **拓扑与进程模型** | Node 进程 + `cordis-host-runner` 隔离进程加载外部插件 | **三端拓扑（3-Face Topology）**：① **Background SW（权威大脑）**：唯一 Cordis 主核、工具/会话/权限/调度真相源；② **Extension UI（Side Panel / Options）**：轻 UI Cordis 实例，只消费持久化投影与注册 `SlotMap`；③ **Content / Frame（瘦身执行手）**：极薄引导壳，按 `activationEvents` 懒加载模块。三端通过类型化 `chrome.runtime` RPC / Port 同步，绝不在页面侧持有凭据或运行模型循环。 |
| **作用域隔离** | `dsh-scope`（`ScopeKey` + `ScopedLayers` + `scopeTarget`） | **原样引入并扩展浏览器轴**：作用域树扩展为 `root → workspace/profile → conversation → run` 与 `root → window → tab → document`，同时引入 **`TabLease`** 将 Run 与具体 `tabId + chromeDocumentId + origin` 强绑定；事件向上冒泡、工具/Prompt 注册向下继承且就近遮蔽。 |
| **常驻 vs 瞬态** | 长生命周期 Node 进程，内存常驻 | **MV3 SW 随时休眠（30s 空闲回收）**：① 所有顶层 `chrome.*` 监听器必须在 SW 顶层同步帧注册到 `ChromeEventHub` 路由器，再分发至已加载插件；② 插件注册表与热启动清单（Boot Manifest）持久化，SW 冷启动仅同步激活 `onStartup` 核心插件（目标 `< 50 ms`），其余按 `activationEvents` 懒激活；③ 所有 Run、租约、审批与队列状态以 Dexie / `chrome.storage.session` 为真相源。 |
| **Capability Seam（能力接缝）** | 接口 / Provider / 治理消费者三角色分离 | 工具执行、存储、Browser/CDP、网络、AI Provider、Overlay 全部通过 `ctx.*` 服务契约暴露；权限检查、审批弹窗、脱敏、审计日志、速率限制作为独立治理插件挂载在 `waterfall` / `bail` 钩子上。 |
| **用户代码沙箱** | 独立子进程 + 文件系统 | **四层隔离执行世界**：L1 声明式规则（无代码） / L2 MCP·Companion·Server（进程外） / L3 `chrome.userScripts`（独立 `USER_SCRIPT` world + 能力令牌 broker）与 MV3 `sandbox` iframe（纯计算沙箱，无 Chrome API 与主机 origin 权限）。 |

### 2.3 五条不可违背的架构铁律

1. **单向依赖规则**：`packages/contracts` → `packages/kernel`（Cordis + Scope + 服务接口）→ 内置/扩展插件（`plugins/*`）→ 入口装配壳（`entrypoints/{background,sidepanel,options,content,frame}`）。**插件之间禁止直接相互 `import` 内部实现**，跨插件协作只能通过 `ctx.<service>` 契约或 `ctx.emit` / `ctx.waterfall` 事件。
2. **零隐式资源泄漏**：任何插件注册的 `chrome.*` 回调、工具、Prompt 段、UI Slot、RPC 路由、定时器、MutationObserver 必须包裹在 `ctx.effect(...)` 中，插件卸载后自动回收。
3. **静态前缀与动态上下文严格分离**：System Prompt 拆分为稳定排序的 `PromptSection`（保障 LLM Provider KV-Cache 命中率）与每轮注入的 `PromptContext`（`<agent_status>`、当前 Tab、页面锚点），严禁把动态时间戳或高频变化状态拼进静态系统前缀。
4. **权威归属在 Background**：任何写操作、导航、脚本注入、凭据访问的最终裁决都在 Background SW 的治理管道中完成，Content Script 与页面 `MAIN` world 永远视为不可信输入源。
5. **契约先行，迁移保真**：在旧模块彻底下线前，新内核通过 Adapter 桥接既有 RPC 协议与 Dexie 表，保证 108 个既有 E2E 测试与用户历史数据零破坏。

---

## 3. 内核与核心服务契约（`@duoflow/kernel` + Cordis）

新增两个 workspace 基础包：
- `packages/kernel`（`@duoflow/kernel`）：封装 `@cordisjs/core`、`Scope` 树、`ScopedLayers`、所有核心服务接口定义（纯类型 + 最小基础类）、以及 `ChromeEventHub` / `PluginManager` 骨架。
- `packages/plugin-sdk`（`@duoflow/plugin-sdk`）：面向内置与外部插件作者暴露稳定 API、Schema 辅助器与测试 harness（`createTestKernel()`）。

### 3.1 作用域与分层注册契约（`ctx.scope`）

直接借鉴 `dsh/packages/core/scope` 的设计，提供统一的层次化上下文隔离：

```ts
// packages/kernel/src/scope.ts
export type ScopeKind =
  | 'root'
  | 'profile'
  | 'conversation'
  | 'run'
  | 'subagent'
  | 'window'
  | 'tab'
  | 'document';

export type ScopeKey = string & { readonly __scopeKey: unique symbol };

export interface ScopeDescriptor {
  readonly key: ScopeKey;
  readonly kind: ScopeKind;
  readonly parent?: ScopeKey;
  readonly meta?: Readonly<Record<string, unknown>>;
}

export interface ScopeRestriction {
  /** 允许白名单（undefined 表示不限制）；多层级叠加时取交集 */
  readonly allow?: ReadonlySet<string>;
  /** 拒绝黑名单；多层级叠加时取并集 */
  readonly deny?: ReadonlySet<string>;
}

export interface ScopeService {
  readonly root: ScopeKey;
  create(kind: ScopeKind, id: string, parent?: ScopeKey, meta?: Record<string, unknown>): ScopeKey;
  getParent(key: ScopeKey): ScopeKey | undefined;
  /** 返回 [key, parent, ..., root] 祖先链 */
  ancestors(key: ScopeKey): readonly ScopeKey[];
  /** 生成带作用域过滤的事件派发目标：事件沿祖先链向上冒泡，同级兄弟 Run/Tab 完全隔离 */
  target(key: ScopeKey): Context;
  dispose(key: ScopeKey): void;
}

/**
 * 分层注册表：注册沿作用域树向下继承、子作用域就近遮蔽、allow/deny 沿链收紧。
 * 用于 ctx.tools、ctx.systemPrompt、ctx.policies、ctx.slashCommands。
 */
export interface ScopedLayers<T> {
  register(scope: ScopeKey, id: string, item: T): () => void;
  restrict(scope: ScopeKey, restriction: ScopeRestriction): () => void;
  resolve(scope: ScopeKey): ReadonlyMap<string, T>;
  resolveOne(scope: ScopeKey, id: string): T | undefined;
}
```

**关键收益**：
- `subagent` 运行在 `parent = runScope` 的子作用域下，只需调用 `tools.restrict(subagentScope, { deny: MANAGEMENT_TOOLS })` 即可声明式封禁管理工具，彻底取代 `dispatcher.ts` 中散落的 `if (context.isSubAgent)` 硬编码。
- 研究模式（`researchMode`）、只读模式（`read_only`）、特定站点扩展工具（绑定在 `documentScope`）全部自然成为 `ScopedLayers` 的一层，导航或 Run 结束时 `scope.dispose(key)` 自动撤销全部注册，零内存泄漏。

### 3.2 Background 顶层事件中心契约（`ctx.chromeEvents`）

为满足 Chrome MV3「顶层事件监听器必须在 Service Worker 评估第一帧同步注册」的硬性要求，内核在 `background.ts` 顶层一次性静态挂接全部 14+ 类 `chrome.*` 监听器到 `ChromeEventHub`，插件通过 `ctx.chromeEvents` 动态订阅并在 `ctx.effect` 中自动退订：

```ts
// packages/kernel/src/chrome-events.ts
export interface ChromeEventHub {
  onTabUpdated(handler: Parameters<typeof chrome.tabs.onUpdated.addListener>[0]): () => void;
  onTabRemoved(handler: Parameters<typeof chrome.tabs.onRemoved.addListener>[0]): () => void;
  onTabActivated(handler: Parameters<typeof chrome.tabs.onActivated.addListener>[0]): () => void;
  onWebNavigationCommitted(handler: Parameters<typeof chrome.webNavigation.onCommitted.addListener>[0]): () => void;
  onAlarm(nameOrPrefix: string, handler: (alarm: chrome.alarms.Alarm) => void | Promise<void>): () => void;
  onStorageChanged(area: 'local' | 'session' | 'sync', keys: readonly string[], handler: (changes: Record<string, chrome.storage.StorageChange>) => void): () => void;
  onCommand(command: string, handler: (tab?: chrome.tabs.Tab) => void | Promise<void>): () => void;
  onContextMenuClicked(menuIdPrefix: string, handler: (info: chrome.contextMenus.OnClickData, tab?: chrome.tabs.Tab) => void | Promise<void>): () => void;
  onPortConnect(portName: string, handler: (port: chrome.runtime.Port) => void): () => void;
  onRuntimeMessage<TReq = unknown, TRes = unknown>(type: string, handler: (msg: TReq, sender: chrome.runtime.MessageSender) => TRes | Promise<TRes>): () => void;
  /** 当收到某事件但目标插件尚未懒激活时，按 activationEvents 自动拉起插件后再投递 */
  registerActivationTrigger(trigger: ActivationEvent, pluginId: string): () => void;
}
```

### 3.3 会话与投影服务契约（`ctx.sessions`）

借鉴 `dsh/packages/session/session-projection`，将当前混杂在 `workflow.ts`（7,550 行）中的「持久日志写入」「内存热态」「UI 实时流」彻底解耦为三层：

```ts
// packages/kernel/src/sessions.ts
export type SessionRecordKind =
  | 'message'
  | 'run_started'
  | 'run_checkpoint'
  | 'run_completed'
  | 'tool_call'
  | 'approval_requested'
  | 'approval_resolved'
  | 'compaction'
  | 'tab_binding_changed'
  | 'custom';

export interface SessionRecord<TPayload = unknown> {
  readonly id: string;
  readonly conversationId: string;
  readonly runId?: string;
  readonly sequence: number;
  readonly kind: SessionRecordKind;
  readonly createdAt: number;
  readonly payload: TPayload;
}

/** 投影器：将持久 SessionRecord 折叠为特定视图状态（如消息列表、Run 摘要、待审批队列、轨迹指标） */
export interface SessionProjection<TState> {
  readonly id: string;
  initial(): TState;
  reduce(state: TState, record: SessionRecord): TState;
}

export interface SessionService {
  /** 串行化写入持久日志（强制继承 9c7d52c3 的 runSerialized 事务隔离约束，杜绝 Dexie PrematureCommitError） */
  append<T>(conversationId: string, record: Omit<SessionRecord<T>, 'id' | 'sequence' | 'createdAt'>): Promise<SessionRecord<T>>;
  /** 注册投影器（如 chat-messages、active-runs、approval-queue、token-usage） */
  registerProjection<TState>(projection: SessionProjection<TState>): () => void;
  getProjection<TState>(conversationId: string, projectionId: string): Promise<TState>;
  /** 仅通过 Port 推送节流后的增量 delta（不落库、不触发全量 notifyTranscriptUpdated 广播） */
  emitTransient(conversationId: string, runId: string, delta: TransientRunDelta): void;
  /** 独占会话租约（对齐 Dexie conversationLeases，支持 SW 重启恢复） */
  acquireLease(conversationId: string, owner: string, ttlMs: number): Promise<SessionLease>;
}
```

### 3.4 系统提示词组装契约（`ctx.systemPrompt`）

解决 `workflow.ts` `buildRuntimeModelContext` 巨型拼装函数和 `packages/agent-core/src/agent/run-agent.ts` 缺乏结构化 `systemPrompt` 通道的问题，并**显式保护 LLM KV-Cache 前缀稳定性**：

```ts
// packages/kernel/src/system-prompt.ts
export interface PromptSection {
  readonly id: string;
  /** 固定分段顺序，保证前缀确定性：
   *  0-99: 核心身份与安全铁律
   *  100-199: 浏览器与工具使用规范
   *  200-299: 内置/扩展插件静态说明与技能目录摘要
   *  300-399: 用户级静态系统提示词覆盖 & 长期记忆目录
   */
  readonly priority: number;
  /** 静态段必须与单次轮次状态无关，仅在配置/插件变更时失效 */
  readonly cacheTier: 'static' | 'session';
  render(ctx: PromptRenderInput): string | undefined | Promise<string | undefined>;
}

export interface PromptContextContribution {
  readonly id: string;
  readonly priority: number;
  /** 动态每轮上下文（如 <agent_status>、当前绑定 Tab/URL、页面摘录、活跃录制态），注入于尾部 user/system 边界，不污染静态前缀 */
  render(ctx: PromptRenderInput): string | undefined | Promise<string | undefined>;
}

export interface SystemPromptService {
  registerSection(scope: ScopeKey, section: PromptSection): () => void;
  registerContext(scope: ScopeKey, contribution: PromptContextContribution): () => void;
  /** 组装静态前缀 + 会话段 + 动态尾段，并产出 stablePrefixHash 用于 KV-Cache 回归检测 */
  assemble(scope: ScopeKey, input: PromptRenderInput): Promise<{
    staticPrefix: string;
    staticPrefixHash: string;
    sessionSegments: string[];
    dynamicContext: string;
  }>;
}
```

### 3.5 工具注册与治理管道契约（`ctx.tools`）

将当前硬编码在 `features/tools/dispatcher.ts`（832 行）中的 7 类耦合校验（扩展管理校验、`researchMode` 白名单、`record_reflection` 特判、`read_only` 检查、HMAC `GrantService`、5 个管理类审批、`SessionToolCallProtection` 脱敏）全部拆为标准的 `waterfall` / `bail` 治理中间件：

```ts
// packages/kernel/src/tools.ts
export type ToolEffect = 'read' | 'page-write' | 'browser-write' | 'external-write' | 'management';
export type ToolRisk = 'low' | 'medium' | 'high' | 'critical';
export type ToolReplaySafety = 'safe' | 'idempotent' | 'never';

export interface ToolCapabilitySpec {
  readonly name: string;
  readonly description: string;
  readonly parameters: StandardSchemaV1; // Zod v4 原生兼容
  readonly risk: ToolRisk;
  readonly effect: ToolEffect;
  readonly replay: ToolReplaySafety;
  /** 工具是否要求绑定到当前 Run 的 TabHandle（见第 5 节） */
  readonly tabBinding: 'required' | 'optional' | 'none';
  /** 渐进式披露分组：>32 工具时按分组折叠为元工具摘要 */
  readonly group: string;
  readonly surfaces?: readonly ('agent' | 'page-ui' | 'remote')[];
  execute(args: unknown, execCtx: ToolExecutionContext): Promise<ToolExecutionResult>;
}

export interface ToolExecutionContext {
  readonly scope: ScopeKey;
  readonly conversationId: string;
  readonly runId: string;
  readonly toolCallId: string;
  readonly signal: AbortSignal;
  /** 若工具声明 tabBinding !== 'none'，内核在此注入强绑定的只读 TabHandle（不可跨 Tab 漂移） */
  readonly tab?: TabHandle;
  readonly mode: 'read_only' | 'guarded' | 'autonomous' | 'full_access';
  readonly isSubAgent: boolean;
}

/** 治理管道事件（Cordis waterfall / bail） */
export interface ToolEvents {
  /** 执行前校验/拦截：权限检查、TabLease 校验、审批弹窗、参数规范化 */
  'tools/pre-execute'(req: ToolInvocationRequest): Promise<ToolPreExecuteDecision>;
  /** 执行后处理：输出截断（200KB 上限）、不可信内容包裹、敏感凭据脱敏、轨迹记录 */
  'tools/post-execute'(res: ToolInvocationResponse): Promise<ToolInvocationResponse>;
  /** 工具列表暴露给模型前过滤/渐进式披露折叠 */
  'tools/resolve-visible'(input: ToolVisibilityInput): Promise<ToolVisibilityInput>;
}

export interface ToolService {
  readonly layers: ScopedLayers<ToolCapabilitySpec>;
  register(scope: ScopeKey, tool: ToolCapabilitySpec): () => void;
  invoke(request: ToolInvocationRequest): Promise<ToolInvocationResponse>;
}
```

### 3.6 Agent Loop 编排服务契约（`ctx.agentLoop`）

将 `packages/agent-core/src/agent/run-agent.ts` 的 8 个 `AgentCheckpoint` 变体与 `AgentWorkflow` 编排能力接缝化，使队列、自动纠偏（auto-steering）、滚动压缩（compaction）、轨迹录制、标题生成、子 Agent、远控任务全部变为监听 `agent/*` 事件的独立插件：

```ts
// packages/kernel/src/agent-loop.ts
export interface AgentLoopEvents {
  'agent/before-start'(req: StartRunRequest): Promise<StartRunRequest>;
  'agent/before-round'(ctx: AgentRoundContext): Promise<void>;
  'agent/after-tool-round'(ctx: AgentToolRoundResult): Promise<void>;
  'agent/context-overflow'(ctx: ContextOverflowEvent): Promise<{ handled: boolean }>;
  'agent/checkpoint'(checkpoint: AgentCheckpointEvent): Promise<void>;
  'agent/completed'(result: AgentRunTerminalEvent): Promise<void>;
  'agent/aborted'(event: AgentRunAbortEvent): Promise<void>;
}

export interface AgentLoopService {
  startRun(req: StartRunRequest): Promise<RunHandle>;
  stopRun(runId: string, reason: StopReason): Promise<void>;
  resumeRun(runId: string, input: ResumeInput): Promise<RunHandle>;
  getActiveRun(conversationId: string): RunHandle | undefined;
}
```

### 3.7 浏览器能力接缝与 Tab 句柄契约（`ctx.browser`）

详细的所有权语义见 [第 5 节](#5-run--tab-所有权与隔离契约根治跨-tab-navigate-串扰)，内核暴露的抽象接口如下：

```ts
// packages/kernel/src/browser.ts
export interface DocumentIdentity {
  readonly tabId: number;
  readonly windowId: number;
  readonly frameId: number;           // 顶层固定 0
  readonly chromeDocumentId: string;  // Chrome 原生 documentId
  readonly origin: string;
  readonly url: string;
}

/** 绑定到特定 Run 的强所有权句柄；句柄失效（Tab 关闭/用户手动导航/租约丢失）后所有操作自动拒绝 */
export interface TabHandle {
  readonly leaseId: string;
  readonly runId: string;
  readonly tabId: number;
  readonly boundDocument: DocumentIdentity;
  readonly isAlive: boolean;
  /** 仅允许在显式授权的导航动作内调用，且严格校验当前 Tab 仍为本 Run 持有 */
  navigate(url: string, opts: { signal: AbortSignal; expectedDocumentId?: string }): Promise<DocumentIdentity>;
  sendToDocument<TReq, TRes>(channel: string, payload: TReq, opts?: { frameId?: number; signal?: AbortSignal }): Promise<TRes>;
  executeInWorld(opts: { world: 'MAIN' | 'USER_SCRIPT'; code: string; worldId?: string }): Promise<unknown>;
  captureScreenshot(opts?: ScreenshotOptions): Promise<ArtifactRef>;
}

export interface BrowserService {
  acquireTabLease(opts: { runId: string; conversationId: string; tabId: number; mode: 'exclusive' | 'shared-read' }): Promise<TabHandle>;
  releaseTabLease(leaseId: string): Promise<void>;
  getLeaseForTab(tabId: number): TabLeaseSnapshot | undefined;
  /** 显式用户动作下的重绑（需用户确认或显式指定新目标），绝不静默发生 */
  rebindConversationTab(conversationId: string, nextTabId: number, reason: ExplicitRebindReason): Promise<void>;
}
```

### 3.8 UI 扩展槽契约（`ctx.uiSlots` — 20 个已核验槽位）

对标 `dsh/packages/client/ui-slots`，在 Extension UI 侧建立强类型 `SlotMap`。基于对 `ExtensionShell.tsx`、`SidePanelApp.tsx`、`SidePanelChat.tsx`、`ChatShell.tsx`、`MessageList.tsx`、`Composer.tsx`、`slash-commands.ts`、`PageOverlayApp.tsx`、`SettingsView.tsx` 的完整源码审计，锁定首期 **20 个 UI 槽位**：

```ts
// packages/kernel/src/ui-slots.ts
export interface SlotEntry<TProps = Record<string, unknown>> {
  readonly id: string;
  readonly pluginId: string;
  readonly order: number;
  readonly when?: (props: TProps) => boolean;
  readonly render: (props: TProps) => React.ReactNode;
}

export interface DuoFlowSlotMap {
  // 1. 壳层与顶部导航（ExtensionShell / SidePanelApp）
  'shell.nav.items': ShellNavItemProps;            // 主导航页签（对话/摘录/任务/页面源码/设置/自定义插件页）
  'shell.header.actions': HeaderActionProps;       // 顶栏右侧动作按钮
  'shell.banners': GlobalBannerProps;              // 顶部全局状态条（录制中/远控在线/权限警告）
  'shell.modals': GlobalModalProps;                // 全局模态框注册

  // 2. 对话主面板（SidePanelChat / ChatShell）
  'chat.header.badges': ChatHeaderBadgeProps;      // 当前会话绑定 Tab 徽章、模式标签、租约状态
  'chat.header.actions': ChatHeaderActionProps;    // 会话操作（分叉/导出/重绑 Tab/技能面板）
  'chat.empty.suggestions': EmptyStateProps;       // 空对话建议卡片
  'chat.timeline.above': ChatTimelineProps;        // 消息流上方条（如任务进度、活跃录制卡片）
  'chat.message.part': MessagePartProps;           // 自定义消息片段渲染器（ToolCard / UserInputCard / SkillDraftCard）
  'chat.message.actions': MessageActionProps;      // 单条消息悬浮操作按钮
  'chat.approval.card': ApprovalCardProps;         // 工具/脚本/Shell 自定义审批卡片

  // 3. 输入区与斜杠命令（Composer / slash-commands）
  'composer.toolbar.left': ComposerToolbarProps;   // 输入区左下工具按钮（附件/上下文/教我做一遍）
  'composer.toolbar.right': ComposerToolbarProps;  // 输入区右下模式选择器
  'composer.context.chips': ContextChipProps;      // 输入区上方上下文胶囊（当前页绑定、选中摘录）
  'composer.slash.commands': SlashCommandSpec;     // 取代 slash-commands.ts 中 13 个硬编码命令

  // 4. 设置中心（SettingsView）
  'settings.nav.sections': SettingsSectionSpec;    // 懒挂载分区（取代无条件挂载 17+ 分区 + DOM querySelectorAll 隐藏）
  'settings.plugins.cards': PluginCardExtraProps;  // 插件管理页扩展操作卡片

  // 5. 页内极简浮层（PageOverlayApp — 仅按需激活挂载）
  'page.overlay.fab.menu': PageFabMenuProps;       // 浮标展开菜单项
  'page.overlay.selection.actions': SelectionToolbarProps; // 划词工具栏动作（翻译/解释/高亮/引用）
  'page.overlay.floating': PageFloatingOverlayProps;       // 悬浮卡片/批注气泡/录制条/审批罩层
}
```

---

## 4. 统一插件模型、三轨交付与既有定制系统收敛

### 4.1 统一 `DuoFlowPlugin` 清单与激活模型

所有内置功能与外部扩展共享统一的清单契约 `PluginManifest`（Zod v4 Schema 校验）：

```ts
export type PluginTrack = 'builtin' | 'declarative' | 'remote-protocol' | 'sandboxed-script';

export type ActivationEvent =
  | 'onStartup'                                  // SW 启动即激活（仅限核心插件，受 <50ms 预算门禁约束）
  | `onCommand:${string}`                        // 斜杠命令或快捷键触发
  | `onTool:${string}`                           // 模型调用或用户启用特定工具组
  | `onView:${string}`                           // 打开 Side Panel 特定导航视图/设置分区
  | `onUrl:${string}`                            // 匹配特定 origin/pathname 模式（由 SW/Content 轻量路由触发）
  | `onEvent:${string}`                          // 特定内核事件触发（如 recording.started）
  | `onContentAction:${string}`;                 // 页内交互触发（划词/右键菜单/快捷键）

export type PluginPermission =
  | 'storage.plugin'                             // 插件私有 KV（隔离前缀，有配额）
  | 'storage.conversation'                       // 会话变量读写
  | 'page.read'                                  // 只读 DOM / 选区 / 文本快照
  | 'page.mutate'                                // 可逆 DOM / CSS 注入
  | 'page.mainWorld'                             // MAIN world 注入（需高危确认）
  | 'page.userScript'                            // USER_SCRIPT 隔离世界执行
  | 'browser.tabs'                               // 标签页管理
  | 'browser.cdp'                                // Chrome Debugger 附着
  | 'network.origins'                            // 声明式精确 origin 白名单（不允许通配 `*` 免审）
  | 'tools.invoke'                               // 嵌套调用白名单内工具
  | 'native.companion'                           // Native Messaging
  | 'remote.server';                             // 远端 Server / MCP 端点

export interface PluginManifest {
  readonly id: string;                           // 反向域名或 scoped id，如 "duoflow.research" / "user.my-clipper"
  readonly version: string;                      // SemVer
  readonly name: string;
  readonly description: string;
  readonly track: PluginTrack;
  readonly activationEvents: readonly ActivationEvent[];
  readonly permissions: readonly PluginPermission[];
  readonly allowedOrigins?: readonly string[];   // 当包含 network.origins / page.* 时必填
  readonly allowedTools?: readonly string[];     // 当包含 tools.invoke 时必填
  readonly contributes?: {
    readonly tools?: readonly string[];
    readonly slashCommands?: readonly string[];
    readonly settingsSections?: readonly string[];
    readonly promptSections?: readonly string[];
    readonly pageTriggers?: readonly ('document_start' | 'dom_ready' | 'elements_available' | 'spa_navigation' | 'pageshow')[];
  };
  readonly configSchema?: Record<string, unknown>; // JSON Schema / StandardSchema
}
```

**版本升级权限差分门禁（Permission Diff Review）**：
- 插件安装或更新时，内核比对 `prevManifest.permissions / allowedOrigins / allowedTools` 与 `nextManifest`；
- 若出现**任何新增权限、新增 origin 或新增嵌套工具白名单**，插件自动置为 `pending_permission_review` 状态，挂起激活直到用户在设置页或审批卡显式批准增量差异；
- 权限收缩或纯文案/bugfix 升级自动放行。

### 4.2 三轨外部交付 + 内置 Track 0（Chrome Web Store 合规设计）

| 轨道 | 形态 | 运行位置 | 能力边界 | 典型场景 |
|---|---|---|---|---|
| **Track 0：内置插件（`builtin`）** | 编译期随扩展打包的 Cordis 插件模块 | Background SW + UI + 懒加载 Content Chunk | 按需声明全部内部 Service 依赖 | 批注研究、页面源码、技能录制、Drive 备份、远控、Companion、Server、文件工作区、子 Agent、定时调度 |
| **Track 1：声明式插件（`declarative` / L1）** | JSON / `SKILL.md` / CSS 规则包（可导出导入、分享、市场分发） | 无任意 JS 执行；规则由内核解释器执行 | 技能指南、Prompt 模板、斜杠命令、DOM 隐藏/移除自动化、简单工作流编排 | 替代原 `SkillGuide`、`page-automation.rules.v1`、站点 Prompt 覆盖 |
| **Track 2：协议插件（`remote-protocol` / L2）** | MCP（HTTP/SSE/Streamable HTTP）、DuoFlow Server、Native Companion | 进程外（本机或用户自建服务端） | 通过强 Schema 代理注册为 `ctx.tools` 工具；客户端仍强制核验 `risk/effect/outputTrust` 策略白名单 | 本地文件/Shell/TTS、私有知识库、企业内部 API、MCP 生态 |
| **Track 3：受控脚本插件（`sandboxed-script` / L3）** | 用户本地编写或显式审核导入的脚本包 | ① 页内脚本走 `chrome.userScripts`（独立 `USER_SCRIPT` world + 130s 能力令牌 broker）；② 纯数据转换/解析走 **MV3 `sandbox` iframe**（新增 `manifest.sandbox` 声明，无扩展 API 与宿主 origin） | 受 `acorn` AST 预检、`enhancedControl` 总开关、origin 白名单、内容哈希审批与立即撤权（`duoflow.permission.revoked`）约束 | 替代原 `lifecycle-hooks.v1`、`callable scripts`、`manage_tools` JS 工具、Dexie `skills` 可执行脚本 |

### 4.3 既有 6 套定制体系与 3 套页内覆盖层的收敛映射

基于源码盘点，将当前碎片化且存储分裂的既有机制收敛为统一 `PluginRegistry` + 兼容适配器：

| 既有子系统 | 当前存储位置（实测核对） | 收敛目标（统一插件模型） | 兼容迁移策略 |
|---|---|---|---|
| **1. `SkillGuide` + `SkillExecution`**（`skill-guides.ts`） | Dexie `globalState`（`skill-guide:*`、`skill-execution:*`） | **Track 1 声明式插件**（`kind: 'skill'`），独立表 `pluginPackages` + `pluginExecutions` | 启动一次性幂等迁移器读取 `globalState` 中 `skill-guide:*` 写入 `pluginPackages`；旧 `manage_skills` / `run_skill_guide` 工具保留为新服务薄门面。 |
| **2. Legacy Executable `StoredSkill`**（`database.skills`） | Dexie `skills` 表（与 `SkillGuide` 脑裂） | **Track 3 受控脚本插件**（`kind: 'tool-script'`） | 迁移为 `pluginPackages` 记录并标记 `legacySource: 'dexie.skills'`；`skills` 表保留只读兼容至 Milestone 5 后移除。 |
| **3. `manage_tools` 自定义工具**（`runtime-customization.ts`） | `chrome.storage.local["settings.v1"]` 内 `globalToolsRaw` / `siteToolsRaw` JSON 字符串 | **Track 3 受控脚本插件** | 迁移器解析 `globalToolsRaw`/`siteToolsRaw` 转入 `pluginPackages`；`settings.v1` 仅留指针版本位，消除超大 JSON 反复序列化。 |
| **4. `lifecycle-hooks.v1`（Lifecycle + Callable Scripts）** | `chrome.storage.local["lifecycle-hooks.v1"]` + `__wa_lifecycle_hook_storage_v1__:*` + Dexie `lifecycleHook*` 3 表 | **Track 3 受控脚本插件**（统一 `pageTriggers` 与 `callable` 入口）；`storage.*` 统一收敛到 `storage.plugin` 命名空间 | 复用现有 `LifecycleHookRuntimeBroker` 的 `senderMatches` + 130s 能力令牌 + `acorn` 校验机制，抽象为内核 `UserScriptBrokerService`。 |
| **5. `page-automation.rules.v1`**（`page-automation.ts`） | `chrome.storage.local["page-automation.rules.v1"]` | **Track 1 声明式插件**（`contributes.domRules`），与 Lifecycle Hooks **共享同一套轻量页面触发观察器** | 消除 `content/runtime.ts` 中两套并列 `MutationObserver` / `history.pushState` 劫持。 |
| **6. `window.duoflowAgent` / `site-tool-registration` / `runtimePlugins` / `pageSourceOverlays`** | `chrome.storage.local["site-tool-registration-*"]` + 内存 `DynamicExtensionGateway` + Dexie `runtimePlugins` / `pageSourceOverlays` | ① 站点主动暴露的临时工具统一挂载到当前 **`documentScope`** 的 `ctx.tools.layers`（文档销毁即自动清理）；② 持久化 `runtimePlugins` 与 `pageSourceOverlays` 纳入统一 `PluginRegistry` 与 `UserScriptRegistry` | 保留 `PageScopeLease` / `manifestText` 哈希审批机制，不降低现有安全强度。 |
| **3 套页内锚定模型**（`annotations` / `pageAnnotations` / `researchAnchors`） | Dexie 3 张独立表 | 收敛至 `duoflow.research` 内置插件内部管理，统一以 V3 `pageAnnotations` + `researchAnchors` 抽象为 `PageAnchorStore`，彻底清退旧 `MarkAnnotationRenderer` | 对外统一通过 `page.overlay.floating` 槽位与按需加载的渲染 chunk 工作。 |

### 4.4 Dexie Schema 演进与备份兼容策略

`DuoFlowDatabase` 当前位于 `version(1)`（46 张表）。为确保无缝升级与 Portable Backup v7 / Archive v5 互操作：
- **Dexie `version(2)` 增量新增 4 张插件表**（不动任何既有表主键与索引）：
  1. `pluginPackages`：`id, track, enabled, scope, updatedAt`（插件清单、代码/规则内容、权限审批快照、来源摘要）
  2. `pluginStates`：`[pluginId+scopeKey], pluginId, updatedAt`（插件隔离 KV 存储，取代零散 `__wa_lifecycle_hook_storage_v1__:*`）
  3. `pluginAuditLogs`：`id, pluginId, action, createdAt`（安装、权限差分批准、撤权、禁用审计）
  4. `tabLeases`：`tabId, leaseId, runId, conversationId, expiresAt`（持久化 Run ↔ Tab 租约表，支撑 SW 重启后跨 Tab 占用判定，见第 5 节）
- **备份兼容**：Portable Backup 升级至 `schemaVersion 8`（保留 v7 只读导入迁移路径）；Archive v5 新增可选 `plugins` 集合块（旧客户端忽略未知块，新客户端自动导入并强制进入 `pending_permission_review` 权限审阅，杜绝导入备份自动提权）。

---

## 5. Run ↔ Tab 所有权与隔离契约（根治跨 Tab `navigate` 串扰）

### 5.1 既有缺陷的完整根因画像（经源码实测定位）

场景回顾：用户在 `x.com` 启动任务 A（运行中），在 `b.com` 启动任务 B；期间用户切换浏览器焦点回到 `x.com`，随后任务 B 触发 `navigate` 工具，结果把用户正在看且任务 A 正在跑的 `x.com` 标签页强行导航到了别的网址。

源码逐行追踪揭示了 **5 个叠加根因（Root Causes A–E）**：

| 编号 | 精确源码位置 | 缺陷机制 |
|---|---|---|
| **A. 续聊静默跨 Tab 重绑** | `apps/extension/src/features/chat/SidePanelChat.tsx:1507-1523`、`apps/extension/src/features/agent/routes.ts:901-907`、`apps/extension/src/features/agent/workflow.ts`（`continueDraftLocked`） | 当用户切到另一 Tab 且该 Tab 表面空闲时，`SidePanelChat` 默认把 `destination` 设为当前浏览的 `browsedTab` 并传入 `pageBinding.previousTabId = tabA`，`routes.ts` / `continueDraftLocked` 据此把原本绑定在 `tabA` 的会话**静默改绑**到 `tabB`，后续 `navigate` 直接作用在错误 Tab 上。 |
| **B. `agent.restart` 绕过占用检查** | `apps/extension/src/features/agent/routes.ts:1268,1327`、`apps/extension/src/features/agent/workflow.ts`（`restartConversationLocked`） | 来自受信任 Side Panel 的 `agent.restart` 路径直接跳过了 `savedTabId` 一致性校验与 `findActiveRunOnTab` 占用检查。 |
| **C. 盲目 `navigate` 与无条件 `rebindActiveDocument`** | `apps/extension/src/features/agent/page-tools.ts:1812-1832`、`apps/extension/src/features/agent/navigation.ts:52-79,203-241`、`apps/extension/src/features/supervisor/document-registry.ts:104-110` | ① `navigate` 工具忽略 `context.target` 与 `context.signal`，`navigation.ts` 导航前不校验目标 Tab 的 `chromeDocumentId` 与 `origin`；② `rebindActiveDocument` 在用户手动导航或切页时无条件覆盖 `run.target`；③ `DocumentRegistry.register` 未过滤子 frame（`frameId !== 0`），导致 iframe 加载即可误唤醒顶层 `waitForDocument`！ |
| **D. 内存态 Tab 占用漏检 + 工具名拼写错误** | `apps/extension/src/features/agent/workflow.ts:2855-2871,2879`、`apps/extension/src/features/agent/tools.ts:249-251` | ① `findActiveRunOnTab` 仅扫描内存 `this.active`，漏掉 `paused`（等待审批/用户输入）、`uncertain` 或 SW 刚重启尚未回灌内存的 Run，且存在检查到执行间的 TOCTOU 窗口；② `checkTabOccupancyForTool` 硬编码了拼写错误的 `"browser_tab_close"`（实际注册名为 `"browser_tabs_close"`），且 `resolveApproval()` 与 `recoverTool()` 根本未调用占用检查。 |
| **E. 全局可变 `rpcTargetTabId`** | `apps/extension/src/platform/messaging/client.ts:55,70-85` | 客户端维护模块级全局可变变量 `rpcTargetTabId`，在 Side Panel 切换 Tab 或并发 RPC 回调期间会产生隐式目标漂移。 |

### 5.2 五条不可违背的 Tab 所有权铁律（Milestone 1 强制落地）

```mermaid
flowchart LR
  UserSwitch[用户切换活跃 Tab] -.仅改变 UI 焦点.-> UIFocus[Side Panel 预览态/未绑定提示]
  RunA[Run A\nscope: run-A] -- 独占 TabLease\n(tabId=101, docId=D1) --> Tab101[Tab 101: x.com]
  RunB[Run B\nscope: run-B] -- 独占 TabLease\n(tabId=202, docId=D2) --> Tab202[Tab 202: b.com]
  RunB -.尝试 navigate Tab 101.-> Gate{TabLease + DocId 门禁}
  Gate -- 拒绝: TAB_LEASE_CONFLICT / TARGET_MISMATCH --> RunB
  RunB -- 允许: 仅导航自有 Tab 202\n或显式 open_tab 新建 Tab 303 --> Tab202
```

1. **铁律 1 — 禁止静默跨 Tab 重绑（Explicit Rebind Only）**：
   - 会话一旦绑定 `boundTabId`（且 `contextScope === "page"`），用户仅仅切换浏览器活跃标签页**绝不自动改绑该会话**；
   - Side Panel 顶部 `chat.header.badges` 清晰区分「当前会话绑定页（如 `x.com`）」与「你正在浏览的页面（如 `b.com`）」，仅在用户显式点击「切换到当前页执行」或新建会话时，才通过 `browser.rebindConversationTab(convId, nextTabId, 'user_explicit')` 变更绑定；
   - `agent.continue` 与 `agent.restart` 走同一条 `SessionAdmissionGate`，统一校验 `boundTabId` 与目标 Tab 租约，消除绕过路径。
2. **铁律 2 — 持久化独占 `TabLease`（覆盖所有非终态 + 防 TOCTOU）**：
   - 将 `tabLeases` 持久化至 Dexie（并在内存镜像缓存，SW 启动时首帧回灌）；
   - 租约覆盖 `running`、`paused`（等待审批/UserInput）、`recovering`、`uncertain` 全部非终态；只有 Run 进入终态（`completed`/`failed`/`stopped`/`cancelled`）或显式释放后才解除；
   - `acquireTabLease` 在单一串行事务中执行 CAS（Compare-And-Swap），消除检查与占用间的 TOCTOU 竞争；
   - 修复 `"browser_tab_close"` → `"browser_tabs_close"` 拼写错误，并在 `tools/pre-execute` 治理中间件中**对所有途径**（常规调用、`resolveApproval` 审批后执行、`recoverTool` 恢复执行）统一执行 `TabLease` 校验。
3. **铁律 3 — `navigate` 强校验 `TabHandle` + `chromeDocumentId` + `AbortSignal`**：
   - `navigate` 及所有页面写/读工具必须从 `ToolExecutionContext.tab`（强绑定 `TabHandle`）取得目标，**彻底禁止从 `chrome.tabs.query({ active: true })` 或全局 `rpcTargetTabId` 猜目标**；
   - 执行 `chrome.tabs.update(tabId, { url })` 前，校验：`lease.ownerRunId === execCtx.runId`、`tab.id === lease.tabId`、`currentTopFrameDocumentId === handle.boundDocument.chromeDocumentId`（或处于本 Run 自己发起的合法跳转窗口内）以及 `!execCtx.signal.aborted`；
   - 若目标 Tab 已被用户关闭或被其他 Run 持有，直接返回结构化错误 `TAB_LEASE_LOST` / `TAB_LEASE_CONFLICT`，指引模型提示用户或使用 `open_tab` 在新建独立标签页执行（由模型/用户在策略允许下显式开新 Tab，绝不劫持已有 Tab）。
4. **铁律 4 — 用户手动导航视为「外部干预」而非静默覆盖**：
   - 当检测到 Run 正在持有 `TabLease` 时，若该 Tab 发生**非本 Run 发起**的顶层导航（`webNavigation.onCommitted` 来源非本 Run 的 `pendingNavigationToken`），**不再无条件调用 `rebindActiveDocument` 覆盖 `run.target`**；
   - 改为发出 `tab_externally_navigated` 事件：将当前 Run 置为受控暂停/提示态（或中断正在进行中的旧文档工具调用并把真实页面变更作为 `<agent_status>` 反馈给模型），等待用户确认继续于新页还是停止，防止旧页面计划的点击/填表/导航误打到用户刚手动打开的新站点。
5. **铁律 5 — `DocumentRegistry` 严格区分顶层文档（`frameId === 0`）与移除全局 `rpcTargetTabId`**：
   - `DocumentRegistry.register` 仅在 `frameId === 0` 时更新顶层文档记录并唤醒 `waitForDocument(tabId)`；子 frame 文档存入独立 `subframes` 索引，杜绝广告/登录 iframe 加载误触发顶层导航完成信号；
   - 删除 `platform/messaging/client.ts` 中的模块级可变 `rpcTargetTabId`，所有跨端 RPC 请求必须在参数中显式携带 `{ tabId, frameId, documentId }` 或通过会话级 `TabScopedClient` 实例发出。

---

## 6. Content Script 瘦身与按需激活（`2.0 MB → < 150 KB`）

### 6.1 根因拆解与逐项减重目标

基于对 `apps/extension/.output/chrome-mv3/` 构建产物与 121 条静态导入链的实测分析，逐项消除 6 大体积元凶：

| 序号 | 现状根因（实测） | 体积贡献 | 根治方案 | 预期节省 |
|---|---|---|---|---|
| **1** | `PageOverlayApp.tsx` 导入 `shared.css?inline`（内含全量 `tokens.css` 206KB + `surfaces.css` 195KB + `r11-chat.css` 64KB） | **379 KB**（仅 `content.js`） | 拆出极简 **`overlay.css`**（仅含 FAB、划词条、气泡、高亮批注所需 tokens 子集，`< 15 KB`），彻底断绝 `content.js` 对 Side Panel / Options 样式表的依赖。 | **~364 KB** |
| **2** | `executor.ts` → `annotation-renderer.ts` → `safe-markdown.ts` 静态导入 `react-dom/server` + `react-markdown` + `remark-gfm` + `remark-parse` + `unified` | **~450 KB**（**同时污染 `content.js` 与 `frame.js`！**） | ① 将 V3 批注气泡与 Markdown 渲染拆分至独立按需 chunk，且改用轻量安全渲染器或仅在顶层页面确实存在批注时动态加载；② **`frame.js` 彻底移除 `annotation-renderer.ts`**（子 frame 不渲染顶层批注浮层）。 | `content.js` **~430 KB**；`frame.js` **~450 KB** |
| **3** | `PageOverlayApp.tsx` → `artifacts/source.ts` → `platform/storage/database.ts` → `dexie`（仅为了一个 10 行的 `StoredArtifactSchema`） | **~102 KB**（`content.js`） | 将 `StoredArtifactSchema` 移入 `@duoflow/contracts`（纯 Zod 类型，零 Dexie 依赖）；增加静态门禁 **禁止 `src/content/**` 与 `entrypoints/content*`/`frame*` 导入 `dexie` 或 `platform/storage/database`**。 | **~102 KB** |
| **4** | `content/runtime.ts` 静态导入 `lifecycle-hooks.ts` → `tool-validation.ts` → `acorn` + `page-automation.ts` | **~240 KB**（**同时污染 `content.js` 与 `frame.js`！**） | `acorn` AST 校验只在 Background SW 保存脚本时执行，**Content Script 永远不需要 `acorn`**！将纯匹配/触发逻辑从 `lifecycle-hooks.ts` 拆出为无依赖 `page-trigger-matcher.ts`（`< 4 KB`），且 `frame.js` 不加载顶层触发器。 | `content.js` **~230 KB**；`frame.js` **~240 KB** |
| **5** | `mount-page-shell.tsx` 静态导入全量 `@duoflow/i18n`（`zh-CN.ts` 75KB + `en.ts` 75KB，含全部设置/聊天文案） | **~370 KB**（`content.js`） | 拆分 `@duoflow/i18n/overlay` 极简词典子包（仅含页内浮层 30–50 条文案，`< 5 KB`）；Side Panel / Options 继续使用全量词典。 | **~365 KB** |
| **6** | `content.content/index.ts` 在 `document_start` 无条件挂载 React + `PageOverlayApp` + 两个 Shadow DOM + 全局 `MutationObserver` + 静态打包 `operation-pointer` / `network-observer` / `skill-recording-capture` / `page-content` | **~400 KB** + 持续页面 CPU/内存 | 拆为**零 React 极薄引导壳（`content-bootstrap.ts`）** + 按需懒加载功能 chunk（见 6.2）。 | **~380 KB** + 常规页面 0 React 实例 |

### 6.2 目标架构：瘦身引导壳 + 按需 Chunk 加载

```text
[每个 <all_urls> 顶层页面 document_start]
└── content-bootstrap.js (< 150 KB 目标，理想 < 80 KB，零 React / 零 Dexie / 零 acorn / 零 unified)
    ├── 轻量 DocumentIdentity 注册（向 SW 汇报 frameId=0, origin, url）
    ├── 极轻事件探针（仅当用户配置开启对应能力时绑定：划词防抖、快捷键、右键指令接收）
    ├── 极轻页面触发匹配器（仅当 SW 告知当前 origin 命中已启用的 page-automation / lifecycle-hook 时才挂观察器）
    └── 按需模块装载器（通过 chrome.scripting.executeScript 或 WXT web_accessible ESM chunk 懒加载）：
        ├── chunk: dom-executor.js      ← 仅当本 Tab 收到 Agent 工具调用时注入（含 page-content / 快照 / 表单动作）
        ├── chunk: overlay-ui.js        ← 仅当用户激活 FAB/划词/翻译卡片/批注展示时挂载 Shadow DOM + Preact/React
        ├── chunk: annotation-v3.js     ← 仅当本页存在持久化批注或研究锚点时加载
        ├── chunk: skill-recorder.js    ← 仅当用户点击「教我做一遍」进入录制态时加载（55 KB 零常驻开销）
        ├── chunk: hook-approval-ui.js  ← 仅当 USER_SCRIPT 发起 tools.call 需页内审批时挂载封闭 Shadow DOM
        └── chunk: network-observer.js  ← 仅当工具/录制开启网络观察时加载（62 KB 零常驻开销）

[每个 <iframe> document_start]
└── frame-bootstrap.js (< 120 KB 目标，理想 < 40 KB)
    ├── 仅向 SW 注册子 frame 身份（不触发顶层 waitForDocument！）
    └── 收到来自 SW 指定 frameId 的工具调用时，按需加载 dom-executor chunk
```

> **性能红利**：用户打开 20 个普通网页但不使用 DuoFlow 时，页面侧 **0 个 React root、0 个全局 DOM `MutationObserver`、0 个 Dexie 实例、0 字节 Markdown/AST 引擎解析**，仅保留几十 KB 极轻引导监听。

---

## 7. 现有代码逐模块改动点清单（Migration Map）

以下映射覆盖全部核心热点文件，保证每个 PR 边界清晰、评审可控：

| 现有文件 | 当前行数 | 目标归属与具体改造动作 | 所属 Milestone |
|---|---:|---|---|
| `apps/extension/entrypoints/background.ts` | 4,895 | 瘦身为 **< 250 行** 启动入口：顶层同步初始化 `ChromeEventHub` → 创建 Cordis `Context` → 注册内核基础服务 → 加载内置插件清单（`builtinPlugins`）→ 按 `activationEvents` 启动。消除全部 ~15 个延迟赋值 `let` 变量与 7 个手工装配的 `RpcRouter`。 | M1（骨架）→ M2/M3（拆完） |
| `apps/extension/src/features/agent/workflow.ts` | 7,550 | 拆解为 8 个聚焦模块/内置插件：① `SessionAdmissionPlugin`（会话接入、草稿、租约）；② `PromptAssemblyPlugin`（`ctx.systemPrompt` 注册）；③ `AgentLoopService`（主循环协调，`< 800` 行）；④ `CompactionPlugin`（滚动压缩）；⑤ `QueueAndSteeringPlugin`（队列、自动纠偏）；⑥ `AutoTitlePlugin`（首轮命名）；⑦ `RecoveryPlugin`（SW 重启恢复/停止冻结）；⑧ `ConversationCrudService`（跨 15 表清理/分叉/重启）。 | M1（租约与接入）→ M2（完整拆分） |
| `apps/extension/src/features/agent/routes.ts` | ~1,600 | 改为由各业务插件通过 `ctx.rpc.register(...)` 声明注册；统一 `agent.continue` 与 `agent.restart` 走 `SessionAdmissionGate`，彻底消除绕过 `savedTabId` 与租约检查的后门。 | M1 + M2 |
| `apps/extension/src/features/tools/dispatcher.ts` | 832 | 收缩为 `< 250` 行纯管道执行器，仅负责按 `ScopedLayers` 解析工具并驱动 `tools/pre-execute` → `execute` → `tools/post-execute`。将原有 7 类硬编码策略拆为独立治理插件：`TabLeaseGuardPlugin`、`ModePolicyPlugin`、`ApprovalGrantPlugin`、`ManagementGuardPlugin`、`SubAgentRestrictionPlugin`、`OutputRedactionPlugin`。 | M1（TabLeaseGuard）→ M2（全拆） |
| `apps/extension/src/features/agent/page-tools.ts` & `navigation.ts` & `tools.ts` | — | ① `navigate` 改为强制通过 `execCtx.tab.navigate(url, { signal, expectedDocumentId })`；② `rebindActiveDocument` 改为仅响应本 Run 发起的跳转，外部手动导航发 `tab_externally_navigated`；③ 修复 `tools.ts:249-251` 与 `workflow.ts:2879` 的 `"browser_tab_close"` → `"browser_tabs_close"` 拼写错误。 | **M1** |
| `apps/extension/src/features/supervisor/document-registry.ts` | — | `register()` 严格区分 `frameId === 0`（顶层）与 `frameId > 0`（子 frame）；仅顶层文档更新可唤醒 `waitForDocument(tabId)`。 | **M1** |
| `apps/extension/src/platform/messaging/client.ts` | — | 移除模块级可变全局变量 `rpcTargetTabId`，改为每次调用显式传入目标或使用 `createTabScopedClient(tabId, documentId)`。 | **M1** |
| `packages/agent-core/src/agent/run-agent.ts` | 1,604 | 新增可选结构化 `systemPrompt?: { staticPrefix: string; sessionSegments?: string[]; dynamicContext?: string }` 与标准生命周期回调适配口，兼容现有 `messages` 传参（零破坏）。 | M2 |
| `apps/extension/src/platform/storage/database.ts` | ~900 | 升级 Dexie 至 `version(2)`：新增 `tabLeases`（M1）、`pluginPackages` / `pluginStates` / `pluginAuditLogs`（M3）；保持既有 46 张表结构 100% 兼容。 | M1（`tabLeases`）+ M3（插件表） |
| `apps/extension/src/features/agent/{skill-guides,lifecycle-hooks,script-management,page-automation,runtime-customization,runtime-customization-service}.ts` | ~5,500 合计 | 统一收敛到 `PluginRegistryService` + `UserScriptBrokerService` + `DeclarativeRuleEngine`；旧工具名（`manage_skills` / `manage_scripts` / `manage_tools` / `manage_page_automations`）保留为向后兼容门面。 | M3 |
| `apps/extension/src/features/{research,page-source,skill-recording,drive,remote-control,companion,server,trajectory}/` | 30 个目录 | 逐批包装为标准 Track 0 内置 Cordis 插件，声明 `activationEvents`、`static inject` 与 `ctx.effect()` 回收。 | M3（首批高耦合）→ M4（全量收敛） |
| `apps/extension/entrypoints/content.content/index.ts` & `frame.content.ts` & `src/content/{runtime,executor,mount-page-shell}.ts*` | ~3,500 合计 | 实施第 6 节瘦身计划：断绝 `shared.css?inline`、`dexie`、`acorn`、`react-dom/server`、`unified` 与全量 `@duoflow/i18n` 的静态依赖；拆出 `content-bootstrap` + 6 个按需 chunk。 | **M4** |
| `apps/extension/src/app/{ExtensionShell,SidePanelApp,PageOverlayApp}.tsx` & `src/features/chat/{SidePanelChat,ChatShell,MessageList,Composer,slash-commands}.tsx` & `src/features/settings/SettingsView.tsx` | ~9,000 合计 | 接入 UI 侧轻 Cordis + `SlotMap`（20 槽位）：① `SidePanelChat` 禁止静默跨 Tab 重绑（M1 先修）；② `SettingsView` 改为按 `settings.nav.sections` 懒挂载当前激活分区，删除 `querySelectorAll("[data-settings-section]")` DOM 隐藏黑客；③ `slash-commands.ts` 改为读 `composer.slash.commands`；④ `PageOverlayApp` 改为按需挂载并消费 `page.overlay.*` 槽位。 | M1（止血）→ M4（SlotMap 全量接管） |
| `apps/extension/wxt.config.ts` | ~140 | ① 为按需加载的 Content Chunk 配置 `web_accessible_resources`（受限于扩展自身调用或 `chrome.scripting` 注入）；② M5 新增 MV3 `sandbox: { pages: ['sandbox.html'] }` 声明以支持 Track 3 纯计算沙箱。 | M4 + M5 |

---

## 8. 分阶段落地路线（Milestone 1–5）与回滚边界

每个 Milestone 均要求**可独立合入 `main`、独立发版、独立回滚**，严禁「大爆炸式」长周期分支重写。

```mermaid
flowchart LR
  M1["M1: 内核骨架 + Tab 所有权铁律\n(根治跨 Tab navigate 串扰)"] --> M2["M2: Workflow & Dispatcher 拆解\n(Cordis 服务与治理管道化)"]
  M2 --> M3["M3: 统一插件注册表 + 既有定制收敛\n(Dexie v2 + 权限差分门禁)"]
  M3 --> M4["M4: Content 瘦身(<150KB) + UI SlotMap\n(20 槽位 + 按需激活)"]
  M4 --> M5["M5: 外部三轨插件生态 + MV3 Sandbox\n(L1/L2/L3 开放与插件中心 UI)"]
```

### Milestone 1：内核最小骨架 + 根治跨 Tab `navigate` 串扰（最高优先级，2 周）
- **核心交付**：
  1. 新建 `packages/kernel`（引入 `@cordisjs/core`、`ScopeService`、`ScopedLayers`、`ChromeEventHub` 骨架 + Dexie `version(2)` 新增 `tabLeases` 表）。
  2. 完整落地第 5 节 5 条 Tab 所有权铁律：彻底修复 Root Causes A–E（禁止 `SidePanelChat` 静默重绑、统一 `agent.restart` 接入校验、`TabHandle` 强绑定 `navigate`、用户手动导航不静默覆盖 `run.target`、`DocumentRegistry` 过滤 `frameId !== 0`、修复 `browser_tabs_close` 拼写与审批/恢复占用校验、移除全局 `rpcTargetTabId`）。
  3. 仅在 `background.ts` 挂载 `TabLeaseService` 与 `ChromeEventHub` 桥接层，不动其余业务模块。
- **回滚边界**：仅涉及 `packages/kernel`、Tab 租约与接入校验路径；通过 Feature Flag 或单 PR revert 即可无损回退，`tabLeases` 为新增纯附属表不影响旧代码。

### Milestone 2：拆解 `AgentWorkflow`、`background.ts` 与 `ToolDispatcher`（2–3 周）
- **核心交付**：
  1. 落地 `ctx.sessions`（含 `ProjectionRegistry` + 串行事务保护）、`ctx.systemPrompt`（静态前缀哈希保护 KV-Cache）、`ctx.tools`（`ScopedLayers` + `pre-execute`/`post-execute` 治理中间件）、`ctx.agentLoop`。
  2. 将 `dispatcher.ts` 7 类硬编码策略拆为独立治理插件；将 `workflow.ts` 7,550 行拆解为 8 个内聚插件/服务，单文件上限 `< 1,000` 行；`background.ts` 收缩至 `< 800` 行（M3 完成后 `< 250` 行）。
  3. 升级 `packages/agent-core` `run-agent.ts` 支持结构化 `systemPrompt` 通道。
- **回滚边界**：每个拆出的子能力按「先接入 Cordis 适配层 → 跑通全量单测与 E2E → 删除旧路径」逐 PR 推进，每步可单独回退。

### Milestone 3：统一插件注册表 + 既有 6 套定制体系收敛（2–3 周）
- **核心交付**：
  1. 落地 `PluginRegistryService`、`PluginManager`（安装/启停/卸载/权限差分审阅）、`UserScriptBrokerService` 与 `DeclarativeRuleEngine`。
  2. Dexie `version(2)` 启用 `pluginPackages` / `pluginStates` / `pluginAuditLogs` 及幂等自动迁移器（迁移 `skill-guide:*`、`skills`、`settings.v1` tools、`lifecycle-hooks.v1`、`page-automation.rules.v1`）。
  3. 首批高价值业务（`research`、`page-source`、`skill-recording`、`drive`、`remote-control`、`companion`、`server`、`trajectory`）封装为 Track 0 内置 Cordis 插件，实现「插件关闭即 `ctx.effect` 零残留释放」。
  4. `background.ts` 最终收敛至 `< 250` 行纯装配壳。
- **回滚边界**：迁移器采用「只读旧表/旧 key → 写入新表 → 保留旧数据快照 1 个大版本」策略，且旧工具名保留门面，确保任何异常均可切回旧读取路径而零数据丢失。

### Milestone 4：Content Script 极致瘦身（`< 150 KB`）+ UI 20 槽位化（2–3 周）
- **核心交付**：
  1. 完整执行第 6 节 6 项减重改造：`content.js` `< 150 KB`、`frame.js` `< 120 KB`，移除所有普通页面的常驻 React / Dexie / `acorn` / `react-dom/server` / `unified` / 全量 i18n 开销。
  2. UI 侧接入轻 Cordis + `SlotMap`（20 槽位）：重构 `SettingsView.tsx` 为懒挂载分区、`slash-commands.ts` 为槽位驱动、`SidePanelChat.tsx` / `PageOverlayApp.tsx` 消费插件渲染器与动作按钮。
  3. 全量 30 个内置功能完成 Track 0 插件化，支持在设置页按开关热启停可选模块。
- **回滚边界**：Content 按需 chunk 加载通过构建开关与静态回退入口隔离；UI 槽位逐页迁移（先 `SettingsView` → `Composer` → `PageOverlayApp` → `SidePanelChat`）。

### Milestone 5：开放外部三轨插件（L1/L2/L3）+ MV3 Sandbox + 插件中心 UI（2 周）
- **核心交付**：
  1. 补齐 `wxt.config.ts` `sandbox` 页面声明，落地 Track 3 纯计算沙箱与 Track 2 标准 MCP 客户端适配器。
  2. 提供 `packages/plugin-sdk` 稳定契约、插件导入/导出、权限差分审阅卡片、插件管理中心设置分区与开发者诊断视图（展示已激活插件、依赖图、`ctx.effect` 计数、冷启动耗时）。
  3. Portable Backup v8 / Archive v5 插件闭包导出与安全导入（强制权限审阅）。
- **回滚边界**：外部插件安装入口受实验特性开关控制，内置 Track 0 插件已完全稳定。

---

## 9. 全链路验收测试与自动化门禁矩阵

严格遵循 [验收与 Agent Eval](../agent-evaluation.md) 的「以实际用户结果和独立判据为准」原则，每个 Milestone 合并前**必须全绿通过**对应层级的静态门禁、单测、契约测试、Playwright E2E 与性能预算。

### 9.1 既有必跑基线门禁（每 PR 强制）

| 门禁命令 | 覆盖范围 | 触发条件 |
|---|---|---|
| `pnpm check` | Biome 格式化与 Lint | 每轮改动 |
| `pnpm typecheck` | 全 Monorepo `wxt prepare && tsc --noEmit` | 每轮改动 |
| `pnpm test` | `scripts/*.test.mjs` + 全包 Vitest 单测 | 每轮改动 |
| `pnpm build` | 全 Workspace 构建 + MV3 产物生成 | 每轮改动 |
| `pnpm branding:check && pnpm audit:repo` | 品牌一致性与仓库静态审计 | 涉及文档/UI/依赖时 |
| `pnpm eval:agent:runtime` | 8 大内置 Agent 端到端运行时场景（长页/表单/上传/下载/iframe/跨标签页/未知写入对账/人工接管） | M1–M5 每次改动工具、审批、绑定或恢复时 |
| `pnpm eval:agent:live`（`--repeat-each=3`） | 真实模型能力基线对照（防 Prompt/工具暴露回归） | M2（Prompt/工具重构）与 M3（插件收敛）收官必跑 |

### 9.2 新增架构静态门禁脚本（`scripts/`）

| 新脚本 | 强制校验的不变量 | 引入阶段 |
|---|---|---|
| `scripts/check-plugin-boundaries.mjs` | ① 禁止 `plugins/*` 之间直接互相 import 内部文件（必须经 `@duoflow/kernel`）；② 禁止 `src/content/**`、`entrypoints/content*`、`entrypoints/frame*` 静态依赖 `dexie`、`acorn`、`react-dom/server`、`unified`、`platform/storage/database`、`shared.css?inline`。 | M1（骨架）+ M4（内容脚本规则全启用） |
| `scripts/check-bundle-budgets.mjs` | 解析 `apps/extension/.output/chrome-mv3/` 产物大小并硬性卡点：`content-scripts/content.js <= 150 KB`、`content-scripts/frame.js <= 120 KB`、`background.js <= 2,600 KB`。 | M4 强制启用 |
| `scripts/check-mv3-compat.mjs` | 校验 `@duoflow/kernel` 及 SW 打包产物中 `node:*` / `require("fs")` / `eval(` / `new Function(` 为 **0**（MV3 CSP 合规）。 | M1 强制启用 |

### 9.3 新增单元与契约测试套件（Vitest）

| 测试文件 | 验收断言与覆盖重点 | 阶段 |
|---|---|---|
| `packages/kernel/src/__tests__/scope-and-layers.test.ts` | ① `scopeTarget` 事件只沿祖先链向上冒泡，同级兄弟 Run 0 串扰；② `ScopedLayers` 向下继承、子层遮蔽、`allow` 取交集、`deny` 取并集；③ `scope.dispose()` 彻底清除全部层级注册。 | M1 |
| `packages/kernel/src/__tests__/plugin-lifecycle-leak.test.ts` | 连续 50 次 `load → unload` 插件循环后：事件监听器计数、`chromeEvents` 订阅数、工具数、UI Slot 数、定时任务数必须严格回到 **0 增量**；上游服务卸载时下游依赖插件按 LIFO 顺序级联停用。 | M1/M2 |
| `apps/extension/src/features/agent/__tests__/tab-lease-isolation.test.ts` | 覆盖第 5 节全部 Root Causes A–E：① 并发 `acquireTabLease` CAS 互斥；② SW 模拟重启后从 Dexie `tabLeases` 恢复 `paused`/`uncertain` 占用态；③ `browser_tabs_close` 占用拦截；④ `resolveApproval` 与 `recoverTool` 仍执行租约校验；⑤ `DocumentRegistry` 忽略 `frameId !== 0` 不误唤醒 `waitForDocument`。 | **M1** |
| `apps/extension/src/features/agent/__tests__/system-prompt-cache-stability.test.ts` | 同一会话连续 10 轮（期间时间戳、活跃 Tab URL、`<agent_status>`、滚动消息均变化），断言 `assemble().staticPrefixHash` **100% 字节恒等**（守住 LLM KV-Cache 命中率）。 | **M2** |
| `apps/extension/src/features/plugins/__tests__/migration-and-permission-diff.test.ts` | ① 使用包含全部 6 套旧数据的夹具（`globalState` `skill-guide:*`、`skills`、`settings.v1` tools、`lifecycle-hooks.v1`、`page-automation.rules.v1`）执行迁移并验证二次幂等运行；② 插件升级新增 `network.origins` 或 `page.mainWorld` 时必须自动阻塞为 `pending_permission_review`，拒绝静默放行。 | **M3** |

### 9.4 既有 Playwright E2E 回归子集 + 新增强制 E2E / 性能验收规格

从现有 **108 个 Playwright E2E 规格** 中按里程碑编组核心回归集，并新增 **5 个强制端到端架构验收用例**：

| 新增 E2E 规格 | 测试场景与硬性通过判据 | 阶段 |
|---|---|---|
| **`e2e/cross-tab-navigate-isolation.spec.ts`** | **复现用户原报告场景**：打开 Tab A（模拟 `x.com`）启动持续任务 A；打开 Tab B（模拟 `b.com`）启动任务 B；在任务 B 运行中将浏览器焦点切回 Tab A，任务 B 触发 `navigate("https://example.org")`（以及尝试在 Side Panel 对旧会话续聊/`agent.restart`）。**判据**：① Tab A 的 URL 与任务 A 执行状态 **100% 未被篡改**；② 任务 B 的 `navigate` 仅作用于 Tab B（或受策略拒绝并返回 `TAB_LEASE_CONFLICT`）；③ 用户手动导航 Tab B 时，任务 B 不静默覆盖 `run.target`，而是触发 `tab_externally_navigated` 暂停提示；④ Tab 内嵌慢加载 `<iframe>` 不误触发顶层导航完成。 | **M1（必过）** |
| **`e2e/sw-restart-and-cold-start.spec.ts`** | 在 Run 处于 `running` / `paused(approval)` 态时主动终止并重新唤醒 MV3 Service Worker。**判据**：① SW 冷启动至 `onStartup` 插件就绪耗时 **`< 50 ms`**（P95 `< 80 ms`）；② 重启后 `tabLeases` 仍准确拦截其他任务抢占该 Tab；③ 审批恢复后原工具在正确 `documentId` 上续跑或安全报失配，且点击「停止」绝不出现 Dexie `PrematureCommitError`。 | **M1 + M2** |
| **`e2e/plugin-hot-toggle-and-migration.spec.ts`** | 导入含旧版 `SkillGuide`、`lifecycle-hooks`、`page-automation` 的配置文件 → 升级后验证全部原有功能正常工作 → 在设置页动态关闭并重新开启 `research` / `page-source` 内置插件。**判据**：关闭后对应工具立即从模型可用列表消失、对应设置分区与划词动作消失、零 console 报错；重新开启后完整恢复。 | **M3 + M4** |
| **`e2e/content-script-lazy-activation.spec.ts`** | 打开 10 个普通静态页面（无批注、无录制、无自动化规则）。**判据**：① 页面无 React 根挂载、无 DuoFlow 全局 DOM `MutationObserver` 泄漏；② 触发「划词翻译」或 Agent 调用 `read_page` 后，按需 chunk 在 `< 150 ms` 内加载并完成交互；③ 校验页面内 `<iframe>` 未加载批注渲染与 `acorn`。 | **M4** |
| **`e2e/perf-3page-concurrent-budget.spec.ts`** | 自动化复现真实三页并发压测基线（3 个长文/学术/搜索页面并发执行流式任务）。**判据**：① 2 个后台并发流式 Run 时扩展侧 CPU 占用 **`<= 20%`**（守住 `4e145e59` 确立的 ~19% 基线）；② 3 页并发总 CPU 不高于重构前基线 +5% 以内；③ 扩展渲染进程与普通页面 JSHeap 无持续增长（5 轮任务后 GC 回落至基线 +15% 以内）。 | **M2 + M4（必过）** |

**既有 E2E 核心回归覆盖要求**：
- **M1**：`agent-evaluation.spec.ts`、`navigation*.spec.ts`、`tab*.spec.ts`、`sidepanel*.spec.ts`、`approval*.spec.ts`。
- **M2**：全量 `agent*.spec.ts`、`compaction*.spec.ts`、`queue*.spec.ts`、`subagent*.spec.ts`、`recovery*.spec.ts`、`streaming*.spec.ts`。
- **M3**：`skill*.spec.ts`、`lifecycle-hook*.spec.ts`、`page-automation*.spec.ts`、`custom-tool*.spec.ts`、`backup*.spec.ts`、`remote-control*.spec.ts`、`companion*.spec.ts`、`server*.spec.ts`。
- **M4**：全量 **108 个 Playwright E2E 规格** + 视觉回归截图对比（按 [UI/UX 规范](../design/README.md) 校验亮/暗色与 Side Panel 紧凑密度）。

---

## 10. 开放问题与风险对策

| 风险 / 开放问题 | 潜在影响 | 缓解与决策方案 |
|---|---|---|
| **1. Cordis 在 MV3 SW 中的冷启动与异步就绪时序** | Chrome 事件在 SW 唤醒首帧同步触发，若异步插件尚未 `ready()` 可能导致首批事件丢失。 | `ChromeEventHub` 在顶层同步注册所有 `chrome.*` 监听器；对标明 `activationEvents` 的懒插件，事件到来时先放入按插件分桶的有界缓冲队列，待 `pluginManager.ensureActivated(pluginId)` 完成后有序回放。 |
| **2. Content 按需 chunk 的 CSP 与页面隔离** | 部分高安全站点（如 GitHub、银行站）具有严格 `script-src` CSP，若在网页上下文动态 `import()` 可能受阻。 | Content 按需 chunk 均在扩展 **ISOLATED world** 内由 Background 通过 **`chrome.scripting.executeScript({ target: { tabId, frameIds }, files: [...] })`** 注入（天然绕过宿主页面 CSP 且受扩展自身安全策略保护），仅极少量静态资源使用 `web_accessible_resources`。 |
| **3. `background.ts` 与 `workflow.ts` 拆分期间的双轨维护成本** | 若拆分周期过长，新功能同时改旧代码与新插件易产生分叉。 | 严格执行「先锁定契约，再按功能垂直切出并立即删除旧分支代码」纪律；M2 开始禁止向旧 `workflow.ts` 新增逻辑，新特性一律按 Cordis 插件编写。 |
| **4. 现有 `PageOverlayApp` 拆出 `overlay.css` 的视觉一致性** | 剥离 `shared.css?inline` 时可能遗漏部分主题变量导致暗色模式或高对比度异常。 | 从 `tokens.css` 自动生成精简 `overlay-tokens.css`（仅提取颜色/圆角/阴影语义变量），并在 M4 用 Playwright 亮/暗模式截图 diff 覆盖全部页内浮层（FAB、划词条、翻译卡、批注泡、审批罩层）。 |
| **5. 外部 Track 3 脚本的滥用与提权风险** | 用户误导入恶意脚本可能窃取当前页面或敏感站点数据。 | 默认关闭 `enhancedControl`；`MAIN` world 禁止调用 `tools.call`；所有 `USER_SCRIPT` 嵌套调用强制走 130s 单次执行令牌 + 封闭 Shadow DOM 审批 + 权限差分门禁；`chrome://`、扩展商店、扩展自身页面及受保护金融/密码框延续 `classifyChromeTarget` 硬拒绝。 |

---

## 附录：建议的初始目录蓝图（M1–M4 目标态）

```text
packages/
├── contracts/                 # 既有 Zod 合同（新增 StoredArtifactSchema、PluginManifestSchema）
├── brand/                     # 既有品牌常量
├── i18n/                      # 拆出 @duoflow/i18n/overlay 极简子入口
├── agent-core/                # 既有 Provider 与 run-agent（新增结构化 systemPrompt 通道）
├── kernel/                    # [NEW] Cordis 封装、Scope/ScopedLayers、ChromeEventHub、核心 Service 接口
└── plugin-sdk/                # [NEW] 插件定义辅助器、StandardSchema 工具、createTestKernel()

apps/extension/
├── entrypoints/
│   ├── background.ts          # < 250 行：顶层 ChromeEventHub + Cordis 内核 + 内置插件清单
│   ├── content.content/       # < 150 KB：零 React/Dexie/acorn 极薄引导壳
│   ├── frame.content.ts       # < 120 KB：极薄子 frame 身份注册与按需执行壳
│   ├── sidepanel/             # UI 轻 Cordis + SlotMap 渲染壳
│   ├── options/               # 设置中心（按 settings.nav.sections 懒挂载）
│   └── sandbox.html           # [M5] MV3 纯计算沙箱页
└── src/
    ├── core/                  # 内核实现：TabLeaseService、SessionService、ToolService、PluginManager
    ├── content-chunks/        # 按需注入的 Content 功能分包（dom-executor / overlay-ui / annotation-v3 / recorder）
    └── plugins/               # 全量 Track 0 内置 Cordis 插件（governance / research / page-source / drive / remote / ...）
```
