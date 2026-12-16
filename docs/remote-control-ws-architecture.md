# Remote Control WebSocket 架构升级方案与改动评估

> **文档状态**：Historical Design Proposal（已于 `v0.90.0` 实施落地，现行实现综述见 [docs/architecture.md](architecture.md)）。

## 1. 背景与现状痛点

`apps/server` 与扩展端的 Remote Control 最初源自 Tampermonkey 油猴脚本时代的约束：脚本运行在各标签页隔离沙箱中、缺少统一的常驻后台，且受站点 CSP 与跨域限制，因此采用了**按 Tab 独立发起 HTTP 轮询**的设计。

迁移到原生 Chrome 扩展（MV3）后，所有标签页与 `DocumentRegistry` 已由 Background Service Worker 统一汇聚，继续沿用旧传输模型存在以下痛点：

1. **连接按 Tab 乘法放大**：[`RemoteControlClient.pull`](../apps/extension/src/features/remote-control/client.ts) 目前对每个注册 Tab 分别发起 `POST /remote-control/pull`，每次全量携带 `recentConversations`。
2. **任务延迟高**：[`pollContinuously`](../apps/extension/src/features/remote-control/client.ts) 默认轮询间隔 20 秒，外部 Agent 下发任务或取消指令存在秒级到数十秒级延迟。
3. **缺少过程流与终态结果回传**：扩展在 [`RemoteControlCoordinator`](../apps/extension/src/features/remote-control/coordinator.ts) 中上报 `completed` 时未携带最终文本 `result`，且无法实时推流中间过程。
4. **外部 Agent 缺少会话只读入口**：目前只能从 `GET /remote-control/clients` 看到每个 Tab 最近 20 条会话的摘要，无法按需查询完整会话历史或实时订阅任务输出。

---

## 2. 目标架构

**核心原则**：**保留现有状态机与安全边界（`documentSequence`、`claimToken`、`executionToken`、`/navigate` + `/resume` 许可、本地持久 Outbox），仅将传输层从“Per-Tab HTTP 轮询”升级为“Per-Client WebSocket 复用通道”，并保留 HTTP 作为降级兜底。**

```mermaid
flowchart LR
  ExtAgent["外部 Agent / 脚本"] -- "HTTP REST + SSE" --> Server["apps/server (Fastify + ws)"]
  Server <-- "1 Client = 1 WebSocket (鉴权/心跳/增量同步/RPC)" --> SW["Chrome Extension Background SW"]
  SW --> DocReg["DocumentRegistry / Tabs"]
  SW --> Workflow["AgentWorkflow / IndexedDB"]
```

### 2.1 连接与保活策略
- **单一复用连接**：每个浏览器扩展实例（`clientId`）与 Server 建立一条 WebSocket 连接（`/duoflow/api/remote-control/ws`），连接成功后做一次全量 `endpoints` 同步，后续仅推送 Tab/Document 增量变更。
- **MV3 Service Worker 保活**：利用 Chrome 116+ 对 Service Worker 中活跃 WebSocket 的保活机制，每 20~25s 收发一次 `ping/pong` 心跳。
- **Alarm 兜底与降级**：保留现有的 `chrome.alarms`（`handleAlarm()`）用于断线重连检查与本地 Outbox 补报；若环境反向代理不支持 WebSocket，自动回退到现有 HTTP `/pull` 模式。

---

## 3. WebSocket 协议帧设计（草案）

所有消息采用 JSON 文本帧，包含统一信封字段：`{ type, id?, payload, ts }`。

### 3.1 扩展 → Server（上行）

| `type` | 用途 | 关键 `payload` 字段 |
| :--- | :--- | :--- |
| `client.hello` | 首帧登记客户端与全量在线 Tab | `{ clientId, clientName, endpoints[] }` |
| `endpoint.upsert` | 新增或更新单个 Tab/Document 状态 | `{ endpoint }` |
| `endpoint.remove` | 标签页关闭或文档销毁时增量注销 | `{ clientId, tabId, documentId? }` |
| `task.accept` | 认领任务并换取 `executionToken`（等价 `/accept`） | `{ taskId, claimToken, clientId, tabId, documentId, convId }` |
| `task.event` | 上报状态跃迁与终态结果（含 `result`） | `{ taskId, executionToken, sequence, type, result?, error? }` |
| `task.delta` | （可选二期）流式上报中间文本/工具事件 | `{ taskId, executionToken, kind, data }` |
| `rpc.result` | （可选二期）响应 Server 发起的只读查询 RPC | `{ requestId, ok, data?, error? }` |
| `ping` | 心跳保活 | `{}` |

### 3.2 Server → 扩展（下行）

| `type` | 用途 | 关键 `payload` 字段 |
| :--- | :--- | :--- |
| `server.welcome` | 握手确认与协商心跳周期 | `{ heartbeatMs, serverVersion }` |
| `task.dispatch` | 实时派发匹配该客户端的 `queued` 任务 | `{ task, claimToken }` |
| `task.cancel` | 实时下发取消指令 | `{ taskId, executionToken, tabId }` |
| `task.ack` | 确认 `task.accept` / `task.event` 结果 | `{ requestId, ok, task?, executionToken?, error? }` |
| `rpc.call` | （可选二期）按需查询本地会话列表或消息历史 | `{ requestId, method, params }` |
| `pong` | 心跳响应 | `{}` |

