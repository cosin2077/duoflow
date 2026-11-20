# 上游对齐与完整性清单

当前基线固定上游 **7ad6548e6678b47423d71118936c59d99dd37b89：油猴 Client 0.83.0 / Server 0.23.0**；原生扩展版本已演进至 **0.89.0**。机器快照读取 Git 对象并禁用 replacement：油猴脚本 SHA-256 `da60515d176048ce2b1056a8282c175ce43dc7a8927b01473862aea21103e311`，74 个工具，79 个上游行为测试。固定基线未再附带历史 UI 参考图；旧版 Oracle 仍读取对应历史提交的参考图。

> **原生 Chrome 扩展架构演进（0.88.20–0.89.0，刻意偏离油猴形态）**：自 0.88.20/0.89.0 起，原生扩展不再复刻油猴受限形态下的页内完整聊天面板（`PageAgentApp`）、Mini HUD（`MiniHud`）、页内多轮 `InlineAgentCard` 及双表面编辑交接（`EditorHandoff`），而是收敛为 **Side Panel 唯一主界面（Agent-Centric，支持无绑定纯对话、窗口级会话持久化、侧栏摘录库、受保护密码直填与 `?mode=tab` 宽屏只读视图）+ 极简页内浮层 `PageOverlayApp`（状态浮标 FAB / 划词条 / 翻译解释卡 / 高亮批注 / 重叠候选仲裁 / 框选截图 / 操作指针）+ 单一 `Ask Web Assist` 右键菜单**。旧设置字段（`uiMode` / `miniHudOpen` / `miniAnswerExpanded`）保留向后兼容解析但不再作为主界面切换开关；详见 [upgrade.md](../upgrade.md)。

本轮将首屏模板、面板透明度、Mini HUD 位置及展开状态、未知模型上下文默认值、主 Agent 自动执行授权、输入事件隔离、空会话复用、会话标题兜底对齐到 0.83.0。首轮响应后可并行命名，工具仍运行时也能发布标题；标题提交不覆盖用户手动命名，停止后不接受迟到结果。页面内 Ctrl/Cmd 编辑组合键与粘贴不会进入宿主页监听，文件粘贴仍走附件流程；显式新建会话会复用同标签页真正为空的草稿。标注悬停关闭延迟及详情卡动效已更新。原生页面和侧栏仍共享扩展自己的会话、权限和存储机制，扩展专有能力继续遵守原有权限边界。

差分验证包括定向自动化测试，以及在隔离 Chromium 中加载扩展实测模板、透明度、Mini HUD 的保存、刷新、跨标签同步与拖动，并按真实键盘事件确认宿主页收不到面板内 Ctrl/Cmd+字符编辑快捷键。空会话复用由工作流测试覆盖可复用与草稿非空两种分支。可复验入口为 `apps/extension/e2e/alignment-0830.spec.ts`；这些验证不覆盖所有上游功能。按当前源码账本，92 个区域中Client **11 unreviewed + 5 mapped = 16个未完成**，另有38个native-upgrade-verified；Server Logo另有1个未完成，总计17。仍需逐区行为、异常恢复及必要的真实浏览器验收。账本的完整源码覆盖只表示已建立索引，并不表示所有行为已对齐。2026-11-06首批及[续批](validation/region-acceptance-continuation-20261106.md)已分别完成4区完整复核与磁力搜索区；structured-ui和builtin-tools的dev MV3 E2E均通过 `pnpm dev` 加载各自worktree的 `.output/chrome-mv3-dev`。tool-execution-boundary和server-tools的production MV3 E2E均从固定构建目录通过；tool-registry、screenshot-engine、screenshot-recognition、attachments和iframe-renderer的MV3回归及annotations的定向单测/MV3回归已完成；conversation-anchors的定向行为测试和typecheck通过，未运行E2E；selection-toolbar已完成当前dev MV3窄屏遮罩回归；mouse-activity已完成鼠标轨迹与选区滚动定位验收；annotation-toolbar已完成 hover 操作条状态与删除恢复验收；translation已完成翻译、解释取消、失败/保存恢复及dev MV3验收；inline-agent已完成Inline卡片、Mini HUD与运行恢复验收；llm-client已完成Provider流、重试、失败与取消验收；agent-subagents已完成子代理隔离、上下文投影和压缩验收；usage已完成任务计量、上下文校准、统计UI及取消/Worker恢复验收；auto-steering已完成Judge保护、续跑恢复和会话模型命令验收；reasoning-bank已完成失败蒸馏、记忆写入、Agent取消与审批拒绝收尾验收；lifecycle-hooks已覆盖页面Hook隔离、审批恢复及Apps OAuth/Drive操作。剩余16个Client区域依序继续。

以下原有清单和历史验证记录最初基于 **515c4a42649967f8593019dbb00a8869ed46a34e（Client 0.81.0 / Server 0.23.0）**，其对应的环境、截图与验证结果均保留为历史证据，不代表当前 0.83.0 全量验收。

## 功能对齐总览（实现优先）

这里回答“功能有没有、哪里仍缺实现”；下方源码账本回答“有没有完成整区验收”。**18个Client区域和1个Server区域待完整验收，不等于19个功能未实现。** 当前74个上游工具（71个直接defineTool，另3个为ask_user/render_ui/run_js）均有对应注册/配置入口，模型、页面Agent、会话、脚本、文件、备份、Apps、Server及Companion主体已实现；工具集合会按权限与组件配置裁剪。存在入口不代表所有参数和输出分支已对齐。

### 全部上游工具

| 功能组 | 工具 | 实现入口 |
| --- | --- | --- |
| 页面读取与定位 | `page_snapshot`, `get_page_text`, `get_page_html`, `get_element_text`, `resolve_text`, `get_mouse_activity`, `wait`, `wait_for` | [page-tools.ts](../apps/extension/src/features/agent/page-tools.ts) |
| 页面操作与导航 | `click_element`, `click_at`, `input_text`, `press_key`, `select_option`, `check_element`, `hover_element`, `drag_element`, `scroll`, `navigate`, `go_back`, `open_tab`, `upload_files` | [browser-runtime-tools.ts](../apps/extension/src/features/agent/browser-runtime-tools.ts), [page-tools.ts](../apps/extension/src/features/agent/page-tools.ts) |
| 页面改造与可交互UI | `add_element`, `remove_element`, `set_style`, `inject_css`, `create_ui` | [page-modification-tools.ts](../apps/extension/src/features/agent/page-modification-tools.ts) |
| 截图与图像 | `take_screenshot`, `analyze_image` | [file-tools.ts](../apps/extension/src/features/agent/file-tools.ts), [research-tools.ts](../apps/extension/src/features/agent/research-tools.ts) |
| 搜索与外部读取 | `web_search`, `web_extract`, `fetch_url`, `search_magnet` | [research-tools.ts](../apps/extension/src/features/agent/research-tools.ts) |
| 页面观测与浏览器状态 | `console_logs`, `network_log`, `storage`, `manage_cookies`, `copy_text`, `notify_user`, `download_file` | [browser-runtime-tools.ts](../apps/extension/src/features/agent/browser-runtime-tools.ts), [native-tools.ts](../apps/extension/src/features/agent/native-tools.ts), [page-tools.ts](../apps/extension/src/features/agent/page-tools.ts), [research-tools.ts](../apps/extension/src/features/agent/research-tools.ts) |
| 会话交互与维护 | `ask_user`, `render_ui`, `compact_history`, `export_conversation`, `update_agent_status`, `record_reflection`, `manage_agent_config`, `manage_agent_library` | [agent-config-tools.ts](../apps/extension/src/features/agent/agent-config-tools.ts), [agent-status-tools.ts](../apps/extension/src/features/agent/agent-status-tools.ts), [browser-runtime-tools.ts](../apps/extension/src/features/agent/browser-runtime-tools.ts), [conversation-export.ts](../apps/extension/src/features/agent/conversation-export.ts), [library-tools.ts](../apps/extension/src/features/agent/library-tools.ts), [reflection-log.ts](../apps/extension/src/features/agent/reflection-log.ts), [user-input.ts](../apps/extension/src/features/agent/user-input.ts) |
| 任务状态与记忆 | `var_save`, `var_load`, `var_clear`, `global_store`, `memo`, `cross_page`, `memorize`, `manage_memory` | [memory-tools.ts](../apps/extension/src/features/agent/memory-tools.ts), [state-tools.ts](../apps/extension/src/features/agent/state-tools.ts) |
| 技能、脚本与工具扩展 | `manage_skills`, `manage_skill_recording`, `manage_scripts`, `call_script`, `manage_tools`, `manage_system_prompt`, `run_js`, `search_tools`, `call_tool` | [extension-management-tools.ts](../apps/extension/src/features/agent/extension-management-tools.ts), [page-tools.ts](../apps/extension/src/features/agent/page-tools.ts), [script-tools.ts](../apps/extension/src/features/agent/script-tools.ts), [state-tools.ts](../apps/extension/src/features/agent/state-tools.ts), [tool-discovery.ts](../apps/extension/src/features/agent/tool-discovery.ts), [tool.ts](../apps/extension/src/features/enhanced-control/tool.ts) |
| 独立任务、模型处理与文件 | `spawn_sub_agent`, `llm_process`, `read_result`, `file_system`, `create_file`, `verify_html`, `verify_js` | [file-system-tools.ts](../apps/extension/src/features/agent/file-system-tools.ts), [file-tools.ts](../apps/extension/src/features/agent/file-tools.ts), [model-tools.ts](../apps/extension/src/features/agent/model-tools.ts), [research-tools.ts](../apps/extension/src/features/agent/research-tools.ts) |
| 注解与独立自动任务 | `manage_annotations`, `manage_page_automations`, `monitor` | [page-tools.ts](../apps/extension/src/features/agent/page-tools.ts), [research-tools.ts](../apps/extension/src/features/agent/research-tools.ts), [monitor.ts](../apps/extension/src/features/runtime/monitor.ts) |

### 产品模块与原生增强

