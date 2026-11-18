# t116 / 0.87.8 后续验收入口

状态：`0.87.8` 候选已完成本轮隔离回归，待复核视觉基线与原生侧栏宿主。

## 当前验收（2026-11-18 UTC）

- 原始候选 `d775bab49f481e3a91ca2979d42b2f4c33ef120d` 在修复返回入口后重新跑了完整 49 项：43 通过、6 失败。日志 `/tmp/t116-suite-d775bab/full.log`。Claude 在该 MV3 包中确认了单笔保存期间的关闭确认和无更改关闭；多笔保存交错时，在同一包上复现了首笔失败、次笔仍在等待时确认按钮提前启用（`/tmp/t116-mutation/run.log`）。
- 本轮产品提交 `b6c83afb3db37994c379111192143a809ba38dec` 修复了上述竞态。待保存时保持确认禁用；保存结束后由用户确认；若有未保存的更改，明确说明关闭会丢弃，且不可选择「不再提醒」。成功保存关闭偏好的流程保留。Grok `grok-4.7` 独立复审 `0b68fa5..b6c83af` 的两处产品文件，未发现阻塞。
- 用干净提交构建的包版本仍为 `0.87.8`，`buildId=a6d85cc72876fd47`，`sourceDirty=false`，`sourceCommit=b6c83afb3db37994c379111192143a809ba38dec`。本机归档 `/tmp/t116-acceptance/chrome-mv3-b6c83afb3db37994c379111192143a809ba38dec.tgz`，SHA-256 `3f6182c806963f1dc7778368907d258f44ad651bca1756e30ff3c40fc4d8d27f`。
- 类型检查、Biome 及定向单测 3/3 通过。`SettingsView` + `SettingsShell` 首跑 99/100；唯一超时用例单独复跑 1/1 通过。日志 `/tmp/t116-acceptance/{final-types,final-biome,focused-unit,final-unit,retry-unit,clean-build}.log`。
- 修复包完整 Playwright 回归：**49/51 通过，2 项已知视觉基线失败**，无新增失败。新增返回工作台两项均通过，覆盖持久化后重新打开和两笔保存中首笔失败的情况。日志 `/tmp/t116-final-suite/full.log`。
- 已亲看新版 360×820 保存中（明色）和保存失败（暗色）截图：`/tmp/t116-final-suite/results/**/return-pending-360.png` 与 `return-unsaved-dark-360.png`。新版侧栏模型、权限页 320/360/400px 对照：`/tmp/t116-final-suite/review-shots/sidepanel-sizes.jpg`。

### 剩余验收

1. 重新审定 `settings.spec.ts` 的完整设置视觉约定。旧断言期待旧画布色；定向诊断中同步画布色后，下一条还期待透明区块（当前区块为白色）。本轮保留原断言，没把失败局部改绿。
2. 重新审定 360px 侧栏 Provider 截图基准。候选与基线的实际截图都与旧快照高度不同；对照见 `/tmp/t116-provider-golden-comparison.jpg`。本轮未更新 golden 或阈值。
3. 在原生 Chrome Side Panel 宿主复核窄宽、返回设置和待保存确认。本轮浏览器验证使用 Chromium 加载真实 MV3 扩展，侧栏运行于 `sidepanel.html` 扩展标签页。

此前六项基线债中，已通过更新测试修复分类导航横滚、宽屏设置入口、Escape 设置入口、长表 reload 后的开启状态四项。窄屏菜单入口仍纳入测试。合并判断：保留在 `polish/t116-settings`，待上述门禁复核后再并入 `main`。

## 原始候选与干净包（历史）

- 版本：`0.87.8`（patch：双设置页精修与返回工作台关闭保护）。`package.json` / `src/version.ts` / `upgrade.md` 已同步。不要在交接提交里再次 bump。
- 产品 SHA：`d775bab49f481e3a91ca2979d42b2f4c33ef120d`（`polish/t116-settings`）。相对 `origin/main` `f85036a27ba3b6b1522eab49986649554a7476f4` ahead，main 未改。
- 官方干净构建：`pnpm --filter @web-assist/extension build`，在该 clean HEAD 上完成（未跟踪 capture spec 构建期间已移出）。
  - version `0.87.8`
  - buildId `af4c78d532515f90`
  - bundleHash `af4c78d532515f90e2a6f661cbdf68ffa29ed5e2b9cb0d9bf7ca680ec1f64f20`
  - sourceCommit `d775bab49f481e3a91ca2979d42b2f4c33ef120d`（必须等于产品 HEAD）
  - sourceDirty `false`
  - builtAt `2026-11-18T02:17:46.303Z`（2026-11-17 18:17:46 PST）
- 包路径（不要把 tgz 提交进仓库）：
  - box：`/workspace/t116/chrome-mv3-d775bab49f481e3a91ca2979d42b2f4c33ef120d.tgz`
  - box BUILD：`/workspace/t116/BUILD-d775bab49f481e3a91ca2979d42b2f4c33ef120d.txt`
  - VPS：`/home/grokbot/t116/` 与 `/root/worktrees/t98-shots/t116/` 同名副本

