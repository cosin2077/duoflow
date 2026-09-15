# Web Assist 最新上游对齐审阅与实施规格

> 审阅日期：2026-09-15。目标上游：Client **0.50.0** / Server **0.17.0**。扩展当前版本：**0.50.0**。结论：**PageContent、Annotation V3、Model Processing、Agent Home、归档基础、Apps Runtime、旧 Drive 配置迁移和 Apps 操作日志已在本地闭环，整体仍未达到 100% 对齐。** 上游新增的环境快照/选区来源、严格 prompt markup、Apps prepare/running/reconcile 日志已纳入本轮差异；真实 Chromium 全量 UI/行为、真实 Drive/OAuth、真实 Server 互操作、模型质量和双运行时差分仍未完成。

本文替换此前 0.44.2 的目标规格，作为后续实施的当前依据。旧任务、测试数量和失败记录保留在 [alignment-execution.md](alignment-execution.md)，不能当作新基线验收结果。原生增强另见 [upgrade.md](../upgrade.md)。

## 1. 范围、基线与证据口径

### 1.1 实际读取的源码

用户明确指定的 `../web-assist-server` 优先于 AGENTS.md 中历史 `../wuji-bot` 路径。上游 userscript 已位于 `userscript/`，Server 是根目录 TypeScript 项目，不存在需要继续沿用的根目录 userscript 或嵌套 Server 入口。

| 对象 | 当前审阅快照 | 用途 |
| --- | --- | --- |
| 扩展仓库 | 基线 HEAD `0d5504d`；工作区包含本轮未提交的对齐修复；`apps/extension/package.json` 为 0.50.0 | 判断真实已有实现 |
| 上游仓库 | HEAD `3788999ee591`；当前工作树干净；userscript 包含 Apps Runtime/OAuth 增量 | 最新业务目标，不代表线上部署版本 |
| Client | [userscript](../../web-assist-server/userscript/tampermonkey.web-assist.js)；`@version`、`SCRIPT_VERSION` 均为 0.50.0；49,165 行 | 工具定义、执行器、Apps 连接、数据、UI、恢复行为 |
| Server | [src](../../web-assist-server/src)、[package.json](../../web-assist-server/package.json)；0.17.0，38 个 TS 源文件 | HTTP、存储、能力协商、Remote、VPS、TTS |
| 上游行为测试 | [userscript/test](../../web-assist-server/userscript/test)，55 个匹配文件 | 验收样本来源；文件数量不是通过数量 |
| 本仓库 Server | [apps/server](../apps/server)，package 0.7.0 | 独立旧实现，不能视作上游 Server 0.17.0 |
| 审计输入 | [audit-upstream-alignment.mjs](../scripts/audit-upstream-alignment.mjs)、`docs/upstream-*`、`e2e/oracle` | 已冻结本次稳定读取的 Client 0.50.0、Server 0.17.0、UI 与行为清单指纹；上游工作树后续变化会重新触发 drift |

本轮继续实施了 Apps `resourceScope` 和完整 Drive operation 的扩展侧闭环：`AppsResourceRef` 已进入共享合同；注册表在目录投影时发布 `file`/`folder`/`none`，子 Agent 只看到 `read` 且有匹配文件或文件夹授权的操作；resolver 执行前再次校验 `allowedConnectionIds`、资源类型和具体 `fileId`/`parentId`，缺失或越界均 fail-closed。只读子 Agent 可通过动态工具列表接收这组过滤后的 Apps 工具，Dispatcher 会保留来源和资源范围上下文。

内置 Google Drive connector 已按上游 0.50.0 对齐 **13 个 operation**：`search`、`list`、`get`、`read`、`download`、`folders.create`、`upload`、`copy`、`rename`、`move`、`update_text`、`trash`、`restore`。读取操作使用 connection/epoch/query 绑定 cursor、UTF-8 有界读取和 Workspace export；写入操作使用预检快照、内容 SHA-256、父目录/文件夹环校验、`webAssistOperationId` 标记和只读 reconcile 查询。下载通过 `chrome.downloads` 交付，内容引用只能从 ArtifactService 读取并绑定连接代际。该实现仍是扩展本地 connector，不等于真实 Google API/OAuth 互操作；上游 25 个 Apps fixture 尚未逐案映射，真实 provider 错误、OAuth、多标签和 Server/Drive 集成仍列为后续工作。

指纹绑定本轮读取的文件内容：

```text
Client SHA-256:
56312f21d19478fd6c40a50a828b48a79b935b5e5919e867da42a182c1cba826
Server src 清单 SHA-256:
ab0321991f67f5cb6c34a31f523d2fa456aa4b4357099b57aa872dc447f27fc8
上游 55 个 userscript 行为测试清单 SHA-256:
4ea0c88589831a098c5ef92ef8752a0acf27974bdcb62a0da87f416010df9d2e
UI 参考图 SHA-256:
7bf62b5d575fafc3e5c25bceae7b1d642277e728bc1176097d744d22363f58df
```

Server 和测试清单使用排序后的 `相对文件名 + NUL + 单文件 SHA-256 + 换行` 再哈希。静态工具计数使用 TypeScript AST，只读取 `rebuildToolRegistry()` 实际引用的定义集合，未执行 userscript。截图哈希未变不代表最新设置、标注卡或交互未变。

### 1.2 当前状态定义

- **明确差异/缺失**：当前源码、schema 或生产注册直接证明不兼容或没有对应实现。
- **已有实现，待差分**：有功能落点，尚未证明与 0.50.0/0.17.0 在输入、输出、失败、UI 上等价。
- **历史局部验证**：旧基线曾执行测试；仅在历史条件下成立。
- **设计增强**：Chrome 能实现或适合实现的升级，不能抵扣上游缺口。
- **当前已验证**：必须绑定本节指纹、具体用例和实际运行结果；本轮不授予整体功能或 UI 此状态。

“100%”涵盖 UI、用户操作、工具 schema、输出/错误、状态、数据互转、恢复、协议、开关和权限边界。源码映射数量、相同工具名、自己的备份往返测试都不构成完整等价证据。

## 2. 本次更新的主要差异与优先级

| ID / 优先级 | 上游变化 | 扩展当前证据 | 必须完成的结果 |
| --- | --- | --- | --- |
| A01 / P0 | 实际 59 个内置工具；4 新增、2 撤下 | 扩展生产注册关闭旧 `annotate`/`manage_reading_aids`；静态集合与 schema、source ledger、surface index 已按 0.50.0 重建 | 用当前上游指纹重建注册、schema、surface、能力、源码和测试基线；再做逐工具行为差分 |
| A02 / P0 | `get_page_text` 变为 PageContent；新增 `resolve_text` | `PageContentService`、contracts、content executor 和生产工具已接线；定向 PageContent 用例通过 | 完成跨 Worker/导航生命周期和真实 Chromium 引用差分 |
| A03 / P0 | `manage_annotations` 统一 V3 标注、批量事务、撤销 | V3 contracts/repository/service/Light DOM renderer、changesRef 与生产工具已接线；定向标注用例通过 | 完成旧数据全量转换、所有 UI 入口和真实复杂锚点差分 |
| A04 / P0 | archive v3；Agent Home catalog；v1/v2 导入转换 | Archive manifest 支持 v1/v2/v3、Agent Home catalog、块校验、per-site history、持久恢复 claim 和本地补偿；仍缺跨运行时完整互操作 | 完成双向 fixture、完整附件/历史/跨 provider 恢复和真实 Server/Drive 验证 |
| A05 / P0 | `/config/*`、`/state/*`、`/conversations/*` 已移除 | 扩展 Server route 仅消费 health、storage、TTS；旧 config/state/conversations 同步链已移除，旧兼容类型仅供 legacy fixture | 用当前 Server 0.17.0 fixture 完成 capability、错误和恢复差分 |
| A06 / P1 | 新增 `llm_process` / `read_result`，无工具模型批处理 | contracts、ModelProcessingService、生产工具已接线；joint/independent、预算、幂等、取消、结果分页用例通过 | 完成真实模型/超时质量差分和与 Annotation changesRef 的完整跨运行时验收 |
| A07 / P1 | 文件式 `agent_storage`，Drive/Server 双 provider | contracts、默认 provider、Server/Drive adapter、条件写、UTF-16 分页、catalog 导入导出和只读子代理已实现 | 完成真实 Server/Drive 条件并发、租户隔离、取消和跨 provider 恢复验证 |
| A08 / P1 | 单一备份中心、单一自动备份开关、先预览后恢复 | 归档列表已返回 manifest summary，DriveView 在确认前展示版本、覆盖、站点、会话、标注、附件和任务；完整备份 UI 与真实视觉状态仍待差分 | 同页与完整设置一致的备份中心、持久恢复锁状态和 provider 状态 |
| A09 / P1 | 新标注 sections/样式/交互，设置布局与控件重做 | UI Root 已存在，SettingsShell 仅公开设置子集；旧阅读卡模型 | 重做数据投影，逐状态视觉/几何/交互差分 |
| A10 / P1 | 压缩预算/租约、恢复 control、草稿排除备份、附件完整性 | 对应旧运行时已存在，部分持久化策略明确不同 | 新故障样本逐项回归；避免丢输入、误删消息和错误重放 |
| A11 / P1 | 标题重复状态标记修复 | `notifications/tab-status.ts:16` 直接加前缀，外部标题更新直接接管 | 倒计时/SPA 标题不叠加前缀；恢复正确标题 |
| A12 / P2 | Chrome 原生增强及旧 T3/T5/T6/T8/T9/T10 验收债务 | CDP、源码工作区、Shadow UI 等已有部分实现 | 当前基线真实 Chromium、双运行时、视觉、Server fixture 验收 |
| A13 / P0 | Apps Runtime：generic connector/operation、连接公开投影、OAuth profile、PKCE 授权与 Drive refresh lock | `packages/contracts/apps.ts`、`features/apps/{connections,registry,connectors,routes,tool-adapter}.ts` 已实现；后台使用 local/session storage、Chrome identity、动态 Drive operation 和设置入口；真实 OAuth/多标签仍待验收 | 完成上游 25 个 Apps fixture 的扩展映射、真实浏览器 OAuth/多标签边界、provider 错误与恢复差分 |

