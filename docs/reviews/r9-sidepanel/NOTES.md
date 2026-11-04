# R9 P1 改造方案

- 复用 `tokens.css` 的 `--wa-*` 语义变量，为 SidePanel 扩展 R9 亮/暗 token，不另建变量体系。
- 把侧栏导航动作挂到既有 `SidePanelActionsContext`，由 ChatShell 提供 48px 单行头部与“更多”入口。
- 继续复用 `ConversationMenu` 的真实会话库、搜索、按时间分组及选择操作，标题下拉改作入口。
- 更多菜单接入任务、源码、设置、轨迹导出及当前标签页固定状态；关闭交由 Chrome 原生 UI。
- 设置、任务、源码页统一由可返回对话的二级头部承载，内容视图保持现有实现。
- 空状态使用 `DEFAULT_STARTER_TEMPLATES` / 用户保存模板数据，点击仍走现有即时发送流程；“编辑”复用设置页模板入口。
- 输入区保留页面域名、附件、会话权限与真实深度研究开关，不新增无后端状态的联网选项。
- 为 R9 公用 Card/Row/Toggle/Input/Button/SubHeader 提供轻量共享样式与组件，供后续 P2/P3 扩展。
- 仅调整 SidePanel 专属样式，确保 Mini HUD、页面内聊天、现有功能状态机不受影响。
- 补充真实浏览器 e2e 与 A/B/F/F2/G 截图，记录实测门禁和相对设计稿差异。

## R8 合并记录

- 合并本地 `origin/main` 快照 `ad1c216` 时，`apps/extension/e2e/manual-stop.spec.ts` 有冲突：保留 R9 对完整消息流的范围定位，同时保留 R8 对迷你条共享会话内容的断言。未手改 `features/mini-hud` 行为；由于本机 GitHub SSH 认证失败，未 fetch 远端。
