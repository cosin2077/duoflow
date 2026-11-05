# Agent 操作指针审计与修复

- 基点 `aa49752`；验证使用本地 MV3 扩展、隔离 Playwright Chromium、fixture 与匿名公开页面。
- 状态/外观：idle 停靠并记住 sessionStorage 坐标；活动状态显示请求/工具/审批等胶囊与暂停按钮；元素操作移至中心并绘制高亮，click/check 脉冲；终态约 4 秒淡出。
- 关闭流程：可信点击进入 3 秒撤销；设置关闭后 dispose 根节点、样式、resize listener 与 panel MutationObserver；重新开启创建新节点并恢复活动态。
- 真实页面验证指针 host `pointer-events:none`；320/400/1280 视口、reduced-motion、CSS zoom+transform 下目标热点误差 <1px。

| 场景 | 结果 | 证据 |
|---|---|---|
| click、双击、input、textarea/contenteditable、select/check、hover、键盘、右键、drag | 通过真实 Agent 工具执行；HTML5 drop 接收 | `*-during.png`, `form-state.json` |
| 屏外目标与内部滚动容器 | 目标滚入视口后指针对齐中心，内层 `scrollTop>0` | `scroll-target-page*.png`, `scroll-target-internal*.png` |
| 页面方向滚动 | 显示“滚动”动作，保留视口鼠标位置并清掉旧目标高亮 | Wikipedia/GitHub/Chrome Docs `*-after-scroll.png` |
| iframe 点击 | 通过；子 frame 无重复指针，顶层指针按 iframe 偏移和 1.35 CSS scale 对齐 | `iframe-full-page.png`, `iframe-state.json` |
| 关闭/恢复、审批、失败淡出、SPA、暂停/Inline 所有权、多标签隔离 | 通过；关闭后 DOM 为 0，重开恢复；SPA 无旧高亮 | `disabled.png`, `approval-wait.png`, `provider-failed*.png`, `spa-route-after.png`, `tab-*.png` |
| 性能 | fixture 操作期观测到 long tasks，含扩展 UI 且无关闭指针基线，未归因于指针 | `form-state.json` |

## 修复提交

- **P2-1** `09014a1` — `scroll` 暴露 `idx`，目标滚动后指针/高亮跟随元素中心；方向滚动清除旧高亮。移除目标指针更新的 mutation 后，页面和内部滚动 E2E 均变红。
- **P2-2** `4428ca3` — 子 frame 操作经父链换算 rect，顶层统一绘制；坐标函数覆盖 iframe 边框、偏移与缩放。移除 relay 的 mutation 后 iframe E2E 变红。
- **P3** — 设置关闭时 dispose，恢复时重建；unit + Playwright 断言覆盖节点、样式、listener/observer 清理与重新启用。

- 门禁：build、typecheck、全量 Vitest **3476/3476**、operation-pointer E2E **6/6**、审计 E2E **11/11** 通过；改动文件 Biome 检查通过。
- 全仓 `pnpm check` 仍因未改文件的既有诊断失败（71 errors/170 warnings，含 `apps/extension/e2e/settings-site-scope.spec.ts` 格式问题）；未改范围外文件。
