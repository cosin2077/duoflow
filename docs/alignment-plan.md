# Chrome 扩展对齐油猴实现 & 原生能力优化计划

本计划写于油猴 0.81.0 阶段，保留为执行历史；当前基线已推进到油猴 Client 0.83.0 / Server 0.23.0 @ `7ad6548`、扩展 0.86.10，现状与剩余缺口以 [alignment.md](alignment.md) 和 [todo.md](../todo.md) 为准。原文基线：油猴 `web-assist-server/userscript/tampermonkey.web-assist.js` v0.81.0（Server 0.23.0 @ 515c4a4）；扩展 `apps/extension` v0.81.0（WXT MV3）。
既有 [alignment.md](alignment.md) 已逐项登记 74 个上游工具的入口；本计划只记录**真实运行中暴露的缺口**与**扩展原生体验**的优化顺序。

## 0. 运行环境（本机验证）

- Server：`web-assist-server` 0.23.0，`node dist/main.js --port 8787`，地址 `http://127.0.0.1:8787/web-assist`，`/api/health/live|ready` 均 200。
- 鉴权：`wa_auth_users.env`（`user|token|password`，已 gitignore）。油猴与扩展都在设置里填「Server 地址」= `<basePath>`（不含 `/api`）+ 用户 token（Bearer）/用户名密码（Basic）。
- 测试 LLM：OpenAI-compatible 网关，模型必须写完整路由串 `glm-5.3-flash::dsv4::gemini::aigate`。
- 单测需要 Node ≥ 22（`Promise.withResolvers`）；Node 20 下 ~40 个取消/超时类用例必挂，非业务回归。

## 1. 已修复的实测 Bug（本轮）

| Bug | 根因 | 修复 |
| --- | --- | --- |
| `web_search` → “Search provider could not be reached”（curl 同 key 正常） | `AnySearchProvider`/`HttpMcpSearchProvider` 把全局 `fetch` 存成实例字段后以 `this.fetchImplementation()` 调用；浏览器里 `fetch` 的 receiver 不是 window → `TypeError: Illegal invocation`，被吞成“无法连接”。Node 不校验 receiver，所以单测没发现。 | 默认实现改为 `(input, init) => fetch(input, init)`。 |
| `web_extract` 等 → `parameters.properties.url.format 不支持此关键字` | 扩展内置工具 schema 写了 `format: "uri"`，而扩展自身的工具参数校验器（与油猴一致）只接受受限关键字集合。油猴版本无 `format`。 | 去掉 9 处内置 schema 的 `format: "uri"`（与油猴对齐）；另在 OpenAI-compatible/Gemini provider 序列化时剥离 `format/$schema/$id/examples`，防止自定义工具把注解漏到网关。 |
| 设置「测试连接」失败但聊天可用 | 探测请求 `maxOutputTokens: 1`，推理模型把 1 个 token 花在 reasoning 上，返回 `finish_reason: length`，被判失败。 | 预算改为 16，`length/max_tokens` 也视为连通成功。 |

## 2. 侧边栏（P0，用户明确“完全不可接受”）

现状：侧边栏默认打开**设置页**；任务页是为宽屏设计的“左列表 + 右详情”双栏（`minmax(13rem,38%)`），在 ~360px 侧栏里被挤压；标题 2rem、4 格统计、三行事实块占满首屏；**没有输入框**——侧栏无法直接和 Agent 对话，只能“新建任务”跳回页面内面板。

本轮已做（第一步）：
- 侧栏默认进入「浏览器任务」视图；设置改为导航按钮进入。
- 窄屏专用布局：吸顶紧凑标题栏、统计改为胶囊、运行列表折叠为可滚动的 9.5rem 区、详情区紧凑头部、事实单行省略、消息区占满剩余高度。

下一步（按优先级）：
1. **侧栏作为主聊天面**：复用 `ChatShell`/`Composer`（页面内主面板已有），绑定当前活动 Tab；无运行时显示 composer 而不是“暂无运行记录”。新任务在侧栏内发起，不再跳回页面。
2. 跟随活动 Tab：`tabs.onActivated/onUpdated` 切换当前会话；跨 Tab 运行列表降为下拉/抽屉。
3. 流式消息、工具调用卡片、审批卡、ask_user/render_ui 交互在侧栏内与页面主面板一致（对齐油猴 0.79.x–0.81.0 的消息/状态外观）。
4. 侧栏与页面 FAB/主面板互斥或同步（同一会话只在一个 surface 可编辑，另一侧只读镜像）。
5. 键盘：`Ctrl/Cmd+Enter` 发送、`Esc` 停止、`/model` 等斜杠命令。