P0 是后续实现的依赖或兼容性阻断；P1 是必须完成的产品功能，不能从最终验收删去。原 T5 不应继续以 `manage_reading_aids` 工具不变为目标；原 T8 不能停留在 archive v1。

## 3. 工具注册和合同对齐

### 3.1 59 个内置工具完整范围

表内为静态内置集合，实际模型可见工具还受开关与 surface 过滤。Server 动态工具、用户自定义工具、扩展原生工具不计入 59 个分母。

| 分组 | 当前上游工具 | 扩展落点/结论 |
| --- | --- | --- |
| 快照与读取（4） | `page_snapshot`、`get_element_text`、`get_page_text`、`get_page_html` | `agent/page-tools.ts`、content executor；get_page_text 明确不兼容，其余待差分 |
| 文本解析/模型处理（3） | `resolve_text`、`llm_process`、`read_result` | PageContent 与 ModelProcessing 已接线；真实差分见第 4、5 节 |
| 输入（8） | `click_element`、`click_at`、`input_text`、`press_key`、`select_option`、`hover_element`、`check_element`、`drag_element` | page-tools、DOM/CDP；已有实现，修饰键坐标路径仍拒绝 |
| 上传/视口/导航（6） | `upload_files`、`scroll`、`wait`、`wait_for`、`navigate`、`go_back` | page-tools、navigation；当前恢复/取消语义待差分 |
| 跨页/子代理（3） | `open_tab`、`spawn_sub_agent`、`cross_page` | runtime/research/state tools；`resourceRefs` 资源范围门禁已接线，真实生命周期差分待验 |
| 页面编辑（6） | `add_element`、`remove_element`、`set_style`、`inject_css`、`create_ui`、`run_js` | page-modification、enhanced-control；开关、权限、目标复检待差分 |
| 标注（1） | `manage_annotations` | 工具名相同但 action 和模型已替换，不是已对齐 |
| Agent Home（1） | `agent_storage` | 已接线；与页面 storage、Server fs、Native Companion 分开，真实 provider 差分待验 |
| 联网（4） | `web_search`、`web_extract`、`fetch_url`、`search_magnet` | research tools/AnySearch/Server；已有实现，限额、错误和回退待差分 |
| 浏览器/观测（6） | `download_file`、`manage_cookies`、`notify_user`、`copy_text`、`console_logs`、`network_log` | Chrome adapters；已有实现，默认行为/权限/错误待差分 |
| 截图/文件/校验（4） | `take_screenshot`、`create_file`、`verify_html`、`verify_js` | capture/artifacts/sandbox；已有实现，实际像素与脚本隔离待差分 |
| 记忆/扩展（4） | `save_skill`、`manage_skills`、`memorize`、`manage_memory` | memory/skills/customization；scope、批准内容和恢复待差分 |
| 状态/变量（5） | `global_store`、`memo`、`var_save`、`var_load`、`var_clear` | state tools/IndexedDB；已有实现，恢复控制消息需重验 |
| 运行辅助（4） | `get_mouse_activity`、`compact_history`、`storage`、`update_agent_status` | 状态 notebook 已实现，不再沿用旧文档“缺失”；压缩/权限待差分 |

撤下的是上游公开工具 `annotate`、`manage_reading_aids`，不是删除用户可见的高亮、注释、翻译、解释功能。应将其入口统一调用 AnnotationService；完成切换后清理旧公开定义和重复写入路径，不长期保留兼容别名来制造双数据源。

源码：U `TOOL_DEFS_BASE` 16000、`rebuildToolRegistry` 22052；扩展 [tools.ts](../apps/extension/src/features/agent/tools.ts)、[research-tools.ts](../apps/extension/src/features/agent/research-tools.ts)、[reading-aid-tools.ts](../apps/extension/src/features/agent/reading-aid-tools.ts)。本文 U 均指第 1 节 userscript 指纹，行号是定位辅助，函数名为主要索引。

### 3.2 工具策略与子代理

- U `SUBAGENT_READ_TOOL_NAMES`（21945）现包含 `resolve_text`、`agent_storage`；`agent_storage` 在子代理 schema 中仅保留 list/get，移除写入字段，并须由执行器再次拒绝 put/delete。
- U `llm_process`、`read_result` 风险为 READ，输出为 `generated-data`；不能将模型生成内容提升为 trusted-status、控制消息或授权证明。
- U `manage_annotations`、`agent_storage` 静态风险为 PERSISTENT_WRITE，策略按 action 区分读写。扩展应复用现有 runtime 的等价风险映射、grant、撤权和 exact-call 校验，不开旁路。
- `llm_process` descriptor 采用参数驱动 timeout：默认 180 秒，最大 600 秒，外层另留 2 秒清理；普通固定 60 秒 timeout 会过早切断合法处理。
- tools schema 要保留嵌套 required、additionalProperties、const、pattern、上下界和默认值。工具名集合相同不代表合同相同；动态集合的稳定排序和请求预算应使用同一快照。
- `spawn_sub_agent` 当前公开 schema 已包含可选 `resourceRefs`（最多 32 项、单项最多 256 字符）；扩展在后台先按当前 target 的会话、documentId、pageKey 验证 opaque ref，再把已验证范围传入只读子代理。未传 refs 的子代理不能新建或读取页面资源，`get_page_html` 始终拒绝；该门禁已有 PageContent、page-tools 和 sub-agent 回归测试，真实 Chromium 生命周期差分仍待完成。

### 3.3 Apps Runtime 与连接合同（上游最新增量）

上游在 userscript 末尾新增了独立 Apps Runtime，位置约为 44,400–45,780 行；对应行为测试是 `tampermonkey.web-assist.apps-connections.test.mjs` 和 `tampermonkey.web-assist.apps-runtime.test.mjs`，本地夹具共 **25/25** 通过。它不是现有 `server` 动态工具或 Drive 备份的别名，必须作为新的受控能力域实现。

- Connector operation descriptor 必须同时声明 `appId`、稳定 `id`/`toolName`、标题/描述、输入/输出 schema、`requiredCapabilities`、`effect`（`read`、`local_download`、`write`、`trash`、`restore`）、`replay`（`safe_read`、`reconcile_only`）、`timeoutMs` 和 `prepare/execute/reconcile`。重复 operation ID 或 tool name 在注册阶段拒绝。
- Apps schema 只允许明确实现的 JSON Schema 子集（object、string、integer、boolean、array）；object 必须 `additionalProperties=false`，嵌套 schema、enum 结构相等性、required、长度/数值/数组上下界均需校验。schema 不能声明 credential、token、secret、authorization、confirmed、allowedConnectionIds、epoch、signal 等执行权限字段；输入和输出都要递归拒绝这些保留键。
- 连接持久化把 credential 与公开投影分离。公开投影只能暴露 `id/appId/label/accountId/accountLabel/workspaceId/authProfileId/grantedScopes/enabledCapabilities/epoch/status/timestamps`；credential、access token、refresh token 和 client secret 不能进入 discover、日志、备份或页面消息。连接最多 20 个，OAuth profile 最多 20 个，并有分别 32 KiB/16 KiB 的 UTF-8 上限。
- Drive OAuth 授权 attempt 绑定 profile、connection、epoch、mode、redirect、state 和 PKCE verifier，10 分钟过期且一次消费；回调须精确匹配 redirect origin/path、state、完整 scope 和 Drive `permissionId`。连接刷新使用持久 ticket/choosing 锁，避免多个标签页同时刷新或断开后迟到提交复活旧凭据。
- `discover({appId?}, {allowedConnectionIds})` 只返回允许的 ready 连接和 capability 满足的 operation，结果按 ID/tool name 稳定排序。`reauth_required`、`disconnected` 或能力不足的连接不得暴露 operation。

