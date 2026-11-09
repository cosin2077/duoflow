# Options page refresh

基于 `origin/main` (`8599336c3e19`) 在 `fix/options-page` 完成。Options 页使用独立样式文件，未修改共享 `tokens.css`。

## 根因与改动

- 原 options 页沿用对话框卡片的固定高度与内部滚动，并把全部分类堆在单列中。首屏空白来自启停卡片继承嵌套卡片的视口高度规则。
- 独立 Options 布局改为最大宽度 1040px 的左侧分类导航和右侧内容，分类按钮筛选对应内容；页面使用单一滚动。320/400px 改为窄屏布局。
- 固定密度切换时容器宽度；高级项按开关显隐；调好不透明度轨道、单位后缀、关于区键值行、信息提示和右下角保存提示。
- 合并 Google Drive Client ID 与备份设置到同一入口；使用文件选择按钮、友好命令名和安全 Server 地址示例；修正文案与窄屏扩展子导航。
- 浏览器控制、页面源码与页面扩展保留唯一卡片标题；开关行标签仍作为屏幕阅读器名称。
- Options 页将普通复选框统一为 16×16px、开关轨道统一为 40×24px，禁用按钮统一为 50% 不透明度、禁用指针和中性底色；只覆盖 options，不改侧栏规则或共享 tokens。
- 单测将控件数据流测试显式置于全量内容模式；浏览器 E2E 覆盖真实 Options 页面分类筛选、密度宽度和窄屏布局。

## 门禁

| 门禁 | 结果 |
| --- | --- |
| `pnpm install --frozen-lockfile` | 通过 |
| `pnpm typecheck` | 通过 |
| Extension Vitest | 333 文件，3850 测试通过；标题修正后的相关回归 2/2 通过 |
| Agent Core Vitest | 15 文件，313 测试通过 |
| `pnpm test:scripts` | 68 测试通过 |
| `pnpm build` | 通过；含 Server、Website、Companion、Extension |
| Biome（本轮改动文件） | 通过 |
| `check-style-tokens.mjs` | 通过 |
| `check-button-accessible-names.mjs` | 通过 |
| Options Playwright E2E | 1 测试通过；断言复选框 16×16px、开关 40×24px、禁用态样式；检查分类切换、高级项显隐、密度宽度、提示位置及 320/400/1024/1440px 无横向溢出 |

## 截图

- [320px](options-320.png)
- [400px](options-400.png)
- [1024px](options-1024.png)
- [1440px 宽屏](options-maximized.png)

截图由 Playwright 加载本次 `.output/chrome-mv3` 构建产物生成。
