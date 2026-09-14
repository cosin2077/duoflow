# Web Assist Alignment Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 修复本轮代码审查发现的功能对齐、数据一致性、类型契约和错误边界问题。

**Architecture:** 保持现有 MV3 分层。页面目标与标注渲染由 content runtime 持有，后台只通过受控 RPC 传递已绑定目标；Server/Drive adapter 统一返回 contracts 类型并使用领域错误。Archive 保留私有完整备份，同时补齐可互操作站点覆盖。

**Tech Stack:** TypeScript, Zod, Vitest, WXT, Dexie, Chrome MV3 RPC。

**Spec:** `docs/alignment.md`

## Global Constraints

- 保留当前用户未提交改动；本工作树当前干净。
- 所有行为修复先写能失败的回归测试，再改生产代码。
- 不宣称真实 Chromium、Drive/OAuth 或 Server fixture 已验证，除非实际运行。
- 结束时删除 WXT/test 生成物和临时进程，`git status` 仅保留本次实现文件。

### Task 1: Secure Model-to-Annotation Materialization

**Files:**
- Modify: `apps/extension/src/features/agent/research-tools.ts`
- Test: `apps/extension/src/features/agent/complete-tools.test.ts`

- [ ] 增加模型结果 binding target 与模型 value 伪造 target 的失败测试。
- [ ] 按 result item 的 `binding.target` 物化 create change，只允许模型输出 presentation/content/purpose。
- [ ] 保持 owner、document、pageKey 校验和 item selection。
- [ ] 运行相关 agent tests。

### Task 2: Wire Annotation Renderer Through Content RPC

**Files:**
- Modify: `apps/extension/src/features/research/annotation-v3.ts`, `apps/extension/src/features/research/routes.ts`, `apps/extension/src/content/executor.ts`, `apps/extension/src/content/page-control/types.ts`, `apps/extension/entrypoints/background.ts`
- Test: `apps/extension/src/features/research/annotation-v3.test.ts`, `apps/extension/src/content/executor.test.ts`

- [ ] 增加 apply 后要求 renderer 状态为 rendered 的测试。
- [ ] 增加 content command 以在当前 document body 使用 `PageAnnotationRenderer` reconcile/reveal/clear。
- [ ] 后台把提交的记录发送到绑定页面，提交成功但渲染失败时返回明确 coverage/error，不伪造 rendered。
- [ ] 运行 annotation/content tests。

### Task 3: Make PageContent Selection and Limits Exact

**Files:**
- Modify: `apps/extension/src/content/page-content.ts`
- Test: `apps/extension/src/content/page-content.test.ts`

- [ ] 增加跨文本节点部分选区测试，确认返回文本仅来自 Range。
- [ ] 实现 Range-aware block runs、偏移和 selection snapshot。
- [ ] 增加 textRef maxChars/continuation 回归测试并保持资源绑定。
- [ ] 运行 PageContent tests。

### Task 4: Align Model Timeout and Resource Leases

**Files:**
- Modify: `packages/contracts/src/tools.ts`, `apps/extension/src/features/agent/model-tools.ts`, `apps/extension/entrypoints/background.ts`
- Test: `apps/extension/src/features/agent/model-processing.test.ts`, `apps/extension/src/features/tools/dispatcher.test.ts`

- [ ] 增加 600 秒 descriptor/dispatch 合同测试。
- [ ] 让 llm_process 超时按请求参数计算并保留清理 grace period。
- [ ] 注入 retain/release resource callbacks，确保 abort、失败和完成都释放租约。
- [ ] 运行 model/dispatcher tests。

### Task 5: Harden Drive Agent Storage

**Files:**
- Modify: `apps/extension/src/features/drive/client.ts`, `apps/extension/src/features/agent/drive-adapter.ts`
- Test: `apps/extension/src/features/agent/drive-adapter.test.ts`

- [ ] 增加并发外部修改、重复路径、sidecar 上传失败和删除部分失败测试。
- [ ] 使用 Drive resource ETag/If-Match；只把 NOT_FOUND 视为不存在，其余读取错误直接失败。
- [ ] 对正文/sidecar 更新和删除增加补偿回滚并报告不确定副作用。
- [ ] 检测同路径重复资源，拒绝静默选择第一个。

### Task 6: Complete Archive Coverage and Route Contracts

**Files:**
- Modify: `apps/extension/src/features/backup/extension-archive.ts`, `apps/extension/src/features/server/routes.ts`
- Test: `apps/extension/src/features/backup/extension-archive.test.ts`, `apps/extension/src/features/server/routes.test.ts`

- [ ] 增加无 Run 会话归档 coverage 测试。
- [ ] 将可识别 origin 的 conversation/page records 纳入 site；无法识别时记录 limitation/missing，不静默丢弃。
- [ ] 复用 Agent Storage path/etag schemas，拒绝互斥条件同时出现。
- [ ] 运行 archive/server route tests。

### Task 7: Centralize Adapter Types and Domain Errors

**Files:**
- Modify: `packages/contracts/src/agent-storage.ts`, `apps/extension/src/features/agent/agent-storage.ts`, `apps/extension/src/features/agent/drive-adapter.ts`, `apps/extension/src/features/agent/model-processing.ts`
- Test: affected unit tests and typecheck

- [ ] 将 adapter response/file/catalog 类型集中到 contracts。
- [ ] 用可判别领域错误替换裸 Error/message 分派。
- [ ] 删除重复类型和不必要 cast，保持 Zod boundary validation。
- [ ] 运行 extension typecheck。

### Task 8: Refresh Alignment Evidence and Verify

**Files:**
- Modify: `docs/alignment.md`, `docs/alignment-execution.md`

- [ ] 更新实际 HEAD、已修复项和剩余真实 Oracle 缺口。
- [ ] 运行定向测试、extension typecheck、`git diff --check`。
- [ ] 清理 `.wxt`、`.output`、临时文件和测试进程。
- [ ] 确认 `git status --short --branch` 并输出修复结果。
