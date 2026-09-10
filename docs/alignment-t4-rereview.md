# T4 第一轮修复独立复审

日期：2026-09-10

## 结论

`docs/alignment-t4-review.md` 报告的 3 个 Important 均已解决。本次 scoped re-review
未发现新增 Critical 或 Important。

| 结果 | Critical | Important |
| --- | ---: | ---: |
| 通过 | 0 | 0 |

本轮只复审 T4 状态记事本的第一轮修复。`tools.ts` 中 `manage_reading_aids` 的生产接线
属于 T5，明确排除；完整工具 registry 必须在 T5 完成后重新确认。

## 原 finding 复核

### Important 1：预算裁剪优先级

已解决。`buildAgentStatusSnapshot()` 超出最终 3,200 字符 envelope 预算时，依次舍弃
`recent`、`counters`、`tools`、最近工具状态、工具/队列/轮次、detail 和 revision，最后
才裁剪未完成 TODO；phase 和 focus 不参与裁剪。极值回归断言 8/8 未完成 TODO 保留，
同时最终消息不超过预算。

### Important 2：Provider 请求阶段错位

已解决。workflow 的 `getAgentStatus()` 先调用 `prepareProviderRequest()`，完成
`model_requested` 转换并持久设置 `requesting/等待模型响应`，再读取当前 run 并生成同次
请求的状态投影。模型输入恢复重试时，已有 `waiting_model` 状态不会重复转换，但会重新
发布 requesting activity 和重新生成投影。

集成回归已解析首个 Provider request 中的 `agent-status` envelope，并断言 phase/detail
为 `requesting/等待模型响应`；正常活动事件顺序仍为 preparing、requesting、streaming。

### Important 3：精确 registry 契约

已解决。`runtime.test.ts` 的精确生产工具集合已包含真实注册的
`update_agent_status`，完整 runtime 文件通过。此结论仅覆盖 T4 工具；当前不能据此确认
T5 的 `manage_reading_aids` 已进入生产 registry。

## 新回归检查

- `prepareProviderRequest()` 只在当前状态不是 `waiting_model` 时发送
  `model_requested`，避免恢复重试重复状态迁移。
- 请求投影继续由 `runAgent()` 每轮临时插入，不写入 canonical transcript；每次新请求和
  恢复请求都会重新读取状态。
- 预算裁剪结束条件仍可满足：规范化后的 phase、focus 和单个 TODO 上限远低于 3,200
  字符，低优先字段和多余 TODO 可继续裁剪。
- 未发现 T4 修复产生的行为、状态机或类型契约回归。

## 验证

```text
rtk proxy pnpm --filter @web-assist/agent-core exec vitest run src/agent/agent-status.test.ts src/agent/run-agent.test.ts
```

结果：2 个文件、20/20 通过。

```text
rtk proxy pnpm --filter @web-assist/extension exec vitest run src/features/agent/workflow.test.ts src/features/agent/runtime.test.ts
```

结果：2 个文件、109/109 通过。

对 7 个受影响源码/测试文件运行 Biome：T4 修复路径通过；仅报告
`workflow.ts:2455` 的 optional-chain warning。该行在 HEAD 中已存在，位于 T4 差异之外，
不属于本轮修复回归。T4 路径的 `git diff --check` 通过。

## 边界

未运行完整 extension 测试、真实 Provider、Chrome E2E、build 或全仓 typecheck；未读取
`.env`，未提交或部署。T5 完成 `manage_reading_aids` 生产接线后，需重跑包含该工具的
精确 registry/complete-tools 契约测试，再判断完整工具集合是否闭环。
