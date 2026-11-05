# R11 侧栏视觉对照

基点：`origin/main aa49752735233eca97903f74afa81efb14dcfe1b`。只在 `feat/r11-sidepanel-polish` 提交，不合并、不推送。

## 重现

在仓库根目录构建 `pnpm --filter @web-assist/extension build`，然后在 `apps/extension` 执行：

```sh
R11_ROUND=round-3 pnpm exec playwright test e2e/r11-sidepanel-visual.spec.ts
pnpm exec playwright test e2e/r11-hud-edge.spec.ts
pnpm exec playwright test e2e/r11-contrast.spec.ts e2e/r11-site-override.spec.ts e2e/r11-sidepanel-behavior.spec.ts
```

`R11_DESIGN_DIR` 默认 `/tmp/r9-design`。真实 Chromium 加载本 worktree 的生产扩展构建，使用独立临时 profile；目标是 `chrome-extension://…/sidepanel.html`，不是静态组件展示页。浏览器窗口侧栏容器本身不在本工具覆盖范围。

所有截图 `deviceScaleFactor=2`，标准画布 400×820；G 为 360×820。每页目录含 `design.png`、`real.png`、`diff.png`、`overlay.png`、`side-by-side.png`、`metrics.json`，另记录布局的 `geometry.json`。`responsive/` 覆盖 320/360/400、浅/暗主题。

仅 e2e helper 拦截扩展 RPC，使用 contracts schema 验证的合成会话、步骤、思考、审批、历史、任务、源码和 Overlay 数据。宿主页 github.com URL 由 Playwright route 提供，不访问真实 GitHub。产品没有插入演示数据。差分比例是观察数据，没有用阈值断言宣称达到 1:1。

## 迭代记录

- `baseline/`：aa49752 原实现；空状态、聊天、设置、任务、源码、菜单、历史、暗色。
- `round-1/`：原稿对照工具、侧栏配色/字体、菜单二级操作、历史单行布局，任务/源码首轮。
- `round-2/`：任务/源码结构收敛、设置压缩首轮；逐张对照后继续调整。历史行发现隐藏菜单仍在文档流中占28px，已通过绝对定位修正。
- `round-3/`：源码统一卡片与可选中代码行；运行任务真实点击后发现旧窄屏规则隐藏列表，继续修复；设置发现 CSS 变量循环引用，继续修复。
- `round-4/`：任务列表与详情同页、持久任务真实计数；设置说明改为行内展开，复核三档宽度的控件边界和键盘焦点。

## Mini HUD 左缘

`hud-edge/` 保存宿主页浅暗、320/360/400 多行输入实拍及 `geometry.json`。目前未复现深色竖块；文档左右 padding 为0，HUD 的可见子元素没有侵入左侧8px。先前对停靠占位的源码推测没有运行证据，不作为原因。未据此修改 HUD 产品代码。

最终逐页差异、独立复审后对比度修复和门禁见 [VISUAL-DIFF.md](VISUAL-DIFF.md)。
