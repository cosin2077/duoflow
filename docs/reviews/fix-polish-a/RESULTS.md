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

## 截图

- [页内顶栏 hover](page-header-hover-320.png)
- [页内设置](page-settings.png)、[侧栏设置](sidepanel-settings.png)、[Mini HUD](page-mini-hud.png)、[Options 暗色](options-dark.png)
- [选区工具条上置](selection-toolbar-above.png)、[顶部空间不足时下置](selection-toolbar-below.png)、[Top Layer 窄视口](selection-toolbar-top-layer.png)、[滚动后跟随选区](selection-toolbar-after-scroll.png)

截图均由 Playwright E2E 写入本目录。完整截图还包含页内/侧栏 320/400px、最大化、暗色与配置状态。
