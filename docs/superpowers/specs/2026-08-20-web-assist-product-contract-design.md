# Web Assist 产品契约设计

日期：2026-08-20

## 1. 目标

Web Assist 是一个面向知情用户的实验性浏览器级 AI Agent。产品必须同时满足两项要求：

1. 在普通网页中提供完整、可靠、可持续使用的页面 Agent；
2. 由 Chrome 扩展后台管理任务，使运行可跨刷新、跨导航和跨标签页延续。

现有 MV3、WXT、TypeScript、Agent Supervisor、持久化运行状态和多执行器架构继续作为技术基础。产品层以 `archived/` 中保留的实现和视觉图片作为行为与界面契约，但运行代码不依赖该目录。

首个可用版本不以 Chrome Web Store 审核为限制。扩展默认申请 `<all_urls>` 并在允许的普通网页中注入页面 Agent。Chrome 内部页面和 Chrome Web Store 等浏览器禁止注入的页面不在支持范围内。

## 2. 完成定义

只有同时满足以下条件，产品才可称为可用：

- 用户按 README 指引构建并加载 `apps/extension/.output/chrome-mv3` 后，扩展管理页没有运行错误；
- 点击扩展工具栏图标可以打开或聚焦 Side Panel；
- Side Panel 默认显示完整设置界面，并能完成首次 Provider 配置；
- 页面 Agent 在未配置、已配置、运行中、等待授权、失败和完成状态下均有完整交互；
- 配置可用 Provider 后，用户可以从页面 Agent 发起真实任务并看到模型输出和工具轨迹；
- 任务可跨页面刷新、跨域导航和 Agent 新建标签页继续；
- 设置页和页面 Agent 的视觉、布局、内容密度及交互与参考图和保留实现一致；
- 旧版可见功能均已实现。不得用隐藏入口、空按钮、占位文案或仅有类型定义代替功能；
- 真实 Chrome 手工加载检查、构建扩展 E2E、视觉截图比对、聚焦回归和临时资源清理全部完成。

## 3. 产品表面与导航

### 3.1 工具栏图标

工具栏图标是 Side Panel 的唯一主入口：

- 后台在安装和启动时调用 `chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })`；
- 点击图标时，Chrome 负责打开当前窗口的 Side Panel；
- 已打开时再次点击遵循 Chrome Side Panel 的原生切换行为；
- 不提供 popup；
- 页面 Agent 内的设置按钮和“在侧边栏打开”按钮也打开同一个 Side Panel；
- 无法调用 Side Panel API 时，受信任扩展页可回退为打开 Options 页面，网页内不暴露 Chrome 内部错误。

### 3.2 Side Panel

Side Panel 默认进入“设置”，不是空任务列表。顶栏包含品牌、页面名称、版本和关闭按钮。一级导航只有：

- 设置：完整配置界面；
- 任务：浏览器级 Run、会话、等待授权、恢复和产物。

首次使用、Provider 不完整或页面 Agent 请求配置时，Side Panel 必须自动定位到设置中的“模型与 API”。存在活动任务且用户从运行状态入口打开时，可以直接定位到任务详情。

Side Panel 设置页采用单列流式布局，适配 Chrome 实际分配的约 320–600px 宽度。所有功能必须保留，不能通过窄屏隐藏关键字段。

### 3.3 Options 页面

Options 与 Side Panel 复用同一设置数据、字段组件、校验和保存逻辑。宽度足够时按参考图变为紧凑的两列或多列布局；这不是另一套界面，也不得出现不同配置能力。

### 3.4 页面 Agent

页面 Agent 在顶层普通网页中默认注入 Shadow Root，并包含：

- 右下角浮动入口；
- 可拖动、可缩放的主对话面板；
- 页面标题、运行状态、会话、工具和设置入口；
- 消息区、思考和工具轨迹、附件与产物卡片；
- 用量状态、选区上下文、输入框和发送/停止按钮；
- 选中文本后的翻译、高亮、注释和问 Agent 工具条；
- 内联翻译卡片与选区问答卡片；
- 确认、错误提示和短时通知。

页面 Agent 的逻辑状态属于扩展后台。刷新或导航只销毁当前页面 UI 和执行器，不销毁运行、会话或已提交消息。

## 4. 视觉契约

### 4.1 设置界面

设置界面必须复现参考图的设计语言：