Chrome 版已将这些合同拆到 `packages/contracts`，后台以 Zod/结构化错误验证；连接 credential 放 `chrome.storage.local`，授权 attempt 放 `chrome.storage.session`，OAuth 使用 `chrome.identity.launchWebAuthFlow`，刷新锁使用持久 ticket/choosing 与 epoch。Content/页面只收公开 projection 和 operation summary，不能直接读取 OAuth secret。Apps registry 日志在 prepare 前建立记录，保存 `targets + expected`；写操作必须由 ToolDispatcher 授权后执行，provider/取消/日志持久化异常进入 `needs_verification`。catalog 工具只有存在可用 Apps 连接时才暴露，reconcile 会按记录 connection、epoch 和子 Agent 资源范围 fail-closed。Drive 13 个 operation 已通过动态 resolver 接入；仍需把上游 25 个 Apps fixture 完整映射到扩展，并补真实 Chrome OAuth/多标签边界。

### 3.4 Client 0.50.0 Apps 再次对齐的实现状态（2026-09-15）

本轮只读取 `../web-assist-server`，不再使用历史 `../wuji-bot`。上游稳定读取为 Client `0.50.0`、Server `0.17.0`、userscript 49,165 行、55 个行为测试清单；指纹以本文件第 1 节和 `upgrade.md` 为准。扩展本轮修改集中在 `features/apps/{registry,connectors,tool-adapter}.ts`、Apps tests 和背景下载交付。

| 对齐点 | 本地实现 | 证据与限制 |
| --- | --- | --- |
| prepare/journal | 先创建唯一 operation record，再写入 `targets`、`expected`；日志拒绝 credential/token/secret，限制 200 条/1 MiB；reconcile 额外校验 owner 与 operation appId | Apps journal/registry tests；真实 `chrome.storage` 崩溃恢复未验收 |
| approval | `read` 可直接执行；`local_download`/写入/回收站/恢复要求 `ToolDispatcher` 在 guarded 路径提供 `approvalGranted`，直接 RPC 路径不能绕过写审批 | Registry/ToolDispatcher 定向测试；未做真实设置 UI 审批流程 Oracle |
| uncertain result | provider 异常、取消和结果日志无法持久化统一进入 `needs_verification`；`apps_reconcile_operation` 只读核实且不重放 | Registry reconcile tests；真实网络断开、Worker 重启和 provider 最终一致性未验收 |
| sub-agent scope | catalog 要求显式连接和资源范围；子 Agent 仅能看到 read + 匹配 `file`/`folder` operation；执行和 reconcile 再次检查具体资源 | Tool adapter/registry tests；真实跨页面子代理生命周期未验收 |
| Drive read | search/list/get/read/download；cursor 绑定 connection、epoch、query，文本按 UTF-8 有界读取，Workspace 文件使用 export | Connector tests；真实 OAuth、权限/限流错误和大型文件未验收 |
| Drive write | folders.create/upload/copy/rename/move/update_text/trash/restore；写入前快照/能力/父目录/内容 hash 预检，创建/复制写入 operation marker，reconcile 查询 marker 或比较目标状态 | Connector tests；真实 Drive API、ETag、网络重试和跨标签竞态未验收 |
| browser delivery | download 读取受限 bytes 后通过 `chrome.downloads` 保存；contentRef 从 ArtifactService 取值并绑定 connection/epoch | Background wiring + connector tests；真实下载 UI/用户取消未验收 |

因此 Apps 的静态合同和本地单元闭环已明显超出此前“仅 4 个 Drive 读取操作”的记录，但仍不能写成 100% 功能/UI 对齐。当前扩展全量 Vitest 为 150 个文件、1221/1221 用例通过；Apps registry/adapter/connector/journal 为 18/18，archive v3 定向为 18/18。未完成项包括上游 25 个 Apps fixture 的逐案扩展映射、真实 Google OAuth/Drive API、真实 Server fixture、Chromium 多标签与视觉 Oracle，以及完整双运行时行为差分。

## 4. PageContent 与资源引用

源码：U `createPageResourceStore` 12831 附近、`pageCapabilityPageKey` 13002、`createPageContentService` 13052；扩展实现位于 [page-content.ts](../apps/extension/src/content/page-content.ts)、[page-tools.ts](../apps/extension/src/features/agent/page-tools.ts:527) 和 content executor。

### 4.1 目标合同

| 入口 | 当前上游合同 | 扩展必须实现 |
| --- | --- | --- |
| `get_page_text` | scope=main/selection/element/page，segment=block/paragraph/sentence；element 用 idx 或唯一 selector | 已加载可见内容扫描，排除助手、隐藏/编辑/密码等区域，保留文本到 DOM 的精确映射 |
| 文本分页 | 默认 12,000、最大 32,000 字符；续页只传 cursor；输出 snapshotRef、textRef、complete、coverage、unsupportedKinds | `PageContentService` 已实现分页、snapshot/cursor、coverage 和 4 MiB/32 MiB 资源上限；同 cursor 稳定性与导航生命周期待 Chromium 差分 |
| `resolve_text` | snapshotRef + 最多 100 个 query；每项 id，quote/slice/merge/element 四选一 | 已实现 quote/slice/merge/element、withinTextRef、重复 ambiguous 和 grapheme 边界校验；复杂跨节点/动态 DOM 待差分 |
| slice/merge | UTF-16 半开区间、grapheme 边界；merge 只接受真实相邻引用 | 中文、emoji、跨 inline 节点、句子/基础块偏移转换都可往返 |
| element target | idx 或唯一 selector，限定已读取范围 | 零匹配、多匹配、越界、过期分别拒绝；不能让任意 selector 绕开 snapshot 范围 |
| 资源生命周期 | page_snapshot/text_range/element/model_result/annotation_plan；默认 TTL 30 分钟、总预算 32 MiB | 绑定 ownerConvId、documentId、严格 pageKey；保留/释放、驱逐、过期和重建规则 |

上游扫描另有限额：快照文本 4 Mi 字符、payload 16 MiB、节点 50,000；达到限制必须返回可解释 coverage，不能声称读取完整网页。当前明确 unsupportedKinds 为 iframe、shadow_root、canvas。Chrome 增强可以另行覆盖 frame/open shadow，但不能把既有 DOM 快照支持直接当作新 PageContent 已支持。

### 4.2 MV3 落点和验收

1. 在共享 contracts 定义快照、范围、cursor、coverage、错误；DOM 扫描和 Range 留在 content document，后台只保存可序列化描述与权威身份。
2. 复用 DocumentRegistry 和当前工具目标，将 Chrome documentId 与应用 documentId 显式映射。严格 pageKey 保留 pathname/search/hash；剥离传输字段应走既有受控解析，不能泛删业务参数。
3. 同文档 DOM 变化允许按证据重定位；刷新、SPA pageKey 切换、Tab 关闭、会话切换和资源过期后的旧引用应失败。跨 Worker 重启不可假装内存 Range 仍存在，应要求重读。
4. 测试分页拼接无缺漏、隐藏祖先、contenteditable、助手 Light DOM 高亮内原文仍可读、重复 quote、错误上下文、跨节点句子、非相邻 merge、越权 owner、过期/驱逐、取消清理。
5. 来源文本属于不可信页面数据；引用只证明归属和范围，不是页面操作权限。

## 5. ModelProcessing：无工具数据处理

源码：U `getModelProcessingConfig` 14211、`createModelProcessingService` 14249、`process` 15734、`readResult` 15942、`completeModelProcessing` 29518；[上游行为用例](../../web-assist-server/userscript/test/tampermonkey.web-assist.model-processing.test.mjs)。

