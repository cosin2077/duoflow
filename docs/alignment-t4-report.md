# T4 Agent 状态记事本报告

日期：2026-09-10

## 结果

T4 的 Agent 状态记事本已接入 contracts、agent-core、原生扩展工具注册、持久化和
workflow。状态数据只属于当前 conversation；模型每轮请求看到的是临时、不可信的
状态投影，工具计数、队列长度和活动阶段来自运行时事实，不会写入永久 transcript。

这不是整个上游对齐完成声明。完整行为 Oracle、真实 Chrome 全量 E2E 以及其他任务的
类型错误仍按 `docs/alignment.md` 的状态执行。

## 入口与接口

- `packages/contracts/src/agent-status.ts`
  - 集中定义 `AgentStatusNotebook`、todo、patch、result 和限制。
  - `normalizeAgentStatusNotebook()` 对字段、长度、数值和对象 key 做边界处理；
    `applyAgentStatusNotebook()` 支持 `merge`、`replace`、`clear` 和
    `expected_revision` 冲突结果。
- `packages/contracts/src/messages.ts`、`packages/contracts/src/index.ts`
  - `Conversation.agentStatus` 为兼容旧会话的可选字段，并随公共 contracts 导出。
- `apps/extension/src/platform/storage/repositories.ts`
  - `ConversationRepository.updateAgentStatus(runId, patch, signal)` 在一个读写事务中
    按 run 查 conversation，读取当前 notebook，检查 revision，写入 notebook 和
    conversation revision；不接受模型传入的 conversation ID。
  - 事务提交前检查 `AbortSignal`。`save()` 在写 aggregate 前读取当前 conversation，
    合并更新的 notebook、revision 和 `updatedAt`，避免旧 workflow aggregate 擦除并发
    状态更新，同时继续按 conversation 的 messageIds 原子保存消息。
- `apps/extension/src/features/agent/agent-status-tools.ts`、`tools.ts`
  - `update_agent_status` 使用真实 `createBrowserToolRegistry` 注册，工具只更新当前
    run 的会话；工具参数经过 contracts 校验。
- `apps/extension/src/features/tools/dispatcher.ts`
  - read-only 允许精确的 `update_agent_status` 内部 capability；guarded 只对同一
    工具名和完整 capability 免 grant，其他 local reversible write 仍返回
    `APPROVAL_REQUIRED`。
- `packages/agent-core/src/agent/agent-status.ts`、`run-agent.ts`
  - 每次 Provider 请求前从最新持久 notebook 和当前运行事实生成状态 envelope，预算为
    最终 envelope 的 3,200 字符（包含 wrapper），内容标记为 `source=agent-status`、
    `trust=untrusted`、`ephemeral=true`，重试不会累积状态块。
- `apps/extension/src/features/agent/workflow.ts`
  - 从持久 ToolCall 生成工具计数、最近工具和状态；继续/重启同一会话保留 notebook，
    新分支创建新 conversation 并重置 notebook。
- `apps/extension/src/features/backup`
  - PortableBackup 通过 `ConversationSchema` 保留并恢复 `agentStatus`。

## 验证

先加入回归测试确认旧实现失败：guarded 状态工具返回
`APPROVAL_REQUIRED`；旧 aggregate 在状态更新后保存会把 revision 从 1 降回 0 并
丢失 notebook。修复后结果如下：

- `rtk pnpm --filter @web-assist/contracts exec vitest run src/agent-status.test.ts`：
  1 个文件、3/3 通过。
- `rtk pnpm --filter @web-assist/agent-core exec vitest run src/agent/agent-status.test.ts src/agent/run-agent.test.ts`：
  2 个文件、19/19 通过。
- `rtk pnpm --filter @web-assist/extension exec vitest run src/features/agent/agent-status-tools.test.ts`：
  1 个文件、2/2 通过。
- `rtk pnpm --filter @web-assist/extension exec vitest run src/features/agent/workflow.test.ts`：
  1 个文件、90/90 通过。
- `rtk pnpm --filter @web-assist/extension exec vitest run src/features/tools/grants.test.ts`：
  1 个文件、25/25 通过。
- `rtk pnpm --filter @web-assist/extension exec vitest run src/platform/storage/agent-status.test.ts`：
  1 个文件、4/4 通过。
- `rtk pnpm --filter @web-assist/extension exec vitest run src/features/backup/backup.test.ts`：
  1 个文件、6/6 通过。
- 合计：contracts 3、agent-core 19、extension 127，共 149 个 T4 聚焦测试通过。
- `rtk pnpm --filter @web-assist/contracts run typecheck`：通过。
- `rtk pnpm --filter @web-assist/agent-core run typecheck`：通过。
- `rtk pnpm exec biome check apps/extension/src/features/tools/dispatcher.ts apps/extension/src/features/tools/grants.test.ts apps/extension/src/platform/storage/repositories.ts apps/extension/src/platform/storage/agent-status.test.ts`：通过。
- `rtk git diff --check -- apps/extension/src/features/tools/dispatcher.ts apps/extension/src/features/tools/grants.test.ts apps/extension/src/platform/storage/repositories.ts apps/extension/src/platform/storage/agent-status.test.ts`：通过。

