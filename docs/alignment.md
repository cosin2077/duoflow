# Web Assist 当前上游对齐文档

> 审阅日期：2026-09-18。唯一上游是 `../web-assist-server`；`../wuji-bot` 仅作历史资料。本文描述当前源码、已实施对齐、可验证边界和剩余差异。源码改变后必须重新运行审计，不得沿用旧哈希。

## 1. 冻结基线

| 项目 | 当前快照 |
| --- | --- |
| Client | `0.56.1`；`userscript/tampermonkey.web-assist.js`；当前工作树 SHA-256 `735727d96321fc7eed53b56abe81c0bc8e76f748caca4eaf2083a6686e5ef4a8`；约 51,924 行 |
| Client 工具合同 | 60 个工具；合同 SHA-256 `713c00a6fa935cffa05cfe2c39cfc24cc5ed49f2ef4270442e0e0105132e08a6` |
| Client 行为测试 | 57 个匹配文件；清单 SHA-256 `59cf38766735c0e5fc4a90478e7ff538504640da1865efe227929ebd867d976c` |
| Server | `0.20.0`；`src/**/*.ts` 40 个文件；清单 SHA-256 `66999a8ee824127f7fb43a22d3c89db14c72277b74d0c78e12a3a0aed3ac2ca7` |
| UI 参考 | `userscript/assets/tampermonkey.web-assist-ui.png`；SHA-256 `7bf62b5d575fafc3e5c25bceae7b1d642277e728bc1176097d744d22363f58df` |
| 扩展版本 | `apps/extension/package.json`、`src/version.ts` 均为 `0.56.1` |

审计入口：[`scripts/audit-upstream-alignment.mjs`](../scripts/audit-upstream-alignment.mjs)。结构索引和源码账本分别是 [`upstream-surface-index.json`](upstream-surface-index.json) 与 [`upstream-source-ledger.json`](upstream-source-ledger.json)。账本当前覆盖率为 100%，93 个区域中仍有 74 个是 `unreviewed`，所以覆盖率不等于功能完成。

本次复核读取到上游 Client `0.56.1`、Server `0.20.0` 的 dirty 工作树。扩展已更新审计基线、版本、surface index 和 source ledger。Client `0.56.1` 新增/调整的可观察行为包括：响应头、首块和流空闲超时在没有任何模型输出时允许有限预输出重试；`agent_status` 外层 `<system-reminder>`、user-steer envelope 只在当前请求注入一次、Drive 仅 GET 在 401 后刷新重试、Drive `reauth_required` 显示完整文件管理重新授权入口、非法 lifecycle URL 返回 `invalid_event` 且不推进 `navigationId`。扩展同步了生命周期 URL fail-closed、Drive GET-only refresh retry 和 Apps 重新授权入口；状态消息仍保留扩展自身的结构化不可信 envelope，以兼容持久化 canonical transcript。扩展原生 Provider 当前保留结构化错误和 abort 语义，预输出超时重试列为下一项实现工作，不能宣称该细节已完成。

Server `0.20.0` 的 Drive Auth URL query 拒绝和新源码清单已纳入基线。上游 worktree 的其余 dirty 改动未写回或重置。

### 2026-09-18 Provider 设置视觉收敛

本轮补齐了设置页 Provider surface 的剩余几何差异：空的连接测试状态不再生成布局高度；API Key 的显示按钮与站点覆盖按钮分别占据上游对应位置；站点覆盖按钮使用与上游一致的 32px MapPin 控件；Provider 字段标签采用上游的顶部基线。定向 Settings Vitest 通过 50/50，扩展构建与 TypeScript、Biome 检查通过。

最新本地 Visual Oracle 在 Provider surface 已不再触发断言，继续执行到 `capabilities` surface；当前全套 Settings shared-structure Oracle 仍会在能力开关处停止，因为扩展默认隐藏 `data-settings-level="advanced"` 的能力行，而上游参考页默认展示这些行（本地框高约 430px 对 549px）。这属于测试状态/产品默认值差异，不能将当前结果记作完整视觉 Oracle 通过；后续应先决定是否保持扩展的“显示高级”门控，再为双方设置相同前置状态或同步默认行为。