| 模块 | 当前实现 | 明确的边界或缺口 |
| --- | --- | --- |
| Provider与模型 | OpenAI-compatible、Anthropic、Gemini，SSE、工具调用、视觉、模型覆盖、输出预算、上下文压缩与用量。 | 真实服务兼容性属于后续验收；无需额外Server即可聊天/页面操作。 |
| Main／Inline／Side Panel | 主面板、选区会话、任务入口、草稿/附件、队列、分叉、重试、搜索、模型与会话权限。 | 适配仍需按实际UI差异逐项确认；已修旧快照覆盖权限。 |
| Mini HUD 界面模式 | `uiMode` 全局设置（full/mini），底部输入条 + FAB 锚定可折叠答案区；复用 canonical 会话过滤投影，运行中切换不中断，草稿单一真值。 | 真实站点窄屏/深浅色/长答案滚动视觉待手测；v1 无附件与会话列表。 |
| Agent运行与恢复 | Worker调度、IndexedDB会话、任务周期、队列/租约、停止冻结、恢复、Auto Steering、独立TaskOutcome。 | 浏览器退出不持续执行；未知外部写入不自动重放，具体业务成功仍需可观察条件。 |
| DOM与原生输入 | document_start、Shadow DOM隔离、Frame身份、跨站OOPIF执行、CDP可信顶层输入、指针、文件控件填入。 | 子Frame部分动作仍为合成事件；Chrome保护页面受平台限制。 |
| 截图与图像 | 视口/元素/长页截图、裁剪、视觉解读、原始字节及模型图片附件。 | 通用screenshot已接入原图/高清产物、坐标元数据、当前任务多模态与无视觉降级；新任务历史不重复注入旧截图图片。原生take_screenshot独立链路保留。 |
| 生成资产与附件 | 用户文件、剪贴板/拖放、生成文件及图片预览/下载。 | 本轮补通用asset图片的本地存储、HTTP/Data URL导入和模型正文隔离；20MiB序列化/15MiB图片容量上限；HTTP图像按声明MIME或文件签名识别，页面/用户脚本/call_script图片读取保持各自connectOrigins约束，call_script标准包装也能交付；普通文本仍保持原200000限额。 |
| 页面改造 | CSS/DOM、结构化UI、可撤销变更、页面扩展、Overlay和独立页面源码工作区。 | 任意JS使用独立高级能力和浏览器userScripts，不把页面内容当执行授权。 |
| 阅读与研究 | 翻译/解释、选区Agent、锚点、注解/颜色/备注、摘录库、站点记忆、搜索/提取/深度研究。 | 研究交付核验的是声明条件与结构，不是所有内容真实性的自动证明。 |
| Skill／Script／Tool | 全局/站点资源、函数表达式校验、可调用脚本、生命周期Hook、操作录制、指南、工具发现与委派。 | 不能把资源存储成功当作指南或代码执行成功；作用域/定义变化需重新接纳；run_js已补Chrome documentId和取消/注入前租约传递；持久注册前后检查取消/租约/授权，失败仅清理本次唯一脚本id。 |
| FileSystem与共享状态 | 原件版本/fileRef、读写搜索、具体回执、跨页消息、变量、global_store/memo和授权子代理读取。 | 不同资源域有独立授权；远程业务没有通用可自动对账协议。 |
| 轨迹与导出 | 请求定义/有序引用、去重/gzip、页面观测、完整请求、ZIP与离线展开、分析/回放/独立结果关联。 | rrweb/video等研究方案属于后续增强，不当作既有上游功能缺失。 |
| Google与Drive Apps | OAuth/PKCE、账号/连接、能力作用域、13个Drive操作、分页/内容、写入日志和对账。 | 本轮修正trash/restore强制审批、审批前连接/子代理资源范围校验；prepare在审批前冻结参数/目标/期望版本/摘要，绑定Run/Call与连接epoch；审批可跨Worker恢复，执行只用原准备结果并检查租约，不重放已派发操作。Google本轮仅检查逻辑。 |
| 备份与Archive | Portable Backup v6、Archive v5、加密本地/旧Drive备份、Server/Companion归档、冲突和恢复。 | 外部真实恢复未验；协议不同，不能混称“所有备份全部加密”。 |
| Server | 0.23.0抓取、文件、远程任务、TTS、OAuth broker/VPS，38模块已迁移并保留原生安全差异。 | 远程运行需配置鉴权；Server为可选组件。 |
| Companion | Native Messaging、本地受控目录、文件/进程/TTS、归档和动态工具。 | OS/外部运行环境尚待验收，不影响浏览器内主体功能。 |
| 设置与配置 | 分类/搜索/密度/高级设置、Provider/站点覆盖、扩展编辑器、服务连接、权限、自动保存、脱敏导出。 | 配置、扩展管理和破坏性Apps操作继续强制审批，模型不能自我放权。 |
| 扩展附加能力 | tabs/tabGroups、浏览器级捕获、源码/资源检索、offscreen、原生webRequest与通知、跨站统一持久存储。 | 能力取决于浏览器权限和启用配置；增强不替代基础功能。 |

### 已实施与后续功能梳理

1. 工具统一执行入口与动态审批：已补界面/来源、只读子代理、参数预检、预检取消/超时、动态强制审批以及Drive回收/恢复分类。
2. 生成资产交付：已补通用图片asset → 本地Artifact → 会话预览/下载，模型只收到元数据，交付失败不诱导重放生成操作。
3. Apps两阶段执行：已接通prepare → 冻结目标/摘要 → 审批 → 原准备结果execute；连接epoch、调用绑定、10分钟有效期与提交租约复核，停止/拒绝/过期只清理未派发准备。精确grant签名同时覆盖参数与approvalContext。
4. 通用截图结果：已接通自定义/服务工具返回screenshot协议的图片存储、坐标元数据、当前任务多模态、无视觉降级与历史隔离。call_script包装同样支持；高清展示图与模型图可分别保存。
5. 继续按以上产品模块核对细节，发现明确功能差异即实施。实际环境和整区行为验收最后集中处理；当前不以测试区域数量驱动功能清单。

## 参数、返回值与异常分支梳理

固定0.79.6的74个上游实际合同与扩展运行时注册结果逐项比较：工具名、顶层字段、必填项和枚举全部检查；嵌套字段进一步追到实际解析器。扩展共79个入口，74个上游工具均在其中；这是结构比对范围，不等于74项完整行为验收。

| 范围 | 本轮差异与实施结果 |
| --- | --- |
| 配置合同 | changes原先additionalProperties:false却未声明任何属性，统一预检后所有set都会失败；现由同一白名单/范围生成字段合同。补autoSteerMax别名、别名冲突拒绝、多行Prompt、审批前输入校验及提交取消/租约检查。 |
| 配置作用域 | global查询只返回全局模型；生产updateSnapshot路径的site开关只写siteAgentOverrides，不污染全局agent；停止于提交准备期间不保存。 |
| 主Agent与子代理 | readOnly是运行模式，subagent是调用身份；主Agent只读模式可读快照/正文/HTML及Storage。子代理始终带source/surface身份，仅能读明确授权资源；只读写入仍拒绝。 |
| 正文分页与归档 | 游标固定页大小，续页不再重分段或改变maxChars。output收集每页的文本/错误，重复游标/覆盖不全/缺完整终态明确partial；失败页不写文件。存文件的capability按参数分类，并传递提交租约和确切操作归属。该工具的持久合同保守禁止未知结果自动重放，防止output写入被静态read合同当成安全重试。 |
| 等待与条件 | wait取消释放计时器；wait_for的clickable要求真实语义控件且未禁用，普通可见div不算可点击；页面执行器关闭时停止轮询。 |
| Cookie与通知 | Cookie缺name/value/URL先于审批校验，写入前复核只读/取消/租约；缺浏览器设置回执报告completionUnknown并禁止自动重放。通知补status=submitted，仍不宣称用户已收到。 |
| 嵌套参数描述 | manage_scripts.hook复用既有字段定义，保留update部分修改；resolve_text.queries复用实际Zod输入schema，模型可看到id/quote/slice/merge/element字段。upload_files的fileRef位于原件/文本/二进制联合分支，并未缺实现。 |
| 明确原生差异 | 8个工具的上游confirmed属于油猴运行时授权/导航保护；扩展采用精确grant和持久导航，不增加模型自行授权的布尔开关。runJsEnabled由用户Enhanced Control和Chrome userScripts授权共同管理，配置工具继续拒绝代改权限。drag支持小数偏移是扩展增强。 |

下一阶段继续细读模型处理/结果、文件、研究、脚本管理和会话交互的业务返回与失败分支；本表仅把上述具体缺口标为修正，不提升整区验收状态。

## 0.80.0—0.81.0 新增与独立使用修正

- 当前页关闭：页面设置提供明确二次确认，默认聚焦取消；等待挂起设置保存，失败可重试。状态仅存在文档内存；主/Inline/选区界面、模态审批和操作指针隐藏，Worker 任务继续。快捷键、Shell 入口和 SPA 自愈不能重开；刷新创建新文档后恢复，其他标签页不受影响。
- FAB：原生 React 组件承接 N3 图形、胶囊和动画，统一快照决定运行、等待、审批/待回复、中断、成功与失败；排除临时任务，等待回复不记作完成。64px 图标、左右吸边、44px 独立工具入口、原生键盘与焦点恢复；取消/失去捕获/其他指针不会保存或误点。布局沿用原生设置，工具入口在空目录时也保留以便配置。
- 独立性缺口：布局从内容页不可调用的特权接口改走现有文档鉴权公共设置路由，失败可见；忙碌 FAB 保持图形与可点击入口，不被通用加载样式覆盖；面板层级高于 FAB 提示，发送组内边距对齐上游。
- 站点状态：补 focus/pageshow、克隆/替换 favicon 元数据恢复及前台晚到结果拦截，保留宿主自行更新的图标。
- 脚本：目标验证、资源读取、授权初始化和注入前复核共用整体超时/取消；准备超时立即返回并撤销授权，晚到准备不进入执行。复用模型处理的取消等待函数，注入前再查租约。

本轮仅确认当前上游增量和具体缺口。74 工具 schema、Server 源码和 UI 参考 PNG 未变；行为文件增为79。源hash变化后原鼠标区域的 Oracle 状态降级，当前 Client 42 unreviewed / 11 mapped / 1 native，**53 区域待整区验收**；Server 36 source / 2 native。局部回归与一张空面板视觉对照不能替代全部双运行时行为验证。

## 0.79.9—0.79.12新增功能

| 新增合同 | 本项目实现与边界 |
| --- | --- |
| 任务操作外观 | Main/Inline任务组标注running/approval/stopping状态，运行时停止图标有轻量进度环；审批文案“等待确认”，状态按钮保持清晰。原发送、排队和独立停止规则不变；减少动态效果禁用动画。 |
| 新会话默认权限 | 最后一次明确选择在会话提交后保存为全局默认；新建、直接启动和分叉采用当前默认，原会话不变。inherit恢复跟随全局；显式权限不继承全局fullAccess，当前Run继续冻结权限。默认保存失败不回滚会话，并刷新已提交权限；旧设置表单不重置记忆值。 |
| 普通翻译与页面理解 | 普通翻译不提供搜索工具，8192 token输出预算；OpenAI-compatible明确关闭thinking，其他请求不改。正文增量经过原生端口传到卡片；页面理解保持严格JSON与只读搜索，中文省略占位译文，片段不足保守说明。 |
| 原生流与卡片 | 实际Chrome sender的扩展ID、顶层Frame、文档/Tab与同源页面校验；UUID关联，单连接只接纳一次，每文档至多3并发/12次每分钟；60秒超时、40ms节流、100000字符传输容量。断开取消；旧选区/已关闭卡片不接纳晚到预览，半成品不提供讨论入口；仅最终结果保存。多行译文/释义分节，布局避免正文网格被拉伸。 |
| 设置CSS隔离 | 已有createShadowRootUi将设置和浮层放入Shadow DOM，上游的section/div选择器无法进入；原生根进一步重置继承的text-align/text-transform/font-style，不复制油猴的全局!important补丁。真实宿主/视觉验收后置。 |

74工具合同、38个Server源码与UI参考PNG保持不变；新版源hash不继承整区验收结论。

