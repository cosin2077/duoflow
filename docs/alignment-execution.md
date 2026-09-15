# 0.50.0 对齐执行计划与记录

> 历史执行记录：本文保留 0.44.x–0.49.1 的阶段证据。当前目标已更新为 Client 0.50.0 / Server 0.17.0，最新审阅、差异与后续工作包见 [alignment.md](alignment.md)。旧 T1–T10 状态与测试数量不代表当前基线通过。

> 本文是阶段报告的合并记录；brief、review 和 task report 不参与运行时。权威规格：[alignment.md](alignment.md)。

目标：完成当前冻结上游的功能与 UI 对齐，并验证适用的 Chrome 原生升级。

约束：保留既有文档修改；只在本工作区改实现，上游只读；不提交、推送、部署，不执行真实 VPS 命令，不接触真实凭据。所有 shell 经 rtk，Node 使用 pnpm。共享合同优先复用；每项实现提交给主代理审阅并运行聚焦验证。

## 执行任务

| ID | 任务与文件范围 | 验收 | 状态 |
| --- | --- | --- | --- |
| T1 | scripts 的上游路径/注册集/稳定基线、docs/upstream-*、e2e/oracle/upstream.ts 与 upstream-oracle.spec.ts | 新路径与 57 工具、schema 深层约束、GM_getResourceText；审计与脚本测试；不伪造已验证 ledger | 基础完成；证据归并于本文 |
| T2 | features/server 的 metadata 协商、agent/server-tools（暂不实现 shell 执行） | 有未知工具或新 metadata 时保留可用工具并暴露诊断；6/7 工具案例；鉴权与连接代际 | 已完成；证据归并于本文 |
| T3 | platform/ui、SafeMarkdown、use-managed-dialog、Inline/ConversationMenu 焦点 | root-aware focus、统一 root 内 Overlay 容器、滚动锁恢复、Shadow DOM 聚焦测试 | 修复与 scoped re-review 通过；真实 Chromium Lightbox fixture 仍未通过 |
| T4 | contracts/messages、agent-core 状态 notebook、storage 与工具接线 | update_agent_status、revision 事务、临时受限不可信投影、分支/恢复/备份 | 实现与 scoped re-review 通过；完整 registry 仍需最终重验 |
| T5 | Reading Aid 合同/仓库/工具与 UI 手势 | preview/apply/list/update/delete、Alt 拖选、来源、取消、持久化 | 工具、页面命令、生产手势与页面同步完成；复杂锚点与真实浏览器 Oracle 待验 |
| T6 | 同页 SettingsShell 与受信任设置入口 | Shadow 内普通设置、凭据域不降级、焦点/保存/错误、实际浏览器 | 同页入口与聚焦测试完成；真实 Chromium 待验 |
| T7 | Server Shell 协议适配与统一 TTS | 仅本地 fixture 验证 approve/deny/hash/expiry/cancel；选区与工具 TTS 一致 | 核心实现与聚焦验证完成，真实 Server/音频策略待验 |
| T8 | archive/backup/Drive 与全局历史 | chunk/snapshot 协议、完整性、恢复事务/锁、覆盖率、只读历史 | Server fixture 与归档基础已验证；Drive/恢复锁/全局历史待验 |
| T9 | browser-control/page-control/page-source 增强 | 跨窗口聚焦、CDP Input 接线、地图/资源缺失与 overlay 生命周期；本地浏览器 | 元素可信输入已验证；Ctrl 坐标 click 缺陷待修 |
| T10 | 集成审阅、基线/行为/UI 验证与文档 | 聚焦测试后全量检查；不把未执行 Oracle 记为完成 | 进行中，57/69 Chromium；上游基线漂移阻塞 |

## 依赖与文件冲突检查

| 任务 | 输入/输出或重叠 | 裁定 |
| --- | --- | --- |
| T1 / 全部 | 上游基线与审计合同 | T1 不改变运行时合同；后续据新清单补功能 |
| T2 / T7 | server types/client/tools | 顺序执行；T2 保留未知工具诊断，不自动启用 Shell |
| T3 / T5 / T6 | UI focus/portal/Inline | T3 先提供基础；后续复用，禁止多个代理同时改 PageAgentApp |
| T4 / T5 / T8 | contracts/database/repositories/backup | 串行交接共享合同，其他文件可以独立推进 |
| T9 / T4 / T5 | 工具注册与 background | 集成入口由同一时段的指定代理改动 |
| 每项内部 | 测试需验证真实输入输出，而非只断言存在 | 优先失败复现再修复；测试结果明确记录 |