## 2. 完成标准

“全面对齐”同时要求工具名称和完整 JSON Schema、默认值、权限、surface、确认门禁、成功输出、错误码、取消、超时、持久化、恢复、跨标签页竞争、UI/键盘/几何行为和 Server 协议一致。静态 AST 集合、一次本地 fixture 通过或相同工具名都不能单独证明 100%。

状态采用四类：

- **已实施并有本地证据**：代码、定向测试或审计已通过。
- **已实施待真实差分**：本地闭环存在，但尚未用真实 Chromium、真实 OAuth/Drive、真实 Server 或双运行时 Oracle 证明等价。
- **平台增强**：利用 Chrome API 提供更强能力，记录在 [`upgrade.md`](../upgrade.md)，不替代上游兼容性证据。
- **未完成**：源码或协议仍有明确缺口。

## 3. Client 功能对齐矩阵

| 功能域 | 上游 0.56.1 行为 | 扩展当前实现 | 状态 |
| --- | --- | --- | --- |
| 页面读取 | `page_snapshot`、`get_element_text`、PageContent 分段读取、`resolve_text`、`get_page_html` | `features/page-control`、`content/page-content`、资源引用授权 | 已实施待真实差分 |
| 页面输入 | click/input/key/select/hover/check/drag/upload/scroll/wait/wait_for | DOM executor；CDP trusted input；目标 revision 和敏感字段门禁 | 已实施待真实差分 |
| 页面编辑 | add/remove/style/CSS/UI/run_js | PageModificationRegistry、Enhanced Control 与权限开关 | 已实施待真实差分；任意 JS 仍受明确权限控制 |
| 标注与研究 | `manage_annotations` V3、批量 preview/apply/verify/reconcile/undo、阅读和翻译入口 | Annotation V3 service/repository/renderer、research tools | 已实施待复杂锚点和视觉差分 |
| 模型处理 | `llm_process`、`read_result`、预算、幂等、取消 | ModelProcessingService、分页结果和资源引用 | 已实施待真实模型/长时取消差分 |
| Agent Home | `agent_storage` 的 list/get/put/delete、Server/Drive provider、ETag/cursor | AgentStorageService、Server/Drive adapter、子代理只读 scope | 已实施待真实 provider 互操作 |
| Apps Runtime | connector/operation descriptor、prepare/execute/reconcile、公开连接投影、journal、uncertain result | `features/apps` registry/connector/tool-adapter/journal；13 个 Drive operation | 已实施待 25 个上游 fixture 逐案映射和真实 OAuth |
| 备份与恢复 | archive v1/v2/v3/v4、catalog、分块/哈希、自动备份、恢复锁和 provider 错误分类 | `features/backup`、Drive/Server archive service、v4 本地往返与 v1/v2 兼容读取；Drive 列表携带不可变 `sourceId`，恢复按选中的 file ID 读取并校验 manifest ID | 已实施待双运行时、真实 Server/Drive 和跨 provider 恢复 |
| 搜索与网络 | web_search、web_extract、fetch_url、search_magnet、多 key/SSRF 限制；0.55.1 延续流式 HTTP 错误正文受控 JSON 提取 | research/search/server fetch；受限 headers 和超时；原生 Provider 提取 `{error:{message,type,code}}` 并脱敏截断 | 已实施待上游 fixture 错误语义差分 |
| 浏览器控制 | tabs/open/update/group/close、下载、截图、cookie、通知、剪贴板、console/network log | Chrome tabs/downloads/capture/cookies 与 content observer | 已实施待真实 Chromium UI/权限差分 |
| 记忆/技能/状态 | memorize、manage_memory、save/manage_skills、memo、var/global store、agent status、compact | IndexedDB repositories、custom tools、state tools | 已实施待恢复、跨会话和安全边界差分 |
| Shell/UI | 主 Agent、Inline Agent、设置、内部弹窗、toast、标注和锚点 | content shell 已使用 Shadow DOM；Light DOM 保留页面高亮/锚点 | 已实施待完整视觉 Oracle |
| 页面生命周期自动化 | `manage_page_automations`：规则持久化、document_start/dom_ready/异步元素/SPA/BFCache、remove/hide、revision/confirmation | 本轮新增 manager、PageCommand、content 生命周期和 background storage RPC | 本地闭环；待真实 Chromium 生命周期差分 |
| 持久化生命周期 Hook | `manage_lifecycle_hooks`：确认后保存任意函数表达式；global/精确 origin；document_start/dom_ready/elements_available/spa_navigation/pageshow；test 只编译和风险分析；run_now/写操作确认；debounce、timeout、每文档运行上限、revision、BFCache 中止；0.56.1 延续结构化 Hook 观测事件和非法 lifecycle URL fail-closed | `lifecycle-hooks-schema.ts`、`lifecycle-hooks.ts`、PageCommand、content runtime、`chrome.storage.local` RPC；生产执行通过后台 `chrome.userScripts.execute({world:"MAIN"})`，动态 Hook 不再由 content runtime 默认 `new Function`；权限撤销向已启动页面发送中止通知；日志回调异常被隔离，不改变 Hook 结果 | 已实施待真实 Chromium/双运行时差分；MAIN world 已接入，但异步结果回传、GM 通知/跨域请求/工具调用仍按能力不可用明确失败 |