## 0.79.8标签状态

保留站点原favicon，以右下角静态点区分运行（蓝）、审批/待回复（橙）、完成（绿）、失败（红）。运行时保留站点标题；其余状态使用需确认、需回复、完成、失败前缀。Main/Inline共同聚合，审批优先于待回复，待回复优先于运行；持久交互仅接受当前Run/任务周期且未停止的请求。并行批次保留先前失败；独立等待输入和用户停止不计成功。切回页面立即恢复，宿主动态标题、图标替换及晚到异步读取受ownership与序号保护。

原生后台图标读取限定本扩展的顶层发送文档，实际读取该文档声明的favicon；不接受调用方选择其他标签页，匿名请求限5秒/1MiB，解析失败使用内置图标。固定0.79.8不改变74工具合同与38个Server源文件。局部检查不会提升其余Client区域验收状态；真实Chrome视觉/站点CSP验收后置。

## 模型结果、文件和0.79.7交互补齐

| 范围 | 本轮实施与剩余边界 |
| --- | --- |
| llm_process输入 | 文件range声明offset/limit/startLine/endLine，混用范围、反向行号和重复item ID在请求前拒绝。页面ref读取全部授权分页，失败/缺cursor/重复cursor不把首段冒充完整输入；输入及配置准备纳入整体超时，晚到租约释放；中文预算复用主请求估算，端点/鉴权变化阻止排队请求继续使用旧配置。 |
| 结果状态 | 全部失败返回ok=false，取消与超时有明确代码；public items只返回状态/绑定/用量，不内联完整value。partial/cancelled保留已完成条目，停止后不写用户指定output；写入继承任务/调用归属与提交租约，未知调用不自动重放。 |
| read_result | 可读取失败条目；itemIds/fields与offset/页大小在cursor中保持，之前的小条目及后续大条目不会丢失或串页。fields只用于object value；cursor只带cursor。原始引用和分页引用保持owner/document/pageKey及30分钟有效期。 |
| 原生结果暂存 | 已生成结果进入独立前缀的IndexedDB缓存，单条2MiB、200条/总32MiB；已提交结果可由新Worker服务实例读取，存储失败明确resultStorageError。缓存不进入Portable Backup或Archive；恢复/清理后的内存旧副本不能绕过存储失效。请求中途强制终止的完整任务恢复仍后置验收。 |
| 文件交付 | 同名create_file按确切调用ID分别保存，原件与恢复对账使用同一确定路径；PNG/JPEG/WebP/GIF/BMP及Data URL按图片字节保存，SVG仍支持源文本。图片MIME不匹配或非法Base64拒绝；Artifact后备也传取消信号。page_text sourceRef复用完整授权分页，修正原200000字符超过页面协议上限的路径；附件/capture原件只允许当前会话的用户/工具产物。 |
| Composer 0.79.7 | Main/Inline停止与发送置于同一任务操作组。Inline有草稿时仍可独立停止，空提交不再隐式停止；保留发送/队列、Ctrl/Command Enter、附件等待和stopping禁用。共享焦点/分隔线及44px触控样式；真实视觉验收后置。 |

固定0.79.7只新增Composer分组及版本；74工具合同、38个Server源文件不变。账本按新hash更新，未提升52个待验收区域状态。

## 本轮合同与实现

| 合同 | 实现与边界 |
| --- | --- |
| 独立业务结果 | 用户声明page_text、file_sha256、file_absent、system_prompt_sha256或research_delivery；重新读取证据，pass/fail/unknown，scope=declared-conditions。Run completed与模型文案不作证据；research_delivery仅核验交付结构。 |
| 核验时效 | 包括Prompt哈希的整个证据链受20秒预算；持久evaluationId与configurationId防并发旧结果覆盖，开始即绑定确切Run；观察时间保留，结果不是未来状态保证。 |
| 写入与恢复 | FileSystem字节/版本/确切operation receipt共事务，提交时CAS和只读持久lease fence；事务内不recover租约；Worker恢复按run/call/task+输入指纹读对账，不能自动重放未知写入。 |
| 回执关联 | 工具恢复按内部调用ID关联确切回执；补投影中断assistant还需Provider调用ID和工具名一致，缺内部ID不回退全历史匹配；中断正文与reasoning仅留原始历史，不作为已执行证据。审批预检失败提交终态失败回执、不签grant、不派发，模型能够继续处理。 |
| 结果导出 | ZIP、分析、记录回放含条件/证据/时间及每任务最近20次核验历史；缺条件/缺证据任务为unknown，录制完整性与核验分开。 |
| Skill证据 | run_skill_guide记录实际加载版本、指南hash、参数名与Run；TaskOutcome关联同Run/任务/站点的回执。仅证明加载和声明条件，不证明指南所有步骤成功。 |
| 会话交互 | ask_user九类字段与render_ui纯文本Tab/按钮；无HTML/CSS/JS，Main/Inline持久组件与非密码卡片草稿、同任务至多一次接续，等待释放lease。密码先存无原值意图，再在页面本地填写，仅投影provided/filled；新任务/停止/分叉/恢复使旧组件失效。 |
| 操作指针 | 0.79.3渐变光标、边缘光晕、目标描边及双层点击波纹；悬停/焦点显示关闭、3秒撤销和保存失败恢复，缩减动态/强制颜色可用。普通输入不触发接管；仍用Shadow DOM隔离。 |
| 反思日志0.79.6 | record_reflection独立诊断日志：主Agent三模式可写、200条/1MiB、去重与事务租约、凭据脱敏及设置导出；不注入长期记忆或备份，推测不是已验证事实。 |
| 会话权限0.79.6 | Main/Inline四选项、首次消息前保存、图标与radio菜单、可信点击；新任务冻结mode/fullAccess，显式策略不继承全局完全访问，忙碌禁改与保存失败保留；事务接纳revision CAS及旧UI快照防护。 |
| 会话模型 | `/model`查询、`/model <名称>`与`/model --clear`；当前运行及Worker恢复保持启动模型，下一任务使用覆盖；fork继承覆盖；空闲上下文窗口按下一模型估算。 |
| 录制v3 | 实际HTTP输入先脱敏后生成immutable消息/tools定义和有序引用，缺省/空/null/未知字段及Gemini contents保留；按会话及storage scope去重，定义+事件+占用共事务；gzip按实际封装字节计量，瞬态写入有限重试。 |
| ZIP与最近请求 | inputs.jsonl、session.jsonl、tools/dom/mouse/network及assets；附FORMAT.md和校验hash的离线展开脚本。最新请求仍为完整HTTP body，缺引用/损坏拒绝回退旧请求。 |
| Google/Drive逻辑 | OAuth state/回调绑定与PKCE、刷新保留refresh token；修正Drive v3不支持的etag字段，从HTTP头读取ETag，分页缺段/重复cursor拒绝选择资源，超限下载取消流。既有文件拿不到HTTP ETag时拒绝覆盖/删除；授权读取/写入在同Worker队列中串行，断开和换账号后旧回执不能复活连接；本轮不登录或操作Google账号。 |
| 阅读交互 | 注解卡、锚点控件hover/focus保留与延迟关闭；结构化译文/解释拒绝对象、数组或非文字，不将类型错误转换为成功。 |
| Server 0.23.0 | 即时pull、严格请求body不接受waitMs、取消意图在确认前重复返回；activePulls指标、WA_ROOT/WA_PORT、OAuth平坦token合同；未鉴权远程监听保护保留。 |
| 网络与审批 | webRequest只读HTTP metadata与MAIN API观察独立来源；未知参数零反射。Main/SidePanel五管理域显式会话许可，每次仍预检与签精确调用grant，关闭/刷新/切换撤权。 |
| 页面自有控件 | DOM快照排除data-web-assist-owned控件，操作指针不挤占业务元素编号；核验控件占独立auto行，消息区保留弹性空间。 |

## 固定输入证据

| 对象 | 当前固定证据 |
| --- | --- |
| Client源码 | SHA256 `da60515d176048ce2b1056a8282c175ce43dc7a8927b01473862aea21103e311` |
| 实际工具合同 | 74项；SHA256 `9e303582eb45908e32c3993ac5b972344594d701cb0328e55a0218d94055f099` |
| 上游行为文件 | 79文件；SHA256 `882285ecd0ff4669984811d54919180bd2059882ce3c34a7eaef30af6eedeed6`；不是已全部双运行时验收 |
| Server源码 | 38文件；SHA256 `ec71c0c71738b53138378356c08d4717f030be508047465bad15f71e977fed25`；源码账本34source/3native/1unreviewed，不代表全部运行验收 |
| 源码账本 | 39文件、92区域、82,351行；Client14unreviewed/6mapped/34native；Server34source/3native/1unreviewed（Logo） |
| 历史Oracle | 原0.77.1网络/console/Archive比较显式固定c2c8c47；默认Oracle固定0.83.0的7ad6548，历史0.79.12单独固定b84e93b；历史通过不继承到新源码 |

机器细节见[source ledger](upstream-source-ledger.json)与[surface index](upstream-surface-index.json)。人工清单保留本地入口供复核，变动区域不继承旧完成状态；mapped仅证明源码/路径映射。全面完成必须每区包含可观察行为、失败恢复及适用视觉证据。

## 原生差异

Shadow DOM和原生document_start注入；不可变fileRef历史；研究锚点持久化与不限20条投影；会话搜索分页保留命中；浏览器权限、USER_SCRIPT、Companion及Apps独立授权。LLM正文录制仍默认由用户手动开启。范围与收益见[upgrade](../upgrade.md)。

原生扩展仍不能访问Chrome保护页面；浏览器退出不持续运行；本地fixture不证明真实OAuth、用户登录态或Linux隔离；实际OOPIF另有本轮定向证据。任意外部业务写入没有通用自动对账能力。

## Client逐区清单

