# 设置页 0.87.8 验收

2026-11-18。独立设置页与侧栏设置页采用统一的紧凑布局。独立设置页大屏内容宽度为 860px；侧栏保留横向可滚动的分类导航与独立滚动的配置区。返回工作台时，尚未结束的配置保存会禁用确认；如有未保存的更改，弹窗提示关闭会丢弃。

## 验收结果

- 隔离 Chromium 加载正式构建，设置相关 Playwright **51/51 通过**。覆盖 320/360/400px 设置布局、805/1280px 的完整 Options 分类流、1920px 内容居中、明暗主题、配置持久化及并行保存关闭确认。旧背景与固定视口快照统一换成现行画布和卡片样式、表单对齐及每个可见设置区块的滚动可达性断言；测试仍输出实拍供复核。扩展类型检查与 14 项相关脚本测试通过。
- Chromium 156 原生 Chrome Side Panel：使用专属 profile 实际加载 `0.87.8`（buildId `a6d85cc72876fd47`，产品提交 `b6c83af`），拖动原生侧栏分隔线检查 360/480/600px 明暗主题。通过浏览器 UI 切换分类、保存高级选项、确认返回后重新打开并核对持久化，在 360px 滚动到预设，点击「完整设置」打开单独的模型设置页。
- 并行保存故障由隔离 Playwright 控制保存请求顺序；原生侧栏验证的是正常保存和关闭流程。

## 复跑

```sh
pnpm --filter @web-assist/extension build
cd apps/extension
export WEB_ASSIST_E2E_EXTENSION_PATH="$PWD/.output/chrome-mv3"
xvfb-run -a pnpm exec playwright test --workers=1 \
  e2e/settings-close.spec.ts e2e/settings.spec.ts e2e/settings-controls.spec.ts \
  e2e/settings-site-scope.spec.ts e2e/settings-state.spec.ts e2e/settings-help.spec.ts \
  e2e/settings-redesign.spec.ts e2e/settings-search-layout.spec.ts \
  e2e/options-layout.spec.ts e2e/options-reference-redesign.spec.ts \
  e2e/r2-options-service.spec.ts e2e/r2-sidepanel-settings.spec.ts \
  e2e/r11-settings-caption-contrast.spec.ts e2e/sidepanel-narrow.spec.ts
```

复跑前核对 `build-info.json` 中的版本、SHA 和 `sourceDirty`。回归会写 `docs/reviews/r9-sidepanel/` 的截图及 `docs/reviews/r11-sidepanel-polish/validation/settings-caption-*.json`，收尾只恢复本次产生的审查资料。
