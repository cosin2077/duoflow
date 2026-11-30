# AGENTS.md

面向在本仓库工作的编码 Agent 的项目说明。

## 项目背景

- 本项目（DuoFlow）是 Chrome 原生 MV3 扩展（WXT + React），由油猴 userscript 时代的原型演进而来；现已自包含，构建、测试、运行**不依赖任何相邻仓库**。历史文档中出现的 `../duoflow-server`、`../wuji-bot` 是已合并/退役的原型位置，仅作历史记录。
- 油猴原型受 userscript 环境限制的妥协，在本项目上都应按原生扩展能力完全、优雅地实现，而不是复刻限制。

## 工作约定

- 多 Agent 协作时不要重复新建工程，挂到本项目已有 workspace 再派活；需要隔离并行写时开 worktree。一次性会话用完要回收，别把 idle/closed 会话留着不管。
- 同一 repo 同一时刻仅限一个 Agent 执行写操作；协作走独立分支或只读 diff 审查。
- 超过 1KB、含换行/引号的任务输入写入临时文件传递，避免 shell 转义问题。

## 改完即提交

本仓库每次改完代码，在同一轮收尾时更新对应版本号、提交、并入 `main`、推到 `origin/main`。不要等用户提醒。

- **版本同步**：每次有代码改动时，必须同步递增对应包的版本号（例如改动扩展代码时，同步更新 `apps/extension/package.json` 的 `version` 与 `apps/extension/src/version.ts` 的 `DUOFLOW_VERSION`），避免新构建与旧版本混淆。
- **Server 同步部署**：凡涉及 `apps/server` 或 `deploy/browser-node/server` 的改动，在同一轮收尾时必须同步更新并重启部署所有运行中的 `duoflow-server` 实例：
  - **本机 Docker 实例**：重新构建 `duoflow-server` 镜像并重启 `duoflow-server` 与 `duoflow-server-chrisigmoid`，确认健康检查与 `/data/workspace` 可写。
  - **远端 `germany` VPS**：`ssh germany` 到 `/opt/duoflow-server/source` 拉取最新 `origin/main`、构建 `@duoflow/server` 并执行 `systemctl restart web-assist-server.service`，确认服务 `active` 且版本已更新。
- 已在 `main`：先提交，再 `git pull` 并入远端 `main`，然后 `git push origin HEAD`。
- 在功能分支：提交后合并进 `main`，再推 `origin/main`。
- 只提交本轮改动。别人留在工作区、与本轮无关的未提交文件不要带上。
- 合并冲突先解决再推。推送失败要在同一轮修好，不要把未推送的提交留在本地就结束。

## UI/UX 与验证

- UI 改动遵循 [DuoFlow UI/UX 规范](docs/design/README.md)。先复用已有设计 token 与共享组件，按改动覆盖实际入口。
- 每轮代码改动运行测试和构建。按 [验收与 Agent Eval](docs/agent-evaluation.md) 选取受影响的专项评估。完整视觉评审或真实模型评估按改动范围触发。
- LLM 测试凭据不入库：模型地址、密钥等本机测试配置写在未跟踪的本地文件里，不进 git，不在日志与消息中回显。
