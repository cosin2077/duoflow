# Kimi Chrome 扩展调研与 Web Assist 借鉴方案

调研日期：2026-09-28。比较对象为本地 Web Assist Chrome 扩展工作树，以及官方公开的 Kimi 扩展 **2.0.22**。这是一份产品与实现调研，不是性能排名或完整安全审计。

后续追问的深入分析见 [录屏、rrweb 与 Agent 成功率补充调研](kimi-extension-followup-recording-agent-reliability-2026-09-28.md)：包括持续录屏可行性、共享 offscreen 生命周期、业务验收、无进展恢复、iframe 输入、技能验证和评测方案。若目标包含失败复盘与用户演示教学，补充报告建议把 rrweb 从本报告的 P2 提升为 P1。

**核心判断：Web Assist 已有相当完整的浏览器 Agent 基础设施；Kimi 最值得借鉴的是把这些能力组织成容易使用、能够积累的工作流程。优先研究「成功任务存为技能」「显式选择标签页作为上下文」「长页面阅读覆盖率」「外部 Agent 接入」，而不是重新做聊天、截图、CDP 或 Skill 存储。**

## 1. 调研范围与证据等级

本次实际完成：

- 检索并阅读 Kimi 官方产品、帮助中心、发布介绍、Chrome 商店与官方 Kimi Code 集成文档。
- 下载官方 ZIP 和 Google 官方更新服务提供的商店 CRX，对照两个分发渠道，解包检查 manifest、后台、侧栏、录制、选区、frame 阅读及相关代码；用本项目已安装的 Biome 格式化发行 JavaScript，未执行包内代码。
- 固定官方 `MoonshotAI/kimi-code` 提交 `4fbe065442179435c43d3c3dc8d11bb408b3fd30`，下载 WebBridge Skill、操作文档、插件声明、集成 TypeScript 和仓库许可。
- 读取本项目实际实现，重点检查 Skill、正文读取、DOM/CDP、录制相关能力、会话输入、后台任务及 Remote Control。
- 用 Chrome 官方文档复核 MV3、WebSocket、debugger 与远程代码的边界。

证据标识：**官方**＝官方产品或商店声明；**代码**＝下载包/公开源码静态确认；**本项目**＝当前工作树源码确认；**建议**＝基于这些事实的设计提议。官方宣称与静态代码都不等于真实站点端到端验证。

本次没有安装扩展、登录 Kimi、运行桥接 daemon，也没有在真实账户上录制、提交表单或做性能对比。浏览器工具分别返回 `Browser is not available: iab` 和 `Codex auth token is unavailable`，因此没有补充真实 UI 交互截图。后文不会将界面文案/组件代码写成已经亲测的体验。

本项目基线：HEAD `0f907b0ec7470d05cf71f79ceea6572bcb69ebcb`，扩展 package version `0.63.11`，工作树存在大量既有未提交修改。比较包含当前工作树内容，不等于该 commit 的纯净快照。旧记忆只用于定位，主要结论均重新查阅源码。本轮只增加调研文档，不改变功能与 `upgrade.md`。

## 2. 首先分清：搜索中的“Kimi 扩展”不是同一个产品

| 产品 | 身份与标识 | 本次确认内容 | 应如何使用其证据 |
|---|---|---|---|
| **Kimi 浏览器扩展，原 Kimi WebBridge** | 当前官方；Chrome ID `fldmhceldgbpfpkbgopacenieobmligc`；Edge ID `bnlffdbcfnanfbknnlaflhlhkocccckg` | 官网、帮助中心、商店、下载包相互对应 | 本报告的主要比较对象 |
| **旧版 Kimi 浏览器助手 / Kimi Explorer** | 旧官网前端直接链接 Chrome ID `caejcfciegnnnepdhaopdogngbmojodl` | 旧官方页面宣传划线问答、截图问答、长文摘要、侧栏对话 | 历史产品设计参考；不能把它的实现当成新版 |
| **Kimi 阅读助手** | 第三方；ID `iejcbdponpipehjlchccknbmnkonnmji`；网站 `apphunt.site` | 商店列出微信读书、商品详情、B 站字幕、常用语、flomo、Arc 等适配 | 可参考场景，但不能归为月之暗面官方能力 |
| Kimi Copilot / Kimi Sidebar 等 | 多个不同发布者 | 搜索和商店相关推荐出现 | 不混入官方功能、下载量、隐私及开源结论 |

旧官方 ID 不仅来自第三方索引，还在旧官网加载的 `umi.07973ed9.js` 下载链接映射中得到确认。旧商店正文提取只返回“Google apps”；Google 官方更新服务没有返回有效 CRX 字节。**这只能说明本次没取到旧包，不能断言它已下架或停止维护。** [S9][S10][E02]

当前官方商店的取样信息：2.0.22，更新于 2026-09-24，显示 100,000 用户、4.1/5、59 条评分、2.39 MiB、中文与英文。数字会变化，且不代表活跃度或任务成功率。商店称原有本地 Agent 控制功能免费且无需 Kimi 登录；新增侧栏对话需要 Kimi 账号。侧栏额度、会员政策与后续价格没有在本次证据中得到完整确认，不将其称为“全部永久免费”。[S1][S2]

## 3. “源码拿到了吗”：拿到的是两类不同材料

### 3.1 官方扩展发行包