| 项目 | 必须对齐的行为 |
| --- | --- |
| 输入 | instruction、可选 context、1..20 个 items；每个 input 为显式 text 或 ref；不自行读取整页、其他会话或调用工具 |
| 执行 | joint 联合处理或 independent；独立模式并发最多 2，成功项不会因其他失败全部重做；内部最多 3 次尝试 |
| 模型选择 | default 为主模型，helper 复用 xlateModel；不同 helper 的未知窗口按 min(main, 8192) 保守预算，不凭名称猜窗口 |
| 输出校验 | 有限 JSON Schema，16 Ki 字符、深度 8、字段 100；不支持任意 JSONPath/脚本映射；无效 schema 在请求前拒绝 |
| 预算 | 默认输出 2048、最多 8192 tokens；预留输出后计算输入预算，超限返回 input_too_large；不静默截断待处理条目 |
| 幂等 | requestKey 绑定规范输入、引用内容、模型和配置指纹；同 key 异内容返回 idempotency_conflict；不宣称跨刷新持久幂等 |
| 生命周期 | 固定配置快照；配置变化停止后续调度；父 abort/总截止时间停止新请求、保留已完成项、释放引用租约 |
| 输出 | resultRef、逐项状态、counts、usage、partial/failed/cancelled；未知/重复 item ID 返回 protocol_mismatch，不按数组位置猜映射 |
| `read_result` | 可按 itemIds/fields 选择；默认 8000、最大 32000 字符，续页只传 cursor；大 value 用连续 json-fragment，输出始终不可信 |
| Annotation 连接 | 输入 binding.target 在运行时冻结；changesRef 从 resultRef 物化，不能接受模型伪造的内部目标身份 |

扩展已复用现有 Provider/SSE、AbortSignal、usage 与脱敏边界，新增内聚的 [model-processing.ts](../apps/extension/src/features/agent/model-processing.ts) 服务，结果使用带 TTL 的内存引用而非永久模型结果表。生产 `llm_process`/`read_result` 工具已注册；真实模型质量、长时取消和双运行时差分仍未验证。

验收包含：joint 缺项、重复/未知 ID、单项 schema 修复、independent 部分失败、配置中途改变、超预算不发请求、返回 resultRef 后分页、取消保留成功项、恶意字段名、prompt 注入保持数据等级；真实模型质量与结构验证分别记录。

## 6. 统一 Annotation V3、阅读辅助与 UI

源码：U `PA_SCHEMA_VERSION` 10250、`paNormalizePatch` 10512 附近、`createPageAnnotationRepository` 10591、`createPageAnnotationService` 11400、`createPageAnnotationRenderer` 12004。扩展已在 [annotation-v3.ts](../apps/extension/src/features/research/annotation-v3.ts)、contracts、renderer 与 `manage_annotations` 工具中提供统一模型；旧 `AnnotationRecord` 仅保留一次性导入路径。

### 6.1 数据和操作

| 维度 | 当前上游 | 扩展目标 |
| --- | --- | --- |
| 记录 | schemaVersion=3，id/pageKey、target、presentation、content、purpose/groupId、revision、时间、provenance | 扩展 contracts 与 `PageAnnotationRepository/Service` 已实现共享严格 schema；手工高亮、注释、翻译、解释的全入口切换仍待 UI 差分 |
| target/style | text 或 element；highlight/underline/outline/note；text 不用 outline，element 不用 highlight/underline | 校验组合，不把所有样式折叠成旧颜色 mark |
| 卡片内容 | title、sections、sources；最多 12 sections、卡片 16 KiB | 统一 Markdown/来源链接展示与安全过滤；不能只保留 translation/explanation 两个字符串 |
| 批次 | 最多 500 项、2 MiB；create/update/delete；更新/删除需要 expectedRevision | 单个 IDB 事务保存记录与 operation；冲突保留原记录 |
| 配额 | 每 origin 5000 条活动标注、10 MiB 预算；operation 历史也参与配额检查 | 明确 origin 与 page 配额范围，不沿用旧阅读辅助整集限制 |
| 撤销 | operationId、revision、tombstone、并发冲突 | 仅撤销仍匹配的操作，不能覆盖后来编辑；提供明确冲突和部分结果 |
| 持久化 | 上游 DB4 的 pageAnnotations/annotationOperations | 扩展按自己的数据库版本新增/迁移，不照搬 DB4 数字；清理旧双写路径 |

公开 action 为 `preview_batch/apply_batch/list/get/verify/reconcile/reveal/undo`；扩展 `manage_annotations` 已按该集合注册并接入 `changesRef`。

- `changes`、`changesRef`、`planRef` 严格互斥。apply 需要有效 requestKey（可来自冻结 plan）；同键异内容冲突。
- preview 冻结目标、内容、owner、document、pageKey。审批后重新预检；发生 DOM、revision 或内容变化拒绝旧计划。
- `all_or_nothing` 在预检存在失败项时不写；`ready_only` 只提交就绪项，并明确 skippedItems。不能从名称推导跨数据库/DOM 原子性。
- Repository commit 与 Renderer 分开：`saved: true`、`storage: committed`、逐项 render、operationId、counts；保存成功但渲染失败返回 partial，不误报全部失败而重复写入。
- 取消须标明提交前无变化或提交后已有记录。verify 验证存储、范围与 DOM 证据，不证明译文正确或视觉像素完全正确。

### 6.2 所有产品入口一起切换

U `getPageAnnotationRuntime` 8295、`commitPageAnnotationChanges` 25208、`addAnnotationFromRange` 25487、`deleteAnnotationById` 25536、阅读卡投影 26812 附近均需作为行为参考。

| 用户入口 | 当前扩展落点 | 对齐验收 |
| --- | --- | --- |
| 选区高亮/注释 | selection-toolbar、annotation-editor、annotations | Range 转精确 target；保存失败原文/列表不先变；颜色、编辑、删除、undo 一致 |
| Alt/Option 拖选解释 | hold-to-explain、PageAgentApp | 开关、取消、选区保留、助手 UI 排除、跨节点、重复文本、拖动后调用模型与 V3 落库 |
| 翻译/解释卡 | translation、reading-aids、inline-agent | content.sections、来源、展开/重试/复制、原文变化、锚点失效、持久恢复 |
| Agent 批量标注 | research-tools、reading-aid-tools | 统一 manage_annotations；预览/审批/批次状态/取消、verify/reconcile/reveal/undo |
| 资料/摘录列表 | ClipLibrary、AnnotationManager、clips | 页/站点范围、搜索、purpose/groupId、不同样式和多 section 投影、来源跳转 |
| Inline 问答关联 | research anchors、conversations | 保留会话引用；删除聚合一次；失效会话有状态，不重建重复持久记录 |
| 页面重绘 | annotation-renderer、reading-aid-executor | 与 PageContent 共用文本证据；重叠/嵌套、CSS Highlight 和 mark 回退、宿主重排/改文、卸载清理 |

新数据模型不能清空旧用户记录。迁移/导入只做一次有版本、可验证、可回滚的转换；成功后业务路径统一 V3。上游旧数据转换是必要导入协议，不代表扩展要长期保留旧工具别名。

## 7. Agent Home：持久文件服务

源码：U `createAgentStorage` 1822、`createStorageAdapter` 2680、`getAgentStorageService` 3237；扩展实现位于 [agent-storage.ts](../apps/extension/src/features/agent/agent-storage.ts)、[drive-adapter.ts](../apps/extension/src/features/agent/drive-adapter.ts) 和 background provider 接线；Server 参考 [storage-contracts.ts](../../web-assist-server/src/http/storage-contracts.ts)、[agent-home-repository.ts](../../web-assist-server/src/storage/agent-home-repository.ts)、[agent-storage-routes.ts](../../web-assist-server/src/http/routes/agent-storage-routes.ts)。

### 7.1 工具和 HTTP 合同

| 项目 | 当前合同/边界 |
| --- | --- |
| 工具 | agent_storage action=list/get/put/delete；provider=default/drive/server；defaultStorageProvider 与备份目标独立 |
| 默认目标 | 未配置明确返回 STORAGE_PROVIDER_REQUIRED；目标未就绪返回 UNAVAILABLE/UNSUPPORTED，不静默写到另一 provider |
| 路径 | Home 内相对路径，最长 1024；拒绝绝对路径、空段、`.`/`..`、反斜线、控制字符与保留 `.wa-meta.json` 后缀 |
| 内容 | text/plain 或 application/json；JSON 必须有效；单文件正文上限 30 MiB，按 UTF-8 字节计 |
| 分页 | list 默认 50、最大 100，recursive、path、cursor；cursor 最长 16 KiB，绑定查询且必须向前推进；目录和文件不同类型 |
| 条件写 | put 支持 ifMatch 或 ifNoneMatch=true，互斥；delete 可选 ifMatch，不接受 ifNoneMatch；不是所有删除都强制传 etag |
| etag | 工具文件 etag 为正文 SHA-256；Drive 远端条件更新另使用资源 ETag/If-Match，两者不能混用 |
| 返回 | list 为 entries/truncated/nextCursor；get 返回带分页字段的 file 含 content；put 返回 metadata；delete 返回 path/deleted |
| 导出与恢复 | 元数据扫描 16 MiB、正文导出/catalog raw 64 MiB、序列化 catalog 256 MiB；catalog 条目带 provider/path/contentType/content |

