# t116 / 0.87.8 后续验收入口

状态：checkpoint 交接（2026-11-17 18:24 PST）。产品已推送到 `polish/t116-settings`。**不要合 main**，除非后续验收 agents 亲看真实截图 + diff 后由父级处理。本文件只做验收说明，不升版。官方构建仍对应产品提交 `d775bab`。

## 产品与干净包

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

## 已通过的门禁（以及未跑完的部分）

- SettingsView 单测：**85/85**（日志 `C5-A-logs/settings-view-final2.log`）。含返回工作台待保存确认行为。
- typecheck：通过（`C5-A-logs/typecheck-final.log`）。
- Settings e2e 全集：**43/49 通过、6 失败**。这是在 **fixture 修复之后、返回确认产品修复（本提交 d775bab 的 SettingsView 关闭流程）之前** 跑的，不能当作修复后的 Playwright 结果，也不能写成全绿。
- 修复后 Playwright **待验**：在 `d775bab` clean HEAD 上补跑 Side Panel「返回工作台」隔离 browser 流程（待保存时不立即离开、确认按钮在保存中禁用、保存完成后需再次明确确认；必要时覆盖保存失败/无效值）。通过后再更新本说明。

### 复跑 settings 全集命令（与 C5 相同，1 worker，隔离 Chromium，新 xvfb display）

```sh
cd apps/extension
xvfb-run -a pnpm exec playwright test --workers=1 \
  e2e/settings.spec.ts e2e/settings-controls.spec.ts e2e/settings-site-scope.spec.ts \
  e2e/settings-state.spec.ts e2e/settings-help.spec.ts e2e/settings-redesign.spec.ts \
  e2e/settings-search-layout.spec.ts e2e/options-layout.spec.ts \
  e2e/options-reference-redesign.spec.ts e2e/r2-options-service.spec.ts \
  e2e/r2-sidepanel-settings.spec.ts e2e/r11-settings-caption-contrast.spec.ts \
  e2e/sidepanel-narrow.spec.ts
```

不要把 `e2e/handoff/` 下的 capture helper 并进默认门禁。R11 contrast 测试会写 `docs/reviews/r11-sidepanel-polish/validation/settings-caption-*.json`，跑完后应恢复，不要把自动更新的 review/golden 提交进仓库。

## 六项基线测试债（f85036a 同命令亦失败或同等差异；未改 golden/阈值）

1. `e2e/r2-sidepanel-settings.spec.ts`：分类导航 `expect(nav.scrollWidth <= nav.clientWidth).toBe(true)` 收到 false（允许横向滚动与断言冲突）。
2. `e2e/settings-controls.spec.ts`：从两个入口打开页面设置时 45s `Target page, context or browser has been closed`（基线同样失败）。
3. `e2e/settings-state.spec.ts`：Escape / 关闭偏好，同样 browser-closed（基线同样失败）。
4. `e2e/settings-state.spec.ts`：长表折叠，同样 browser-closed（基线同样失败）。
5. `e2e/settings.spec.ts`：完整流程背景色 Expected `rgb(247, 248, 252)`，Received `rgb(244, 244, 245)`（基线同一实色；未改 token/对比度）。
6. `e2e/settings.spec.ts` narrow Side screenshot：golden `360×816`，候选 actual `360×728`（8025 px / 3%）；基线 actual `360×746`，同样失败。不要自动更新 golden。

C4 基线同命令记录为 **40/47**。候选在 C5 fixture 修复后三项原先候选独有的 browser-closed（R11 dark、narrow Side 搜索、Side 执行模式几何）已通过：dark 正文/次级文字最低对比度 **5.825763:1**（≥4.5）；执行模式标签单行、三段可见/启用/可点。

## 证据位置（仓外，勿提交 tgz/海量 PNG）

- C5 报告/日志：box `/workspace/t116/C5-A-report.md`、`/workspace/t116/C5-A.PARTIAL`、`/workspace/t116/C5-A-logs/`；VPS `/root/worktrees/t98-shots/t116/` 同名。
- C5-B 只读 diff/发布风险：`/workspace/t116/C5-B-report.md`、`C5-B-findings-for-A.md`。
- 视觉截图沿用 C4（本轮关闭确认未改对话框样式/几何，C5 未新拍）：`/workspace/t116/C4-A-shots/`（23 张，宽高与文件名一致；含 side 320–600 明暗 Agent、Options 320/360/390 交互明暗、320 Agent light、1024 明暗 transport 实测间距 34px）。VPS：`/root/worktrees/t98-shots/t116/C4-A-shots/`。父级已亲看其中 side-440 light、Options 320 dark 交互、1024 dark transport。
- 更早 C3 布局修复图：`/workspace/t116/C3-A-shots/`；C2 全 tab 联系表：`/workspace/t116/c2-595d6b6/` 与 `contact-sheets/`。Options「860」组不是 1280。
- 交接辅助 capture：`apps/extension/e2e/handoff/c2-settings-capture.spec.ts`、`c3-settings-layout-capture.spec.ts`（默认排除出普通 e2e）。

## 未完成 / 验收时请核对

- [ ] 在 `d775bab` 上补跑返回工作台隔离 Playwright（见上），通过后再宣布该路径已验。
- [ ] 亲看新版真实截图（至少受影响页准确宽度明暗）+ `f85036a..d775bab` diff；未验收全部页面。
- [ ] 决定六项基线债：修产品、同步陈旧断言，或显式保留。不要用放宽阈值/更新 golden 掩盖。
- [ ] 是否合入 `main`：仅父级在亲审后处理。本分支不得自行合 main、不得 force-push。
- [ ] 不要加载过期 `chrome-mv3-dev`；验收包用上述 `chrome-mv3-d775bab…tgz`，并核对 unpacked `build-info.json` 与 sourceCommit。

## 约束

不要恢复已删除的设置搜索或密度开关；不要为参考稿造未接线控件；不要改 golden/阈值来「通过」；不要碰 `/root/web-assist` 用户脏 review 树。
