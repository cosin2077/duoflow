# DuoFlow 后台任务和 A2A

本轮支持扩展 0.100.0 和 Server 0.27.0。后台执行由目标浏览器负责。Server 保留任务、调度和回执，A2A 只提供协议转换。默认关闭 A2A，不改变现有 MCP 调用方的权限。

## 使用方法

### 任务中心

从侧栏的「更多对话操作」进入「任务」。任务页按会话显示最近一轮。出现暂停或结果不确定的任务时，选择「待处理」，在详情核对目标网页和操作后再决定是否批准。切换任务时会核对审批所属 Run。已绑定的活动子页可以回到父任务，父任务也可进入子页。研究子代理按最近更新时间列出至多 100 条，点击可返回所属会话。已清理的临时子页不会作为历史会话保留。

「持久」包含定时任务和监控。监控使用自己的版本号处理暂停、恢复、取消和清除，保留原来的并发检查。各执行器继续维护自己的调度和恢复信息，任务中心按需汇总。

### 本机后台与独立窗口

运行普通用户任务时打开「更多对话操作」。

- **转入后台继续**保留原 Run 和网页，在侧栏开始另一段对话。不会自动切走用户正在浏览的标签页。点击「回到会话」查看原任务，「停止」终止原 Run。
- **移到独立工作窗口**将原标签页移到新窗口，适合需要保持窗口内活动页的任务。目标必须仍绑定同一文档、未固定，原窗口还需有其他标签页。停止后窗口和网页由用户保留。窗口失焦、被遮挡或最小化时，浏览器仍可能限制渲染。
- 后台标记存于浏览器会话存储，Service Worker 重新启动可恢复。关闭所有浏览器进程后，本机无法继续执行。Live 操作、系统任务与远控任务不可通过此入口转移。

### 委派给外部 Agent

在「任务 → 委派给外部 Agent」填入可信服务的 HTTPS 来源，再读取能力并连接。本地测试允许回环 HTTP。每个浏览器会话保留一个已连接的公开文本 Agent。卡片必须提供同来源的 HTTP+JSON 1.0 接口。发现和调用均拒绝重定向，不附带 Cookie、Server 令牌或原会话历史。输入的文本会发送到远端，用户应先检查内容。

在任务页填写指令，或在用户会话中使用工具 `delegate_a2a`。工具支持 `peer`、`send`、`get`、`cancel`。联网操作经过审批，远控任务和子代理不能递归委派。支持在 INPUT_REQUIRED 时向同一 taskId 补充文本，并沿用 contextId。对端声明支持 streaming 时，任务页通过 SubscribeToTask 等待变更，再用 GetTask 获取完整结果。连接断开或未声明 streaming 时回到轮询。客户端仅显示文本产物，不会下载外部文件或执行返回内容。最近一次界面委派的任务 ID 存于会话存储，断开连接会清除本机记录，远端任务需要单独取消。

### 托管到另一台浏览器

在同一 Server 租户下，两端都要使用令牌、启用远控并授权当前连接。Server 还须启用下文的 A2A 入口。执行端需保持在线，配置好模型并至少保留一个已登记页面。

1. 进入「任务 → 托管到另一台浏览器」，选择支持 A2A 的其他在线节点。界面排除本机。
2. 核对网址、指令和目标节点。预约时间使用本地时间，留空立即执行，可预约未来 6 天内的单次任务。
3. 点击「确认托管」。收到任务 ID 后发起端即可离线。执行端新开后台页，使用自己的登录态。托管不会迁移本机已执行到一半的 Run、浏览器登录态、对话历史或附件。遇到审批或需要检查结果时在执行端处理。
4. 重新打开托管面板即可查看本机最近 100 项托管记录，刷新回执或请求取消。Server 保存任务输入、计划时间和返回值。任务按租户隔离，controllerId 仅用于筛选来源，不能作为授权凭据。

Server 以毫秒时间戳存储 `metadata.duoflow.notBefore`。HTTP 拉取与 WebSocket 派发都检查最早执行时间和目标节点。检查周期最长约一分钟，网络、节点上线和浏览器调度也会影响实际开始时间。到期后一小时仍未获领的任务会过期。节点不可用时不会自行切换到另一个登录环境。提交超时请先刷新记录再决定是否重试。

## 复核基线

2026-12-22 对照提交 `3d6c08c15`、协议和 Chrome 文档，重点检查身份、权限、等待、恢复及用户能否接管。以下结论区分源码能力与运行限制。

