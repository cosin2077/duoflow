# T3 Lightbox 嵌套 modal 修复报告

日期：2026-09-10

## 结果

已修复 T3 独立审阅中的唯一 Important：Markdown Lightbox 声明
`aria-modal="true"` 时现在以 `modal: true` 注册到统一 Dialog 栈。嵌套 Lightbox
不会再撤销外层 modal 的 inert；关闭内层、关闭外层和卸载 ShadowRoot host 后，焦点与
`body` 滚动锁均恢复。

本报告只覆盖 T3 Lightbox/modal 修复，不代表整个 T3、全仓类型检查或项目整体对齐已完成。

## 代码与回归

- `apps/extension/src/features/chat/SafeMarkdown.tsx`：将 Lightbox 的管理器选项从
  `modal: false` 改为 `modal: true`，使 DOM 的 `aria-modal="true"` 与 inert 语义一致。
- `apps/extension/src/features/chat/ChatShell.test.tsx`：修正独立 Lightbox 的旧“不
  inert”预期；新增外层 modal → Markdown Lightbox → 关闭内层 → 关闭外层回归，断言
  背景 inert、外层恢复、图片触发器焦点和滚动锁；新增 ShadowRoot host 卸载时释放
  Lightbox 滚动锁的回归。
- `apps/extension/src/platform/ui/use-managed-dialog.test.tsx`：新增独立 Dialog 栈
  回归，断言多层 modal 背景隔离和逐层触发器焦点恢复。

`use-managed-dialog.ts`、`ui-root.ts` 的既有 T3 实现未在本修复中改动；`PageAgentApp`、
设置组件及 T5/T6 文件未改动。

## 验证

红灯阶段（修改实现前）：

```text
rtk proxy pnpm --filter @web-assist/extension exec vitest run src/features/chat/ChatShell.test.tsx -t 'Markdown|outer modal'
```

结果为 2 个失败：独立 Lightbox 的 `container.inert` 未设置，嵌套 Lightbox 的外层
modal 容器 `inert` 未设置。

修复后的聚焦测试：

```text
rtk proxy pnpm --filter @web-assist/extension exec vitest run src/platform/ui/use-managed-dialog.test.tsx src/platform/ui/ui-root.test.ts src/features/chat/ChatShell.test.tsx
```

3 个文件、69/69 通过。

格式检查：

```text
rtk pnpm exec biome check apps/extension/src/features/chat/ChatShell.test.tsx apps/extension/src/features/chat/SafeMarkdown.tsx apps/extension/src/platform/ui/use-managed-dialog.test.tsx apps/extension/src/platform/ui/use-managed-dialog.ts
```

4 个文件通过。

扩展构建：

```text
rtk proxy pnpm --filter @web-assist/extension build
```

通过；仅有既有大 chunk warning。

类型检查：

```text
rtk proxy pnpm --filter @web-assist/extension typecheck
```

未通过，发现 13 个工作树其他改动产生的诊断：`PageAgentApp.tsx` 4 个，以及
`features/backup/archive.test.ts` 缺失 `archive` 模块和 8 个隐式 `any`。本修复涉及的
文件未产生类型诊断。

真实 Chromium（fixture 本地 provider server、临时 profile；首次因监听权限 EPERM，按
任务范围提升权限后重跑）：

```text
rtk proxy pnpm --filter @web-assist/extension exec playwright test e2e/page-shell.spec.ts -g 'Markdown Lightbox|skips CSS-collapsed controls'
```

提升权限后的结果为 1/2：`skips CSS-collapsed controls` 通过；Lightbox 用例在
`getByRole("img", { name: "远程图" })` 等待 12 秒后失败，当前 page-shell 用例没有在
配置 provider 后准备出该 fixture 图片，因此未进入 Lightbox 断言。该失败不提供本次
modal 实现的浏览器通过证据，也不是本修复新增的断言失败。

未运行全量 Vitest、全量 E2E、视觉 Oracle、真实 Server/API 或部署；未读取 `.env`；未
提交或推送。测试产生的 Playwright 临时结果仅用于本次验证。
