# R3-B 交叉评审修复与门禁结果

评审：claude 6504405，复核对象 `0e84668`。本轮只在 `fix/r3b-header-narrow` 提交；未 push/merge，未操作 `/root/web-assist` 主 worktree，未读取/打印真实凭据。

## 修复与证据

| 项目 | 实现与验证 |
| --- | --- |
| B1 | ProviderForm 的已配置 API Key placeholder 改为“已配置”。320px 实际扩展页面读取 placeholder、字体、padding 与可用宽度，用 Canvas 测量文字（不读取 input.value），断言文字宽度不超过可用宽度并截图。 |
| B2 | `.wa-sidepanel-actions-host .wa-header-button` 同时设置 width/height/min-width/min-height 为 32px，覆盖窄屏 44px 最小尺寸。页面浮层的触控规则不变。 |
| B3 | 更新 page-shell 的会话标题断言及 6 处侧栏“设置”按钮定位：page-shell、r3c-sidepanel（2 处）、settings-controls、settings-search-layout、settings。upstream/visual oracle 中“设置”是上游油猴 menuitem，未错误改名；两文件均实际运行。 |
| B4 | 源码 CSS Chromium 测试与实际扩展页面 E2E 均在 320/360/400/480/600 断言七个导航/动作控件为 32×32px。E2E 验证 DOM 顺序及从左到右的视觉顺序一致，新增 320px placeholder 完整可见测试。 |
| S1 | 历史菜单补 left:auto；五档宽度检查右边界贴视口右侧 8px，消除窄屏遗留 left 约束。 |
| S3 | page-shell 最大化预期按现有 WP6 宽面板设计修正：1280px 为 [512,0,768,900]，390px 保持全宽。未修改最大化产品实现。两档均通过。 |
| DOM/Tab 顺序 | 去除 order:-1，把侧栏“新建”实际放在“历史”前；页面浮层仍保留原来的历史/新建顺序。按钮复用同一 JSX 定义，静态按钮数量仍为 318。 |
| 扩围发现 | R3-C 关闭扩展场景中，长扩展站点名曾把不可用警告图标挤到 right=417（视口 320）。把标签文字放进可收缩、省略的 span，图标独立 flex:none；没有忽略溢出断言。R3-C 完整场景现已通过。 |
| 测试环境 | upstream-oracle 初轮 9 场景因缺 headless-shell 无法启动；Playwright use.channel 改为 chromium，与既有扩展 fixture 一致，复用已安装完整 Chromium，无安装新浏览器。11 项 upstream-oracle 最终均实际通过。 |

回归先红后绿：新增尺寸断言在旧源码的 320/360/400/480 失败、600 通过；旧构建的 placeholder 用例失败。修复后定向 77 项通过，长站点名修复后 SidePanel/源码 CSS 几何 51 项通过。

## 本轮提交

- `c34bbd7` `[R3B Q5 Q8] Fix narrow key hint and enforce 32px header controls in DOM order`
- `0ccc28d` `[R3B Q5 Q8] Align existing E2E navigation and WP6 maximize expectations`
- `2d57c05` `[R3B Q8] Keep unavailable-page chip icons inside narrow panels and run oracle on installed Chromium`
- 最后的报告提交仅增加本报告、历史报告链接及 upgrade 说明，不改变产品代码。

## 文件

产品：`src/features/settings/ProviderForm.tsx`、`src/features/chat/ChatShell.tsx`、`src/features/sidepanel/SidePanelChat.tsx`、`src/styles/surfaces.css`。

回归：`src/app/ExtensionShell.test.tsx`、`src/features/settings/SettingsView.test.tsx`、`src/features/chat/sidepanel-layout.test.ts`；`e2e/page-shell.spec.ts`、`r3c-sidepanel.spec.ts`、`settings-controls.spec.ts`、`settings-search-layout.spec.ts`、`settings.spec.ts`、`sidepanel-narrow.spec.ts`；`playwright.config.ts`。以上均相对 `apps/extension/`。另更新根目录 `upgrade.md` 与评审报告。

