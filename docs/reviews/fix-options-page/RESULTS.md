# Options page refresh

基于 `origin/main` (`8599336c3e19`) 在 `fix/options-page` 完成。Options 页使用独立样式文件，未修改共享 `tokens.css`。

## 根因与改动

- 原 options 页沿用对话框卡片的固定高度与内部滚动，并把全部分类堆在单列中。首屏空白来自启停卡片继承嵌套卡片的视口高度规则。
- 独立 Options 布局改为最大宽度 1040px 的左侧分类导航和右侧内容，分类按钮筛选对应内容；页面使用单一滚动。320/400px 改为窄屏布局。
- 固定密度切换时容器宽度；高级项按开关显隐；调好不透明度轨道、单位后缀、关于区键值行、信息提示和右下角保存提示。
- 合并 Google Drive Client ID 与备份设置到同一入口；使用文件选择按钮、友好命令名和安全 Server 地址示例；修正文案与窄屏扩展子导航。
- 浏览器控制、页面源码与页面扩展保留唯一卡片标题；开关行标签仍作为屏幕阅读器名称。
- Options 页将普通复选框统一为 16×16px、开关轨道统一为 40×24px，禁用按钮统一为 50% 不透明度、禁用指针和中性底色；只覆盖 options，不改侧栏规则或共享 tokens。
- 加密备份/恢复默认可见；只把 Native Companion 与脱敏诊断按钮列为高级项。Drive Client ID 与密码字段放在唯一 Drive 备份标题下。
- 修复范围滑块的 WebKit 原生 appearance 覆盖（删除无效 accent-color 规则）；为窄屏分类横向滚动增加提示；快捷键后缀固定宽度。
- `focus=custom-tools`、`focus=page-source`、`focus=model`、`focus=trajectory` 会选中所属分类并定位目标。控件数据流单测使用显式全量内容模式；真实页面导航由 E2E 覆盖。
- 旧 options E2E 逐类导航后执行原有可见性、几何、保存、下拉菜单及状态断言；旧长表用例改为检查当前“展开全文/收起”控件和 `aria-expanded` 状态。

## 门禁

| 门禁 | 结果 |
| --- | --- |
| `pnpm install --frozen-lockfile` | 通过 |
| `pnpm typecheck` | 通过 |
| Extension Vitest | 333 文件，3850 测试通过 |
| Agent Core Vitest | 15 文件，313 测试通过 |
| `pnpm test:scripts` | 68 测试通过 |
| `pnpm build` | 通过；含 Server、Website、Companion、Extension |
| Biome（本轮改动文件） | 通过 |
| `check-style-tokens.mjs` | 通过 |
| `check-button-accessible-names.mjs` | 通过 |
| Options/settings 与侧栏设置 Playwright E2E | 27 测试通过：options-layout、settings、settings-controls、settings-search-layout、settings-state、settings-site-scope、Drive、settings-redesign、R11 描述对比 |
| 轨迹深链与 ZIP 导出 Playwright E2E | 1/1 通过 |

本轮保留所有 E2E 行为和几何断言。更新了 8 张已有设置区截图基线：options section 截图改为右侧内容列宽；侧栏 Provider/快捷键截图按当前窄屏字段堆叠和建议快捷键文案更新。

## 截图

- [320px](options-320.png)
- [400px](options-400.png)
- [1024px](options-1024.png)
- [1440px 宽屏](options-maximized.png)

截图由 Playwright 加载本次 `.output/chrome-mv3` 构建产物生成。