## 环境记录

- 开始 HEAD：0c2bfb85e2b0ee8eacea1543c98cc33dcd0cc16f。
- 分支创建因当前沙箱不允许写 `.git/refs` 失败；按环境约束在当前工作区进行可逆文件修改，不创建提交。通过文件所有权隔离代理，并保护用户已有改动。
- 设计中的“已验证”状态只能由新证据升级；源码/名称覆盖仅记录 mapped。

## 任务报告

执行结果与审阅结论在这里逐项追加。

### T2 Server 能力协商

本项保留 6 个已支持工具，
逐项忽略未支持声明并暴露受控诊断；T7 已补 `server_shell` 的两阶段审批与清理，但
真实 Server 仍只在本地 fixture 合同下验证。

### 本轮恢复执行（2026-09-10）

- 恢复 T1、T3 的既有代理与改动；T2 实现代理接续 T4。按共享合同与 UI 文件依赖顺序交接，不覆盖既有工作。
- 主代理重新运行 Server/Agent 聚焦用例：5 文件、29/29 通过。T2 补充审阅发现自定义 abort 原因及设置探测晚到状态仍需补测。
- T1 审阅要求 Server hash/分析内容来自同一读取，GM 资源 fixture 的模拟边界明确记录；T3 审阅要求 CSS 隐藏控件不进入焦点循环。
- Ruling: 沿用当前已有工作区及三个任务代理，不新建或清理工作树；当前大量未提交工作需要原位保留，代价是共享入口必须串行交接。

### T3 UI Root 与焦点管理

本项完成页面
ShadowRoot 内的统一 overlay、root-aware 焦点、Dialog 栈/inert、滚动锁和 Markdown
Lightbox；CSS 折叠控件不会进入 Tab 循环。完整上游双运行时和视觉 Oracle 仍待 T10。

- 本轮基线重新冻结到上游0.44.2；0.44.1原审阅记录继续保留。T5阅读辅助与T6独立设置模块已启动；PageAgentApp由T5先改，T6等待交接。

### T5 Reading Aid 工具与页面命令

`manage_reading_aids`
已接入完整工具注册，预览/应用经当前 `PageTarget` 定位并受文档身份与批量授权约束；
内容执行器提供 Light DOM 标记的增量渲染、按 ID 清理和页面变更事件；PageAgentApp 已接入
Alt/Option 拖选及同页记录同步。复杂锚点和真实 Chromium 行为 Oracle 仍待收敛。

### 当前交接与审阅

- T4 实现已释放共享工具注册、仓库与公共出口给 T5；独立审阅覆盖状态投影、授权例外及并发保存，尚未据此标为完整对齐。
- T5 的阅读辅助完整入口及 PageAgentApp 已接线；T6 的同页设置入口也已接线，两个任务均保留真实浏览器验收边界。
- T2/T3 已完成独立规格与质量审阅；T9 已补源码采集取消、session 身份和 Overlay 失败语义回归，证据保留在本文的任务状态与验证边界中。
- Ruling: 在 T4/T6 完成独立模块后继续原任务的完整接线，不把“等待主代理接线”当作交付终点 — 原计划要求真实生产入口及浏览器验收 — 代价是 UI 共享文件必须按 T5 到 T6 的顺序交接。

- T2 独立审阅通过；T3 的 Lightbox 嵌套 modal 尚在修复，不沿用先前“已完成”状态。
- T4 独立审阅发现预算保留优先级、Provider 阶段投影顺序和既有注册集回归三个 Important。当前工具线程上限拒绝新增代理，原实现者不在 live tree；由原审阅者执行修复，后续须由另一代理独立复审，不能以自审代替。
- T8 新增第二数据库连接并发删除回归，旧实现导出缺失关联消息；使用单个 readonly 事务读取后 7/7 通过。此结论仅覆盖 IndexedDB 导出快照，不包含 chrome.storage 原子性和恢复门禁。
- T4 第一轮修复已由原审阅者完成：3 个 Important 均有红绿证据，agent-core20/20、workflow90/90、runtime19/19、contracts3/3 通过；最终精确注册集合仍需 T5 加入 `manage_reading_aids` 后复核。

