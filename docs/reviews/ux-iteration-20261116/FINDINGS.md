# UI/UX 端到端走查发现（2026-11-16）

本轮为 **UI/UX/交互体验专项**走查。被测环境：Chrome 154（`managed-main`，DISPLAY `:110`，CDP 41263），
扩展 `0.86.4`（buildId `c6fc52ace658c3af`，sourceCommit `d22c0f5`）以 unpacked 方式加载于
`/home/coding/wa-ext`，LLM 使用 aigate 网关（`https://run-aigate.ioplus.tech/openai/v1`，模型 `aigate`）。

本文件记录问题与证据。截图：
- 第一轮 `/home/coding/.local/share/agent-computer/main/artifacts/ux-iter/`
- 第二轮（复测）`.../ux-iter-2/`
- 第三轮（修复后验证）`.../ux-iter-3/`

**状态：UX-01 / UX-02 / UX-03 已修复并验证，UX-04 已撤回。** 修复细节见每条末尾的「修复」小节。

---

## 修复后验证（`buildId 842281416e98fbcc`）

| 项 | 修复前 | 修复后 |
| --- | --- | --- |
| UX-01 跨窄屏断点 | 1500→480→1500 后 `left 813 → 12` | `left 813 → 12 → 813`，右侧 12px（`ux01-fixed-docked-right.png`） |
| UX-02 composer tooltip | 向下展开压住提示行（`top: calc(100% + 4px)`） | 向上展开 `bottom: 46px`，提示行完整可见（`ux02-fixed-tooltip-upward.png`） |
| UX-02 header tooltip | 不变 | 仍向下、不越界（`ux02-header-tooltip.png`），说明翻转没有误伤 |
| UX-03 整文件失败数 | 61 | **0**（132/132 通过） |

---

## 走查覆盖

| 屏幕 / 流程 | 结果 | 截图 |
| --- | --- | --- |
| 扩展加载与重载（0.86.4 两次构建） | 通过，ENABLED、无 manifest/runtime 错误 | — |
| 设置页 · 模型配置（aigate）+ 测试连接 | 通过，连接成功 2039ms | `options-model.png`、`17-options-current.png` |
| 页内面板 · 首次打开空会话 | 通过 | `panel-open.png`、`11-new-conversation.png` |
| 页内面板 · 单轮问答完成态 | 通过 | `01-chat-answered.png` |
| 页内面板 · 多轮 + Markdown 表格渲染 | 通过，表格与结论排版正常 | `02-running.png`、`03-answered-table.png` |
| 页内面板 · 运行中（思考态 + 生成中） | 通过 | `02-running.png`、`10-sending.png` |
| 页内面板 · 更多菜单 | 通过 | `04-more-menu.png` |
| 页内面板 · 工作台（会话/摘录/任务 Tab） | 通过，三 Tab ARIA 正确，隐藏面板为 `display:none` | `05-workbench.png` |
| 页内面板 · 会话权限菜单 | 通过（图标 + 说明双行布局） | `06-permission-menu.png` |
| 页内面板 · 斜杠命令菜单 | 菜单本体通过；与输入区提示行争用见 UX-02 | `07-slash-menu.png`、`ux02-slash-menu.png` |
| 页内面板 · 窄视口 480（抽屉全宽） | 通过 | `08-narrow-480.png` |
| 页内面板 · 窄视口深色 | 通过 | `09-narrow-dark.png` |
| 原生侧栏 · 360 宽空会话 | 通过 | `13-sidepanel-360.png` |
| 原生侧栏 · 握手断连提示与「重新连接」 | 通过（独立标签页无页面连接时的预期态） | `16-sidepanel-disconnected.png` |
| 页内面板 · 窄→宽跨越断点（复测） | **不通过**，见 UX-01 | `ux01-jumped-left-after-narrow.png` |
| 页内面板 · composer tooltip（复测，1500 与 900 两档） | **不通过**，见 UX-02 | `ux02-hover-permission.png`、`ux02-900x700-tooltip.png` |

---

## 发现

### UX-01 · 面板穿过窄屏断点后错误贴到左侧（High）

**类别** UI / 交互　**置信度** 高　**状态** **已在 `d22c0f5` 复现，未修复**

