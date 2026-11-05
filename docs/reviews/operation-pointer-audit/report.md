# Agent 操作指针审计

- 范围：基点 `aa49752`；产品源码只读。使用本地构建的 MV3 扩展、隔离 Playwright Chromium 和匿名页面。
- 功能/状态：idle 停靠并记住 sessionStorage 坐标；活动 run 按 requesting/streaming/tool/approval 等更新胶囊与暂停按钮；目标操作移到元素中心、绘制高亮，click/check 可脉冲；终态显示后延迟隐藏。
- 关闭流程：可信点击进入 3 秒撤销期，提交设置关闭；手动禁用立即隐藏，重新启用重新停靠；`hideSoon` 有实现但 executor 未调用；正常/演示节奏与 reduced-motion 有实现。
- 避让/无障碍：状态胶囊会避开标题带、FAB 与扩展面板；真实页面验证指针 host `pointer-events:none`，目标框中心与箭头热点误差 <1px。

| 场景 | 结果 | 证据 |
|---|---|---|
| click、双击、input | 通过；dblclick/detail=2，输入框落点中心正确，高亮可见 | `input-pointer.png`, `state.json` |
| select、checkbox、hover、textarea/contenteditable、键盘、右键、drag | 通过真实 Agent 工具执行；HTML5 drop 被接收 | `*-during.png`, `form-state.json` |
| 屏外目标、内部滚动容器 | 目标点击成功，容器 `scrollTop=161`；随后整页滚动复现错位 | `offscreen-click-during.png`, `internal-scroll-click-during.png`, `form-state.json` |
| 页面滚动 | 失败；实际滚动 720px 后指针/高亮仍留旧屏幕坐标，偏离目标 720px | `form-pointer.png`, `form-state.json` |
| 真实页面滚动 | Wikipedia 720px、GitHub 675px、Chrome Docs 720px 均执行成功；无滚动动作名 | `wikipedia-after-scroll.png`, `github-after-scroll.png`, `chrome-docs-after-scroll.png` |
| iframe 点击 | 失败；按钮真实点击成功，iframe 无指针；顶层指针仍 idle、无动作 | `iframe-full-page.png`, `iframe-state.json` |
| 320/400/1280 视口、reduced-motion、CSS zoom+transform | 通过；胶囊边界在视口内，目标热点对齐误差 <1px | `viewport-*.png`, `state.json`, `input-pointer.png` |
| 关闭/恢复、临时隐藏撤销、暂停/主 Inline 所有权切换 | 通过既有真实 E2E；设置关闭后视觉隐藏，重新启用恢复 | `disabled.png`, `re-enabled.png`; `operation-pointer.spec.ts` |
| SPA 路由 | 高亮清除，但 run 活动时坐标未移动（`routeMovement=0`） | `spa-route-after.png`, `state.json` |
| 审批等待、provider 失败/淡出、多标签隔离 | 通过；拒绝审批后未执行提交，失败态约 4 秒后隐藏 | `approval-wait.png`, `provider-failed*.png`, `tab-*.png` |
| 性能 | 本次表单/滚动流程观察到 329ms、56ms 两个 long task，最大 RAF 间隔 50ms；监控含扩展 UI，未做关闭指针基线，不能归因于指针 | `form-state.json` |

## 问题

- **P2 · 滚动后轨迹错位** — Agent 滚动页面后指针/高亮固定在旧 viewport 坐标；复现：先 input/hover，再让 Agent `scroll down`。根因 [executor.ts:868](/root/.paseo/worktrees/35heu0hy/test-operation-pointer-audit/apps/extension/src/content/executor.ts:868) 的 scroll 分支不更新或清除指针。建议滚动时清理旧目标高亮并显示滚动方向/新位置反馈。
- **P2 · iframe 操作无对应指针** — Agent 在 iframe 点击成功，但 overlay 没有对应动作/落点。根因 [runtime.ts:660](/root/.paseo/worktrees/35heu0hy/test-operation-pointer-audit/apps/extension/src/content/runtime.ts:660) 禁用子 frame 指针，且执行结果未桥接到顶层 overlay。建议把 frame 目标坐标换算到顶层 viewport 后统一绘制。
- **P3 · 关闭后仍留 DOM 与观察器** — 关闭设置后 root 和 shadow style 仍各 1 个，resize listener/MutationObserver 仅在 dispose 时移除。复现证据 `disabled.png`、`state.json`；根因 [executor.ts:569](/root/.paseo/worktrees/35heu0hy/test-operation-pointer-audit/apps/extension/src/content/executor.ts:569)、[operation-pointer.ts:988](/root/.paseo/worktrees/35heu0hy/test-operation-pointer-audit/apps/extension/src/content/operation-pointer.ts:988)。建议关闭时 dispose，重新启用时懒创建。

- 验证：构建通过；operation-pointer 单测/状态/UI 定向套件 158/158；既有 operation-pointer E2E 6/6；审计 E2E 9/9；Agent evaluation form/long-page 2/2。其 iframe 原测试受活动标签落在 `welcome.html` 的 harness 问题阻断；本报告用真实 iframe fixture 复测了缺失反馈。
- 未实测：表单最终提交/跨页导航、遮挡/不可见目标、sticky/fixed、暗色、demo 节奏时长；demo 只核对了实现。截图与状态文件均在本目录。