## 门禁

| 命令/范围 | 最终结果 |
| --- | --- |
| pnpm install --frozen-lockfile | PASS，锁文件无变化 |
| pnpm typecheck | PASS |
| pnpm -r test -- --maxWorkers=2 | PASS：website 2、server 222、contracts 74、companion 26、agent-core 297、extension 3161（306 文件） |
| pnpm --filter @web-assist/extension build | PASS；0.83.0、源码提交 2d57c05bb3f2、指纹 be315139db8e0616 |
| node scripts/check-style-tokens.mjs | PASS |
| node scripts/check-button-accessible-names.mjs | PASS；81 文件，318 按钮，名称缺失 0；数量未增加 |
| pnpm test:scripts | PASS，61 项 |
| Biome：本轮 14 个 TS/TSX/CSS 改动文件 | 退出 0，14 warnings |
| Biome：累计相对 9b0c7a2 的全部 TS/TSX/CSS/MJS 改动 | 退出 0，详见归档日志；未启用 warnings-as-errors |
| git diff --check | PASS |
| 评审要求的 8 个 E2E 文件 | **退出 1：47 场景，36 通过、11 失败**；没有把它报告为全绿 |

最终 E2E 命令：

```sh
pnpm --filter @web-assist/extension exec playwright test e2e/page-shell.spec.ts e2e/r3c-sidepanel.spec.ts e2e/settings-controls.spec.ts e2e/settings-search-layout.spec.ts e2e/settings.spec.ts e2e/upstream-oracle.spec.ts e2e/visual-oracle.spec.ts e2e/sidepanel-narrow.spec.ts --output=/tmp/r3bf-final-e2e-results
```

| E2E 文件 | 通过 | 失败 |
| --- | ---: | ---: |
| page-shell | 12 | 0 |
| r3c-sidepanel | 1 | 0 |
| settings-controls | 6 | 0 |
| settings-search-layout | 2 | 0 |
| settings | 2 | 2 |
| sidepanel-narrow | 2 | 0 |
| upstream-oracle | 11 | 0 |
| visual-oracle | 0 | 9 |

## 11 个失败的基线对照

在 `/tmp` 临时 detached worktree 中将**产品源码固定为 0e84668**，单独构建；产品指纹 b11187690e48339a，与复核前构建一致。只给测试使用修正后的 settings 导航定位及已安装 Chromium channel，让测试能走到原有断言。没有改产品源码、快照或容差。

运行 settings + visual-oracle 共 13 场景：2 通过、11 失败。最终新分支的失败集合与此基线集合**完全相同**，已用脚本比对并归档 `/tmp/r3bf-evidence/e2e-baseline-comparison.json`。

- settings 两项：options 几何要求 <=16，实际约 93.89；窄屏 status 截图基准为 340×189，实际 336×195。
- visual-oracle 九项：空态、设置结构、provider site-save、完成消息、工具调用、流式消息及三种主题/移动端场景。示例：上游 composer 105px，扩展 109px；基线与当前均如此。
- 未扩大本轮范围重做这些旧几何/像素预期，也未更新截图基准掩盖失败。详细场景名与错误上下文保留在日志/测试输出。

## 证据与边界

- 最终日志、基线对照 JSON、320px API Key 和附件/运行截图：`/tmp/r3bf-evidence/`。
- 完整最终浏览器输出：`/tmp/r3bf-final-e2e-results/`；旧基线输出：`/tmp/r3bf-baseline-results/`。
- 临时 baseline worktree 已移除；浏览器测试已退出，占用登记已释放，未新增持久服务。
- 实跑为隔离 Chromium 中加载 MV3 构建的扩展页面；仍未进行 Chrome 原生侧栏拖拽/缩放及用户持久 profile 验证。运行态 handoff/composer 的上一轮证据边界仍适用。