扩展 `get` 已按 UTF-16 code unit 支持默认 16,384、最大 65,536 的正文分页，并在 surrogate pair 边界回退/扩展；list 默认 50、最大 100。远端 provider 的文件响应会先校验 metadata，再由服务统一分页。真实 Server/Drive 的条件并发、租户隔离、取消和外部编辑仍待验证。

HTTP 相对 API 根路径：`GET /storage/files`、`GET /storage/files/export`、`GET /storage/file`、`PUT /storage/file`、`DELETE /storage/file`。与 `/fs/read`、`/fs/write` 的受限文件工作区不同；`agent_storage` 是 Client 内置工具，不依赖 Server `/tools` 额外下发同名工具。

### 7.2 扩展实现边界和验收

后台统一 provider adapter、连接代际、取消、路径、配额、错误和条件请求。Content UI 只拿脱敏状态；OAuth/Server 凭据仍在后台/受信任扩展页面。Drive 条件写、重复同名文件、分页元数据、读中修改/删除和外部编辑不能用本地 Map 模拟后宣称真实通过。

Server fixture 验证租户隔离、symlink/root confinement、并发仅创建、更新/删除冲突、sidecar 不一致、导出预算和 cursor；Drive adapter fixture 验证资源 ETag、412、重复路径、取消/目标变化和补偿回滚。真实 OAuth/Drive 验证另记，不能自动使用真实账号数据。

## 8. Archive v3、完整备份与恢复

### 8.1 三种格式必须分清

| 格式 | 当前状态 | 对齐结论 |
| --- | --- | --- |
| 上游 archive manifest v1/v2/v3 | Server 用 discriminated union 读取；v2 要求 agentStorage，v3 可选；新 Client 写 v3 | 扩展必须读取相应版本并转换，不只修改 version literal |
| 扩展 Archive v3 | `backup/archive.ts` 接受 version 1/2/3；`extension-archive.ts` 生成 v3 manifest、站点块和可选 Agent Home catalog，私有 portableBackup 作为扩展附加域 | 已具备本地 v3 结构与完整性校验；仍需 userscript 双向互操作证据 |
| 扩展 PortableBackup schemaVersion 2/3 | 自有 IndexedDB/设置导出格式，可包 AES-GCM 加密 | schemaVersion=3 不是 archive v3；加密封装也不等于上游 manifest |

扩展已支持 manifest v3、`annotationsV3`、Agent Home catalog、块哈希校验和缺块拒绝；当归档带有 `portableBackup` 时继续恢复扩展私有完整记录，否则按站点数据导入。v1/v2 的旧 annotations/translations 会转换为 V3 sections/purpose，恢复时清理旧双表与 operation 历史；归档列表在 UI 中先展示已校验的 manifest summary。当前仍不能宣称与 userscript 双向完整互操作：附件/Inline/任务的跨运行时字段转换、全局历史、真实跨 provider 补偿和真实 Server/Drive 仍待补齐。

当前站点分组会优先使用 Run URL，也会使用 `researchAnchors(kind=agent)` 的会话到页面绑定；没有可识别来源的会话不会被静默丢弃，而会写入 coverage limitation。扩展原始完整数据可能仍在私有 portableBackup 中，但上游可读视图和完整性声明仍需双运行时验证。

### 8.2 上游最新要求

源码：U `normalizePageAnnotationArchive` 2045、`createAgentArchive` 相关 v3 路径、`readCurrentSiteArchive` 2537、`createRemoteArchiveSnapshot` 3304、`backupAgentTo` 3410 附近；Server [archive-contracts.ts](../../web-assist-server/src/http/archive-contracts.ts)、[archive-repository.ts](../../web-assist-server/src/storage/archive-repository.ts)。

- v3 站点数据包含独立 `annotationsV3: {schemaVersion:3, annotations}`，不塞进 convData；只导出活动标注，排除 tombstone、operation/undo 历史和临时 refs。manifest 的 translations 计数必须为 0，统一计入 annotations。
- v1/v2 的旧 annotations/translations 必须通过明确转换导入；恢复 V3 会清理旧 operation 历史并原子写入恢复 generation，不能让旧 undo 操作作用于新数据。
- 服务端 capability 已是 `archive_v3`；Client 在任何 chunks 检查/上传之前预检 Server 是否支持 v3。Server 接受老版本不代表最新写入应继续使用 v1。
- 512 KiB UTF-8 chunk、SHA-256、part 字节数、唯一来源、known/missing 精确覆盖仍须校验。列表成功但某 manifest 无法读取不能静默吞掉。
- 大归档正文直写远端；GM 仅保留状态、指针、generation/协调信息。扩展可用 IDB 做明确限额的暂存，但不得重复永久保存全量序列化 archive 并伪装为必要协议。
- 备份目标严格；收集已配置 secondary provider 时，仅 UNAVAILABLE/UNSUPPORTED 可记录 coverage.limitations 后跳过，其他错误仍失败。
- 切换 Drive/Server 目标时，复制历史站点缺失块，使新目标可独立恢复；不能只有引用而缺正文。当前站点覆盖自己的最新数据，远端历史按来源选择。
- 全量包含 Agent Home catalog，并区分原 provider；恢复到同一目标出现同路径不同内容应冲突，不能默默最后一项覆盖。
- 上游新附件大于 20 MiB 会拒绝新增，避免只存 metadata；模型正文提取可有界，但归档必须保留获准附件的完整字节。

### 8.3 备份内容策略与恢复事务

| 对象 | 上游现状与扩展差异 | 后续要求 |
| --- | --- | --- |
| 模型 API key | 上游全量备份包含；扩展 portableSettings 去除 Provider/search secrets | 这是明确产品差异。建议受信任入口提供显式含密钥的加密导出；描述覆盖范围，未支持前不可声称完整等价 |
| Server/Drive 连接及备份目标 | 上游恢复保留当前连接/目标；扩展通用 replaceSnapshot 会应用已清空的 Server 设置 | 恢复时单独保护本机连接、身份与目标，别在恢复过程中断开 provider |
| 输入草稿 | 上游 localStorage 草稿明确排除备份；扩展 export.ts 导出 conversationDrafts | 可保留扩展本地持久草稿增强，但互操作归档排除草稿并说明 |
| 活动权限/运行控制 | 上游恢复关闭 fullAccess/resumePending/crossTabAutoRun 等 | 导入不重获 grant、不复活正在执行的任务；逐字段审查 approvalGrants/queueClaims/remoteOutbox 的恢复政策 |
| 原生扩展数据 | 源码索引/Overlay、权限记录等没有同名上游模型 | 放入明确的扩展附加数据域，提供不支持项说明；Overlay 默认停用，不冒充上游记录 |

上游恢复具有锁、generation、恢复前快照、跨 provider 文件补偿及失败锁保留。扩展已有 [import.ts](../apps/extension/src/features/backup/import.ts) 的同实例队列、原子 `restoreSnapshots` claim、IDB 活动 Run 检查和设置失败补偿；归档恢复也保存前置 PortableBackup，回滚无法确认时保留 `rollback_pending`。这不等于所有后台写入口、真实跨 provider 外部文件和所有 Worker 重建场景都已完成验收。

目标流程：只读获取/校验 manifest 与块 → 选择版本/展示覆盖与差异 → 用户确认具体恢复 → 获取持久门禁并保存前置快照 → 写入数据与受控设置/Agent Home → 清理运行授权 → 提交 generation → 释放锁。失败补偿无法确认时保留恢复证据和锁，给出“状态不确定”，不能提示已回滚。

“解除恢复锁”须有专门诊断和用户操作，不可因超时自动解锁让两批写入并行。IDB 与 chrome.storage、Drive/Server 不可能形成一个通用 ACID 事务；应实现可恢复的补偿协议并在文档与 UI 中准确表述。

### 8.4 跨站历史

以当前上游 `archive-history.test.mjs` 和归档读取入口为 Oracle：按 provider/snapshot/origin 浏览、会话正文搜索、附件读取、缺块/离线/不支持版本提示、来源跳转。预览不能覆盖当前会话、激活任务或恢复授权。扩展中央 IDB 可减少油猴跨 origin 收集限制，但远端快照的只读历史仍需要明确入口和数据转换。