| 机制 | 复核结果与证据 |
| --- | --- |
| 研究子代理 | [sub-agent](../apps/extension/src/features/agent/sub-agent.ts) 可读页面、滚动和检索，显式授权的文件仅允许 stat/read。支持检查点。没有文件写权限，也不是常驻对话伙伴。 |
| 标签页间协作 | [cross_page](../apps/extension/src/features/runtime/cross-tab-agent.ts) 发现的是登记过的顶层文档，含空闲页面。无页面会话可列 peers。通知可离线投递，广播仅限通知。run/steer 需要明确 Tab 和 crossTabAutoRun。steer 接收回执只说明已发起转交。 |
| 持久数据 | [共享存储](../apps/extension/src/features/agent/shared-store.ts) 按 global、site、task 分区，带 revision 并发检查。[事件总线](../apps/extension/src/features/runtime/event-bus.ts) 按范围排序和裁剪，默认每个范围保留 1000 条。correlationId 可选，不保证所有操作只发生一次。 |
| 本地执行 | [后台任务信封](../apps/extension/src/features/runtime/background-tab-task.ts) 已有开页、清理、终态投递和重启恢复。普通 wait 超过 4 分钟可先返回 timeout，子任务仍可能继续。准备期与运行期分别有 30 分钟和 7 天清理边界。父任务取消、关闭目标页、权限变化仍可打断运行。 |
| 提示与接管 | [分组](../apps/extension/src/features/browser-control/agent-tab-group.ts)、[角标和通知](../apps/extension/src/features/notifications/run-notifications.ts)、侧栏任务行原先已有。原列表和停止 RPC 把请求当成发送方，可信页面也会被拒。现由[消息入口](../apps/extension/src/platform/messaging/background-handler.ts)统一鉴权，保留页面与执行目标隔离。 |
| 定时和事件 | [调度器](../apps/extension/src/features/runtime/scheduler.ts)、[网页监控](../apps/extension/src/features/runtime/monitor.ts) 和 [Agent 执行器](../apps/extension/src/features/runtime/agent-task-executor.ts) 有独立的触发、租约及排队语义。当前侧栏列出活动后台标签页，计划定义、监控和研究子代理仍有独立生命周期。 |
| 外部入口 | [MCP](../apps/server/src/mcp.ts) 早已支持派发、SSE 等待和可选 takeoverUrl。接管地址由部署者配置，Server 自身不会启动 Chrome 或 noVNC。旧远控心跳和终态 Outbox 仍是执行依据。 |

[Chrome MV3 生命周期](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)列出空闲 30 秒、长请求和慢 fetch 等不同回收条件，事件、扩展 API 和特定版本的 WebSocket 流量会改变计时。关闭侧栏不等于取消任务，浏览器完全退出后本地扩展不能执行。即便有在线 Server，离机运行仍需另一个有授权的在线浏览器。恢复时[审批和不确定操作](../apps/extension/src/features/agent/workflow-recovery.ts)仍需人工处理。

