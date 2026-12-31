# WebSocket 双工协议与架构（Remote Control & Admin Console）

> **文档状态**：Current Reference（按当前主干代码核对，涵盖扩展远控通道 `/duoflow/api/remote-control/ws` 与管理控制台通道 `/duoflow/api/console/ws`；全局架构综述见 [docs/architecture.md](architecture.md)，安全边界见 [docs/security.md](security.md)）。

## 1. 架构总览

`apps/server` 同时提供两条基于 `ws` 的全双工 WebSocket 通道，均按 `authenticator` / `consoleSessions` 进行租户隔离：

1. **扩展远控通道（Extension Remote Control WS）**：`GET /duoflow/api/remote-control/ws`（Upgrade）
   - 每个浏览器扩展实例（`clientId`）复用单一长连接，承载端点同步、任务实时派发与取消、流式增量输出、19 项双向 `rpc.call` 及按需实时运行遥测（`telemetry.events`）。
   - 保留原有状态机与安全边界（`documentSequence`、`claimToken`、`executionToken`、`/navigate` + `/resume`、本地持久 Outbox），不支持 WS 时可自动降级至 HTTP `/pull`。
2. **管理控制台通道（Admin Console WS）**：`GET /duoflow/api/console/ws`（Upgrade）
   - 控制台浏览器页面复用单一连接，通过主题订阅（`subscribe` / `unsubscribe`）接收设备、任务、轨迹、基准评测与实时运行轨迹的增量推送。
   - 当租户下至少有一个控制台连接订阅了 `live-runs` 或 `live-run:<runId>` 时，Server 自动向该租户的在线扩展连接下发 `telemetry.watch { enabled: true }`；当最后一个观察者取消订阅或断开时下发 `enabled: false` 并清理未观察缓存。

```mermaid
flowchart LR
  Console["Admin Console (ws-client.js)"] <-- "/duoflow/api/console/ws (Cookie/Bearer + Topics)" --> ConsoleGW["console-ws-gateway.ts"]
  ConsoleGW <--> Bus["console-events.ts (ConsoleEventBus)"]
  ExtAgent["外部 Agent / MCP / A2A"] -- "HTTP REST + SSE" --> Routes["remote-control-routes.ts"]
  Routes <--> Coord["task-coordinator.ts"]
  Coord --> Bus
  Coord <--> RemoteGW["ws-gateway.ts"]
  Bus <--> RemoteGW
  RemoteGW <-- "/duoflow/api/remote-control/ws (ws-ticket + 1 Client = 1 WS)" --> SW["Chrome Extension SW"]
```

---

## 2. 扩展远控通道（`/duoflow/api/remote-control/ws`）

实现位置：[ws-gateway.ts](../apps/server/src/remote-control/ws-gateway.ts)、[task-coordinator.ts](../apps/server/src/remote-control/task-coordinator.ts)、[packages/contracts/src/remote-control.ts](../packages/contracts/src/remote-control.ts)。

### 2.1 握手、鉴权与连接治理

- **鉴权方式**：
  - 优先读取 `Authorization: Bearer <token>`（服务端脚本/测试）；
  - 浏览器扩展先调用带鉴权 Header 的 `POST /duoflow/api/remote-control/ws-ticket` 换取一次性短效票据（`wst_*`，TTL `30s`，最大待消费 `1024`），再以 `?ticket=<ticket>` 发起 WS Upgrade。
- **Origin 防护**：若存在 `Origin` Header，仅放行 `chrome-extension://`、`moz-extension://`、配置的 `WA_CORS_ORIGINS` 或与请求 `Host` 同源的请求；否则返回 `403`。
- **帧大小与保活**：
  - 单帧最大负载 `2 MiB`（`MAX_WS_PAYLOAD_BYTES`）；
  - Server 默认心跳周期 `18_000ms`（经 `server.welcome.heartbeatMs` 下发），空闲超过 `45_000ms`（`zombieTimeoutMs`）终止僵尸连接；
  - 同租户同 `clientId` 建立新连接时，旧连接以关闭码 `4000`（`Replaced by newer connection`）关闭。
