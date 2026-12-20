# AGENTS.md

面向在本仓库工作的编码 Agent 与贡献者的项目说明。

## 项目背景

- 本项目（DuoFlow）是 Chrome 原生 MV3 扩展（WXT + React）及配套的 Server、Companion、Website monorepo，构建、测试、运行完全自包含，**不依赖任何外部相邻仓库**。
- 所有浏览器能力均应按原生 MV3 扩展能力完整、优雅地实现。

## 协作与提交流程

- 在独立功能分支或 worktree 中开发，避免多人/多 Agent 同时写同一个工作区。
- 提交前只暂存本轮相关的改动，不夹带无关的本地临时文件或测试凭据。
- 面向公开仓库的改动请通过 Pull Request 提交，不要直接强制推送 `main`。
- **版本号同步**：每次涉及扩展功能、修复或 UI 行为的改动，都应按语义适当递增扩展版本号（通常 patch +1），并**同时更新** `apps/extension/package.json` 的 `version` 与 `apps/extension/src/version.ts` 的 `DUOFLOW_VERSION`，同时重新执行扩展构建（`pnpm --filter @duoflow/extension build`），避免浏览器加载旧版本产物混淆。
- 超过 1KB、含换行或引号的任务输入请写入临时文件传递，避免 shell 转义问题。

## UI/UX 与验证

- UI 改动遵循 [DuoFlow UI/UX 规范](docs/design/README.md)，优先复用已有设计 token 与共享组件，按改动覆盖明暗主题与窄侧栏。
- 每轮代码改动须运行受影响的测试、类型检查、格式检查（`pnpm check`）和构建；按 [验收与 Agent Eval](docs/agent-evaluation.md) 选取受影响的专项评估。
- **凭据安全**：模型地址、API 密钥、私人服务器配置等本地测试信息只写在未跟踪的 `.env` 等本地文件中，严禁提交到 git，也不在日志、截图与提交说明中回显。