| 区域 | 当前账本状态 | 本地入口 | 剩余验收 |
| --- | --- | --- | --- |
| `metadata-bootstrap` | native-upgrade-verified | [index.ts](../apps/extension/entrypoints/content.content/index.ts)、[frame.content.ts](../apps/extension/entrypoints/frame.content.ts) | 完整行为/恢复/适用视觉 |
| `constants-shared-state` | native-upgrade-verified | [messages.ts](../packages/contracts/src/messages.ts)、[providers.ts](../packages/contracts/src/providers.ts) | 完整行为/恢复/适用视觉 |
| `trajectory-recorder` | native-upgrade-verified | [recorder.ts](../apps/extension/src/features/trajectory/recorder.ts)、[provider.ts](../apps/extension/src/features/trajectory/provider.ts) | 完整行为/恢复/适用视觉 |
| `multi-session-runtime` | native-upgrade-verified | [conversation-state.ts](../apps/extension/src/features/agent/conversation-state.ts)、[runtime-recovery.ts](../apps/extension/src/features/agent/runtime-recovery.ts) | 完整行为/恢复/适用视觉 |
| `config-storage` | native-upgrade-verified | [settings.ts](../apps/extension/src/platform/storage/settings.ts)、[memory.ts](../apps/extension/src/features/research/memory.ts)、[file-system.ts](../apps/extension/src/features/agent/file-system.ts)、[extension-archive.ts](../apps/extension/src/features/backup/extension-archive.ts)、[agent-storage.ts](../apps/extension/src/features/agent/agent-storage.ts) | 逐区验收已完成；Server Agent Home 与Drive外部账号边界见[验收记录](validation/region-acceptance-20261106.md) |
| `drive-backup` | native-upgrade-verified | [auth.ts](../apps/extension/src/features/drive/auth.ts)、[client.ts](../apps/extension/src/features/drive/client.ts)、[DriveView.tsx](../apps/extension/src/features/settings/DriveView.tsx)、[drive-archive.ts](../apps/extension/src/features/backup/drive-archive.ts) | 整区行为与Drive Archive恢复已验收；Full Drive scope和真实Google账号边界见[验收记录](validation/region-acceptance-20261106.md) |
| `long-running-state-tools` | native-upgrade-verified | [conversation-state.ts](../apps/extension/src/features/agent/conversation-state.ts)、[state-tools.ts](../apps/extension/src/features/agent/state-tools.ts)、[shared-store.ts](../apps/extension/src/features/agent/shared-store.ts)、[workflow.ts](../apps/extension/src/features/agent/workflow.ts)、[repositories.ts](../apps/extension/src/platform/storage/repositories.ts)、[cross-tab-agent.ts](../apps/extension/src/features/runtime/cross-tab-agent.ts)、[annotation-v3.ts](../apps/extension/src/features/research/annotation-v3.ts) | 6700行完整行为、revision竞争、Worker重启恢复和原生差异见[验收记录](validation/region-acceptance-20261106.md) |
| `dom-snapshot` | native-upgrade-verified | [dom-snapshot.ts](../apps/extension/src/content/dom-snapshot.ts)、[executor.ts](../apps/extension/src/content/executor.ts)、[page-tools.ts](../apps/extension/src/features/agent/page-tools.ts)、[navigation.ts](../apps/extension/src/features/supervisor/navigation.ts) | 结构快照限额、脱敏、索引失效、文档就绪取消和跨源链接续跑见[验收记录](validation/region-acceptance-20261106.md) |
| `page-events` | native-upgrade-verified | [operation-pointer.ts](../apps/extension/src/content/operation-pointer.ts)、[dom-actions.ts](../apps/extension/src/content/dom-actions.ts)、[executor.ts](../apps/extension/src/content/executor.ts)、[NavigationService](../apps/extension/src/features/supervisor/navigation.ts) | 点击祖先审批CAS、事件/取消/恢复行为与生产MV3 E2E已验收；SPA软导航和指针元数据边界见[验收记录](validation/region-acceptance-20261106.md) |
| `selection-context` | native-upgrade-verified | [page-content.ts](../apps/extension/src/content/page-content.ts)、[annotation-v3.ts](../apps/extension/src/features/research/annotation-v3.ts)、[model-processing.ts](../apps/extension/src/features/agent/model-processing.ts)、[file-system.ts](../apps/extension/src/features/agent/file-system.ts) | 134个声明、行为断言与本地fixture验收已完成；JSON Schema边界与4项非阻塞P3见[验收记录](validation/region-acceptance-20261106.md) |
| `network-dom-observer` | native-upgrade-verified | [network-observer.ts](../apps/extension/src/content/network-observer.ts)、[executor.ts](../apps/extension/src/content/executor.ts)、[research-tools.ts](../apps/extension/src/features/agent/research-tools.ts)、[native-http-observer.ts](../apps/extension/src/features/page-control/native-http-observer.ts)、[network-capture.content.ts](../apps/extension/entrypoints/network-capture.content.ts) | 14个声明、网络/DOM观察、脱敏、限额、清理和Worker恢复已验收；OAuth fragment与hash路由行为已直接验证，原生边界见[验收记录](validation/region-acceptance-20261106.md) |
| `dom-edit-helpers` | native-upgrade-verified | [page-modifications.ts](../apps/extension/src/content/page-modifications.ts)、[page-modification-tools.ts](../apps/extension/src/features/agent/page-modification-tools.ts)、[memory-tools.ts](../apps/extension/src/features/agent/memory-tools.ts)、[memory.ts](../apps/extension/src/features/research/memory.ts)、[extension-management-tools.ts](../apps/extension/src/features/agent/extension-management-tools.ts)、[script-tools.ts](../apps/extension/src/features/agent/script-tools.ts) | 49个声明覆盖确认/记忆/扩展与脚本管理/HTML与CSS；跨实例追加CAS与完整行为验收已完成，非阻塞差异见[验收记录](validation/region-acceptance-20261106.md) |
| `structured-ui` | native-upgrade-verified | [page-modifications.ts](../apps/extension/src/content/page-modifications.ts)、[page-modification-tools.ts](../apps/extension/src/features/agent/page-modification-tools.ts)、[user-input.ts](../apps/extension/src/features/agent/user-input.ts)、[PageAgentApp.tsx](../apps/extension/src/app/PageAgentApp.tsx) | 59个符号完整映射；ask_agent owner-run队列、MV3导航/停止恢复与单测已验收；四项非阻塞P3及权限/密码状态边界见[验收记录](validation/region-acceptance-20261106.md) |
| `magnet-search` | native-upgrade-verified | [research-tools.ts](../apps/extension/src/features/agent/research-tools.ts) | dev目录真实扩展→真实Server HTTP/鉴权→安全网关→受控索引；固定上游差分、状态/截断/SSRF/取消/重试/恢复通过；公网索引不作SLA |
| `console-capture` | native-upgrade-verified | [console-capture.content.ts](../apps/extension/entrypoints/console-capture.content.ts)、[page-console-capture.ts](../apps/extension/src/content/page-console-capture.ts) | 完整行为/恢复/适用视觉 |
| `builtin-tools` | native-upgrade-verified | [tools.ts](../apps/extension/src/features/agent/tools.ts)、[native-tools.ts](../apps/extension/src/features/agent/native-tools.ts)、[library-tools.ts](../apps/extension/src/features/agent/library-tools.ts)、[page-tools.ts](../apps/extension/src/features/agent/page-tools.ts)、[background.ts](../apps/extension/entrypoints/background.ts) | 80个绑定和70个工具方法完整映射；Cookie强制审批、通知取消回滚、资料库取消/输出限额及dev MV3 E2E已验收；P3边界见[验收记录](validation/region-acceptance-20261106.md) |
| `verification-tools` | native-upgrade-verified | [research-verification.ts](../apps/extension/src/features/agent/research-verification.ts)、[file-tools.ts](../apps/extension/src/features/agent/file-tools.ts) | 完整行为/恢复/适用视觉 |
| `result-timeout` | native-upgrade-verified | [dispatcher.ts](../apps/extension/src/features/tools/dispatcher.ts)、[registry.ts](../apps/extension/src/features/tools/registry.ts) | 完整行为/恢复/适用视觉 |
| `tool-execution-boundary` | native-upgrade-verified | [registry.ts](../apps/extension/src/features/tools/registry.ts)、[tool-definition.ts](../apps/extension/src/features/agent/tool-definition.ts)、[dispatcher.ts](../apps/extension/src/features/tools/dispatcher.ts)、[grants.ts](../apps/extension/src/features/tools/grants.ts)、[tool-call-protection.ts](../apps/extension/src/features/tools/tool-call-protection.ts)、[ApprovalPrompt.tsx](../apps/extension/src/features/chat/ApprovalPrompt.tsx)、[tool-result.ts](../apps/extension/src/features/artifacts/tool-result.ts)、[workflow.ts](../apps/extension/src/features/agent/workflow.ts) | 69个上游绑定完整映射；研究模式白名单、一次性授权、参数恢复保护、fileRef外置预算、预算耗尽时保留已保存回执的成功状态、UNCERTAIN_SIDE_EFFECT及production MV3恢复已验收；差异见验收记录 |
| `server-tools` | native-upgrade-verified | [server-tools.ts](../apps/extension/src/features/agent/server-tools.ts)、[client.ts](../apps/extension/src/features/server/client.ts)、[coordinator.ts](../apps/extension/src/features/remote-control/coordinator.ts)、[config.ts](../apps/extension/src/features/server/config.ts) | 41个声明、稳定连接代际与规范化Shell审批地址、可选工具故障隔离、Remote Control重启恢复/取消、TTS期限与production MV3 E2E已验收；非阻塞差异见[验收记录](validation/region-acceptance-20261106.md) |
| `tool-registry` | native-upgrade-verified | [tools.ts](../apps/extension/src/features/agent/tools.ts)、[registry.ts](../apps/extension/src/features/tools/registry.ts)、[dispatcher.ts](../apps/extension/src/features/tools/dispatcher.ts)、[tool-adapter.ts](../apps/extension/src/features/apps/tool-adapter.ts)、[tool-discovery.ts](../apps/extension/src/features/agent/tool-discovery.ts)、[sub-agent.ts](../apps/extension/src/features/agent/sub-agent.ts) | 54个上游绑定完整映射；Apps审批与Run收尾、发现授权取消回滚、等待任务pending回执和状态差异见验收记录 |
| `screenshot-engine` | native-upgrade-verified | [research-tools.ts](../apps/extension/src/features/agent/research-tools.ts)、[screenshot-limits.ts](../apps/extension/src/features/agent/screenshot-limits.ts)、[screenshot-ui.ts](../apps/extension/src/features/agent/screenshot-ui.ts)、[providers.ts](../apps/extension/src/features/agent/providers.ts)、[multimodal-fallback.ts](../apps/extension/src/features/agent/multimodal-fallback.ts)、[background.ts](../apps/extension/entrypoints/background.ts) | 31个上游绑定完整映射；截图视觉失败保留Artifact，自有UI按document隐藏并恢复，限额/坐标/恢复差异见验收记录 |
| `screenshot-recognition` | native-upgrade-verified | [PageAgentApp.tsx](../apps/extension/src/app/PageAgentApp.tsx)、[source.ts](../apps/extension/src/features/capture/source.ts)、[RegionCapture.tsx](../apps/extension/src/features/capture/RegionCapture.tsx)、[screenshot-ui.ts](../apps/extension/src/features/agent/screenshot-ui.ts)、[ShortcutsView.tsx](../apps/extension/src/features/settings/ShortcutsView.tsx) | 21个上游绑定完整映射；重入、裁剪、主/Inline草稿路由、UI隐藏恢复及非阻塞截图差异见验收记录 |
| `attachments` | native-upgrade-verified | [PageAgentApp.tsx](../apps/extension/src/app/PageAgentApp.tsx)、[draft-controller.ts](../apps/extension/src/features/chat/draft-controller.ts)、[drafts.ts](../apps/extension/src/features/chat/drafts.ts)、[AttachmentTray.tsx](../apps/extension/src/features/chat/AttachmentTray.tsx)、[source.ts](../apps/extension/src/features/artifacts/source.ts)、[routes.ts](../apps/extension/src/features/artifacts/routes.ts)、[providers.ts](../apps/extension/src/features/agent/providers.ts) | 40个上游绑定完整映射；IndexedDB附件草稿、30MiB上传RPC、模型文本截断提示和production MV3大附件E2E已验收；预算及图片投影差异见验收记录 |
| `iframe-renderer` | native-upgrade-verified | [sandbox-verifier.ts](../apps/extension/src/content/sandbox-verifier.ts)、[page-command-port.ts](../apps/extension/src/platform/messaging/page-command-port.ts)、[file-tools.ts](../apps/extension/src/features/agent/file-tools.ts)、[preview.tsx](../apps/extension/src/features/artifacts/preview.tsx)、[PageAgentFab.tsx](../apps/extension/src/features/notifications/PageAgentFab.tsx)、[FileWorkspaceDialog.tsx](../apps/extension/src/features/chat/FileWorkspaceDialog.tsx) | 13个上游绑定已映射；隔离执行、CSP/消息边界、Artifact安全预览、截图拼接与取消清理均有单测和production MV3断言；P3差异见验收记录 |
| `custom-tools` | mapped | [page-tool-api.ts](../apps/extension/src/content/page-tool-api.ts)、[runtime-customization.ts](../apps/extension/src/features/agent/runtime-customization.ts)、[privileged-custom-tool-fetch.ts](../apps/extension/src/features/agent/privileged-custom-tool-fetch.ts)、[user-scripts.ts](../apps/extension/src/features/enhanced-control/user-scripts.ts) | 上游块仅3行GM传输/取消注释；page tool 的 `gmFetch/fetch.gm` allowlist、原生 `fetch.page` 与特权broker均已映射；run_js/manage_tools差异见验收记录；network-layer已映射但未整区验收 |
| `network-layer` | mapped | [shared.ts](../packages/agent-core/src/providers/shared.ts)、[openai-compatible.ts](../packages/agent-core/src/providers/openai-compatible.ts)、[anthropic.ts](../packages/agent-core/src/providers/anthropic.ts)、[gemini.ts](../packages/agent-core/src/providers/gemini.ts)、[web-search.ts](../apps/extension/src/features/search/web-search.ts)、[runtime-customization.ts](../apps/extension/src/features/agent/runtime-customization.ts)、[privileged-custom-tool-fetch.ts](../apps/extension/src/features/agent/privileged-custom-tool-fetch.ts) | 40个绑定已映射；后台fetch/SSE、搜索与工具传输分流；兼容helper、重试及流式响应差异见验收记录；保留mapped状态 |
| `annotations` | native-upgrade-verified | [PageAgentApp.tsx](../apps/extension/src/app/PageAgentApp.tsx)、[text-quote.ts](../apps/extension/src/features/research/text-quote.ts)、[annotation-v3.ts](../apps/extension/src/features/research/annotation-v3.ts)、[annotation-renderer.ts](../apps/extension/src/features/research/annotation-renderer.ts)、[annotation-sync.ts](../apps/extension/src/features/research/annotation-sync.ts) | 41个上游绑定完整映射；跨块标注组、revision/取消/失败恢复、跨文档投影及dev MV3选区与组操作已验收；P3差异见验收记录 |
| `conversation-anchors` | native-upgrade-verified | [PageAgentApp.tsx](../apps/extension/src/app/PageAgentApp.tsx)、[workflow.ts](../apps/extension/src/features/agent/workflow.ts)、[annotation-renderer.ts](../apps/extension/src/features/research/annotation-renderer.ts)、[research-anchor-icons.tsx](../apps/extension/src/features/research/research-anchor-icons.tsx) | 44个上游绑定完整映射；会话删除同步清理页面锚点，重叠锚点恢复稳定，取消/恢复/图标行为有直接测试；P3与未跑E2E见验收记录 |
| `selection-toolbar` | native-upgrade-verified | [PageAgentApp.tsx](../apps/extension/src/app/PageAgentApp.tsx)、[selection-toolbar.tsx](../apps/extension/src/features/research/selection-toolbar.tsx)、[selection-bar-placement.ts](../apps/extension/src/features/research/selection-bar-placement.ts)、[selection-operation-marker.ts](../apps/extension/src/features/research/selection-operation-marker.ts) | 五键/朗读错误/marker清理有定向断言；当前dev MV3窄屏宿主遮罩下可见并点击高亮；health时效、caret定位和旧浏览器popover差异见验收记录 |
| `mouse-activity` | native-upgrade-verified | [mouse-activity.ts](../apps/extension/src/content/mouse-activity.ts)、[executor.ts](../apps/extension/src/content/executor.ts)、[PageAgentApp.tsx](../apps/extension/src/app/PageAgentApp.tsx)、[selection-toolbar.tsx](../apps/extension/src/features/research/selection-toolbar.tsx) | 鼠标轨迹限额/隐私/导航重置与选区浮条scroll重定位均有直接断言；隔离dev MV3验证滚动贴合和越界收起；首行rect定位模型差异见验收记录 |
| `annotation-toolbar` | native-upgrade-verified | [research-anchor-icons.tsx](../apps/extension/src/features/research/research-anchor-icons.tsx)、[hover-surface.ts](../apps/extension/src/features/research/hover-surface.ts)、[PageAgentApp.tsx](../apps/extension/src/app/PageAgentApp.tsx) | hover/focus延时关闭、继续后收条、删除取消/失败/成功均有断言；dev MV3验证真实标记hover与删除；滚动时继续显示并重定位、全局Escape关闭差异见验收记录 |
| `translation` | native-upgrade-verified | [PageAgentApp.tsx](../apps/extension/src/app/PageAgentApp.tsx)、[completion.ts](../apps/extension/src/features/research/completion.ts)、[translation-stream.ts](../apps/extension/src/features/research/translation-stream.ts)、[inline-agent.tsx](../apps/extension/src/features/research/inline-agent.tsx) | 翻译/释义流、Hold-to-Explain取消、锚点保存恢复及ClipLibrary投影均有直接断言；dev MV3翻译、取消、分组重试3/3；删除入口与待定UI形态差异见验收记录 |
| `inline-agent` | native-upgrade-verified | [PageAgentApp.tsx](../apps/extension/src/app/PageAgentApp.tsx)、[inline-agent.tsx](../apps/extension/src/features/research/inline-agent.tsx)、[MiniHud.tsx](../apps/extension/src/features/mini-hud/MiniHud.tsx)、[geometry.ts](../apps/extension/src/features/mini-hud/geometry.ts)、[MessageList.tsx](../apps/extension/src/features/chat/MessageList.tsx) | 62个上游绑定覆盖Inline卡片、Mini HUD、队列/Steering、停止与恢复；9个定向测试文件397/397，当前dev MV3交互16/16；异常兜底定位与Mini HUD投影优化差异见验收记录 |
| `llm-client` | native-upgrade-verified | [openai-compatible.ts](../packages/agent-core/src/providers/openai-compatible.ts)、[anthropic.ts](../packages/agent-core/src/providers/anthropic.ts)、[gemini.ts](../packages/agent-core/src/providers/gemini.ts)、[run-agent.ts](../packages/agent-core/src/agent/run-agent.ts)、[model-processing.ts](../apps/extension/src/features/agent/model-processing.ts)、[model-capabilities.ts](../apps/extension/src/features/agent/model-capabilities.ts)、[providers.ts](../apps/extension/src/features/agent/providers.ts)、[recorder.ts](../apps/extension/src/features/trajectory/recorder.ts)、[response.ts](../apps/extension/src/features/trajectory/response.ts) | 35个绑定完整映射；25个定向测试文件456/456、三个包typecheck通过；dev MV3 Provider流E2E 15/15；6项P3架构与契约差异见验收记录 |
| `agent-subagents` | native-upgrade-verified | [background.ts](../apps/extension/entrypoints/background.ts)、[sub-agent.ts](../apps/extension/src/features/agent/sub-agent.ts)、[research-tools.ts](../apps/extension/src/features/agent/research-tools.ts)、[context.ts](../packages/agent-core/src/agent/context.ts)、[workflow.ts](../apps/extension/src/features/agent/workflow.ts) | 63个绑定映射到只读子代理、页面资源租约/checkpoint、历史投影与压缩；文件引用在stat/read时授权；父取消/期限中止Provider和工具并释放页面租约，Page Agent摘要reload后仍可见；8项P3见验收记录 |
| `usage` | native-upgrade-verified | [workflow.ts](../apps/extension/src/features/agent/workflow.ts)、[usage-counters.ts](../apps/extension/src/features/agent/usage-counters.ts)、[task-usage.ts](../apps/extension/src/features/agent/task-usage.ts)、[ChatShell.tsx](../apps/extension/src/features/chat/ChatShell.tsx)、[run-agent.ts](../packages/agent-core/src/agent/run-agent.ts) | 当前任务计量、部分usage、校准、取消/Worker恢复与details焦点已验收；三项P3见验收记录 |
| `auto-steering` | native-upgrade-verified | [workflow.ts](../apps/extension/src/features/agent/workflow.ts)、[auto-steering-context.ts](../apps/extension/src/features/agent/auto-steering-context.ts)、[run-agent.ts](../packages/agent-core/src/agent/run-agent.ts)、[Composer.tsx](../apps/extension/src/features/chat/Composer.tsx)、[SidePanelChat.tsx](../apps/extension/src/features/sidepanel/SidePanelChat.tsx) | Judge重试/取消/过期上下文、任务状态暂停守卫、续跑Worker恢复和会话模型命令已验收；两项P3见验收记录 |
| `reasoning-bank` | native-upgrade-verified | [failure-reflection.ts](../apps/extension/src/features/agent/failure-reflection.ts)、[workflow.ts](../apps/extension/src/features/agent/workflow.ts)、[memory.ts](../apps/extension/src/features/research/memory.ts)、[run-agent.ts](../packages/agent-core/src/agent/run-agent.ts) | 26个绑定覆盖失败经验蒸馏、记忆持久化、Agent恢复与会话命名；拒绝标注审批后立即中止且不触发Auto Steering；P3边界见验收记录 |
| `markdown` | mapped | [SafeMarkdown.tsx](../apps/extension/src/features/chat/SafeMarkdown.tsx)、[MessageList.tsx](../apps/extension/src/features/chat/MessageList.tsx) | 完整行为/恢复/适用视觉 |
| `ui-css` | unreviewed | [tokens.css](../apps/extension/src/styles/tokens.css)、[mount-page-shell.tsx](../apps/extension/src/content/mount-page-shell.tsx) | 完整行为/恢复/适用视觉 |
| `floating-layout` | mapped | [panel-geometry.ts](../apps/extension/src/features/chat/panel-geometry.ts)、[PageAgentApp.tsx](../apps/extension/src/app/PageAgentApp.tsx) | 完整行为/恢复/适用视觉 |
| `host-accommodation` | unreviewed | [mount-page-shell.tsx](../apps/extension/src/content/mount-page-shell.tsx)、[page-content.ts](../apps/extension/src/content/page-content.ts) | 完整行为/恢复/适用视觉 |
| `conversation-list` | unreviewed | [ConversationMenu.tsx](../apps/extension/src/features/chat/ConversationMenu.tsx)、[history-display.ts](../apps/extension/src/features/chat/history-display.ts) | 完整行为/恢复/适用视觉 |
| `message-render` | unreviewed | [MessageList.tsx](../apps/extension/src/features/chat/MessageList.tsx)、[Trace.tsx](../apps/extension/src/features/chat/Trace.tsx) | 完整行为/恢复/适用视觉 |
| `stream-render` | unreviewed | [MessageList.tsx](../apps/extension/src/features/chat/MessageList.tsx)、[Trace.tsx](../apps/extension/src/features/chat/Trace.tsx) | 完整行为/恢复/适用视觉 |
| `tool-render` | unreviewed | [MessageList.tsx](../apps/extension/src/features/chat/MessageList.tsx)、[Trace.tsx](../apps/extension/src/features/chat/Trace.tsx) | 完整行为/恢复/适用视觉 |
| `attachment-tray` | unreviewed | [AttachmentTray.tsx](../apps/extension/src/features/chat/AttachmentTray.tsx)、[AttachmentDropZone.tsx](../apps/extension/src/features/chat/AttachmentDropZone.tsx) | 完整行为/恢复/适用视觉 |
| `settings-ui` | unreviewed | [SettingsShell.tsx](../apps/extension/src/features/settings/SettingsShell.tsx)、[SettingsView.tsx](../apps/extension/src/features/settings/SettingsView.tsx) | 完整行为/恢复/适用视觉 |
| `conversation-operations` | unreviewed | [Composer.tsx](../apps/extension/src/features/chat/Composer.tsx)、[MessageQueue.tsx](../apps/extension/src/features/chat/MessageQueue.tsx) | 完整行为/恢复/适用视觉 |
| `custom-tool-modal` | unreviewed | [ExtensionsView.tsx](../apps/extension/src/features/settings/ExtensionsView.tsx)、[PageExtensionsView.tsx](../apps/extension/src/features/settings/PageExtensionsView.tsx) | 完整行为/恢复/适用视觉 |
| `mount-chat` | unreviewed | [index.ts](../apps/extension/entrypoints/content.content/index.ts)、[frame.content.ts](../apps/extension/entrypoints/frame.content.ts) | 完整行为/恢复/适用视觉 |
| `lifecycle-hooks` | native-upgrade-verified | [lifecycle-hooks.ts](../apps/extension/src/features/agent/lifecycle-hooks.ts)、[lifecycle-hook-runtime.ts](../apps/extension/src/features/agent/lifecycle-hook-runtime.ts)、[lifecycle-hook-main-world.ts](../apps/extension/src/features/agent/lifecycle-hook-main-world.ts)、[script-management.ts](../apps/extension/src/features/agent/script-management.ts)、[runtime.ts](../apps/extension/src/content/runtime.ts)、[connections.ts](../apps/extension/src/features/apps/connections.ts)、[registry.ts](../apps/extension/src/features/apps/registry.ts)、[connectors.ts](../apps/extension/src/features/apps/connectors.ts)、[tool-adapter.ts](../apps/extension/src/features/apps/tool-adapter.ts)、[background.ts](../apps/extension/entrypoints/background.ts) | 109个绑定覆盖页面Hooks与Apps Runtime；reload保留run limit并仅撤销变更Hook，同事件Hooks按上游顺序串行；OAuth重定向与目标Origin受限；MAIN/USER_SCRIPT和addedRoots数据形状边界见验收记录 |
| `startup` | mapped | [index.ts](../apps/extension/entrypoints/content.content/index.ts)、[background.ts](../apps/extension/entrypoints/background.ts) | 完整行为/恢复/适用视觉 |