### 3.3 面向外部 Agent 的接口增强
1. **完整结果回传**：扩展在任务完成时提取最后一条 Assistant 输出写入 `result`，外部 Agent 调用 `GET /remote-control/tasks/:taskId` 即可直接拿到结果。
2. **任务流式订阅（SSE）**：新增 `GET /remote-control/tasks/:taskId/stream`，向外部 Agent 实时推送 `running` / `delta` / 终态事件，消除外部轮询。
3. **按需会话查询（二期 RPC）**：新增 `GET /remote-control/clients/:clientId/conversations` 与 `GET /remote-control/clients/:clientId/conversations/:convId`，由 Server 通过 WS `rpc.call` 向扩展实时查询 IndexedDB 后返回。

---

## 4. 改动范围评估

按分层与优先级拆分为两个阶段，均**不破坏现有 HTTP Remote Control 兼容性**：

### Phase 1：传输层 WS 化 + 终态 `result` 回传（核心改造）

| 包 / 模块 | 目标文件 | 改动内容 |
| :--- | :--- | :--- |
| **Contracts** | [`packages/contracts/src/remote-control.ts`](../packages/contracts/src/remote-control.ts) | 新增 WS 上行/下行帧 Zod Schema、消息类型导出。 |
| **Server 入口** | [`apps/server/src/app.ts`](../apps/server/src/app.ts) | 利用已内置的 `ws`（`8.21.3`）处理 `/duoflow/api/remote-control/ws` 的 HTTP `upgrade`，复用现有 `authenticator` 鉴权与 `tenantFor(user)` 多租户隔离。 |
| **Server 协调器** | [`apps/server/src/remote-control/endpoint-registry.ts`](../apps/server/src/remote-control/endpoint-registry.ts) | 支持按 `clientId` 绑定单条 WS 连接下的多个 Tab/Document；WS 断开时清理关联在线态，保留 TTL 兜底。 |
| **Server 协调器** | [`apps/server/src/remote-control/task-coordinator.ts`](../apps/server/src/remote-control/task-coordinator.ts) | `create` / `cancel` 时优先通过活跃 WS 连接实时推送，无 WS 连接时保留在队列等待 HTTP `/pull`。 |
| **Server 路由** | [`apps/server/src/http/routes/remote-control-routes.ts`](../apps/server/src/http/routes/remote-control-routes.ts) | 注册 WS 网关处理器；可选新增 `GET /tasks/:taskId/stream`（SSE）。 |
| **Extension 传输** | `apps/extension/src/features/remote-control/ws-client.ts`（新建）与 [`client.ts`](../apps/extension/src/features/remote-control/client.ts) | 实现 `RemoteControlTransport` 接口的 WS 客户端：连接管理、增量同步、25s 心跳、指数退避重连与 HTTP 降级开关。 |
| **Extension 协调器** | [`apps/extension/src/features/remote-control/coordinator.ts`](../apps/extension/src/features/remote-control/coordinator.ts) | 接入 WS Transport；新增增量 `upsertTab/removeTab`；在 `completeExecution` 时提取最终回答文本填充 `result`。 |
| **Extension 后台** | [`apps/extension/entrypoints/background.ts`](../apps/extension/entrypoints/background.ts) | 在 `DocumentRegistry` 变更与 `tabs.onRemoved` 处触发增量同步，保留 `handleAlarm` 作为重连与 Outbox 兜底。 |
| **测试** | `apps/server/test/remote-control/`、`apps/extension/src/features/remote-control/*.test.ts` | 补充 WS 握手鉴权、断线清理、实时派发与降级回退测试。 |

### Phase 2：外部 Agent 会话查询与流式过程（可选增强）

- 在 Server 增加 `GET /remote-control/clients/:clientId/conversations` 等只读 REST 路由，通过 WS `rpc.call` 透传到扩展。
- 在扩展 `RemoteControlCoordinator` 中挂载只读会话查询处理器（读取本地 `database.conversations` / `messages`），并将 `AgentWorkflow` 的运行事件流式转发到 `task.delta`。

---

## 5. 风险与注意事项

1. **鉴权安全**：浏览器原生 `WebSocket(url)` API 无法自定义 `Authorization` 请求头；因此不能把长期静态 Token 拼在 URL Query 中（防止进入代理/访问日志）。推荐方案：**先通过带 Header 的 HTTP `POST /remote-control/ws-ticket` 换取一次性的短效 Ticket（TTL 30s），再用该 Ticket 建立 WS 连接**；或者在连接建立后的首帧 `client.hello` 中携带鉴权凭据并在超时前校验。
2. **反向代理超时**：Nginx/Caddy 等默认空闲 WS 超时通常为 60s，扩展侧 20~25s 心跳可同时覆盖代理保活与 MV3 Service Worker 保活。
3. **跨页面跳转（`navigate` / `resume`）**：多 Tab 共享同一条 WS 连接后，原有基于 `documentId` 与 `documentSequence` 的防旧文档抢占逻辑必须继续在每条 Tab 上独立校验。