## 9. 设置与全部 UI 面

### 9.1 设置字段变化

AST 对比旧 0.44.2 的 DEFAULT_CHAT_SETTINGS：

| 字段 | 最新状态 | 扩展调整 |
| --- | --- | --- |
| defaultStorageProvider | 新增，空/drive/server；空表示显式选择 | 新增后台 canonical 字段与状态投影；与备份目标独立 |
| archiveBackupProvider | 新增，空/drive/server | 一个备份目标，切换时失效旧任务与预览 |
| archiveAutoBackup | 新增，默认 false | 一个数据变更自动备份开关，Drive/Server 共用 |
| driveAutoBackup、serverAutoBackup | 从上游默认字段移除 | 扩展 services.drive.autoBackup 不能代表新统一设置；切换后删除重复控制路径 |
| driveBackupSecrets | 从上游默认字段移除 | 上游已改全量包含模型 key；扩展按第 8.3 节明确加密/内容策略 |
| maxConversations | Client 仍保留，默认 10000，降低并删除前确认 | 不要因为 Server 移除 retention 配置就删除 Client 会话上限 |
| fullAccessEnabled | 上游仍有，默认 false | 不等于 Chrome 权限；现扩展 executionMode/grants 与它并非同一字段，需语义映射 |
| 其他设置 | 模型、helper/vision、站点覆盖、压缩、steering、快捷键、阅读开关、密度等仍需逐项差分 | 不用“字段未变”替代默认值、禁用、保存失败和恢复验收 |

### 9.2 设置交互具体目标

U `SETTINGS_CATEGORIES` 39645、`refreshSettingsDiscovery`、`refreshAutoSteeringControls`、`bindArchiveUi`、设置模板 42729 起：

- 分类为概览、模型、Agent 与安全、交互、扩展、任务、服务与备份；搜索、显示高级、分类导航、sticky discovery bar 与窄屏布局要联动。隐藏元素不能继续参与焦点和菜单。
- Auto Steering 关闭时禁用子控件并保留值；网站覆盖编辑须明确本站/全局，未确定保存范围不能显示为已完成保存。
- 备份中心先选目标，提供自动备份、立即备份、状态/覆盖、恢复版本选择、manifest 数量预览和失败恢复锁状态入口。第一次恢复只读列表、默认最新，选择和确认后才写；当前 UI 已覆盖归档 manifest，传统加密备份仍不能在不解密的情况下预览。
- Server 和 Drive 改为可折叠连接详情与摘要状态；Agent Storage 默认目标与备份目标独立。旧“同步配置到 Server”按钮不能继续调用已删除路由。
- 临时连接/测试结果用 Toast；持续配置/备份状态保留摘要。当前上游仍有 autosave bar 的持久失败/待确认状态，不能依据旧记忆把所有状态文本删除。
- 错误 Toast 当前无 action 默认 8 秒，有 action 默认持续；显式 duration/persistent 仍需核对。扩展应对照 `notify`，不能简单把所有错误一律永久显示或一律 8 秒关闭。

### 9.3 UI 对齐矩阵

