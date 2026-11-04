# R10 Mini HUD 方案 A 浏览器对照

验证使用真实 Chromium 扩展 E2E：加载本地构建的 Web Assist 到 provider fixture 宿主页；截图保留整个宿主页与视口，没有裁成 mock 卡片。

| 实际截图 | 方案 A 对照 |
| --- | --- |
| `01-single-focused.png` | 单行仍是胶囊；焦点环落在 HUD 上，textarea computed outline 与 box-shadow 均为 `none`。 |
| `02-2-lines.png`、`04-4-lines.png`、`06-6-lines.png`、`10-10-lines.png` | 多行输入在上、工具条在下；发送键固定右下；1–6 行完整显示，10 行开始内部滚动并显示顶部渐隐。 |
| `07-running-queued.png` | 深色方块停止键复用发送位置；运行/排队条贴在 HUD 上沿，答案卡让出该条高度。 |
| `08-dark-360.png` | 360 CSS px 下 HUD 宽 328px，暗色输入面板无横向溢出；单行空间足以显示 184.4px 的输入提示，窄屏控件收至 24px；因 HUD 实宽小于 341px，换行提示隐藏。宿主页本身仍为 fixture 默认浅色。 |
| `09-narrow-320.png` | 320 CSS px 下 HUD 宽 288px，输入和工具条在视口内，无横向溢出；空间不足时输入提示使用省略号，换行提示隐藏。 |

与 `A-stacked.png` 相同的结构、控件顺序、焦点处理、深色 stop 状态和上下沿附着条均已还原。尺寸差异来自真实页面视口约束：设计总览是 500px HUD 置于展示板；浏览器验收使用 500px 以下真实视口，HUD 受两侧 16px 安全边距约束，并保留宿主页作为证据。360px 及以下单行将图标按钮宽度从 30px 收至 24px、drag 抓手从 18px 收至 14px，以给输入提示留出完整宽度；320px 仍按要求允许省略。多行高度与圆角使用 120ms 过渡，截图在过渡完成后采集。

复审修正：spacer 默认 `flex: 0`，仅多行工具条下 `flex: 1`。E2E 在 500/360/320px 用 placeholder 字宽与 textarea 可用宽比较；500/360 完整显示，320 空闲提示允许省略，较短的运行中提示在 320px 也能完整显示。将单行 spacer mutation 回 `flex: 1` 后，500px 可用宽仅 138px、低于提示需求约 184px，新增断言失败；修复后通过。R8 贴底用例在响应高度稳定并静候 500ms 后直接断言 gap≤40px；关闭贴底写入的 mutation 使 gap 达 1653px，断言失败。
