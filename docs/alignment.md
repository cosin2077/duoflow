# Web Assist 当前上游对齐文档

> 审阅日期：2026-09-18。唯一上游是 `../web-assist-server`；`../wuji-bot` 仅作历史资料。本文描述当前源码、已实施对齐、可验证边界和剩余差异。源码改变后必须重新运行审计，不得沿用旧哈希。

## 1. 冻结基线

| 项目 | 当前快照 |
| --- | --- |
| Client | `0.54.5`；`userscript/tampermonkey.web-assist.js`；稳定 SHA-256 `10aae89a568d043bc1cc003658d9a70b8be0d6bd7492f805c2e9a4df283dfdce`；约 50,218 行 |
| Client 工具合同 | 59 个工具；合同 SHA-256 `413d1771a871aca592b54acdcaaedb18222941fe59a7fb61a96a043cbf669413` |
| Client 行为测试 | 56 个匹配文件；清单 SHA-256 `e795310ccafc8bfb6d1ac5328890955eebbe33ac7a714b6095f47349a9b7fe31` |
| Server | `0.19.0`；`src/**/*.ts` 40 个文件；清单 SHA-256 `1bc4d32ce0e4dbe34cbc115eb6c85fe4de66f5c2c4699e7a68dd10c48a092b0c` |
| UI 参考 | `userscript/assets/tampermonkey.web-assist-ui.png`；SHA-256 `7bf62b5d575fafc3e5c25bceae7b1d642277e728bc1176097d744d22363f58df` |
| 扩展版本 | `apps/extension/package.json`、`src/version.ts` 均为 `0.54.5` |

审计入口：[`scripts/audit-upstream-alignment.mjs`](../scripts/audit-upstream-alignment.mjs)。结构索引和源码账本分别是 [`upstream-surface-index.json`](upstream-surface-index.json) 与 [`upstream-source-ledger.json`](upstream-source-ledger.json)。账本当前覆盖率为 100%，但 73 个区域仍是 `unreviewed`，所以覆盖率不等于功能完成。

## 2. 完成标准

“全面对齐”同时要求工具名称和完整 JSON Schema、默认值、权限、surface、确认门禁、成功输出、错误码、取消、超时、持久化、恢复、跨标签页竞争、UI/键盘/几何行为和 Server 协议一致。静态 AST 集合、一次本地 fixture 通过或相同工具名都不能单独证明 100%。

状态采用四类：

- **已实施并有本地证据**：代码、定向测试或审计已通过。
- **已实施待真实差分**：本地闭环存在，但尚未用真实 Chromium、真实 OAuth/Drive、真实 Server 或双运行时 Oracle 证明等价。
- **平台增强**：利用 Chrome API 提供更强能力，记录在 [`upgrade.md`](../upgrade.md)，不替代上游兼容性证据。
- **未完成**：源码或协议仍有明确缺口。

## 3. Client 功能对齐矩阵

| 功能域 | 上游 0.54.5 行为 | 扩展当前实现 | 状态 |
| --- | --- | --- | --- |
| 页面读取 | `page_snapshot`、`get_element_text`、PageContent 分段读取、`resolve_text`、`get_page_html` | `features/page-control`、`content/page-content`、资源引用授权 | 已实施待真实差分 |
| 页面输入 | click/input/key/select/hover/check/drag/upload/scroll/wait/wait_for | DOM executor；CDP trusted input；目标 revision 和敏感字段门禁 | 已实施待真实差分 |
| 页面编辑 | add/remove/style/CSS/UI/run_js | PageModificationRegistry、Enhanced Control 与权限开关 | 已实施待真实差分；任意 JS 仍受明确权限控制 |
| 标注与研究 | `manage_annotations` V3、批量 preview/apply/verify/reconcile/undo、阅读和翻译入口 | Annotation V3 service/repository/renderer、research tools | 已实施待复杂锚点和视觉差分 |
| 模型处理 | `llm_process`、`read_result`、预算、幂等、取消 | ModelProcessingService、分页结果和资源引用 | 已实施待真实模型/长时取消差分 |
| Agent Home | `agent_storage` 的 list/get/put/delete、Server/Drive provider、ETag/cursor | AgentStorageService、Server/Drive adapter、子代理只读 scope | 已实施待真实 provider 互操作 |
| Apps Runtime | connector/operation descriptor、prepare/execute/reconcile、公开连接投影、journal、uncertain result | `features/apps` registry/connector/tool-adapter/journal；13 个 Drive operation | 已实施待 25 个上游 fixture 逐案映射和真实 OAuth |
| 备份与恢复 | archive v1/v2/v3/v4、catalog、分块/哈希、自动备份、恢复锁和 provider 错误分类 | `features/backup`、Drive/Server archive service、v4 本地往返与 v1/v2 兼容读取；Drive 列表携带不可变 `sourceId`，恢复按选中的 file ID 读取并校验 manifest ID | 已实施待双运行时、真实 Server/Drive 和跨 provider 恢复 |
| 搜索与网络 | web_search、web_extract、fetch_url、search_magnet、多 key/SSRF 限制；0.54.5 对流式 HTTP 错误正文做受控 JSON 提取 | research/search/server fetch；受限 headers 和超时；原生 Provider 提取 `{error:{message,type,code}}` 并脱敏截断 | 已实施待上游 fixture 错误语义差分 |
| 浏览器控制 | tabs/open/update/group/close、下载、截图、cookie、通知、剪贴板、console/network log | Chrome tabs/downloads/capture/cookies 与 content observer | 已实施待真实 Chromium UI/权限差分 |
| 记忆/技能/状态 | memorize、manage_memory、save/manage_skills、memo、var/global store、agent status、compact | IndexedDB repositories、custom tools、state tools | 已实施待恢复、跨会话和安全边界差分 |
| Shell/UI | 主 Agent、Inline Agent、设置、内部弹窗、toast、标注和锚点 | content shell 已使用 Shadow DOM；Light DOM 保留页面高亮/锚点 | 已实施待完整视觉 Oracle |
| 页面生命周期自动化 | `manage_page_automations`：规则持久化、document_start/dom_ready/异步元素/SPA/BFCache、remove/hide、revision/confirmation | 本轮新增 manager、PageCommand、content 生命周期和 background storage RPC | 本地闭环；待真实 Chromium 生命周期差分 |