**现象**：宽视口下页面面板默认停靠右侧。当视口缩到 ≤480px（面板变为全宽抽屉）再放大回 1500，
面板宽度恢复默认值，但左边缘停在 `x = 12px`，即贴左侧并把网页正文盖住，而不是回到右侧停靠位。

**复现（真机，`d22c0f5`，1500×813）**：
1. 打开页内面板：`left=813, width=675`（right=12，正确）。
2. `browser_resize` 到 480 → 面板 `left:0; top:0; width:100vw; height:100dvh`（抽屉）。
3. 改回 1500 → `left:12px; top:12px; width:675px; height:789px`；右侧空出 813px。

**证据**：`uxiter-2/ux01-jumped-left-after-narrow.png`（面板贴左，正文被盖住，右侧全空）。

**同一缺陷也能量化复现于 jsdom**（`PageAgentApp` 挂载后直接改 `innerWidth` 并派发 `resize`）：
`wide1 = {left:813,width:675}` → `narrow = {left:0,width:100vw}` → `wide2 = {left:12,width:675}`。

**根因**：`apps/extension/src/app/PageAgentApp.tsx` 里有**两个**独立监听 `resize` 的回调，语义不一致：

- `refresh()`（`:926-936`，挂 `window.resize` + `visualViewport.resize|scroll`）：**没有窄屏守卫**，
  每次都用「整屏宽度」调 `followsDefaultPanelWidth(current.width, previous)`。
- `handleResize()`（`:1765-1770`）：`if (window.innerWidth <= 480) return;`，窄屏期间不写几何，
  并且用 `wasAtRight`（`pageViewportWidth - (x+width) <= 48`）判断贴右再迁移。

窄屏期间 `refresh` 把 `current.width` 写成整屏宽，于是从 480 回到 1500 时，
`followsDefaultPanelWidth` 判定为「用户自己改过宽度」，只走 `clampPanel` 把 `x` 夹到 `EDGE_GAP=12`，
丢掉「默认宽度跟随窗口并贴右」的迁移。`clampPanel` 本身正确（`panel-geometry.ts`），问题在调用时机。

**影响**：任何把窗口缩到手机宽度再拉宽的用户（改缩放、接显示器、DevTools 停靠切换都会触发）都会看到
面板跳到左侧压住网页。对「网页旁对话」这一产品形态，这是主界面位置错乱。

**原建议**：让 `refresh` 与 `handleResize` 合并为单一 resize 入口，或至少给 `refresh` 补上
`<= 480` 守卫；并在退出窄屏时以「进入窄屏前的宽度」为比较基准，使默认宽度迁移仍能生效并回到右侧停靠。

**修复**：`PageAgentApp.tsx` 的 `refresh` 增加 `next.width <= 480` 守卫（抽屉期间不写几何），并新增
`lastDockedViewportRef` 记录「最后一次仍是停靠窗口的视口」，宽视口恢复时用它做默认宽度比较基准。
回归测试 `keeps the panel docked right after the viewport passes through the narrow breakpoint`
（先跑红：期望 `left 813` 实得 `12`）。

---

### UX-02 · 输入区提示行被 tooltip / 斜杠菜单压制（Medium）

**类别** UI / 交互　**置信度** 高　**状态** **已在 `d22c0f5` 复现，未修复**

**现象**：输入卡片下方的「↩ 发送 · ⇧↩ 换行」提示行（`.wa-composer-hint`）被压在下面两处：

1. **权限按钮 tooltip 向下展开**直接盖住提示行上半截。1500 档：按钮 `bottom=748`，tooltip 落到
   752–775，提示行 `top=769 / bottom=785`，重叠 769–775。900×700 档：按钮 `bottom=635`，
   提示行 `top=656`，间隙 21px，而 tooltip 高约 16px + 4px 间距，正好落进这段间隙。
2. **斜杠菜单底部说明行**与提示行贴得很近，900×700 下视觉上两层操作提示堆叠。

**证据**：`uxiter-2/ux02-hover-permission.png`（tooltip 压住提示行）、
`uxiter-2/ux02-900x700-tooltip.png`、`uxiter-2/ux02-slash-menu.png`。
几何读数均来自 `getBoundingClientRect()` 实测，非估算。