## 3. 与油猴实现的差距（待核对/实施）

| 领域 | 油猴（权威） | 扩展现状 / 差距 | 优先级 |
| --- | --- | --- | --- |
| 搜索 | AnySearch REST + MCP，多 key 轮换 | 已修 receiver bug；需真浏览器回归 web_search/web_extract/search_magnet | P0 |
| Provider 兼容 | 网关路由串模型、推理模型 reasoning、`thinking` 关闭 | 测试连接已修；需检查 reasoning_content 展示、`reasoning_effort` 重试与油猴一致 | P1 |
| Server 集成 | GM HTTP 单通道长轮询远控、文件、TTS、Drive broker、备份 Archive v5 | 已有迁移；需对本机 Server 实跑：登记/长轮询/任务派发/文件上传/健康能力探测 | P1 |
| 设置 | 油猴 0.81.0 设置面板字段 | 逐字段 diff 默认值（如 `defaultConversationExecutionMode` 已新增但测试未更新——本轮修了测试） | P1 |
| 聊天 UI | 0.79.7–0.81.0：FAB 统一状态、停止/发送分组、待回复/审批计数、翻译卡流式 | 页面内主面板已大部分对齐；侧栏未对齐（见 §2） | P0 |
| 记忆/轨迹 | memorize/manage_memory、录制 v3、ZIP | 已实现，缺真实端到端验收 | P2 |
| 工具 schema | 无 `format` 等注解 | 已对齐；后续加 lint/测试防止 schema 再出现不受支持关键字 | P1 |

## 4. 扩展原生增强（油猴做不到的）

- 侧栏常驻聊天（§2）；`chrome.sidePanel.open` 绑定右键菜单/快捷键。
- Options 全屏页改为左侧导航工作台（见 [ui-review.md](reviews/ui-review.md) 建议 1），而非居中弹窗。
- 状态仪表盘红黄绿徽标、可点击跳转到对应配置。
- `chrome.webRequest`/CDP 能力在设置里显式开关与权限引导。

## 5. 验证约定

- `pnpm typecheck`、`pnpm check`（仓库已有存量 lint 问题，未在本轮处理）、`pnpm test`（Node 22）。
- 产物：`apps/extension/.output/chrome-mv3`。
- 真实调用：网关 chat/completions（带工具 schema）、AnySearch `/v1/search`，以与扩展相同的请求形状验证。

## 6. 进度（第二轮）

- 侧边栏成为主聊天面：`SidePanelChat` 复用 `ChatShell`（输入框、流式、审批卡、ask_user/render_ui、历史、停止/补充指令/排队），跟随当前窗口的活动标签页；Agent RPC 通过 `targetTabId` 绑定到该标签页（仅无 tab 的受信扩展页可用，后台剥离后按该 tab 顶层 frame 处理）。
- Provider：OpenAI-compatible SSE 容忍 `choices/delta/tool_calls` 为 null/缺失与缺 `index` 的工具增量；无效流报错带字段路径与脱敏片段。测试连接接受 `truncated`（provider 把 `length` 归一化为 truncated），失败时显示脱敏详情。
- 守卫：`tool-schema-keywords.test.ts` 禁止内置工具 schema 使用校验器不支持的关键字（`format` 等）。
- 设置对齐：`settings-parity.test.ts` 用油猴 0.81.0 `DEFAULT_CHAT_SETTINGS` 逐字段比对可移植配置；默认值无差异；补齐指针、导出格式、轨迹范围的可移植导出/导入；其余差异在测试中逐条注明原因。
- Server E2E：`apps/extension/scripts/server-e2e.mts` 用扩展自己的 ServerClient/RemoteControlClient 对真实 Server 走 probe→tools→fs 写读→fetch→建任务→pull/claim/accept→执行→事件→completed，已通过（fetch 在沙箱 DNS 下被 SSRF 守卫拒绝，非扩展问题）。

下一步：侧栏内文件区/附件/模型切换/权限菜单接线；侧栏与页面内主面板同会话互斥编辑；Options 全屏工作台布局。
