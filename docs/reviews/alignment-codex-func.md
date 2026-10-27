# 油猴与 Chrome 扩展功能、状态和交互对齐审查

> 审查日期：2026-10-27 UTC；类别：comparison；方式：本地源码与确定性抽取。未启动浏览器、运行产品测试、修改实现、提交或部署。

## Executive Summary

[SOURCED] “73 个工具”前提应修正为 **74 个静态工具**。对用户指定的当前油猴文件调用仓库既有 `toolContractsInDefinitions`，得到 74 个名称；与 `docs/upstream-surface-index.json` 的 74 条契约逐对象比较，新增、删除、变化均为零。油猴版本为 0.83.0，索引元数据仍为 0.81.0：工具表相同并不代表客户端版本或全部实现相同。[1][2][3]

[REASONED] 扩展已具备完整的工具分组、交互输入、审批、后台运行、恢复和配置存储结构，不能将它描述为只有 UI 外壳；也不能凭工具名称覆盖就宣布行为完全等价。本次确认 1 处内部超时冲突、2 处应说明的语义差异，并列出需产品决策或实验确认的边界。[4][6][7][9][12][15]

[SOURCED] 本文依据 22 个一手源码/测试文件建立证据记录，22 条逐字锚定摘录；其中以交互服务的现有实现作为“交互输入缺失”假设的反证。所有源码事实标 SOURCED，分析和建议标 REASONED；没有以源码检查冒充真实 GUI、生产或测试通过结果。[7]

## 对齐概览

| 维度 | 油猴 | 原生扩展 | 判断 |
|---|---|---|---|
| 静态工具 | 74 个定义，按开关和来源注册 | 模块化注册，另有原生可选工具 | 名称基线已覆盖；实际可用性还受依赖/权限影响 |
| Runtime contracts | risk / surface / outputTrust / timeout，统一 policy | capability / runtime / digest / replay / grants | 结构增强，非字段重命名即可等价 |
| ask_user / render_ui | 原会话持久组件、等待、提交后接续 | 消息内组件、事务/租约、独立后继 run | 主流程对齐，存储布局不同 |
| 流式与生命周期 | 页面实例内 fetch/GM 流与会话恢复 | 后台 Provider 流、持久 run、端口快照、恢复 | 正当架构增强；需实际中断实验 |
| 设置与存储 | GM 设置及分域数据、会话服务 | chrome.storage.local/session + IndexedDB | 不可直接复制底层格式 |
| 原生能力 | 受页面上下文和 GM API 约束 | tabs/cookies/CDP/userScripts/side panel | 应记录增强与权限前置条件 |

该表各项为下文证据的汇总判断。[1][4][5][7][9][13][17][18]

## 快照、范围与方法

[SOURCED] 扩展 HEAD：`7c578d7548e7715a18ad39f7b79e7060e12f75f6`；Server HEAD：`7ad6548e6678b47423d71118936c59d99dd37b89`。油猴 SHA-256：`da60515d176048ce2b1056a8282c175ce43dc7a8927b01473862aea21103e311`。这些是本次只读命令的观测记录；扩展已有多处未提交修改，报告针对所读工作树，不是仅对 HEAD。Server status 当时为空。并行修改环境下未宣称所有文件具有全局原子快照。

研究计划：以中文输出；5 个子问题分别为工具全集及契约、交互/审批、流式与恢复、存储配置、原生增强；复杂度 complex，最多 5 轮/20 组定向查询。实际分 3 轮完成：定义与覆盖；追踪执行与配置并搜索“未实现”假设的反证；核对超时/版本/权限差异。范围是用户指定本地代码，不以网页资料替代源码。

[SOURCED] 关键证据位置：油猴定义与注册 `:26526`、`:38390`；现有契约测试 `complete-tools.test.ts:480`、`:562`；运行时 schema `packages/contracts/src/tools.ts:20`；执行器 `dispatcher.ts:240`。既有对齐测试跳过 `confirmed`，检查顶层属性存在、枚举包含和 required 相等；它不逐项证明嵌套校验、返回值、真实副作用及超时相同。[1][3][5][6]

## 工具全集与运行时 contracts

[SOURCED] 下表是当前油猴的 74 项全集。扩展定位采用生产 `.ts/.tsx` 文件内同名字符串，优先工具注册模块；定位证明对应实现入口存在，不等于本次执行过该工具。条件依赖由注册工厂决定；油猴也有 dom/run_js、server/custom 等动态门控，因此“定义数量”与“每次暴露给模型的数量”应分开统计。[1][4]

