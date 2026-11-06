# 侧栏模型连接引导居中收尾

2026-11-06。基点 `25e00d3`，原修复 `5d6314d`，补修 `f155e74`。

原修复恢复了水平居中，但继承快速开始页不对称的 padding 和直接子 div 的顶部 margin，仍使引导偏下。新增 Chromium 几何断言在 320/360/400 三档宽度均复现 `verticalOffset = 47.9921875px`。现在只对未配置模型的引导使用对称 padding，并清除引导块的 margin；已配置模型的快速开始页继续左对齐。

## 验证

- `pnpm --filter @web-assist/extension exec vitest run src/features/chat/sidepanel-layout.test.ts`：9/9，通过；包括真实 Chromium 的三档宽度水平/垂直几何和已配置态左对齐。
- `pnpm --filter @web-assist/extension exec playwright test e2e/sidepanel-narrow.spec.ts`：4/4，通过；引导覆盖 320/360/400 宽度 × 600/820 高度，另覆盖斜杠菜单、五档窄屏布局和 API Key 占位文字。垂直中心相对消息滚动区，容差 2px。
- 垂直 mutation：将引导的 `justify-content: center` 改为 `flex-start`，三条垂直几何断言均失败；finally 恢复源码后，完整布局套件再次 9/9 通过。
- extension typecheck、MV3 build、脚本测试 68/68、`git diff --check` 通过。
- 三个变更代码文件 Biome：0 error / 26 warning；与 `25e00d3` 对比，CSS 诊断的类别、消息和对应源码逐条一致。
- 构建 bundle hash：`b7f205c2448382f53efa7259ace234cc918f6698fdca6f0e7d90a6927a692f4f`。构建在补修提交前完成，build-info 为 `sourceCommit=5d6314d`、`sourceDirty=true`；不将其称为干净提交构建。

实际浏览器为本机 Playwright Chromium，全新临时 profile，加载本 worktree 的真实 MV3 构建。宿主页和 provider 为仓库 fixture；没有操作用户持久浏览器、真实模型或生产服务。侧栏在扩展标签页中验证，不包含 Chrome 原生侧栏容器验收。runner 已关闭并清理自己的临时 profile。

截图：[320px](onboarding-320.png)、[360px](onboarding-360.png)、[400px](onboarding-400.png)，高度均为 820px。

## 独立复核

Paseo agent `7c571589-acf4-420a-9cc3-ff7dcb2d1786`，provider Claude，model `aigate`，固定增量 `5d6314d..f155e74`：只读源码与差异复核，无新增问题，可合。该轮未执行测试或浏览器，运行证据由主 Codex 会话负责。
