# WP8-A 视觉验证与差异对比 (Visual Verification & Comparison)

> [!NOTE]
> 本报告中的维基百科（Wikipedia）与 Hacker News（HN）场景均由本地自动化测试夹具（`ProviderFixtureServer` 提供的 `/basic` 与 `/coordinate` 路由，配合真实页面 DOM、样式与结构）离线模拟运行产生，无需连接外部互联网，保证离线与隔离测试的一致性。

## 截图清单与 MD5 校验和 (HEAD)

所有 6 张截图均在真实 Chromium (无头模式，1280x900) 中挂载扩展实际渲染生成。维基百科与 Hacker News 场景加载了完全独立的本地模拟页面 DOM、标题与背景样式，MD5 互不相同且无一重复。

| 序号 | 截图文件名 | 视口场景 | MD5 校验和 |
| --- | --- | --- | --- |
| 01 | `01_settings_light.png` | 设置页（浅色模式）全页 | `156fe15685e389ae1a6d0fb8a4fa5a68` |
| 02 | `02_settings_focus_ring.png` | 设置页键盘 Tab 焦点环 (`--wa-focus-ring`) | `f87db426712a688abf9b95101e3e6397` |
| 03 | `03_settings_dark.png` | 设置页（深色模式）全页 | `bf8b58a7e5a2f092e5c0243f6c90283d` |
| 04 | `04_wiki_panel_light.png` | 维基百科（浅色底 + 悬浮胶囊 + 展开面板） | `04a2eb30383f34fd43648fc3dd9c7756` |
| 05 | `05_wiki_panel_dark.png` | 维基百科（深色底 + 悬浮胶囊 + 展开面板） | `863c8e50f0c3e8c480f9e93f2f3ae702` |
| 06 | `06_hn_panel_light.png` | Hacker News（橙色顶栏 `#ff6600` + 米黄底 `#f6f6ef` + 悬浮胶囊与面板） | `73e218d17c37300bc6773ef07ce07f1f` |

## BASE (ff7d1aa) vs HEAD 差异与视觉说明

### 1. 维基百科场景（Wikipedia Light & Dark）
- **胶囊曲度保全**：Launcher 的 `.af-pill` 与 `.af-btn` 统一使用 `--wa-radius-pill`（999px），在 36px 高度下严格维持半圆弧胶囊轮廓（18px 真实曲率），未退化为 `--wa-radius-lg`（12px）平角方块。
- **面板间距与层级收敛**：面板内 padding/gap 收敛至标准 8px/12px/16px 模数，各状态徽标字色符合 WCAG AA。
- **深色模式**：文字色与面板阴影平滑过渡，无对比度回退。

### 2. Hacker News 场景（Hacker News Light）
- **独立 Fixture 证据**：采用独立的 URL 路径与专属 HN 页面结构（橙色标题栏、米黄色背景、文章条目列表），与维基百科彻底隔离，MD5 互不相同。
- **FAB 与悬浮面板交互**：面板投影统一收敛至 `--wa-shadow-md`，焦点环统一为 `--wa-focus-ring`。

### 3. 设置页（Settings Page Light & Dark）
- **非法 CSS 修复**：修复了快捷键区块 `padding-bottom: 15.var(--wa-sm)` 导致的解析失效，规范收敛至 `--wa-lg`（16px）；修复高级折叠项 `padding-top: 0.var(--wa-lg)` 为 `var(--wa-md)`。
- **焦点环与无障碍**：键盘 Tab 导航时，输入框与按钮外围清晰呈现 `--wa-focus-ring`（2px 强调色外环）。

### 4. 减弱动态效果（prefers-reduced-motion）
- Playwright 自动化验证通过：在 `prefers-reduced-motion: reduce` 下，`--wa-dur-fast`、`--wa-dur-base`、`--wa-dur-slow` 经由浏览器计算样式核验均为 `0ms`，过渡与动画即时完成无晕动风险。