| # | 工具 | 扩展生产入口（仓库相对路径:行） | 基线判定 |
|---|---|---|---|
| 1 | `add_element` | `apps/extension/src/features/agent/page-modification-tools.ts:110` | 定义存在；行为未逐项运行 |
| 2 | `analyze_image` | `apps/extension/src/features/agent/file-tools.ts:311` | 定义存在；行为未逐项运行 |
| 3 | `ask_user` | `apps/extension/src/features/agent/user-input.ts:363` | 定义存在；行为未逐项运行 |
| 4 | `call_script` | `apps/extension/src/features/agent/extension-management-tools.ts:30` | 定义存在；行为未逐项运行 |
| 5 | `call_tool` | `apps/extension/src/features/agent/tool-discovery.ts:159` | 定义存在；行为未逐项运行 |
| 6 | `check_element` | `apps/extension/src/features/agent/page-tools.ts:1155` | 定义存在；行为未逐项运行 |
| 7 | `click_at` | `apps/extension/src/features/agent/page-tools.ts:1032` | 定义存在；行为未逐项运行 |
| 8 | `click_element` | `apps/extension/src/features/agent/page-tools.ts:1000` | 定义存在；行为未逐项运行 |
| 9 | `compact_history` | `apps/extension/src/features/agent/browser-runtime-tools.ts:323` | 定义存在；行为未逐项运行 |
| 10 | `console_logs` | `apps/extension/src/features/agent/browser-runtime-tools.ts:458` | 定义存在；行为未逐项运行 |
| 11 | `copy_text` | `apps/extension/src/features/agent/native-tools.ts:301` | 定义存在；行为未逐项运行 |
| 12 | `create_file` | `apps/extension/src/features/agent/file-tools.ts:67` | 定义存在；行为未逐项运行 |
| 13 | `create_ui` | `apps/extension/src/features/agent/page-modification-tools.ts:215` | 定义存在；行为未逐项运行 |
| 14 | `cross_page` | `apps/extension/src/features/agent/state-tools.ts:1402` | 定义存在；行为未逐项运行 |
| 15 | `download_file` | `apps/extension/src/features/agent/browser-runtime-tools.ts:361` | 定义存在；行为未逐项运行 |
| 16 | `drag_element` | `apps/extension/src/features/agent/page-tools.ts:1177` | 定义存在；行为未逐项运行 |
| 17 | `export_conversation` | `apps/extension/src/features/agent/conversation-export.ts:355` | 定义存在；行为未逐项运行 |
| 18 | `fetch_url` | `apps/extension/src/features/agent/research-tools.ts:930` | 定义存在；行为未逐项运行 |
| 19 | `file_system` | `apps/extension/src/features/agent/file-system-tools.ts:410` | 定义存在；行为未逐项运行 |
| 20 | `get_element_text` | `apps/extension/src/features/agent/page-tools.ts:1381` | 定义存在；行为未逐项运行 |
| 21 | `get_mouse_activity` | `apps/extension/src/features/agent/page-tools.ts:1649` | 定义存在；行为未逐项运行 |
| 22 | `get_page_html` | `apps/extension/src/features/agent/page-tools.ts:1623` | 定义存在；行为未逐项运行 |
| 23 | `get_page_text` | `apps/extension/src/features/agent/page-tools.ts:1412` | 定义存在；行为未逐项运行 |
| 24 | `global_store` | `apps/extension/src/features/agent/state-tools.ts:1341` | 定义存在；行为未逐项运行 |
| 25 | `go_back` | `apps/extension/src/features/agent/page-tools.ts:1743` | 定义存在；行为未逐项运行 |
| 26 | `hover_element` | `apps/extension/src/features/agent/page-tools.ts:1149` | 定义存在；行为未逐项运行 |
| 27 | `inject_css` | `apps/extension/src/features/agent/page-modification-tools.ts:195` | 定义存在；行为未逐项运行 |
| 28 | `input_text` | `apps/extension/src/features/agent/page-tools.ts:1080` | 定义存在；行为未逐项运行 |
| 29 | `llm_process` | `apps/extension/src/features/agent/model-tools.ts:47` | 定义存在；行为未逐项运行 |
| 30 | `manage_agent_config` | `apps/extension/src/features/agent/agent-config-tools.ts:567` | 定义存在；行为未逐项运行 |
| 31 | `manage_agent_library` | `apps/extension/src/features/agent/library-tools.ts:310` | 定义存在；行为未逐项运行 |
| 32 | `manage_annotations` | `apps/extension/src/features/agent/research-tools.ts:475` | 定义存在；行为未逐项运行 |
| 33 | `manage_cookies` | `apps/extension/src/features/agent/native-tools.ts:85` | 定义存在；行为未逐项运行 |
| 34 | `manage_memory` | `apps/extension/src/features/agent/memory-tools.ts:216` | 定义存在；行为未逐项运行 |
| 35 | `manage_page_automations` | `apps/extension/src/features/agent/page-tools.ts:912` | 定义存在；行为未逐项运行 |
| 36 | `manage_scripts` | `apps/extension/src/features/agent/script-tools.ts:71` | 定义存在；行为未逐项运行 |
| 37 | `manage_skill_recording` | `apps/extension/src/features/agent/page-tools.ts:483` | 定义存在；行为未逐项运行 |
| 38 | `manage_skills` | `apps/extension/src/features/agent/state-tools.ts:1462` | 定义存在；行为未逐项运行 |
| 39 | `manage_system_prompt` | `apps/extension/src/features/agent/extension-management-tools.ts:582` | 定义存在；行为未逐项运行 |
| 40 | `manage_tools` | `apps/extension/src/features/agent/extension-management-tools.ts:353` | 定义存在；行为未逐项运行 |
| 41 | `memo` | `apps/extension/src/features/agent/state-tools.ts:1374` | 定义存在；行为未逐项运行 |
| 42 | `memorize` | `apps/extension/src/features/agent/memory-tools.ts:165` | 定义存在；行为未逐项运行 |
| 43 | `monitor` | `apps/extension/src/features/runtime/monitor.ts:354` | 定义存在；行为未逐项运行 |
| 44 | `navigate` | `apps/extension/src/features/agent/page-tools.ts:1730` | 定义存在；行为未逐项运行 |
| 45 | `network_log` | `apps/extension/src/features/agent/research-tools.ts:1256` | 定义存在；行为未逐项运行 |
| 46 | `notify_user` | `apps/extension/src/features/agent/native-tools.ts:242` | 定义存在；行为未逐项运行 |
| 47 | `open_tab` | `apps/extension/src/features/agent/browser-runtime-tools.ts:281` | 定义存在；行为未逐项运行 |
| 48 | `page_snapshot` | `apps/extension/src/features/agent/page-tools.ts:365` | 定义存在；行为未逐项运行 |
| 49 | `press_key` | `apps/extension/src/features/agent/page-tools.ts:1098` | 定义存在；行为未逐项运行 |
| 50 | `read_result` | `apps/extension/src/features/agent/model-tools.ts:170` | 定义存在；行为未逐项运行 |
| 51 | `record_reflection` | `apps/extension/src/features/agent/reflection-log.ts:199` | 定义存在；行为未逐项运行 |
| 52 | `remove_element` | `apps/extension/src/features/agent/page-modification-tools.ts:139` | 定义存在；行为未逐项运行 |
| 53 | `render_ui` | `apps/extension/src/features/agent/user-input.ts:368` | 定义存在；行为未逐项运行 |
| 54 | `resolve_text` | `apps/extension/src/features/agent/page-tools.ts:365` | 定义存在；行为未逐项运行 |
| 55 | `run_js` | `apps/extension/src/features/agent/tools.ts:239` | 定义存在；行为未逐项运行 |
| 56 | `scroll` | `apps/extension/src/features/agent/page-tools.ts:1367` | 定义存在；行为未逐项运行 |
| 57 | `search_magnet` | `apps/extension/src/features/agent/research-tools.ts:964` | 定义存在；行为未逐项运行 |
| 58 | `search_tools` | `apps/extension/src/features/agent/tool-discovery.ts:140` | 定义存在；行为未逐项运行 |
| 59 | `select_option` | `apps/extension/src/features/agent/page-tools.ts:1128` | 定义存在；行为未逐项运行 |
| 60 | `set_style` | `apps/extension/src/features/agent/page-modification-tools.ts:164` | 定义存在；行为未逐项运行 |
| 61 | `spawn_sub_agent` | `apps/extension/src/features/agent/research-tools.ts:1295` | 定义存在；行为未逐项运行 |
| 62 | `storage` | `apps/extension/src/features/agent/page-tools.ts:1699` | 定义存在；行为未逐项运行 |
| 63 | `take_screenshot` | `apps/extension/src/features/agent/research-tools.ts:1072` | 定义存在；行为未逐项运行 |
| 64 | `update_agent_status` | `apps/extension/src/features/agent/agent-status-tools.ts:9` | 定义存在；行为未逐项运行 |
| 65 | `upload_files` | `apps/extension/src/features/agent/page-tools.ts:1207` | 定义存在；行为未逐项运行 |
| 66 | `var_clear` | `apps/extension/src/features/agent/state-tools.ts:1321` | 定义存在；行为未逐项运行 |
| 67 | `var_load` | `apps/extension/src/features/agent/state-tools.ts:1306` | 定义存在；行为未逐项运行 |
| 68 | `var_save` | `apps/extension/src/features/agent/state-tools.ts:1279` | 定义存在；行为未逐项运行 |
| 69 | `verify_html` | `apps/extension/src/features/agent/file-tools.ts:455` | 定义存在；行为未逐项运行 |
| 70 | `verify_js` | `apps/extension/src/features/agent/file-tools.ts:560` | 定义存在；行为未逐项运行 |
| 71 | `wait` | `apps/extension/src/features/agent/page-tools.ts:1664` | 定义存在；行为未逐项运行 |
| 72 | `wait_for` | `apps/extension/src/features/agent/page-tools.ts:1677` | 定义存在；行为未逐项运行 |
| 73 | `web_extract` | `apps/extension/src/features/agent/research-tools.ts:906` | 定义存在；行为未逐项运行 |
| 74 | `web_search` | `apps/extension/src/features/agent/research-tools.ts:795` | 定义存在；行为未逐项运行 |