当前上游工具合同仍为 59 个。上游公开工具中 `annotate`、`manage_reading_aids` 已撤下，扩展不能用旧别名伪装对齐；对应能力应进入 Annotation V3 和研究入口。`manage_page_automations` 已加入扩展 Agent surface，page-ui surface 不暴露。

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

## 5. Server 0.19.0 对齐范围

已纳入当前基线的 Server 路由包括 health/metrics/openapi、storage、fetch/fetch-batch、fs、remote-control、TTS、archive，以及新增的：

```text
GET  /drive/oauth/callback
GET  /drive/oauth/poll
POST /drive/oauth/start
POST /drive/oauth/refresh
```

Server 新增托管 Drive OAuth broker：一次性 code exchange、transaction/state/PKCE 绑定、过期与 scope 校验、refresh 通道和 `WA_DRIVE_AUTH_*` 配置。扩展现在优先使用已配置 Server 的 `/drive/oauth/start`、`/drive/oauth/poll`、`/drive/oauth/refresh`，通过后台标签页完成 handoff 并复用连接 epoch/refresh lock；未配置 Server 时保留 `chrome.identity.launchWebAuthFlow` 本地 connector 路径。真实 Drive API、跨标签 OAuth 竞争和部署配置仍未完成验收，因此不能宣称 OAuth 100% 对齐。

Server 0.19.0 还增强 archive/catalog 分块上限、Drive snapshot fileId 绑定、provider 错误分类和大请求 fetch fallback。扩展生成和读取 archive v4，并保留 v1/v2 读取兼容；全局/站点分段限制为 64 MiB/10,000 chunks，Agent Home catalog 限制为 256 MiB/10,000 chunks，分块按 UTF-8 字节数和 SHA-256 校验；以下必须用真实 fixture 继续验证：超限 fail-closed、transient/auth/corrupt 分类、snapshot/fileId 绑定、取消重试、跨 provider 恢复锁。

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

扩展全量 Vitest：152 个文件、1237/1237 用例；workspace 全量测试为 contracts 49、agent-core 78、server 49、companion 26、extension 1237，均通过。`pnpm typecheck`、`pnpm exec biome check .`、`git diff --check` 和 `wxt build` 均通过。Playwright 真实 Chromium 选定套件因执行环境禁止监听 `127.0.0.1`（`listen EPERM`）未启动，不能计入浏览器证据。
./node_modules/.bin/vitest run src/content/executor.test.ts 通过（38/38）
```

真实 Chromium、真实 OAuth/Drive、真实 Server fixture、双运行时行为差分、完整视觉差分和模型质量仍未验证；本轮 pnpm 全量测试和类型检查已在允许全局临时目录写入后通过。

## 8. 未完成工作包

1. 用真实 Server OAuth broker、Google Drive 账号和跨标签竞争 fixture 验证已经接入的 start/poll/refresh、一次性 code、PKCE/state/redirect 绑定和刷新锁。
2. 按上游 56 个行为测试逐案建立扩展行为映射；优先 page automation、archive v4、Drive OAuth、provider 错误、跨 tab 和恢复锁。
3. 运行真实 Chromium UI/生命周期 Oracle：Shadow DOM、设置/弹窗、Inline Agent、页面高亮、复杂锚点、tab group/download/capture。
4. 对 archive/catalog 做 Client↔extension↔Server 双向 fixture，覆盖超限、缺块、哈希、来源和取消恢复。
5. 完成 source ledger 的 73 个 `unreviewed` 区域审阅；只有绑定测试和差分证据后才可改为 verified。

在这些工作完成前，当前项目是“核心功能已实施、最新基线已冻结、部分能力待真实差分”，不是“UI 和功能 100% 对齐”。
