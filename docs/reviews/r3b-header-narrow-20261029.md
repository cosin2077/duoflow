# R3-B 头部、窄宽度与附件交付

交叉复核后的修复与完整门禁结果见 [后续报告](r3b-review-followup-20261029.md)。本文件以下保留首轮历史结果。

基线：`origin/main 9b0c7a2`；分支：`fix/r3b-header-narrow`。仅在本 worktree 提交，未 push、合并或操作 `/root/web-assist` 主 worktree，未读取/打印真实凭据。

## 实现

- 侧栏独立 variant：44px 图标导航与新建/历史/更多，28px 清洗后的会话标题与目标站点 chip。当前导航有 aria-current，图标有可访问名称和 tooltip。点击标题打开可重命名的历史工作台。
- 侧栏去除 logo、拖拽、最大化、关闭与重复设置；低频动作及“在页面继续”进入更多菜单，侧栏不再平铺菜单动作。PageAgentApp 未改动，默认 page variant 保留原头部。
- 目标站点显示 hostname，tooltip 为完整 URL；空闲点击切换当前页面，运行/启动期间保持目标锁定并回到原页。发送目标确认、导航目标变化确认继续保留；普通状态不再渲染 composer 上方的信息条。
- ChatShell 主体由固定 grid 行改为 flex，消息滚动区 flex:1/min-height:0，其他提示条不抢消息行；空态“+”设置统一最小尺寸；API Key 提示缩短为“已配置，留空保留”。
- 附件区单行横向滚动，图片为 40px object URL 缩略图，文件为图标与省略文件名；移除按钮命中区 24px，并按文件名命名。卸载与过期异步加载均防止 URL 泄漏。
- 历史菜单移入导航后增加视口锚点，避免沿旧触发器位置在窄屏向左裁剪。

## 文件清单

| 类别 | 文件（apps/extension 下，另有注明） |
| --- | --- |
| 头部/导航 | src/app/ExtensionShell.tsx、src/app/sidepanel-header-context.ts、src/features/chat/ChatShell.tsx、src/features/chat/ConversationMenu.tsx、src/features/sidepanel/SidePanelChat.tsx |
| 附件 | src/features/chat/AttachmentTray.tsx、src/features/chat/Composer.tsx |
| 设置/样式 | src/features/settings/ProviderForm.tsx、src/styles/tokens.css、src/styles/surfaces.css |
| 单元回归 | src/app/ExtensionShell.test.tsx、src/app/surfaces.test.tsx、src/features/chat/ChatShell.test.tsx、src/features/chat/AttachmentTray.test.tsx、src/features/settings/SettingsView.test.tsx、src/features/sidepanel/SidePanelChat.test.tsx |
| Chromium | src/features/chat/sidepanel-layout.test.ts、e2e/sidepanel-narrow.spec.ts |
| 脚本/记录 | 根目录 scripts/check-button-accessible-names.test.mjs、upgrade.md、本报告 |

## 提交

| SHA | 内容 |
| --- | --- |
| 8c9d25e | Q5 侧栏头部、导航动作 portal、目标 chip 与相关回归 |
| 0234329 | Q8 flex 消息布局与 API Key 短提示 |
| 61a9917 | Q8 单行附件、缩略图与 URL 生命周期单测 |
| 220bfdd | Q5/Q8 真实扩展页面/源码 CSS 布局覆盖、侧栏附件读取接线 |
| 890bfff | Q5/Q8 历史菜单视口锚点、精确标题断言与夹具类型修正 |

最后的验证记录提交仅调整 E2E 的运行态归属边界与本报告，不改变产品实现。

## 门禁结果