[SOURCED] `tools.ts:292–416`（此处表示阅读区间）串起上述注册模块。`nativeBrowser`、`pageSource`、`browserControl` 等依赖决定可选注册；`script-tools.ts:68` 在无 scripts 依赖时直接返回；`run_js` 还受增强控制与 runJs 开关双重限制。`open_tab` 由后注册的浏览器 runtime 提供后台任务语义，不能只看 page-tools 中同类导航接口。[4][19][20]

[SOURCED] 两边都已有统一 policy、输出信任标签和超时。扩展进一步明确 scope/effect/risk/executor/replay/permissions，工具调用携带 definitionDigest；执行前同时校验摘要与 capability，工具变更后旧计划返回 `STALE_TOOL_DEFINITION`。参数有 JSON Schema 校验和工具自身 validateInput 两层，source/surface/只读模式再限制调用。[1][5][6]

[SOURCED] 扩展审批不是模型设置 `confirmed:true` 即授权：GrantService 使用会话存储、签名、run/site/definitionDigest，并可绑定 toolCallId 和 arguments+approvalContext 摘要；过期或身份不匹配失败。子代理与翻译来源被强制只读。高风险执行、外部写入、管理写入存在额外规则；管理工具又有基于当前可验证视图的会话授权服务，因此“每次必弹窗”也不能仅凭 dispatcher 的显式确认规则下结论。[6][21][22]

