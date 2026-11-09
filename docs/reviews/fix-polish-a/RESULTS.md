# UI 悬浮提示与划词工具条复验

基线：`origin/main` `8f8efdc6f36887788e95f42f7877c6ac1e1853bf`。工作分支：`fix/polish-tooltip-selection`。

## 根因与改动

- 聊天顶栏用 `aria-label` 绘制即时 CSS tooltip，但若干按钮仍带 `title`，Chrome 因此又绘制原生提示。移除这些重复 `title`，保留 `aria-label`；截图取消按钮移除与 `data-tip` 重复的 `title`。tooltip 样式继续使用 `var(--wa-*)`。
- 划词工具条受 `positionResearchPopover` 的 220px 顶部启发式影响，屏幕顶部附近默认下置；下方只按选区底边加固定间距，没有预留相邻行高度。工具条现在优先上置，放不下再下置；下置坐标按 Range 底边 + 行高 + 8px 计算，视口边缘继续保留 12px。
- Playwright 检查渲染 DOM 中的 `.wa-chat-header button[aria-label]` 与 `button.is-close[data-tip]`，断言没有 `title`；覆盖页内面板、侧栏、菜单、页面/侧栏设置、Mini HUD 和 Options。

## 门禁

- `pnpm install --frozen-lockfile`：通过。
- `pnpm typecheck`：通过。
- Extension Vitest：334 个文件、3860 项通过。
- Agent Core Vitest：15 个文件、313 项通过。
- `pnpm test:scripts`：68 项通过。
- `node scripts/check-style-tokens.mjs`：通过。
- `node scripts/check-button-accessible-names.mjs`：89 个文件、365 个按钮通过。
- Biome 改动文件检查：通过；现有 62 条 warning 保留，新增代码无错误。
- `pnpm build`：通过。
- Playwright `page-shell.spec.ts`、`selection-toolbar.spec.ts`、`inpage-panel-style.spec.ts`：18/18 通过，使用 `.output/chrome-mv3-dev` 与独立测试 profile。

## 独立复审 P2 补修

- 工作台中的 ConversationMenu ActionMenu 启用即时 tooltip；关闭按钮用 `data-tip` 自定义提示并移除重复 `title`。ActionMenu 图标项保留 `aria-label`，以 `data-tip` 展示即时提示并移除原生 `title`；菜单静态可见文案也保留。
- 双提示 E2E 现在检查工作台历史弹层、ActionMenu 与「更多操作」子菜单打开态；对历史关闭按钮临时注入 `title`，验证该检查器拒绝页面，然后恢复 DOM 并再次通过。
- 全仓搜索了自定义提示选择器和 `data-tip` 用法；生产源码的两类自定义实现（聊天顶栏 `aria-label`、`data-tip`）都进入检查器。其他带 `title` 的弹窗关闭和设置控件没有自定义 tooltip 样式，保留其原生提示。
- 本次 follow-up：Extension typecheck 通过；ActionMenu 与 ChatShell Vitest 147/147；按钮名称审计通过；`page-shell`、`selection-toolbar`、`inpage-panel-style` 18/18 通过，增强断言后的 `inpage-panel-style` 再跑 2/2 通过。变异断言临时给关闭按钮加回 `title` 时确实捕获到重复，再移除后恢复通过。
- 图标菜单项 screenshot：[ActionMenu 即时提示](action-menu-export-tooltip.png)。

## 任务行提示补修

- `ConversationMenu.tsx` 的重命名保存按钮和九类 `.wa-task-action` 操作（恢复、放弃、打开、重试任务、重试保存、清错、停止、运行队首消息、停用定时任务）统一使用 `data-tip`，保留 `aria-label`。
- `rg -n 'title=' apps/extension/src` 全量复核：ConversationMenu 剩余命中是标题/文件文本提示，或 ActionMenu 子项的源属性；ActionMenu 在渲染时剥除子项 `title`，图标项由 `aria-label` 生成即时 tooltip。全仓自定义 tooltip 样式入口已核对，未发现额外同时输出 title 的自定义提示按钮。
- Task 面板与重命名编辑态加入 `inpage-panel-style` 检查；ChatShell Vitest 为任务动作与保存按钮断言 `data-tip` 且无 `title`。
- 本补修验证：typecheck、相关 Vitest 147/147、按钮名称审计、inpage-panel-style E2E 2/2 通过。

## 截图

- [页内顶栏 hover](page-header-hover-320.png)
- [页内设置](page-settings.png)、[侧栏设置](sidepanel-settings.png)、[Mini HUD](page-mini-hud.png)、[Options 暗色](options-dark.png)
- [选区工具条上置](selection-toolbar-above.png)、[顶部空间不足时下置](selection-toolbar-below.png)、[Top Layer 窄视口](selection-toolbar-top-layer.png)、[滚动后跟随选区](selection-toolbar-after-scroll.png)

截图均由 Playwright E2E 写入本目录。完整截图还包含页内/侧栏 320/400px、最大化、暗色与配置状态。