### T7 Server Shell 与统一 TTS

Server Shell 已接入
远端 `/vps/exec`、本地审批、Server 二次审批、命令 hash/连接代际/过期绑定，以及拒绝、
取消和终止时的 deny 清理。Server Edge TTS 已接入后台音频 RPC，Agent 与页面朗读统一使用
Server 优先的 provider 顺序。当前证据只来自本地 fixture 和扩展测试，不覆盖真实 Server、
VPS 命令或 Chrome 自动播放策略。

### 本轮继续验证（2026-09-11）

- T8：扩展归档已完成本地 manifest/chunk/coverage 生成、SHA-256 校验、缺块拒绝、Server fixture 上传/列表/恢复；当前聚焦归档单测 **32/32**（含并发导出回归），归档 Chromium fixture **1/1** 通过。Drive 归档适配器已有实现，但真实 OAuth/Drive、自动备份调度、跨存储恢复锁和全局历史只读视图没有本轮真实验证，因此 T8 仍为部分完成。
- T9：通过真实 Chromium fixture 验证 CDP 元素点击、文本输入、Enter 键事件均为 `isTrusted=true`，可信输入用例 **1/1** 通过。`click_at` 的无修饰坐标点击可触发页面副作用；带 `Ctrl` 的 CDP 序列曾观察到可信按下/释放但没有 `click`，现已在发送前 fail-closed 为 `UNSUPPORTED_PAGE`，避免误报提交；修饰键坐标能力仍待后续真实实现。
- T10：扩展全量 Chromium 结果为 **57/69**；剩余失败含真实 Lightbox/设置/复杂阅读辅助、上游行为/视觉 Oracle 以及上述 Ctrl 坐标点击。未把失败或未执行项计入已验证。
- 全量 workspace 单测在生成 WXT 类型文件后通过：scripts **29/29**，contracts **44/44**，agent-core **77/77**，server **49/49**，companion **26/26**，extension **138/138 文件、1140/1140 测试**。首次并发运行出现 1 个 ChatShell Tab 间歇性失败，单文件复跑和完整扩展复跑均通过，保留为低风险测试稳定性观察项。
- 上游基线保护仍生效：`../web-assist-server` 当前 userscript 为 `0.45.4`，SHA-256 为 `04bd5782ac107dd70e735534e395c9317ef09b4072950e74632962d5c9eab3c5`，且工作树有未提交修改。扩展 Oracle 冻结为 Client `0.44.2` / SHA `20111296124d447a0f237720446e0350de7183b6eb03906c9bedf2cb456d7842`；在审阅并明确冻结新上游快照前，不更新哈希，也不宣称双运行时全对齐。
- 当前 `pnpm audit:upstream` 按设计以 `client version drift: expected 0.44.2, received 0.45.4` 失败；这是基线保护证据，不是通过项。
- 本轮清理了坐标点击 E2E 的临时日志与事件采集代码；失败 trace、`.output`、`.wxt`、`test-results` 等生成物在最终验证后删除。

### 当前对齐实施（2026-09-14）

本轮依据 Client 0.49.1 / Server 0.17.0 的 `docs/alignment.md` 实施并修复了以下生产链：

- PageContent：`get_page_text` 分页、snapshot/cursor、owner/document/pageKey/TTL、`resolve_text` 的 quote/slice/merge/element、重复文本歧义和 grapheme 边界；content executor 与工具注册已接线。新增子代理资源范围校验，未授权子代理不能新建快照、读取未授权引用或获取整页 HTML。
- Annotation V3：严格 schema、旧记录一次性导入、批量 preview/apply、expectedRevision、幂等 requestKey、undo/reconcile/reveal/verify、Light DOM renderer 和 `manage_annotations` 生产入口。
- Model Processing：`llm_process`/`read_result`，joint/independent、有限 JSON Schema、UTF-16/grapheme 长度约束、窗口预算、最多三次尝试、并发槽位取消清理、配置快照、幂等冲突、结果引用和 JSON fragment 分页。
- Agent Home：default/Drive/Server provider、`agent_storage`、UTF-16 正文分页、metadata/etag 校验、list cursor 校验、条件写、只读子代理、catalog 导入导出和回滚；仅 unavailable/unsupported 次级 provider 可写入 coverage limitation。
- Archive：manifest v1/v2/v3 读取、v3 生成、站点与 `annotationsV3`、Agent Home catalog、chunk SHA-256/缺块校验和本地补偿路径。
- 资源生命周期：PageContent 快照支持 retain/release 租约和受保护驱逐；新增 content RPC 租约命令，子代理在运行期间保留已授权页面资源并在成功、失败或取消时释放。
- 旧公开工具：`annotate` 与 `manage_reading_aids` 默认不注册，只有迁移/兼容测试显式传入 `legacyAnnotationTools: true` 时保留。