[REASONED] 应将对齐验收拆成：定义集合、参数约束、运行时 gate、结果/工件投影、状态终结、真实副作用六层。现有字段覆盖测试能保护第一层与第二层的一部分，对其余层需要行为测试证据；尤其 `call_tool` 动态解析目标时，应以目标工具的完整策略为准，不能将 wrapper 当作授权边界。[3][5][6]

## ask_user、render_ui 与交互审批

[SOURCED] 油猴 `:29513` 创建、校验并持久化请求；`:29574` 接续原会话；`:29599` 提交、获取会话租约、填写密码、写入答案并触发接续。扩展 `user-input.ts:63` 创建，要求本地 user 来源、持久会话、taskCycleId、URL/documentId；请求作为系统 notice 消息附属的 userInput 保存。事务检查 run/会话归属、已有 pending 请求、任务周期与写租约；重复调用仅在同 call/run/spec 等条件匹配时复用。[1][7]

[SOURCED] 表单协议含单选、多选、文本、textarea、number、email、url、boolean、password；render_ui 是宿主渲染的纯文本 Tab/字段/动作卡片，不是任意 HTML/JS。扩展卡片具备 tablist/tab/tabpanel 的 ARIA 结构和本地动作；普通卡片草稿串行保存，密码不进入 values。两边都区分 render_ui（对话内）与 create_ui（宿主网页），不是缺少网页注入替代品。[1][7][8]

[SOURCED] 扩展密码提交分为 submit → filling → filled → submitted：UI 内存保存真实密码及目标节点，RPC 仅发送 provided 字段 ID 和普通值；填写前后多次复核目标与值，再发 filled 回执。服务端只保存 provided/filled 状态。组件更新还检查 revision、tab、documentId/URL 和租约；提交失败不能视为已填写完成。[7][8]