- 主色为高饱和靛紫色，成功为柔和绿色，风险行为使用淡黄色背景；
- 页面使用浅灰背景、白色分区、浅灰边框和克制阴影；
- 品牌顶栏、配置状态概览、分区卡片、表单、开关、页签、状态胶囊和底部保存状态遵循参考图层级；
- 字体以清晰的中文无衬线系统字体为主，不延用当前米色、红色、衬线标题和编辑杂志风格；
- 窄屏按 `web-assist-settings.jpg` 单列排列；
- 宽屏按 `web-assist-ui.png` 的密度和对齐关系排列；
- 深色模式在相同组件层级上转换颜色，不改变信息架构；
- 所有交互满足键盘聚焦、触摸目标、IME 输入和减少动态效果设置。

### 4.2 页面 Agent

页面 Agent 复现原有的靛紫色轻量工具风格：

- 面板宽高、圆角、阴影、顶栏、消息间距、输入区域和工具轨迹层级以保留实现为准；
- 默认入口是品牌图形而不是“机器人 + WA”组合；
- 空状态提供简短可执行引导，不展示营销式大标题；
- 用户消息、助手消息、思考、工具调用、系统状态、文件、HTML 预览和截图各有稳定区分；
- 错误使用中文说明、原因和下一步操作，不直接显示 `INVALID_CONFIGURATION` 等内部代码或英文异常；
- 360px 窄视口下改为底部抽屉形态，不产生横向滚动；
- 页面样式、CSP 和站点 CSS 不得污染 Shadow Root 中的 Agent UI，Agent UI 也不得污染宿主页面。

### 4.3 视觉验收

视觉验收不是“看起来相近”，而是固定视口截图对照：

- Side Panel：参考图片原始宽度附近以及 360px、480px、600px；
- Options：805px 参考宽度和 1280px 桌面宽度；
- 页面 Agent：1280×900、390×844，以及长消息、工具轨迹和错误状态；
- 对比顶栏、分区顺序、组件宽高、网格、边距、字体层级、颜色和可见内容；
- 允许浏览器字体渲染造成的细微像素差异，不允许信息架构、组件形态或大面积颜色差异。

## 5. 设置与配置模型

### 5.1 配置状态概览

顶部实时显示：

- 模型：未配置、已配置、测试中、可用或错误；
- 服务：Companion/本地服务的未配置、未连接或已连接状态；
- Google Drive：未连接、连接中、已连接或错误。

状态由真实数据和连接结果计算，不使用静态示例值。

### 5.2 模型与 API

设置字段包括：

- API Base；
- API Key；
- Provider 协议：OpenAI-compatible、Anthropic、Gemini；
- 主模型；
- 翻译模型，可留空并回退主模型；
- 视觉模型，可留空并回退主模型；
- Context 窗口；
- 最大轮次；
- 测试连接。

保存和测试是两种明确动作。API Key 只写入受信任扩展上下文的存储，不进入 content script、日志、诊断包或模型对话。未配置时不创建虚假的默认 Provider；界面显示空字段和配置引导。

### 5.3 能力开关

包括：

- DOM 编辑工具组；
- `run_js` / Enhanced Page Control；
- 用量总览；
- CDP 高级控制状态；
- Chrome `userScripts` 开关状态与开启指引。

高风险能力有清晰说明。用户已明确这是面向知情用户的强能力 Agent，因此能力默认可见且产品默认注入；高风险执行仍保留运行级可见授权和审计，不以商店审核为目标削减功能。

### 5.4 快捷键与标注

包括：

- 页面面板开关快捷键；
- 选区翻译、高亮和注释快捷键；
- 当前站点自行处理选区交互；
- mark 与 CSS Highlight 引擎；
- 高亮颜色和注释默认颜色。

快捷键解析集中实现，冲突或格式错误必须在设置页就地提示。

### 5.5 自定义扩展

使用 Prompt、工具、记忆三个页签：

- 全局 System Prompt；
- 当前站点 Prompt；
- 全局与站点工具 JSON；
- 全局与站点长期记忆；
- 工具解析结果、数量和错误定位。

动态代码只通过 `chrome.userScripts` 在明确的页面执行世界中运行。扩展页和 Service Worker 不使用 `eval` 或 `new Function`。

### 5.6 服务与备份

包括：

- Native Companion 地址/状态、连接、测试和能力列表；
- 本地加密备份、恢复与脱敏诊断；
- Google Drive 连接、测试、断开、立即备份、恢复和配置变更后自动备份。

Companion 缺失不阻止页面 Agent、模型、页面工具、浏览器 TTS 和扩展内数据功能。相关按钮显示明确的安装或授权指引。