### WP1 侧栏目标与任务列表（2026-10）

- WA-001 / WA-016（侧栏）：空闲时跟随浏览标签并保存草稿；运行、待批准及启动时锁定目标，跨标签显示执行位置和返回入口。发送、排队和立即调整方向前确认目标，切换目标时保留待发送草稿。活动标签查询按事件顺序处理，丢弃迟到结果和旧标签更新；确认新标签期间暂不发送。油猴没有原生侧栏，此交互属于扩展新增。
- WA-004：按正在浏览的页面判断 Chrome 内部页、扩展商店和 PDF，并在侧栏发送时显示提示。
- WA-015（侧栏）：现有快捷项已直接发送，新增测试保护该行为。
- WA-058：列表逐项解析快照，坏项跳过并记录索引；任务标题优先保留手动名称，其次按目标、首条消息、已有自动标题、匹配的页面标题及未命名兜底显示。自动标题仅在首条消息缺失时沿用，以兼容现有会话标题。

#### WP1b 同标签页导航后重新确认目标（2026-10）

- 绑定标签页在会话期间导航到另一个页面（比较 origin + path，忽略 hash 与查询串）时，侧栏不再静默把目标换成新页面：发送、快捷项与运行中的排队/立即调整都会先显示确认区，列出旧页面与新页面的标题和地址，并提供「在新页面执行」「保持原目标」两个按钮；确认前不发出任何请求。
- 确认提示出现前，`targetRef` 与「任务目标」标签仍指向用户上次接受的那一页；只有选择「在新页面执行」才把目标切过去，选择「保持原目标」则目标不变，并把运行中的指令留在输入框，下一次发送会再次询问。
- hash 变化、同 URL 刷新，以及跨标签切换（原有确认流程）不触发该提示；切换目标本身（用户选标签、打开既有任务）视为对新页面的确认，会清掉提示与「已保持原目标」状态。
- 与 WP1 一致：油猴没有原生侧栏，也没有「标签页目标」概念，此行为是扩展侧栏独有；它不改变页面内面板与页面 Agent 的目标语义。
- 边界：确认期间用户再次导航或切换标签会作废待确认操作并提示重新发送；草稿在确认窗口内被修改同样作废。真实 Chrome 中「同标签页内点击站内链接」与站点 pushState 路由的标签生命周期尚需手测。