验证结果：扩展类型检查通过；本轮修改文件 Biome 检查通过；扩展 PageContent、Research、Annotation V3、Archive、Backup、Sub-agent、DriveView 定向用例为 **105/105**；`git diff --check` 通过。源码 ledger 审计仍明确报告未完成的 Oracle 区域，不能视为完整对齐。

本轮仍未将整体标记为 100%：真实 Chromium 全量 UI/行为与视觉差分、真实 Server 0.17.0 集成、真实 Drive OAuth/API、真实模型质量/长时取消、完整 source map/跨 target 采集、复杂阅读辅助锚点、Ctrl 修饰键坐标 CDP click、全局历史和跨 provider 恢复锁仍未完成。`pnpm` 在一次定向测试调用中因沙箱无法解析 npm registry 的 pnpm 配置依赖失败，随后使用仓库已有 `apps/extension/node_modules/.bin/vitest` 完成同等定向与全量测试；该网络失败不代表产品测试失败。

### 本轮继续实施（2026-09-14）

- PageContent 重定位不再只检查首个文本哨兵：按块顺序、所属元素和原文证据重建快照；首个块仍存在但后续引用块被替换时返回 `stale_ref`，重复候选返回 `text_ambiguous`。新增动态页面回归。
- Archive v1/v2 legacy `annotations`/`translations` 会转换到 V3，并保留来源、稳定迁移 ID、sections/purpose；恢复 V3 会清空旧 annotations、V3 记录和 operation/undo 历史后再写入活动记录。v2 缺少 `agentStorage` 继续拒绝。
- 归档恢复现在使用持久 `restoreSnapshots` claim；同一数据库或 Worker 重建发现未确认恢复会拒绝并保留不确定状态。归档恢复失败的本地回滚无法确认时保留 `rollback_pending` 证据。
- Drive/Server 归档列表返回 manifest summary，设置页先展示版本、站点、会话、标注、附件、任务和缺失来源，再确认恢复；这只覆盖归档 manifest，密码加密备份仍受其不可预览格式限制。
- 本轮没有实现真实浏览器、OAuth/API、Server fixture、模型质量或全局远端历史验证，以上定向结果不能升级为 100% 对齐。

### 最终验证（2026-09-14）

- 本轮修改文件 Biome、扩展 TypeScript 类型检查和 `git diff --check` 通过；上游审计输入随后因 Apps Runtime 增量报告 drift。
- 使用仓库本地二进制复跑全部单测：scripts 29/29、contracts 46/46、agent-core 77/77、server 49/49、companion 26/26、extension 144 个测试文件/1196 个用例。
- `pnpm audit:source-ledger` 仍按严格模式报告当前源码账本存在未审阅区域；这与上游行为/视觉 Oracle、真实 Chromium、真实 Drive OAuth/API、真实 Server 集成和跨 provider 恢复验证一起保留为未完成验收项。
- 最终清理删除了 `apps/extension/.wxt`、`.output`、`test-results` 和浏览器调试临时目录；依赖目录中的第三方日志未作为本轮产物处理。

### 本轮 CR 收尾（2026-09-14）

