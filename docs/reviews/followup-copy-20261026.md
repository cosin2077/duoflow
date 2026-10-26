# 产品评审后续文案实现 B

工作区：`/root/worktrees/followup-copy`；分支 `feat/followup-copy`；基线 `40d93e0`（feature/review-followup）。只读阅读了主工作区中的 product-review.md、user-review.md，以及当前分支 docs/product-review.md；前两份评审未跟随分支，无复制或修改主工作区文件。未派发子 agent，未 push、合并或部署。

## 实现

1. 官网中英文安装页预告 Chrome 网站数据权限警告并解释跨站阅读、页面操作及调试权限的用途，提醒仅在信任扩展时继续。扩展三处未配置模型引导共用的提示加入中英说明。
2. 侧栏提前区分浏览器内部页、Chrome 扩展商店与可从地址识别的 PDF；显示打开普通网页、复制文字到普通网页对话的下一步，不启动不可用页面任务，保留输入。普通网页注册失败则解释安装/更新前已打开、等待加载并刷新，保留输入。官网中英文安装指南同步说明。
3. 操作菜单为带 title 的项目提供单一可访问名；有现成可见文字时不再追加 title，保留图标按钮的可见标题补充和显式 aria-label。
4. 基线已无 DeepSeek 占位。将 OpenAI-compatible 通用示例进一步改为 `https://api.example.com/v1` / `your-model-id`，明确只是格式示例，地址和模型名由服务商提供。Anthropic/Gemini 原生协议的接口格式示例保留。官网断言禁止旧 DeepSeek 占位回归。

更新 upgrade.md 记录能力与限制。

## TDD 与验证

逐项先写断言，看到对应行为失败再实现：

- 首次引导：ChatShell 测试 1 failed / 95 passed，缺少权限提示；补提示后 96 passed。官网失败 `/install/ must preview Chrome's site-data permission warning`，补中英文提示后 733 assertions。
- 菜单：2 failed / 2 passed，可访问名及可见文本重复；实现后 4 passed。
- 页面说明：新测试先失败，覆盖 chrome://、新旧商店地址、PDF URL 和内置 PDF 阅读器；实现后 22 passed。原有 readiness 测试夹具缺少 schema 必填 uiMode，补成 full；没有更改运行时 readiness 协议。官网先因缺 PDF 说明失败，补文案后 735 assertions。
- 中性示例：协议切换测试先失败，实际仍是 api.openai.com；改占位后该项通过。官网已有文案不含 DeepSeek，该项为回归约束，无虚构 RED。

最终验证：

```text
pnpm --filter @web-assist/extension exec vitest run src/features/chat/ActionMenu.test.tsx src/features/chat/ChatShell.test.tsx src/features/sidepanel/SidePanelChat.test.tsx src/features/settings/SettingsView.test.tsx --maxWorkers=1
Test Files 4 passed (4)
Tests 181 passed (181)
Duration 55.52s

pnpm --filter @web-assist/website build
Generated 8 static pages ... without a download bundle.

pnpm --filter @web-assist/website verify http://127.0.0.1:18797
ok: true, assertions: 742, pages: 7, resources: 10, downloadBundle: not bundled

pnpm --filter @web-assist/extension typecheck
wxt prepare && tsc --noEmit
exit 0

pnpm --filter @web-assist/website typecheck
exit 0

pnpm exec biome check apps/extension/src/features/chat/ActionMenu.tsx apps/extension/src/features/chat/ActionMenu.test.tsx apps/extension/src/features/settings/ProviderForm.tsx apps/extension/src/features/settings/SettingsView.test.tsx
Checked 4 files ... No fixes applied.

git diff --check
exit 0
```

第一次运行测试前缺少 worktree 的 WXT 生成类型，先执行 wxt prepare 后才取得行为 RED。首次类型检查发现本轮菜单测试多余 exact 选项及 exactOptionalPropertyTypes 类型问题，已修正并重新通过。首次单独完整 SettingsView 测试被主动中止以先获得目标 RED；最终完整组合包含该文件全部 59 项且通过。

侧栏文件的扩展 Biome 检查仍报告基线已有的 useExhaustiveDependencies（loadRetry）及两个 noNonNullAssertion 警告；没有为文案任务修改这些既有逻辑。新增及修改代码已格式化。

## 产品决策与证据边界

没有阻塞实现的产品决策。后续可决定是否给未配置模型的三处引导单独设计可折叠权限说明；本轮沿用现有提示区域，未新增本地化框架。

没有启动浏览器或桌面，未做真实 Chrome 权限弹窗、视觉、读屏、ZIP 下载或真实模型验收。警告文字以常见 Chrome 文案作预告，实际措辞因版本和语言不同；不是完整权限清单，manifest 权限未改。

PDF 仅对 URL 路径以 .pdf 结尾（含大小写、查询参数）或 Chrome 内置 PDF 阅读器地址提前识别；没有伪称覆盖无扩展名 PDF 或响应类型检测。普通网页的未注册错误给刷新提示，不把所有失败都判成浏览器限制。受限页上的独立聊天能力未新增，明确引导用户到普通网页处理复制内容。

本地验证服务器完成后停止；保留隔离工作区供统筹审阅。