### WP8 设计系统 token 与无障碍（2026-10）

- **WA-063 对比度达标**：已在 `tokens.css` 落地 `--wa-success-ink`（#1f7a49）、`--wa-error-ink`（#b3303a）、`--wa-warning-ink-strong`（#8a5a10），并在所有 6 个 CSS 文件的文字 `color:` 声明中完成替换。单测及审计脚本断言对比度在浅色警告底与面板底上均 >= 5.0:1，深色主题不回退（>= 5.1:1）。
  - **刻意偏离与增强说明**：WA-063 初步建议曾提议将普通容器描边替换为状态色；经设计复核，常规面板/卡片边框若改用高饱和度状态色会导致刺眼的警告框视觉，因此绝大多数边框刻意保留为中性 `--wa-line` / 浅色软边，仅文字改用高对比度 `*-ink` 色。与此同时，对以下 4 处关键的高危/破坏性二次确认操作按钮，如实保留并强化为 `*-ink` 边框，作为刻意增强：`tokens.css:328`（审批取消，`border-color: var(--wa-warning-ink)`）、`tokens.css:2197`（危险确认，`border-color: var(--wa-error-ink)`）、`tokens.css:2456`（会话清理确认，`border-color: var(--wa-error-ink)`）、`tokens.css:3058`（标注丢弃确认，`border-color: var(--wa-error-ink)`），确保危险操作控件具有足够且清晰的警示边缘对比度。
- **WA-064 样式值离散与越界 z-index**：
  - 修复 `tokens.css` L2481 越界 `2147483648`，改用 `--wa-z-max: 2147483647`；`research-anchor-icons.tsx` 内联 z-index 改用 `RESEARCH_ANCHOR_LAYER_Z_INDEX` 常量。
  - 建立字号、圆角、阴影、层级、动效 token 并完成 6 个 CSS 文件的机械与近值收敛。
  - 新增 `scripts/check-style-tokens.mjs` 及 `scripts/check-style-tokens.test.mjs`，纳入 `test:scripts` 门禁：硬编码 font-size 降为 3 种（<= 8）、圆角降为 5 种（<= 8）、z-index 降为 3 种（<= 6）、阴影降为 5 种（<= 5），间距 token 使用率达到 68.4%（>= 50%）。
  - **门禁拦截非法拼接**：新增 `\d\.var\(` 语法门禁，防止脚本替换产生诸如 `0.var(--wa-lg)` 或 `15.var(--wa-sm)` 这类导致整条 CSS 声明失效的缺陷。
- **WA-066 基础无障碍兜底**：统一 `:focus-visible` 为 `--wa-focus-ring: 2px solid var(--wa-accent)`（搭配 `--wa-focus-ring-shadow: 0 0 0 2px var(--wa-accent)`），补齐全局 `prefers-reduced-motion` 动效时长归零兜底；其余 13 个按钮 aria-label 与 `role="dialog"` 留待阶段 3（WP8-B）执行。

#### 近值映射收敛明细

1. **间距收敛（Spacing）**：
   - `6px` → `8px` (`var(--wa-sm)`)
   - `10px` → `12px` (`var(--wa-md)`)
   - `0.65rem` (~10.4px) → `12px` (`var(--wa-md)`)
   - `0.35rem` (~5.6px) → `8px` (`var(--wa-sm)`)
   - `20px` → `16px` (`var(--wa-lg)`): 重点标注于以下 4 处并已通过视觉比对：
     - `tokens.css:146` (`.wa-header` 头部内边距)
     - `tokens.css:4519` (`.wa-diff` 差异对比头部)
     - `tokens.css:5262` (`.wa-modal-footer` 弹窗底部操作区)
     - `lifecycle-hook-approval.css:26` (`.wa-hook-dialog` 审批弹窗外边距)
2. **圆角收敛（Radius）**：
   - `5px` → `4px` (`var(--wa-radius-xs)`)
   - `7px` → `6px` (`var(--wa-radius-sm)`)
   - `9px` / `10px` → `8px` (`var(--wa-radius-md)`)
   - `14px` → `12px` (`var(--wa-radius-lg)`)
   - `16px` → `12px` (`var(--wa-radius-lg)`)
   - `18px` (Launcher `.af-pill`, `.af-btn`) → `var(--wa-radius-pill)` (999px)：严格保全 36px 胶囊弧度（18px 真实半圆半径），杜绝退化为 12px 方角。
   - `28px` → `var(--wa-radius-pill)` (999px)
3. **字号近值收敛（Font-Size ±1.1px）**：
   - `11px` / `11.5px` / `0.68rem` → `var(--wa-font-2xs)` (11px)
   - `12px` / `12.5px` / `0.75rem` → `var(--wa-font-xs)` (12px)
   - `13px` / `13.5px` / `0.8125rem` → `var(--wa-font-sm)` (13px)
   - `14px` / `14.5px` / `0.875rem` → `var(--wa-font-md)` (14px)
   - `15px` / `16px` / `1rem` → `var(--wa-font-lg)` (16px)
4. **阴影合并（Box-Shadow）**：
   - Launcher `.af-pill`: 原两层阴影（`0 4px 16px rgba(15,23,42,0.14)` 与 `0 0 0 1px rgba(15,23,42,0.06)`）合并为 `var(--wa-shadow-md)`。
   - Launcher `.af-btn:focus-visible`: 原双层焦点环（`0 0 0 3px #fff, 0 0 0 5px #3b82f6`）统一收敛至 `outline: var(--wa-focus-ring); outline-offset: 2px; box-shadow: var(--wa-focus-ring-shadow);`，确保圆角控件键盘焦点清晰可见且合法。
   - 误匹配纠正：`tokens.css:3837` `.wa-capture-stage` 保持 `0 0 0 1px rgb(255 255 255 / 0.5)` 白色 1px 舞台描边环。
