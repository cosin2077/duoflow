# Web Assist 产品规格

日期：2026-08-24

## 产品定位

Web Assist 是面向知情用户的浏览器级 Agent。扩展默认在 `<all_urls>` 注入页面
Agent；Side Panel、页面 Agent 与 Inline Agent 共享由 Service Worker 管理的持久化任务、
会话和页面绑定。页面刷新、跨页导航、新建标签页以及 Service Worker 被回收后，任务均
保留在 IndexedDB；开启自动恢复时从检查点继续，否则由页面 Agent 提示用户继续或放弃。

`archived/` 仅保存视觉参考和必要历史资源，不参与运行时构建。

## 运行时能力

| 能力 | 实现 |
| --- | --- |
| 会话与任务 | Dexie/IndexedDB 保存完整会话、Run、事件、工具调用、队列和产物 |
| 浏览器级连续性 | 单一 Supervisor、事务化检查点、Document rebinding 与恢复状态机 |
| 队列与转向 | 运行中发送进入持久队列；支持编辑、删除、排序和立即转向；消费使用 durable claim，失败、中止或 Worker 回收都会释放并重试，成功才删除队列项 |
| Runtime 调度 | Runtime Task 使用原子 ID、`chrome.alarms`、定时续租与 claim-lost 中止；同一 conversation 串行、不同 conversation 并发，取消运行中任务会先 Abort；Agent 等待真实终态，活动 Run 入队记为 `queued`，interval 和不确定失败不危险重跑当前 occurrence |
| Runtime 插件 | 页面插件默认关闭，需在 Enhanced Page Control 与 `run_js` 之外独立授权；插件固定到注册 host 与当前会话，订阅按 conversation 隔离，payload 与调用 scope 冲突时拒绝调度 |
| 上下文控制 | 按 token 投影模型上下文，显式压缩写入结构化摘要边界，原始记录不删除 |
| 自动继续 | 可选 Auto Steering 使用独立判断请求，并受连续次数硬限制 |
| 推理内容 | OpenAI-compatible、Anthropic 与 Gemini 推理字段统一归一化并独立展示 |
| 页面工具 | 页面快照、交互、导航、跨 frame 执行、截图、日志、搜索、提取、批注、记忆和产物 |
| 高级控制 | 经风险确认后启用 `chrome.userScripts`、MAIN world 与 `chrome.debugger` 能力 |
| 浏览器外后台 | HTTP Server 与 Native Companion 是相互独立的可选能力 |
| 云端备份 | Google Drive PKCE 授权、加密备份、恢复与可选自动备份 |

## 能力范围

工具名称和参数以当前页面工具契约、服务端 `/tools` 能力声明与扩展共享 Zod 合同为准；
`archived/` 只保存必要历史资源和视觉参考，不参与产品运行。页面与研究工具包括：

- 页面与研究工具：`page_snapshot`、`click_element`、`input_text`、`press_key`、
  `select_option`、`hover_element`、`check_element`、`drag_element`、`upload_files`、
  `scroll`、`get_element_text`、`get_page_text`、`wait`、`navigate`、`go_back`、
  `annotate`、`manage_annotations`、`web_search`、`web_extract`、`fetch_url`、
  `spawn_sub_agent`（`max_rounds` 1-50、`timeout_sec` 30-900）、`open_tab`（后台标签页独立
  Run、Worker 重启恢复、结果幂等回填）、`network_log`、`take_screenshot`、`create_file`、`verify_html`、
  `verify_js`、`save_skill`、`manage_skills`、`memorize`、`manage_memory`、
  `global_store`、`cross_page`、`var_save`、`var_load`、`var_clear`。
- 5 个默认开启、可在设置中整体关闭的 DOM 编辑工具：`add_element`、
  `remove_element`、`set_style`、`inject_css`、`create_ui`。
- 1 个默认关闭的高级工具：`run_js`。只有同时开启 Enhanced Page Control 与
  `run_js` 开关时才发送给模型。