## C5 交接门禁（历史）

- SettingsView 单测：**85/85**（日志 `C5-A-logs/settings-view-final2.log`）。含返回工作台待保存确认行为。
- typecheck：通过（`C5-A-logs/typecheck-final.log`）。
- Settings e2e 全集：**43/49 通过、6 失败**。这是在 **fixture 修复之后、返回确认产品修复（本提交 d775bab 的 SettingsView 关闭流程）之前** 跑的，不能当作修复后的 Playwright 结果，也不能写成全绿。

## 复跑本轮 51 项（1 worker，隔离 Chromium，新 Xvfb display）

```sh
cd apps/extension
export WEB_ASSIST_E2E_EXTENSION_PATH="$PWD/.output/chrome-mv3"
xvfb-run -a pnpm exec playwright test --workers=1 \
  e2e/settings-close.spec.ts e2e/settings.spec.ts e2e/settings-controls.spec.ts e2e/settings-site-scope.spec.ts \
  e2e/settings-state.spec.ts e2e/settings-help.spec.ts e2e/settings-redesign.spec.ts \
  e2e/settings-search-layout.spec.ts e2e/options-layout.spec.ts \
  e2e/options-reference-redesign.spec.ts e2e/r2-options-service.spec.ts \
  e2e/r2-sidepanel-settings.spec.ts e2e/r11-settings-caption-contrast.spec.ts \
  e2e/sidepanel-narrow.spec.ts
```

不要把 `e2e/handoff/` 下的 capture helper 并进默认门禁。测试会写 `docs/reviews/r9-sidepanel/` 下的截图和 `docs/reviews/r11-sidepanel-polish/validation/settings-caption-*.json`，收尾仅恢复本次生成的改动，不要把自动更新的 review/golden 提交进仓库。

## C5 的六项基线测试债（历史）（f85036a 同命令亦失败或同等差异；未改 golden/阈值）

1. `e2e/r2-sidepanel-settings.spec.ts`：分类导航 `expect(nav.scrollWidth <= nav.clientWidth).toBe(true)` 收到 false（允许横向滚动与断言冲突）。
2. `e2e/settings-controls.spec.ts`：从两个入口打开页面设置时 45s `Target page, context or browser has been closed`（基线同样失败）。
3. `e2e/settings-state.spec.ts`：Escape / 关闭偏好，同样 browser-closed（基线同样失败）。
4. `e2e/settings-state.spec.ts`：长表折叠，同样 browser-closed（基线同样失败）。
5. `e2e/settings.spec.ts`：完整流程背景色 Expected `rgb(247, 248, 252)`，Received `rgb(244, 244, 245)`（基线同一实色；未改 token/对比度）。
6. `e2e/settings.spec.ts` narrow Side screenshot：golden `360×816`，候选 actual `360×728`（8025 px / 3%）；基线 actual `360×746`，同样失败。不要自动更新 golden。

C4 基线同命令记录为 **40/47**。候选在 C5 fixture 修复后三项原先候选独有的 browser-closed（R11 dark、narrow Side 搜索、Side 执行模式几何）已通过：dark 正文/次级文字最低对比度 **5.825763:1**（≥4.5）；执行模式标签单行、三段可见/启用/可点。

## C5 证据位置（仓外，勿提交 tgz/海量 PNG）

- C5 报告/日志：box `/workspace/t116/C5-A-report.md`、`/workspace/t116/C5-A.PARTIAL`、`/workspace/t116/C5-A-logs/`；VPS `/root/worktrees/t98-shots/t116/` 同名。
- C5-B 只读 diff/发布风险：`/workspace/t116/C5-B-report.md`、`C5-B-findings-for-A.md`。
- 视觉截图沿用 C4（本轮关闭确认未改对话框样式/几何，C5 未新拍）：`/workspace/t116/C4-A-shots/`（23 张，宽高与文件名一致；含 side 320–600 明暗 Agent、Options 320/360/390 交互明暗、320 Agent light、1024 明暗 transport 实测间距 34px）。VPS：`/root/worktrees/t98-shots/t116/C4-A-shots/`。父级已亲看其中 side-440 light、Options 320 dark 交互、1024 dark transport。
- 更早 C3 布局修复图：`/workspace/t116/C3-A-shots/`；C2 全 tab 联系表：`/workspace/t116/c2-595d6b6/` 与 `contact-sheets/`。Options「860」组不是 1280。
- 交接辅助 capture：`apps/extension/e2e/handoff/c2-settings-capture.spec.ts`、`c3-settings-layout-capture.spec.ts`（默认排除出普通 e2e）。

## 约束

复跑前核对包的 `build-info.json`，不要加载过期的 `chrome-mv3-dev`。不要恢复已删除的设置搜索或密度开关；不要为参考稿造未接线控件；不要改 golden/阈值来「通过」；不要碰 `/root/web-assist` 用户脏 review 树。
