# R10 Mini HUD 方案 A 浏览器对照

验证使用真实 Chromium 扩展 E2E：加载本地构建的 Web Assist 到 provider fixture 宿主页；截图保留整个宿主页与视口，没有裁成 mock 卡片。

| 实际截图 | 方案 A 对照 |
| --- | --- |
| `01-single-focused.png` | 单行仍是胶囊；焦点环落在 HUD 上，textarea computed outline 与 box-shadow 均为 `none`。 |
| `02-2-lines.png`、`04-4-lines.png`、`06-6-lines.png`、`10-10-lines.png` | 多行输入在上、工具条在下；发送键固定右下；1–6 行完整显示，10 行开始内部滚动并显示顶部渐隐。 |
| `07-running-queued.png` | 深色方块停止键复用发送位置；运行/排队条贴在 HUD 上沿，答案卡让出该条高度。 |
| `08-dark-360.png` | 360 CSS px 下 HUD 宽 328px，暗色输入面板无横向溢出；按 `>340px` 规则隐藏换行提示。宿主页本身仍为 fixture 默认浅色。 |
| `09-narrow-320.png` | 320 CSS px 下 HUD 宽 288px，输入和工具条在视口内，无横向溢出；换行提示隐藏。 |

与 `A-stacked.png` 相同的结构、控件顺序、焦点处理、深色 stop 状态和上下沿附着条均已还原。尺寸差异来自真实页面视口约束：设计总览是 500px HUD 置于展示板；浏览器验收使用 500px 以下真实视口，HUD 受两侧 16px 安全边距约束，并保留宿主页作为证据。多行高度与圆角使用 120ms 过渡，截图在过渡完成后采集。
