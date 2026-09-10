# T4 状态记事本独立审阅

日期：2026-09-10

## 结论

| 维度 | 结论 | Critical | Important |
| --- | --- | ---: | ---: |
| Spec compliance | 不通过 | 0 | 2 |
| Code quality | 不通过 | 0 | 1 |
| 合计 | 不通过 | 0 | 3 |

另有 1 个 Low 级 Biome 整洁性问题，不计入上表 Important 数量。

审阅范围仅为 `docs/alignment-t4-brief.md`、`docs/alignment.md` 8.2、
`docs/alignment-t4-report.md`、`/private/tmp/web-assist-t4-review.patch` 及当前 T4
源码。上游对照实际位于
`../web-assist-server/userscript/tampermonkey.web-assist.js`；项目说明中的
`../wuji-bot/tampermonkey.web-assist.js` 当前不存在。未审 T5/T6/T9；并行 T8 对
`backup/export.ts` 与 `backup.test.ts` 的跨表一致快照改动也不在本审阅范围，本文只判断
T4 的 Conversation `agentStatus` 往返。

## Spec compliance

### Important 1：预算裁剪会先丢未完成 TODO，却保留低优先字段

`packages/agent-core/src/agent/agent-status.ts:111-123` 的裁剪顺序只把
`recent/counters/tools` 各缩到 1 项，随后就开始删除 `todo`。这不满足 brief 第 4 条
“先保留 phase/focus/未完成 todo，再舍弃低优先项”。合法极值输入下，持久 notebook
中的 8 个未完成 TODO 只有 6 个进入模型请求，同时仍保留 1 个 recent、1 个 counter
和 1 个 tool 统计。

复现（只读诊断，未写文件）：

```text
rtk bun -e 'import {buildAgentStatusSnapshot,createAgentStatusMessage} from "./packages/agent-core/src/agent/agent-status.ts"; import {createId} from "./packages/contracts/src/index.ts"; const r=(s,n)=>s.repeat(n).slice(0,n); const notebook={revision:Number.MAX_SAFE_INTEGER,focus:r("焦",220),todo:Array.from({length:8},(_,i)=>({id:r(String(i),80),text:r("待",180),status:"in_progress"})),recent:Array.from({length:3},()=>r("近",180)),counters:Object.fromEntries(Array.from({length:8},(_,i)=>[r(String(i),60),1000000])),updatedAt:1}; const snapshot=buildAgentStatusSnapshot({notebook,phase:r("阶",80),detail:r("详",160),iteration:1000000,maxIterations:1000000,queue:1000000,toolCalls:1000000,tools:Object.fromEntries(Array.from({length:8},(_,i)=>[r(String(i+1),60),1000000])),lastTool:r("工",80),lastToolStatus:r("态",40)}); const message=createAgentStatusMessage(createId("conversation"),snapshot,1); console.log(JSON.stringify({length:message.content.length,todo:snapshot.todo?.length,recent:snapshot.recent?.length,counters:Object.keys(snapshot.counters??{}).length,tools:Object.keys(snapshot.tools??{}).length}));'
```

实际输出：

```json
{"length":3092,"todo":6,"recent":1,"counters":1,"tools":1}
```

最终 JSON envelope 的 3200 字符总预算本身成立；问题是预算内的保留优先级错误。

### Important 2：Provider 收到的是请求前一阶段，而不是当前 requesting 阶段

`packages/agent-core/src/agent/run-agent.ts:228` 先调用 `getAgentStatus()` 并构造请求；
`apps/extension/src/features/agent/workflow.ts:1989-1993` 直到进入包装后的
`stream(request)` 才把 activity 更新为 `requesting`。因此首轮请求携带
`phase=preparing/detail=准备上下文`，工具后的下一轮也可能携带上一阶段；状态 envelope
与同一次真实 Provider 请求的运行阶段不一致。

上游在 `tampermonkey.web-assist.js:24961-24965` 先执行
`setActivity("requesting", ...)`，再生成并注入状态。可在现有
`apps/extension/src/features/agent/workflow.test.ts:921` 的 `requests` 捕获测试中解析首个
`agent-status` payload 复现当前 `preparing` 值。

## Code quality

### Important 3：已有精确工具注册契约测试被 T4 改坏

生产 registry 已注册 `update_agent_status`，但
`apps/extension/src/features/agent/runtime.test.ts:403` 的精确工具集合仍是旧的 56 项。
以下现有测试确定失败：

```text
rtk proxy pnpm --filter @web-assist/extension exec vitest run src/features/agent/runtime.test.ts -t 'registers the exact approved browser Agent tool contract with capability metadata'
```

结果：1 failed，收到集合比期望多 `update_agent_status`。这使扩展现有回归集不闭环，
也说明 T4 报告只运行新增聚焦测试，漏掉了被生产注册入口直接影响的既有契约测试。

### Low：T4 生产文件未通过 Biome

以下检查返回 7 个可自动修复错误，涉及 import 排序和格式：

```text
rtk proxy pnpm exec biome check packages/contracts/src/agent-status.ts packages/contracts/src/messages.ts packages/agent-core/src/agent/agent-status.ts packages/agent-core/src/agent/run-agent.ts apps/extension/src/features/agent/agent-status-tools.ts apps/extension/src/features/agent/tools.ts apps/extension/src/features/tools/dispatcher.ts apps/extension/src/platform/storage/repositories.ts
```

错误位于 `agent-status.ts`、`messages.ts`、`run-agent.ts`、
`agent-status-tools.ts`、`tools.ts`；`dispatcher.ts` 与 `repositories.ts` 在该命令中通过。

## 已确认符合项

- contracts 集中定义 notebook/patch/result，旧 Conversation 允许无 `agentStatus`；字段边界、
  merge/replace/clear、冲突结果及 prototype key 处理有聚焦测试。
- `ConversationRepository.updateAgentStatus()` 在一个读写事务内由 `runId` 解析会话、比较
  revision、递增 notebook 与 conversation revision，并通过 AbortSignal 中止事务。
- `dispatcher.ts:39-75` 的 `read_only`/`guarded` 例外精确绑定工具名及完整 capability；
  其他 local reversible write 仍需 guarded grant。
- 状态 JSON 使用 `source=agent-status`、`trust=untrusted`、`ephemeral=true`，按最终 envelope
  计入 3200 字符；每个正常轮次与模型输入恢复重试都重新生成，不累积到 transcript、
  压缩输入或授权状态。
- `ConversationRepository.save()` 保留较新 notebook/revision；workflow 的 `saveMessage()`
  也先读当前 aggregate，messageIds 与消息集合保持一致。
- continue/restart 同会话保留 notebook；`forkConversation()` 创建新 Conversation 时不复制
  notebook。PortableBackup 通过 Conversation schema 完成往返。

## 验证与边界

通过：

- contracts 状态测试 3/3。
- agent-core 状态与 run-agent 测试 19/19。
- extension T4 聚焦测试 127/127。
- contracts、agent-core typecheck。
- T4 路径 `git diff --check`。

未通过但排除出 T4 finding：extension typecheck 的 4 个错误均在
`src/app/PageAgentApp.tsx:1612,1623,1988,2000`，属于并行阅读辅助改动；
complete-tools 精确上游集合测试当前仅缺 `manage_reading_aids`，属于 T5。

未执行真实 Provider、网络 API、真实 Chrome E2E、完整测试或构建；未读取 `.env`、未提交、
未修改生产或测试文件。