[SOURCED] `run-agent.ts:1212` 识别成功交互工具的 awaitingUser；`:1137` 起对后续工具返回 AWAITING_USER 未派发回执；`:1259` 以 completed + independentWait + awaitingUser 结束本次 run。workflow 遇此结果不会继续自动 steering。提交后 `workflow.ts:1650` 附近沿原 conversation/taskCycle 接纳后继 run，用 resumedRunId 防重复。业务“等待用户”和 run 的 completed 并不矛盾。[9][10]

[REASONED] 边界：提示词要求“本批唯一工具”，但已读执行循环体现的是成功创建后的后续阻断，不能由此证明整批预检时会拒绝所有混合批次；交互工具之前的调用可能已执行。应补充“读工具 + ask_user + 写工具”和 `call_tool` 包装交互的行为验收，再决定是否加强整批约束。[6][10]

[REASONED] Side panel 自身没有宿主网页 DOM，密码填写能否经当前渲染面正确回到绑定页面，需要实际产品验证。不能因为普通卡片可显示就宣称所有面板都支持密码回填；也不能仅由本地 Main/Inline 限制判断普通 Side panel 卡片缺失。[7][8]

## 流式传输与生命周期

[SOURCED] 油猴模型传输明确支持独立 fetch/GM adapter，跨源 GM-first，reader 兼容 Uint8Array 与 string（`:47240`、`:47441`）。扩展 Provider 工厂按 OpenAI-compatible/Anthropic/Gemini 建立适配器；OpenAI 与 Anthropic 构造器默认 fetch。`llmRequestMode` 并未参与所读本地 Provider 工厂选择。[1][15]

[SOURCED] 扩展 SSE 解析有 TextDecoder streaming、逐 frame 解析、EOF 解码 flush，干净 EOF 补分帧但不伪造模型终止标记；提前退出启动 cancel 并释放 reader lock。Agent 循环对不完整工具批次、输出限额和 incomplete response 有独立处理，不能把“文本已显示”当作工具已经可安全执行。[10][11]

[SOURCED] UI 订阅的是经过 schema 校验的 run snapshot；断线 250ms 后重连；bfcache pagehide 关闭自身端口、pageshow 恢复。此层不是模型 SSE 的字节级重放协议；它传递状态，真实流传输由后台 Provider 负责。[11][17]

[SOURCED] workflow 支持持久 run/tool call 检查点与 service-worker 恢复：活动任务不重复恢复；导航 reconcile；waiting_tool 走专门恢复；交互等待有持久组件恢复；uncertain 工具结果拒绝安全性不足的 resume。恢复配置默认关闭，并不等于源码缺少恢复功能。[9][14]

[REASONED] 后台与页面分离有利于跨页运行，但 MV3 worker 会被回收，源码恢复路径不是“永不掉线”的证据。应验证：模型流半途 worker 重建、工具副作用后回执前断开、导航换文档、页面 bfcache、UI 关闭后重新打开。对 external-write/replay never 应检查 uncertain/人工核对，不能自动重放。[5][9][17]

## 存储与配置项

[SOURCED] 油猴默认设置集中在 `:796` 起，GM 设置 key 为 `wa_settings`（`:4515`）；另有会话服务、归档与共享存储，不能笼统称作“只有一个大 JSON”。扩展设置以 `settings.v1` 存于 chrome.storage.local，授权置于 storage.session；IndexedDB 的 WebAssistDatabase 使用版本化表结构，消息/会话/run/租约分开持久化。[1][7][13][22]