## 6. 页面 Agent 功能

### 6.1 会话

支持：

- 新建、切换、重命名和删除会话；
- 运行中会话与完成状态提示；
- 用户消息编辑；
- 助手消息重新生成；
- 从助手消息分叉；
- 朗读助手消息；
- 刷新后恢复完整会话和滚动位置；
- 活动 Run 与会话一一绑定，后台允许多个 Run 并行。

### 6.2 运行控制

支持：

- 发送新任务；
- 运行中补充指令；
- 停止；
- 等待工具授权时批准或拒绝；
- 失败后重试；
- 跨刷新、导航和新标签恢复；
- Service Worker 恢复后从最后提交边界继续；
- 后台标签页以扩展 badge 和 Side Panel 状态为主要通知渠道。

### 6.3 消息与产物

消息区必须渲染：

- Markdown、代码块和链接；
- 流式正文；
- 可展开思考摘要；
- 工具名称、参数摘要、结果、耗时和错误；
- 截图、文本文件、HTML、JSON 等产物；
- 下载和安全预览；
- 用户附件及其发送状态。

大型产物与消息正文分离存储，消息只引用 Artifact ID。完整转录保留，模型上下文压缩不得改写原始会话。

### 6.4 选区与阅读

支持：

- 翻译选中文本，使用独立翻译模型或主模型；
- 高亮和注释；
- 查看、编辑、改色和删除批注；
- 对选区发起内联问答；
- 将内联问答提升为主会话；
- 刷新后通过文本引用和结构上下文恢复定位；
- 敏感输入和密码字段不得进入选区工具。

## 7. 工具能力契约

以下可见能力均须接入真实执行器和 Agent 工具循环。

### 7.1 页面读取与交互

- `page_snapshot`
- `click_element`
- `input_text`
- `press_key`
- `select_option`
- `hover_element`
- `check_element`
- `drag_element`
- `upload_files`
- `scroll`
- `get_element_text`
- `get_page_text`
- `wait`
- `navigate`
- `go_back`

快照索引必须绑定文档身份和修订号。密码值、敏感字段、Web Assist 自身 UI、隐藏或不可操作元素按工具语义过滤。

### 7.2 页面内容与研究

- `annotate`
- `manage_annotations`
- `web_search`
- `web_extract`
- `fetch_url`
- `take_screenshot`
- `network_log`
- `spawn_sub_agent`

网络日志默认脱敏认证头和凭据形态参数，并在 UI 明示捕获范围。

### 7.3 页面修改与高级执行

- `add_element`
- `remove_element`
- `set_style`
- `inject_css`
- `create_ui`
- `run_js`

结构化修改优先由 content 执行器完成。`run_js` 通过 `chrome.userScripts`，受设置、站点、运行和工具调用授权约束。

### 7.4 状态、文件与扩展

- `var_save`、`var_load`、`var_clear`；
- `global_store`；
- `cross_page`；
- `create_file`、`verify_html`、`verify_js`；
- `memorize`、`manage_memory`；
- `save_skill`、`manage_skills`；
- Companion 文件系统与系统 TTS。

每项工具声明 scope、effect、risk、executor、replay 和 permissions。对外写入、提交、删除和高风险页面代码执行必须留下可审计结果。

## 8. 浏览器级后台

### 8.1 权威状态

Agent Supervisor 是 Run、消息、工具调用、授权、目标文档和恢复状态的唯一权威写入者。Content Script、页面 UI、Side Panel 和 Options 都是可重建客户端。

### 8.2 文档生命周期

页面执行器注册 `tabId`、`frameId`、Chrome `documentId`、URL 和内部导航 epoch。Agent 操作必须携带最新目标身份；刷新或导航后旧目标立即失效。

### 8.3 Service Worker 生命周期

不得假设 MV3 Service Worker 常驻。每个模型步骤和工具步骤在执行前后写入持久状态。Worker 被回收后重建 Supervisor 索引，继续安全可重放步骤；无法判定是否已产生外部副作用的步骤进入“需要确认”，不静默重复。

### 8.4 Chrome 完全退出

Chrome 关闭时，扩展本身不能继续执行。首次可用版本在 Chrome 再次启动后恢复会话，并将未完成 Run 标记为暂停或需要确认。Native Companion 的长期后台任务是独立能力，不能伪装成扩展 Worker 常驻。

## 9. 错误处理与首次使用

### 9.1 Provider 未配置