- **断线语义**：
  - 所有在途 `rpc.call` 立即以 `502 / REMOTE_CLIENT_DISCONNECTED` 失败，并标记该客户端运行中的 live runs 为 `disconnected`；
  - 正常关闭（`1000` / `1005`）立即注销该 `clientId` 在线端点；异常断线（如 MV3 Service Worker 回收 `1006`）保留端点 90s TTL，以便重连后恢复在途任务。

### 2.2 线协议帧格式（扁平 JSON）

所有消息为扁平 JSON 对象，以 `type` 字段区分消息类型（非嵌套 `payload` 信封）。带有 `requestId` 的上行请求由服务端回传 `{ type: "ack", requestId, ok, data?, code?, error? }`。

#### 扩展 → Server（上行）

| `type` | 用途 | 关键字段 |
| :--- | :--- | :--- |
| `client.hello` | 绑定 `clientId` 并全量替换该客户端在线端点，随后触发待派发任务与 `telemetry.watch` 同步 | `requestId?`, `clientId`, `clientName?`, `endpoints[]`（上限 100） |
| `endpoint.upsert` | 增量登记或更新单个 Tab/Document 端点并触发派发 | `requestId?`, `endpoint` |
| `endpoint.remove` | 注销单个文档、标签页或整机端点（校验归属 `clientId`） | `requestId?`, `clientId`, `tabId?`, `documentId?` |
| `task.open` | 确认 `tab.open_run` 已开始打开目标网页 | `requestId`, `taskId`, `claimToken`, `endpoint` |
| `task.handoff` | 将开页任务交接至新打开的目标标签页并换取新 `claimToken` | `requestId`, `taskId`, `endpoint` |
| `task.accept` | 接纳已认领任务并换取 `executionToken` | `requestId`, `taskId`, `claimToken`, `clientId`, `tabId`, `documentId`, `convId` |
| `task.navigate` | 在途任务请求受控跨页跳转许可 | `requestId`, `taskId`, `executionToken`, `url` |
| `task.resume` | 跳转后在新文档上恢复执行 | `requestId`, `taskId`, `executionToken`, `endpoint`, `convId` |
| `task.event` | 上报严格递增 `sequence` 的状态跃迁与终态结果 | `requestId?`, `taskId`, `executionToken`, `sequence`, `eventType` (`queued\|running\|completed\|failed\|cancelled\|uncertain`), `result?`, `error?` |
| `task.delta` | 上报流式中间输出或运行状态（无 `ack`） | `taskId`, `executionToken`, `kind` (`text\|thinking\|tool\|status`), `text?`, `detail?` |
| `rpc.result` | 回传 `rpc.call` 执行结果 | `requestId`, `ok`, `data?`, `code?`, `error?` |
| `telemetry.events` | 批量上报实时运行遥测事件（每次 `1..50` 条） | `events: LiveTelemetryEvent[]` |
| `ping` | 应用层心跳并刷新客户端活跃时间 | `ts?` |

#### Server → 扩展（下行）

| `type` | 用途 | 关键字段 |
| :--- | :--- | :--- |
| `server.welcome` | 握手欢迎帧与心跳参数协商 | `heartbeatMs`, `serverVersion?` |
| `task.dispatch` | 实时派发匹配该客户端的已认领任务 | `task` (`RemotePublicTask`), `claimToken` |
| `task.cancel` | 实时下发任务取消指令 | `taskId`, `executionToken`, `tabId` |
| `rpc.call` | 发起面向扩展的双向 RPC 调用（默认超时 `10s`） | `requestId`, `method`, `params` |
| `telemetry.watch` | 通知扩展开启或关闭实时运行遥测推流 | `enabled` (`boolean`) |
| `ack` | 响应带 `requestId` 的客户端上行帧 | `requestId`, `ok`, `data?`, `code?`, `error?` |
| `pong` | 心跳响应 | `ts?` |