5. **层级收敛与次序依赖验证（Z-Index）**：
   - 原 `z-index: 30` 与 `40` 均收敛至 `--wa-z-overlay: 20`；原 `1000` 收敛至 `--wa-z-max`。
   - 经审查，所涉及组件处于各自独立的层叠上下文（抽屉模态、Toast、全局遮罩），无同级竞争或次序依赖。
6. **视觉验证证据**：
   - 参见 [docs/reviews/wp8-visuals/README.md](reviews/wp8-visuals/README.md)，包含维基百科、Hacker News、设置页浅/深色与焦点环等 6 份独立截屏及唯一 MD5 校验和。

### WP5 模型输出质量与选区（2026-10）

本包只推进了下列区域的部分行为，当时没有整体升级账本。此后 `selection-toolbar` 与 `translation` 均已于 2026-11-08 按固定上游块验收为 `native-upgrade-verified`。表中的“仍未验收”保留该历史工作包的范围边界。

| 区域 | 本包已验证 | 仍未验收 |
| --- | --- | --- |
| `selection-toolbar` | 中文/外语的按钮与结果标题标注（单测 + PageAgentApp 集成用例）；工具条按钮可见文字即无障碍名；此前的Popover top layer和几何单测；本轮另以 `pnpm dev` 的MV3 E2E覆盖窄屏宿主高层遮罩下点击、边距与高亮持久化 | 在 tailscale.com 真实 Ketch 横幅上的手测；跨行/超大选区；Safari 与旧版 Chrome 的 popover 回退 |
| `translation` | 中文选区结果为「释义（已是中文）」标题，外语保持「释义」；模型把 kind 判成 explanation 时中文标题仍统一 | 目标语言设置与「译成英文」属产品决策（WORKPLAN §3），本包未做；真实模型的翻译/释义输出质量未验 |
| `reflection-log` (`record_reflection`) | 反思日志写入3s预算、超时返回`saved:false`并提示不重试；租约复核与写入分阶段计时 | 「记录反思118.7s」的原始根因未复现（本地IndexedDB无法重现该耗时）；真实站点长任务的时间线仍需实测。此记录不属于自动失败经验蒸馏 `reasoning-bank` |
| 系统提示与工具描述 | **本包无改动**：`copy_text` 的描述与失败返回、系统提示均已还原为油猴基线形式（见下方撤回说明） | 输出规则段与 `copy_text` 使用限制因与基线不一致已撤回，是否重新引入留待产品决定；真实模型对字数/格式约束的遵从度未验 |

补充（2026-10 收束）：`copy_text` 描述收窄与其 `internalFailure`/`hint` 失败字段、系统提示的「输出规则」段，均因偏离 `tampermonkey.web-assist.js` 基线而撤回，相关测试一并删除。这两项回到基线后不再属于本包交付范围，记录见 [upgrade](../upgrade.md) 同小节。

与基线不同的行为已记录在 [upgrade](../upgrade.md) 的「WP5 模型输出质量与选区」小节。

## WP2 运行生命周期（2026-10）

| 区域 | 状态 | 本轮证据与边界 |
| --- | --- | --- |
| `stream-render` | unreviewed → **部分实现已验证** | 状态文案按 reasoning/text/tool-call 实际切换；成功终态显示「已完成 · 用时 Ns」；流式思考默认折叠。由 `workflow.test.ts`（活动序列）与 `ChatShell.test.tsx`（折叠/终态文案）覆盖；整区行为与真实站点视觉仍未验收，区域状态不提升。 |
| `conversation-operations` | unreviewed → **部分实现已验证** | 运行中「任务运行中」改为状态文本 + 独立停止图标；空输入发送置灰；停止确认可用 Esc 取消。测试覆盖于 `ChatShell.test.tsx`；上游对齐与触屏热区仍待验收。 |
| `llm-client` | unreviewed（分类新增） | `normalizeProviderError` 新增 `failureKind: dns/network`，传输层失败最多再重试 1 次；HTTP 500 仍为 6 次退避。`errors.test.ts`、`run-agent.test.ts` 覆盖；真实网关与站点网络仍未验。 |

草稿交接（`use-editor-handoff`）的恢复路径已由 `use-editor-handoff.test.ts` 与 `ChatShell.test.tsx` 覆盖，但其在 `PageAgentApp.tsx`/`SidePanelChat.tsx` 的接线分属 WP6/WP1，本轮未改，故不提升对应区域状态。

### WP3 扩展错误页与调试器（2026-10）

本节追加更新本包相关验收边界，前文历史验收状态不代表此轮改动已完成真实 Chrome 验收。

| 问题 / 对应区域 | 本轮行为与证据范围 | 尚待验收 |
|---|---|---|
| WA-007 / ports、lifecycle、Companion、translation | `onPortDisconnect` 在应用回调前读取 lastError；生成的 MAIN-world 脚本嵌入同一函数；脚本测试阻止新增裸注册。经用户补充授权，chat 两处 handoff 也只迁移断连注册/移除，检查脚本无生产路径例外。 | HN / tampermonkey.net 的 bfcache 进出与扩展错误页。 |
| WA-008 / console-capture | 相较油猴默认 console 包装，扩展默认不包装，保留桥接协议，console_logs 按需通过 CDP 获取；空桥接握手不能抑制 CDP console-api 事件。单测区分默认关闭路径与显式启用的历史对齐 Oracle。 | 真实页面日志完整性与错误归属；不再承诺 document_start 全历史。 |
| WA-009 / 标签状态 | 后台仅更新标题前缀；不创建/改写 favicon，不请求图标。前台标题仍不改变。单测覆盖严格 CSP、前台、并发结果与恢复标题。 | 真实站点 CSP 与错误页清零。 |
| WA-011 / CDP | 原实现已有 5s 空闲 detach，本轮默认改为末个工具租约释放后 30s；单测覆盖复用、活动租约与 detach 竞态。 | 真实 Chrome 调试黄条消失；解释文案由 WP7 完成。 |
| WA-016 / 通知 | 从本地会话表读取标题，正文“会话名 · 域名”；空名回退且不拼接完整 URL。 | 系统通知实际显示；侧栏提示由 WP1 完成。 |

WP3 浏览器补充证据（2026-10-28）：独立 coding 账号的 Chromium 155.0.8059.12、当前本地构建、全新临时 profile、本地合成 provider，在 HN 与 tampermonkey.net 均完成 console_logs 任务；原生 console.warn 未被包装，favicon 未改，末个租约释放后确认扩展已不能发送 CDP 命令，历史返回 pageshow.persisted 均为 true。Chrome 扩展元数据返回 runtimeErrors=0、manifestErrors=0、errorCollection.isEnabled=true，但 isActive=false，因此错误页清零仍列为人工验收项；headless 也不证明原生黄条或系统通知实际显示。两站历史返回截图及 JSON 位于 /tmp/wp3-browser-output/；tampermonkey 完成时的一张截图超时，历史返回截图已保存。
## WP4-A 依赖安全升级（2026-10）

两个仓库（本仓库 `apps/server` 与独立服务端仓库 `web-assist-server`）同步到 fastify 5.12.6、zod 4.6.6、vite 7.3.7、vitest 4.1.12，根 `package.json` 用 `pnpm.overrides` 约束 `fast-uri@3`/`fast-uri@4`、`vite`、`source-map-js` 的传递依赖版本。`fastify-type-provider-zod@7.0.0` 未改动，仍兼容新版本。两仓库 `pnpm audit` 与 `pnpm audit --prod` 均为 0 漏洞（基线 30 漏洞 / 9 high）。

`apps/server/test/security/dependency-regressions.test.ts` 覆盖三类回归：畸形百分号编码 URL 配未注册方法时不能触发带鉴权 preHandler 的封装 not-found 兜底（修补后此类请求在鉴权生命周期前返回 400，测试接受 400/401/404 并断言兜底未被调用）；真实 loopback 服务器上保持原始请求目标，验证 `%2e%2e`、`%68ealth`、`%2f`、`%252e%252e` 等编码路径与双斜杠变体一律 401/404，正确 Bearer 下正常端点仍 200；schema 数组上限 10001 条返回 400、超过 `MAX_ARCHIVE_CHUNK_BODY_BYTES` 返回 413。

验证边界：两仓库 typecheck/test/build 通过，audit 无 high/moderate；未做真机 Chrome、真实 Provider 网络与线上服务账号验收。API Key 明文存储的实际行为与备份剔除策略见 [security](security.md)，本轮未做静态加密。

## WP6 页内面板、HUD 与视觉打磨（2026-10）

本节追加更新本包相关验收边界，前文历史验收状态不代表此轮改动已完成真实 Chrome 验收。

| 问题 / 对应区域 | 本轮行为与证据范围 | 尚待验收 |
|---|---|---|
| WA-031 / 页内面板推页与居中保护 | 默认悬浮不改 `documentElement.style` padding；仅在显式 dock 且贴边（≤24px）时推页；最小宿主保护由 280px 提升至 480px；居中面板无 padding 侵入。由 `PageAgentApp.test.tsx` 单元覆盖。 | 复杂 SPA（如 Notion/Google Docs）动态修改根布局时的互操作。 |
| WA-056 / 页面 FAB | 采用 `--wa-accent` 主题色与 16px 徽标；面板打开时隐藏 FAB 避免叠盖；在 `upgrade.md` 记录基线差异。单测覆盖渲染与显隐。 | 真实站点右下角悬浮客服组件的重叠与点击穿透。 |
| WA-014 / 状态去重 | 面板开启时不弹出重复的正在运行状态 toast，对话流为主视图，HUD 保留图标级状态。由 `PageAgentApp.test.tsx`（显式断言面板打开时不弹 toast）覆盖。 | 多轮长时间工具调用切换时的视觉节奏。 |
| WA-030, WA-051 / 宽面板与顶栏响应式 | 最大化调整为 60% 视口宽面板并靠右贴边；resize / restore 后执行 clamp；容器宽 ≤ 420px 时折叠顶栏图标进更多操作。由 `panel-geometry.test.ts`（calculateWidePanel 与 clampPanel 断言）、`PageAgentApp.test.tsx`、`tokens.test.ts`（420px 容器查询规则断言）及 `ChatShell.test.tsx` 覆盖。 | 极窄视口（< 360px）下的极端排版。 |
| WA-052, WA-061 / Mini HUD 视口锚点与避让 | 保存相对视口锚点双轨存储；展开时检测网页聚焦输入框并自动向上/向左/向右避让；文案统一为「迷你助手」。由 `geometry.test.ts`（多向避让与锚点换算单测）、`MiniHud.test.tsx` 覆盖。 | iframe 内部聚焦输入框的视口坐标计算。 |
| WA-029, WA-050 / 标题与弹层 | 提取首句前 12 字符命名会话；菜单弹层设定 `min-width: 15rem` 与 `white-space: nowrap` 消除文字竖排。由 `workflow.test.ts`（前缀过滤、标点截断与 12 字符提取单测）、样式 token 审计覆盖。 | 超长复合词/外语文本的第一句截断合理性。 |
| WA-027, WA-026, WA-045, WA-049, WA-055, WA-059, WA-065 | Markdown 关闭 email autolink；选区卡片增加复制；完成标准折叠；复制失败如实提示；草稿条 ≤ 32px 可关闭；JSON 导出图标+文字；流式卡片 CSS Grid 0fr↔1fr 180ms 高度过渡及 reduced-motion 兼容。由 `Trace.test.tsx`、`tokens.test.ts`、`ChatShell.test.tsx`、`SafeMarkdown.test.tsx` 等单测覆盖。 | 跨平台系统剪贴板限制与真机减弱动态效果体验。 |

