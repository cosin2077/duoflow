# AnySearch 多 Key 修复结果

## 范围

- 分支：`fix/anysearch-keys`，基于 `origin/main` `8599336c3e191562b82ae1911293a0a90986e734`。
- 设置页测试和 Agent 搜索统一使用 AnySearch provider、Key 解析和错误分类。API 测试由 Playwright 拦截并返回合成响应；未使用真实 AnySearch 凭据。
- 视觉参考：`/root/wa-walk-20261109/options-04-anysearch-typed-saved-toast.png`、`options-05-anysearch-after-reload-revealed.png`、`options-06-anysearch-cleared-saved.png`。

## 门禁

- `pnpm install --frozen-lockfile`：通过。
- `pnpm typecheck`：通过。
- `pnpm --filter @web-assist/extension test`：333 个文件、3,856 项通过。
- `pnpm --filter @web-assist/agent-core test`：15 个文件、313 项通过。
- `pnpm test:scripts`：68 项通过。
- `pnpm build`：通过；生成 `.output/chrome-mv3`。
- Biome 改动文件检查：退出码 0；报告 26 条 warning、8 条 info，无 error。
- `node scripts/check-style-tokens.mjs`：通过。
- `node scripts/check-button-accessible-names.mjs`：通过，扫描 89 个文件及 365 个按钮。

## Playwright 与截图

- `anysearch-keys.spec.ts`：通过。验证多分隔符输入、原文保存、401 后轮换到第二个 Key、刷新回显、显隐与清空；截图断言视口内无横向溢出。
- 相关 options E2E：保存/显隐用例及 360/805/1280 响应布局用例通过。
- narrow side panel 专项未通过：等待“打开设置”期间页面保持在 `Web Assist E2E` fixture，随后 context 被 Playwright timeout 关闭。独立重跑仍复现，因此该用例没有到达联网搜索设置。第一次未筛选运行还遇到一个页面面板聊天导航用例相同的 fixture/context timeout；AnySearch 测试和 options 页面用例通过。
- 构建产物截图：
  - `anysearch-keys-320.png`
  - `anysearch-keys-400.png`
  - `anysearch-keys-maximized.png`（1920×1080）
  - `anysearch-keys-cleared.png`

截图使用合成 Key 字符串，不包含真实凭据。