当前上游工具合同为 60 个，新增 `manage_lifecycle_hooks`。上游公开工具中 `annotate`、`manage_reading_aids` 已撤下，扩展不能用旧别名伪装对齐；对应能力应进入 Annotation V3 和研究入口。`manage_page_automations` 已加入扩展 Agent surface，`manage_lifecycle_hooks` 仅在 Enhanced Control 开启时加入 Agent surface，二者都不暴露给 page-ui。

## 4. 页面自动化的实施合同

上游规则是声明式的，禁止保存任意 JavaScript。扩展规则结构为：

```text
schemaVersion=1
id/name
scope.origins[]       精确 http/https origin
scope.paths[]         pathname glob
triggers[]            document_start | dom_ready | elements_available |
                      spa_navigation | pageshow
match.selectors[]     CSS selector
action.type            remove | hide
options.maxMatches    1..500
options.debounceMs    50..2000
options.oncePerDocument
enabled/revision/createdAt/updatedAt
```

已实现的安全和一致性行为：

- Agent tool、PageCommand 和后台 RPC 共享 `page-automation-schema.ts`；`scope`、`match`、`action`、`options` 均为严格嵌套对象，公开 JSON Schema 声明了枚举、边界和默认值，运行时再执行 selector 解析与 origin 规范化。

- origin 不接受通配符、用户名、密码、query 或 hash；selector 在保存前解析并限制数量、长度和 UTF-8 大小。
- create/update/delete/enable/disable 必须 `confirmed:true`；缺确认时返回 `confirmation_required` 和作用域、触发器、selector、动作摘要。
- update/delete/enable/disable 支持 `expectedRevision`，冲突返回 `revision_conflict`；规则 ID 在同一作用域内不能重复。
- `test` 对未保存规则 dry-run，不写存储、不改 DOM；`create` 保存后立即返回 `initialExecution` 并运行一次。
- `elements_available` 使用 MutationObserver + debounce，只处理新增根节点；`oncePerDocument` 防止重复动作；`pageshow/pagehide` 处理 BFCache；pushState/replaceState/popstate/hashchange 产生 SPA 事件。
- remove/hide 永远跳过 `document/head/body` 和 Web Assist 自有节点；hide 使用扩展自有 class、`hidden` 属性和带 `!important` 的自有 style，不覆盖目标 inline style，也不依赖宿主 ID。
- 顶层 content document 才启动管理器；iframe 只保留普通页面 executor，避免重复规则执行。background 只接受顶层 frame 的 `page.automation.load/save`，数据保存在 `chrome.storage.local`，不向网页脚本暴露扩展 API。