| UI 面 | 扩展入口 | 当前判断与必须验收 |
| --- | --- | --- |
| FAB/Main | PageAgentApp、ChatShell、panel-geometry | 已有；尺寸、图标、拖拽/缩放、运行/收起/通知、视口恢复逐态对齐 |
| 消息/Composer | MessageList、Composer、AttachmentTray、SafeMarkdown | 已有；reasoning/tool 卡、编辑/重生成、队列、发送/停止、草稿/附件、空响应和流中断 |
| Inline | research/inline-agent、PageAgentApp | 已有；与 Main 并行/避让、窄屏单 Shell、共享运行状态、选区锚点、失效会话 |
| 阅读/标注 | research/* | V3 明确缺口；新样式、sections、来源、重译、原文变化与撤销 |
| 资料/任务/历史 | ClipLibrary、ConversationMenu、RunList | 已有本地面；全局远端快照浏览和数据投影待补，不能等同于当前站点资料库 |
| 同页设置 | SettingsShell、public routes | 已在 Shadow Overlay；仅公开设置子集，无法覆盖新完整设置工作流 |
| 完整设置 | SettingsView、ProviderForm、ServerView、DriveView | 已有旧版本 UI；新版分类/服务折叠/统一备份/保存反馈待更新 |
| 内部 Overlay | ui-root、use-managed-dialog、SafeMarkdown | root-aware 焦点和滚动锁已有；Lightbox、嵌套 modal、Escape、Tab 循环、焦点恢复仍需真实验收 |
| Tab 状态 | notifications/tab-status.ts | 前缀去重缺失；当前用生成图标替换原 favicon，上游是在原图上叠加徽标；还有视觉差异 |
| Toast/通知 | page-toasts、run-notifications | 去重/动作/消失时机/失败恢复、reduced-motion、可访问性；Chrome 通知作为额外入口 |

所有截图应由当前同一数据 fixture 驱动上游与扩展。DOM 类名、实现框架不同不要求逐字相同，但可见内容、布局、状态、键盘和鼠标行为需要对应；Chrome 特有设置单独验收。

## 10. 运行时、恢复及其他仍需保留的能力

| 域 | 最新审阅发现/目标 | 扩展落点与验证边界 |
| --- | --- | --- |
| 上下文压缩 | toolsSnapshot 与估算/请求共用；每轮重算完整预算；保存目标压缩失败原因；手动压缩租约竞争需防护 | agent/workflow、agent-core；使用当前 compact/runtime-loop 用例，不能沿用旧绿灯 |
| Steer/control | canonical user ID 去重；状态参考之后注入最新 steering；恢复 var_store 通过 task-state-resume/navigation-resume control | 检查现有 prompt-envelope、runtime-recovery，避免写成普通 user 历史或删除字面相似消息 |
| 消息保留 | `normalizeAgentMessages` 不应误删用户写的环境提示样式文本 | 对照当前生产函数与 run-context/inline-core 等样本，回归用户原文完整性，避免按字符串前缀删历史 |
| 请求准备失败 | 模型请求前失败也必须持久错误；未发主请求的 pending/queue claim 不被误晋级吞掉 | run-queue、workflow、runtime-recovery；失败后输入/队列可恢复 |
| 草稿 | 上游按 origin/会话持久；单草稿 256 Ki 字符、站点总 1 Mi 字符、64 项索引/LRU；发送/新建/删除/压缩等生命周期 | 扩展 IDB 草稿可保留；本地容量与清理、Main/Inline 隔离及备份排除需差分 |
| Provider/SSE | OpenAI-compatible、reasoning/tool 增量、空响应、超时、网络错误、retry/取消、usage | agent-core/providers；新增 ModelProcessing 接入相同受控底座 |
| Agent Status | merge/replace/clear、focus/todo/recent/counters、expected_revision、不可信预算投影 | agent-status-tools 与事务已存在；上游 expected_revision 仅内存比较，扩展事务为增强，不可降级 |
| Lease/最终保存 | 单会话写权、续租/失权/取消、最终保存与失败重试、Worker 启动恢复 | supervisor/workflow/repositories；不重放可能已提交的外部副作用 |
| 自动继续/反思 | Judge、最大次数、成功后继续、用户停止优先、失败记忆默认 site | auto-steering-context、failure-reflection；行为及错误投影待差分 |
| 跨 Tab/导航 | 同源/跨源恢复、wait/close_on_done、pending/accept/终态、取消 | Chrome Tab/document 持久任务可替代 GM 信箱；语义需一致 |
| 任务/插件/Skill | 周期/一次任务、页面插件事件、权限 epoch、重启 reconciliation、配置/工具更新失效 | runtime/plugins/scheduler/customization；新归档不可恢复旧执行授权 |
| 文件/附件/截图 | 完整文件字节与模型摘要分离，敏感值脱敏，截图标尺和视觉模型回退 | artifacts/capture/download；补 20 MiB 边界和跨运行时附件恢复 |
| TTS | 选区与工具共用 Server Edge TTS、provider 回退、取消 | audio/tts 已统一；真实音频/自动播放策略仍需验收 |
| Remote Control | agent.run、agent.steer、tab.open_run；客户端/执行 token、seq、accept、取消和 outbox | remote-control/* 已有；不把归档会话读取当成新 Remote action |

上游设计/计划文件不是已实现事实。例如待实现的 FAB 动效或上下文候选提交计划，必须核对当前生产入口后才纳入“已实现上游能力”，不能因文档标题而扩张承诺。

## 11. Server 与本仓库服务的对齐

### 11.1 最新端点与消费方

以下均相对于配置的 API 根路径；method 和请求/返回 schema 应从当前路由与 OpenAPI 固定，不自行猜路由。

| 端点族 | 上游 0.17.0 | 扩展/本地 Server 调整 |
| --- | --- | --- |
| 健康/能力 | GET health/live、health/ready、health、tools、metrics | live/ready 与鉴权业务健康分开；capability 使用当前列表 |
| 抓取/文件 | POST fetch、fetch-batch、fs/read、fs/write | 扩展已有；保留公网抓取验证、租户隔离、配额、取消与脱敏 |
| TTS | POST tts/edge | 已有客户端适配；真实音频行为待验 |
| Agent Home | GET storage/files、storage/files/export、storage/file；PUT/DELETE storage/file | 扩展与本仓库 Server 缺新链路，见第 7 节 |
| Archive | POST backups/chunks/check；POST/GET backups/chunks/:hash；POST/GET backups/snapshots；GET backups/snapshots/:id | 扩展现有传输需升到 v3/数据转换；本仓库 Server 未实现该完整端点族 |
| VPS | POST vps/exec、vps/approvals/:approvalId/approve、deny | 扩展有两阶段审批；本轮不执行真实 shell，隔离 fixture 校验绑定/过期/清理 |
| Remote | tasks 创建/详情/cancel/accept/event；clients/pull/disconnect；WebSocket | 协议版本仍 1，action 集合仍 3 个；逐结构差分，不仅比较版本号 |
| 已移除 | config dump/load；state dump/load；conversations dump/get/search；旧 revision store | 删除旧 UI/RPC/config 转换依赖及本仓库过时合同，不向新 Server 加回旧路由 |

当前 health 基础 capability：`fetch/fetch_batch/fs/tts/remote_control/agent_home_v1/archive_v3`；仅 VPS 开启且 judge available 时增加 vps。动态工具仍是 server_info/server_fetch/server_fetch_batch/server_fs_read/server_fs_write/tts，满足条件时追加 server_shell；不把 agent_storage 错计入 Server 动态工具。

### 11.2 服务职责决策

推荐以 `../web-assist-server` 为权威 Server，实现端通过共享协议与隔离 fixture 对齐。当前 `apps/server` 仍声明 config/state/conversations，并缺少新 Agent Home、归档等能力，不能通过改 package 版本伪装一致。

后续应选择并明确一种维护方式：完整同步本仓库 Server；或将其明确收敛为测试/开发辅助，产品使用权威上游。任何删除部署入口或服务模块必须先梳理调用和运行用途。本轮只记录决策点，不删除现有服务。

Companion 是可选 Native Messaging 能力，独立提供本地文件/TTS/加密备份；它不等价于 HTTP Agent Home/归档，也不能掩盖 Server 合同缺失。

## 12. Chrome 原生增强与 Shadow DOM 边界

### 12.1 单页面 UI Root

已有 WXT open Shadow Root、`platform/ui/ui-root.ts`、root-aware 焦点/Overlay 和同页 SettingsShell。目标是复用这些实现，而非重新机械替换 document.getElementById。

```text
页面 document
├─ 原文、高亮/锚点、用户要求插入的页面内容（Light DOM）
└─ Web Assist host
   └─ open ShadowRoot
      └─ .wa-root
         ├─ Main / Inline / 阅读卡 / 选区工具条
         ├─ SettingsShell
         └─ Overlay：菜单 / Lightbox / 预览 / 确认 / Toast
```

- React 优先 refs/state/context；必要命令式 `$ui()` 只查当前 root，不自动回退 document。页面采集/标注查询走页面上下文。
- Shadow 阻断普通宿主选择器，但继承、自定义变量、rem、host 样式/zoom/transform 仍须防护和压力测试；不能声称所有宿主影响都已消失。
- `composedPath()` 判定助手事件；deep active element、焦点恢复、modal stack、inert、scroll lock、IME/粘贴/拖拽统一处理。
- open root 不是秘密容器。页面设置只暴露脱敏 projection；完整凭据/Chrome 权限编辑保留受信任扩展 origin，必要时在同页壳中使用受控扩展 iframe。不可为视觉相同把完整 secrets RPC 放给 content sender。
- Side Panel、Options 属于不同 document，不可能共享页面的同一个物理 root；共享组件和 canonical 数据即可。

### 12.2 Tabs、源码、可信输入

| 增强 | 当前实现与可继续升级 | 准确边界/验收 |
| --- | --- | --- |
| Tabs/Windows/Groups | browser-control 已有 query/create/update/move/pin/mute/discard/group/截图等；activate 已聚焦目标窗口；可补 zoom、窗口状态、组折叠、sessions.restore | tabs 权限不是所有注入能力的开关；windows/tabGroups/sessions 独立；Tab ID 不跨重启永久有效 |
| 源码工作区 | DOM/HTML/JS/CSS/Network、Artifact/索引/Overlay 已有；collector 限 200 资源、单项 1 MiB、总 8 MiB | DOM 不等于原始 HTML；源码不等于原工程；sourceMappingURL 目前只发现，完整 map 内容/映射和跨 target 仍欠缺 |
| frame/Worker | CDP session/target 已有基础；新 PageContent 可设计 frame/open-root 扩展 | host permissions、跨进程 frame、独立 Worker 必须逐目标采集；权限或资源不可用需明示 |
| 页面编辑 | CSS Overlay 可移除；JS Overlay 可停用 | 删除 JS Overlay 不回滚已执行 DOM/网络/状态副作用；原服务器文件不被浏览器本地改写 |
| 可信输入 | chrome.debugger → CDP Input 已接元素/文本/键盘；修饰键坐标在 trusted-input.ts 明确拒绝 | isTrusted 是浏览器维护属性，dispatchEvent/普通 click 不会因扩展或 MAIN world 自动变 true；CDP 走输入管线，仍需验证真实页面效果 |
| 后台可靠性 | IDB、chrome.alarms、offscreen、中央工具授权可减少油猴限制 | MV3 Worker 会休眠；不能依赖常驻内存/定时器；任务恢复必须校验持久身份与副作用 |

可信输入继续覆盖修饰键、滚动、遮挡、缩放、frame、导航/撤权/DevTools 冲突，并记录实际 backend/target/effect。不能保证所有用户激活、系统弹窗、反自动化或网站业务校验可通过；不修改网页 isTrusted 检查来伪造成功。

## 13. 后续实施顺序与验收清单

### 13.1 可执行工作包

| 阶段 | 工作包 | 依赖和交付 |
| --- | --- | --- |
| N1 | A01：更新审计提取规则、当前源码/测试/路由账本 | 修复 clipReliability 等旧实现标记；已删除文件明确记录 retired；新块保持 unverified，不批量改 verified |
| N2 | A02：PageContent/ResourceStore、共享身份和引用 schema | N1；生产 get_page_text/resolve_text + 页面命令 + lifecycle fixture |
| N3 | A03：Annotation V3 repository/service/renderer | N2；旧记录转换、批量事务/撤销、所有 UI 入口切换、移除旧工具 |
| N4 | A06：ModelProcessing/read_result | N2；Provider 共用底座、受限 schema/预算/并发/取消；与 N3 changesRef 接线 |
| N5 | A05/A07：新 Server 合同与 Agent Home adapters | N1；移除 config 同步链，provider/条件写/只读子代理，明确 apps/server 职责 |
| N6 | A04：Archive v3 互转、恢复门禁与全局历史 | N3 + N5；userscript↔extension 双向 fixture、跨存储补偿、完整附件/coverage |
| N7 | A08/A09/A10/A11：新设置/UI、运行时回归与标题修复 | 核心服务可用后接生产入口；保留普通设置/秘密编辑域边界 |
| N8 | A12：真实 Chromium、双运行时/视觉/Server 集成及原生增强 | 各域合同通过后执行；失败逐项修复并重验，清理临时产物 |

这是详细对齐规格的实施建议，不是本轮已执行或用户需重新批准的清单；本轮请求是文档审阅。旧任务 T3/T5/T6/T8/T9/T10 的未闭环项均并入上述阶段，未作完成处理。

### 13.2 验收用例矩阵

| 验收组 | 最低场景与证据 | 上游测试参考 |
| --- | --- | --- |
| 工具合同 | 全部 59 定义、schema、默认值、surface、风险、trust、timeout、撤下工具；main/read_only/subagent/page-ui、未知 Server 工具 | tool-runtime、tool-policy |
| 页面引用 | scope/segment/cursor、长文、隐藏祖先、跨节点、重复 quote、emoji/slice、merge、过期/owner/document/pageKey | page-content |
| 标注 | 批量预检、ready_only/全拒绝、并发 revision、幂等、撤销冲突、保存成功渲染失败、取消、刷新持久/重绘 | annotations-v3、reading-aids、clips |
| 模型处理 | joint/independent、部分失败、schema/protocol mismatch、helper 预算、配置快照、超时、取消、分页、数据注入 | model-processing、llm-transport |
| Agent Home | Server/Drive list/get/put/delete、cursor、目录、path、JSON/配额、etag/412、并发 create、租户/越界、导出补偿 | agent-storage；Server storage/http 用例 |
| Apps Runtime | 有限 JSON Schema、reserved key、连接公开投影、discover capability 过滤、OAuth PKCE/state/epoch、refresh lock、duplicate operation | 新增 extension Apps fixture；对应上游 apps-connections/apps-runtime |
| 归档互操作 | Client v1/v2/v3 → 扩展、扩展 → 当前 Client；完整消息/Inline/附件/标注/任务/Agent Home；缺块/哈希/计数/来源错误 | archive-v3、archive-integration、archive |
| 备份生命周期 | v3 capability 失败前零上传、secondary unsupported、目标切换、复制历史块、并发备份合并、自动调度、取消 | archive-integration、Drive fixture |
| 恢复 | 预览零写入、确认后锁、跨 DB 连接/Worker 门禁、设置失败补偿、快照前失败、部分远端写入、回滚失败保留锁 | archive-integration；本仓库 backup/import |
| 全局历史 | provider/快照/站点、搜索、附件、只读、离线/缺块、不执行恢复任务 | archive-history |
| 运行时 | 手动/自动压缩、固定 tools 预算、lease race、准备失败 claim、字面用户消息、steer 去重、停止/重试/恢复 | compact、runtime-loop、run-context、nav、draft |
| Chromium UI | Main/Inline/阅读/资料/任务/设置/备份/Lightbox/Toast，桌面/窄屏，键鼠/IME/粘贴、嵌套焦点、宿主 CSS 压力 | 两运行时同一 fixture 的截图、几何、事件和数据断言 |
| Chrome 增强 | CDP trusted 事件加真实 click/input/default effect；跨窗口；源码/map/多 target/Overlay；撤权、导航、Worker 重启 | 当前原生 E2E 与新增隔离页面 fixture |

上游测试文件是参考语料，不能直接将其通过次数记为扩展通过。模拟 Server/Drive 与真实连接分别记录。真实 Server fixture 应运行当前上游应用与协议，不只用自写返回固定 JSON 的路由替身。

### 13.3 本轮实际执行与未执行

| 检查 | 本轮结果 |
| --- | --- |
| 两仓库版本、Git 状态、源码/测试指纹 | 已读取；初始均干净 |
| TypeScript AST 静态注册集合/默认设置差异 | 59 内置；新增 4、撤下 2；新增设置 3、移除设置 3 |
| `node scripts/audit-upstream-alignment.mjs` | 通过当前稳定读取：Client 0.50.0、Server 0.17.0、59 个工具、55 个行为测试；真实行为仍需双运行时差分 |
| `node scripts/audit-upstream-source-ledger.mjs --allow-incomplete` | 通过结构与指纹检查：Client 49,165 行、Server 38 个文件、覆盖率 100%；90 个区块中 69 个仍为 `unreviewed`，严格模式按设计未通过 |
| `node scripts/generate-upstream-surface-index.mjs --check` | 通过；`docs/upstream-surface-index.json` 已按当前 Client/Server 重建 |
| 文档路径、差异与空白检查 | 3 份文档的 33 个本地链接目标存在；`git diff --check` 通过；仅修改本文、upgrade.md 和历史执行记录的说明 |
| 业务单测/全量构建 | 扩展类型检查通过；扩展 144 个文件/1196 个用例、contracts 46/46、agent-core 77/77、server 49/49、companion 26/26、scripts 29/29 通过；`git diff --check` 通过 |
| Chromium/视觉/真实模型/Drive/Server | 本轮未完成真实差分；仍受隔离 Chromium、OAuth、上游 Server fixture、模型质量和视觉 Oracle 边界约束 |

### 13.4 本轮 CR 修复（2026-09-14）

本轮按本文件的 Agent Home、Archive 和 Server route 合同补齐了以下实现，并保留真实集成验证边界：

- Server storage route 复用 `AgentStorageListPathSchema`、`AgentStoragePathSchema` 和 `AgentStorageContentTypeSchema`；`ifMatch` 限定为 64 位十六进制，条件写互斥，非法输入在 RPC 边界拒绝。
- Archive 会话分组除了 Run target，还读取 `researchAnchors(kind=agent)` 的 `conversationId/pageKey`；无来源或多来源会话写入 coverage limitation。新增无 Run 页面绑定会话回归，验证站点正文确实包含该会话。
- `packages/contracts/src/agent-storage.ts` 集中定义文件、metadata、list/get/put/delete、catalog 和 adapter 输入输出类型；背景 Server adapter 与 Drive adapter 在边界进行 Zod 解析。
- Drive adapter 使用正文 SHA-256 作为业务 etag，同时把正文和 sidecar 的 Drive 资源 ETag 传给 `If-Match`；重复路径、sidecar 不一致、未标注读取错误、部分删除和回滚不确定性均返回可判别领域错误。sidecar 下载阶段只有显式 `NOT_FOUND` 才按缺失处理，其他 provider 错误原样传播；DriveClient 下载也拒绝重复 exact-name 资源。
- Model Processing 的内部控制流使用 `ModelProcessingError.code`，不再用裸 `Error.message` 分派 `stale_ref`、`schema_invalid` 和 `protocol_mismatch`。
- 上游当前稳定读取为 Client 0.50.0 / Server 0.17.0；userscript 为 49,165 行、55 个行为测试文件，Client SHA-256 为 `56312f21d19478fd6c40a50a828b48a79b935b5e5919e867da42a182c1cba826`，行为清单 SHA-256 为 `4ea0c88589831a098c5ef92ef8752a0acf27974bdcb62a0da87f416010df9d2e`。扩展已实现 generic Apps registry、公开连接投影、受限 Schema、Drive OAuth 与动态 ToolDispatcher 接线；完整上游 fixture 映射和真实 OAuth/Drive 仍待验收。

本轮新鲜证据：扩展类型检查通过；Server routes、Archive、Agent Storage、Drive adapter、Drive client、Model Processing 定向测试共 **6 个文件、31 个用例通过**，包含 sidecar provider 错误传播回归；随后 Drive/Agent Storage/Archive 复跑 **3 个文件、17 个用例通过**；`git diff --check` 通过。上述是本地单元/fixture 证据，不等于真实 Chromium、OAuth/Drive API、上游 Server 互操作或 100% 功能/UI 对齐。

旧执行记录中的 57/69 Chromium、单测数量和 trusted 元素输入结果只属于 2026-09-11 的旧基线。不得用它们宣称本轮全面对齐，也不能把本轮审计失败描述成测试通过。

## 14. 文档维护与清理

- `docs/alignment.md`：唯一当前综合规格，本轮直接更新，没有创建 alignment-xxx 中间报告。
- `docs/alignment-execution.md`：历史执行证据，不是临时文档；今后新增结果明确日期、基线、范围，避免旧成功覆盖新差异。
- `docs/upstream-source-ledger.json`、`docs/upstream-surface-index.json` 及对应 matrix：审计输入，不能作为冗余删除；本轮已按 Client 0.50.0 / Server 0.17.0 重建，但 ledger 的 69 个未审阅区块仍阻止严格完成声明。
- 上游工作树仍有未提交修改；本轮两次稳定读取一致。任何后续 Client/行为测试/Server 源码变化都必须重新生成 index/ledger 并更新 Oracle 指纹，不能手工保留旧哈希。
- `upgrade.md`：原生增强与平台差异，最新节优先，旧版本描述仅作历史，不继续宣称旧 Server 路由可用于当前上游。
- 调试临时脚本、日志、截图差分、浏览器 profile、fixture 进程在验证完成后按本次创建清单清理；保留正式测试与必要基线。当前文档审阅没有创建这些资源。

官方能力参考：[Tabs](https://developer.chrome.com/docs/extensions/reference/api/tabs)、[Scripting](https://developer.chrome.com/docs/extensions/reference/api/scripting)、[Debugger](https://developer.chrome.com/docs/extensions/reference/api/debugger)、[Event.isTrusted](https://developer.mozilla.org/en-US/docs/Web/API/Event/isTrusted)、[Shadow DOM](https://developer.mozilla.org/en-US/docs/Web/API/Web_components/Using_shadow_DOM)。本轮未重新进行网络检索，Chrome 边界与当前扩展源码一并作为后续验收约束。