| 油猴配置 | 扩展对应 | 变化/注意 |
|---|---|---|
| apiBase/apiKey/model/xlateModel/visionModel/llmHeaders | Provider profiles + activeProfileId/siteOverrides | 多 Provider 管理；凭据须区分公开投影和本地存储 |
| executionMode/fullAccessEnabled/defaultConversationExecutionMode | agent 同类设置 | 主 run 冻结策略、来源隔离，配置修改不自动给当前调用提权 |
| resumePending | agent.resumeInterruptedRuns | 默认关闭；需通过备份/远端映射，不能底层 key 直拷 |
| runJsEnabled/domToolsEnabled | enhancedControl 权限 + 可用性 / capabilities.domToolsEnabled | 原生 userScripts 授权是额外前提 |
| llmRequestMode | agent.llmRequestMode | auto/fetch/gm 可保存；本地 Provider 工厂未按 gm 切换 |
| autoSteerModel/Max/Prompt 等 | agent.autoSteeringModel/Max/Prompt 等 | 名称映射，不是同一持久化结构 |
| llmRequestRecordingEnabled | agent.llmRequestRecordingEnabled | 油猴默认 true，扩展默认 false |
| trajectoryEnabled/Scope/RetentionDays/MaxMiB | agent 同类设置 | 默认 false/site/7/128，和记录模型请求是分开开关 |
| archiveBackupProvider/archiveAutoBackup | services.archive | 不把云备份当作 Chrome sync |
| serverUrl/AuthMode/Username/Password/Token | services.server | 远控授权还绑定连接指纹 |
| shotKey/shotMode、选区热键、颜色 | shortcuts | 原生能力前置权限仍需确认 |
| globalToolsRaw/siteToolsRaw、memoryRaw 等 | extensions 分域设置与持久工具/记忆服务 | 不等于可直接导入任意旧对象 |
| fabPos/panelPos/panelSize/uiMode/settingsDensity | pageLayout + agent UI 偏好 | 页面与侧栏布局可以合理不同 |

本表为源码字段映射，具体导入导出兼容性未运行验证。[1][4][13][14][15][16]

[SOURCED] SettingsStore 限制 TRUSTED_CONTEXTS，序列化 snapshot 更新避免同实例并发覆盖；公开设置使用单独 schema/projection。replaceSnapshot 保留当前权限、search/server 设置并调用 preserveLocalProviderSecrets；Provider 导入先移除 incoming secrets，再按 profile ID/site 恢复本地凭据。它不是默认跨机器复制令牌的机制，也不是静态加密证明。[13][16]

[REASONED] 已存在的测试文件仅证明验收意图。配置验收还应检查站点覆写优先级、清空 key 与“不修改 key”的差别、离线导入后的权限、远控地址变更后的授权失效。本次不读取真实凭据或环境文件。[13][14][16]

## 差异与问题分级

### F1：wait_for 接受 60 秒，执行器 30 秒截断（P2）

[SOURCED] `page-tools.ts:1687` 声明 timeout 最大 60_000，`:1692` 使用 contentRead；contentRead `:59` 的 timeoutMs 是 30_000。`dispatcher.ts` 的 resolveToolTimeoutMs 仅特判 llm_process，其余沿定义值计时。故 `{selector:"#late",timeout:60000}` 在目标持续未出现时会先触发 30 秒工具超时，无法兑现已接受的等待范围。油猴 wait_for 上限也为 60 秒，但普通工具预算为其 builtin timeout 策略。此项是源码推导，未运行计时实验。[1][6][12]

[REASONED] 建议等待类 deadline 至少覆盖参数 timeout 加传输清理余量，或明确统一缩小协议上限；行为验收让目标在 35 秒出现，避免只测立即成功路径。

### F2：wait 的最大等待由 60 秒收紧至 30 秒（P2，兼容性差异）

[SOURCED] 油猴 `:33129` 将 args.ms 钳制到 60_000；扩展 `page-tools.ts:1666` 明确只接受最大 30_000。60 秒输入在扩展会被参数层拒绝，而不是自动切成两段。这不是工具名称缺失；现有属性存在测试也无法识别该数值差异。[1][3][12]

[REASONED] 若产品有意限制长等待，应记录理由及替代路径；否则恢复原参数范围并同时修正执行预算。30 秒正好贴运行时 deadline 也缺乏调度余量。

### F3：llmRequestMode 的 gm 值可保存但本地传输不切换（P2，说明/配置债务）

[SOURCED] 设置 enum 保留 auto/fetch/gm，油猴实际按 adapter 选通道；扩展 Provider 工厂不读取此值，构造器采用默认 fetch。该字段可能仍服务于与 Server 的设置交换，不能宣称整个项目“完全无用途”，但对本地模型传输选择没有读到生效分支。[1][14][15]

[REASONED] 建议本地 UI 明确标注原生后台网络策略，将远端配置用途与本地请求策略分开说明；这属于移除油猴环境妥协后的合理实现，保留一个无本地效果的选择器则会误导用户。

### D1：记录模型请求默认值不同（需要说明）

[SOURCED] 油猴默认 llmRequestRecordingEnabled=true；扩展 false。它影响初装后的记录可见性/存储占用，不是缺失记录能力。应在功能对齐说明明确默认值，不建议仅为字面一致强行打开记录。[1][14]

