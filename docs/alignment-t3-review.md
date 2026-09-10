# T3 修复独立复审

日期：2026-09-10

## 结论

原 Important 已解决。Markdown Lightbox 的 DOM 声明为 `aria-modal="true"`，现在也以
`modal: true` 注册到 `useManagedDialog`；嵌套 Lightbox 打开时会隔离外层 modal，关闭
内层后会重新按外层栈顶计算 inert，不会提前恢复背景。

本次 scoped re-review 未发现新增 Critical 或 Important。

## 核对结果

- `SafeMarkdown.tsx` 将 Lightbox 的显式图片触发器和 `modal: true` 一并交给统一 Dialog
  管理器，DOM 语义、焦点管理和 inert 行为一致。
- `use-managed-dialog.ts` 按 `Document`/`ShadowRoot` 分栈，只对每个 scope 的栈顶 modal
  应用 inert；每次入栈或退出都会先恢复保存值，再从所有活动栈重算，因此关闭内层时
  外层隔离仍保留。不同 root 的栈彼此独立，共享 inert 快照只用于合并重算，不会互相
  删除栈状态。
- 触发器仅在仍连接且非 inert 时恢复焦点；Markdown renderer 保持稳定，消息内容重渲染
  的回归证明图片节点及焦点恢复路径仍有效。
- ShadowRoot UI 卸载会触发 Lightbox 和外层 Dialog 的 effect cleanup，移除栈项并重算
  inert；`lockDocumentScroll` 按 `Document` 引用计数且释放幂等，最后一个锁释放后恢复原
  `body.style.overflow`。
- 新增回归覆盖独立 Lightbox、嵌套 modal 逐层关闭、逐层焦点恢复、消息重渲染和
  ShadowRoot host 卸载。多个 root 同时持有 modal 没有独立自动化用例；按当前按 scope
  分栈及全量重算逻辑检查，未发现 Critical/Important 级风险。

## 验证

```text
rtk proxy pnpm --filter @web-assist/extension exec vitest run src/platform/ui/use-managed-dialog.test.tsx src/platform/ui/ui-root.test.ts src/features/chat/ChatShell.test.tsx
```

结果：3 个文件、69/69 通过。

```text
rtk pnpm exec biome check apps/extension/src/features/chat/ChatShell.test.tsx apps/extension/src/features/chat/SafeMarkdown.tsx apps/extension/src/platform/ui/use-managed-dialog.test.tsx apps/extension/src/platform/ui/use-managed-dialog.ts
```

结果：4 个文件通过，未修改文件。

T3 已跟踪文件的 `git diff --check` 通过。

## 验证边界

本次没有重跑扩展 build 或 typecheck；修复报告已记录 build 通过，而 typecheck 被并行任务
产生的 13 个诊断阻断。真实 Chromium 的 CSS 折叠用例已通过，但 Lightbox 用例在等待未
生成的“远程图” fixture 时超时，尚未进入 Lightbox 断言。因此，当前没有真实 Chromium
对 Lightbox overlay 所有权、初始/恢复焦点、inert 和滚动锁的通过证据。

本报告只复审 T3 修复差异，不代表整个 T3 或全仓对齐完成。