本地证据：[`page-automation.ts`](../apps/extension/src/features/agent/page-automation.ts)、[`page-automation-schema.ts`](../apps/extension/src/features/agent/page-automation-schema.ts)、[`page-automation.test.ts`](../apps/extension/src/features/agent/page-automation.test.ts)，10 个用例覆盖 remove、hide、有界 TreeWalker 扫描、每 selector dry-run 预览、异步节点、revision、dry-run、once-per-document、保护节点、宿主时间字段、未来时间戳恢复、pathname 校验和按规则隔离 debounce 队列；content runtime 会在存储加载期间记录 `DOMContentLoaded`，并在规则 ready 后重放 `dom_ready`。Apps OAuth broker 的 start/poll/identity 提交回归位于 `features/apps/connections.test.ts`。

页面自动化还对齐了上游最新硬化规则：创建/更新的 `createdAt`、`updatedAt` 由宿主写入，更新保留原创建时间；pathname glob 拒绝控制字符；`document_start` 不能作为唯一 DOM 动作触发器；每条规则拥有独立的 `pendingRoots` 和 debounce timer；更新、禁用和删除期间只清理目标规则队列并阻断旧规则执行。archive v4 站点字段也严格拒绝上游已撤下的 `inlineConversations`，v1/v2 仍保留读取兼容。

Drive 归档精确对象语义：`DriveClient.downloadFileId()` 绕过重名路径重新列举，支持响应字节上限和 fileId 长度校验；`createDriveArchiveAdapter()` 使用与 userscript 相同的 `wa-archive-*` 文件名和 `{data}` 分块 envelope，同时兼容旧 `web-assist-archive-*` 原始文本分块，在列表阶段验证文件名与正文 snapshot ID 并附加内存态 `sourceId`；设置页以 `sourceId` 作为重复逻辑 ID 的选择键，恢复 RPC 同时传递逻辑 snapshot ID 和 Drive file ID，服务端再次校验两者一致。该元数据不写入 archive manifest。

## 4.1 持久化生命周期 Hook 实施合同

Hook 与页面自动化规则使用同一组生命周期事实源，但权限和数据模型完全分离。Hook 是用户确认后持久化的 JavaScript 函数表达式，扩展把它标记为 `risk=critical`、`executor=user-script`、`permissions=["userScripts"]`，不将其当作安全沙箱。

```text
schemaVersion=1
id/name
scope: "global" 或 { type: "origin", origin: "https://example.com" }
triggers: document_start | dom_ready | elements_available |
          spa_navigation | pageshow
source: 1..64 KiB 的函数表达式
options.debounceMs: 50..5000，默认 200
options.timeoutMs: 100..120000，默认 10000
options.maxRunsPerDocument: 1..1000，默认 100
enabled/revision/createdAt/updatedAt
```

已实施的行为：