## 原生扩展增强与 upgrade.md 记录建议

以下均为建议文本；本次仅交付审查报告，不修改 upgrade.md 或实现。

| 建议记录 | 源码依据 | 正当增强及边界 |
|---|---|---|
| 后台持久任务、跨页导航与恢复 | workflow、跨页 runtime | 页面 UI 和执行分离；保留恢复配置、租约及 uncertain，不承诺 worker 常驻 |
| 原生截图与浏览器控制 | browser-runtime-tools | CDP/原生截图路径提升页面捕获能力；debugger 权限和会话可用性是前提 |
| 浏览器级 Cookie 管理 | native-tools | 具备浏览器 API 的 HttpOnly/secure 元数据与管理入口；默认掩码，reveal/写入需授权 |
| 原生下载/通知/剪贴板 | native-tools 与 file-tools | 宿主 API 替代 GM 封装；仍受用户手势、权限与浏览器策略约束 |
| userScripts 与持久脚本管理 | script-tools | 绑定 scriptId/revision/sourceHash/documentId 的执行审批，避免运行审批后被替换的源码 |
| 跨 UI 统一会话审批 | grants、conversation-manager-approval | 授权绑定会话/视图/文档/工具定义，减少旧面板或跨页授权误用 |
| 扩展可信设置与公开投影 | settings、provider-secrets | 内容侧只取得公开设置，导入默认保留本地秘密；不宣称磁盘加密 |
| 原生 Side panel 和快照重连 | streams 与 AgentSource | 页面外界面可观察同一后台 run；密码/目标 DOM 的限制应单独说明 |

上表事实入口见对应源码；“提升”“减少”是架构判断，尚非本次产品体验结论。[6][9][13][16][17][18][19][20][21][22]

[REASONED] 推荐 upgrade.md 条目写成“能力变化 + API/执行路径 + 所需权限 + 保留限制”，避免“Chrome 原生因此无任何限制”。Page Source overlay、browser-control 和 Companion 可作为可选增强单列，不能混入 74 工具基线制造缺项或虚增必备工具数量。[4][5]

## Contradictions

1. [SOURCED] 任务中的 73 与本次抽取的 74 不符；全文按当前静态注册集合 74 统计，不猜测第 74 项的历史新增原因。[1][2]
2. [SOURCED] 索引 0.81.0 与当前油猴 0.83.0 不同，但本次契约数组完全一致；版本陈旧不能直接推导工具合同陈旧。[1][3]
3. [SOURCED] “ask_user/render_ui 尚未实现”的假设被两端创建/持久化/提交/接续路径反驳；真正需确认的是面板与异常恢复边界。[1][7][8][9]
4. [SOURCED] “原生后不需要生命周期恢复”被 worker 恢复、租约和 replay 状态机反驳；原生执行有不同的中断模型。[5][9]
5. [SOURCED] “工具字段测试覆盖即语义对齐”被 wait_for deadline 与 wait 数值限制差异反驳；属性名、required、枚举比较不覆盖这些约束。[3][6][12]

## Gaps

来源集合偏向同一项目的一手源码与其测试，缺乏独立实测；同源文件交叉阅读不记为 VERIFIED。

- [REASONED] 74 个工具逐项追到入口，但没有逐个运行；网络请求、上传下载、cookie、CDP、脚本和 Server/Companion 的实际行为仍需独立实验。
- [REASONED] 未进行真实 GUI，不能判定视觉一致性、焦点/键盘体验、审批弹层、Side panel 密码回填、刷新后草稿的真实表现。
- [REASONED] 未运行完整测试或 build；引用测试源码只用于描述测试覆盖边界，未宣称通过。未检查生产已安装扩展版本或任何远端状态。
- [REASONED] 未穷举所有嵌套 schema、错误码、resultType、分页游标和信任投影的双边返回契约。现有静态抽取保留 schema；动态 runtime sanitizer 和执行返回值仍须分别审计。
- [REASONED] 当前工作区并行修改，HEAD 及单个油猴 hash 可复核；扩展所有文件未冻结到独立 checkout，报告证据须结合本次行号和后续 diff 阅读。
- [REASONED] F1/F2/F3 为源码确认或推导，未定位引入提交，未判定是否为产品主动决策；严重度是兼容性审查建议。

## Conclusion

[REASONED] 当前实现满足“74 个静态工具已有对应入口、核心交互与运行架构已建立”的判断，尚不满足“所有行为无差别”的证明。优先处理 wait_for 的 60/30 秒冲突，明确 wait 上限和 gm 配置语义，再围绕审批来源、交互恢复、worker 中断和原生权限补充行为验收。原生增强应保留并写清边界，无需模仿油猴底层存储与传输结构。[1][4][6][7][9][12][15]