- Drive Agent Home 的 sidecar 读取已区分下载错误与内容错误：只有带 `code=NOT_FOUND` 的下载失败可继续按资源缺失处理；网络、权限或其他 provider 错误原样传播，JSON/Schema 无效才转换为 `INVALID_CONFIGURATION`。新增回归覆盖现有 sidecar 的 `PROVIDER_ERROR`，验证不会被误报为缺失或配置损坏。
- CR 定向测试为 **6 个文件、31/31 用例通过**；其中 Drive adapter **6/6**。contracts **46/46**、agent-core **77/77**、Server **49/49**、Companion **26/26**、scripts **29/29** 均通过；各包 TypeScript 检查与扩展 WXT prepare + TypeScript 检查通过。
- 扩展全量单测首次并发运行出现 1 个 ChatShell 键盘焦点间歇失败；单文件复跑 **63/63**，随后全量复跑 **144 个文件、1196/1196 用例通过**。该历史抖动仍记录为观察项，不改变本轮 CR 结果。
- 本轮修改文件的 Biome 检查与 `git diff --check` 通过。全仓 Biome 仍报告 5 个未参与本轮的既有排版差异（`executor.ts/.test.ts`、`complete-tools.test.ts`、`page-control/types.ts`、`dispatcher.test.ts`），未将其混入本轮范围。
- `pnpm` 由于沙箱无法解析其配置依赖而未用于最终命令；使用仓库已安装的本地 `vitest`、`tsc`、`wxt` 和 `biome` 完成等价验证。Server HTTP/WebSocket 测试在沙箱外运行，以允许绑定 `127.0.0.1`，结果为 **49/49**。

### 上游最新快照重审（2026-09-14）

- 上游 `../web-assist-server` 当前 HEAD 为 `66b6bed6cd7464260df40768524e8356f9d89631`，Server 仍为 `0.17.0`；userscript `@version`/`SCRIPT_VERSION` 仍为 `0.49.1`，但源码已增至 **45,812 行**，SHA-256 为 `652c0f0b4cf47de55b491e1c2ed151c206dd1402829652b33fc1945628bddffa`。行为测试匹配文件增至 **54 个**，清单 SHA-256 为 `09248cb69bcfae3d8531958fedc446defac19531faca1cee9c21ff6948d4f670`。
- 最新提交新增 Apps Runtime：generic connector operation、受限 JSON Schema、敏感执行字段拒绝、公开连接 projection、auth profile、Drive OAuth PKCE/state/scope/identity 校验和持久 refresh ticket。上游新增 Apps 定向夹具 **25/25** 通过，userscript `node --check` 通过；未进行真实 Google OAuth/Drive API。
- 扩展已新增 `packages/contracts/src/apps.ts` 与 `features/apps` 的 connections/registry/connectors/routes/tool-adapter，并接入后台 RPC、ToolDispatcher 动态解析和 Apps 设置入口；现有 Drive 专用 `DriveAuthService` 仍仅覆盖备份授权，与 generic Apps registry 分离。A13 当前是“本地实现，待真实验收”。
- 现有审计输入仍指向 44,514 行旧快照：`audit:upstream` 报 Client SHA drift，`audit:upstream:index` 报 surface index drift，strict source-ledger 报 Client line count drift。它们是基线需要重建的证据，不是最新上游通过结果；在 Apps contract 审阅完成前不批量更新 ledger/index 的 verified 状态。

### A13 Apps Runtime 本地闭环（2026-09-14）

- 新增 `packages/contracts/src/apps.ts`：Apps JSON 值、公开连接摘要、OAuth profile/attempt、discover/operation 摘要和有限 JSON Schema 校验；object 强制 `additionalProperties=false`，嵌套 required/enum/上下界以及 token、secret、authorization、epoch、signal 等保留键均递归校验。
- 新增扩展后台 `features/apps/connections.ts`：local/session storage 分离、20 条连接/profile 上限、32/16 KiB 限制、PKCE、redirect/state/scope/Drive permissionId 校验、一次性 10 分钟 attempt、epoch 绑定和持久 ticket/choosing 刷新锁；公开 `get/list` 不含 credential、refresh token 或 client secret。
- 新增 `registry.ts`、`connectors.ts`、`tool-adapter.ts`、`routes.ts`，接入后台 RPC、ToolDispatcher 动态解析、Drive `connection.info`/`files.list` operation 与设置页 `AppsView`。扩展 Apps 定向测试 **10/10**（contracts 3、connections 3、registry 3、routes 1）通过，扩展 TypeScript 检查通过。
- 历史收尾复跑（0.49.1 过渡基线）：扩展全量 Vitest **147 个文件、1203/1203 用例**通过；该数字不代表当前 0.50.0 基线。
- 真实 Google OAuth/API、真实多标签竞态、上游 Apps 25 个夹具逐案映射、完整 UI/视觉差分仍未执行，A13 只能标记为“本地实现，待真实验收”，不能升级为整体 100%。

