# DuoFlow Server

这是 DuoFlow 的可选独立 Node.js Server runtime，由 Fastify 5、Zod、OpenAPI、租户存储和 Remote Control coordinator 组成。

Server 测试不依赖任何外部仓库，全部单测与互操作验证均可在本仓独立运行。

## 开发

```bash
# 在仓库根目录安装全部 workspace 依赖
pnpm install --frozen-lockfile
pnpm --filter @duoflow/server typecheck
pnpm --filter @duoflow/server build
pnpm --filter @duoflow/server test
pnpm --filter @duoflow/server verify
```

构建入口为 `dist/main.js`。默认 API 根为 `/duoflow/api`，可用 `WA_BASE_PATH` 修改。建议启动前配置鉴权用户；远程监听必须配置，无鉴权只允许回环地址：

```bash
WA_AUTH_USERS='operator|replace-with-password|replace-with-token' \
  pnpm --filter @duoflow/server start
```

完整环境变量见 [.env.example](./.env.example)。生产部署使用 [deploy/deploy-release.sh](./deploy/deploy-release.sh) 和 [systemd unit](./deploy/systemd/web-assist.service)，脚本包含固定 revision、构建、鉴权文件安装、动态 Server 子目录/Node 路径渲染、健康探针和失败诊断。

部署脚本要求单独的鉴权文件（每行 `username|password|token`），默认读取 `.env` 同目录的
`wa_auth_users.env`；也可以用 `WA_DEPLOY_AUTH_FILE=/path/to/wa_auth_users.env` 显式指定。
它会以 `root:root:600` 安装到 `/etc/web-assist/wa_auth_users.env`，systemd 再通过
`LoadCredential` 传给 Server。`WA_SERVER_SUBDIR` 可用于从 monorepo 的其他 Server 子目录部署，
systemd 单元会由脚本按实际目录和远端 `node` 路径生成，避免构建路径与运行路径漂移。

## 能力

- 多用户 Bearer/Basic 鉴权和租户隔离
- FileSystem workspace、配额、磁盘下限、耐久写入
- Archive v5 分块快照、恢复、保留和垃圾回收
- SSRF 安全 fetch/fetch-batch
- 默认关闭的 [A2A 1.0 HTTP+JSON 后台任务](../../docs/background-agent-a2a.md)，通过 WA_A2A_ORIGIN 启用，要求 Bearer 鉴权
- Remote Control 物理 Tab 登记、Per-Client WebSocket 复用通道（`ws-ticket` + `/remote-control/ws`）、HTTP `/pull` 降级兼容、create/claim/accept/handoff/open/navigate/resume/event/cancel、SSE 任务流（`/tasks/:taskId/stream`）、任务列表（`GET /tasks`）及按需会话查询 RPC（`/clients/:clientId/conversations`）
- 内置 Linear 风格 Web 管理控制台（`/duoflow/console`、`/console`、`/duoflow/api/console`）：复用多用户 Basic/Bearer 鉴权（`HttpOnly` Cookie + CSRF 保护），提供运行概览、在线浏览器远控（截图/读页/导航/JS 评估/会话管理/Agent 实时 SSE 派发与取消）、Agent 轨迹检索与时间线检视、配置同步与归档快照管理
- 任务中心支持按设备、任务 ID、A2A 来源、待处理、预约、进行中和已结束筛选。GET `/remote-control/tasks` 支持 `clientId`、`taskId`（部分匹配）、`source=a2a|remote`、`group=attention|scheduled|active|history`、`limit`、`offset`。返回的 `total` 是筛选后分页前的总数，`summary` 中的状态计数按所选来源统计，A2A 来源计数独立于分组和来源筛选。预约属于进行中，结果未确认的终态也会出现在待处理中。
- 可选托管 Google Drive OAuth broker
- Edge TTS、OpenAPI/Scalar、metrics/readiness
- 默认关闭、审批和 fail-closed 的 VPS 执行网关

## 内置 stdio MCP Server（`duoflow-mcp`）

`@duoflow/server` 内置零依赖的 stdio MCP Server（构建产物位于 `apps/server/dist/mcp.js`，`bin` 名称 `duoflow-mcp`），可直接接入 Claude Code、Codex、Antigravity 等外部 Agent：

```json
{
  "mcpServers": {
    "duoflow": {
      "command": "node",
      "args": ["/abs/path/to/duoflow/apps/server/dist/mcp.js"],
      "env": {
        "DUOFLOW_BASE_URL": "http://127.0.0.1:8787/duoflow/api",
        "DUOFLOW_TOKEN": "<your-duoflow-token>",
        "DUOFLOW_TAKEOVER_URL": "http://127.0.0.1:6080/vnc.html"
      }
    }
  }
}
```

配合 Docker Browser Node 使用方式见 [deploy/browser-node/README.md](../../deploy/browser-node/README.md)，外部 Agent 远控指南见 [skills/duoflow-remote-control/SKILL.md](../../skills/duoflow-remote-control/SKILL.md)。

### 协作关系、设备权限与执行链（0.29.0）

在控制台「协作关系」展开 A2A 发起端到目标设备的连线，选择任务查看父子分支、状态及从创建到结束的时长。发起端来自调用方声明的 `controllerId`，不得作为可信身份。关系只覆盖当前租户保留的任务，未传父任务的历史记录不推断关联。

- 远控任务详情中选择「创建后续任务」，确认目标设备后派发。API 调用可在 `POST /remote-control/tasks` 请求体添加 `parentTaskId`，A2A 调用在 `metadata.duoflow.parentTaskId` 传入。父任务必须仍在当前租户中。关联不等待父任务成功，也不传递权限或取消操作。带相同幂等键重试时保持父任务不变。
- `GET /console/collaboration` 返回当前租户的任务关系元数据及策略，不含指令、结果及执行凭据。过期父任务在链中标为不可用。
- 「设备权限」按租户和目标设备控制远控任务、A2A 派发与实时 RPC（含页面、标签页和会话访问）。初始全部允许，任一层关闭即拒绝。限制某类派发的设备存在时，该类请求必须指定获准设备。已创建任务、取消、结果读取和设备注册不受影响。
- 保存使用 `PUT /console/access`，要求当前租户控制台会话、CSRF 校验和匹配的 `revision`。并发修改返回 409，可放弃草稿重新加载。每租户最多 500 条设备例外，持久化到租户目录下的 `remote-control/access.json`。同一租户的登录凭据持有者可管理该租户策略，设备 ID 不是独立认证的用户角色。
- 降级至 0.28.0 会停止执行设备策略，旧版更新任务时可能丢弃父任务字段。启用限制后如需降级，应先停用相关调用并备份租户数据。

### Console Evals、Fast Path 标签页 API 与轨迹检视（0.30.x）

- **Console Evals 评测看板与远端派发**：管理控制台支持导入公开/内部评测基线、可视化对比版本得分，并通过 `eval-runner-worker` 派发远端评测任务与 SSE 实时进度回传。
- **Fast Path 标签页 API、`sessionKey` 复用与临时任务**：服务端与 `duoflow-mcp` 暴露 P0/P1 Fast Path 标签页操作接口，支持按 `sessionKey` 实现跨标签页会话复用，以及无需落盘长期保留的 `ephemeral` 临时任务。
- **多设备持久名录、无标签页直连与轨迹诊断**：持久化记录租户下多客户端名录并支持按 `clientId` 检索轨迹；支持无活动标签页的直连 Agent Chat 与多轮 A2A `contextId` 续聊；轨迹检视页支持查看最新 LLM 请求载荷与更完整的运行态信息。