| 命令 | 结果 |
| --- | --- |
| pnpm install --frozen-lockfile | PASS，锁文件无变化 |
| pnpm typecheck | 最终 PASS；新增测试夹具缺少 conversationId/draftController 的类型错误已修正 |
| pnpm -r test -- --maxWorkers=2 | 最终 PASS：website 2、server 222、contracts 74、companion 26、agent-core 297、extension 3161（306 文件） |
| pnpm --filter @web-assist/extension build | PASS；0.83.0，构建信息 SHA 890bfffa3e74，指纹 b11187690e48339a |
| node scripts/check-style-tokens.mjs | PASS |
| node scripts/check-button-accessible-names.mjs | PASS，81 文件、318 个按钮，全部有名称 |
| pnpm test:scripts | PASS，61 项 |
| 对全部改动 TS/TSX/CSS/MJS 跑 pnpm exec biome check | PASS（退出 0，106 warnings，未以 warnings-as-errors 运行） |
| git diff --check | PASS |
| 定向回归（最终改动后） | ExtensionShell/ChatShell/源码 CSS 布局 126 项 PASS；SidePanel/表面等 77 项定向回归 PASS |
| pnpm --filter @web-assist/extension exec playwright test e2e/sidepanel-narrow.spec.ts | 最终 PASS，1 场景，5.8 秒 |

按钮静态基线由 317 更新为 318：新增标题按钮、目标 chip 及侧栏专用 continue 分支，同时移除旧目标条里的两个动作分支，净增 1。运行时 continue 分支互斥；新增按钮全部显式命名。

递归首轮 Server 大请求体测试发生 fetch/EPIPE，第二轮及最终完整运行均通过 Server 222 项。中间扩展完整运行的两处失败来自旧“设置”名称和空目标条位置断言；修正后完整重跑 3161 项通过。早期 E2E 夹具问题包括 Shadow DOM 查询、附件异步移除的等待以及重复点击已被菜单遮挡的标题，均已修正；未把这些中间运行记为通过。

## Chromium 与变异证据

- 隔离 Chromium，源码 CSS（不依赖构建产物）覆盖 320/360/400/480/600：头部总高 <=80px、头部按钮 right<=innerWidth、无页面横向滚动、附件区边界/单行/40px 图片/24px 移除按钮、提示条与消息区不重叠。超出视口的附件内容属于有意的内部横向滚动，不等同页面溢出。
- 实际加载本 worktree 构建的 MV3 扩展，在 `chrome-extension://…/sidepanel.html` 标签页覆盖上述五档宽度的空态、设置、任务、附件预览与移除、历史菜单左右边界、发送后的消息/运行/归属提示。截图在 `/tmp/r3b-evidence/attachments-{width}.png` 与 `running-{width}.png`。
- 两处变异在 `/tmp` 独立源码副本执行，未污染当前源码；先验证标题测试基线通过。附件 nowrap 改 wrap：五档布局测试全部失败（行数断言）；移除标题清洗：精确标题断言失败。标题原包含断言未能检出变异，已加强为完全相等并重新证实检出。副本已删除。
- 最终日志与截图归档：`/tmp/r3b-evidence/`。浏览器 runner 已退出，占用登记已释放；没有新增持久服务。

## 未验证与评审重点

1. 未手动验证 Chrome 原生侧栏的拖拽、缩放和已有用户 profile；扩展页面视口测试不能替代这些系统 UI 验收。
2. 实际 E2E 运行场景出现草稿跨界面 handoff 提示，运行 composer 被隐藏。按约定到约 10 分钟后停止追查；E2E 保留真实消息/归属提示几何与停止动作验证，运行 composer 本体依靠已有单测及独立 Chromium composer-layout 覆盖，不宣称真实运行 composer 验收通过。
3. 评审应关注导航 portal 的菜单锚点/键盘焦点、目标锁定行为，以及共享 ChatShell 改 flex 对页面浮层主体的影响。页面浮层头部默认分支保留且现有单测通过，本轮未专门进行真实浮层 GUI 回归。
4. Biome 有 106 条 warnings；本轮未扩大范围清理全文件既有风格告警。