### Client 0.50.0 Apps resourceScope 继续实施（2026-09-15）

- 共享 contracts 新增 `AppsResourceRef`/`AppsResourceScope`；Apps operation summary 始终输出 `resourceScope`，connector result/reconcile resources 经过结构校验。
- `isAppsOperationVisible` 和 `assertAppsOperationResourceScope` 对齐上游子 Agent 语义：仅允许 `read`，必须有匹配的 `file`/`folder` 资源及连接范围；执行时再次校验具体 `fileId`/`parentId`，不能靠目录过滤绕过。
- Apps resolver/list adapter 接收 `source`、`allowedConnectionIds`、`allowedResources`；ToolDispatcher 传播这些字段；只读子 Agent 支持追加过滤后的动态 Apps 工具。主 Agent 未提供显式连接范围时仍使用本地连接目录，子 Agent 缺少显式范围时返回空目录。
- Google Drive connector 新增 `google_drive_files_get`、`google_drive_files_read`（`file`），将 `google_drive_files_list` 标为 `folder` 并支持 `parentId`，连接信息标为 `none`；读取结果带文件/文件夹 resource ref。
- 本地证据：Apps/registry/adapter、contracts、sub-agent 定向测试 **7 个文件、25/25 用例通过**；扩展 TypeScript、修改文件 Biome、`git diff --check` 通过。上游 Apps+tool-runtime 行为测试 **113/113** 通过；未修改 `../web-assist-server`。
- 仍未完成：上游 25 个 Apps fixture 到扩展的逐案映射、Drive 搜索/下载/写操作全量合同、真实 OAuth/API、多标签竞态、真实 Server/Chromium/视觉和双运行时差分。因此本轮不把 Apps 或整体标记为 100%。

### Client 0.50.0 再次对齐（2026-09-15）

- 上游输入已切换到 `../web-assist-server` 当前工作树的 Client `0.50.0`、Server `0.17.0`；最新稳定读取得到 Client 49,165 行、SHA-256 `56312f21d19478fd6c40a50a828b48a79b935b5e5919e867da42a182c1cba826`、Server manifest SHA-256 `ab0321991f67f5cb6c34a31f523d2fa456aa4b4357099b57aa872dc447f27fc8`，行为测试 55 个，清单 SHA-256 `4ea0c88589831a098c5ef92ef8752a0acf27974bdcb62a0da87f416010df9d2e`。当前上游 HEAD 为 `3788999ee591` 且工作树干净；哈希只代表本次稳定读取，后续变更会重新触发 drift。
- 扩展版本同步到 `0.50.0`；Agent 环境上下文新增页面 host/path/title、选区来源和当前页面标注摘要，仍以 untrusted envelope 进入模型请求，不写入 canonical transcript。
- Apps 连接新增旧 `wa_drive_token` / `wa_drive_client` / `wa_drive_health` 的幂等迁移、默认 Drive 连接读写，以及 `AppsOperationJournal` 的 prepare/running/succeeded/failed/needs_verification 状态、敏感字段拒绝、200 条/1 MiB 限额和终态回收。后台启动会尝试迁移；迁移失败保留旧键，完成标记落盘后才清理。
- 本轮本地证据：Apps 定向测试 **4 个文件、17/17 用例**，扩展 TypeScript 检查通过；覆盖 catalog 可见性、子 Agent reconcile 资源范围、审批门禁、Drive 13-operation catalog、copy 父目录预检、创建 marker reconcile、contentRef connection/epoch 绑定。未进行真实 Google OAuth、多标签 Chrome 竞态或上游双运行时行为差分。
- 当前仍未完成：上游 XML prompt markup 的逐字行为差分、完整 Apps 25 个 fixture 映射、真实 Server/Drive 集成、完整 Chromium UI/视觉 Oracle、全局历史和跨 provider 恢复锁。Drive connector 已从此前的 4 个读取操作扩展到上游 13 个 operation，但本地测试不能替代真实 provider 验收；不得把本轮基线更新或本地测试通过解释为 100% 全面对齐。