页面 Agent 的空状态显示“配置模型后开始使用”，提供“打开设置”按钮。用户发送消息时：

- 不创建失败 Run；
- 保留输入内容；
- 打开 Side Panel 的模型设置；
- 使用中文说明缺少哪些字段。

### 9.2 Provider 请求失败

区分地址不可达、鉴权失败、模型不存在、限流、额度、格式不兼容、流中断和用户停止。错误不包含 API Key、响应头或堆栈。允许测试连接、修改配置和重试原消息。

### 9.3 页面不支持

Chrome 内部页面等不可注入页面在 Side Panel 显示明确限制。页面 Agent 不尝试绕过浏览器限制。

### 9.4 Companion 和权限

Companion、可选权限、`userScripts` 或 CDP 不可用时，只禁用依赖它的具体能力。界面显示原因、开启步骤和可继续使用的功能。

## 10. 数据与安全边界

- Provider 凭据仅存于受信任扩展存储；
- Content Script 不接收 Provider API Key；
- 页面快照和选区在进入模型前进行敏感字段过滤；
- 动态工具代码不在 Service Worker 或扩展 DOM 中求值；
- Artifact Blob 与消息元数据分离；
- 备份默认排除凭据，私密数据备份使用用户口令加密；
- 诊断导出对密钥、Authorization、Cookie、页面大文本和本地路径脱敏；
- 真实外部写入、高风险页面操作和本地文件写入保留授权与审计记录。

## 11. 实施边界

### 11.1 必须完成

- 工具栏与 Side Panel 主链路；
- 参考图一致的响应式设置界面；
- 可用的页面 Agent 主交互；
- 本规格所列设置、会话、选区、产物和工具能力；
- Provider、跨导航运行和 Worker 恢复；
- `chrome.userScripts` Enhanced Page Control；
- Native Companion 文件、TTS、备份和诊断能力；
- Google Drive 备份；
- 真实构建、浏览器 E2E、截图比对和文档。

### 11.2 不实现

- Firefox、Safari、移动浏览器；
- 绕过 Chrome 内部页面和 Web Store 注入限制；
- Chrome 完全退出后仅靠扩展继续模型循环；
- 当前代码未使用的旧存储格式读取、字段别名、双写或分支逻辑；
- popup 应用；
- Chrome Web Store 审核专项裁剪。

## 12. 实施顺序

1. 建立真实失败用例：action、Side Panel、未配置 Provider、页面 Agent 主链路；
2. 修复工具栏点击、Side Panel 路由和设置共享外壳；
3. 扩展设置契约和存储，完成响应式设置 UI；
4. 重建页面 Agent 视觉、会话和首次使用闭环；
5. 补齐旧版工具注册、执行器和 UI 轨迹；
6. 补齐选区、批注、翻译、附件、产物、记忆和自定义工具；
7. 完成 Enhanced Page Control、Companion、备份、诊断和 Google Drive；
8. 完成跨刷新、导航、新标签和 Worker 回收后的真实流程验证；
9. 进行固定视口截图对比和交互修正；
10. 更新文档，整理 `archived/` 必要参考资源，删除重复参考图和所有临时测试资源。

## 13. 验证矩阵

### 构建和静态检查

- `pnpm check`
- `pnpm typecheck`
- `pnpm test`
- `pnpm build`
- 仓库审计和 `git diff --check`

### 真实扩展流程

- 新 Profile 加载 unpacked extension；
- 点击图标打开和切换 Side Panel；
- 首次配置、保存、测试连接和刷新恢复；
- 页面 Agent 注入、开关、输入、流式回复和停止；
- 页面读取、点击、输入、滚动、截图和导航；
- 刷新、跨域、新标签、Worker 回收和 Chrome 重启恢复；
- 授权批准、拒绝和不可判定副作用；
- 选区翻译、高亮、注释、内联问答和恢复；
- 文件、HTML、截图产物预览和下载；
- `userScripts` 开启、关闭和错误引导；
- Companion 可用与缺失两种路径；
- Google Drive 连接、备份、恢复和断开；
- Provider 常见失败及无敏感信息泄露。

### 视觉和清理

- Side Panel、Options、页面 Agent 的固定视口截图检查；
- 浅色、深色、窄屏、长文本、滚动、IME 和减少动态效果；
- 关闭所有临时浏览器上下文和本地 fixture 服务；
- 删除截图、trace、临时 Profile、测试产物和重复参考文件；
- 最终工作树只包含有意的产品代码、测试、文档和必要归档资源。