## Sources

Quality distribution: 22 primary · 0 secondary · 0 tertiary。均为本地文件，file URL 只表示证据位置，不代表公开网页。关键精确定位已列于正文与工具全集表。

| # | Title | URL | Quality | Accessed |
|---|---|---|---|---|
| 1 | 油猴当前实现 | file:///root/web-assist-server/userscript/tampermonkey.web-assist.js | primary | 2026-10-27 |
| 2 | 工具抽取与固定索引 | file:///root/web-assist/scripts/audit-upstream-alignment.mjs | primary | 2026-10-27 |
| 3 | 工具覆盖与契约测试 | file:///root/web-assist/apps/extension/src/features/agent/complete-tools.test.ts | primary | 2026-10-27 |
| 4 | 扩展工具注册和可用性 | file:///root/web-assist/apps/extension/src/features/agent/tools.ts | primary | 2026-10-27 |
| 5 | 工具运行时契约 | file:///root/web-assist/packages/contracts/src/tools.ts | primary | 2026-10-27 |
| 6 | 统一执行器 | file:///root/web-assist/apps/extension/src/features/tools/dispatcher.ts | primary | 2026-10-27 |
| 7 | 交互输入服务 | file:///root/web-assist/apps/extension/src/features/agent/user-input.ts | primary | 2026-10-27 |
| 8 | 交互卡片界面 | file:///root/web-assist/apps/extension/src/features/chat/UserInputCard.tsx | primary | 2026-10-27 |
| 9 | 持久化运行与恢复 | file:///root/web-assist/apps/extension/src/features/agent/workflow.ts | primary | 2026-10-27 |
| 10 | Agent 工具执行循环 | file:///root/web-assist/packages/agent-core/src/agent/run-agent.ts | primary | 2026-10-27 |
| 11 | SSE 解析器 | file:///root/web-assist/packages/agent-core/src/providers/sse.ts | primary | 2026-10-27 |
| 12 | 页面工具定义 | file:///root/web-assist/apps/extension/src/features/agent/page-tools.ts | primary | 2026-10-27 |
| 13 | 设置存储与权限隔离 | file:///root/web-assist/apps/extension/src/platform/storage/settings.ts | primary | 2026-10-27 |
| 14 | 设置契约与默认值 | file:///root/web-assist/packages/contracts/src/settings.ts | primary | 2026-10-27 |
| 15 | Provider 工厂 | file:///root/web-assist/apps/extension/src/features/agent/providers.ts | primary | 2026-10-27 |
| 16 | 凭据导入保护 | file:///root/web-assist/apps/extension/src/platform/storage/provider-secrets.ts | primary | 2026-10-27 |
| 17 | 流式快照连接 | file:///root/web-assist/apps/extension/src/platform/messaging/streams.ts | primary | 2026-10-27 |
| 18 | 原生浏览器工具 | file:///root/web-assist/apps/extension/src/features/agent/native-tools.ts | primary | 2026-10-27 |
| 19 | 后台跨页与截图工具 | file:///root/web-assist/apps/extension/src/features/agent/browser-runtime-tools.ts | primary | 2026-10-27 |
| 20 | 脚本工具与审批绑定 | file:///root/web-assist/apps/extension/src/features/agent/script-tools.ts | primary | 2026-10-27 |
| 21 | 会话管理工具授权 | file:///root/web-assist/apps/extension/src/features/tools/conversation-manager-approval.ts | primary | 2026-10-27 |
| 22 | 授权签名和校验 | file:///root/web-assist/apps/extension/src/features/tools/grants.ts | primary | 2026-10-27 |

Evidence key — [VERIFIED] 两个独立来源佐证；[SOURCED] 单个一手来源；[REASONED] 源码分析推论/建议；[ESTIMATED] 有假设的估计。本报告未使用 VERIFIED 或 ESTIMATED 作为事实等级。

---
Research stats: 3 rounds · 20 组以内定向本地查询 · 0 web searches · 0 page fetches · 22 sources cited · provider: local-source。证据与三道结构/引文/主张验证记录保存于 `/tmp/alignment-codex-func-evidence`；这些校验不等于产品测试。原版 verify-citations 对 file URL 报不支持；临时适配副本仅增加 file URL 与本地文件存在性检查，结构与主张验证使用原版。
