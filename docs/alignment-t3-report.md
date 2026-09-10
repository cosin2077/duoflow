# T3 UI Root 与焦点管理报告

日期：2026-09-10

## 结果

T3 的 `platform/ui`、Markdown Lightbox、Inline Agent 和 ConversationMenu
焦点边界已完成本轮实现与聚焦验证。扩展页面 UI 继续使用 WXT open ShadowRoot；同一
root 内的 overlay、焦点、modal inert 和页面滚动锁现在由共享基础模块协调。

本项不是整个上游对齐完成声明。完整行为 Oracle、视觉差分和其他任务仍按
`docs/alignment.md` 的状态执行。

## 实现

- `src/platform/ui/ui-root.ts`
  - 提供 `UiRootProvider`、root 查找和 `getOverlayContainer()`，在每个 `.wa-root`
    下保持唯一的 `data-web-assist-overlay-root` 容器。
  - `deepActiveElement()` 逐层穿透 open ShadowRoot，`getFocusableElements()` 过滤
    `hidden`、`aria-hidden`、`inert` 以及祖先计算样式中的 `display: none`、
    `visibility: hidden/collapse`；可见性检查同时跨越 Shadow host，避免折叠控件进入
    Tab 环。
  - `lockDocumentScroll()` 按 Document 计数，嵌套锁只在最后一次释放时恢复原始
    `body.style.overflow`，并支持重复释放幂等。
- `src/platform/ui/use-managed-dialog.ts`
  - 按 ShadowRoot 建立 Dialog stack 和 inert 状态，处理初始焦点、Tab/Shift+Tab、
    Escape、嵌套 modal 恢复以及触发器焦点恢复。
- `src/features/chat/SafeMarkdown.tsx`
  - Lightbox portal 进入当前 `.wa-root` 的共享 overlay；使用共享滚动锁和 Dialog
    管理，支持键盘打开、缩放、Escape 和关闭后恢复图片触发器焦点。
  - 将 Markdown 图片 renderer 稳定化，避免消息重渲染替换触发器节点后无法恢复焦点。
- `src/features/chat/ConversationMenu.tsx`、`src/features/research/inline-agent.tsx`
  - 复用 Dialog 管理器，统一 ShadowRoot 内的焦点循环、Escape 和触发器恢复；菜单的
    方向键查询使用 root-aware active element 和事件 `composedPath()`。
- `src/content/mount-page-shell.tsx`、`src/styles/tokens.css`
  - 页面挂载入口注入 `UiRootProvider`，并为 overlay root 提供稳定的层级边界。

上游只读参考为 `../web-assist-server/userscript/tampermonkey.web-assist.js`：
`managedDialogFocusables`/`activateManagedDialog`（27834–27915）和
`openShotLightbox`（31056–31115）。上游 Lightbox 使用全局 `html` 层，扩展在页面
ShadowRoot 内保留 overlay，以同时满足宿主 stacking context 隔离和扩展 token 继承。

## 验证

- 先加入 CSS 折叠回归后，旧实现的 jsdom 断言稳定失败（3 个控件均被列入），修复后
  通过：`ui-root.test.ts` 4/4。
- `rtk pnpm --filter @web-assist/extension exec vitest run src/platform/ui/ui-root.test.ts src/platform/ui/use-managed-dialog.test.tsx src/features/chat/ChatShell.test.tsx src/features/research/research.test.tsx`：4 个文件、110/110 通过。
- `rtk pnpm --filter @web-assist/extension typecheck`：通过。
- `rtk pnpm exec biome check`（13 个 T3 相关文件）：通过。
- `rtk pnpm --filter @web-assist/extension build`：通过；仅有既有大 chunk 警告。
- `rtk pnpm --filter @web-assist/extension exec playwright test e2e/page-shell.spec.ts -g "Markdown Lightbox|skips CSS-collapsed controls"`：真实 Chromium 2/2 通过，覆盖 ShadowRoot 内 Lightbox 所有权、初始/恢复焦点、滚动锁和 CSS 折叠 Tab 环。
- `rtk git diff --check`：通过。

## 边界

本轮没有运行完整 Vitest、完整 E2E、上游双运行时差分或视觉像素 Oracle；未改变
`PageAgentApp`、contracts、database，也未提交或推送。`UiRootController` 保留当前
实际使用的 node containment API；ConversationMenu 的菜单自身边界继续使用组件级
`composedPath()`，避免把“整个 `.wa-root`”误当作菜单范围。T6 如出现跨组件事件边界
需求，再按具体调用增加带作用域的事件 helper。

## 独立 Important 修复追加

日期：2026-09-10

T2/T3 独立审阅发现的唯一 Important 是 Lightbox 以 `modal: false` 注册，却声明
`aria-modal="true"`，导致嵌套在外层 modal 中时刷新 inert 会解除外层隔离。修复已将
`SafeMarkdown.tsx` 的 Lightbox 注册改为 `modal: true`，并补充了以下回归：

- 外层 modal → Markdown Lightbox → 关闭内层 → 关闭外层：背景 inert、外层恢复、图片
  触发器焦点和 `body` 滚动锁均恢复。
- ShadowRoot host 卸载时仍打开 Lightbox：overlay 清理完成且滚动锁恢复。
- `use-managed-dialog` 独立多层 modal 栈：内层关闭恢复内层触发器，外层关闭恢复外层
  触发器和背景。

修复前红灯命令：

```text
rtk proxy pnpm --filter @web-assist/extension exec vitest run src/features/chat/ChatShell.test.tsx -t 'Markdown|outer modal'
```

2 个新增/修正断言失败。修复后聚焦命令：

```text
rtk proxy pnpm --filter @web-assist/extension exec vitest run src/platform/ui/use-managed-dialog.test.tsx src/platform/ui/ui-root.test.ts src/features/chat/ChatShell.test.tsx
```

3 个文件、69/69 通过；Biome 4 个相关文件通过，扩展构建通过（仅既有大 chunk warning）。
本次 `rtk proxy pnpm --filter @web-assist/extension typecheck` 仍受工作树其他改动的
13 个诊断阻断，详见 [alignment-t3-fix-report.md](alignment-t3-fix-report.md)。

按任务要求尝试真实 page-shell Chromium（fixture provider server、临时 profile）；提升
监听权限后 CSS 折叠控件用例 1/1 通过，Lightbox 用例在等待 `远程图` fixture 时超时，
未进入 Lightbox 断言。未运行全量测试、真实 API、部署或提交；未读取 `.env`。本追加不
宣称整体 T3 或项目对齐 100% 完成。