#### 双向 RPC 方法列表（`rpc.call.method`）

- **会话管理（6 项）**：`conversations.list`、`conversations.get`、`conversations.create`、`conversations.rename`、`conversations.delete`、`conversations.select`
- **Fast Path 标签页操控（13 项）**：`tabs.open`、`tabs.close`、`tabs.navigate`、`tabs.screenshot`、`tabs.content`、`tabs.eval`、`tabs.snapshot`、`tabs.act`、`tabs.wait`、`tabs.batch`、`tabs.history`、`tabs.network`、`tabs.console`

#### 实时遥测事件结构（`LiveTelemetryEvent`）

每条事件包含：`runId`、`seq?`、`conversationId?`、`title?`、`origin?`、`siteUrl?`、`model?`、`mode?`、`source?`、`extensionVersion?`、`eventType`（`run.start | model.request | model.response | model.failure | tool.call | tool.result | tool.failure | run.end`）、`ts`、`data?`。

### 2.3 调度锁、队头 FIFO 保序与公平性

`task-coordinator.ts` 在 WS `claimForClient` 与 HTTP `claim` 两条认领路径上共享一致的单次扫描调度语义：

1. **在途锁范围保留**：处于 `claimed`、`opening`、`dispatched`、`running`、`cancel_requested` 状态的非 `agent.steer` 任务均持有会话队列锁；重建锁键时优先回退读取 `resolved*`、`execution.*`、`claim.*`、`opening.*`，避免未 `accept` 的 `claimed` 任务丢失 `tabId` / `clientId` 导致同一标签页被并发重复认领。
2. **同队列队头 FIFO 保序**：按 `(createdAt, taskId)` 顺序遍历已就绪排队任务（`timestamp >= (notBefore ?? 0)` 且未过期）。当队头任务暂不可认领（例如目标 Tab 离线或指向另一端点）时，其具体队列键（`conv:<id>`、`session:<origin>:<client>:<sessionKey>`，以及绑定了具体 `tabId` 的 `last:<client>:<tabId>`）仍记入本轮阻塞集合，防止同一队列中更晚创建的任务在 WS 或 HTTP 路径上越位抢跑。
3. **跨队列公平性与 `agent.steer` 直通**：
   - 未绑定具体 `tabId` 的通配 `mode: "last"` 排队任务不会阻塞无关标签页；不同 `sessionKey` / `convId` / `tabId` 互相独立，不会因某个离线队头任务产生全局饥饿。
   - `agent.steer` 不参与会话队列锁（`conversationQueueKeys` 为空），在目标端点处于活跃运行态时始终可立即认领。

---

## 3. 管理控制台通道（`/duoflow/api/console/ws`）

实现位置：[console-ws-gateway.ts](../apps/server/src/console/console-ws-gateway.ts)、[console-events.ts](../apps/server/src/console/console-events.ts)、[ws-client.js](../apps/server/assets/console/ws-client.js)。

### 3.1 握手、鉴权、CSWSH 与背压保护

- **鉴权方式**（按优先级）：
  1. `Authorization: Bearer <token>`（支持非浏览器客户端省略 `Origin`）；
  2. 控制台会话 Cookie（`duoflow_console_sid`）；
  3. 仅开发环境无鉴权模式（`dev`）。
- **CSWSH Origin 校验**：浏览器连接必须携带 `Origin`，且命中 `WA_CORS_ORIGINS` 或与服务端协议+主机严格同源（仅在 `WA_TRUST_PROXY=true` 时信任 `x-forwarded-proto` / `x-forwarded-host`）；否则返回 `403`。
- **连接配额与治理**：
  - 单帧最大 `64 KiB`，单连接出站缓冲上限 `1 MiB`（超限以 `4008 Slow consumer` 关闭）；
  - 单连接最多订阅 `32` 个主题，单租户最多 `32` 连接，全局最多 `256` 连接（超限返回 `429`）；
  - 心跳 `20_000ms`、僵尸超时 `45_000ms`；会话登出或吊销时立即以 `4401` 关闭对应 WS 连接（前端停止自动重连并回到登录态）。