扩展内建注册表完整保留上述能力，并新增 `wait_for`、`storage`、`search_magnet`、
`web_search_batch`、`web_search_domains`、`conversation_get`、`conversation_search`、
`compact_history`、`console_logs`、`download_file` 和 `memo` 等浏览器级工具。关闭 DOM 编辑或
`run_js` 后，对应定义会从每轮 Provider 工具清单中移除，不只是等到执行阶段才拒绝。

固定工具之外还有四类运行时扩展：设置中的全局/站点自定义工具、持久化
Skill、当前页面通过 `window.webAssistAgent.registerTools(...)` 注册的会话工具，以及 Native
Companion 通过 `tools.list` / `tools.call` 提供的动态工具。名称冲突时按内建工具、自定义
工具与 Skill、Companion、页面工具的顺序保留先出现者；页面不能覆盖扩展内建能力。

### 浏览器外服务

当前扩展直接对接最新 Server 的 HTTP API，不把 Server 错误替换成 Companion 协议：

| 服务能力 | 当前实现 | 状态 |
| --- | --- | --- |
| 健康检查、能力协商、动态工具 | HTTP `GET /api/health`、`GET /api/tools`，按服务端声明注入工具 | 已实现 |
| HTTP 抓取、批量抓取 | `POST /api/fetch`、`/api/fetch-batch`，由 Server 拒绝重定向与本机/私网/保留地址，并把连接固定到已验证 DNS 地址 | 已实现 |
| 文件读写 | `POST /api/fs/read`、`/api/fs/write`，路径受 Server root 限制并拒绝符号链接逃逸 | 已实现 |
| TTS | `POST /api/tts/edge` 返回 MP3，再转发到当前页面播放 | 已实现 |
| 配置同步 | `POST /api/config/dump`、`/api/config/load`，同步全局/站点配置，剥离 Server URL 与鉴权凭据 | 已实现 |
| 服务端对话/状态端点 | `/conversations/*`、`/state/*` 不由扩展自动调用；扩展主库是 IndexedDB | 明确分层 |