**根因**：`tokens.css` 里同一条选择器被写了两遍，后者无条件覆盖前者的意图：

- `:7043-7047`（原意图）`/* Composer controls sit above the send hint: place their labels upward. */`
  → `top: auto; bottom: calc(100% + 4px);`
- `:7776-7783`（`c3853c1b 2026-11-10` 引入）→ `top: calc(100% + 4px); bottom: auto;`，即**向下**展开。

`ui-root.ts:186-192` 的翻转让位只判断「是否碰到**视口**底边」（`rect.bottom + 28 > innerHeight`），
既不把**面板自身底边**当下界，也不考虑下方的提示行，因此这条兜底在本场景不会触发
（实测 `data-tip-placement` 为 `null`）。

**影响**：输入区底部的快捷键提示在悬停权限/附件/深度调研时都读不全；tooltip 与提示文字叠字。

**原建议**：删掉 `:7776-7783` 这两条覆盖（保留 `:7043` 的向上语义），
或让 `ui-root` 的定位把「面板底边」与「`.wa-composer-hint` 上边」一并纳入可用下界；
仅在向上会越出视口顶部时才向下翻转。属纯样式/定位调整，不涉及行为。

**修复**：删除 `:7776-7783` 两条无条件向下的覆盖，恢复 composer 提示向上；新增
`[data-tip-placement="bottom"]` 规则作为唯一向下通道，由 `ui-root.ts` 在「向上会越出视口顶部」
时写入 —— 顺带补上了原本缺失的顶部翻转（旧实现只有底部翻转，顶部越界无兜底）。
3 条单测覆盖：composer 保持向上、顶部无空间时翻下、默认向下遇到视口底边时翻上。

注：实测普通 hover 不走 `ui-root` 的定位（`installTooltipPlacement` 只在菜单/对话框首次打开时安装），
所以 CSS 通道是这些提示的唯一来源 —— 这也说明纯 CSS 修复正是对症的那一层。

---

### UX-03 · `PageAgentApp.test.tsx` 全量 61 项失败（Medium，测试基建）

**类别** 工程质量 / 测试隔离　**置信度** 高　**状态** 已定位到具体 commit

> **更正**：上一版把根因写成「`vi.stubGlobal("chrome")` 没有 `unstubAllGlobals`」。
> 该文件只有一处 `stubGlobal`（`:5211`），且紧邻的 `finally` 已有 `vi.unstubAllGlobals()`（`:5258`）。
> 实测把 `sessionStorage.clear()` 加进 `afterEach` 后，整文件失败数从 **61 → 11**，证明主因不是它。

**量化（每一档都是整文件跑）**：

| 提交 | 失败数 | 说明 |
| --- | --- | --- |
| `4fd5738`（`e5f8ba4` 之前） | **7** | 真正的既有基线 |
| `e5f8ba4` | **61** | 该 commit 引入 `sessionStorage` 面板开合持久化 |
| `c943f89` / `d22c0f5` | **61** | 未回退；加 `sessionStorage.clear()` 后降到 11 |

**主因（55 项）**：`e5f8ba4` 新增 `panelSessionKey = \`wa:page-panel-open:${location.href}\``
（`PageAgentApp.tsx:686`、`:689` 读、`:755` 写）。一旦某个用例点开了面板，
`sessionStorage` 里留下 `"1"`，后续用例挂载时面板直接是开着的 —— 于是
`getByRole("button", { name: "打开 Web Assist" })`（54 处调用）全部找不到。
该文件顶层只有 `afterEach(cleanup)`（`:71`），**没有清 `sessionStorage`**。
用 `4fd5738` + 仅补 `afterEach` 清理即可把这些用例恢复。

**次因（4 项，`d22c0f5` 起）**：`panel-geometry.ts` 把 `MIN_HEIGHT` 320 → 600、`MIN_WIDTH` 360 → 400，
但四处用例仍断言旧几何：

| 用例 | 断言 | 实得 |
| --- | --- | --- |
| `restores saved launcher and panel geometry from trusted settings` | `height: 580px` | `600px` |
| `saves panel geometry after a completed drag` | 保存 `height: 580` | `600` |
| `clamps a centered Inline Agent back into the viewport after resize` | `left: 640px` | `480px` |
| `defaults to floating without modifying documentElement padding…` | 找 FAB | 面板已开（叠加了主因） |