- `test` 只规范化、编译和返回关键词风险提示，不调用函数体、不保存；IIFE、非法 origin、未知字段、未知触发器和超限源码在保存前拒绝。
- `create/update/enable/disable/delete/run_now` 没有 `confirmed:true` 时只返回确认摘要，摘要包含完整源码、作用域、触发器、运行时能力和长期影响；更新族支持 `expectedRevision` 并在冲突时返回 `revision_conflict`。
- `document_start` 由 manager 启动时执行；`dom_ready` 和 SPA history/hash 事件由 content runtime 转发；`elements_available` 使用 MutationObserver 和每 Hook 独立 debounce 队列；`pageshow/pagehide` 处理中止和 BFCache 恢复。
- 每次执行绑定 AbortSignal，超时、页面卸载、BFCache、禁用、删除和 revision 更新都会中止在途 Hook；同一文档超过 `maxRunsPerDocument` 后返回 `run_limit`。
- runtime 暴露 `document/window/pageWindow/location/url/origin`、Hook 元数据、生命周期事件、`signal/abortSignal`、`log/sleep`、页面 fetch、GM 兼容 fetch/存储/通知、`runtime.tools/callTool` 和 `notify_user`。Chrome 扩展没有 GM 的所有 API，因此未提供的 API 明确返回不可用错误，不伪造能力。
- 配置通过顶层 content document 到 background 的 `page.lifecycle-hooks.load/save` RPC 持久化在 `chrome.storage.local`；实际执行通过 `page.lifecycle-hooks.execute` RPC 在校验后的当前 Chrome Document 中调用 `chrome.userScripts.execute` MAIN world，因此 `pageWindow` 指向页面真实 `window`。iframe 不启动管理器，background 校验顶层 frame、Document ID、Enhanced Control 权限和 256 KiB 总上限。
- Enhanced Control 撤权时 background 会清理已注册 user script、撤销网络 broker，并向所有已打开 Tab 发送 `web-assist.permission.revoked`；content runtime 收到后立即 dispose lifecycle manager，中止 Hook、清理 debounce 队列和 MutationObserver。RPC 竞态仍以当前 Document、Hook revision 和权限复核 fail-closed。

本地证据：[`lifecycle-hooks.ts`](../apps/extension/src/features/agent/lifecycle-hooks.ts)、[`lifecycle-hooks-schema.ts`](../apps/extension/src/features/agent/lifecycle-hooks-schema.ts)、[`lifecycle-hooks.test.ts`](../apps/extension/src/features/agent/lifecycle-hooks.test.ts)、[`content/runtime.test.ts`](../apps/extension/src/content/runtime.test.ts) 覆盖恢复、DOM 修改、完整 runtime、元素防抖、BFCache 入口、dry-run、确认/版本冲突、IIFE/origin 拒绝和撤权消息。真实差分仍包括真实 Chromium 的 `userScripts` async 结果语义、通知/跨域 GM 请求、Service Worker 重启，以及上游 userscript 的 57 项行为逐案结果。

## 5. Server 0.20.0 对齐范围

已纳入当前基线的 Server 路由包括 health/metrics/openapi、storage、fetch/fetch-batch、fs、remote-control、TTS、archive，以及新增的：

```text
GET  /drive/oauth/callback
GET  /drive/oauth/poll
POST /drive/oauth/start
POST /drive/oauth/refresh
```

Server 新增托管 Drive OAuth broker：一次性 code exchange、transaction/state/PKCE 绑定、过期与 scope 校验、refresh 通道和 `WA_DRIVE_AUTH_*` 配置。扩展现在优先使用已配置 Server 的 `/drive/oauth/start`、`/drive/oauth/poll`、`/drive/oauth/refresh`，通过后台标签页完成 handoff 并复用连接 epoch/refresh lock；未配置 Server 时保留 `chrome.identity.launchWebAuthFlow` 本地 connector 路径。真实 Drive API、跨标签 OAuth 竞争和部署配置仍未完成验收，因此不能宣称 OAuth 100% 对齐。

Server 0.20.0 延续 archive/catalog 分块上限、Drive snapshot fileId 绑定、provider 错误分类和大请求 fetch fallback，并收紧 Drive Auth URL：授权 start 不接受 query 参数。扩展生成和读取 archive v4，并保留 v1/v2 读取兼容；全局/站点分段限制为 64 MiB/10,000 chunks，Agent Home catalog 限制为 256 MiB/10,000 chunks，分块按 UTF-8 字节数和 SHA-256 校验；以下必须用真实 fixture 继续验证：超限 fail-closed、transient/auth/corrupt 分类、snapshot/fileId 绑定、取消重试、跨 provider 恢复锁。

## 6. Chrome 原生增强边界