| 能力主题 | 扩展实现 |
| --- | --- |
| `storage`、`wait_for` | content script 真实读写页面 Storage、轮询 DOM 状态；Cookie 值不返回，敏感 Storage 值脱敏 |
| AnySearch 联网搜索 | 设置中的受信任 AnySearch API Key；配置后 `web_search` 使用最新 `/v1/search` REST 契约，`web_extract`/批量/垂直检索继续使用 MCP 能力；未配置时保留无密钥 MCP fallback |
| `search_magnet` | 受控访问无极、U3C3 与 Sukebei，使用 HTML parser 提取限量结果；沿用公网 URL、无凭据和无重定向边界 |
| `download_file` | 公网 URL 受控读取、拒绝重定向、20 MiB 限额，再以 data URL 交给 Chrome Downloads API |
| `console_logs` | `chrome.debugger`/CDP 结构化日志读取与清空 |
| `compact_history` | Run 结束后写入持久摘要边界，原始消息保留 |
| `memo` | IndexedDB 跨站备忘录，列表不泄露正文，删除需确认 |
| 会话 IndexedDB、跨标签协调 | Supervisor、Run/事件/工具/队列事务与 Document rebinding |
| 队列持久化、失败回填 | 编辑、删除、排序、立即转向；真实用户队列优先于 Auto Steering |
| 手动/自动恢复 | 设置控制自动恢复；默认关闭时提供“继续任务/放弃任务”；不确定结果只能放弃，不能危险续跑 |
| 最大轮次 | 主 Agent 使用设置中的模型上限并受单次运行安全阈值保护；只读子代理支持 1-50 轮 |
| 最大会话数 | 优先淘汰孤儿和最旧空闲会话，并回收 Run 附属状态与无引用产物，保护活动会话 |
| Auto Steering | 独立判断模型、连续次数上限、决策持久化与重启幂等 |
| ReasoningBank | 可选失败反思使用独立判断请求，跳过中止、鉴权、限流、网络和服务端瞬态故障；经验净化、按 Run 去重后写入全局或站点记忆 |
| 后台标签页任务 | `open_tab` 创建独立子 Run，持久信封保存源/子 Run、标签页、终态与幂等结果消息；成功可自动关闭，失败/手动关闭保留并回填源会话；结果作为不可编辑的 `user/background-tab-outcome`，不伪装成 Assistant |
| `Alt+S` 区域截图 | 支持当前页面或系统屏幕静态帧；框选后可移动、八向缩放、复制、下载；打开 Inline Agent 时附件进入当前 Inline，否则进入主 Agent |
| 推理字段统一 | OpenAI-compatible、Anthropic、Gemini 统一为独立 reasoning 内容 |
| Provider 工具续轮 | 持久化原始工具调用关联；分别重建 OpenAI、Anthropic、Gemini 原生调用/结果协议与 system 指令 |
| 历史显示与渐进渲染 | context/full 两种模式，每批 100 条加载 |
| 当前 UI 加固 | 主会话与 Inline 共用每批 100 条渐进渲染并保持历史加载锚点；Shadow Root 隔离样式；弹窗焦点圈定/恢复、队列键盘排序与播报、按钮、菜单、批注和 reduced-motion 使用语义化等价实现 |
| 持久研究标记 | 翻译与 Inline 记录按 TextQuote 在原文包裹可点击标记；刷新、SPA 导航后幂等恢复，点击已有标记复用持久卡片，不重复请求 |
| Inline 持久化与导航交接 | 复用完整 Workflow、队列、会话和文档重新绑定；支持选择或粘贴附件、移除、Artifact 持久化和带附件启动 Run |
| 用量与通知 | Run 累计用量、页面 toast、标题/favicon、badge、桌面通知 |
| 自定义 Prompt、工具、记忆 | 按全局/站点构建运行时上下文并进入真实模型与执行链 |
| 页面级动态工具 | 页面主世界注册、content bridge 校验、按当前 `documentId` 发现和执行；刷新后由页面重新注册 |
| Native 动态工具 | Companion 声明 schema、风险和重放策略，扩展过滤冲突及非法能力后加入当前运行 |
| 本地服务能力 | HTTP Server 提供最新脚本的抓取、文件、TTS、配置同步；Native Companion 另提供命名文件根目录、系统 TTS、加密备份和动态工具 |
| Server 隔离 | 正式 `apps/server` 默认强制鉴权，支持多用户 Bearer/UTF-8 Basic，用户及 Origin 数据隔离、原子 `0600` 配置写入；公网抓取拒绝保留地址与重定向并固定已验证 IP，文件路径拒绝符号链接逃逸 |
| 网络/DOM 观察 | 基础资源、点击和 DOM 观察由隔离 executor 提供；Enhanced Page Control 开启后才动态安装 MAIN world 的 fetch、XHR、WebSocket、EventSource 深度观察，关闭时立即清理；URL、请求体和响应摘要强制脱敏，不记录原始鉴权 Header |
| HTML 产物预览 | 默认 nonce 安全预览不执行产物脚本；用户显式切换后可在唯一源 sandbox 中运行内联脚本，同时禁止网络、表单、子 frame、对象和 Worker |

## 数据与备份归属

- IndexedDB 是浏览器内主数据源，保存会话、消息、Run、工具调用、队列、批注、记忆、
  Skill、变量、跨页信箱和产物；`chrome.storage.local` 只保存设置、Provider 凭据和 OAuth
  状态。
- 本地导出与 Google Drive 使用同一版本化加密备份格式。Drive 只以 `drive.file` 管理扩展
  自己创建的密文文件；自动备份口令只保存在 `chrome.storage.session`。
- Native Companion 备份把同一类加密包写到安装时单独指定的 backup root。其普通文件系统
  工具只能访问用户明确配置的命名根目录，两者不与扩展 IndexedDB 混为一个存储层。

## 交互模型

### 工具栏与 Side Panel

- 点击扩展工具栏按钮直接打开或聚焦 Side Panel，默认进入设置页。
- Side Panel 可切换设置与浏览器任务，并显示所有标签页中的 Run 状态。
- 快捷键和页面右键菜单可打开 Agent、询问或翻译选区、创建高亮。

