# 页面交接与消息界面复核（0.87.5）

使用 Playwright 的隔离 Chromium profile 加载本轮 Chrome MV3 生产构建，配合仓库内的本地测试页面与模型响应夹具。`sidepanel.html` 在扩展标签页中打开，能核对组件布局与样式，但不等于原生 Chrome Side Panel 宿主验收。

- [页面交接状态，710×770](page-handoff-710x770.png)：页面失去输入权后只有底部交接卡。
- [页面操作栏，400px](page-actions-400.png)、[320px](page-actions-320.png)、[320px 深色](page-actions-dark-320.png)：操作栏无需悬停即可见。
- [侧栏操作栏，320px](sidepanel-actions-320.png)、[320px 深色](sidepanel-actions-dark-320.png)：Agent 身份与用户气泡层次，以及常驻操作栏。
- [关联页上限提示清除，360px](sidepanel-limit-cleared-360.png)：选满 3 页并尝试第 4 页后，删除一页，提示消失；随后可重新关联第 4 页。

定向命令：`pnpm --filter @web-assist/extension exec playwright test e2e/message-actions-visible.spec.ts e2e/page-handoff-status.spec.ts e2e/related-page.spec.ts`（4/4 通过）。