### 3.2 线协议帧格式

#### 控制台客户端 → Server

| `type` | 用途 | 关键字段 |
| :--- | :--- | :--- |
| `subscribe` | 订阅一个或多个主题（首订即时回推快照） | `topics: string[]`（`1..32`） |
| `unsubscribe` | 取消订阅指定主题 | `topics: string[]`（`1..32`） |
| `ping` | 应用层心跳 | `ts?` |

#### Server → 控制台客户端

| `type` | 用途 | 关键字段 |
| :--- | :--- | :--- |
| `console.welcome` | 握手欢迎帧 | `heartbeatMs`, `serverVersion`, `username` |
| `pong` | 心跳响应 | `ts?` |
| `event` | 主题增量或快照事件 | `topic`, `ts`, `data` |

### 3.3 主题目录与载荷契约

| `topic` | 订阅时即时快照 | 实时事件 `data` 形态 |
| :--- | :--- | :--- |
| `clients` | 无（客户端按需防抖拉取） | `{ kind: "changed", clientId? }` |
| `tasks` | 无 | `{ kind: "created" \| "updated", task }` |
| `task:<taskId>` | `{ kind: "task", task }`（若任务存在） | `{ kind: "task", task }` / `{ kind: "delta", taskId, delta }` |
| `trajectories` | 无 | `{ kind: "upserted", id, item, overwritten }` / `{ kind: "deleted", id }` |
| `evals` | 无 | `{ kind: "job", job }`（紧凑摘要 `summaryOnly: true`） |
| `eval:<jobId>` | `{ kind: "job", job }`（紧凑摘要） | `{ kind: "job", job }` / `{ kind: "log", jobId, entry }` / `{ kind: "case", jobId, liveCase }` |
| `live-runs` | `{ kind: "snapshot", items: LiveRunSummary[] }` | `{ kind: "updated", run }` / `{ kind: "removed", runId, conversationId, finalizedTrajectoryId, reason? }` |
| `live-run:<runId>` | `{ kind: "snapshot", run: LiveRunDetail }`（若存在） | `{ kind: "updated", run, step? }` / `{ kind: "removed", runId, conversationId, finalizedTrajectoryId, reason? }` |

### 3.4 实时运行轨迹生命周期、失联恢复与重绘分离

- **`live_run.removed` 的 `reason` 语义**：
  - `"archived"`：最终轨迹已上传归档，`finalizedTrajectoryId` 指向可跳转的持久化轨迹 ID；
  - `"expired"`：运行中任务空闲超过 `10m`（`IDLE_RUNNING_TTL_MS`）或终态运行保留超过 `2m`（`COMPLETED_RUN_TTL_MS`）被服务端清理；
  - `"evicted"`：内存缓存超过 `50` 条上限被淘汰。
- **未归档超时失联与恢复**：当选中实时运行收到 `finalizedTrajectoryId === null` 的 `removed` 事件时，控制台将运行态从 `running` 切换为 `disconnected`（冻结耗时并停止本地 1s 计时器），展示失联提示横幅与手动「重新检查 / 恢复」入口；若后续扩展重新上报同一 `runId` 遥测（即使服务端重建后 `revision` 重置）或迟到的归档轨迹入库，前端均支持自动恢复衔接而不被移除标记永久锁死。
- **摘要与详情主题重绘分离**：在轨迹页选中某个实时运行时，`live-runs` 主题仅负责更新左侧列表摘要，右侧详情面板以 `live-run:<runId>`（携带完整 `step`）作为单一事实来源，并对同版本 WS/HTTP 快照及重复 `removed` 帧去重，避免单步事件触发摘要+详情双重整块重绘。