[截图](https://developer.chrome.com/docs/extensions/reference/api/tabs#method-captureVisibleTab)针对指定窗口的活动页。当前远控截图路径可能切换并恢复标签页。[定时器节流](https://developer.chrome.com/blog/timer-throttling-in-chrome-88)有可见性、静音时间和链式计时器等条件。独立窗口内的活动页也不能据此承诺满帧或全程不抢焦点。

[AgentWorkflow](../apps/extension/src/features/agent/workflow.ts) 还会向模型报告目标页的 active、background 或 discarded 状态。已绑定任务看到自己的目标，不把用户切换后的活动页作为执行目标。切换标签页、关闭侧栏、把子任务交给新标签页和把任务派给另一台浏览器，四者的生命周期不同。

## 状态和所有权

- 本地信封与远端任务各自保留调度、取消和投递责任。执行进度读取同一个 [Run 状态映射](../apps/extension/src/features/runtime/background-run.ts)。侧栏合并本地子任务和远控创建的后台页，显示来源、站点、运行、待审批、暂停或待核实状态。查看只激活目标页，停止按任务 ID 定位，保留已有停止和终态投递逻辑。
- 内部 `cross_page` 对非阻塞委派返回回执 id。原发送 Run 在相同 Tab 和主机下可调用 `{"action":"status","id":"<回执 id>"}` 查询状态，不返回对方聊天记录。直接执行绑定 targetRunId，排队通过 queuedInstructionId 关联真实 Run。回执随邮箱清理或到期失效，旧记录可能没有执行关联。发送方结束后不授予其他会话读取权限。
- A2A 任务使用 Server 生成的 `a2a_` ID，沿用租户内的 [RemoteTaskStore](../apps/server/src/remote-control/task-coordinator.ts)。开页、交接和认领需匹配支持 1.0 的执行端。扩展保留 server-remote 来源，权限上限 guarded，全局或会话为 read_only 时保持只读，不继承用户 Full Access。guarded 仍允许部分低风险操作。
- 扩展通过现有 WS 的 run.state 状态消息携带 Run revision，Server 校验执行令牌、状态和版本后持久化。普通文本流不改变状态。连接恢复或闹钟触发时重新同步。丢包、纯 HTTP 降级、离线期间状态可能滞后。终态仍走有序事件与 Outbox。等待审批不结束执行，取消请求需等执行端确认。

| 本地或远端状态 | A2A 状态 |
| --- | --- |
| queued、claimed | TASK_STATE_SUBMITTED |
| opening、dispatched、running、cancel_requested | TASK_STATE_WORKING |
| Run 需要审批、暂停或结果核实 | TASK_STATE_INPUT_REQUIRED，使用本地 DuoFlow 处理 |
| 远端丢失执行确认 | 在迟到窗口内为 WORKING，超时为 FAILED。metadata.duoflow.state 保留 uncertain，需核实副作用，勿盲目重派 |
| completed、failed、cancelled | TASK_STATE_COMPLETED、TASK_STATE_FAILED、TASK_STATE_CANCELED |

## 接入与回滚

本轮按 [A2A 1.0 HTTP+JSON](https://a2a-protocol.org/latest/specification/) 实现文本单任务子集。支持发现、发送、查询、分页、取消和文本结果。DuoFlow Server 暂不接受远程审批、既有上下文续聊、协议流或推送。扩展作为客户端连接其他 Agent 时可使用对方提供的多轮和订阅能力。

1. 先为 Server 设置已有的 Bearer 鉴权，并仅在可信环境显式配置 `WA_A2A_ORIGIN` 为规范的 HTTPS 来源，例如 `https://agent.example.org`。不带路径和尾斜杠，本地回环可用 HTTP。配置生效后，代理需放行根路径 `GET /.well-known/agent-card.json` 和卡片中列出的接口。公开卡片不含节点清单。
2. 扩展开启针对该 Server 的远控授权，保留至少一个已登记页面。由同租户的 `GET /duoflow/api/remote-control/clients` 确认 clientId。客户端与任务共享原 Server 租户权限，**现有 Server 令牌还有其他 API 权限**，切勿交给不可信的第三方。生产接入应使用独立租户和受限入口。页面登录态、内部网络和模型输出都可能敏感。
3. 在卡片的 supportedInterfaces 地址下发送 `POST /message:send`。每次操作携带 `A2A-Version: 1.0` 和 Bearer 鉴权，请求媒体类型使用 `application/a2a+json`。以下仅示意请求体。

```json
{
  "message": {
    "messageId": "unique-request-1",
    "role": "ROLE_USER",
    "parts": [{ "text": "读取页面标题并返回标题文字" }]
  },
  "configuration": { "returnImmediately": true },
  "metadata": {
    "duoflow": { "clientId": "<已授权节点>", "url": "https://example.org/" }
  }
}
```

同一租户和协议通道中，重复 messageId 与相同规范化内容复用任务，冲突返回 409。只支持新后台标签页、新会话和 HTTP(S) 目标。默认等待终态或人工介入，120 秒超时返回 504，任务保留。超时后用原 messageId 和相同内容改为立即返回，不换 ID 重发。任务记录与幂等记录一起淘汰，终态保留至多 7 天且有容量上限。

用响应中的 task.id 调用 `GET /tasks/{id}`，读取 status、metadata 和成功时的 artifacts。列表 `GET /tasks?pageSize=20` 支持 pageToken、contextId、status、statusTimestampAfter、includeArtifacts，默认省略产物。每个任务使用独立 contextId，不提供消息历史。取消使用 `POST /tasks/{id}:cancel`。取消不会撤销已发生的网页操作。回滚前先核对待运行任务并按需取消，移除 WA_A2A_ORIGIN 后重新加载 Server 配置即可关闭新入口，已派发的任务仍由原远控通道管理。

## 验证入口

- [原页和独立窗口](../apps/extension/e2e/detached-task.spec.ts)校验原 Run、窗口归属、模型请求次数和停止结果。
- [外部 Agent](../apps/extension/e2e/a2a-client.spec.ts)使用本地协议服务验证多轮补充、订阅、文本产物及凭据隔离。
- [双浏览器托管](../apps/extension/e2e/remote-control.spec.ts)先关闭发起浏览器，再检查执行节点和 Server 回执。两个浏览器使用同机的独立临时配置。

- [Server HTTP、持久化与租户隔离](../apps/server/test/remote-control/a2a.test.ts)
- [跨页收据和队列关联](../apps/extension/src/features/runtime/cross-tab-agent.test.ts)
- [暂停、恢复与取消](../apps/extension/src/features/remote-control/run-execution.test.ts)
- [Chromium 加载构建产物与本地 Server](../apps/extension/e2e/remote-control.spec.ts)，使用脚本模型和本地网页。未覆盖第三方 A2A SDK、真实模型、生产反代或整机离线运行。