Chrome MV3 可使用 `chrome.tabs`、`webNavigation`、`downloads`、`scripting`、`debugger`、`identity` 和 `userScripts`，因此扩展可以比油猴实现更强的 tab 生命周期、下载交付、跨 frame 目标绑定、CDP trusted input、页面源码工作区和受控脚本执行。源码读取仍受 host permission、CSP、跨域和目标页面生命周期限制；不能无条件读取所有浏览器内部页、受限 iframe 或用户未授权资源。

`event.isTrusted` 不能由普通页面脚本伪造。Chrome debugger/CDP 可在获得调试权限时产生更接近真实用户输入的事件，但仍必须通过权限、目标绑定、审批和可回滚观察；本项目不以绕过站点安全检查为功能目标。

Shadow DOM 方案已部分落地：主 Agent、Inline Agent、设置和内部弹窗由统一扩展 Shadow Root 隔离；页面高亮、锚点和研究标注留在 Light DOM；新增代码应优先使用统一 UI 查询入口，禁止继续扩大宿主 CSS 前缀和 `!important` 依赖。完整视觉和响应式差分仍需真实 Chromium Oracle。

## 7. 当前已验证命令

```text
node scripts/audit-upstream-alignment.mjs                 通过
node scripts/generate-upstream-surface-index.mjs --check  通过
node scripts/audit-upstream-source-ledger.mjs --allow-incomplete 通过
./node_modules/.bin/tsc --noEmit                         通过（extension）
./node_modules/.bin/vitest run src/features/agent/page-automation.test.ts 通过（7/7）
./node_modules/.bin/vitest run src/features/apps 通过（26/26）
./node_modules/.bin/vitest run src/features/backup/archive.test.ts 通过（19/19）
./node_modules/.bin/vitest run src/features/backup/drive-archive.test.ts src/features/drive/client.test.ts 通过（精确 file ID 回归）

扩展全量 Vitest：153 个文件、1249/1249 用例；本轮直接调用 `apps/extension/node_modules/.bin/vitest`，因为当前 pnpm shim 在执行环境中无输出并挂起。`apps/extension/node_modules/.bin/wxt prepare && tsc --noEmit`、根目录 `node_modules/.bin/biome check .` 和 `apps/extension/node_modules/.bin/wxt build` 均通过。此前曾有 69 项 fixture 全绿记录；本轮 Provider 样式变更后，定向 Settings Vitest 50/50、构建、TypeScript、Biome 和 upstream audit 通过，Settings shared-structure Oracle 已通过 Provider surface 后在 capabilities surface 停止，不能继续沿用 69/69 作为当前结论。
./node_modules/.bin/vitest run src/content/executor.test.ts 通过（38/38）
```

真实 Chromium fixture/Oracle 已验证；真实 Google OAuth/Drive 账号、生产 Server 互操作、双运行时 57 项逐案差分和模型质量仍未验证。视觉 Oracle 已覆盖当前选定关键表面，但不等同于全部页面状态的视觉证明；Hook 的本地 manager 测试通过，但不能替代真实 `chrome.userScripts` MAIN world 异步取消/结果语义证据。

## 8. 未完成工作包

1. 用真实 Server OAuth broker、Google Drive 账号和跨标签竞争 fixture 验证已经接入的 start/poll/refresh、一次性 code、PKCE/state/redirect 绑定和刷新锁。
2. 按上游 57 个行为测试逐案建立扩展行为映射；优先生命周期 Hook、page automation、archive v4、Drive OAuth、Provider 预输出超时重试、跨 tab 和恢复锁。
3. 运行真实 Chromium UI/生命周期 Oracle：Shadow DOM、设置/弹窗、Inline Agent、页面高亮、复杂锚点、tab group/download/capture。
4. 对 archive/catalog 做 Client↔extension↔Server 双向 fixture，覆盖超限、缺块、哈希、来源和取消恢复。
5. 完成 source ledger 当前 74 个 `unreviewed` 区域审阅；只有绑定测试和差分证据后才可改为 verified。

在这些工作完成前，当前项目是“核心功能已实施、最新基线已冻结、部分能力待真实差分”，不是“UI 和功能 100% 对齐”。