### Apps Runtime/Drive 本轮修复明细（2026-09-15）

- **注册表与日志**：operation 记录在 prepare 前建立唯一 ID，prepare 成功后保存 `{ targets, expected }`；执行成功、provider 异常、取消和日志持久化失败分别按可核实状态落盘，无法确认的结果进入 `needs_verification`。写操作从动态 ToolDispatcher 接收 `approvalGranted`，直接 registry/RPC 调用没有审批凭据时 fail-closed。
- **子 Agent 与 catalog**：`apps_list_connections`、`apps_list_operations`、`apps_reconcile_operation` 只有实际存在 Apps 连接时才加入工具列表；sub-agent 还必须有显式连接 ID 和非空资源范围。reconcile 读取 journal 中的 targets，并拒绝跨连接、跨 app 或越过授权资源的核实请求。
- **Drive connector**：创建文件夹、上传、复制均先校验 parent folder 并写入 `webAssistOperationId`；复制还校验源文件能力、shortcut 和目标父目录。move 检查目标文件夹祖先环，update_text 限制 UTF-8/JSON 和 1 MiB 内容，rename/trash/restore/move/text 均提供目标状态 reconcile；download 通过后台 `chrome.downloads` 交付，contentRef 绑定连接与 epoch。
- **本轮证据**：扩展 TypeScript 检查通过；Apps connector、registry、tool-adapter、journal 共 4 个文件、17 个用例通过。`pnpm` 因本机配置依赖需要访问 registry 而受网络沙箱限制，使用扩展已安装的本地 `vitest` 和 `tsc` 完成等价验证。
- **剩余差异**：上游 Apps 25 个行为 fixture 尚未逐案映射；真实 Google OAuth/Drive API、限流/重试/ETag、Worker 崩溃恢复、多标签竞态、Server fixture、Chromium UI/视觉和双运行时差分仍未执行。

### 2026-09-15 收尾修复与当前证据

- archive v3 已补齐上游要求的 per-site `history` 索引：生成时从会话正文按 `updatedAt/createdAt/id` 稳定排序，读取时校验同源 URL、重复 ID 和索引与正文一致；v1/v2 仍可读取，v2 继续要求 Agent Home catalog。
- PageAgentApp 测试已按当前 `AgentSource.start(prompt, draftRunId, artifactIds, environment, conversationId)` 合同更新，环境快照和会话归属断言不再使用旧的 `undefined` 参数。
- Apps registry 现在在 reconcile 前强校验 journal owner 与 operation appId；动态 Apps tool 对 `local_download` 和其他非 read operation 在 guarded Dispatcher 路径要求审批，autonomous 仍由 Dispatcher 明确授予内部 approval。
- 当前验证：扩展全量 Vitest **150 个文件、1221/1221 用例**通过；Apps registry/adapter/connector/journal **18/18** 通过；archive v3 定向 **18/18** 通过；扩展 TypeScript 检查通过；`git diff --check` 通过。
- 上述证据仍是本地单元/集成测试。真实 Google OAuth/Drive、真实 Server fixture、Worker 崩溃恢复、多标签竞态、Chromium UI/视觉 Oracle、双运行时差分和 T3/T5/T6/T8/T9/T10 尚未完成，不能据此宣称整体 100% 对齐。

### 2026-09-15 最终验证补充

- 上游审计测试夹具已加入 Client 0.50.0 的 `formatPromptMarkup` 与 `stringifyUntrustedEnvelope` 能力标记；脚本审计 **29/29** 通过，`audit:upstream`、surface index 和 source-ledger progress 检查通过。
- 在扩展目录先生成 WXT 类型后，workspace 全量测试通过：contracts **49/49**、agent-core **77/77**、server **49/49**、companion **26/26**、extension **150 个文件/1221 个用例**。
- 本轮涉及的 31 个 TypeScript/JavaScript 文件 Biome 检查通过，`git diff --check` 通过；测试重新生成的 `.wxt`、`.output`、`test-results` 已清除。
- 严格 source-ledger 仍报告 69 个 `unreviewed` 区块；真实 OAuth/Drive、Server 互操作、Chromium UI/视觉 Oracle、双运行时差分等验收边界保持不变。