官方文档提供：[kimi-webbridge-extension.zip](https://kimi-web-img.moonshot.cn/webbridge/latest/extension/kimi-webbridge-extension.zip)。

| 项目 | 取样结果 |
|---|---|
| manifest 版本 | 2.0.22 / Manifest V3 |
| ZIP 大小 | 2,493,523 bytes |
| ZIP SHA-256 | `a74032adb9d62aee2fe5dc108f8afa927a3e5dbd9470a8cb87c5d1edad61b415` |
| 解包内容 | 76 个文件，合计 6,652,519 bytes |
| 后台 | `background.js`，846,749 bytes |
| 侧栏主 chunk | `chunks/sidepanel-BT8yGnoh.js`，889,123 bytes |
| 页面脚本 | `content-scripts/record.js`、`selection.js`、按需注入的 `frame-read.js` |
| 其他明显组成 | PDF worker、PDF 解析 chunk、KaTeX 字体、语法高亮与多语言资源 |
| 原始工程与 source map | 包内没有 `.map`；不是完整 TypeScript 工程、构建配置及测试仓库 |

发行 JavaScript 足以追踪多数客户端行为、提示词、状态与接口；不能由此恢复作者全部模块结构、开发历史与服务端行为。React 组件与 rrweb 录制逻辑可识别；不根据打包函数形态推断它的精确脚手架版本。

官网 ZIP 内 manifest 公钥推导的扩展 ID 为 `hinhmbbmelmmgiehkfmmkmfndadahmkk`，不同于商店 ID。因此又下载了指定商店 ID 的 CRX3：同为 2.0.22，2,508,470 bytes，SHA-256 为 `3f2652613ae8927cc295fe76f5b1a00a9af34047c2fd711717c0a9f7b4b7409e`。

两个渠道的 76 个共同文件中，**74 个逐字节相同**；差异为 `manifest.json` 与 `background.js`，商店额外有 `_metadata/verified_contents.json`。manifest 的权限/注入声明相同，公钥、update_url、CSP 文本不同；后台可识别到官网版包含手动安装更新检查而商店版没有，并存在压缩符号重命名。本次没有证明两个后台的全部行为等价；下文 JS 行号以官网 ZIP 的格式化副本为准。[E14]

### 3.2 官方公开仓库材料

`MoonshotAI/kimi-code` 当前根 LICENSE 为 MIT，但 **WebBridge 插件自己的 `kimi.plugin.json` 明确写的是 `license: "Proprietary"`**。本次拿到的是 Skill 协议与 Kimi Code 安装集成代码，没有发现对应的完整扩展/daemon 源码工程。检索未发现不等于证明不存在。[S7][S8]

因此：可以研究公开协议、结构和行为，独立实现同类设计；不要把压缩 JS、提示词或插件文档整体复制进 Web Assist，并以“整个 Kimi Code 开源”为由假定它们都可按 MIT 分发。

下载与格式化材料保存在本机研究目录：`/private/tmp/kimi-extension-research-20260928/`；可复核索引见 [证据清单](kimi-extension-research-2026-09-28-evidence.md)。这是本轮有意保留的研究材料，不是已安装软件；未改浏览器配置和 Agent Skill 配置。

## 4. Kimi 当前产品的主要能力

### 4.1 两种入口，共用浏览器执行能力

1. **侧栏入口**：浏览器工具栏打开 Side Panel，登录 Kimi，直接对话和执行任务。
2. **外部 Agent 入口**：Kimi Code、Claude Code、Codex、Cursor 等通过本地桥接服务发送浏览器操作指令；扩展复用用户当前浏览器的登录会话。

“支持多个 Agent”主要来自 **Skill 文档 + HTTP JSON 协议**，不是必须为每个 Agent 单独实现一个完整客户端，也不是本次观察到的原生 MCP server。当前官方 WebBridge 插件声明提供 `skills`，没有 `mcpServers` 字段。[S7][E03]

```mermaid
flowchart LR
  A[外部 Agent + Skill] -->|HTTP command / session| B[本机 daemon]
  B <-->|WebSocket| C[扩展 Service Worker]
  D[原生 Side Panel] <-->|扩展消息| C
  C <-->|模型请求 / 结果| E[Kimi 模型服务或配置的 Provider]
  C -->|chrome.debugger / CDP| F[当前 Chrome / Edge 网页]
  C -->|scripting / 消息| G[选区与录制 Content Script]
  G --> F
  C --> H[会话 / Skill / 录制存储]
```

图中的模型服务箭头针对侧栏实现；外部 Agent 自己如何调用模型，由那个 Agent 的配置决定。不要将外部 Agent 的上下文处理也归到扩展本地。

### 4.2 三条“任务变技能”的路径

官方把以下能力直接放在 `/` 菜单：[S3][S4][E08]

- **把操作录成技能**：手动演示一次 → 停止并生成 → 审查名称、步骤、参数 → 保存 → 下次调用。
- **把网页变成技能**：确定具体任务 → 分析结构/必要网络交互 → 验证可执行方案 → 保存。
- **把会话存成技能**：从已经成功的任务中总结流程与经验，供后续复用。

它的产品价值在于缩短“发现自动化需求 → 获得可用流程”的距离。相比只给用户一个 JavaScript 编辑框，这能让不熟悉 API 和 DOM 的用户也积累自己的自动化资产。

### 4.3 上下文与任务范围

- `@` 选择标签页；发给模型的是明确的 tabId、标题、URL，标题/URL 被声明为页面数据。
- 选中文本能带来源页面和周边上下文；快速解释使用简短、无工具的独立模式。
- 一个任务对应一个 session / 标签组，跨站页面也留在同一任务组。
- 区分 Agent 创建的页和借用用户当前页；借用页不应因清理任务而被误关。
- 页面内容、附件、已保存 Skill 与会话历史在同一侧栏流程中使用。[S4][S7][E05][E09]

这些设计比“支持多少浏览器 API”更直接影响用户能否理解 Agent 现在在处理什么。

## 5. 客户端实现拆解

### 5.1 Manifest、权限与注入方式

Kimi 2.0.22 声明 15 项权限：`tabs`、`activeTab`、`debugger`、`storage`、`alarms`、`tabGroups`、`windows`、`sidePanel`、`contextMenus`、`notifications`、`favicon`、`webNavigation`、`webRequest`、`scripting`、`unlimitedStorage`；host permissions 为 `<all_urls>`。[E01]

| 维度 | Kimi 2.0.22 | 当前 Web Assist | 含义 |
|---|---|---|---|
| 扩展形态 | MV3，原生 Side Panel | MV3，原生 Side Panel + 页面 Agent UI | 核心路线相同，不需要迁移框架 |
| 静态页面注入 | 顶层 `document_idle`，录制/选区 | `document_start` 主入口及全 frame executor | Kimi 默认页面职责更集中；本项目早期观测需求更多 |
| 执行基础 | CDP + 按需脚本 | DOM + CDP + 受控 MAIN/userScripts | 保留本项目多执行通道 |
| 本机连接 | WebSocket 桥接 | HTTP Server + optional Native Messaging | 不同用途，不能将前者等同于 Native Messaging |
| 额外权限 | `webRequest`、`favicon` 等 | `cookies`、`identity`、`offscreen`、`userScripts` 等 | 应按功能解释，不能按数量判断谁更安全 |
| 可选权限 | 该 manifest 未声明 | bookmarks/history/nativeMessaging | 本项目已有渐进授权部分 |
| 最低 Chrome | 该 manifest 未声明 | 138 | 实际可运行版本还受 API 使用限制 |

Kimi 没有因为声明 `activeTab` 就变成“只在点击后才能读一个标签页”的最小权限插件：它同时声明了 `debugger` 和 `<all_urls>`。本项目本就面向知情用户，不能仅为模仿产品表象砍掉现有能力；若以后面向大众分发，应单独设计轻量阅读/完整控制的授权体验。[S11]

### 5.2 本地桥接协议：小接口、大兼容面

官方 Skill 定义默认 daemon 地址 `http://127.0.0.1:10086`，`POST /command` 的主字段为 `action`、`args`、`session`；响应统一为成功数据或结构化错误。扩展默认连接 `ws://127.0.0.1:10086/ws`，消息类型包括 `hello`、`ping/pong`、`tool_call`、`tool_result`，通过 request ID 关联返回值。[S7][E03]

值得学的细节：

- session 是任务级概念，不以网站为单位反复换 session。
- 截图、PDF 给外部 Agent 返回文件路径及 MIME/大小，避免把 base64 当模型可读文本。
- `/status` 区分 daemon 是否存在、是否运行、扩展是否连接、各端版本、Skill 是否匹配。
- Kimi Code 安装检测将 binary、daemon、Skill、extension 分开报告，失败更易定位。
- 有版本不匹配/更新提示，不默认为所有组件同步发布。

**不能据此认定本机 API 的完整鉴权已经审计通过。**本次没有 daemon 源码或运行测试，客户端可见的 client ID 也不等于鉴权凭据。Web Assist 如增加此类接口，需要保留现有授权、目标身份与重放规则。

### 5.3 MV3 生命周期与连接恢复

扩展保存“期望连接状态”，用 `chrome.alarms` 每 0.5 分钟 reconcile；连接超时 10 秒，快速重试间隔 1 秒、3 秒，45 秒无流量判定失联。收到 4409 时给出“daemon 已被另一浏览器使用”的专门提示，并回到常规重试。[E04]

这说明“连接恢复”被做成了可观测状态，而非仅 `new WebSocket()`。但它不证明所有正在运行的网页写操作都可安全恢复。

Chrome 官方文档确认：116 起 WebSocket 收发能重置 Worker idle timer；118 起活动 debugger session 可延长 Worker 生命周期；120 起 alarm 支持 30 秒周期。**这些都不是永不退出保证。**本项目已有持久化 Run、工具意图、lease、uncertain 与恢复机制，应继续保留。[S12][L07]

### 5.4 感知与执行：区分“找东西操作”和“把文章读全”

Kimi 的工具设计明确区分四类需求：[E06][E07]

| 需求 | 对应方式 | 设计重点 |
|---|---|---|
| 找一个按钮/文字 | `find` | AX 树检索，返回少量匹配、可操作 ref 和祖先路径 |
| 理解可交互结构 | `snapshot` | CDP `Accessibility.getFullAXTree`，交互节点 ref，压缩与子树展开 |
| 阅读长正文/文档 | `read_page` | 内部滚动、等待挂载、去重、恢复原滚动位置、报告覆盖情况 |
| 看视觉效果 | `screenshot` | 仅在布局、图表、媒体等视觉问题上使用 |

侧栏工具注册表可见的能力分组如下；外部 Skill 2.0.11 的工具清单与此不同，不能把侧栏清单直接当作 daemon 的已验证协议：

| 分组 | 包内侧栏工具名称 |
|---|---|
| 导航/标签 | navigate、find_tab、list_tabs、close_tab、close_session |
| 观察/等待 | snapshot、read_page、find、screenshot、wait、network |
| 页面交互 | click、fill、mouse_click、key_type、send_keys、scroll、dialog、select_option、hover、drag |
| 文件 | upload、save_as_pdf |
| 复用/协作 | skill、save_skill、delete_skill、run_saved_skill、agent、await_user_action |

`snapshot` 默认字符预算约 60,000，超出分支可标记 `collapsed` 并保留 ref；隐藏 file input 被补充到快照，避免只看到美化按钮却找不到上传控件。ref 映射会随新 snapshot 更新，不能理解成跨导航永久稳定定位器。

`read_page` 默认预算 25 秒、最多 60 屏、单步等待 400 ms，读取上限约 60,000 字符；结果区分 `complete`、`truncated`、`nextStart`、后台渲染冻结、无限流和预算耗尽。frame 列表按可见区域筛选，支持用 `#f1` 指定；部分 PDF.js viewer 通过 `PDFViewerApplication.pdfDocument` 读取文字。[E06]

需要同时看到其局限：

- 文本扫描使用行级去重，重复的合法业务行可能被合并；不应直接用于金额、明细和数量校验。
- 长页扫描有超时/步数预算；滚动会触发页面行为，并非纯静态观察。
- Shadow DOM、后台虚拟列表与动态分页各有降级提示；PDF.js 适配不等于支持全部 Chrome PDF viewer 或扫描图片 PDF。
- 分页偏移来自新扫描，动态内容会漂移；不能当作固定快照 cursor。

本项目已有 `get_page_text` 的固定 snapshot、owner/document 绑定、cursor 与 `coverage.loadedDomOnly`，也有深入 Shadow Root 的交互元素采集。正确借鉴方式是补充“主动遍历长文档”的独立模式，并将遍历结果映射回稳定快照，保留现有精确引用能力。[L03][L04]

### 5.5 交互结果要区分已发送与已生效

代码/工具描述里有数个值得移植的语义设计：

- 常规 `click` 使用 DOM click，必要时退到真实 CDP mouse click。
- 部分写操作支持 `snapshot:true`，动作后附带新观察，减少一次模型往返。
- pointer drag 返回 `verified:false` 时，明确要求重新观察，不声称已经排序成功。
- JS dialog 中断会说明“触发动作已经运行”，避免把弹窗误当成动作没执行而再次提交。
- `await_user_action` 支持用户接管；返回 continue 后仍要求重新读取页面确认结果，而不是把用户点击“继续”视作已验证。

Web Assist 已有 `click_at` 效果验证、工具状态与不确定结果处理。应统一完善这些结果语义，而不是增加一个与现有 dispatcher 平行的执行器。[E07][L05][L07]

### 5.6 Skill：文字流程与可执行 recipe 分层

Kimi 已保存 Skill 包含 `name`、`description`、`whenToUse`、`body`、`notes`、`origin` 及可选 `recipe`。recipe 带 `entryUrl`、`script`、参数声明、版本和 `verifiedAt`。[E08]

两种执行模式并存：

- 多页面/需要判断的流程：模型加载 body，按步骤操作。
- 能浓缩为单个参数化脚本的操作：`run_saved_skill` 校验输入，进入对应页面，在页面 realm 执行脚本，返回简短结果。

内置网站分析流程强调：先明确 1–3 个能力，先看 AX/DOM，必要时看网络交互，验证字段约束和控件提交手势，再保存方案；后续成功执行发现的新限制可以补回同名 Skill，网站变动则提示重新生成。

这里有三个不能照搬的细节：

1. `verifiedAt` 在 recipe 解析时直接设为当前时间，本身不是浏览器验证收据；“提示词要求验证过”不等于代码强制验证过。
2. 某段内置网站分析提示词先说 stop capture 再 detail，但 network 工具说明明确要求 detail 在 stop 前，因为停止会释放响应体。说明提示词与工具契约也会漂移。
3. 已保存技能的写入函数捕获 storage 错误后仍返回对象，上层成功语义值得进一步验证；本项目应让持久化失败直接进入明确失败状态。

这些是静态实现观察，不是经过运行复现的产品故障报告。[E08][E12]

### 5.7 录制：语义步骤、画面、回放数据不是同一层

录制 content script 在明确 arm 后监听 click/input/change/keydown 等，记录语义步骤、控件标签/role/属性、输入值和页面变化，同时收集 rrweb 事件。后台为步骤保存截图及反应画面，将步骤与图片交给模型，生成描述、提示词与可变参数。[E10]

产品链路考虑了失败：

- 离开录制范围自动暂停，返回后恢复。
- 录制可跨任务内标签；保留 tab handle 和页面来源。
- 多模态整理失败自动尝试文本整理；仍失败可重试或保存步骤清单。
- secret 参数没有默认值，回放时填写。
- 存储上限、中断、草稿、未保存更改分别有状态与 UI 文案。

隐私边界要看完整链路：语义读取对 password value 有特殊处理，rrweb 默认 password masking 仍存在，但调用时 **`maskAllInputs:false`**，普通表单不是一律遮罩；截图和属性采集也是另外的数据面。secret 参数清空只保护最终参数默认值，不能倒推出先前录制资料都已脱敏。[E10]

对本项目最重要的取舍是：**先做语义轨迹 → 审阅 → Skill，最后再决定是否需要 rrweb 级完整回放。**完整录制会额外增加敏感信息处理、存储、页面性能和跨 frame 维护成本。

### 5.8 选区解释与侧栏上下文

Kimi 的 quick-explain 约束最多三句话、无工具、只依据选区和给定周边文字；周边文本截取预算约 6,000 字符；不足时说明，而不是假装读过全文。需要继续处理时可转侧栏 Agent。[E09]

Web Assist 的 `completeResearchRequest()` 本来也用 `tools: []`，因此“另建一个轻量解释 Agent”不是缺口。可以改进的是：给有限周边上下文、按卡片场景限制篇幅、继续追问时继承选区来源；继续保留现有高亮、批注、翻译、TTS、锚点和 Clip Library。[L02]

### 5.9 持久化与上下文成本

Kimi 同时使用 `chrome.storage.session`、`chrome.storage.local` 与 IndexedDB：前者保存部分活动会话/录制状态，后者保存 Skill/设置/录制块，IndexedDB `webbridge-conversations` 保存 records、blobs、chats。代码包含配额告警、旧大输出/图片裁剪、孤儿数据清理，以及上下文 compaction。[E11]

因此不能因看到 session storage 就推断“所有历史重启即丢失”；也不能仅因有 IndexedDB 就断言所有运行都能恢复。对 Web Assist，更合理的是沿用 Dexie 权威记录及现有上下文投影，不新建第二套会话数据库。可借鉴输出预算、恢复反馈和错误的可操作说明。

## 6. 数据流、权限和隐私：哪些结论可以说，哪些不可以

官网/FAQ 宣称所有执行本地完成、登录态和网页内容不离开设备；而商店同时申报处理 Web history、User activity、Website content。代码还包含 Kimi gateway 模型调用、录制步骤与图片构造模型消息、发往 `gator.volces.com` 的事件遥测。[S1][S5][E10][E13]

更准确的分层表述是：

| 层 | 本次可确认 |
|---|---|
| 点击、DOM、CDP | 在用户本机浏览器执行 |
| 网站登录态 | 能直接利用本机已有会话；未由此证明 Cookie 会被上传，也未做完整不外传审计 |
| 给外部 Agent 的结果 | 可以包含页面文本、截图、网络响应；该 Agent 如何处理取决于其实现 |
| Kimi 侧栏推理 | 存在远端模型请求；录制整理也会构造文字/图像模型输入 |
| 遥测 | 存在事件名、安装标识、系统、版本、登录状态等上报路径；没有证据因此推断遥测上传完整网页正文 |
| 本地存储 | 能定位存储实现；没验证所有历史、附件、草稿的删除与清理语义 |

**“本地执行”不能扩写成“完全离线”“任何页面数据绝不进入模型服务”。**这也是本项目值得吸取的产品文案经验：明确模型 Provider、将发送哪些上下文、录制何时开始/结束、停止如何生效。

其它边界：

- CDP 是更高权限的浏览器控制通道，不是“任意绕过所有 CSP、站点权限和浏览器保护”。
- manifest 的 broad connect-src 说明可连接范围，不能证明每个允许的服务都有实际请求。
- 界面的“登录/支付仍确认”需要具体执行策略和测试证明，单看文案不保证全部路径一致。
- 本机 Bridge 也应校验调用者、Origin、会话范围、请求大小和能力；绑定 loopback 不应成为唯一信任依据。
- Chrome 商店允许的 debugger、隔离执行等路径有具体条件，不能从 Kimi 上架倒推任意 AI 生成脚本执行方案必然合规。[S11][S13]

## 7. 与本项目逐项对照

“没有”只用于本次检查到的具体路径，不把全文搜索无匹配视为绝对不存在。

| 能力 | Kimi 证据 | Web Assist 当前基础 | 借鉴判断 |
|---|---|---|---|
| 原生侧栏聊天 | 官方 + 侧栏代码 | 已有 `SidePanelApp` / `ChatShell` | 改流程，不重做侧栏 |
| 划词/截图/摘要 | 官方 + 内容脚本 | 已有选区工具、RegionCapture、`/summarize` | 主要是上下文与入口整合 |
| 批注、阅读积累 | 本次未确认同等完整的批注体系 | Annotation V3、ClipLibrary、站点记忆、TTS | 保留现有特色，不因竞品简洁而删减 |
| 标签页分组 | session 绑定标签组 | 已有 tabGroups API 与跨 tab 任务 | 增加可见任务范围及 owned/borrowed 语义 |
| `@标签页` | UI 和模型消息路径确认 | Composer 当前为文本/附件/固定 slash；未见同等 typed mention 流程 | 高价值可见增量 |
| DOM/AX 操作 | AX refs + CDP + DOM | DOM snapshot + CDP AX/target 能力 | 调整选择策略及结果契约 |
| 长页主动阅读 | read_page 滚动扫描及完整性提示 | `loadedDomOnly`、快照引用、cursor 已有 | 增量支持虚拟/懒加载长文档 |
| executable Skill | body + optional recipe | `StoredSkillSchema` 已是参数化实现 | 从现有 Skill 扩展生成、审阅、验证，不新建重复 registry |
| 录制成 Skill | semantic events + rrweb + 截图 + 蒸馏 | 未见对应录制工作流 | 新能力，成本较高 |
| 成功会话成 Skill | 代码与官方均确认 | Run trace、工具记录、save_skill 已有 | 最适合作为第一步 |
| 网页分析成 Skill | 内置分析流程与 save/run 工具 | page-source、网络观察、自定义工具、Skill 均有 | 补产品流程和验证关卡 |
| 本地 Agent 控制 | HTTP command + daemon + Skill | 认证 Remote Control 任务接口、Companion | 已有远程任务，不等于已有同步命令 Bridge；先做适配验证 |
| 后台恢复 | 连接 reconcile、存储与中断状态 | 持久任务、lease、checkpoint、uncertain | 保留本项目基础，借鉴诊断 UI |
| Provider | 默认 Kimi；包内存在其他 Provider/连接代码 | OpenAI-compatible / Anthropic / Gemini 正式配置 | 不武断称 Kimi 完全不支持自定义模型；本项目继续做好现有路径 |
| 并行子 Agent | 包内 agent 工具和子会话轨迹 | 本项目只读 sub-agent 与背景标签任务 | 优先范围/权限隔离，不照搬更广权限 |
| Drive/Server/Native | 本次未确认对等能力 | 已有 Drive、Server、Native Companion | 不是此次对标缺口 |

源码落点见 [L01–L09](#12-本项目源码索引)。

## 8. 建议路线：先用已有基础形成可复用流程

以下是独立实现建议，不代表本轮已经开发。成本为相对复杂度：S＝主要在现有模块内调整，M＝跨 UI/合同/存储与执行，L＝引入新的采集或互操作边界；不是工期承诺。

| 优先级 | 项目 | 收益 | 成本 | 推荐理由 |
|---|---|---|---|---|
| P0 | 成功会话 → Skill 草稿 → 实际验证 → 保存 | 高 | M | 复用现有轨迹和 Skill，最快形成长期积累 |
| P0 | `@标签页` + 可见上下文来源 | 高 | M | 让跨页面任务可理解、可控 |
| P0 | 可调用 Skill 的统一入口与验证状态 | 高 | M | 已有 Skill 能力，需要降低发现和使用成本 |
| P1 | 完整性可解释的长页面阅读 | 高 | M/L | 直接影响调研与摘要可靠性 |
| P1 | 外部 Agent Bridge/Skill 适配试点 | 高，取决于产品方向 | M/L | 若目标是浏览器能力平台，可升为 P0 |
| P1 | 语义步骤录制 → Skill | 高 | L | 先有验证闭环，再增加录制入口 |
| P1 | 任务标签组、借用页与清理预览 | 中高 | M | 降低跨 tab 操作对用户工作的干扰 |
| P1 | 接管、效果验证与错误恢复卡片 | 中高 | S/M | 减少盲目重试、重复提交与疑惑 |
| P2 | 网页分析生成参数化 recipe | 高但复杂 | L | 限定几个具体能力，避免无边界“整站变 API” |
| P2 | rrweb 完整回放、可分享 Skill 市场 | 未量化 | L | 成本/隐私/维护较高，应有真实需求后再做 |

### 8.1 成功会话 → Skill：最推荐先做

最小流程：用户在已完成 Run 上点“保存为技能” → 从真实工具记录提取目标、步骤、参数、来源与限制 → 用户审阅 → 在指定页面做受限试运行 → 记录验证结果 → 保存到现有 registry。

现有落点：`state-tools.ts`、`StoredSkillSchema`、`database.skills`、`Trace.tsx`、`ExtensionsView.tsx`、现有工具 journal 与执行审批。

新增设计重点：

- 保留现有 executable Skill；为多页/需判断流程设计声明式步骤或独立类型，不能把所有文字流程硬塞进 `implementation`。
- 加入 `originRunId`、适用 origin、输入 schema、敏感参数描述、前置条件、后置条件、版本/内容摘要。
- 把 `validatedAt` 绑定真实 `validationRunId`、脚本内容摘要和验证结果；修改脚本即使原验证失效。
- `manage_skills verify` 目前验证的是实现合法性，不是业务结果正确；新 UI 要区分“代码检查通过”和“页面试运行通过”。
- 参数化身份、日期、搜索词；不把授权头、Cookie、token 或用户输入的机密固化进 Skill。
- 保存完成后提供“立即调用 / 编辑 / 查看上次验证”，而不仅显示成功 toast。

验收：换一组输入完成第二次任务；每次写入都有既有授权；页面变化时明确失效；存储失败不显示已保存；敏感参数不进入可导出默认值；失败的原 Run 不被自动标为“验证成功”。

### 8.2 `@标签页`：上下文必须有明确身份

在 Composer 中选择当前任务相关页，显示可移除的来源 chip；提交时冻结 tab/document/url/title 快照，执行前重新核对文档身份。默认列当前窗口/任务页，扩展范围由用户主动选择。

建议扩展现有 draft/contract，不另建附件数据库：`source kind = tab | selection | image | file`，给 tab 来源结构化字段；文本展示只是投影。标题和 URL 始终是资料，不能提升为 system 指令。

验收：对比三页时结果能追溯来源；关闭/刷新某页会提示失效或重新绑定；切换活动页不会偷换已选引用；draft 跨界面一致；用户删除 chip 后确实不再传入后续消息。

### 8.3 长页阅读：保留现在的强引用，再加遍历能力

不要简单把 `get_page_text.complete` 从“当前快照分页完整”改成“网站全文完整”。建议分别表达：

- `paginationComplete`：本次固定快照是否已经全部返回。
- `coverage`：loaded DOM / bounded traversal / frame / PDF，以及实际遗漏范围。
- `stopReason`：到底、无限流、时间/字符预算、渲染停滞、用户取消。

主动遍历应该显式启用，限定 tab/frame/document、总耗时、滚动次数和字符量，结束恢复滚动位置；对无限流停止追逐“全文”。保持业务重复行，不能照搬全局字符串 Set 去重。

验收数据集：普通文章、内部滚动容器、虚拟列表、无限流、后台冻结页、Shadow DOM、同源/跨源 frame、PDF.js viewer。指标是缺失段落/重复行错误和错误完整性声明，不仅是“返回了非空文本”。

### 8.4 外部 Agent 接入：先决定交付的是任务还是工具

现有 Remote Control 是带 claim/accept/event/cancel 的**任务协议**；Kimi Bridge 是外部 Agent 自己规划、扩展执行的**工具调用协议**。两者各有价值，不应强行互相替换。

建议先做最小适配验证：

1. 为现有任务接口提供自有 Skill 文档和 CLI wrapper，能提交任务、查询、取消、取得结构化结果。
2. 若确有逐步工具需求，再通过同一个 guarded ToolDispatcher 暴露少数 read/snapshot/screenshot/navigate 操作。
3. 明确 clientId、sessionId、runId、requestId、documentId；增设调用者授权和会话能力范围。
4. 二进制结果使用 artifact handle 或 Companion 受限目录文件；不能把服务器路径误当本机路径。
5. 由同一 contract 生成工具清单、说明、CLI schema 与版本检查，避免 Skill 文档漂移。
6. HTTP/CLI 成熟后再考虑 MCP adapter；MCP 是适配层，不是新的执行安全边界。

验收：外部 Agent 能完成一项受限读取任务；跨会话目标拒绝；取消生效；Worker 重启不会重复写入；截图能被宿主读到；协议版本不支持时给出确切恢复动作。

### 8.5 录制优先“可解释”，再考虑“可回放”

首版记录：导航、语义目标、动作、脱敏参数、必要前后状态，以及截图 artifact 引用。UI 明确录制范围、暂停、停止和哪些资料将用于模型整理。

利用现有 redaction、PageTarget、document registry、FileSystem、artifact 与 Skill 服务；尽量只在 arm 后挂监听，不永久采集所有站点交互。跨来源后重新校验范围，DOM 变化要保留“目标可能漂移”的状态。

验收：密码与已标记敏感输入未进入事件、截图与导出；离开范围暂停；停止后不再采集；生成失败仍可审阅原步骤；刷新/弹出新页有明确归属；新参数跑第二次成功才记为已验证。

### 8.6 任务页管理与接管体验

引入任务 tab group 的可见入口，复用已有 API；区分 `created`、`borrowed`、`reference-only`，单独配置是否激活/是否可关闭。结束时提供“保留研究资料 / 清理本任务创建页”，不能粗暴关闭用户引用页。

接管卡片展示阻塞原因、目标页与“继续 / 取消”；继续后重新 snapshot 验证。错误应说明可以重试读操作、需要重新定位，还是存在已提交但结果未知的写操作。

## 9. 哪些不建议模仿

- **不换技术栈。**本项目的 WXT/React/TypeScript/Dexie/contract 结构与目标适配，没有证据支持为对齐 Kimi 而重写。
- **不重建 Skill、会话、文件系统和远程任务存储。**新增流程应落入现有权威模块。
- **不把网络探测作为默认网页阅读路径。**先 DOM/AX，必要时按明确任务观察网络；不得把授权材料写入可分享 recipe。
- **不将任意 CDP passthrough 直接开放给外部调用者。**保留工具白名单、参数合同、目标绑定和既有审批。
- **不靠 heartbeat 代替恢复状态机。**持续连接不等于动作幂等、浏览器重启可续跑。
- **不根据录制成功就标记自动化可靠。**第三方网站变化、控件状态、输入差异需要第二次执行验证。
- **不照抄 Kimi 的全局行去重、宽连接策略或“全本地”口径。**分别评估准确性、最小权限和实际模型数据流。
- **不将本轮发现当成竞品缺陷排行榜。**代码可疑点未复现；用户数、截图美观度、体积都不能证明谁的任务成功率更高。

## 10. 建议的小规模对照验收

后续如果实施，先建立可重复的本地页面样本，再使用用户选择的真实网站验证。两者采用相同任务、上下文、权限和成功定义；模型差异、登录条件和网络情况分别记录。

| 场景 | 应测结果 |
|---|---|
| 选区解释 | 来源/周边上下文正确、首字延迟、篇幅、无需完整 Agent 工具链 |
| 三页比较 | 正确引用三页、无串页、tab 切换不改变已选上下文 |
| 长文与虚拟文档 | 段落覆盖、重复数据保留、完整性标识与事实一致 |
| 表单控件 | 输入后逐字段回读；Enter/blur/自定义下拉真正提交值 |
| 成功会话转 Skill | 第二组参数复用成功率、减少的调用轮数/模型 token |
| 人工录制 | 跨页步骤、敏感信息、暂停/恢复、失败后草稿保留 |
| Worker/连接中断 | 读取可恢复；不确定写操作不重放；明确错误归属 |
| 外部 Agent 接入 | 安装诊断、版本协商、二进制产物可读、取消与任务隔离 |
| 页面改版 | Skill 明确失效，不能静默修改后宣称旧验证仍有效 |

目前没有这些同条件对照数据，所以不报告“快多少”“省多少 token”“准确率高多少”。Kimi 在工具描述中强调少截图、批量脚本与第二次执行复用，这是设计目标；量化收益需要上述测量。

## 11. 资料来源

所有链接于本次调研读取；商店、`latest` 和仓库 main 都可能变化。代码级关键证据与固定版本信息见 [证据清单](kimi-extension-research-2026-09-28-evidence.md)。

- **S1** [官方 Chrome 商店](https://chromewebstore.google.com/detail/kimi/fldmhceldgbpfpkbgopacenieobmligc)：身份、版本、功能、用户量、隐私申报。
- **S2** [官方产品页](https://www.kimi.com/products/kimi-browser-extension)：新旧命名、安装与两种使用方式。
- **S3** [官方使用案例](https://www.kimi.com/help/kimi-webbridge/kimi-webbridge-use-cases)：三种 Skill 生成入口、录制保存过程。
- **S4** [官方发布介绍](https://www.kimi.com/resources/kimi-browser-extension)：本次页面显示更新于 2026-09-28，任务标签组、@引用、录制、会话及网页变 Skill。
- **S5** [官方工作原理](https://www.kimi.com/help/kimi-webbridge/kimi-webbridge-how-it-works)与[FAQ](https://www.kimi.com/help/kimi-webbridge/kimi-webbridge-faq)：桥接、CDP、本地执行口径、连接及扩展冲突说明。
- **S6** [Kimi Code 插件文档](https://www.kimi.com/code/docs/en/kimi-code-cli/customization/plugins.html#kimi-browser-extension)：官方商店/ZIP 链接、插件安装方式。该页面标示 WebBridge 插件 v2.0.11，与扩展 2.0.22 不同。
- **S7** [固定提交的 WebBridge Skill](https://github.com/MoonshotAI/kimi-code/blob/4fbe065442179435c43d3c3dc8d11bb408b3fd30/plugins/official/kimi-webbridge/skills/kimi-webbridge/SKILL.md)及[operations](https://github.com/MoonshotAI/kimi-code/blob/4fbe065442179435c43d3c3dc8d11bb408b3fd30/plugins/official/kimi-webbridge/skills/kimi-webbridge/references/operations.md)：协议、session、tab ownership、产物与诊断。
- **S8** [WebBridge 插件许可声明](https://github.com/MoonshotAI/kimi-code/blob/4fbe065442179435c43d3c3dc8d11bb408b3fd30/plugins/official/kimi-webbridge/kimi.plugin.json)、[仓库 LICENSE](https://github.com/MoonshotAI/kimi-code/blob/4fbe065442179435c43d3c3dc8d11bb408b3fd30/LICENSE)、[安装集成源码](https://github.com/MoonshotAI/kimi-code/blob/4fbe065442179435c43d3c3dc8d11bb408b3fd30/packages/agent-core-v2/src/app/capability/entries/kimiWebbridge.ts)。
- **S9** [旧官方扩展下载页](https://kimi.moonshot.cn/extension/download)及其直接加载的[官方前端 bundle](https://statics.moonshot.cn/kimi-chat/umi.07973ed9.js)。
- **S10** [第三方 Kimi 阅读助手商店](https://chromewebstore.google.com/detail/kimi-reader/iejcbdponpipehjlchccknbmnkonnmji)：发布者辨别及场景参考，不是官方产品证据。
- **S11** [Chrome debugger API](https://developer.chrome.com/docs/extensions/reference/api/debugger)：权限、CDP 域、frame/target 边界。
- **S12** [Chrome Service Worker 生命周期](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)：WebSocket、debugger、alarm 对生命周期的影响。
- **S13** [Chrome 远程托管代码说明](https://developer.chrome.com/docs/extensions/develop/migrate/remote-hosted-code)：商店与 MV3 的代码执行约束。
- **S14** [官方 bootstrap 脚本](https://cdn.kimi.com/webbridge/install.sh)：本次仅下载阅读，未执行。
- **S15** [官方产品介绍与安装指引](https://www.kimi.com/help/kimi-webbridge/kimi-webbridge-introduction)：两种入口与 Chrome/Edge 对应 ID。

## 12. 本项目源码索引

以下均为调研时实际阅读的当前工作树文件；行号可能随既有并行修改变化。

- **L01 基础与权限**：[README](../README.md)、[架构](architecture.md)、[wxt.config.ts](../apps/extension/wxt.config.ts)、[主页面入口](../apps/extension/entrypoints/content.content/index.ts)、[全 frame 入口](../apps/extension/entrypoints/frame.content.ts)。
- **L02 阅读/选区**：[selection-toolbar.tsx](../apps/extension/src/features/research/selection-toolbar.tsx)、[completion.ts](../apps/extension/src/features/research/completion.ts)、[hold-to-explain.ts](../apps/extension/src/features/research/hold-to-explain.ts)、[PageAgentApp.tsx](../apps/extension/src/app/PageAgentApp.tsx)、[RegionCapture.tsx](../apps/extension/src/features/capture/RegionCapture.tsx)。
- **L03 正文合同**：[page-content.ts](../packages/contracts/src/page-content.ts)、[正文实现](../apps/extension/src/content/page-content.ts)、[page-tools.ts](../apps/extension/src/features/agent/page-tools.ts)。
- **L04 感知与 CDP**：[dom-snapshot.ts](../apps/extension/src/content/dom-snapshot.ts)、[CDP controller](../apps/extension/src/features/page-control/cdp/controller.ts)、[浏览器控制](../apps/extension/src/features/browser-control/controller.ts)。
- **L05 工具/Skill**：[tools contracts](../packages/contracts/src/tools.ts)、[state-tools.ts](../apps/extension/src/features/agent/state-tools.ts)、[sub-agent.ts](../apps/extension/src/features/agent/sub-agent.ts)。
- **L06 输入与侧栏**：[Composer.tsx](../apps/extension/src/features/chat/Composer.tsx)、[slash-commands.ts](../apps/extension/src/features/chat/slash-commands.ts)、[AttachmentTray.tsx](../apps/extension/src/features/chat/AttachmentTray.tsx)、[draft-controller.ts](../apps/extension/src/features/chat/draft-controller.ts)、[side-panel-intent.ts](../apps/extension/src/platform/side-panel-intent.ts)。
- **L07 后台任务/恢复**：[background.ts](../apps/extension/entrypoints/background.ts)、[background-tab-task.ts](../apps/extension/src/features/runtime/background-tab-task.ts)、[架构恢复章节](architecture.md)。
- **L08 Remote Control**：[client.ts](../apps/extension/src/features/remote-control/client.ts)、[coordinator.ts](../apps/extension/src/features/remote-control/coordinator.ts)、[Server routes](../apps/server/src/http/routes/remote-control-routes.ts)。
- **L09 扩展与产物基础**：[源码采集](../apps/extension/src/features/page-source/collector.ts)、[network-observer.ts](../apps/extension/src/content/network-observer.ts)、[backup types](../apps/extension/src/features/backup/types.ts)、[upgrade.md](../upgrade.md)。