## WP7 设置页、options、快捷键与首次使用引导（2026-10）

| 区域 | 本轮实现 | 验证边界 |
| --- | --- | --- |
| WA-053 / options 标签页 | `options/index.html` 声明 `manifest.open_in_tab`；构建产物 `options_ui.open_in_tab===true`；manifest 快照测试覆盖 meta 与 commands 建议键。 | 从 chrome://extensions 打开「扩展程序选项」进入完整标签页待真机手测。 |
| WA-012 / 快捷键 | `_execute_action`=Alt+Shift+W、`toggle-agent`=Alt+Shift+A（mac 为 Command+Shift 组合），描述中文；设置页显示当前绑定并可跳 `chrome://extensions/shortcuts`；面板快捷键默认维持 `a`，与油猴一致（曾改 `alt+a` 后经评审回滚）。 | 建议键是否被占用需真实 Chrome 验证；已自定义快捷键的存量用户不受影响。 |
| WA-062 / 打开完整设置 | 页内快速设置经 `extension.url.open` 直达 options 标签页，`openExtensionSurface` 全局行为不变。 | 真机手测待做。 |
| WA-019 / 设置 IA 与说明 | 设置页分「基础/行为/高级」三组（分组标题仅在 options 浏览态显示，搜索/侧栏按类目过滤时隐藏）；Provider 协议、API Base 补一句说明；侧栏分区间距 24px，sticky 头部沿用 `.wa-settings-discovery`。 | 视觉评审与真机视觉差分待做。 |
| WA-021 / 服务状态 | 「未连接（可选）」→「可选，不用管」，颜色维持既有 muted 中性色。 | — |
| WA-022 / API Base | 防抖保存与失焦校验统一 `isPlausibleBaseUrl`（http/https + 主机名带点/localhost/IPv6 字面量），键入中间态不落盘；单测覆盖。 | — |
| WA-039 / 关于 | 新增 AboutView 显示版本、buildId、commit（`build-info.json`，读取失败只显示版本）。 | 真机构建产物显示待手测。 |
| WA-043 / 欢迎页 | `entrypoints/welcome/**`（独立 CSS），install 时由 background 打开；内联模型配置复用 provider save/test RPC；三个示例任务复制指令并打开侧栏；解释调试黄条。 | 全新 Chrome profile 手测待做；示例任务不自动执行（待产品决定）。 |
| WA-060 / 源码空状态 | PERMISSION_DENIED 渲染中性空状态与开启按钮，不再 `role="alert"`；单测覆盖。 | — |
| WA-011 / 黄条说明 | 「浏览器控制」说明与欢迎页解释调试黄条（任务结束或空闲约 30 秒自动消失）。 | 黄条出现/消失时序由 WP3 验收覆盖。 |

## WP8-B 无障碍（2026-10）

| 区域 | 本轮实现 | 验证边界 |
| --- | --- | --- |
| WA-066 / 按钮可读名称 | AST 全量扫描 `src` 与 `entrypoints` 共 308 个 `<button>`，确认缺失数为 0；新增 `scripts/check-button-accessible-names.mjs` 门禁并接入 `pnpm test:scripts`；`ChatShell.test.tsx` 与 `MiniHud.test.tsx` 补齐图标按钮按 role+name 查询的单测。 | 覆盖全部扩展前端源码（含 entrypoints），不含外部依赖库渲染的 DOM。 |
| WA-066 / 面板 role=dialog 与 Esc | `.wa-page-panel` 补齐 `role="dialog"`、`aria-label="Web Assist 面板"`、`aria-modal="false"`；ChatShell Esc 支持内层弹层阻断、输入法组合态（`isComposing` / `keyCode === 229`）过滤、输入框失焦优先；`PageAgentApp.test.tsx` 与 `ChatShell.test.tsx` 单测覆盖。 | 纯键盘操作与无头无障碍树验证通过；外部站点全屏态下的 Esc 优先级需跨页面实测。 |
| WA-066 / 触屏消息动作 | `@media (hover: none)` 下 `.wa-message-actions` 常显；按钮热区由既有 36px（宽视口）与 44px（≤480px 窄视口）规则保障且 ≥28px；`tokens.test.ts` 覆盖样式规则断言，Playwright 模拟触屏视口完成截图与尺寸数值测量。 | 真实触控屏物理设备手感待后续回归。 |

## R3-C 侧边栏设置与任务面板重构（2026-10，TAG=R3C）

本节记录 R3-C 包（Q6/Q7）在原生侧栏的实现与验收边界：

| 问题 / 对应区域 | 本轮行为与证据范围 | 尚待验收 |
|---|---|---|
| Q6 / 设置页启用开关遮挡与状态横幅 | 启用开关提升至设置页最顶层独立状态卡片（`.wa-extension-master-card`），位于 `.wa-settings-discovery` sticky 工具条之外且不参与 flex 收缩（`flex: none`，移除 `min-height: 0`）；标题动态显示「Web Assist 已启用/已关闭」，副文案提示「关闭后不注入页面、不响应快捷键」；侧栏挂载时跳过 `scrollIntoView` 避免偏移动画盖住开关；当扩展关闭时，对话页顶部展示提示横幅「Web Assist 已关闭 · 去开启」；e2e 320/400/600 宽度开关中心命中测试 100% 落在开关本身；`SettingsView.test.tsx`、`SidePanelApp.test.tsx` 单元覆盖。 | 跨 profile 实时同步与原生多窗口禁用同步。 |
| Q7 / 任务 Tab 结构重构与双栏布局 | 1. 窄屏（< 600px）采用任务列表 ↔ 详情堆叠导航，进入详情顶部显示「‹ 全部任务」返回按钮；≥ 600px 采用响应式双栏布局（左侧列表 40%，右侧详情 60% 各自独立纵向滚动）。<br>2. 修复 sticky 偏移：移除 `.wa-side-panel .wa-surface-bar { top: 2.45rem }`，让 top 紧贴侧栏顶层（0px），`.wa-side-panel` 改为 flex column。<br>3. 详情操作按钮去污染：废弃宽泛的 `.wa-run-detail button` 后代选择器，改用显式类名（`.wa-run-actions`、`.wa-run-primary`、`.wa-run-secondary`、`.wa-run-back-button`），消除 32×32 正方形截断问题，“在对话中打开”等完整呈现。<br>4. 详情区移除 MessageList 嵌入，改为结果摘要区（展示最新模型回复前 6 行文本并支持「展开全文 / 收起」切换；无输出时展示中性空状态）；包含「在对话中打开」、「聚焦网页」、「停止」核心主操作。<br>5. 任务属性精简：移除无意义 Tab ID，替换为当前站点 host 与相对时间（如“刚刚”、“N分钟前”）；目标与模式字段采用网格自然换行与截断，URL 补充完整 tooltip。<br>6. 状态筛选：新增可点击的状态计数 Chip（「需确认」排在第一位并高亮，全部、进行中、已完成、失败），支持条件过滤与空状态提示。<br>由 `SidePanelApp.test.tsx`、`surfaces.test.tsx` 与 Playwright e2e 覆盖。 | 真实 Chrome 浏览器侧栏拖拽缩放边界下的手势响应。 |

## R3-A 侧栏 Composer（2026-10-29）

- 输入区重构为单卡片（`.wa-composer-card`），附件、textarea、工具栏同处一卡；textarea 上限 8 行后内部滚动；窄屏不再切换为两行网格。
- 运行态改为右侧胶囊：独立停止按钮 + 分隔线 + 不可点击的状态文字；「自动执行」权限图标改为 Zap。
- 移除停止后的「已停止」消息流分隔条，停止信息只留在执行轨迹与任务列表。
- 侧栏接通编辑/重新生成/分叉（`source.restart`/`source.fork`），编辑框提示将丢弃后续 N 条消息；运行中禁用并在框内展示失败原因。
- 未验证：真实 Chrome 原生侧栏中的两轮编辑端到端流程（e2e 受页内面板与侧栏共享草稿归属争用阻塞，已 `test.fixme` 标注），以及真实 Provider 下的重新生成。


## 真实体验问题修复（2026-11-01）

- R-006：Provider 保存协议显式区分保留与清除 API Key，重试保留清除意图；本站清除不影响全局凭据。凭据仍通过原有授权和存储通道管理。
- R-001：内部页等不可执行目标的草稿独立保存，不再阻断切换、新建或历史会话；分别说明草稿保存与创建任务失败，不提供无法使用的页面交接入口。
- R-002：标注变更提交后通知匹配页面与文档的顶层内容脚本重绘，删除和撤销立即同步 V3 投影；失效标签页不会反报存储失败。
- R-003：窄侧栏设置分类溢出时展示前后滚动按钮。
- R-004：审批首层说明动作、范围、风险与影响，内部枚举和原始参数放入技术信息；保留可信点击及授权校验。
- R-005：模型连接失败展示简短中文原因，脱敏诊断放入可展开详情。

以上为原生扩展的行为修正；未改动油猴脚本。验证结果与实际构建来源另见本轮修复记录，未据此宣称所有服务端、OAuth、Companion 或子框标注流程通过。


### 原生侧栏文件工作区来源补齐（2026-11-01，R-007）

真实体验追加发现：create_file 已向任务网页的会话工作区写入，但原生侧栏文件列表按扩展页面来源查询，显示为空。文件列表、用量、读取、下载、删除及清空现在统一使用授权运行快照的目标来源与会话 ID；保留跨标签校验，并为网页调用显式检查目标同源，拒绝未知或 opaque origin。此为原生扩展多界面的行为修正，未改油猴脚本。


### 模型表单异步保存草稿保护（2026-11-01，R-008）

确定性回归确认旧保存回执会覆盖随后输入的字段，首次创建配置同样受影响。同一配置现在只同步未继续编辑的字段，已保存基准可继续接收外部更新；首次默认配置创建保留草稿，真正切换配置或显式回滚则重置并取消旧定时器。定时保存使用最新配置闭包。明确清除 API Key 的意图只由对应保存成功确认，旧回执不能清掉新一轮意图，乐观更新不再被当成已落盘。此为原生扩展设置表单的修正，未改油猴脚本。


R-007 本地页面兼容补充：同标签且双方为 file URL 时沿用既有文件工作区访问；HTTP/file 交叉访问拒绝，about/data 等其它不透明来源仍拒绝。
