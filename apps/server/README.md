# Web Assist Server

这是 Web Assist 的独立 Node.js Server runtime，与 `../web-assist-server` 的 Server 0.23.0 合同保持同步。它不是旧的兼容层；运行时由 Fastify 5、Zod、OpenAPI、租户存储和 Remote Control coordinator 组成。

Server 测试不依赖运行时读取 sibling 仓库：FileSystem/Archive 互操作测试使用
[`test/fixtures/userscript-file-system.js`](./test/fixtures/userscript-file-system.js) 的冻结上游兼容夹具，
上游 userscript 更新时需重新生成并审阅该夹具。

## 开发

```bash
pnpm --filter @web-assist/server install
pnpm --filter @web-assist/server typecheck
pnpm --filter @web-assist/server build
pnpm --filter @web-assist/server test
pnpm --filter @web-assist/server verify
```

构建入口为 `dist/main.js`。默认 API 根为 `/web-assist/api`，可用 `WA_BASE_PATH` 修改。建议启动前配置鉴权用户；远程监听必须配置，无鉴权只允许回环地址：

```bash
WA_AUTH_USERS='operator|replace-with-password|replace-with-token' \
  pnpm --filter @web-assist/server start
```

完整环境变量见 [.env.example](./.env.example)。生产部署使用 [deploy/deploy-release.sh](./deploy/deploy-release.sh) 和 [systemd unit](./deploy/systemd/web-assist-server.service)，脚本包含固定 revision、构建、鉴权文件安装、动态 Server 子目录/Node 路径渲染、健康探针和失败诊断。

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
- Remote Control 物理 Tab 登记、Per-Client WebSocket 复用通道（`ws-ticket` + `/remote-control/ws`）、HTTP `/pull` 降级兼容、create/claim/accept/handoff/open/navigate/resume/event/cancel、SSE 任务流（`/tasks/:taskId/stream`）及按需会话查询 RPC（`/clients/:clientId/conversations`）
- 可选托管 Google Drive OAuth broker
- Edge TTS、OpenAPI/Scalar、metrics/readiness
- 默认关闭、审批和 fail-closed 的 VPS 执行网关