前两条是**产品行为变了、测试没跟上**（最小高度提高是 `d22c0f5` 的既定意图，测试应改断言）；
第三条需要单独判断是 `INLINE_CARD_DEFAULTS`（`width:320, maxWidth:640`）的期望值变了还是定位算错了。

**影响**：该文件目前无法作为回归信号 —— 61 项噪音会把真实回归淹没（本轮 UX-01 的真机复现
在单测里本来是能被抓到的，就因为整文件跑不出来而被掩盖）。

**原建议**：① 在顶层 `afterEach` 补 `window.sessionStorage.clear()`；
② 按新最小尺寸更新两处几何断言；③ 单独核对 Inline 卡片 `left` 的期望值；
④ 之后该文件才能作为门禁。属测试基建改动，建议单独提交。

**修复**：① 顶层 `afterEach` 补 `window.sessionStorage.clear()`；② 两处几何断言按 600px 最小高度更新，
拖拽用例的 `y` 同步到被 clamp 后的 136；③ Inline 卡片 `left` 从 640 改 480 —— 核对后确认是等价改写：
旧实现记的是中心点再靠 `translateX(-50%)` 偏移 160px，新实现直接记左边缘，视觉位置相同；
④ 另外三处独立问题也一并修好：`session()` 夹具的 target URL 改成跟随 `location.origin`
（被 `4fd5738` 的跨站会话过滤掉了，这是 7 项基线失败的真因）、同一用例内二次渲染前清 sessionStorage、
空会话两套 starter 列表在无布局的 jsdom 里会被同时查到改用 `getAllByRole`。

结果：**132/132 通过**（修复前 61 项失败，基线 `4fd5738` 也有 7 项失败，现在为 0）。

---

### UX-04 · 面板高度越过视口下边（**已撤回**）

上一版记录「1500×900 下 `top:12 + height:876 = 888`，超出 `900 − 12 = 888`…」。
**复算后不成立**：`12 + 876 = 888`，恰好等于 `900 − 12`，即底边正好贴住 12px 安全边距，没有越界。
`d22c0f5` 上实测 `top=12, height=789, innerHeight=813` → `12 + 789 = 801 = 813 − 12`，同样正确。
上一版是我把「底边位置」当成了「底边溢出」，量测口径错误。**此条撤销，不列为问题。**

---

## 附 · 本轮改动状态

本轮修改的文件：

| 文件 | 内容 |
| --- | --- |
| `apps/extension/src/app/PageAgentApp.tsx` | UX-01 修复：`refresh` 窄屏守卫 + `lastDockedViewportRef` |
| `apps/extension/src/app/PageAgentApp.test.tsx` | UX-01 回归测试；UX-03 隔离与断言修正 |
| `apps/extension/src/styles/tokens.css` | UX-02 修复：恢复向上语义 + `bottom` 翻转通道 |
| `apps/extension/src/platform/ui/ui-root.ts` | UX-02：补顶部翻转 |
| `apps/extension/src/platform/ui/ui-root.test.ts` | UX-02 三条定位单测 |

未提交的 `docs/reviews/r7-p4/sidepanel-*.png` 是他人并行产物，与本轮无关，未纳入。

---

## 已验证 / 未验证边界

**已验证**：`PageAgentApp.test.tsx` 132/132；`ui-root.test.ts` 9/9；extension 全量 3972 passed /
12 failed（12 项经 `git stash` 对照确认全部为既有失败，与本轮改动无关）；`tsc --noEmit` 通过；
真机 UX-01/UX-02 修复后复测通过。

**未验证 / 遗留**：
- 未跑 Playwright E2E。
- 既有失败的 12 项：`sidepanel-layout.test.ts` 5 项（header 多了一个按钮，断言仍期望 3 个）、
  `research` 3 项、`sidepanel`/`chat` 4 项 —— 都不在本轮范围内，未修。
- Mini HUD 屏未单独截图；原生侧栏未在真实 Chrome Side Panel 中验证。
- 未测键盘 Tab 全链路、读屏播报、`prefers-reduced-motion` 动效降级。
- LLM 侧仅验证 aigate 单 Provider 连通，未覆盖工具审批、跨 Tab、长任务恢复。