## 遗留与交接

- `rtk pnpm --filter @web-assist/extension run typecheck` 已运行 `wxt prepare`，随后被
  `src/app/PageAgentApp.tsx:1612`、`:1623`、`:1988`、`:2000` 的 4 个并行任务类型错误
  阻断（`exactOptionalPropertyTypes` 和 anchor union）；错误不涉及 T4 文件。
- 本轮没有网络请求、真实模型调用、真实 VPS/Chrome 外部操作、提交或部署。
- `tools.ts`、`workflow.ts`、`repositories.ts`、contracts/index 等共享入口已完成，
  可交接给 T5 的后续集成；T5 不应覆盖这些文件中的 T4 状态合同。

## 第一轮审阅修复（2026-09-10）

根据 `docs/alignment-t4-review.md` 的两轴 finding，本轮已处理全部 3 个 Important：

1. `agent-status.ts` 的预算裁剪现在先完全舍弃 recent、counters、tools、最近工具、
   工具/队列/轮次、detail 和 revision 等低优先字段，最后才裁未完成 TODO；phase、focus
   和未完成 TODO 保持最高优先级。极值回归在修复前稳定得到 `todo=6`，修复后在最终
   JSON envelope 不超过 3,200 字符的同时保留 8/8 TODO。
2. workflow 在构造每次 Provider 请求的状态投影前，先持久转换 `model_requested` 并设置
   `requesting/等待模型响应`。集成回归修复前收到 `preparing/准备上下文`，修复后收到
   与同次请求一致的 `requesting` 状态。
3. 既有 production registry 精确集合测试已加入真实注册的 `update_agent_status`；该测试
   修复前因收到集合多一项而失败，修复后通过。

Low 级 Biome import/format 问题已在不与 T5 冲突的 T4 文件中修复，包括 contracts
agent-status/messages、agent-core agent-status/run-agent、agent-status-tools 及相关测试。
`tools.ts` 正由 T5 持有，本轮未抢改；它现有的 T4 import 排序以及最终精确集合中的
`manage_reading_aids` 须在 T5 完成真实注册后一起同步，不能预先伪造测试通过。

### 红绿证据

- 预算优先级：
  `rtk proxy pnpm --filter @web-assist/agent-core exec vitest run src/agent/agent-status.test.ts -t 'drops lower priority facts before active todo when the final envelope reaches its budget'`
  修复前 1 failed（期望 8，实际 6），修复后 1/1 通过。
- 请求阶段：
  `rtk proxy pnpm --filter @web-assist/extension exec vitest run src/features/agent/workflow.test.ts -t 'reads the latest persisted status into each model request without saving the projection'`
  修复前 1 failed（期望 requesting，实际 preparing），修复后 1/1 通过。
- 精确注册集：
  `rtk proxy pnpm --filter @web-assist/extension exec vitest run src/features/agent/runtime.test.ts -t 'registers the exact approved browser Agent tool contract with capability metadata'`
  修复前 1 failed（期望集合漏 `update_agent_status`），修复后 1/1 通过。

### 修复后验证

- `rtk proxy pnpm --filter @web-assist/agent-core exec vitest run src/agent/agent-status.test.ts src/agent/run-agent.test.ts`：20/20 通过。
- `rtk proxy pnpm --filter @web-assist/extension exec vitest run src/features/agent/workflow.test.ts`：90/90 通过。
- `rtk proxy pnpm --filter @web-assist/extension exec vitest run src/features/agent/runtime.test.ts`：19/19 通过。
- `rtk proxy pnpm --filter @web-assist/contracts exec vitest run src/agent-status.test.ts`：3/3 通过。
- `rtk proxy pnpm --filter @web-assist/extension exec vitest run src/features/agent/agent-status-tools.test.ts src/features/tools/grants.test.ts src/platform/storage/agent-status.test.ts`：31/31 通过。
- PortableBackup 的 T4 Conversation 状态往返用例：1/1 通过；同文件新增的跨表一致快照测试属于 T8，不计入 T4。
- contracts、agent-core typecheck：通过。
- 14 个无冲突 T4 文件的 Biome 检查：通过；T4 路径 `git diff --check`：通过。
- extension typecheck 在本轮快照仍被 `PageAgentApp.tsx:1612,1623,1988,2000` 的并行
  阅读辅助类型错误阻断，不涉及上述 T4 文件。

本节是实现者的修复与自测记录，不作为独立复审通过结论。未读取 `.env`，未调用真实
Provider/网络服务，未提交或部署。
