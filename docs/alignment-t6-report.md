# T6 同页设置外壳执行报告

状态：T6 的普通设置 projection、受限 RPC、SettingsShell 和测试已完成；`PageAgentApp` 的设置按钮接线及真实扩展浏览器验收仍由主代理协调，当前不能据此宣称同页入口闭环。

## 实现落点

- `apps/extension/src/features/settings/public.ts`
  - 用既有 contracts 生成严格 public schema 和 patch schema。
  - 页面只读取状态摘要、界面密度、历史显示、桌面通知、使用统计、页面布局，以及显式挑选的快捷键/截图/标注字段。
  - 不投影 `providers`、provider/server/search secret、`permissions`、`services`、`extensions`、`hostSelectionBySite` 或未来未挑选字段。
  - 纯 merge helper 先校验 patch，再保留完整 SettingsSnapshot 中的秘密和其他域。
- `apps/extension/src/features/settings/public-routes.ts`
  - 注册 `settings.public.get/patch`，请求参数严格校验。
  - 校验 extension id、tab/frame、Chrome `documentId`、当前 DocumentRegistry binding 和 HTTP(S) origin；origin/site 不由请求参数指定。
  - 失败在进入存储前返回 `PERMISSION_DENIED` 或 `INVALID_MESSAGE`。
- `apps/extension/src/platform/storage/settings.ts`
  - `getPublicSnapshot`/`savePublicSettings` 复用现有 `snapshotWrites` 串行队列。
  - public 更新通过完整快照合并，避免与 trusted settings 写入互相覆盖。
- `apps/extension/src/platform/messaging/background-handler.ts`、`apps/extension/entrypoints/background.ts`
  - `settings.public.*` 有独立 message route；原 `settings.*` trusted route 仍由 `isTrustedExtensionPage` 保护。
- `apps/extension/src/features/settings/SettingsShell.tsx`
  - 使用 `UiRootController` 的 overlay container，通过 portal 渲染到当前 ShadowRoot。
  - 使用 `useManagedDialog` 处理 modal focus、Tab 循环、Escape 和触发元素恢复。
  - 普通字段即时保存；保存失败回滚并提供重试；保留打开完整 trusted 设置入口。
- `apps/extension/src/styles/tokens.css`
  - 增加设置外壳的桌面/窄屏布局、状态、表单和错误态样式。

## 验证

- `rtk pnpm --filter @web-assist/extension exec vitest run src/features/settings/public.test.ts src/features/settings/public-routes.test.ts src/features/settings/SettingsShell.test.tsx src/features/settings/ServerView.test.tsx src/features/settings/SettingsView.test.tsx src/platform/messaging/background-handler.test.ts`
  - 6 个文件，64/64 通过；包含 trusted callback 单调用、旧 source 晚到 load、交错 patch 串行/失败重试和固定错误文案回归。
- `rtk pnpm --filter @web-assist/extension exec vitest run src/platform/messaging/background-handler.test.ts`
  - 5/5 通过；fixture 已兼容 `exactOptionalPropertyTypes` 并保留 Vitest mock 类型。
- `rtk proxy pnpm --filter @web-assist/extension typecheck`
  - 未过滤 typecheck 退出码为 2；T6 文件已无类型错误。
  - 剩余 4 个错误均在 T5 正在修改的 `src/app/PageAgentApp.tsx`（1612、1623、1988、2000），涉及 `TranslationCardState` 可选字段和 explanation 的 `conversationId` narrowing，不能把工作区 typecheck 写成通过。
- `rtk pnpm --filter @web-assist/extension build`
  - WXT production build passed；仅保留既有大 chunk warning。
- T6 文件 Biome 检查通过；`git diff --check` 无输出。

## 未完成边界

`PageAgentApp` 当前仍通过 `extension.open` 打开 Side Panel/Options 的完整设置页面，尚未渲染 `SettingsShell` 或传入其 `trigger`。因此本报告只确认独立模块、后台安全边界和 jsdom 行为；真实 Chromium 中从页面设置按钮打开同页外壳、ShadowRoot 焦点和保存链路需要在主代理完成接线后再验收。