### 页面 Agent

- 顶层网页只注入一个 `54x54` FAB。
- 桌面浮动面板默认 `400x640`，可拖动、缩放，并始终限制在视口内。
- `480px` 及以下使用底部 `100vw x 80dvh` 面板，全部核心操作保留。
- 空闲时发送会启动或继续会话；运行中纯文本发送进入持久队列，带附件输入会保留并提示等待当前 Run 结束。
- 会话支持切换、重命名、删除、分支、编辑、重新生成、停止和上下文压缩。
- Inline Agent 使用同一完整 Agent 工作流与持久化会话，不维护页面内简化副本；输入区支持选择文件、粘贴图片、移除附件，并在发送前写入 Artifact 存储。
- 默认 `Alt+S` 打开区域截图；页面/屏幕来源可配置，选区可复制、下载；当前存在 Inline Agent 时优先作为其附件，否则交给主 Agent。

### 通知系统

- 页面内 toast 报告完成、失败、恢复和需确认状态。
- 后台标签页通过标题前缀与 favicon 显示运行结果，聚焦后恢复站点原始状态。
- 工具栏 badge 显示活跃任务数量；失败或状态不确定时 `!` 优先。
- Chrome 桌面通知覆盖完成、失败、恢复和需确认状态，可在设置中关闭。
- 点击桌面通知会聚焦目标窗口与标签页，并打开对应 Side Panel。
- 通知只包含安全的站点主机名，不包含提示词、页面正文、工具参数或凭据。

## 设置界面

设置页使用参考界面的信息密度、浅色纸面、紫色主操作和紧凑字段网格：

1. 配置状态：模型、服务、Google Drive。
2. 模型与 API：地址、密钥、主模型、翻译模型、上下文与高级参数。
3. 能力开关：DOM 编辑、脚本执行、用量、恢复、Auto Steering、失败反思和桌面通知。
4. 快捷键、截图来源与标注。
5. 自定义扩展：Prompt、工具与记忆。
6. Native Companion、Google Drive、本地数据与诊断。
7. HTTP Server 地址、Bearer/Basic 鉴权、健康检查与配置同步。

Options 内容列支持紧凑/中等/宽松三档，桌面上限分别为 `720px`、`820px`、`920px`；Side Panel 在 `600px`、`480px` 和 `360px` 完整重排为单列，不隐藏设置且不得产生横向滚动。

## 安全边界

- Provider、搜索和 Drive 凭据只保存在受信任的扩展存储上下文。
- content script、通知、诊断、测试夹具和截图不得包含凭据。
- 页面改写、任意脚本、CDP 与本机能力具有显式风险提示和运行级授权边界。
- 浏览器网络工具只直连明确公网 IP literal；下载文件名必须是安全相对路径。
- 域名抓取交给 Server/Companion，对全部 DNS 结果和每次重定向重新校验，并把 socket 固定到已验证 IP；`search_magnet` 未配置安全 Server transport 时直接拒绝。

## 验收标准

1. 生产构建可作为 unpacked extension 加载，页面 Agent 能完成真实模型 Run。
2. 页面刷新、导航、新标签页和 Service Worker 重启保留逻辑任务与会话。
3. 队列按顺序执行，当前 Run 失败时保留待执行项，队列 Run 失败时恢复原项。
4. 页面提示、标题/favicon、badge 与桌面通知遵循同一 Run 状态。
5. 设置页在 `1280px`、`805px`、`600px`、`480px`、`360px` 无溢出。
6. 页面 Agent 在 `1280x900` 与 `360x800` 可操作，拖动和缩放不越界。
7. `Alt+S` 可取得非空页面截图，选区支持移动和八向缩放，并按当前 Inline/主 Agent 上下文进入对应待发送附件。
8. `pnpm check`、`pnpm typecheck`、`pnpm test`、`pnpm build`、仓库审计和隔离无头 E2E 全部通过。
9. 验证后清除截图、trace、临时浏览器配置、测试服务和临时文件；保留 `todo.md`。
