# T4 状态记事本执行约束

权威规格：alignment.md 第 8.2 节；上游脚本 `AGENT_STATUS_DEF`、`normalizeAgentStatusNotebook`、`applyAgentStatusNotebook`、`buildAgentStatusSnapshot`、`formatAgentStatusForModel`。

文件所有权：packages/contracts/src/messages.ts 与新 agent-status.ts、packages/agent-core 的状态投影模块、apps/extension/src/features/agent 新 agent-status-tools.ts、tools.ts、workflow.ts、platform/storage/repositories.ts；相关 tests、exports；可以添加 Conversation 可选字段，不要修改 research/settings 合同。

1. 共享 Notebook/patch/result 类型放 contracts，避免定义多个版本。Notebook 有 revision/focus/todo/recent/counters/updatedAt，旧会话允许无该字段。focus 220、todo最多8（text180/id80/合法状态）、recent最多3且180、counters最多8/名称60/0至1000000整数；规范化按上游，避免不受限 prototype keys。
2. 仓库在单个读写事务读当前 notebook，检查 expected_revision，merge/replace/clear，再递增 notebook revision 和 conversation revision。冲突不写入，返回 status_conflict；AbortSignal 在事务提交前校验；用 call.runId 查 run.conversationId，不能相信模型传入 conversation ID。
3. update_agent_status 注册到真实 createBrowserToolRegistry，仅改当前会话受限状态，避免写后被 workflow 旧 conversation aggregate 覆盖。保留 messageIds/消息一致性；正常 guarded 不反复请求授权。若现有 read_only 规则与上游内部状态例外冲突，报告并集中收口，不能伪装为页面读取绕过权限。
4. 每次真实 Provider 请求前从最新持久 notebook 生成 ephemeral untrusted context envelope，与运行阶段/队列/工具计数分层。3200字符总预算含wrapper；先保留phase/focus/未完成todo，再舍弃低优先项。内容转义，不进入持久 transcript、压缩或授权。复用 prepareMessages 管线，不能覆盖多模态prepare逻辑；重试不得累积多个状态块。
5. 分支不复制未来消息产生的 notebook（新分支重置），继续/重启同会话保留；PortableBackup通过Conversation字段保留，恢复解析不得丢失。验证行为并明确此原生设计。
6. 聚焦测试：规范化/merge/replace/clear、revision并发冲突、停止时拒绝写入、上下文预算/注入字符串、每轮更新可见且不污染永久消息、后续saveMessage不丢notebook、备份往返与分支重置。

不执行网络请求，不改上游、不提交、不启动子代理。使用 rtk/pnpm；先失败测试再实现。报告 docs/alignment-t4-report.md，列入口、接口、精确命令/通过数/遗留。
