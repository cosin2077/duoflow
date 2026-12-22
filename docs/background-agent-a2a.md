# DuoFlow 后台任务和 A2A

本轮支持扩展 0.99.68 和 Server 0.26.0。后台执行由目标浏览器负责。Server 保留任务、调度和回执，A2A 只提供协议转换。默认关闭 A2A，不改变现有 MCP 调用方的权限。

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

本轮按 [A2A 1.0 HTTP+JSON](https://a2a-protocol.org/latest/specification/) 实现文本单任务子集。支持发现、发送、查询、分页、取消和文本结果。不支持远程审批、既有上下文续聊、协议流、推送、对外委派客户端或自动将本地会话迁移到云端。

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

- [Server HTTP、持久化与租户隔离](../apps/server/test/remote-control/a2a.test.ts)
- [跨页收据和队列关联](../apps/extension/src/features/runtime/cross-tab-agent.test.ts)
- [暂停、恢复与取消](../apps/extension/src/features/remote-control/run-execution.test.ts)
- [Chromium 加载构建产物与本地 Server](../apps/extension/e2e/remote-control.spec.ts)，使用脚本模型和本地网页。未覆盖第三方 A2A SDK、真实模型、生产反代或整机离线运行。
