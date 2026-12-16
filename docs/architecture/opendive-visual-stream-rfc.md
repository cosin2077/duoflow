# DuoFlow × OpenDive 视觉流与混合感知架构设计 RFC

> **状态**：Implemented（4-Port 插件/适配器架构已落地，默认 `visionStream.mode="off"` 零影响，支持按需切换 `hybrid` / `live` 与独立开启 `instantActionEnabled`）  
> **基准版本**：`@duoflow/extension` `0.99.4`（Chrome MV3, `minimum_chrome_version: "138"`）  
> **视觉流内核**：中立端口契约（`packages/agent-core/src/vision/ports.ts`）+ 可插拔 `OpenDive` 适配器（`apps/extension/src/features/vision-stream/adapters/opendive/`）  
> **实证数据来源**：OpenDive 离线基准（`bench/vs-freefall` Round 6）与 DuoFlow `0.98.9` 真实公开网站 43 轮对照实验（`/root/opendive/bench/public/REPORT.md`）  
> **配套参考**：[当前架构](../architecture.md)、[安全与权限边界](../security.md)、[验收与 Agent Eval](../agent-evaluation.md)、[插件化 Harness RFC](plugin-harness-rfc.md)

---

## 目录

1. [结论先行：为什么 DuoFlow 需要架构层适配](#1-结论先行为什么-duoflow-需要架构层适配)
2. [现状差距分析：DuoFlow 0.99.4 vs 视频流/图片流范式](#2-现状差距分析duoflow-0994-vs-视频流图片流范式)
3. [目标架构：三层混合感知与双执行通道](#3-目标架构三层混合感知与双执行通道)
4. [核心契约与模块设计](#4-核心契约与模块设计)
   - 4.1 [Offscreen 视觉帧采集与 OpenDive 流管线](#41-offscreen-视觉帧采集与-opendive-流管线)
   - 4.2 [跨模态观测路由器（Hybrid Observation Router）与滑动视觉窗口](#42-跨模态观测路由器hybrid-observation-router与滑动视觉窗口)
   - 4.3 [零模型快车道（Instant Action Lane）与既有审批统一](#43-零模型快车道instant-action-lane与既有审批统一)
   - 4.4 [双向实时会话层（`LiveModelSession` + `runLiveAgent`）](#44-双向实时会话层livemodelsession--runliveagent)
   - 4.5 [System Prompt 与上下文投影对齐](#45-system-prompt-与上下文投影对齐)
   - 4.6 [画布交互原语补齐（`drag_path` 的 CDP 帧步进升级）](#46-画布交互原语补齐drag_path-的-cdp-帧步进升级)
5. [安全、隐私与 MV3 不变量（Fail-Closed）](#5-安全隐私与-mv3-不变量fail-closed)
6. [现有代码逐模块改动清单（Migration Map）](#6-现有代码逐模块改动清单migration-map)
7. [分阶段落地路线（Milestone 1–4）与回滚边界](#7-分阶段落地路线milestone-14与回滚边界)
8. [量化验收门禁与评测矩阵](#8-量化验收门禁与评测矩阵)

---

## 1. 结论先行：为什么 DuoFlow 需要架构层适配

**是的，DuoFlow 需要在架构层面做渐进式升级，但不是推翻现有 DOM-First 架构，而是演进为「DOM 结构化感知 + 按需图片流（Hybrid-REST）+ 持续视频流（Live Stream）」双轨共存架构。**

这个判断直接来自我们在真实公开网站上的 **43 轮端到端实测数据**（Chromium `156.0.8078.149` + DuoFlow `0.98.9` + `gemini-3.8-flash`）：

1. **盲目全量发图是负优化（否定纯视频流替代 DOM）**：
   - `always-visual`（每轮快照附带全屏图）在 5 个公开网站上通过率从 `5/5 (100%)` 跌至 `3/5 (60%)`，总 Token 增加 `+26%`，平均耗时增加 `+17.4%`。
   - 原因：高 DOM 覆盖度页面（表格、筛选、工具栏）用 `page_snapshot` 文本即可精准定位；无差别传图只会增加编码耗时、视觉 Token 噪声并干扰模型注意力。
2. **外挂代理接入 OpenDive v2 已验证正向收益，但也清晰暴露了「不改 DuoFlow 架构」的天花板**：
   - 在 `public-eval3` + `public-eval4`（28 轮配对，6 项有效任务 12 组）中，`hybrid-orchestrated` 达到 **12/12 (100%)** 通过率，总 LLM 请求减少 **-8.8%**（73 vs 80），总 Token 减少 **-3.1%**；Quadrant A 附图体积仅 `61.8 KB`（相比初版下降 **-93.7%**）；单步确定性任务（`watch`）经零模型快车道连续 3 轮稳定在 **`0.85s–1.71s / 0 Token`**（提速 **6–10×**）；Quadrant B（`canvas_note`、`map_pan`）中位耗时下降 **-13.2%**。
   - **但外挂代理层无法突破以下 4 个 DuoFlow 架构瓶颈**：
     1. **Prompt 不感知自动视觉流**：`runtime-customization.ts` 明确指示模型「视觉问题调用 `take_screenshot`」，导致即便 OpenDive 已附带当前帧，模型在 `canvas_note` 末尾仍多调了 1 次冗余 `take_screenshot`。
     2. **Provider 仅支持无状态 REST/SSE**：`packages/agent-core/src/providers/types.ts` 只有 `ModelProvider.stream(request, signal)`，每次工具执行完必须重发整段历史（3–10s/轮），无法接入 Gemini Live / Realtime 持续视频流、Barge-in 打断与流式动作派发。
     3. **上下文投影没有「瞬态视觉窗口」**：`context.ts` 把截图作为持久 `modelArtifactIds` 留在历史消息中，且按固定 `400 tokens/图` 估算（实际 `1280×840` 图像消耗 `1,200–3,300` tokens），不适合高频帧更新。
     4. **画布拖拽原语依赖同步合成事件**：`content-scripts/frame.ts` 的 `dragPath` 在单次微任务循环内同步派发 `pointerdown → pointermove×N → pointerup`，在 Excalidraw 等使用 `requestAnimationFrame` 节流的画布上仅生成 `0×0` 点。

---

## 2. 现状差距分析：DuoFlow 0.99.4 vs 视频流/图片流范式

| 架构维度 | DuoFlow `0.99.4` 现状 | OpenDive 视频流 / 图片流范式要求 | 现有可复用资产 |
|---|---|---|---|
| **帧采集管线** | 仅支持按需单张截屏（`take_screenshot` → `Page.captureScreenshot`）；录制功能在 Offscreen 中通过 `tabCapture` + `MediaRecorder` 写 WebM | 持续低开销帧流（`1–5 fps` 自适应），前置 `256×144` 三通道色度差分、静止去重、敏感区像素打码后再 JPEG 编码 | `wxt.config.ts` 已声明 `tabCapture`、`offscreen`、`debugger`；`entrypoints/offscreen/main.ts` 与 `skill-recording/offscreen-recorder.ts` 已有 Offscreen 宿主与坐标器 |
| **CDP 能力白名单** | `cdp/controller.ts` 的 `ApprovedCdpMethod` 含 `Page.captureScreenshot`、`Input.dispatchMouseEvent`、`Accessibility.getFullAXTree` | 后台/非激活 Tab 流式截帧需 `Page.startScreencast` / `stopScreencast` / `screencastFrameAck` | `cdp/controller.ts` 已有租约管理、引用计数、敏感目标拒绝与事件订阅机制 |
| **观测决策** | 静态规则（Prompt 指导模型自行决定何时调 `take_screenshot`） | 代码侧实时跨模态路由（`decideObservation`）：综合 `domCoverage`、`hasCanvas`、`domSignature` 变更、`stalled` 状态与 `pixelDiffRatio` 自动决定 `dom-only` / `dom+full` / `visual-priority` | `workflow.ts` 的 `prepareMessages` 与 `afterToolRound` 钩子已完整暴露 |
| **Provider 传输层** | 单一 `ModelProvider.stream(ModelRequest)` 无状态请求-响应 SSE | 保留 `ModelProvider`（支撑 Hybrid-REST），并行新增双向有状态 `LiveModelSession`（支持视频帧推送、工具回传、Barge-in 打断与会话续传 `resumptionHandle`） | `packages/agent-core/src/providers/` 已有统一错误处理、用法统计与中止语义 |
| **执行循环与编排** | `run-agent.ts` 严格串行「请求模型 → 等完整工具列表 → 执行 → 下一轮」 | ① 入口零模型快车道（`matchInstantAction`）；② Live 模式下边收模型动作边派发 + 因果稳定检测 `waitForSettle({ afterCapturedAt })` + 显著变化重规划 | `run-agent.ts` 已有 `SteeringQueue`、`verifyAuthority`、`checkpoint` 与 `AgentToolDispatcher` |
| **历史视觉帧管理** | `context.ts` 仅折叠旧 `page_snapshot`/`get_page_html`，截图按持久附件计入历史 | **瞬态滑动视觉窗口（Ephemeral Frame Window）**：仅向当前模型请求附带最近 `K=1..2` 帧，不污染 IndexedDB 持久消息与长程上下文 | `workflow.ts` `prepareMessages` 已支持将 `CanonicalMessage[]` 投影为请求期 `ModelMessage[]` |
| **安全与脱敏** | DOM 快照脱敏 + `protected-fill` 封闭填密 + `evaluateCoordinateClickApproval` 坐标点击二次确认 | 像素帧进入编码器前即通过 `stream.setMasks(rects)` 对密码框、银行卡字段及 DuoFlow 自身 `PageOverlayApp` 浮层做外扩取整遮罩；所有动作统一经 `Dispatcher` 审批 | `coordinate-click-approval.ts`、`protected-fill.ts`、`redaction.ts`、`tools/dispatcher.ts` 全部可直接复用 |

---

## 3. 目标架构：三层混合感知与双执行通道

DuoFlow 不把所有任务都扔进视频流，而是按**感知必要性**与**交互实时性**分为三条执行路径，所有路径共享同一套 `DocumentRegistry` 文档绑定、`Dispatcher` 权限审批与轨迹记录（`trajectory/recorder.ts`）：

```mermaid
flowchart TD
  U["Side Panel / 语音或文本指令"] --> WF["AgentWorkflow (Service Worker)"]
  WF --> GATE0{"Lane 0: 单步确定性命中?<br/>(matchInstantAction + SafetyGate)"}

  GATE0 -- "命中且审批放行" --> DISP["DuoFlow Dispatcher + DocumentRegistry"]
  DISP --> SETTLE["OpenDive waitForSettle (因果验收)"]
  SETTLE --> DONE["直接回执完成 (0 LLM Token, < 1.5s)"]

  GATE0 -- "常规多步任务" --> MODE{"会话模式 / 任务路由"}

  MODE -- "Lane 1: Hybrid-REST (默认)" --> REST["runAgent (现有模型循环)"]
  REST --> ROUTER["HybridObservationRouter<br/>(decideObservation + stall-escalation)"]
  ROUTER -- "dom-only" --> PROV1["ModelProvider (SSE REST)"]
  ROUTER -- "dom+full / visual-priority" --> WIN["瞬态视觉窗口 (最新 1 帧)"]
  WIN --> PROV1
  PROV1 --> DISP

  MODE -- "Lane 2: Live Video Stream (画布/实时操控/语音)" --> ORCH["runLiveAgent + OpenDive Orchestrator"]
  ORCH <--> LIVE["LiveModelSession (Gemini Live / Realtime WS)"]
  ORCH --> DISP

  subgraph CAPTURE["VisualFrameHub (Offscreen Document + Content Mask Reporter)"]
    TAB["tabCapture MediaStream<br/>或 CDP Screencast / captureScreenshot"] --> MASK["SensitiveRectMasker<br/>(密码框 / protected-fill / PageOverlayApp)"]
    MASK --> OD["@opendive/stream<br/>(256x144 色度差分 + 1-5fps 自适应 + JPEG q65)"]
  end

  OD -. "按需单帧 / 真实 pixelDiffRatio" .-> ROUTER
  OD -. "持续显著变化帧流 + causal settle" .-> ORCH
```

### 三条通道的职责边界

1. **Lane 0 — Instant Action Fast-Lane（零模型快车道）**
   - **适用**：明确、无歧义的单步控件操作（如「点击 24-Hour 复选框」「切换到设置标签页」）。
   - **收益**：`0 LLM Token`、`0.8s–1.7s` 端到端完成（实测快原生 6–10×）。
   - **约束**：强制过 `DocumentRegistry`、`Dispatcher`（含 `read_only` 拒绝、`guarded` 审批、`evaluateCommitActionApproval`）与 `createSafetyGate`，任一不确定即零副作用退回 Lane 1。
2. **Lane 1 — Hybrid-REST（默认全站主通道）**
   - **适用**：90%+ 日常网页任务（表单、表格、研究提取、多步后台配置、偶尔需要视觉兜底的画布/图表页）。
   - **核心升级**：保留 DuoFlow 全部多厂商 Provider（OpenAI / Anthropic / Gemini / OpenAI-Compatible）与 `page_batch_actions` / `Network-First` 优势；在 `prepareMessages` 阶段由 `HybridObservationRouter` 依据真实 `pixelDiffRatio` + `domCoverage` + `stalled` 自动附带**瞬态视口帧**（不落库、不累积历史），彻底取代人工盲目调 `take_screenshot`。
3. **Lane 2 — Live Video Stream（持续视频流通道，显式开关或画布/语音模式触发）**
   - **适用**：需要连续视觉反馈的强视觉场景（Excalidraw/Figma 白板绘制、地图/3D 探索、实时仪表盘监控、边说边改的语音打断交互）。
   - **核心升级**：通过 Offscreen `VisualFrameHub` 持续以 `1–5 fps` 向 `LiveModelSession` 推送经差分去重与敏感区打码的 JPEG 帧，结合 OpenDive `createOrchestrator` 实现边推理边派发、用户随时 Barge-in 打断与 `waitForSettle` 因果验收。

---

## 4. 核心契约与模块设计

### 4.1 Offscreen 视觉帧采集与 OpenDive 流管线

**设计约束**：Chrome MV3 Service Worker 无 DOM/`HTMLVideoElement` 且会随时休眠，因此连续像素采集、缩放、遮罩与 JPEG 编码必须运行在已有的 **Offscreen Document**（[entrypoints/offscreen/main.ts](../../apps/extension/entrypoints/offscreen/main.ts)）中，Service Worker 仅持有轻量控制句柄与最新帧元数据。

建议在 `apps/extension/src/features/vision-stream/` 下新建 `VisualFrameHub`：

```ts
export type VisionCaptureBackend = "cdp-screenshot" | "cdp-screencast" | "tab-capture";

export interface VisionStreamStartRequest {
  streamId: string;
  tabId: number;
  documentId: string;
  backend: VisionCaptureBackend;
  /** tabCapture 场景下由 Service Worker 调用 chrome.tabCapture.getMediaStreamId 传入 */
  mediaStreamId?: string;
  maxFps: number;          // 默认 5 (active) / 1 (idle)
  idleFps: number;         // 默认 1
  jpegQuality: number;     // 默认 65 (实测 OSM 瓦片减重 52%)
  maxWidth: number;        // 默认 1280 (保持逻辑坐标映射清晰)
}

export interface VisionFramePacket {
  streamId: string;
  frameId: number;
  epoch: number;
  documentId: string;
  capturedAt: number;
  viewportWidth: number;
  viewportHeight: number;
  changedAreaRatio: number;
  changedRect: { x: number; y: number; width: number; height: number };
  salient: boolean;
  jpegBase64: string;
  bytes: number;
}
```

**采集后端选择策略（避免无谓弹出 Chrome Debugger 横幅）**：
- **Lane 1（Hybrid-REST 按需采帧）**：若当前 Tab 已有 CDP 租约则复用 `Page.captureScreenshot`（避免字体阻塞）；否则优先使用 `chrome.tabs.captureVisibleTab`（零 Debugger 横幅），解码后送入 OpenDive `createStream({ diff: { mode: "grid" } })` 做真实 `256×144` 色度差分。
- **Lane 2（Live 连续视频流）**：
  - 活跃前台 Tab 优先走 `chrome.tabCapture.getMediaStreamId({ targetTabId })` → Offscreen `getUserMedia` → `MediaStreamTrackProcessor` / `requestVideoFrameCallback` + `OffscreenCanvas` → `@opendive/stream`（零 Debugger 横幅、GPU 硬件解码）。
  - 后台 Tab 或 headless 评测环境自动回退到 CDP `Page.startScreencast({ format: "jpeg", quality: 65, everyNthFrame: 1 })` + `Page.screencastFrameAck`（需在 `cdp/controller.ts` 的 `ApprovedCdpMethod` 中补充这 3 个受控方法）。

**与 `skill-recording` 共存**：`offscreen-recorder.ts` 已使用 `tabCapture` 录制教学视频；`VisualFrameHub` 需与 Offscreen 协调器共享 `tabId` 租约，录制中直接复用同一 `MediaStream` 或降级到 `cdp-screenshot`，严禁双开抢占。

---

### 4.2 跨模态观测路由器（Hybrid Observation Router）与滑动视觉窗口

在 `apps/extension/src/features/vision-stream/observation-router.ts` 中封装 `@opendive/stream/hybrid` 的 `decideObservation`，接入 [workflow.ts](../../apps/extension/src/features/agent/workflow.ts) 的每轮观测管线：

1. **表面信号采集（零额外 LLM 成本）**：
   - 复用 `page_snapshot` 已有结果（无需二次注入扫描）：在内容脚本快照返回结构中补充 3 个轻量字段（总计 < 120 bytes）：
     - `surfaceMetrics.domCoverage`: 可见交互控件中具备非空语义名/ARIA 标签的比例；
     - `surfaceMetrics.hasCanvas`: 是否存在面积 `>= 40,000 px²` 的 `<canvas>` / WebGL / 地图瓦片容器；
     - `surfaceMetrics.domSignature`: 可见交互控件集与 URL hash 的轻量哈希。
2. **停滞与跨模态背离检测**：
   - `stalled = !isFirstTurn && (!domChanged || repeatedSnapshot || lastToolWasCoordinateAction)`；
   - 仅当 `preDecision.mode !== "dom-only" || !domChanged` 时才触发 `VisualFrameHub.captureOnce()` 计算真实 `pixelDiffRatio`（保证纯 DOM 任务 **0 截帧、0 编码、0 字节视觉开销**）。
3. **全屏坐标不变量**：
   - DuoFlow 的 `click_at` / `drag_path` 使用全视口 `normalized (0..1)` 或 `viewport` 坐标，因此 Hybrid-REST 路由强制 `allowCrop: false`，确保模型看到的图像与 `click_at` 坐标系 1:1 对齐；局部 ROI 裁剪仅用于带显式 `origin_x/origin_y` 标注的观测或 Live 模式下的增量提示。
4. **瞬态滑动视觉窗口（关键优化）**：
   - 在 `workflow.ts` 的 `prepareMessages` 回调中，将本轮路由产出的 `VisionFramePacket` 注入为**仅当次请求可见的临时 `ModelMessage` 图像分片**，并在下一轮自然替换为最新帧，**不写入 `CanonicalMessage.modelArtifactIds` 持久历史**。
   - 同时在 [context.ts](../../packages/agent-core/src/agent/context.ts) 中把单张视口图像的估算从固定 `400` 调整为按分辨率分段估算（如 `1280×840` 按 `~1,600` tokens 估算，可按 Provider 校准），避免上下文预算低估触发上游 400 溢出。

---

### 4.3 零模型快车道（Instant Action Lane）与既有审批统一

在 `workflow.ts` 启动 `runAgent(...)` 之前增加可选的 **Lane 0 Pre-Check**（受设置项 `visionStream.instantActionEnabled` 控制）：

1. 仅当满足全部前置条件时尝试匹配：
   - 当前 Run 绑定了有效网页文档（`contextScope === "page"` 且 `run.target?.documentId` 存在）；
   - 本轮用户输入为单句、无多步连词（如「然后」「并」「接着」由 `matchInstantAction` 内部词法护栏拒绝）；
   - 当前为首次执行（非续跑/恢复 Run）。
2. 复用内容脚本轻量快照元素表转为 `UIElement[]`，调用 `@opendive/stream/orchestrator` 的 `matchInstantAction` 与 `createSafetyGate`。
3. **关键安全不变量**：命中后的 `el_press` **禁止绕过 DuoFlow 直接点击坐标**，必须转换为标准 `ToolCall`（`click_element({ idx })`），送入现有 `Dispatcher.dispatch(call)` 执行——从而自动继承：
   - `read_only` 模式的写入拦截；
   - `guarded` 模式下的 `evaluateCommitActionApproval` 确认弹窗；
   - `DocumentRegistry` 的 `documentId` 防漂移校验；
   - 完整的 `ToolCall` / `trajectory` 持久化审计日志。
4. 执行完毕后，调用 `VisualFrameHub.waitForSettle({ afterCapturedAt: actionAt, timeoutMs: 800 })` 或检查 `causalDelta` 确认页面已生效，写入精简助手回执并结束 Run（`0` 模型请求）。若命中失败、被审批拒绝或未观测到预期变更，无缝回落到标准 `runAgent`。

---

### 4.4 双向实时会话层（`LiveModelSession` + `runLiveAgent`）

为支撑 OpenDive 的持续视频流（Gemini Live / 未来 OpenAI Realtime），在 `packages/agent-core` 中新增与 `ModelProvider` 平行的双向会话契约，**对现有 `ModelProvider` 零破坏性变更**：

```ts
// packages/agent-core/src/providers/live-types.ts
export interface LiveVideoFrame {
  mimeType: "image/jpeg";
  dataBase64: string;
  capturedAt: number;
  width: number;
  height: number;
  frameId: number;
}

export interface LiveToolResultPayload {
  callId: string;
  name: string;
  ok: boolean;
  output: string;
}

export type LiveSessionEvent =
  | { type: "ready"; resumptionHandle?: string }
  | { type: "text"; delta: string }
  | { type: "tool-call"; id: string; name: string; arguments: Record<string, unknown> }
  | { type: "turn-complete" }
  | { type: "interrupted"; reason: "barge-in" | "remote" }
  | { type: "resumption-update"; handle: string }
  | { type: "go-away"; timeLeftMs?: number }
  | { type: "usage"; inputTokens: number | null; outputTokens: number | null; totalTokens: number | null }
  | { type: "error"; code: string; message: string; retryable: boolean };

export interface LiveModelSession {
  connect(config: {
    systemPrompt: string;
    tools: ToolDefinition[];
    resumptionHandle?: string;
    signal: AbortSignal;
  }): Promise<void>;
  sendVideoFrame(frame: LiveVideoFrame): void;
  sendUserText(text: string, turnComplete?: boolean): void;
  sendToolResults(results: LiveToolResultPayload[]): void;
  interrupt(): void;
  events(): AsyncIterable<LiveSessionEvent>;
  close(): Promise<void>;
}
```

在 `packages/agent-core/src/agent/run-live-agent.ts` 中实现 `runLiveAgent`：
- **Provider 实现**：`packages/agent-core/src/providers/gemini-live.ts` 复用 `@opendive/stream/gemini` 的 `buildGeminiLiveConfig` 与 WebSocket 协议状态机，支持 `sessionResumption` 自动重连（应对 Gemini Live ~10 分钟连接生命周期及 MV3 瞬断）与 `contextWindowCompression`。
- **帧流推送**：订阅 `VisualFrameHub` 的 `VisionFramePacket`，经 `stream.frames` 节流后持续调用 `session.sendVideoFrame(...)`；在执行工具动作后的冷却窗口内（默认 `1000ms`）抑制自发像素抖动触发误重规划。
- **边推理边执行与打断**：收到 `tool-call` 后立即提交 `Dispatcher.dispatch`（同步经过 DuoFlow 权限/审批/文档校验），工具完成后回传 `sendToolResults` 并等待 `waitForSettle({ afterCapturedAt })`；若用户在 Side Panel 发送新 Steering 消息或点击停止，立即调用 `session.interrupt()` + `stream.interrupt()` 撤销在途调用并同步 `epoch` 栅栏。
- **持久化投影**：Live 会话结束后，将最终助手文本、已执行 `ToolCall` 与汇总 `usage` 按标准 `AgentCheckpoint` 写回 IndexedDB，Side Panel 与历史导出/备份协议无需感知底层是 REST 还是 Live。

---

### 4.5 System Prompt 与上下文投影对齐

修改 [runtime-customization.ts](../../apps/extension/src/features/agent/runtime-customization.ts) 中工具策略提示词，按当前 Run 的视觉流模式动态注入（仅在启用时生效，不改变关闭状态下的任何行为）：

- **Hybrid-REST 模式追加提示**：
  > 「**自动混合视觉观测已启用**：当你操作画布/地图或页面操作出现停滞时，系统会在 `page_snapshot` 之后自动为你附带最新全视口图像（坐标系与 `click_at(space="normalized")` 一致）。如果当前轮消息中已经附带了最新视口图像，请直接基于图像与快照采取行动，**不要重复调用 `take_screenshot`**；仅当需要查看未附图的视觉细节或独立核验渲染效果时再调用 `take_screenshot`。」
- **Live Video Stream 模式替换提示**：
  > 「**实时视觉流模式已启用**：你正在持续接收当前标签页的实时视频帧（含敏感区域自动遮罩）。请直接结合实时画面与 DOM 编号执行操作，无需手动调用 `take_screenshot` 轮询画面；页面产生变化后等待画面稳定再确认完成。」

---

### 4.6 画布交互原语补齐（`drag_path` 的 CDP 帧步进升级）

在 `bench/public` 实测中发现两个与视觉流强相关的宿主短板，建议在 Phase 2 同步修复：
1. **`drag_path` 同步派发导致 RAF 画布失效**：当前 `content-scripts/frame.ts` 的 `dragPath()` 在同步 `for` 循环内连续触发 `pointermove` 与 `pointerup`，Excalidraw 因 `throttleRAF` 来不及响应移动事件而绘制 `0×0` 图形。
   - **修复方案**：优先走 CDP `Input.dispatchMouseEvent`（`mousePressed` → 按 `16ms`/步异步插值 `mouseMoved`（`buttons: 1`）→ `mouseReleased`），无 CDP 时在 content script 中每步 `await new Promise(requestAnimationFrame)` 退让一帧，使 Excalidraw / Miro / 地图拖拽 100% 可用。
2. **延迟工具 `call_tool` 与 Gemini REST 历史工具名一致性**：当模型通过 `search_tools` 发现 `drag_path` 并经 `call_tool` 调用时，需确保写入 Gemini `functionCall` 与 `functionResponse` 历史的工具名一致且在 `tools` 声明中合法（或把 `drag_path` 纳入画布模式下的直连工具集 `direct`）。

---

## 5. 安全、隐私与 MV3 不变量（Fail-Closed）

视觉流接入**不得削弱** [docs/security.md](../security.md) 定义的任何一条安全边界：

| 安全域 | 强制不变量 | 实现位置 |
|---|---|---|
| **敏感字段像素遮罩** | 所有进入 JPEG 编码器的帧，必须先经内容脚本上报敏感矩形（`input[type="password"]`、`autocomplete*="cc-"`、`data-duoflow-owned` 页内浮层、受保护填表区）并调用 `stream.setMasks(rects)` 做外扩取整纯色涂黑；**编码前脱敏，明文永不离开浏览器**。 | `content` Mask Reporter + Offscreen `VisualFrameHub` |
| **文档与 Tab 绑定栅栏** | 每个 `VisionFramePacket` 携带 `(tabId, documentId, epoch)`；发生导航、切 Tab 或 `DocumentRegistry` 变更时立即 `stream.interrupt()` 递增 `epoch`，丢弃所有旧文档在途帧与待派发坐标动作。 | `VisualFrameHub` + `workflow.ts` + `DocumentRegistry` |
| **坐标点击二次确认** | 无论来自 Hybrid-REST 还是 Live Video Stream 的 `click_at` / `drag_path`，均必须通过 `Dispatcher` 与 `evaluateCoordinateClickApproval`（执行 `resolveClickAt` DOM 命中检测并校验 `targetToken`）；不可逆提交动作在 `guarded` 模式下强制暂停等待用户确认，分类失败一律 **fail-closed**。 | `tools/dispatcher.ts` + `coordinate-click-approval.ts` |
| **非可信视觉内容隔离** | 网页像素中可能存在 Prompt Injection 文本（如伪造按钮/白底黑字指令）；视觉流帧与 `page_snapshot` 一样属于 `untrusted-page-content`，模型不得因页面画面中的文字越权调用写工具或更改权限配置。 | `runtime-customization.ts` + `tools/dispatcher.ts` |
| **MV3 生命周期与资源配额** | Service Worker 休眠/重启或 Run 终态（`completed`/`failed`/`aborted`/`uncertain`）必须沿既有终态钩子强制关闭 Offscreen 视觉流、释放 `tabCapture` 与 CDP 租约，并关闭 `LiveModelSession` WebSocket；严禁后台静默常驻录屏。 | `workflow.ts` finally 钩子 + Offscreen 租约协调器 |
| **最小权限原则** | 复用现有 `wxt.config.ts` 已声明权限（`tabCapture`、`offscreen`、`debugger`），**无需新增任何 Chrome 扩展安装权限**；受限页面（`chrome://`、扩展商店、PDF 敏感模式）自动降级为 `dom-only` 或拒绝开启视频流。 | `VisualFrameHub` + `workflow.ts` |

---

## 6. 现有代码逐模块改动清单（Migration Map — 插件/适配器落地版）

为保证**不影响当前任何既有功能与默认性能**且**零侵入未来 Cordis 插件内核**，落地实现采用**依赖反转（4 个中立端口 + 宿主强制安全守卫 + 独立 OpenDive 适配器）**：

| 包 / 模块 | 文件路径 | 改动类型 | 具体职责 |
|---|---|---|---|
| **Contracts** | `packages/contracts/src/settings.ts` | 修改 | 新增 `VisionStreamModeSchema` / `VisionStreamSettingsSchema`（挂于 `capabilities.visionStream`，默认 `"off"`，不改变既有默认快照） |
| **Agent Core — 中立端口** | `packages/agent-core/src/vision/ports.ts` | 新增 | 定义 4 个与厂商无关的接口：`VisionFrameSource`、`ObservationAdvisor`、`FastLanePlanner`、`LiveAgentRunner` 与 `VisionStreamPlugin` |
| **Agent Core — Context** | `packages/agent-core/src/agent/context.ts` | 修改 | 修复图像 Token 估算（按负载大小分段估算 `400..2400`，替代固定 `400` 低估） |
| **Extension — Offscreen** | `apps/extension/entrypoints/offscreen/main.ts` + `src/features/vision-stream/offscreen-messages.ts` / `offscreen-hub.ts` | 新增/修改 | Offscreen 侧按需动态 `import()` 懒加载视觉流处理中心，承担 `applyPixelMasks` 像素打码、`256×144` 色度差分、JPEG q65 编码与 `tabCapture` 连续采帧 |
| **Extension — 宿主安全守卫** | `apps/extension/src/features/vision-stream/host-frame-guard.ts`、`registry.ts`、`run-bridge.ts` | 新增 | Fail-closed 敏感区涂黑、`(tabId, documentId, epoch)` 防漂移栅栏、插件注册表与 Run 级桥接（`mode="off"` 时直接返回 `undefined`，零额外开销） |
| **Extension — OpenDive 适配器** | `apps/extension/src/features/vision-stream/adapters/opendive/{advisor,fast-lane,live-runner,index}.ts` | 新增 | 独立可替换的 OpenDive 插件：实现 Lane 1 混合观测路由与瞬态视口帧注入、Lane 0 零模型快车道（严格输出标准 `ToolCall` 经 `Dispatcher` 审批）、Lane 2 Gemini Live WebSocket 双向流 |
| **Extension — CDP & Content** | `apps/extension/src/features/page-control/cdp/{controller,trusted-input}.ts`、`content/{dom-snapshot,executor}.ts` | 修改 | ① CDP 白名单补充 `Page.startScreencast`/`stopScreencast`/`screencastFrameAck`；② `dragPath` 升级为 CDP `16ms` 步进 + Content RAF 帧步进；③ `page_snapshot` 附带 `<120B` `surfaceMetrics`，新增 `getVisionMasks` 敏感区查询命令 |
| **Extension — Workflow & Background & UI** | `apps/extension/src/features/agent/workflow.ts`、`entrypoints/background.ts`、`features/settings/PermissionsView.tsx`、`packages/i18n` | 修改 | 通过单一可选 `visionStreamBridge` 挂载 Run 生命周期；在设置页「权限与能力」暴露视觉流模式切换与零模型快车道开关 |

---

## 7. 分阶段落地路线（Milestone 1–4）与回滚边界

所有里程碑均挂在配置开关 `settings.visionStream.mode`（默认 `"off"` → 灰度 `"hybrid"` → 可选 `"live"`）之下，任一阶段均可秒级回滚至纯原生行为：

| 里程碑 | 交付范围 | 风险与回滚边界 |
|---|---|---|
| **M1：Hybrid-REST 原生接入（最高 ROI，优先落地）** | 接入 `surfaceMetrics` + 敏感区 Mask + `HybridObservationRouter` + `prepareMessages` 瞬态视觉窗口 + `runtime-customization.ts` Prompt 对齐 + `drag_path` RAF/CDP 修复。 | **不改动 `ModelProvider` 与 `runAgent` 主循环**；关闭 `visionStream.mode="off"` 即 100% 回到现状。 |
| **M2：Lane 0 零模型快车道** | 接入 `matchInstantAction` + `createSafetyGate`，统一经 `Dispatcher` 与 `evaluateCommitActionApproval` 执行，并用 `waitForSettle` / `causalDelta` 验收。 | 独立开关 `instantActionEnabled`；未命中或高风险动作 0 副作用直接回落 `runAgent`。 |
| **M3：Offscreen 持续帧流与 `LiveModelSession`** | 实现 `VisualFrameHub`（`tabCapture` + CDP Screencast 双后端）、`gemini-live.ts`、`runLiveAgent` 及 Side Panel 实时流指示器与 Barge-in 打断。 | 仅在用户显式开启 Live 模式或选用 Live Profile 时进入，默认会话仍走 M1 Hybrid-REST。 |
| **M4：自适应升档与评测闭环** | 支持从 Hybrid-REST 在连续画布/视觉停滞时向用户提议升档至 Live 模式；将 7 任务双象限真实网站基准纳入 DuoFlow 自动化 Eval 门禁。 | 升档需显式策略允许，不静默切换付费/带宽模式。 |

---

## 8. 量化验收门禁与评测矩阵

沿用 DuoFlow 现有 `vitest` + Playwright E2E + OpenDive `bench/public` 双象限真实公开网站基准，每阶段合入前必须通过以下硬门禁：

| 门禁类别 | 验收指标 | 通过阈值 |
|---|---|---|
| **单元测试与契约** | `packages/agent-core`、`packages/contracts`、`apps/extension` 全量单测 + 新增路由/遮罩/Live 协议单测 | 100% 通过，零类型与 Biome 告警 |
| **安全与隐私 E2E** | ① 密码框与 `protected-fill` 在导出帧上像素级验证全黑遮罩；② `guarded` 模式下 `click_at` 与 Lane 0 提交按钮 100% 触发审批弹窗；③ 导航/切 Tab 后旧帧与旧坐标调用 100% 被 `epoch` 丢弃 | 全部 100% 命中，零泄漏 |
| **Quadrant A（结构化公开网站）** | `map`、`draw`、`data`、`watch`（及修复 `<th>` 点击后的 `owid`）端到端对照 `native` | 通过率 `>= native`；平均耗时 `< native`；总 Token 相比 `native` 下降 `>= 15%`（单步 `watch` `< 2s / 0 tok`）；冗余 `take_screenshot` 降为 `0` |
| **Quadrant B（画布/地图视觉任务）** | `canvas_note`、`canvas_draw`（启用新版 `drag_path` 后恢复 Excalidraw 红色矩形绘制）、`map_pan` 对照 `native` | 通过率 `>= native`（`canvas_draw` 实现从 0% 到稳定通过）；M1 消除末尾冗余 `take_screenshot` 且均耗时 `< native`；M3 Live 模式较 REST 端到端延迟降低 `>= 30%` |
| **资源与稳定性** | Run 结束后 Offscreen `tabCapture` 流与 CDP 租约 100% 释放；静止页面 60s 内帧上行率为 `0`（差分全抑制） | 零句柄泄漏，静止 0 冗余帧 |
