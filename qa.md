# Web Assist QA / UI / 产品验收记录

## 2026-10-03 HTML/JavaScript 验证边界与 sandbox 收集语义

- 对照当前 Client `0.73.2` `verify_html`/`verify_js`：缺失或 `.trim()` 后为空的内容返回明确缺内容错误；`FILE_MAX_CHARS` 为 500,000，只有长度大于该值才拒绝；HTML 与 JS 分别等待 5,000/8,000 ms。上游 33183–33294 行没有对应的独立行为测试，依据为当前只读源码。
- 扩展已采用相同空输入判定、字符边界和默认等待窗口，同时保留 500–10,000 ms 的单次覆盖；边界及默认值回归见 `complete-tools.test.ts`，验证缺参、空字符串、空白、500,000 字符成功、500,001 字符拒绝及 sandbox 默认 timeout。
- 对照上游 `createHtmlFrame.waitSettled` 与 `waitCollect` 后，修正了扩展首个严重错误后过早结束的问题：HTML 在 `load` 后保留 800ms 静默收集窗；JS 每 400ms 轮询，首错后在下一轮返回。隔离 Chromium 用例确认首错后 180ms 的 JS console error 和 600ms 的 HTML 运行异常均保留。
- 上游 `new Function(code)` 解析 FunctionBody；扩展现用 Acorn 的函数体包装模式，在不执行代码的情况下接受顶层 `return`、`new.target`，再由 sandbox `<script>` 执行阶段报告语法错误。`complete-tools.test.ts` 覆盖两阶段调用；这是局部语法矩阵，不代表完整 parser 等价。
- Extension 全量 Vitest **208 个文件、1,774/1,774**；`complete-tools.test.ts` 与 `sandbox-verifier.test.ts` 定向 **68/68**、TypeScript、改动文件 Biome、MV3 production build 均通过。build manifest 为 `0.73.2` / Manifest V3，保留既有 500 kB chunk warning。
- 隔离 Chromium `sandbox-verification.spec.ts` **1/1**：验证延迟错误收集、CSP 网络隔离、视觉像素与 iframe 清理。测试仅连接本机 fixture，不连接真实 Provider/站点或视觉模型；不是 Tampermonkey 与扩展全量双运行时对照。静态解析其余边界、异步事件全集、视觉模型解释与真实页面行为仍待比较，`verification-tools` source ledger 仍为 `mapped`。
- 复验结果：仓库脚本 **42/42**、upstream baseline audit、surface index check、source-ledger progress audit（Client 52 个 mapped、52 个完整行为证据缺口）、Server parity audit、credential audit、改动文件 Biome 与 `git diff --check` 均通过。Server parity 报告仍列出 `auth-tenant` 与 `version` 两处 reviewed differences；本地无生产 Server 或 OAuth/Drive 验收。

## 2026-10-03 Provider reasoning 容错双运行时对照

- `llm-client-parity.test.ts` 从当前 userscript 提取 `mapMessagesForApi` 和 `extractThinkingDelta`；3 组请求消息与 8 组流式 thinking 输入直接比较扩展观察结果。
- 新增输入包含非字符串 direct reasoning 字段、null/数字/非文本 detail、加密 detail 和非数组 `reasoning_details`。对照发现扩展原 Zod schema 会因这些无效字段拒绝整条 chunk；现已放宽 schema 并只拼接可读字符串，与上游一致。
- Oracle 文件 **29/29**、Agent Core 全量 **179/179**、Agent Core TypeScript 与改动文件 Biome 均通过。
- Extension 全量首跑发现 `PageAgentApp.test.tsx` 对 debounce 搜索仍用同步查询；改为 `findByRole` 后该用例 1/1 通过。纳入失败反思门控与历史投影改动后，Extension 全量 **208 个文件、1,772/1,772** 通过；WXT prepare、Extension TypeScript 检查和 MV3 production build 通过，产物 manifest 为 `0.73.2` / Manifest V3；构建保留既有 500 kB chunk warning。
- 隔离 Chromium `executes a page tool through the real provider and injected UI` **1/1** 通过，使用本机 Provider fixture 验证扩展装载、注入 UI、工具执行和 Run 完成；reasoning 异常 chunk 的具体差分由上面的单元 Oracle 覆盖。
- 仓库脚本 **42/42** 通过；本机 HTTP fixture 只绑定 `127.0.0.1`。默认沙箱首次运行被 `listen EPERM` 拦截，在仅允许 localhost fixture 的执行范围内重跑后通过。Upstream baseline audit、surface index check、source-ledger progress audit、Server parity audit 与 `git diff --check` 均通过。
- Source ledger 的 `llm-client` 仍为 `mapped`，本组函数级证据不足以证明 Provider 区域全量等价。本机未连接真实 Provider、Server、OAuth 或 Drive。

## 2026-10-03 ReasoningBank 失败门控 Oracle

- `failure-reflection.test.ts` 提取当前 userscript 的 `shouldReflectOnFailure`，以扩展反思是否调用 Provider 作为可观察结果，比较 24 类空错误、取消、用户停止、HTTP、网络与普通失败。
- Oracle 发现空消息不匹配任何瞬时错误正则，扩展会错误发起反思请求；`isTransientFailure` 现明确跳过空字符串。空消息不创建模型请求或记忆，其余门控与上游一致。
- 同文件新增直接对照 `formatRecentApiMessages` 的反思历史投影：14 条输入保留最后 12 条，每条正文限 800 字符，使用单换行，并排除内部 reasoning。
- 定向测试 **7/7**、两处改动文件 Biome 通过。其他 Prompt 文案、模型生成结果与长期记忆策略仍未全量差分。
- 纳入本轮代码后的 Extension 全量 Vitest **208 个文件、1,772/1,772**、Extension TypeScript、MV3 production build 与 source-ledger progress audit 均通过；构建版本 `0.73.2`，保留已有 chunk-size warning。

## 2026-10-03 会话正文搜索定向回归

- `ConversationMenu` 的正文扫描延迟 180ms 启动、每 12 个会话让出事件循环；新查询、切换菜单视图及关闭菜单会取消未完成扫描。扫描中通过 `aria-busy` 和“正在搜索会话正文…”提示进度。
- ChatShell 定向 Vitest **86/86** 通过，包含旧查询取消、忙碌状态、25 项多批次完整搜索及 125 行会话的分页加载；改动文件 Biome、Extension TypeScript、MV3 production build 与 `git diff --check` 均通过。Biome 同时报告 `tokens.css` 既有 `.wa-tools-badge svg` specificity warning（2418 行），不影响构建。扩展保留全部命中，超过上游 userscript 的 100 条命中上限；这项增强不构成结果顺序和完整 UI 的双运行时验收。

## 2026-10-03 OpenAI-compatible 流提前 EOF 与错误诊断

- Provider 收到 `choices` 后遇到正常 EOF、缺少 `finish_reason` 和 `[DONE]` 时，现在抛出 retryable `ProviderStreamError`，保留 `gateway_stream_terminated`、HTTP 状态、Provider、request ID、content-type、choices delta 事件数和正文字符数。
- 流内结构化错误和 SSE 后追加普通 JSON 错误均保留 gateway code、last error、details/failovers 与上游结束元数据；已配置 Provider 凭据从摘要和 details 脱敏。若 Provider 明确给出 `retryable`，以此为准；未给时由 gateway 断流 code/status 推导。
- Provider/Agent Core 定向测试 **88/88** 通过；覆盖部分正文 EOF 的完整诊断、role-only EOF 后一次预输出恢复、部分正文后只请求一次、`finish_reason` 单独完成、嵌套流错误和尾随 JSON 错误。Agent Core TypeScript 与改动文件 Biome 通过。
- 本轮 Agent Core 全量 Vitest **168/168**、Extension 全量 **208 个文件、1,767/1,767**、Agent Core/Extension TypeScript、改动文件 Biome、仓库脚本 **42/42**、上游 `llm-transport` **57/57**、upstream/surface/source-ledger progress/Server parity 审计及 `git diff --check` 均通过。MV3 production build 成功；manifest `0.73.2`、Manifest V3，保留既有 500 kB chunk warning。
- `llm-client` 仍标记 `mapped`；断流及错误诊断路径已补实现和回归，其他 Provider framing 与全区逐项差分尚未完成。

## 2026-10-03 OpenAI-compatible 用量与结束原因差分

- 新增直接 Oracle 测试，从固定的当前 userscript 源码提取 `normalizeCompletionUsage` 与 `completionStopReason`，对照扩展 OpenAI-compatible 流和最终 Agent 消息中的用量。
- 覆盖缺失/部分字段、数字字符串、小数和负数、缓存计数不一致、空对象/数组/非对象 usage、各类结束原因、null 结束原因的工具调用回退、截断时禁止执行工具，以及仅选取第一个 completion choice。
- 18/18 个当前 userscript Oracle 场景通过。Agent Core 全量 Vitest **159/159**、Workflow/Model Processing/Sub-Agent 定向回归 **132/132**，Agent Core 与 Extension TypeScript 检查均通过，MV3 production build 成功；构建继续显示已有 500 kB chunk warning。本 Oracle 只覆盖 `llm-client` 的两个函数，不代表已完成 70 个上游行为测试的逐案差分或 Provider 传输审计。

## 2026-10-03 会话用量统计 Oracle

- `usageCounters.test.ts` 提取当前 userscript `recordAgentTurn`，与扩展会话 counter 逻辑直接比较显式 total、缺 total 回退、缺 input 保留先前 prompt、total-only、非法 total 回退及空 usage，**6/6** 通过。
- 新增计数逻辑后 Extension 全量 Vitest **208 文件、1,767/1,767**，Extension TypeScript 检查通过，MV3 production build 成功（保留既有 500 kB chunk warning）。
- `usage` ledger 继续保持 `mapped`；用量设置 UI、统计展示和其他上游用量场景仍未逐项差分。

## 2026-10-03 Provider 首事件与输出超时分层

- Agent Core 现按上游超时阶段分别计时：首次有效 Provider 流事件默认 180 秒，预算内最多重试 2 次；有效事件后还没有文本、思考或工具调用时默认 180 秒，最多重试 1 次；产生输出后，超过 180 秒无进展则中止本次 Run，绝不透明重放。
- OpenAI-compatible 只有收到 `choices` 事件才结束首事件等待，因此 usage-only chunk 不会提前进入首输出阶段；Anthropic 在首个有效事件、Gemini 在首个有效 candidate 通知 Runtime。`ModelProvider.onResponseStarted` 通过 Workflow 包装器传递到 Agent Core。
- 新增回归覆盖首事件两次重试、usage-only chunk、首输出超时、进展刷新空闲期限、部分输出后中止、HTTP 秒数/日期 `Retry-After` 和嵌套网关错误。429/503 按上游退避曲线重试；预算不足时不误报重试，响应首事件超时也受剩余预算限制；阶段性超时提示显示真实可重试次数。网关诊断保留 provider code、request ID、provider 名和 details，传出字符串先脱敏。Agent Core 全量 Vitest 后续复验 **159/159**、TypeScript 检查通过；定向 Provider/Agent Core 测试 **86/86**；`provider-retry-parity.test.ts` 提取当前 userscript 的解析、退避和 HTTP 错误函数，逐项对照 **10/10**；上游 `llm-transport` **57/57**。Extension 全量 Vitest 重跑 **207 个文件、1,761/1,761**，Extension TypeScript 与 MV3 production build 也通过；Workflow 定向 **117/117** 和隔离 Chromium Provider 工作流 **1/1** 为此前通过的交付证据。
- Playwright 默认沙箱运行在绑定本机 `127.0.0.1` fixture 时被 `EPERM` 拦截；只对本机测试服务放行 loopback 后，`executes a page tool through the real provider and injected UI` 1/1 通过，未访问外部服务。
- 秒数/HTTP 日期解析、429/503 退避和一组嵌套网关 HTTP 错误已有函数级双运行时对照；所有 retry-delay 组合、其他 HTTP 响应头、provider framing、usage 和 token accounting 仍未逐项组合成双运行时 Oracle。Source ledger 的 `llm-client` 仍为 `mapped`，不据此声称该区域完成行为等价。

## 2026-10-03 最终交付复验

- 修复两项隔离 Chromium E2E 断言：跨域新标签页先等待 `DOMContentLoaded`，避免在 URL 已切换、文档尚未完成解析时读取旧 DOM；Lifecycle Hook 文件列表明确传 `recursive: true`，并允许上游合同要求的目录条目。
- 两项定向 E2E 2/2 通过；跨域新标签页用例额外 `--repeat-each=5`，5/5 通过。完整隔离 Chromium E2E **84/84** 通过（约 3.4 分钟）。
- Extension 全量 Vitest **207 个文件、1,761/1,761** 通过；Extension TypeScript 检查通过；改动文件 Biome、`git diff --check` 通过。
- Agent Core 全量 Vitest **121/121**、TypeScript 检查通过；仓库 Node 脚本测试 **42/42** 通过（仅本机 HTTP fixture 使用 loopback 权限）。
- 新增 `mouse-activity-parity.test.ts`，用同一 JSDOM document 和鼠标事件比较上游 userscript 与扩展位置、hover、轨迹、段停留与活跃元素顺序，归一化有记录的格式差异后 2/2 通过；`mouse-activity` 从 `mapped` 升级为 `oracle-verified`。
- MV3 production build 成功，产物 manifest 版本 `0.73.2`、Manifest V3；WXT 仍报告既有 500 kB chunk warning。
- Upstream baseline audit、surface index、source-ledger progress audit、Server parity 通过；源码覆盖率 100%，Client 52 `mapped`、1 `oracle-verified`、3 `native-upgrade-verified`、0 `unreviewed`。`mapped` 不是双运行时等价证据；52 个 Client 区域仍缺完整双运行时行为差分。
- 本轮使用隔离 Chromium 和本机 Provider/Server fixtures；没有访问真实 Google OAuth/Drive、生产 Server 或外部网站。Client 70 个上游行为测试尚未逐案双运行时差分，真实 Chrome Worker/OOPIF/设备与生产 OAuth/Drive 仍需目标环境验收。

## 2026-10-03 Inline 锚点 hover 操作条与聚合删除

- 在 Light DOM 锚点图标上保留打开入口，并为 Inline Agent 锚点补了文本 hover 与键盘 focus 操作条；“继续对话”按原文引用定位，“删除对话”要求二次确认。
- 删除复用 Clip Library 的 canonical 会话聚合语义：活跃 Run 先停止，最长等待 5 秒；Agent workflow 事务成功后再从页面状态中移除会话和锚点。失败保留数据库记录与页面视图；研究锚点删除不再与会话删除拆成两次独立写入。
- `research-anchor-icons` 与停止收尾定向 Vitest 7/7；Extension TypeScript 与改动文件 Biome 通过；MV3 production build 成功，manifest 仍为 `0.73.2`，保留既有 500 kB chunk warning。
- 隔离 Chromium `continues and deletes an Inline anchor from its text hover strip` 1/1 通过：关闭并刷新未发送 Inline 草稿后从正文 hover 调出操作条，确认删除后检查 Research Anchor 与 Agent 会话均清空。默认沙箱首次因本机 Provider fixture 的 `127.0.0.1` 监听权限报 `EPERM`；获批本地回环权限后通过，未访问外部服务。
- 此实现只补齐 Inline 锚点操作交互与事务路径；与上游 hover 操作条的视觉几何逐项对比、全量双运行时行为差分仍未完成。

## 2026-10-03 上游与扩展分支行为差分续接

- 扩展 `fork-parity.test.ts` 用同一 Vitest Oracle 执行当前上游 Client `0.73.2` 与扩展 `AgentWorkflow`/`FileSystemService`，3/3 通过。覆盖分支引用和历史版本差异，以及创建、读取、追加、列表、逐项搜索结果和 stale revision 冲突。
- Oracle 发现行范围读取的 `endLine` 把末尾换行算到下一行、扩展搜索只返回每个文件首个结果且缺少上游字段；已对齐行号语义，并补齐大小写折叠、每个命中、UTF-16 offset/revision/preview、`fileRef` 搜索、扫描预算与版本快照游标。扩展按旧不可变 `fileRef` 搜索历史内容与上游解析当前路径不同，已按原生历史版本升级记录。
- 本轮扩展同一 Oracle 至默认/递归 FileSystem 列表、目录项与分页搜索：修复 `list` 默认递归、缺少目录条目以及 `allowedFileRefs` 可通过列表泄露未授权文件元数据的问题。搜索两边分页命中路径、offset、行号、顺序和完成状态一致；扩展额外返回 `total`，并保留实际扫描字节与完整版本预览，差异已记入 `upgrade.md`。文件工作区 UI 保持扁平文件列表并跨过纯目录页。
- 新增授权列表、扁平文件源和上游差分回归；FileSystem/Oracle/file-workspace-source 定向 Vitest 3 个文件、19/19，Extension TypeScript 和改动文件 Biome 通过。`pnpm exec biome` 被本机包管理器签名身份校验阻断，改用仓库已安装的 Biome CLI 直接验证。
- 上游完整 Userscript 行为套件 70 个文件：2,008 通过、1 跳过、0 失败，耗时约 152 秒；上游 `main` 工作树在运行前后均干净。上游自身套件通过不代表剩余功能区已完成扩展双运行时差分。
- Extension 全量 Vitest：204 个文件、1,750/1,750；FileSystem、分支 Oracle 和 `complete-tools.test.ts` 定向 79/79。Agent Core 117/117、Contracts 64/64、Companion 26/26、Server 217/217、仓库脚本 42/42；各 workspace TypeScript 检查、改动文件 Biome、MV3/Server/Companion production build 通过。生成 manifest 为 `0.73.2`，WXT 保留既有 500 kB chunk warning。
- 完整隔离 Chromium E2E 重跑 **84/84** 通过（约 3.4 分钟）。首跑有 1 项在 `enableUserScripts()` 后等待 fixture Worker 唤醒时超时；单项复现 1/1 通过，随后完整套件重跑未复现，记录为一次性 fixture 唤醒波动。
- Upstream baseline audit、surface index、source-ledger progress audit、Server parity 与 `git diff --check` 通过；源代码行覆盖率 100%，Client 53 `mapped`、1 `native-upgrade-verified`、0 `unreviewed`。53 个 Client 区域仍未具备完整行为差分，真实 Chrome Worker/OOPIF、生产 Server 与 OAuth/Drive 仍未验收。

## 2026-10-03 Agent 对话分支 FileSystem 引用对齐

- 上游分支仅携带分叉点前实际引用的文件、重映射文件引用，并清除父工作区的读取游标；扩展现在基于成功的 FileSystem 工具结果和本地 `sourceRef` 收集分支文件，过滤其他会话工作区的引用。
- IndexedDB 事务复制被引用版本和对应路径的分叉时当前版本，复制前校验每个 chunk SHA-256 和完整文件哈希；损坏记录 fail closed，目标工作区不会留下半成品。复制后生成分支专属 `fileRef` 并重映射历史消息。旧 `fileRef` 保持不可变版本语义；读取路径仍得到分叉时当前内容。未引用文件不会复制，父会话数据保持不变。会话发布失败时清理未发布的分支文件行。
- Workflow/FileSystem 回归覆盖历史版与当前路径版读取、仅由 `sourceRef` 引用的文件、未引用文件/其他会话文件隔离、游标失效、发布失败回滚、chunk 哈希损坏和整文件哈希损坏。Extension 全量 Vitest：203 个文件、1,742/1,742；TypeScript、四个改动文件 Biome 检查及 MV3 production build 通过。构建仍提示既有 500 kB 大 chunk 警告。
- 新增隔离 Chromium 用例通过真实 Provider 写入文件、从消息 UI 创建分支，检查分支 `fileRef`/哈希元数据和历史工具消息重映射，再从分支 Agent 读取文件。完整隔离 Chromium E2E 随后复跑为 **84/84**；分支哈希损坏 fail-closed 仍由 IndexedDB 单测覆盖，没有额外浏览器注入损坏记录。
- 本机 Chromium 默认受限运行首次因 `listen EPERM 127.0.0.1` 失败；在只允许本机 Provider/Server fixture 绑定 loopback 后，全套 84/84 通过（3.4 分钟），未访问生产 Server、外部网站或真实 OAuth/Drive。Extension TypeScript、改动 E2E 文件 Biome、upstream baseline audit、surface index、source-ledger progress 和 `git diff --check` 通过。
- Client source ledger 的 24 个此前未审阅区域现已映射到扩展实现与本地测试路径，状态从 `unreviewed` 更新为 `mapped`；当前为 53 `mapped`、1 `native-upgrade-verified`、0 `unreviewed`。这没有减少 53 个严格行为差分缺口；70 个上游行为测试尚未逐项在两个运行时比较。

## 2026-10-03 嵌套 Modal 焦点时序修复

- 全量 Vitest 复跑发现外层 Modal 首帧焦点回调可能在快速打开并关闭内层 Lightbox 后抢回焦点。新 Modal 注册时取消父级尚未执行的首帧焦点任务，内层关闭后稳定回到触发元素。
- 新增待执行焦点帧的竞态回归；`use-managed-dialog` 和 ChatShell 定向 86/86。修复后 Extension 全量 Vitest 203 个文件、1,742/1,742；TypeScript、Biome、MV3 build 和隔离 Chromium Markdown Lightbox 1/1 通过。

## 2026-10-03 当前账本与脚本复验

- `audit-upstream-alignment.mjs`、surface index、source-ledger progress、Server parity 和 `git diff --check` 通过；`message-render` 复核后登记为 `mapped`。Source ledger 当前 Client 53 `mapped`、1 `native-upgrade-verified`、0 `unreviewed`；严格行为证据缺口仍为 53 个区域。
- 仓库 Node 脚本测试 42/42 通过；本机 HTTP fixture 在受控本机 loopback 权限下单项重跑通过。上游工作树干净，HEAD 仍为 `faca17bf28d6188d7095123ac7860730e3dee78b`。
- 真实 OAuth/Drive 账号、生产 Server、日常浏览器 OOPIF/Worker 生命周期及 70 个上游行为测试的逐案双运行时差分仍未验收。

## 2026-10-03 Lifecycle Hooks 续审与账本校正

- 复核上游持久 Lifecycle Hook manager 的 schema、来源审阅、origin scope、document/DOM/SPA/pageshow 调度和 GM API 边界；登记扩展 Hook manager、MV3 生命周期路由、MAIN/USER_SCRIPT 执行器、document-bound capability broker、IndexedDB 持久化、逐 Hook 工具审批/审计及静态资源路径。
- Lifecycle Hook 定向 Vitest 7 个文件、57/57；Extension Runtime 生命周期此前同组运行。Agent Core context 11/11、Contracts 51/51，以及 runtime/workflow、ChatShell、server config、settings、trajectory 与 complete-tools 定向 11 个文件、374/374 均通过。
- `audit-upstream-source-ledger.mjs --allow-incomplete` 通过：Client 28 `mapped`、1 `native-upgrade-verified`、25 `unreviewed`；严格行为差分缺口仍为 53 个区域。该映射不等于逐项行为等价；真实 Chrome USER_SCRIPT/Service Worker 与上游行为测试的双运行时差分仍待验收。
- 工作树 `git diff --check` 通过，上游工作树保持干净，HEAD 仍为 `faca17bf28d6188d7095123ac7860730e3dee78b`。

## 2026-10-03 会话锚点与 Annotation V3 复审

- `conversation-anchors` 上游区已映射至 ResearchAnchor/ReadingAid 服务、IndexedDB、文本锚点恢复、固定锚点图标、Inline Agent 和 PageAgentApp。扩展保留持久锚点图标，并已增加文本悬停/图标焦点操作条、继续定位及确认删除；活跃 Run 停止收尾与锚点/会话聚合删除有独立回归。扩展仍不继承上游最多 20 条的内存投影限制；操作条视觉几何尚未与上游逐项比较。
- Annotation V3 分组详情和同组失败项后续顺序重试已有实现；本地单测及 2026-10-02 完整隔离 Chromium E2E 覆盖成功项更新、失败项保留与后续项继续执行。不是当前缺失功能。
- 上游相应 Inline Core、Annotation V3、Reading Aids 与 Inline UI 测试 4 个文件、184/184；扩展研究锚点及 Annotation V3 定向 Vitest 6 个文件、166/166，包括 PageAgentApp 选区恢复、锚点图标、结构化阅读辅助、分组详情和顺序重试。两套用例独立通过，尚未逐案双运行时比较。本机隔离 Chromium E2E 最新记录 83/83，覆盖同组失败项保留与后续项继续执行。
- 完整上游 userscript 行为测试 70 个文件、2,008 项通过、1 项跳过、0 失败（约 152 秒）；这是上游自身的基线结果，不是扩展双运行时差分。
- 当前账本 Client 为 28 `mapped`、1 `native-upgrade-verified`、25 `unreviewed`；严格双运行时行为证据缺口仍为 53 个区域。仓库 Node 脚本全量测试 42/42 通过；唯一 loopback fixture 在允许本机回环绑定后通过，没有访问外部服务。

## 2026-10-02 上游工具合同检查补强

- 工具名称和参数合同测试现在直接读取稳定上游审计结果，不再依赖过时的 62 项手写清单；以生产注册所需的 FileSystem 与 Model Processing 依赖创建 registry，缺失工具会明确失败，不再静默跳过。
- Client 的 `builtin-tools` 源码区已登记为 `mapped`，映射覆盖本地工具注册器、特性实现与调度授权测试。对话工具轨迹与历史分页的 `tool-render` 源码区也已映射到 `MessageList`/`Trace`、组件测试和隔离 Chromium 用例；Client 当前 24 `mapped`、1 `native-upgrade-verified`、29 `unreviewed`，严格行为证据缺口仍为 53 个区域。
- 对照 Client `0.73.2` 的 63 个上游工具定义，名称、参数属性、required 集合和 enum 检查通过；`complete-tools.test.ts` 全文件 61/61、Extension TypeScript 检查和改动文件 Biome 检查通过。
- 修复轨迹配额事务后，使用仓库本地 Playwright `1.61.0` runner 完整运行隔离 Chromium E2E，83/83 通过；默认沙箱因临时 Provider fixture 绑定 `127.0.0.1` 报 `EPERM`，仅为本机 fixture 放行回环后通过，未连接外部服务。
- 该检查只证明工具 schema 合同覆盖，不代表工具运行语义与上游逐项等价；70 个上游行为测试仍未完成双运行时差分。

## 2026-10-02 Client 启动区源码映射

- 审阅上游 `bootChat`、`startBootChat`、`onSoftNavigation` 和 `installNavWatcher`，映射到 MV3 document-start 内容入口、open ShadowRoot 页面壳、后台 `RuntimeStartupGate`、运行时生命周期与持久调度器；上游单体启动顺序在扩展中分属页面和 Service Worker。
- 单测覆盖启动重试/并发幂等、DOMContentLoaded、页面生命周期和调度器；隔离 Chromium 既有用例覆盖 host bootstrap 与 Service Worker 恢复。此状态仅是路径映射，不证明完整启动序列或所有导航竞态等价；真实 Chrome Worker 仍待验收。
- source ledger 的 `startup` 从 `unreviewed` 更新为 `mapped`；Client 当前 24 `mapped`、1 `native-upgrade-verified`、29 `unreviewed`，仍有 53 个 Client 区域缺完整行为差分证据。
- CUA Node runtime 未能启动；已改用仓库本地 Playwright runner 直接验证，完整隔离 Chromium E2E 83/83 通过。

## 2026-10-02 Client 执行轨迹录制路径映射

- 对照当前 Client `0.73.2` 的 `createTrajectoryRecorder`、GM/IndexedDB adapters、facade 与 snapshot restore；本地对应 `TrajectoryRecorder`、Dexie IndexedDB tables、Chrome RPC source 和 ModelProvider instrumentation。
- 修复重复大型 payload 的配额预清理误计数：新 payload 识别、留存清理与事件落盘在同一 IndexedDB 读写事务中完成，配额只累计尚未保存的 payload，避免重复记录已存在内容时错误删除已结束轨迹。回归记录重复写入前后的 payload hash 集合，并确认结束轨迹仍存在。
- 上游轨迹 factory/integration/analysis/UI 测试 54/54；扩展 recorder/provider/export 定向测试 24/24。两套测试独立运行，未逐项做双运行时差分；source ledger 因此仅为 `mapped`，不代表行为等价。
- `audit-upstream-source-ledger.mjs --allow-incomplete` 通过；Client ledger 当前 21 `mapped`、1 `native-upgrade-verified`、32 `unreviewed`，仍有 53 个区域缺少完整行为差分证据。其他 quota、retention、lease 和删除竞态仍需按上游用例逐项比较。
- 修复后 Extension 全量 Vitest：203 个文件、1,737/1,737；`wxt prepare`、Extension TypeScript 检查、MV3 production build 通过，构建仍提示既有 500 kB chunk warning。build manifest 为 `0.73.2`。本轮随后完整 Chromium E2E 83/83 通过。

## 2026-10-02 `metadata-bootstrap` 证据对齐

- 核对当前 Client `0.73.2` 的 Service Worker 注销/重载与 Trusted Types 具名策略逻辑；扩展 `document_start` 隔离世界入口和 Shadow DOM 页面壳不改写站点 Service Worker，也不创建页面 `default` policy。
- 隔离 Chromium `host-bootstrap.spec.ts` 重新运行 2/2；验证受控 Service Worker 页面 reload 后仍受控，enforced Trusted Types 页面仍正常挂载且没有 default policy。source ledger 的 `metadata-bootstrap` 已补上对应实现和测试路径，登记为 `native-upgrade-verified`。
- `audit-upstream-source-ledger.mjs --allow-incomplete` 通过：80,483 行、39 个文件、92 个区域、100% 源码行覆盖；Client 21 `mapped`、1 `native-upgrade-verified`、32 `unreviewed`。尚有 53 个区域缺少完整逐项行为差分证据；该本机验证不覆盖所有站点 CSP、真实 Chrome Worker 生命周期或 file:// 权限配置。

## 2026-10-02 Client `0.73.2` 对齐续接与交付复验

- 当前上游基线为干净提交 `faca17bf`，Client `0.73.2` / Server `0.22.0`。本轮修正进行中会话的等待/执行/停止耗时显示、纯文本成功回复的空轨迹，以及工具轨迹卡片间距；可选详细 SSE 轨迹默认关闭，并沿用轨迹脱敏与容量限制。Annotation V3 分组详情和同组批量重试也纳入全量 Chromium 回归。
- 扩展全量 Vitest：203 个文件、1,737/1,737；Agent Core 8 个文件、117/117；Contracts 5 个文件、64/64；Companion 8 个文件、26/26；Server 集成测试 217/217；仓库 Node 脚本 42/42。
- 完整隔离 Chromium Playwright E2E：83/83。覆盖扩展工具流程、Service Worker 恢复、Annotation V3 分组重试、桌面/窄屏设置及视觉 Oracle；只证明本地受控 fixture 行为。
- Extension、Server、Companion、Agent Core、Contracts TypeScript 检查通过；MV3 production build、Server build、Companion production build 通过。生成 manifest 为 `0.73.2`。WXT 保留既有 500 kB chunk 警告。
- Repository credential audit、upstream audit、surface index check、source-ledger progress audit、Server AST parity audit、改动文件 Biome 与 `git diff --check` 通过。Biome 无错误，`tokens.css` 有 1 条未改动选择器的 specificity 警告。
- 默认沙箱禁止本地 IPC/loopback socket，故 Server 与仓库 HTTP fixture 首次启动失败；仅允许本机临时 fixture 的受限运行后，Server 217 项和脚本 42 项全通过。未访问生产 Server、OAuth/Drive 或真实 Provider。
- source ledger 覆盖 80,483 行、39 个文件、92 个区域，行覆盖率 100%；Client 当前 24 `mapped`、1 `native-upgrade-verified`、29 `unreviewed`，仍有 53 个区域缺少完整逐项行为差分证据。70 个上游行为测试尚未逐项双运行时差分；真实 Chrome Worker 生命周期、OOPIF/设备和生产 OAuth/Drive 仍未验收，不能据此宣称完整行为等价。

## 2026-10-02 Server `0.22.0` 远控与 Client 进度续接

- 按上游 endpoint/document 协议实现每个 Chrome document 的注册、序号更新、认领、跨文档导航许可及恢复；`tab.open_run` handoff 带持久化一次性标记。导航/返回意图先持久化，再在新 Document 登记后校验 Tab 与目标 URL；过期或恢复失败时终止远控 Run。
- 对照 dirty Client `0.73.2` 补齐会话进度卡耗时前缀：请求、等待、重试、授权阶段显示“已等待”，执行/生成显示“已用”；用户主动停止显示“已停止”且不再标红为失败。
- Extension 全量 Vitest：203 个文件、1,730/1,730；远控/导航/存储定向回归 75/75；聊天进度与轨迹回归 87/87；Contracts 64/64；Agent Core 114/114。各对应 TypeScript 检查通过。
- Server `0.22.0` 全量测试 217/217；Server TypeScript typecheck/build 通过。旧长轮询测试夹具已更新为 endpoint 合同，修复后全套通过。扩展 MV3 production build 通过，生成 manifest 版本仍是 `0.71.0`；WXT 有既有 500 kB chunk warning。
- 隔离 Chromium：Remote Control extension→Server→Provider 1/1；Annotation V3 分组重试及失败后继续 1/1。改动文件 Biome 与 `git diff --check` 通过。`pnpm` 启动器因 registry 签名验证失败，本轮使用仓库已安装的本地 CLI。
- 上游当前为 HEAD/origin `3523701`，Server `0.22.0`；dirty userscript `0.73.2`、73,320 行，SHA-256 `faa69e02c1a85bba026abb19602b77eb965fe0e18ee4fcff91a7d9a34e043ebc`，另有 3 个未提交测试文件。Source ledger 与 surface index 已刷新至该 dirty 快照：80,483 行、39 个文件、92 个区域、100% 行覆盖；Client 20 `mapped`/34 `unreviewed`，Server 36 `source-verified`/2 `native-upgrade-verified`。Server parity AST audit 通过；严格 ledger 仍有 54 个 Client 行为证据缺口，视觉 Oracle/baseline audit 仍为 `0.71.0`/`0.21.0`。Extension 包版本仍为 `0.71.0`。
- 本机 loopback 权限获批后运行了 HTTP 集成与 Chromium 用例；未访问生产 Server、Google OAuth/Drive 或真实 Provider。完整 Chromium E2E 未运行；仓库 Node 脚本中 Agent Evaluation HTTP 测试因默认 sandbox loopback `EPERM` 失败，Server parity 用例在 ledger 刷新后已通过。OOPIF/设备表现、真实 Chrome Worker 终止窗口、生产 OAuth/Drive 和全量逐项双运行时差分仍未验收，故不宣称 100% 等价。

## 2026-10-02 Client `0.71.0` 执行轨迹续接

- 轨迹记录覆盖每次模型响应与工具调用耗时、整次 Run 耗时、错误/不完整原因、动态 `call_tool` 目标名；聊天显示和 JSON/Markdown/HTML 导出遵守“包含执行过程”开关，HTML 对诊断文案转义。
- Worker 恢复可在原 assistant 消息仅留 `toolCallIds` 时补齐 canonical tool call；获批派发及安全工具恢复派发若异常抛出，会将结果标为 `uncertain`、保存耗时和失败轨迹并结束 Run，避免遗留在运行中/等待执行状态。
- 修复验收：Extension 全量 Vitest 203 个文件、1,713/1,713；Workflow 定向回归 113/113；Agent Core 114/114；Contracts 64/64。覆盖获批派发异常、Worker 恢复派发异常、旧轨迹 `empty_response` 文案与既有导出开关。
- Extension、Agent Core、Contracts TypeScript 检查通过；MV3 production build 通过，产物版本 `0.71.0`。本次改动 Biome 检查、source ledger progress audit 和 `git diff --check` 通过。WXT 保留已有 500 kB chunk warning；完整 Chromium E2E 未在本轮执行。
- 上游以冻结的 Client `0.71.0` 快照进行账本审计：Client/Server 源码行分区覆盖率 100%，Client 3 `native-upgrade-verified`、26 `mapped`、27 `unreviewed`；Server 36 `source-verified`、2 `native-upgrade-verified`。`mapped` 不等于行为等价，严格证据缺口为 53 个 Client 区域。当前 sibling 的 `0.72.0`/`0.22.0` WIP 删除了 ledger 引用的 `connection-fingerprint.ts`，故不能对该可变树直接复用旧 ledger。
- 当前上游实测 HEAD `20a1280babf40b2d513f33207f840e8b00472ee8`、38 个变更路径，Client `72,613` 行、SHA-256 `7a1a008af10f669e7a043f738813b50f344ccfc16a8adc7430ef00a25ce6ae26`；未修改上游。真实 Chrome OAuth/Drive、生产 Server、Worker 终止/唤醒、OOPIF/设备行为和逐项双运行时差分仍未验收。

## 2026-10-02 Client `0.71.0` 共享资料存储续接

- 基线已复核为 Client `0.71.0` / Server `0.21.0`，Client HEAD `c940619a0179814a9be4bb0989dd098a3ac3983a`，源码 SHA-256 `445f4b0328e4c0e524ebf7307aa815799bb7757a8df70af87d0dbd732af593d9`；工具合同 SHA-256 `3a3879c8d77e7c0f1fbbc4d5abc3ddac0a92afd0e50c57c55d73b6cfc6d4811d`；行为测试 69 个文件，清单 SHA-256 `e3065ee4de8275a226e5c1d0a08739a3cfad7f455ad7bd9ae6ce8b2dbd3c544b`。上游工作树干净，未修改上游。
- 本轮为旧会话 `globalJsonTaskId` → `sharedTaskId` 归一补充 Contracts 回归，覆盖旧字段丢弃、旧任务空间保留及当前字段优先级。
- Portable Archive 的旧 memo 标题与当前 160 字合同统一；161 字标题会在恢复前拒绝，回归确认原全局资料保留且 pending 恢复快照清理。
- 复审上游 `metadata-bootstrap` 区并与 MV3 隔离启动策略对照；独立 Chromium `host-bootstrap.spec.ts` 2/2 通过：站点 Service Worker 仍保持活动并控制页面，强制 Trusted Types 页未安装 default policy 且扩展 UI 正常挂载。相应 ledger 状态记为 `native-upgrade-verified`，不代表全站 CSP 或完整双运行时差分已验收。
- 共享资料 Extension 定向回归 7 个文件、162/162；Runtime Event Bus/Scheduler/队列/多会话状态 7 个文件、54/54；本轮追加归档标题边界后 `extension-archive.test.ts` 为 15/15。Extension 全量 Vitest 为 203 个文件、1,702/1,702；Contracts 62/62、Agent Core 113/113、Companion 26/26、Server 集成测试 222/222、仓库 Node 脚本 42/42。
- 完整隔离 Chromium Playwright E2E 83/83，通过服务 Worker 重启恢复、Annotation V3 分组重试、扩展工具流程、桌面/窄屏与 light/dark 视觉 Oracle。已完成工具调用视觉用例初次观察到 1 px 整体偏移，随后消息滚动区及列表盒坐标一致；单项连续五次与完整套件均通过，没有放宽断言。主空会话参考图差异 23/252,400 像素（0.0091%），FAB 差异 0。
- Extension、Contracts、Agent Core、Server、Companion 类型检查通过；Extension MV3 production build、Server TypeScript build 与 Companion production build 通过。扩展产物版本 `0.71.0`；WXT 保留既有 500 kB chunk warning。
- 本轮修改文件 Biome 通过；upstream baseline audit、surface index check、source ledger progress audit、Server parity audit 与 `git diff --check` 通过。source ledger 覆盖 79,933 行、39 个文件、92 个区域；Client 为 25 `mapped`、1 `native-upgrade-verified`、28 `unreviewed`，Server 为 36 `source-verified`、2 `native-upgrade-verified`。严格行为证据缺口仍是 53 个 Client 区域，映射不代表逐案等价。
- 首次仓库脚本与 Server 集成测试运行都被沙箱禁止本机 loopback 监听（`listen EPERM`）；在获准的本机确定性测试运行后分别通过 42/42、222/222。`pnpm` 启动器因 registry 签名验证拒绝运行，本轮使用已安装的本地 CLI。
- 真实 Chrome OAuth/Drive、生产 Server、Worker 崩溃/唤醒、OOPIF/设备行为及上游 69 个行为测试文件的逐项双运行时差分仍未验收。
- 本次继续审阅 Client `network-dom-observer`、`dom-edit-helpers`、`page-events` 与 `structured-ui` 四个区域，登记本地实现与测试路径并说明行为差异；它们仍属源码映射证据。真实外部环境、完整逐项差分和其余 28 个未审阅区域仍需后续完成。Client ledger 为 25 `mapped`、1 `native-upgrade-verified`、28 `unreviewed`，严格行为证据缺口仍为 53 个区域。

## 2026-10-01 Client `0.70.5` 对齐与交付复验

- 基线复核：上游 Client/Server `0.70.5`/`0.21.0`，HEAD `22f4a5cfab74be77b7b3741b2e445b20285d8dd3`，上游工作树干净且未修改；更正旧基线提交号与行为测试清单 SHA 拼写。
- FileSystem 新增同源会话工作区分页浏览和其他会话只读访问；跨源、写入及子代理枚举被拒绝。上游依赖 Tampermonkey GM 的 legacy 存储迁移在 MV3 中返回 `platform_limited`。
- `showAdvancedSettings` 保存在设置、Server 配置和 Portable Archive，跨标签同步并在保存失败时回滚；会话菜单新增带会话筛选的轨迹管理器入口。标注引用支持空白规范化恢复，并保留原文呈现。
- 上游设置自动保存状态文案已同步为“更改将自动保存”；更新两张设置区 1 px 布局快照。扩展与当前上游 Settings shared structure/site-save Oracle 通过。
- Extension 全量 Vitest：203 文件、1,695/1,695；定向设置、FileSystem、全局 JSON、归档、轨迹、标注和 DOM 快照回归：8 文件、167/167。完整隔离 Chromium E2E：83/83。
- Agent Core 113/113、Contracts 61/61、Companion 26/26；Server 0.21.0 全量集成测试 222/222；仓库脚本 42/42。Extension、Server、Agent Core、Contracts、Companion TypeScript 检查通过；Extension MV3、Server、Companion production build 通过。生成 manifest 与包/运行时版本均为 `0.70.5`。
- Upstream audit、surface index、source ledger progress、Server AST parity、repository credential audit、改动文件 Biome 和 `git diff --check` 通过；Biome 报 21 条 CSS 样式警告、无错误，主要来自样式隔离/层叠特异性。WXT build 保留既有大 chunk warning。
- Source ledger 覆盖 80,476 行、39 文件、92 区域，Client 21 `mapped`、32 `unreviewed`、1 `native-upgrade-verified`。严格行为证据仍缺 53 个 Client 区域；`mapped` 表示源码路径映射与本地证据，不代表逐项双运行时等价。
- 沙箱内仓库脚本测试最初因 `listen EPERM 127.0.0.1` 失败；仅对本机确定性 fixture 使用获准 loopback 执行后全绿。没有访问真实 Google OAuth/Drive、生产 Server 或真实 Provider。
- 真实 OAuth/Drive、多进程生产互操作、日常 Chrome Service Worker 崩溃窗口、OOPIF/设备差异，以及上游 68 个行为测试文件的逐项双运行时差分仍未验收。

## 2026-10-01 Client Markdown 链接协议续验

- 对照当前 Client `0.70.5` 的 `sanitizeHref`，修复扩展 Markdown 将 `magnet:` URL 交给 `react-markdown` 默认白名单后失效的问题；现在放行上游支持的 HTTP(S)、mailto、magnet 和站内绝对路径，其余链接退回 `#`。图片仍只允许 HTTP(S) 和既有 `data:image` 白名单。
- `ChatShell.test.tsx` 定向测试 74/74，通过磁力链接、站内路径、可执行协议拦截及既有图片/灯箱行为；本地 Chromium 全量差分未重跑。
- `markdown` source ledger 区域已完成源码路径映射，但实现使用不同 Markdown 引擎，仍计入 53 个严格行为证据缺口，不能据此宣称逐项等价。

## 2026-10-01 DOM 快照语义与资源上限

- 补齐更多可交互控件和隐式角色、ARIA/关联 label 名称、复选状态、select 当前项与前 8 个选项；遍历扩展到 open Shadow Root 并标记 iframe 边界。敏感表单值、敏感 placeholder 和敏感 select 选项不进入模型快照。
- 快照最多包含 250 个节点；遍历最多扫描 20,000 个节点，并以 64 KiB JSON 上限二次裁剪，`truncated` 会告知 Agent 改用 `get_page_text` / `resolve_text`。控件值、名字、placeholder、选项和页面标题/地址均有长度限制。
- Extension `executor.test.ts` 定向测试 50/50；Chromium Provider→内容脚本快照 E2E 1/1，验证了 open Shadow Root、复选/select 状态、截断标记与密码值脱敏。测试按节点顺序构造页面，Provider envelope 和 payload 均按实际 JSON 结构解析后断言。
- 扩展 `wxt prepare`、`tsc --noEmit` 与 MV3 production build 通过；构建产物 5.55 MB，保留已有大 chunk warning。改动 TS/TSX Biome 与 `git diff --check` 通过。
- 仓库脚本测试 35/35、upstream audit、surface index、source-ledger progress 和 Server parity audit 通过；上游保持只读 HEAD `2fe0fe80cfbcb104ad416a43a03784868e6d15ba`。
- 环境中的 `pnpm@9.15.9` 启动器因 registry 签名无法验证而拒绝运行，本轮用仓库已安装的本地 CLI 完成了扩展检查、构建、定向测试和审计。静态/local evidence 不等于上游 68 个行为测试逐项双运行时差分。
- source ledger 将 `dom-snapshot` 完成源码路径映射，Client 状态为 19 `mapped`、1 `native-upgrade-verified`、34 `unreviewed`；严格行为证据检查仍有 53 个 Client 区域未完成。上游仍保持只读 HEAD `2fe0fe80cfbcb104ad416a43a03784868e6d15ba`。

## 2026-10-01 多会话运行时重试幂等

- Runtime Event Bus 同 correlation 重放只返回已提交事件，不会重复通知监听器；runtime Agent 入队将 `lastQueuedOccurrenceAt` 回执和队列项写入同一 IndexedDB 事务。重试即使发生在旧队列项已被消费后也不会再次启动 Agent；后续周期触发仍会建立新队列项。
- Extension 全量 Vitest：199 个文件、1657/1657；最新定向 Event Bus/RunQueue/AgentTaskExecutor：3 个文件、27/27。Contracts 定向测试 48/48；Extension 与 Contracts TypeScript、MV3 production build 通过，保留既有 500 kB chunk warning。上游 runtime-loop 41/41，仓库脚本 35/35。
- Chromium host-bootstrap E2E：2/2，覆盖受控 Service Worker 与严格 Trusted Types 页面的 UI 启动。Upstream audit、surface index、source-ledger progress、Server parity、`git diff --check` 通过。source ledger 行覆盖 100%，Client 19 `mapped`、1 `native-upgrade-verified`、34 `unreviewed`，仍有 53 个 Client 区域缺完整行为证据。
- `metadata-bootstrap` 记为 `native-upgrade-verified`：隔离 Chromium 验证扩展 UI 在页面 Service Worker 持续控制和 enforced Trusted Types 下正常启动，未改变页面默认策略。真实 Chrome Service Worker 崩溃窗口、真实 OAuth/Drive、生产 Server 和 68 个上游行为文件的逐项双运行时差分仍未验收。

## 2026-10-01 阅读辅助结构结果与上游账本续审

- 阅读辅助完成器现解析结构化 `kind`、译文、释义和来源，来源仅保留去重后的 HTTP(S) URL；旧纯文本模型结果继续可用，并从独立来源段提取安全链接。结果贯穿 Research Anchor 持久化、重试、卡片展示和提升到主会话。
- Inline Agent 上游区域已补全源码路径、上游符号和现有 Vitest/Chromium 证据映射。此状态仅为 `mapped`；hover UI 差异及逐项双运行时验收仍未完成。
- Extension 定向 research Vitest：62/62；完整 Extension Vitest：199 个文件、1653/1653。首次全量运行有一条 ChatShell 焦点断言失败，独立用例 1/1 通过后完整复跑 1653/1653。
- 最终 MV3 production build、Extension TypeScript、改动文件 Biome、`git diff --check` 通过；WXT 保留既有大 chunk warning。完整隔离 Chromium E2E 82/82，含 research 子套件 10/10；一项关键 UI 像素差异为 23/252,400（0.0091%），FAB 区域差异为 0。
- 仓库脚本 35/35、upstream audit、surface index、source-ledger progress、Server parity、repository credential audit 通过。source ledger 92 区域、源码分区 100%；Client 16 `mapped`、38 `unreviewed`，严格完整行为证据仍缺 54 个区域；Server 36 `source-verified`、2 `native-upgrade-verified`。
- 上游 `../web-assist-server` 未改动，HEAD 仍为 `2fe0fe80cfbcb104ad416a43a03784868e6d15ba`。本轮未重跑 Server 222 项、Contracts/Agent Core/Companion 独立套件；真实 OAuth/Drive、生产 Server、日常 Chrome OOPIF/Worker/设备行为和 68 个上游文件逐案双运行时差分仍未验收。`pnpm@9.15.9` 因 registry 签名无法验证，本轮通过仓库已安装的本地二进制验证。

## 历史复验：2026-10-01 Client `0.69.0` 对齐增量

- Annotation V3 分页 cursor 绑定页面、筛选条件（含 tombstone 可见性）及记录 ID/revision；翻页期间筛选或记录快照变化返回 `STALE_CURSOR`，损坏 cursor 返回参数错误。定向服务测试 18/18。
- Extension 全量 Vitest：198 个文件、1,645/1,645 通过；完整隔离 Chromium E2E：82/82 通过。新增 E2E 覆盖同组阅读辅助顺序重试、中间项 Provider 失败后继续、IndexedDB 结果及执行轨迹落盘/ZIP 导出。
- 仓库脚本 35/35；上游基线审计、surface index、source-ledger progress、Server AST parity、改动文件 Biome 与 `git diff --check` 通过。source ledger 源码分区覆盖率 100%，Client 12 `mapped`、41 `unreviewed`，严格检查仍列 53 个 Client 区域未具完整行为级证据。
- 上游工作树保持只读；Client `0.69.0` / Server `0.21.0` 快照未改变。本地 fixture 和测试不能替代真实 OAuth/Drive、生产 Server、日常 Chrome OOPIF/设备行为及 68 个上游行为测试逐项双运行时差分；这些边界尚未验收。

## 2026-10-01 Annotation V3 同页顺序差异修复

- 对照上游 `PageAnnotationRepository.list()`，发现扩展同页分页按更新时间降序，而上游按更新时间升序后按 ID 排序；已统一扩展排序，并新增稳定 tie-break 单测。跨页面摘录库仍维持最近更新优先。
- 分页 cursor 绑定页面、筛选条件及记录 ID/revision；数据集变化会返回 `STALE_CURSOR`，格式损坏则返回参数错误。单测覆盖顺序、正常续页、stale 和 malformed cursor。
- Extension `annotation-v3.test.ts`：18/18；Extension TypeScript 检查和改动文件 Biome 检查通过；WXT MV3 production build 通过，保留既有 500 kB chunk warning。
- 隔离 Chromium E2E：新增分组重试用例 1/1 通过。用例从真实内容脚本/IndexedDB 渲染分组详情，经本地 Provider fixture 顺序重试三条；中间条目返回 400，后续仍成功，最终持久 revision 为 2/1/2。它只证明隔离 fixture 行为，不代替对 Tampermonkey 的整套双运行时逐项差分。

## 2026-10-01 Client `0.69.0` 对齐续验

- 修正 FAB 基础图标的缩放差异，并更新停止按钮和轨道视觉断言；上游将工具入口放在 FAB 内，扩展将其作为独立原生按钮呈现。Visual Oracle 隐藏这项扩展原生控件后比较共享图面，FAB 像素差异为 0。
- Annotation V3 复核确认扩展已有分组详情卡、条目入口触发同组顺序重试以及单项失败后继续处理的本地回归；无需重复实现。
- Extension 全量 Vitest：198 个文件、1,645/1,645 通过；Contracts 61/61、Agent Core 106/106、Companion 26/26；仓库脚本 35/35。
- Chromium E2E：82/82 通过，覆盖注释分组重试、执行轨迹 ZIP 导出、下载恢复、Service Worker 重启、Lifecycle Hook 审批、Drive fixture、设置及关键视觉 Oracle。FAB 图像差异 0；下载恢复读取的是隔离 Chromium profile 的下载文件。
- Extension、Contracts、Agent Core、Companion、Server TypeScript 检查通过；Server 测试 222/222；WXT MV3、Server 和 Companion build 通过。WXT 保留既有 500 kB chunk warning。
- Upstream audit、source surface index、source-ledger progress、Server AST parity、repository credential audit、`git diff --check` 通过。Source ledger 覆盖 78,334 行、39 个文件、91 个区域；Client 为 12 `mapped`、41 `unreviewed`，仍有 53 个 Client 区域缺完整行为证据。
- 改动文件 Biome 检查 56 个文件、无错误，保留 22 条 CSS warning。全仓 Biome 仍有未改文件的存量诊断；`pnpm` 因 registry 签名校验不可用，本轮使用已安装的本地 CLI。
- 尚未用真实 Google 账号验证 OAuth/Drive、未对生产 Server 执行互操作、未在日常 Chrome 配置验收 OOPIF/设备行为，也未对 68 个上游行为测试逐项做双运行时差分；本地 fixture 结果不覆盖这些边界。

## 2026-09-30 Client `0.69.0` 执行轨迹续接与交付复验

- 上游干净工作树 HEAD `2fe0fe80cfbcb104ad416a43a03784868e6d15ba`，Client `0.69.0`（71,559 行，SHA-256 `c8245cdccc5a67408fd5e0e139643054a943edcf24feff85b4709b300c3892c0`），工具合同 63 项；行为测试 68 个文件。Server `0.21.0`、38 个源码文件，SHA-256 `d0c3b0420ff778d51bd7d1dfbec0ba043f6a8a72ef8d702375c7fa82e8c84ac3`。
- 扩展同步到 `0.69.0`；执行轨迹覆盖设置、事件和 payload 持久化、脱敏、限额/留存、运行中途开始记录及当前会话多轨迹 ZIP。
- 轨迹、Agent routes/workflow、Lifecycle Hook 和相关聊天/设置定向测试：9 个文件，283/283 通过；Extension 全量 Vitest：196 个文件，1,634/1,634 通过；仓库脚本：35/35 通过。
- `wxt prepare`、Extension TypeScript、WXT MV3 production build、改动 TypeScript 文件 Biome、upstream audit、surface index、source-ledger progress、Server AST parity、`git diff --check` 通过。Build 保留既有 500 kB chunk warning；本轮 Biome 有 21 条 CSS warning，无 error。
- Source ledger 覆盖 Client/Server 共 78,334 行、39 个文件、91 个区域，分区覆盖率 100%；Client 12 `mapped`、41 `unreviewed`，Server 36 `source-verified`、2 `native-upgrade-verified`；严格行为证据检查仍有 53 个 Client 区域不完整。
- 上游新增的轨迹核心逻辑已有本地实现，但本轮未运行完整 Chromium E2E；尤其真实 Chrome Service Worker 中创建 Blob URL 并经 `chrome.downloads` 导出的路径尚未验收。真实 OAuth/Drive、生产 Server、Worker 终止/唤醒、OOPIF/设备行为和 68 个上游行为文件逐案双运行时差分仍待验证。

## 2026-09-30 Lifecycle Hook 存储监听事件化

- `chrome.storage.onChanged` 通过按 Hook token、key、tab/frame/Document 绑定的 Port 推送变更；初始快照前的事件会缓冲，撤销 grant 后订阅断开。
- Extension 定向 Vitest：`lifecycle-hook-runtime.test.ts` 与 `lifecycle-hook-main-world.test.ts` 共 29/29 通过，覆盖快速连续写入逐条推送、来源标记、撤权清理及无 Port 时轮询恢复。
- 真实 Chrome Service Worker 终止/唤醒期间仍可能将离线多次写入收敛为恢复快照；Tampermonkey 双运行时事件顺序尚未验收。

## 2026-09-30 Client `0.68.1` 摘要和 Agent 并发工具恢复

- 上游基线冻结为 Client `0.68.1`、HEAD `b871330ef000190efb246593b6ce2b6e2548753d`；Client SHA-256 `48e3e6b5545663296744dd7eafc28b349079c3eee3e7e42f106299e2a02c2b0b`，工具合同 63 项，行为测试文件 65 个。Server `0.21.0` 保持 38 个源码文件和 SHA-256 `d0c3b0420ff778d51bd7d1dfbec0ba043f6a8a72ef8d702375c7fa82e8c84ac3`。
- 修复 Agent Core 批量计划事件被 `waiting_tool` 状态机拒绝的问题；新增受限并发调度，审批预检拒绝时串行回退；Run 持久活动调用 ID，并仅恢复仍匹配合同的 safe 工具。成功路径验证并发数为 3、transcript 按模型顺序写入；恢复用例验证两个搜索工具在 Worker 重启后按序提交。
- 摘要校验接受非空自由文本，缺失九段标题时只记录章节诊断，不重试；诊断不包含摘要正文，超限用户原文继续由程序保留。
- Extension 全量 Vitest 193 个文件、1,614/1,614；Agent Core 8 个文件、106/106；Contracts 5 个文件、61/61；Companion 8 个文件、26/26；仓库脚本 35/35。各 workspace TypeScript 检查通过。
- WXT Manifest V3 production build、Server TypeScript build、Companion bundle build 通过；改动文件 Biome、upstream audit、surface-index check 和 Server parity audit 通过。WXT 保留既有 500 kB chunk warning；Server parity 为 36 个 `source-verified`、2 个已记录差异。
- Source ledger 覆盖 73,930 行、39 个文件、91 个区域，源码分区覆盖率 100%；Client 13 `mapped`、40 `unreviewed`，Server 36 `source-verified`、2 `native-upgrade-verified`。严格行为证据审计仍列出 53 个 Client 区域未完成，不能据此宣称全量等价。
- 未验收真实 Google OAuth/Drive、生产 Server、目标 Chrome Service Worker 终止/唤醒、OOPIF/设备行为和 65 个上游行为文件逐项双运行时差分。

## 2026-09-29 Annotation V3 同组重试语义

- 上游点击任一阅读辅助记录会通过同组回调顺序重试记录；扩展条目按钮之前只重试当前记录。本轮改为与上游一致，条目级和组级入口都顺序处理该组翻译/解释记录，单条失败不会中止后续项。
- 新增回归覆盖三条同组记录、排除非阅读辅助项、第二条失败后继续重试第三条；Annotation V3 定向 Vitest 17/17，Extension 全量 Vitest 189 个文件、1,577/1,577；Extension TypeScript、改动文件 Biome 与 WXT production build 通过。
- Production build 成功，保留既有 500 kB chunk warning；本轮未运行完整 Chromium E2E。

## 2026-09-29 页面工具撤权后登记回归

- `webAssistBridge.registerTools()` 现在在页面扩展桥关闭时立即拒绝，与 `webAssistAgent.registerTools()` 的生命周期门禁一致。
- 新增回归覆盖关闭期间尝试登记、随后重新启用；登记结果明确失败，重新启用后的工具列表仍为空，防止撤权期间写入的代码在后续启用时复活。
- 页面桥定向 Vitest 21/21；Extension 全量 Vitest 189 个文件、1,576/1,576；`wxt prepare`、Extension TypeScript 检查、改动 TypeScript 文件 Biome 检查和 WXT production build 通过。构建保留既有 500 kB chunk warning。
- 仓库脚本 35/35；upstream audit、surface-index check、source-ledger progress、Server AST parity、repository credential audit 和 `git diff --check` 通过。source ledger 覆盖 Client/Server 共 73,930 行、39 个文件、91 个区域；Client 为 14 `mapped`、39 `unreviewed`，另有 53 个 Client 区域未达到完整行为证据状态。
- 未重跑完整 Chromium E2E；此前 76/76 是确定性 fixture 结果。真实 OAuth/Drive、生产 Server、目标浏览器 OOPIF/Service Worker 生命周期及逐项双运行时差分仍未验收。
- 该修复不启用 `runtime:"privileged"` 或跨文档 `persist:true`。这两项仍需要扩展可信 UI 按 origin、工具代码摘要和权限摘要审批，并补齐撤权、代码变更及备份生命周期。

## 2026-09-29 HTML 交付验证静态提示

- 对齐上游 `verify_html` 的静态检查，新增空 body 警告和图片/脚本资源依赖信息；隔离渲染、运行时错误捕获和按需截图仍走扩展 sandbox。
- `complete-tools.test.ts` 定向测试 60/60；Extension 全量 Vitest 189 个文件、1,576/1,576；Extension TypeScript 检查、改动文件 Biome 和 WXT production build 通过。构建保留既有 500 kB chunk warning。
- source ledger 将 `verification-tools` 映射到 `file-tools.ts`、隔离 sandbox 和对应回归；当前 Client 为 14 `mapped`、39 `unreviewed`，严格账本仍有 53 个区域未达到完整行为证据。仓库脚本 35/35、upstream audit、surface-index、ledger progress、Server parity、credential audit 与 `git diff --check` 通过。

## 2026-09-29 Runtime Plugin 注销边界与交付复验

- `webAssistAgent.unregisterRuntimePlugin()` 在页面桥未建立扩展连接或已 dispose 时会立即拒绝，分别返回“桥尚未连接”和“桥未启用”；不再发送无法路由的 RPC 并等待 5 秒超时。
- 新增两条回归；页面桥定向 Vitest 20/20。Extension 全量 Vitest 189 个文件、1,574/1,574；Extension TypeScript 检查、改动文件 Biome、WXT production build 通过，MV3 构建保留既有大 chunk 提示。
- 仓库脚本 35/35；upstream audit、surface-index check、source-ledger progress、Server AST parity、repository credential audit 与 `git diff --check` 通过。source ledger 将上游 `startup` 区完成源码路径审阅并记为 `mapped`；当前 Client 为 12 `mapped`、41 `unreviewed`，严格行为证据状态仍不完整。
- 未重跑完整 Chromium E2E；上一份 76/76 为确定性 fixture 历史记录。`runtime:"privileged"` 与 `persist:true` 仍是页面桥显式拒绝的兼容差异，真实 OAuth/Drive、生产 Server、OOPIF/Worker 生命周期及逐项双运行时差分仍待相应环境验证。

## 2026-09-29 Client `0.66.1` 会话头与上游基线续验

- 当前只读上游为干净 `main` / `origin/main` HEAD `18a2921c36f691ed9d7fbb974ad3b3da958dbc95`；Client 67,155 行，SHA-256 `e16a40edaafb81e9d63a3b2031e98f57a7674e248fd0c3e13582584940a7d915`；工具合同 63 项；64 个上游行为测试文件清单 SHA-256 `f38f921149ec483acc8c5fc638b7738f3aa0168a33ca162dbac0bb6753da6195`。Server `0.21.0` 的 38 个源码文件 SHA-256 保持 `d0c3b0420ff778d51bd7d1dfbec0ba043f6a8a72ef8d702375c7fa82e8c84ac3`。上游只读，未修改。
- 相比上一条 Client 哈希，上游仅把 `uid` 参数缺省值设为空字符串。实际无参 `uid()` 调用没有出现（唯一文本匹配位于注释）；强类型扩展 ID 创建都要求显式业务前缀，因此没有需要改动的运行路径。
- Provider `x-session-id` 已贯通三类 adapter、主/子 Agent、一般与上下文溢出重试、图片恢复重试、视觉解释、截图、Auto Steering、标题、失败反思、模型处理和记忆摘要。图片恢复后的重试沿用会话 ID。
- 扩展全量 Vitest：189 个测试文件、1,572/1,572 通过。Agent Core 95/95、Contracts 58/58、Companion 26/26、仓库脚本 35/35 通过。Server 完整测试在受限沙箱内 190/222 通过，另外 32 项因绑定本机 loopback 返回 `listen EPERM`；没有绕过沙箱监听策略。
- Extension、Agent Core、Contracts、Companion、Server TypeScript 检查通过；WXT、Server 和 Companion production build 通过。WXT 生成 Manifest V3 版本 `0.66.1`，保留既有 500 kB chunk warning。
- Upstream audit、surface-index check、source-ledger progress audit、Server AST parity、`git diff --check` 通过。账本覆盖 Client/Server 共 73,930 行、39 个文件、91 个区域；Client 为 11 `mapped`、42 `unreviewed`，Server 为 36 `source-verified`、2 `native-upgrade-verified`。53 个 Client 区域仍不具备完整行为级证据。
- Annotation V3 分组详情卡、失败项单独重试及同组顺序批量重试已有实现和 `annotation-v3.test.ts` 回归，不是当前缺失项。
- 尚未完成真实 Google OAuth/Drive、生产 Server、目标浏览器 Service Worker 终止/唤醒、OOPIF/设备差分及 64 个上游行为测试逐案双运行时验证。页面工具桥也仍拒绝 `runtime:"privileged"` 与 `persist:true`；这两项是明确的本地兼容差异。

## 2026-09-29 Client `0.66.0` 录制取消恢复与基线续接

- 上游稳定快照：干净 `main` / `origin/main` HEAD `18cdeca088db850d32e8911c45ac1fd1a79eb900`；Client 67,135 行，SHA-256 `0b33791af25c196951f21937e98f5910f452afab73dfa18ef5dd0e6e98760a55`，63 项工具合同，64 个行为测试文件的清单 SHA-256 `ffe830b1ed49ad765c2338a65aa857bb7d1db52cd831e73a798ae0090c414dd1`。Server `0.21.0` 38 个文件，SHA-256 `d0c3b0420ff778d51bd7d1dfbec0ba043f6a8a72ef8d702375c7fa82e8c84ac3`。
- 录制取消定向回归：`complete-tools.test.ts` 与 `executor.test.ts` 共 103/103 通过；覆盖文件恢复、取消期间写操作拒绝、不同尝试使用唯一删除 operation ID、状态变化后跳过取消，以及内容执行器对预期录制 ID/更新时间的同步校验。Extension TypeScript 检查通过，5 个改动 TypeScript 文件 Biome 检查通过。
- 全量测试通过：Extension 186 个文件 / 1,561 项，Agent Core 92 项，Contracts 58 项，Companion 26 项，Server 222 项，仓库脚本 35 项。
- Extension、Agent Core、Contracts、Companion、Server TypeScript 检查通过；WXT、Server TypeScript 和 Companion production build 通过。生成的 Manifest V3 版本为 `0.66.0`。WXT 保留既有 500 kB chunk 警告。
- 改动文件 Biome、`git diff --check`、repository credential audit、upstream alignment audit、surface-index check、source-ledger progress audit 和 Server AST parity audit 均通过。Server AST parity 为 36 个 `source-verified`、2 个 `native-upgrade-verified` 文件。
- Source ledger 覆盖 73,910 行、39 个文件、91 个区域；Client 11 `mapped`、1 `native-upgrade-verified`、41 `unreviewed`，Server 36 `source-verified`、2 `native-upgrade-verified`。严格账本仍有 52 个 Client 区域未达到行为级完整证据；100% 行覆盖不代表 100% 功能等价。
- Annotation V3 分组详情卡、单项重试和同组顺序批量重试在扩展中已有实现与回归；本轮没有重复添加。
- Contracts 新增 `@types/node@24.10.1` 开发依赖并把 Node 加入 `tsconfig` 的 `types` 列表，使 `node:vm` 测试可正常类型检查。离线 `pnpm install` 本轮未完成；验证使用工作区已安装的工具，依赖与锁文件已同步。
- 未执行 Chrome 安装后完整 UI、真实 OAuth/Drive、生产 Server、Service Worker 终止/唤醒、OOPIF/设备或 64 个上游行为测试文件对应功能的逐案双运行时差分；这些仍需各自环境证据。

## 2026-09-29 Client `0.64.9` 压缩协议、技能发布和录制对齐

- 上游冻结快照：HEAD `58516f9a3ba14f9f65400767325fe7db9d647677`，Client 66,023 行，SHA-256 `24fed8e4106f74640304ec98bc1f7ec0645d7d51637f98a49d4910700cbbde9f`；行为测试清单 62 个文件，SHA-256 `b8a794ab9fe8a3ae3b7f97afeaddad802e1f9bfca4f76d0cc2b694851d7afe3a`。工具合同 62 项；Server `0.21.0` 快照和 UI 指纹未变。上游工作树仍有未提交源码、测试与未跟踪 dataset，本项目未改动上游。
- 对齐九段上下文摘要，要求九个标题与正文齐全；normal/super 输出上限均为 8,192 tokens。上下文超限回归覆盖连续三次收缩预算，校验/可重试错误最多重试两次；默认压缩超时同步为 300 秒。技能发布回归验证旧已发布 schema 中敏感 enum 会被清除，清理后重复发布不再写入。敏感录制事件先检查原始目标，再将普通编辑器后代归一到宿主。
- Extension 全量 Vitest：184 个测试文件、1,543/1,543 通过。对齐增量定向回归 5 个文件、173/173 通过；Contracts 完整 Vitest 5 个文件、57/57 通过。
- Extension TypeScript 检查、Contracts TypeScript 检查、改动文件 Biome、仓库脚本测试 35/35、仓库 credential audit、upstream alignment audit、surface-index check、source-ledger progress audit、Server AST parity audit 与 `git diff --check` 通过。Server AST parity 报告 36 个 `source-verified`、2 个 `native-upgrade-verified` 文件及 2 个已记录差异（`server/auth/auth-tenant`、`server/version`）。
- MV3 production build 成功；生成 manifest 为 `0.64.9` / Manifest V3。产物包含 `html2canvas-pro` 和许可证，资源 SHA-256 `4a66f576c0f7da700f7d31f10cb7f7a75bf3513ada7f1b6dfbad017950ec0819`。构建保留既有大 chunk 警告。
- Source ledger 覆盖 72,798 行、39 个文件、91 个区域；Client 11 `mapped`、1 `native-upgrade-verified`、41 `unreviewed`，Server 36 `source-verified`、2 `native-upgrade-verified`。严格账本仍有 52 个 Client 区域不具备完整行为证据；行覆盖率不能证明逐项双运行时等价。
- 未执行 Chrome 安装后完整交互、真实 Google OAuth/Drive、生产 Server、Service Worker 终止/唤醒、OOPIF/设备行为和 62 项逐案双运行时差分；这些仍需各自环境证据。

## 2026-09-29 Client `0.64.8` 技能参数和演示录制对齐

- 上游 Client dirty-worktree 快照与行为测试清单各连续双读稳定（实际连续四次）；HEAD `c2e820af4929e3ccc554332116a73bac30e1c5a1`，Client SHA-256 `70823fecab991aa5492aa7a61ea30dfce74866268e251a35c7cd6ea12761a6c3`，65,975 行；62 个行为测试文件，清单 SHA-256 `4b47b83dddcb0d22076a564efda1ecf62e3264777500786c95ed928616be618c`；62 个工具合同。Server `0.21.0` 的 38 个 TypeScript 文件摘要不变。
- 定向 Extension Vitest：`skill-guides.test.ts`、`skill-recording.test.ts`、`complete-tools.test.ts`，64/64 通过；覆盖 enum 敏感值剔除与日期/年份豁免、100/20 项限制、空 enum 和旧持久化 schema 校验、枚举外运行参数拒绝、contenteditable 正文在步骤和本地存储中不落盘。
- Extension TypeScript 检查通过；Biome 针对本轮变更文件发现并修正一个回调返回值规则。全量 Extension Vitest、workspace 类型检查、MV3 production build、仓库脚本测试及对齐审计的最终结果仍待本轮结束前补录。
- source ledger：39 个文件、91 个区域、72,750 行；Client 11 `mapped`、1 `native-upgrade-verified`、41 `unreviewed`，Server 36 `source-verified`、2 `native-upgrade-verified`。严格账本仍有 52 个 Client 区域缺少完整行为级证据。
- 未验收真实 Google OAuth/Drive、生产 Server、Chrome Service Worker 终止/唤醒、OOPIF/目标设备行为及 62 项逐案双运行时差分；不以静态索引和本地回归替代这些证据。

## 2026-09-29 Client `0.64.7` 对齐续接

- 上游 Client 源码与 HEAD 双读稳定；严格 upstream audit 固定 Client `0.64.7`、Server `0.21.0`、62 个工具合同、62 个行为测试文件。surface index 与 source ledger 由当前稳定快照重新生成。
- 定向 Extension Vitest：context-summary、workflow、runtime-customization 三个文件，117/117 通过；覆盖摘要分块、五段校验、格式重试、超限后缩小预算、停止/超时和 Acorn 技能脚本语法边界。
- 完整 Extension Vitest、各 workspace 类型检查、生产构建、Chromium E2E、仓库脚本、格式检查及 Server parity 检查将在本轮最终验收后补录。
- source ledger 当前 39 个文件、91 个区域、72,699 行，Client 有 41 个 `unreviewed` 和 11 个 `mapped` 区域；严格完整审计仍不能证明 Client 全部行为级等价。真实 OAuth/Drive、生产 Server、Service Worker 终止/唤醒、OOPIF/目标设备行为和 62 项双运行时差分未在本地验证。

## 2026-09-28 Client `0.64.3` 记忆压缩排序与交付复验

- 记忆更新按 `updatedAt` 排序；自动压缩摘要作为旧历史优先进入下一轮压缩。新增回归确认较早创建但刚编辑的记录会完整保留，跨作用域同时间戳仍保持全局记忆先于站点记忆。
- Extension 全量 Vitest：180 个文件、1512/1512；Contracts 56/56、Agent Core 86/86、Companion 26/26；Server 本地回环集成测试 222/222；仓库脚本测试 35/35。
- Extension、Contracts、Agent Core、Companion、Server TypeScript 检查通过；Server TypeScript build、Companion esbuild、WXT prepare 和 MV3 production build 通过。生成产物 `apps/extension/.output/chrome-mv3/manifest.json` 的版本与 Extension 包版本均为 `0.64.3`。构建保留现有大 chunk warning。
- 改动文件 Biome、`git diff --check`、仓库 credential audit、upstream alignment audit、surface index check、source-ledger progress audit 和 Server AST parity audit 通过。Server parity 为 36 个 `source-verified`、2 个 `native-upgrade-verified` 模块。
- Source ledger 覆盖 Client/Server 共 71,198 行、39 个文件、91 个区域；Client 为 12 `mapped`、1 `native-upgrade-verified`、40 `unreviewed`，严格检查仍有 52 个区域未达到行为级验证标准。源码分区覆盖和本地测试不证明双运行时完整等价。
- 默认沙箱禁止 Server 测试绑定 `127.0.0.1`，所以初次运行有 32 项 `listen EPERM`；在仅允许本机回环监听的提升运行中，完整 222 项通过。当前 `pnpm@9.15.9` 因 registry 签名无法验证而拒绝启动；本轮使用仓库已安装的本地二进制完成验证，没有重新安装依赖。
- 未执行真实 Google OAuth/Drive、生产 Server、真实浏览器 Worker 终止/唤醒、OOPIF/目标设备表现和 62 项逐案双运行时差分；这些仍需相应环境证据。

## 2026-09-28 Client `0.63.11` 上游变更续接

- 当前 sibling 上游 HEAD `2855b5c`，工作树保留 3 个未提交文件；本地以稳定读取的 dirty Client 源码和行为测试建立基线，不修改 sibling。Client SHA-256 `47383a7f98144de56bbd6939bbc7ccb3fcaf6449e97bda1e8bf5bc692d34cbe5`，64,240 行；工具合同 SHA-256 不变；62 个行为测试文件清单 SHA-256 `e108bca8d63f283bf0cc49f43e89256db986151579d48dc64c07494861841a0e`。
- 本地 FAB DOM/CSS 已同步环形流光、working/waiting/responding 的速度差异、attention/retrying/stopping 色态和 reduced-motion 静态状态；版本、upstream audit、surface index 与 source ledger 已同步 `0.63.11`。
- 完整 Extension Vitest：179 个文件、1497/1497 通过；此前唯一失败为测试仍期待旧内部 `approval` phase，该断言已改为面向用户的 `attention`。
- WXT `prepare`、Extension/Agent Core/Contracts TypeScript 检查与 WXT 生产构建通过。生产构建保留既有 500 kB chunk warning。
- Chromium 通知/FAB 用例：1/1 通过，覆盖运行阶段环形流光、关闭面板后的状态标签、失败徽标/图标、Toast 和 Chrome 通知。首轮使用了旧 `.output` 构建产物；重新构建后复验通过。
- Chromium host bootstrap：2/2 通过，验证本机 Service Worker 控制下的 document-start 注入和 Trusted Types 强制策略下的页面挂载。
- 仓库脚本测试 35/35，strict upstream audit、surface index check、source-ledger progress audit、Server parity audit、改动文件 Biome 与 `git diff --check` 均通过。
- Source-ledger progress audit 覆盖 Client/Server 共 71,015 行、39 个文件、91 个区域；Client 为 14 `mapped`、2 `native-upgrade-verified`、37 `unreviewed`。严格 source-ledger audit 仍失败：51 个 Client 区域没有完整行为级证据（14 个 `mapped`、37 个 `unreviewed`）。这不表示上述功能均未实现，但账本不足以证明完整行为等价。
- 真实 OAuth/Drive 账号、生产 Server、Chrome Worker 终止/唤醒、OOPIF/目标设备行为及 62 项逐案双运行时差分仍未验收；本机 fixture、单项 Chromium E2E、静态审计和本地测试均不覆盖这些边界。

## 2026-09-28 Client `0.63.10` 对齐续接

- 扩展已与上游 HEAD `2855b5c`、Client `0.63.10` / Server `0.21.0` 对齐；上游工作树只读且干净。Client 源码 SHA-256 `99c3e257702f54d18f36eca4c4c00606d2f1e82265dff1f6d8878bcb3bf4dba7`，行为测试目录 62 个文件。
- FAB 阶段优先级与状态标签改为用户状态映射；补充停止优先、整理优先于生成、模型等待映射回归。此前复核也确认 Annotation V3 分组详情卡、逐项重试、同组批量顺序重试已有代码和回归。
- Extension 全量 Vitest：179 个文件、1496/1496；WXT `prepare` 与 `tsc --noEmit` 通过；WXT production build 通过，保留现有大 chunk 提示。仓库脚本测试 35/35、strict upstream audit、surface index check、Server parity audit 通过。
- Source-ledger progress audit 通过并覆盖 Client/Server 共 71,023 行、39 个文件、91 个区域；严格 source-ledger audit 因 37 个 `unreviewed` 与 15 个 `mapped` Client 区域未达到完整验证状态而失败。`mapped` 和本地 Vitest 不代表完整行为等价。
- 首次改动文件 Biome 检查发现 TS/TSX 导入/格式及两个 React hook 依赖问题；已修复并加入稳定依赖。本记录最终 Biome 和 `git diff --check` 状态以本轮复验输出为准。
- 未执行真实 OAuth/Drive、生产 Server、目标设备 OOPIF 和 62 项逐案双运行时差分；本地测试不覆盖这些边界。

## 2026-09-28 Auto Steering 对齐回归

- 对比上游 `maybeAutoSteer` 区段后，扩展新增 10 分钟续跑计数窗口、持久 `lastAutoSteeringAt`、旧 Run `updatedAt` 回退；Judge 接受 JSON 围栏/外围说明，并将附件名称、MIME、大小及已保存图片描述纳入摘要，不读 Blob。
- 首次新增窗口用例在旧实现下失败（长任务达到 `autoSteeringMax` 后只执行 2 次 Agent）；修正后该用例通过。`workflow.test.ts` 与 `auto-steering-context.test.ts` 定向共 104/104。
- 上游 `0.63.9` 与 `356d761` 保持只读。Source ledger Client 状态为 17 `mapped`、1 `native-upgrade-verified`、36 `unreviewed`。本地回归不替代真实 Worker 终止/唤醒及 62 项逐案双运行时差分。

## 2026-09-28 Client `0.63.9` 对齐续接与交付复验

- Annotation V3 分组详情卡、失败项单独重试和同组顺序重试已在扩展代码及 `annotation-v3.test.ts` 实现；不是待实现项。
- 会话用量现跨 Run 汇总，校准按脱敏 API origin/path 与模型存储 provider prompt token 对请求估算值的最大观测比率，并影响后续 history projection 和摘要压缩预算。Portable Backup v5 往返保留校准，v4 导入迁移覆盖；本地字符/图像估算不是 provider tokenizer 的精确值。
- 本轮 Extension 全量 Vitest 176 文件、1,481/1,481；Contracts 55/55、Agent Core 86/86、Companion 26/26、Server 222/222、仓库脚本 35/35。五个 workspace TypeScript 检查、Server TypeScript build、Companion bundle build 和 WXT production build 通过。
- Chromium E2E 使用隔离临时 profile 和确定性本机 fixtures。完整 76 项首轮 75/76；唯一失败为 `tool-runtime` fixture 等待 Service Worker `runningStatus=stopped` 超时，未进入该用例产品断言；隔离重跑 1/1、完整复跑 76/76。首次无提升权限执行因 `listen EPERM 127.0.0.1` 未启动。
- 仓库脚本测试、upstream audit、surface index check、source-ledger progress、Server parity audit 通过。Client source ledger 为 16 `mapped`、1 `native-upgrade-verified`、37 `unreviewed`；Server 为 36 `source-verified`、2 `native-upgrade-verified`。源码覆盖率不等于行为等价。
- 全仓 Biome 退出码 0，保留 18 条既有 CSS warning；本轮改动的 21 个 TS/TSX 文件格式检查通过。WXT 构建保留既有大 chunk warning。真实 OAuth/Drive、生产 Server、OOPIF/目标设备和 62 项逐案双运行时差分仍未验收。

## 2026-09-27 Agent 用量显示格式

- 对齐 `fmtTokens` 与 `fmtLatency`：token 按 1,000/1,000,000 缩写为一位小数 k/M，1 秒以内耗时按毫秒显示；会话统计跨 Run 持久化，单轮 usage 仍保存在 Run。
- 校准按脱敏 API origin/path 与模型存储 provider prompt token 对请求估算值的最大观测比率，并影响后续 history projection 与手动压缩预算；Portable Backup v5 round-trip 保留，v4 导入迁移覆盖。
- 定向回归与当前交付复验记录见本节上方；本地字符/图像估算不是 provider tokenizer 的精确值。

## 2026-09-27 `var_*` 与 Lifecycle Hook 状态统一

- `var_save/load/clear` 与 Hook `runtime.state` 共享 conversation 键控 IndexedDB；覆盖无参快照、同名冲突、TTL/容量淘汰、删除清理和跨 Run/Hook 读写。`var_save` 名称 trim/字符集合同与上游一致，Hook state 允许超过 256 字符的 key。
- Dexie v24 将旧 Run 变量按 Run→Conversation 归并，并按更新时间合并 Hook 状态；Portable Backup v5 导出统一格式，覆盖 v2/v3 旧备份迁移与 v4 格式升级。
- 定向 Vitest：6 个文件、185/185；Extension 全量 Vitest：176 个文件、1477/1477；Extension TypeScript 检查和 WXT production build 通过。
- 完整 Chromium Playwright：76/76；Lifecycle Hook 定向用例 5/5，验证 MAIN-world Hook、broker、权限撤销、可信逐次审批和 300 KiB FileSystem 写入/回读。使用本机确定性 fixture，不访问真实账号或生产服务；默认沙箱首次因 `listen EPERM 127.0.0.1` 未启动，获准使用本机回环 fixture 后通过。
- 仓库脚本测试 35/35、upstream audit、surface index、source-ledger progress、Server parity、改动文件 Biome 和 `git diff --check` 通过。pnpm 启动器因 registry 签名验证不可用，验证使用仓库已安装的本地二进制；WXT 构建保留既有大 chunk warning。
- 当时 Client source ledger 为 15 `mapped`、1 `native-upgrade-verified`、38 `unreviewed`；后续已将 `usage` 纳入映射并实现按模型上下文校准。外部 OAuth/Drive、生产 Server、真实 Service Worker 终止/唤醒、OOPIF/设备行为和 62 项逐案双运行时差分仍未验收。

## 2026-09-27 Lifecycle Hook 持久化交付复验

- 补齐 `runtime.state.load()` 省略名称时读取会话 `{keys, values}` 的上游语义，并保留 `get/load/keys/clear`、7 天 TTL、单值/会话限额、最旧项淘汰、删除清理及备份恢复。
- Lifecycle Hook 文件分块现在持久化在 IndexedDB；定向 runtime、MAIN-world、backup、workflow 回归 4 文件 130/130 通过，覆盖模拟 broker 重建后 grant/stage 恢复、重复块幂等、完整 SHA-256 与会话状态隔离。
- Extension 全量 Vitest：175 文件、1474/1474；Lifecycle Hook Chromium Playwright：5/5，包括可信逐次审批与 300 KiB FileSystem 写入后读取回验。首次沙箱运行的 fixture 因 `listen EPERM` 未启动；批准后在本机回环确定性 fixture 重跑通过，不访问真实账号或生产服务。
- Extension `tsc --noEmit`、WXT production build、改动文件 Biome、严格 upstream audit、surface index、source-ledger progress、Server parity audit、仓库脚本测试及 `git diff --check` 通过。构建保留已有大 chunk warning。
- GM storage watch 使用快照轮询，可能合并间隔内的多次写入；`GM_getResourceText` 仍因未打包上游 `html2canvas-pro@2.3.9` 未实现。真实 Chrome Service Worker 终止/唤醒、OOPIF/设备、真实 OAuth/Drive、生产 Server 和 62 项逐案双运行时差分仍待验；Client source ledger 保留 39 个 `unreviewed` 区域。

## 2026-09-27 Client `0.63.9` 对齐与交付复验

- Lifecycle Hook 的 256 KiB 分块 FileSystem 写入新增 Chromium 回归：通过逐次用户审批写入 300 KiB JSONL，验证 SHA-256、IndexedDB 文件列表与读取正文。Hook 定向 Playwright 5/5；完整 Chromium Playwright 使用最新 production build 76/76。
- Extension 全量 Vitest 175 个文件、1,470/1,470；Lifecycle Hook/FileSystem/Annotation V3 上次定向回归 6 个文件、53/53。追加 Biome 可选链格式清理后，Hook runtime 单测 12/12。
- Contracts 54/54、Agent Core 83/83、Companion 26/26、Server 222/222、仓库脚本 35/35。Extension、Contracts、Agent Core、Companion、Server TypeScript 检查通过；WXT production build、Server TypeScript build、Companion bundle build 通过。
- Upstream audit、surface index check、source-ledger progress 和 Server parity audit 通过；改动文件 Biome 与 `git diff --check` 通过。生产构建保留已有大 chunk warning。
- Source ledger 共 92 个区域：Client 15 `mapped`、1 `native-upgrade-verified`、38 `unreviewed`；Server 36 `source-verified`、2 `native-upgrade-verified`。metadata/bootstrap 已映射 WXT 权限、版本与 document_start 入口；Trusted Types CSP 实机差分仍未验证。全量源码行覆盖不是行为等价证明。
- 追加修复 MAIN-world Hook FileSystem MIME 校验的生成脚本语法错误，并加入文本/供应商 JSON MIME 接受、JavaScript/XML MIME 拒绝回归。Extension 最新全量 Vitest 为 175 个文件、1,470/1,470；Lifecycle Hook Chromium E2E 5/5，包含审批后 300 KiB JSONL 写入与回读。TypeScript、WXT production build、改动文件 Biome、仓库 scripts 测试 35/35、upstream audit、surface index、source-ledger progress、Server parity 和 `git diff --check` 通过。最初全量测试中的 RuntimeTasksView 汇总回调断言与 React effect 顺序竞态已改为等待回调，复跑全量通过。pnpm wrapper 因 registry 签名无法联网校验而拒绝启动，本轮改用仓库本地二进制执行验证。Trusted Types CSP 实机差分、本地完整双运行时差分与 Service Worker 中断续传仍未验收。

- 当前扩展包和运行时版本为 Client `0.63.9`；上游只读基线为 Client `0.63.9` / Server `0.21.0`，上游工作树保留原样。
- 设置窄屏布局修正：恢复上游设置分区 12px 间距、Provider 标签/控件 6px 间距及提示文字的实际 4px 间距；完整视觉 Oracle 的 mobile-light、mobile-dark 通过，未修改 upstream Oracle 快照。更新了受影响的 `settings-provider-narrow` 基线图。
- 修复 E2E fixture 在 Service Worker 刚唤醒时 `runtime.sendMessage` 短暂没有 receiver 的竞态；只对 Chrome 明确返回的无接收端错误重试只读 `run.list`。此前完整 Chromium Playwright 74/74；加入工具审批回归后完整套件 75/75（见本节顶部）。
- Extension Vitest 170 个文件、1,438/1,438；Contracts 54/54；Agent Core 83/83；Companion 26/26；Server 222/222。全量脚本 Node tests 35/35。
- Extension、Contracts、Agent Core、Companion、Server TypeScript 检查，Server 和 Companion build、WXT production build 均通过。Biome check 退出码 0，仍报告 17 条 CSS warning 和 1 条配置 schema 版本提示（仓库配置 2.5.9、CLI 2.5.11）；WXT 仍报告现有大 chunk warning。
- Strict upstream audit、surface index check、source-ledger progress、Server parity audit 和 `git diff --check` 通过。source ledger 仍有 39 个 Client `unreviewed` 区域；100% 行覆盖与本机 E2E 不能证明完整双运行时等价。
- E2E 使用隔离 Chromium、确定性 Provider/Server/Drive fixtures；没有访问真实 Google OAuth/Drive 账号或生产 Server。真实 OAuth/Drive、生产互操作、OOPIF/worker/设备行为及 62 项逐案双运行时差分仍未验收。普通沙箱不能监听 loopback（`listen EPERM`），本轮本机隔离 fixture 在获准执行环境中通过。

## 2026-09-26 `console_logs` 持续捕获与立即读取

- 修复 isolated content 与 MAIN-world `document_start` 脚本之间一次性握手丢包；现在 MAIN-world 返回 ready ACK 后，扩展才标记连续捕获就绪。
- `console_logs` 读取前要求 MAIN-world 清空批次计时器并 flush，等待 isolated queue 批量转发和 background 入队完成；清空等待主世界确认，屏障后产生的新日志会保留。
- 定向 Extension Vitest：7 个文件、105/105；全量 Extension Vitest：168 个文件、1409/1409；TypeScript、相关文件 Biome、WXT production build 通过。MV3 manifest 将入口列为 `world: MAIN`、`run_at: document_start`。
- 完整 CDP Chromium E2E 文件：2/2，通过，包含 capture/read/clear/read 和既有截图/空闲 detach。首次 E2E 明确暴露紧邻清空后读取的 200ms 批次延迟，加入读取 flush 屏障后复验通过。
- 未覆盖真实站点、OOPIF/worker、文件 URL 授权和 62 项完整双运行时差分。上游仍为 Client `0.63.7` / Server `0.21.0`，sibling worktree 干净。

## 2026-09-25 Client `console_logs` 文档隔离

- 上游 console capture 源码与工具清空合同已复核。扩展顶层导航提交会清除该 Tab 的旧文档日志；关闭 Tab 会清理缓存。`clear:true` 返回 `{"ok":true,"cleared":true}`。
- Extension 定向 Vitest：`controller.test.ts`、`console-lifecycle.test.ts` + `complete-tools.test.ts`，65/65。
- Extension 全量 Vitest：166 个文件，限两 worker 1,394/1,394。默认 worker 首次运行有 1 条 ChatShell 键盘 tab 用例失败，单独重跑和双 worker 全量复跑均通过。
- Extension TypeScript、WXT production build、7 个改动文件 Biome、`git diff --check`、upstream audit、surface index 与 source-ledger progress 通过；构建保留既有 500 kB chunk warning。
- source ledger 为 14 个 Client `mapped`、40 个 `unreviewed`。完整 source diff、双运行时清空语义和持续 CDP 捕获仍未证明等价。

## 2026-09-25 Apps Runtime Drive transport 对齐

- Extension Apps 定向 Vitest：6 个测试文件、36/36 通过；新增覆盖 credentials omission、禁止重定向、Retry-After、403 限流分类、409 conflict、写请求不重试、超时取消以及无 Content-Length 时的流式下载上限。
- Extension 全量 Vitest：165 个文件、1,392/1,392 通过；包含 Annotation V3 分组详情卡与同组逐项重试回归。
- Extension `tsc --noEmit`、WXT production build 和改动文件 Biome 检查通过。构建保留既有 500 kB chunk warning。
- 上游 Apps 专项用例已核实为 26 项（Drive 22 项、Tool Runtime 4 项）。本地测试通过不代表真实 Google OAuth/Drive、Server 跨进程互操作或 26 项完整双运行时差分已通过。

## 2026-09-25 Lifecycle Hook 文档注册竞态修复

- Extension runtime 现在暴露当前 Document registration Promise；页面自动化与 Lifecycle Hook 的 load/save/execute/cancel 在注册完成前不会发送 document-bound RPC。BFCache 恢复会等待该文档重新注册。
- 页面自动化与 Lifecycle Hook 的 startup 单独 settle，单个 manager 失败不会阻断另一 manager。
- 定向 Extension Vitest：`runtime.test.ts` + `lifecycle-hooks.test.ts`，23/23；覆盖注册 pending、注册错误 fail-closed、BFCache 新注册等待和 Hook manager 场景。Extension `wxt prepare && tsc --noEmit` 退出码 0。
- Extension 全量 Vitest：165 个文件、1,387/1,387。首次全量执行有 1 条 SettingsView 计时用例失败，发生时并行运行 WXT/TypeScript 与审计；该用例连续独立执行 8/8、SettingsView 整文件 45/45、`--maxWorkers=2` 全量和默认 worker 全量复跑均通过。没有发现产品代码回归。
- WXT production build 成功，生成 MV3 产物，最低 Chrome 138；保留既有 500 kB chunk warning。
- Chromium `lifecycle-hooks.spec.ts` 采用 `document_start`，确认精确 origin 首次导航与整页刷新后都在 MAIN world 完成异步 Hook，1/1。默认沙箱因 loopback `listen EPERM` 未启动；本机隔离 fixture 获准执行后通过。
- 当次记录：`audit-upstream-source-ledger.mjs --allow-incomplete` 覆盖 70,635 行/39 个文件/92 个区域；36 个 Server `source-verified`、2 个 `native-upgrade-verified`、Client 12 个 `mapped` 和 42 个 `unreviewed`。Lifecycle Hook 区域为 837 行；Apps Runtime 当时尚未审阅。本轮后 Apps Runtime 已映射，当前为 Client 13 个 `mapped`/41 个 `unreviewed`。`git diff --check` 通过。
- 未运行 Contracts、Agent Core、Companion、Server 的全仓交付套件；未执行真实生产 OAuth/Drive。当前 fixture 不证明生产 Server 或 62 项完整双运行时差分。MAIN-world 特权 broker 仍未实现，GM storage、桌面通知、受控跨域请求和工具调用仍不可用。

## 2026-09-25 Client 0.63.7 Annotation V3 对齐与交付复验

- 扩展 selection toolbar/快捷键对精确匹配 Annotation V3 记录执行复用/改色；同色不写 revision，交叉或多条匹配可选择目标。注释修改使用冻结 revision，冲突保留草稿；关闭确认和保存中锁定均有测试覆盖。
- 上游新增后的批注相关 userscript 测试：2 个文件、259/259；扩展 `PageAgentApp.test.tsx` + `research.test.tsx`：118/118；Annotation V3 renderer/service：16/16；扩展全量 Vitest：165 个文件、1385/1385。
- Chromium `e2e/research.spec.ts`：新增 Inline 未发送草稿跨整页刷新恢复用例后为 9/9；完整 Chromium E2E：70/70（单 worker，当前 0.63.7 源码 Oracle 与本机隔离 fixtures）。新增用例确认草稿已写入后关闭卡片，整页刷新并点击持久锚点可恢复输入。
- Extension TypeScript `tsc --noEmit`、WXT production build 通过；生成 manifest 版本 `0.63.7`、最低 Chrome `138`。构建保留既有 500 kB chunk warning。
- Contracts 54/54、Agent Core 82/82、Companion 26/26、Server 222/222；各包 TypeScript 检查通过，Server TypeScript build 和 Companion bundle build 通过。
- 脚本测试 35/35；upstream audit、surface index、source-ledger progress、Server parity 和 `git diff --check` 通过。全仓 Biome 退出码 0，保留 17 条既有 CSS warning。
- 当时 Client 源码账本为 42 个 `unreviewed`、11 个 `mapped` 区域；当前计数见本文件 Lifecycle Hook 最新记录。`mapped` 不代表双运行时 Oracle 等价。真实 OAuth/Drive、生产 Server、日常浏览器 OOPIF/设备行为和 62 项完整逐案双运行时差分仍未验收。

## 2026-09-25 页面工具 factory 延迟实例化

- 上游页面工具的字符串 IIFE 现只在注册阶段编译；列举工具不会执行页面代码，首次实际调用时才构造闭包实例。串行调用复用空闲实例以保留闭包状态，并发调用仍各自创建实例。
- 页面桥定向 Vitest：18/18；新增回归确认注册和列表读取均无 factory 副作用，首次执行后闭包状态被复用。Extension TypeScript 检查通过。
- Extension 全量 Vitest：165 个文件、1371/1371。第一次全量运行有 1 个 SettingsView 失焦保存用例失败；该用例单独重跑 1/1、SettingsView 文件 45/45 均通过，全量重跑 1371/1371 通过，需留意全量并发/时序间歇性。
- 本地 Playwright `runtime-tools.spec.ts`：3/3，包含页面提供的 runtime tool；沙箱运行因 loopback `listen EPERM` 未启动 fixture，获准后在本机 loopback fixture 通过。
- Settings shared-structure Visual Oracle：1/1 通过；上游和扩展均为默认折叠高级选项。旧的 `capabilities advanced` 前置状态差异记录已被当前源码和此项实测结果取代。
- WXT production build、extension TypeScript、改动 TS 文件 Biome、脚本测试 35/35、strict upstream audit、surface index check、source-ledger progress audit、Server parity audit 和 `git diff --check` 通过。构建保留既有大 chunk warning。
- 当前 Client `0.63.5` / Server `0.21.0` 快照未漂移。Source ledger 仍有 48 个 Client `unreviewed` 区域；真实 OAuth/Drive、生产 Server、目标浏览器 OOPIF/设备行为及 62 项逐案双运行时差分仍未完成。

## 2026-09-25 页面工具跨 realm 取消与交付复验

- 页面工具 `signal`、`runtime.signal`、`runtime.fetch.page()` 与 `runtime.fetch.gm()` 使用目标页面 realm 的 `AbortSignal`；`gmFetch` 白名单受注册 capability 限制且只调用页面 fetch。扩展任务取消会桥接到该 signal，调用完成后移除监听器。
- `persist:true` 页面注册请求现在原子拒绝，不编译、不注册任何条目；避免回报失败却留下当前文档工具。
- 页面桥定向测试：16/16；Extension 全量 Vitest：165 个文件、1368/1368（全量套件在页面 helper 增量前通过；helper 增量后的全量复验进行中）；Contracts 54/54、Agent Core 82/82、Companion 26/26、Server 222/222。扩展 TypeScript 检查通过。
- Chromium 定向 E2E：Page Source 2/2、Tool Runtime 1/1；使用本机隔离 Chromium 与 loopback fixture。WXT production build 与 Server/Companion 构建通过，保留现有 WXT 大 chunk 提示。
- 脚本 Node 测试 35/35；严格 upstream audit、surface index、source-ledger progress、Server parity audit 和 `git diff --check` 通过。全仓 Biome 退出码 0，保留 17 条 CSS warning。
- 当前冻结快照仍为 Client `0.63.5` / Server `0.21.0`，上游工作树干净。Source ledger 有 48 个 Client `unreviewed` 区域；真实 OAuth/Drive、生产 Server、日常浏览器 OOPIF/设备行为与 62 项逐案双运行时差分仍待外部验收。

## 2026-09-25 页面工具桥上下文差分

- 上游函数与字符串实现都接收 `(args, registrationContext, invocationContext)`；扩展此前参数顺序错误，且每次字符串调用都会重建闭包实例。
- 扩展现按注册上下文 JSON 校验/复制、单次调用上下文、idle 实例池和并发独立实例语义实现；调用上下文含 `signal`、`toolName` 和 `invocationId`。
- `signal`、`runtime.signal` 和页面 fetch 使用目标页面 realm 的 `AbortSignal`；取消由扩展调用 signal 桥接，闭包等待与页面 fetch 都能观察取消。
- 注册 context 在注册后与调用方对象隔离；函数实现共享注册时的克隆 context，字符串实现每次调用克隆 context；两种形式都会收到克隆的 arguments，循环对象在注册或调用时拒绝。
- `page-tool-bridge.test.ts` 定向回归覆盖闭包计数、并发隔离、上下文签名和取消信号。

## 2026-09-25 Annotation、页面恢复与 Source Map 脱敏差异修复

- 标注详情卡从纯文本显示改为安全 DOM Markdown 子集；HTTP(S) 链接用 `noopener noreferrer` 打开，危险协议和原始 HTML 保持文本。
- 标注页面恢复改为初次、2 秒和 6 秒有限重扫，不再只在初次解析失败时重试，覆盖同 URL 内容替换。
- Source Map JSON 先结构化解析，再对敏感键和字符串源码脱敏并重新序列化；`sourcesContent` 中 `const token = '…'` 不再产生非法 JSON。
- 定向 Vitest：5 个文件、48/48；扩展 TypeScript、9 个改动文件 Biome、`git diff --check` 通过。
- 全量本地 ledger 仍有 48 个 Client `unreviewed` 区域；不把覆盖率记作等价。真实 OAuth/Drive、生产 Server、目标浏览器 OOPIF 和 62 项双运行时差分尚未完成。
- `runtime:"privileged"` 与 `persist:true` 继续由安全边界拒绝；持久化和特权工具使用扩展设置内经过用户审批的自定义工具。该结论不代表外部真机差分。

## 2026-09-25 Source Map 与多 target 原始源码闭环

基线仍为上游 Client `0.63.5`、Server `0.21.0`；上游 SHA 与 62 项行为测试清单未漂移。上游工作树保持干净。

- Source Map v3 支持内嵌源码、`sourceRoot`、data URL、inline/external indexed sections，以及从同源已加载资源或受限 HTTP 请求补取 `sourcesContent` 缺失的原文件。
- Source Map `mappings` 支持 generated line/column 到原始 URL/line/column 的定位；源码搜索结果携带原始位置，点击可打开原始资源的对应行。
- CDP target 会话在订阅前后均可发现；已递归启用嵌套 target，并按 target/session 收集脚本、样式和网络响应。不可读取资源保留明确 unavailable 记录。
- 定向 Source Map、Collector、Indexer、Page Source UI 和 CDP 测试：42/42；扩展全量 Vitest：165 个文件、1361/1361；Contracts：54/54；Agent Core：82/82；脚本测试：35/35。
- Page Source Chromium E2E 验证生成代码搜索结果映射到 `/src/page-source.ts:1:1`，并实际读取没有内嵌源码的同源原文件。完整 Playwright：69/69。
- `wxt prepare`、extension/Contracts `tsc --noEmit`、WXT production build、全仓 Biome、upstream audit、surface index、source ledger progress、Server parity audit、`git diff --check` 通过。Biome 保留 17 条 CSS warning，WXT 保留现有 chunk size warning。
- source ledger 仍有 48 个 Client `unreviewed` 区域。真实 Google OAuth/Drive、生产 Server、Site-Isolation OOPIF 日常配置验收、Provider 真实网络以及 62 项逐案双运行时差分仍未完成；仅支持当前页/CDP 可读取或同源可请求的原文件，不保证恢复缺失源码、闭包或运行时状态。

## 2026-09-25 Client 0.63.5 对齐复验

基线仍为上游 Client `0.63.5`、Server `0.21.0`；本轮未改动或清理上游工作树。

全量 Chromium Playwright 首轮为 68/69。唯一失败来自 `enableUserScripts()` 后停止 MV3 Service Worker 的测试夹具：停止 Worker 不会自行触发新 Worker，夹具却直接等待启动事件。夹具现通过扩展 RPC `run.list` 主动唤醒 Worker 后再返回；Enhanced Control 用例重复运行 2/2，全量 Playwright 重跑 69/69。

### 本轮复验

- 全量 Chromium Playwright：69/69 通过（本机隔离 Chromium 与确定性 fixture，不代表真实 OAuth/Drive 或生产 Server）。
- 扩展全量 Vitest：163 个测试文件，1346/1346 通过（单 worker）。
- 脚本 Node 测试：35/35；严格 upstream audit、surface index check、source-ledger progress audit、Server parity audit 通过。
- 夹具文件 Biome、`git diff --check` 通过。pnpm CLI 本机仍被 registry 签名身份校验拒绝；本轮使用已安装的 Playwright 可执行文件完成浏览器验证。
- source ledger 有 48 个 Client `unreviewed` 区域；真实 Google OAuth/Drive、生产 Server、实机软键盘与 OOPIF 表现，以及 62 项逐案双运行时差分仍未完成。Source Map 本地映射和多 target 实现见本文件最新一节。

## 2026-09-24 Client 0.63.5 `open_tab` 终态自动关闭

当前工作树对齐上游 Client `0.63.5`，源码 SHA-256 `a910e536d7e217a60260b8c443e895b88f9e5034ff715fbcb2a3ffd354d88d7a`、63,299 行；工具合同 62 个，行为测试清单 SHA-256 `a111f0f6df38b1729adc557ff2945f84a0aa7ff43706176a7532ca4f9cf55b41`；Server `0.21.0`。扩展包和运行时版本为 `0.63.5`。

本轮同步 `open_tab`：移除公开 `close_on_done` 和后台 dispatch 输入字段；新任务在成功、失败或取消等终态关闭标签页，旧 IndexedDB envelope 仍保留该字段供读取，但终态清理忽略历史 `false`。手动关闭仍产生独立 `closed` 状态。

### 本轮验证

- `background-tab-task.test.ts` 与 `complete-tools.test.ts` 定向回归：72/72；本轮后续全量 Vitest 复验见上方记录：163 个文件、1346/1346。
- `wxt prepare`、`tsc --noEmit`、WXT production build 通过；构建保留既有 large chunk 提示。
- Playwright 完整 E2E 的最新结果见上方 2026-09-25 复验；覆盖 `open_tab` 标签关闭、Service Worker 恢复、页面控制、Archive fixture 和关键视觉 Oracle。
- 脚本 Node 测试 35/35；strict upstream audit、surface index check、source-ledger progress audit、Server parity audit 和 `git diff --check` 通过。Source ledger 仍有 48 个 Client `unreviewed` 区域。
- 全仓 Biome 退出码 0，保留 17 条现有 CSS 警告。真实 Google OAuth/Drive、生产 Server 和完整逐案双运行时差分仍未验收。
- `pnpm --filter @web-assist/extension typecheck` 被 registry 签名身份校验拦截（`ERR_PNPM_PNPM_ENGINE_IDENTITY_UNVERIFIABLE`）；等价的本地 `wxt prepare` 与 `tsc --noEmit` 已直接运行通过。


## 2026-09-24 Client 0.63.4 Composer、页面布局与鼠标轨迹对齐

当前工作树对齐上游 Client `0.63.4`，源码 SHA-256 `7786462710c67f073acb80e27a030a54199406280d86ae26472ee7d381e1c35a`、63,280 行；工具合同 62 个，行为测试 62 个；Server `0.21.0`。扩展包和运行时版本均为 `0.63.4`。上游工作树本轮只读复核，未修改。

本轮将主/Inline Composer 的 textarea 高度计算抽为共享函数，按 computed font size、line-height、padding 和 border 计算四行上限；主 Composer 在内容/容器变化后重测，Inline Composer 在展示和宽度变化后重测。Inline 深度研究开关与发送操作同组，窄屏下改为输入区在上、操作按钮在下。移动端 Page Agent 监听 visualViewport resize/scroll，键盘打开时将面板抬升并收窄到可视高度。磁力搜索现在按 u3c3 固定列解析标题/大小/日期，wuji 单条详情页失败留在该候选，不再使整站搜索失败。鼠标活动轨迹现与上游一致：`mouseover` 记录元素变化，`mousemove` 仅更新当前坐标并在空闲超过 5 秒、位移超过 40px 时补采样；输出当前位置与最后采样 hover 分离。扩展继续额外排除 Shadow UI 和输入值。Annotation V3 分组详情卡、失败项逐条重试和跨队列研究模式来自上一轮，继续保留。

### 本轮验证

- 扩展 Vitest：163 个测试文件，`1343/1343` 通过（单 worker；后续鼠标事件差异修正后的定向回归 `99/99` 通过）。
- 扩展 TypeScript 检查、WXT production build 通过；构建保留既有大 chunk 提示。
- 脚本 Node 测试 `35/35`；严格 upstream audit、surface index check、source-ledger progress 和 Server parity audit 通过。
- Server typecheck、build 与完整测试 `222/222` 通过（获准在沙箱外执行 loopback fixture）。
- 本轮 Playwright E2E 尚待最新构建后重跑；先前 `69/69` 是鼠标事件语义修正前的结果。
- 修改文件 Biome 和 `git diff --check` 通过；全仓 Biome 上一轮退出码 0、保留 17 条既有 CSS specificity warning。
- source ledger 覆盖 Client 与 Server 共 70,055 行、39 个文件、91 个区域；36 个 Server 区域 `source-verified`、2 个 `native-upgrade-verified`、Client 有 5 个 `mapped`、48 个 `unreviewed`。`mapped` 只表示源码/路径对应，不表示行为等价。真实 OAuth/Drive、生产 Server、完整逐案双运行时差分仍未验收。
- visualViewport 通过可控组件事件 fixture 验证，真实手机设备/软键盘表现仍待实机验收。

## 历史：2026-09-24 Client 0.63.3 复审与队列研究模式验收

当前工作树对齐上游 Client `0.63.3`，源码 SHA-256 `42cbb8f07ffe82b7dc4e872560858e4f499e7bb9423279de03aafe4c4a15f258`，工具合同 62 个，行为测试 62 个；Server `0.21.0`、38 个源码文件。脚本连续稳定读取审计通过，扩展版本为 `0.63.3`。上游 sibling 工作树仍有三项 userscript dirty 修改，本轮只读取，没有修改或清理。

本轮实现 Annotation V3 分组详情卡与逐项重试；深度研究标记现跨队列 schema/RPC/UI 编辑、自动队列消费、显式执行与 Run 持久化传递。队列 UI 可看到研究标记并在编辑时开关它，`/research` 不会进入已保存的用户消息。source ledger 覆盖 70,014 行、39 个文件、91 个区域，11 个 `mapped`、80 个 `unreviewed`；未把映射覆盖解释为行为等价。

### 本轮验证

- 扩展 Vitest：162 个测试文件，`1331/1331` 通过（单 worker）。
- Contracts：`43/43`；队列/Workflow/Agent routes/ChatShell 定向回归 `179/179`。
- 扩展 TypeScript：`wxt prepare` 后 `tsc --noEmit` 通过。
- WXT production build 通过；保留既有大 chunk 提示。
- Upstream audit、surface index check、source-ledger progress audit、scripts Node tests `31/31` 通过；`git diff --check` 通过。
- 本轮 TS/TSX 格式修复后仍待重新确认全仓 Biome 汇总；此前全仓扫描发现 17 条既有 CSS warning 和新增的格式/导入排序错误，随后已对 dirty TS/TSX 执行自动整理。
- 真实 Chromium 扩展安装与交互、真实 OAuth/Drive、生产 Server、62 项双运行时差分均未在本轮验收；source ledger 的 80 个区域仍未审阅。

## 历史：2026-09-24 Client 0.62.4 复审

上游工作树在验收期间继续从 0.62.3 漂移到 Client `0.62.4`。当前稳定快照为 SHA-256 `1e675ed743cfac24509dc6bf3ee1cdd4ca11230533616fd44c4a05b1011ccb99`、62,201 行；工具合同 62 个、行为测试 62 个，Server 仍为 `0.21.0`。扩展版本已同步为 `0.62.4`。

该记录描述上一阶段 Client `0.62.4` 状态；当前基线和验收结论以上方 `0.63.3` 复审为准。本地延续实现已将 Annotation V3 分组详情卡与逐项重试补齐。真实 Google OAuth/Drive、生产 Server、完整视觉差分和逐案双运行时差分仍需外部环境验收。

上一阶段全量验证（本轮增量前）：扩展 Vitest `160` 个文件、`1311/1311`；Server 受控 loopback 集成测试 `222/222`；Contracts `52/52`、Agent Core `82/82`、Companion `26/26`；脚本测试 `31/31`；扩展/Server/Contracts/Agent Core/Companion TypeScript、WXT production build、upstream audit、surface index check、source-ledger progress audit 和 `git diff --check` 通过。Biome 无错误，仅保留既有 `17` 条 CSS specificity/`!important` 警告。扩展全量测试第一次运行出现一次 IndexedDB `PrematureCommitError`，立即重跑通过，未复现。

本轮后续增量将并发选区操作标记合并为 per-document 单层 registry，并用单组 scroll/resize 监听及 `requestAnimationFrame` 合并重排；最后一个标记清理时释放图层、监听和待执行帧。定向 Vitest `selection-operation-marker.test.ts` `3/3`；扩展全量 Vitest `160` 个文件、`1313/1313`；扩展 TypeScript、目标文件 Biome、WXT production build、upstream audit、surface index check、source-ledger progress audit、`git diff --check` 均通过。WXT 构建仍有既有的大 chunk 提示；未执行真实 Chromium 滚动/宿主 CSS 差分。

### QA-022（P1，已修复）

Alt/按住触发的阅读辅助已进入可去重、持久化 pending、成功/失败回写同一锚点的 explanation reading-aid 流程；关闭卡片不会取消模型请求。解释与翻译均优先使用专用翻译模型，Light DOM 锚点图标和解释语义标签已覆盖回归测试。

### QA-023（P2，已修复）

扩展研究锚点图标现由独立 Light DOM portal 层渲染，不进入 Shadow UI；按文本 Range 计算可见位置，监听 document scroll、resize 和 visualViewport，并对多个锚点做纵向避让。新增 `research-anchor-icons.test.tsx` 覆盖解释/翻译标签和点击回调。真实宿主页面 CSS 污染与 Chromium 几何仍需浏览器验收。

### QA-020（已修复）

翻译请求在模型返回前没有持久化选区，关闭卡片或页面 UI 更新会丢失结果。现先创建 `pending` 研究锚点，完成或失败都更新同一记录；UI 关闭只隐藏卡片，不中断请求。

### QA-021（已修复）

高亮、批注、朗读和 Inline 操作缺少统一的 Light DOM 进行中反馈。现由 `selection-operation-marker.ts` 绘制不可交互、可滚动重排的标记层，并在完成、失败或取消时清理。

### QA-024（P1，0.62.2 时记录；外部验收待完成）

生产级闭环仍缺真实 Chromium 扩展安装后的全流程、Google OAuth/Drive 真实账户授权与恢复、生产 Server 跨进程互操作、62 项逐案双运行时差分和完整视觉差分。当前本地 fixture 与受控 loopback 证据不能替代这些环境证据；source ledger 虽覆盖 100% 上游行号，但仍有 80 个 `unreviewed` 区域。

上游工作树已从上一记录的 0.62.1 漂移到 Client `0.62.2`。本轮稳定快照为：Client SHA-256 `45327ebb48a3eb9e34575887cd2ba28f7c6770dc53bf9196abbfe660c3b71423`、61,712 行；工具合同 62 个、SHA-256 `a997dc10a8bac9e91bd34d392774ec47440cc39ced6cdd32941d6cc60c1afd2f`；行为测试 62 个、清单 SHA-256 `fecbb1e33e1770be7b3cd8bdcd2d09e2e97adc5caff3627a1443312adcefbe79`。扩展版本已同步到 `0.62.2`。

0.62.2 代码变化仅为 Toast 去掉按类型着色的左边框；扩展样式已同步。上游 sibling 的设置测试仍固定断言 0.62.1，属于上游 dirty 测试滞后，不纳入本项目代码失败。

静态 `upstream audit`、surface index check 和 source-ledger progress audit 已通过；source ledger 当前覆盖 68,487 行、39 个文件、91 个区域、100% 行覆盖，但仍有 80 个 `unreviewed` 区域，不能作为行为等价证明。

以下为上一轮 0.62.2 历史记录：页面桥接安全语义、Apps OAuth 取消回归和当时的扩展全量 Vitest 158 个文件 1306/1306 已通过；当前轮最终数字以上文 0.62.4 记录为准。真实 Google OAuth/Drive、生产 Server、跨设备恢复和 62 项逐案双运行时差分仍未完成。

真实 Chromium Playwright 首轮 69 项中 67 项通过；复采打包后的 0.62.2 扩展时，之前唯一的 `tool-runtime.spec.ts` Service Worker 重载超时通过，说明该项是一次性测试环境抖动。完整 69 项套件将在本轮最后一次构建后复跑并以最终结果为准。通过范围覆盖页面 Agent/Shadow Root、跨域与历史导航、Archive/Drive fixture、tabs/browser control、CDP 截图和 trusted input、Companion、Remote Control、研究批注、Service Worker recovery、Settings 几何、页面源码、运行时工具和视觉 Oracle。

- **QA-018（低，已复采通过）**：`tool-runtime.spec.ts` 热替换页面工具用例在重新打包 0.62.2 后通过；首轮 45 秒 Service Worker 等待属于一次性 context 生命周期抖动。
- **QA-019（低，上游测试滞后）**：上游 userscript 已更新到 0.62.2，但 `tampermonkey.web-assist.settings.test.mjs` 仍断言 metadata 版本 0.62.1；扩展 Oracle 与静态审计已按 0.62.2 更新，未修改 sibling 测试。

本轮仅做本地和 fixture 验证，没有访问真实 Google 账号、生产 VPS 或外部 Provider；因此不能把上述通过数字解释为真实环境生产验收。


## 2026-09-23 Client 0.61.1 Chromium 历史记录

上一记录的 0.61.1 验收数据保留作历史记录；随后曾有一份 0.62.0 复审，当前冻结基线以本文件开头的 0.62.1 复审为准。

受控本机 loopback 真实 Chromium 已运行 69 项：**60 通过、9 失败**。普通沙箱运行的 69 项全部在 fixture 启动阶段被 `listen EPERM` 阻断，不能计入产品失败。

已通过的范围包含 Agent 流式/工具调用、Shadow Root 重新挂载、跨域与历史导航、Archive Server fixture、Chrome tabs/browser control、CDP 截图与 trusted input、Drive fixture、Companion、Remote Control、页面源码、研究批注、移动端触控、Service Worker 恢复、Settings 几何和运行时工具。

该记录属于 0.61.1 历史快照；当时的 0.62.0 Chromium 结果曾记录为 69/69，现已由本文件开头的 0.62.1 基线取代。

当时不能宣称完整视觉 Oracle 全绿；该状态仍不构成当前 0.62.1 的完整视觉证明。

## 2026-09-23 Server 交付合同复审

本轮针对“`apps/server` 像 toy runtime”做了源码、部署合同和可复现性复审。核心 Server 源码与 `../web-assist-server/src` 的 0.21.0 逐文件对照一致；发现并修复了部署层的四个实际缺口：鉴权文件未安装、`WA_SERVER_SUBDIR` 未传入 systemd、systemd 固定 `/usr/bin/node`、以及 source ledger 允许已删除 evidence path 继续通过。

- 部署脚本要求 `WA_DEPLOY_AUTH_FILE`（默认 `.env` 同目录 `wa_auth_users.env`），远端以 `root:root:600` 安装并通过 `LoadCredential` 交给服务；缺失/空文件在 SSH 前失败。
- systemd 单元由脚本按实际 Server 子目录和远端 Node 路径生成，覆盖默认目录与自定义目录。
- 无鉴权模式收紧为仅允许 loopback host；远程监听必须配置 Bearer/Basic 凭据。
- FileSystem/Archive 互操作测试改为读取仓库内冻结夹具，不再依赖运行时 sibling 路径。
- ledger audit 现在会检查已填写的 extension/test evidence path 存在且为文件；当时 ledger 已按上游现状重生成（68,027 行、91 区域、100% 行覆盖，76 个 unreviewed），严格完整模式仍应 fail-closed。当前 ledger 以本文件开头的 68,490 行、80 个 unreviewed 为准。

上一记录的 Client 0.62.0 与扩展版本说明仅作为历史记录；当前基线为 0.62.1。版本和静态审计通过仍不能替代真实 OAuth/Drive、生产 Server 或双运行时行为证据。

## 2026-09-21 当前实现与最新上游复审

后面的 2026-09-20 记录保留为历史证据。本轮以当前 dirty 上游快照为准，重点核对上游 `0.60.5` Client 漂移和 `0.21.0` Server 合同。

**结论：扩展已经具备 FileSystem、Archive v5、受限文件引用和 Shadow UI 等本地实现；本地回归仍不能替代真实 Chromium、Google OAuth/Drive、生产 Server 或双运行时差分。上游 sibling 工作树仍在变化，最近生成的静态快照不能当作新的冻结基线；源码或行为测试变化时，审计会按设计 fail-closed。**

### 基线与边界

| 项目 | 当前读取结果 |
| --- | --- |
| 扩展 | 包版本 `0.60.5`；工作树包含本轮实现和历史 dirty 改动 |
| Client | `0.60.5`；最近结构快照 61,252 行；SHA-256 `7a7831bcba327880dbd7bc290f46b7a9d9673790b05ff7b6336c96afced24153` |
| 工具合同 | 62 个；合同 SHA-256 `1e9520156bdae4dd8d814dd3ed05925abf73211d2a06efa062ae62c773951545` |
| Server | `0.21.0`；38 个 TypeScript 文件；最近结构快照清单 SHA-256 `d0c3b0420ff778d51bd7d1dfbec0ba043f6a8a72ef8d702375c7fa82e8c84ac3` |
| 行为测试 | 最近读取 62 个匹配文件；双快照 SHA-256 `b89fe60b04eb445f2181b9d738c312cb8f111a0fd3550c6e3f2f96c3126629a7`；上游继续修改时必须重新冻结 |
| Source ledger | 最近生成 68,027 行、91 区域、100% 行覆盖；15 `mapped`、76 `unreviewed` |

未访问真实 Google 账号、真实 Provider 或生产 Server；没有将历史浏览器 fixture 结果重新标成当前全绿。

### 功能核对

| 功能域 | 当前实现 | 当前结论 |
| --- | --- | --- |
| Shadow UI | 主 Agent、Inline、设置和内部弹窗在 open Shadow Root；页面高亮/锚点留在 Light DOM | 本地组件回归通过；真实宿主 CSS/焦点/视觉仍待 Chromium 验收 |
| 页面自动化与生命周期 Hook | storage RPC、revision merge、deletedIds、SPA webNavigation、MAIN world envelope/cancel、Archive 往返 | 本地闭环；BFCache、跨 frame、导航取消仍待真实验收 |
| 原生输入 | Chrome debugger/CDP trusted input、目标 revision、审批和 pointer overlay | 普通 JS 不能伪造 `event.isTrusted`；可信输入路径已实现，真实权限差分待验收 |
| FileSystem | IndexedDB workspace、版本、分块、读/搜分页 cursor、文本/二进制、hash、quota、`allowedFileRefs` | 已实现；子代理仅 `stat/read`，无授权引用 fail-closed |
| 模型输出文件 | `llm_process.output`、`create_file.fileRef`、FileSystem 输出读取 | 已实现待真实模型长时取消和跨运行时差分 |
| Archive v5 | FileSystem catalog/正文分块、SHA-256、二进制、恢复前校验、workspace 替换和失败回滚 | 本地单测/集成测试覆盖；真实 Server/Drive、配额和跨设备仍待验收 |
| 旧 Agent Storage | `AgentStorageService`、Drive/Server adapter 和旧归档字段仍在兼容路径 | 不注册为当前公开工具；后续可单独删除兼容代码，需先确认历史归档迁移窗口 |
| 上游 Server | `archive_v5`、FileSystem transfer、备份快照、OAuth、Remote Control、fetch/SSRF | 扩展 client 已按能力协商；真实 Server fixture/部署未在本轮运行 |

### 已执行与阻断

- 脚本测试：`node --test scripts/*.test.mjs` 29/29 通过。
- 最近一次静态命令结果：surface index check、source ledger progress audit、严格 upstream audit 均因上游 Client 在读取后继续变化而 fail-closed（index 行数/哈希 drift）。这证明门禁有效，不是功能通过证据。
- 扩展全量 Vitest 第二次单线程运行：156 个文件、1290/1290 通过；首次全量曾出现 1 个 SettingsView 失焦保存时序失败，重跑未复现，已保留为残余竞态风险。
- Contracts：52/52；Agent Core：82/82；Companion：26/26；扩展 TypeScript 与 WXT build 通过；Biome 退出码 0，保留 19 条既有 CSS/可选链 warning。
- 真实 Chromium、真实 OAuth/Drive、生产 Server、完整视觉差分、source map mappings 和 62 项逐案双运行时差分仍未完成。

### 修复顺序

1. 在上游停止改动后冻结行为测试清单，重新运行 audit、surface index 和 ledger，并把 76 个 `unreviewed` 区域逐项绑定证据。
2. 重新采集真实 Chromium：Shadow Root 宿主 CSS、BFCache/SPA/跨 frame、Service Worker 重启、pointer 和 trusted input。
3. 在隔离账号/fixture 中验证 `archive_v5` Server、Drive OAuth/refresh lock、snapshot/fileId、配额、取消和恢复回滚。
4. 对 62 个上游工具逐案记录输入、输出、错误码、取消、持久化和权限差异；保留旧 Agent Storage 兼容迁移的单独测试。

- [`content/runtime.ts`](apps/extension/src/content/runtime.ts:336) 在默认 ISOLATED content world 重写 `history.pushState/replaceState`，不能据此保证捕获宿主页 MAIN world 的调用。后台虽监听 `onHistoryStateUpdated`，但现有处理只做 document/run 重绑定，未向这两个 manager 分发生命周期事件。
- 本轮临时 SPA 探针的正向对照也未通过，未形成可用的差分证据，因此不把它计作已复现产品故障。源码边界仍需优先补查。
- 建议：使用浏览器 `webNavigation` 事件向目标文档派发经过身份校验的 SPA 事件，或复用受控 MAIN bridge；覆盖真实页面 pushState/replaceState、popstate/hashchange、导航去重和旧 Hook 取消。
- 已完成：background `webNavigation.onHistoryStateUpdated/onReferenceFragmentUpdated` 向当前顶层 document 发送带 documentId/navigationId 的事件，content runtime 校验身份并交给两个 manager；URL 去重和旧 Hook 中止由 manager 保持。真实 Chrome pushState/replaceState 差分仍待验收。

#### R11 · P2 · 360px Side Panel 的注释快捷键输入框越界（已修复代码路径）

- 现有窄屏 E2E 两次复现，额外诊断定位到 `aria-label="注释快捷键"`：left≈269.84、right≈437.84、width=168，而视口宽 360。根节点 scrollWidth 仍为 360，单看页面有无横向滚动会漏掉此缺陷。
- 原因定位：[`surfaces.css`](apps/extension/src/styles/surfaces.css:1904) 强制快捷键输入 `width:168px; flex:none`，与窄屏多列网格不匹配。
- 桌面设置 E2E 另有 `controlLeft === labelRight === 204`，未满足字段间距断言；这项应重新核对设计/Oracle，不能直接刷新截图基线掩盖差异。
- 建议：按可用容器宽度让快捷键网格改单列/控件伸缩，验证 360/480/600 和放大字体；截图失败时采集实际 Side Panel，当前 fixture 默认截图有时只记录已关闭设置页之外的 `/basic` 页面。
- 已完成：Side Panel 和 640px 以下布局将快捷键网格改为单列，输入框使用 `min-width:0` 和可伸缩宽度；仍需在真实 Chromium 复采 360/480/600 几何。

#### R12 · P2 · 源码工作区 source map 还原与跨 target 采集（本地代码路径已修复，2026-09-25）

- 历史发现：当时采集器只记录 `sourceMappingURL`，没有解析 `sourcesContent/sourceRoot/mappings`；CDP 子 target 也未按 target/session 采集。该描述仅反映问题发现时的实现，不代表当前状态。
- 当前实现解析 Source Map v3 内嵌和 indexed sections、`sourceRoot`、`sourcesContent` 与 VLQ mappings；缺少内嵌源码时先读 CDP 已加载资源，再在同源、无凭据、拒绝重定向和字节上限约束下请求。搜索命中可映射到原文件行列并打开对应资源。
- CDP target 会话快照包含订阅前已附加 target；采集递归附加子 target，并按 target/session 收集 Debugger、CSS、Network 数据。不可读或超预算资源保留 unavailable 状态和原因。
- Source Map、Collector、Indexer、Page Source UI 和 CDP 定向回归 42/42，Page Source Chromium E2E 2/2；完整 Playwright 69/69。全量结果和命令见本文件顶部 2026-09-25 记录。
- **本地实现缺口已关闭；真实日常配置中的 Site-Isolation/OOPIF 行为仍待验收。** 浏览器无法取得的跨域源码、闭包或运行时状态不在恢复保证内；JS Overlay 停用也不能通用撤销已有副作用。

#### R13 · P2 · iframe 会显示第二个常驻 Agent 操作指针（已修复代码路径）

- 本轮 `/basic` fixture 截图在主文档左上角和 iframe 内各显示一个指针。[`frame.content.ts`](apps/extension/entrypoints/frame.content.ts:11) 对子 frame 安装同一 executor，[`runtime.ts`](apps/extension/src/content/runtime.ts:236) 无顶层限制地初始化可见指针。
- 建议：顶层文档拥有一个视觉指针，子 frame 只上报目标矩形并转换坐标；或仅在实际操作子 frame 时显示对应反馈。验证多层 iframe、跨源 frame 和空闲状态。
- 已完成：iframe executor 仍可执行页面命令，但默认关闭 operation pointer；顶层文档独占可见指针，避免重复常驻 overlay。跨 frame 坐标反馈仍待真实 UI 验收。

#### R14 · P2 · 对齐记录与实际验收状态不一致

- surface index、upstream audit、source ledger 严格审计均失败，分别报索引漂移、版本 `0.57.5→0.58.1`、Server 文件行数漂移。
- [`upstream-oracle.spec.ts`](apps/extension/e2e/upstream-oracle.spec.ts:35) 仍断言 Client `d335…`；loader 的 expectedBaseline 则为 `380c…`。loader 与 spec 的 Server 哈希为 `b05c…`，静态审计/文档是 `51cd…`，当前真实清单已是 `3842…`。即使把上游退回旧文档版本，Oracle 自身也不一致。
- 上游审计主要核对上游快照/特征，并不等于检查扩展每条调用链；R01 正是大量本地单测通过但实际入口断开的反例。
- 建议：统一一份基线数据、将上游变化映射为功能/协议任务，再更新指纹；保留严格失败门禁。77 个 unreviewed 区域逐项绑定输入输出/权限/取消/持久化/UI 证据后才能推进状态。

### 本轮实际验证结果

| 验证 | 结果与边界 |
| --- | --- |
| 扩展全量 Vitest，先 wxt prepare，单 worker | **155 个文件、1283/1283 通过** |
| agent-core Vitest | **82/82 通过** |
| scripts Node tests | **29/29 通过**；不代表当前上游 audit 通过 |
| TypeScript / WXT build | 均通过；构建保留 chunk 大小警告 |
| Biome | 临时诊断文件删除后通过，17 条既有 CSS warning |
| 上游 index / audit / strict ledger | **均失败**；见 R14，未改指纹伪造通过 |
| Chromium：trusted-input、archive、drive、service-worker-recovery | **6/6 通过**；本机 fixture、隔离 profile，Drive 为模拟 API |
| Chromium：settings、page-shell、research、page-source、enhanced-control、browser-control | 历史 fixture **25/27**；R11 修复后尚未重新采集完整浏览器证据 |
| Settings 窄屏失败复核 | CSS 修复已完成；360/480/600 的真实 Chromium 几何待复采 |
| RPC / Hook 临时诊断 | 复现 4 个方法 `Invalid RPC request`；成功 async 返回 42，默认模板返回 null。诊断脚本中的异常形式假设未通过，不计为产品通过用例 |
| R02/R03 生命周期回归 | 生命周期 manager 单测 **19/19 通过**；扩展 TypeScript **通过**；新增执行 envelope、notify 事件、executionId 和 MAIN-world cancel 注入代码。真实 BFCache/导航取消仍未验收 |
| SPA 临时诊断 | 代码已增加 webNavigation 身份校验桥接；历史探针未形成完整正向证据，真实页面待复采 |
| 浏览器环境 | 沙箱内 6 项最初均因 `listen EPERM` 不能启动；允许本机 loopback 后同一集合 6/6 通过，环境阻断与产品失败已分开 |

剩余顺序：**真实 Chromium 生命周期/UI → OAuth/Drive/Server fixture → source map mappings 与跨 target 覆盖 → 双运行时逐案差分 → R14 账本收敛**。本地回归不替代这些验收。

本轮临时探针、浏览器 profile、测试输出、构建产物和临时日志在记录证据后清理；只保留本文件与 alignment 文档的审查入口更新。未执行真实 OAuth/生产互操作、全量视觉 Oracle、全部 61 工具的端到端逐案验收，未将旧账本标记为已审完。

## 2026-09-20 历史验收记录

> 验收日期：2026-09-20  
> 范围：`web-assist` 扩展、`../web-assist-server/userscript/tampermonkey.web-assist.js`、`../web-assist-server/src`。`../wuji-bot` 不在范围内。  
> 原则：fixture、jsdom、静态账本和本地构建只证明本地合同；不能替代真实 Chromium、真实 Google OAuth/Drive、生产 Server 或双运行时逐案差分。

## 验收结论

本轮已修复发现的本地产品缺口，并通过本地全量回归、类型检查、生产构建和上游静态审计。此前已有的 Chromium fixture 结果不在本轮重新采集，不能作为当前提交的完整浏览器验收证据。当前可以确认“本地合同与扩展实现已覆盖上游 0.57.5 的 `showAdvancedSettings`、`manage_agent_config`、Archive v4 恢复补偿、操作指针、Provider 预输出重试、完全访问来源隔离和生命周期脚本设置保存行为”；仍不能宣称真实账号、生产互操作和双运行时 100% 对齐。

## 已发现并修复的问题

| 编号 | 严重度 | 问题与证据 | 修复 | 当前状态 |
| --- | --- | --- | --- | --- |
| QA-001 | 高 | 上游在本轮继续漂移到 0.57.5，且 Server/行为测试清单也发生变化；旧基线会把真实上游变化误报为通过或失败。 | 重新读取稳定双快照，更新版本、源码/Server/行为测试哈希；同步扩展版本、Oracle、surface index、source ledger、文档和升级记录。 | 已修复；当前 `0.57.5` / Server `0.20.0` 静态审计通过，source ledger 以最新快照为准。 |
| QA-002 | 高 | 上游新增 `agentOperationPointerEnabled`，扩展没有对应设置、跨 Tab 同步或备份字段；页面操作反馈行为缺口。 | 在 contracts/public settings 中加入严格布尔字段（默认 `true`），SettingsShell/PermissionsView 提供开关，后台广播当前值，content executor 读取和实时应用设置；归档沿 SettingsSnapshot 自动携带。 | 已修复；55 个定向用例通过。 |
| QA-003 | 高 | 扩展没有上游 0.56.2/0.56.3/0.56.5 的 Agent 操作指针行为。 | 新增 `content/operation-pointer.ts`：Light DOM、`data-web-assist-root`、`pointer-events:none`、点击 ripple、reduced-motion、关闭立即隐藏；click/input/key/select/hover/check/drag/upload 统一接入；启动默认显示、按当前 Tab 的 sessionStorage 位置恢复、重新开启立即恢复，操作结束保留最后落点。 | 已修复；指针单测和 executor 回归通过。 |
| QA-004 | 中 | 直接从仓库根目录运行 `pnpm --filter @web-assist/extension test` 时，Vitest 把整个 workspace 纳入扫描；`.wxt/tsconfig.json` 未准备导致大量 `0 test`/配置错误。 | 固化验证入口：在 `apps/extension` 先运行 `wxt prepare`，再运行本地 `node_modules/.bin/vitest` 和 `node_modules/.bin/tsc`；不修改产品逻辑迁就错误 cwd。 | 已确认并规避；正确 cwd 下定向 Vitest 通过。 |
| QA-005 | 中 | `pnpm` 因当前环境无法验证 `pnpm@9.15.9` registry signature，返回 `ERR_PNPM_PNPM_ENGINE_IDENTITY_UNVERIFIABLE`。 | 使用已安装的本地二进制完成验证；保留该环境问题，不重新安装依赖、不修改 lockfile。 | 环境阻断；不是产品缺陷。 |
| QA-006 | 中 | Server/Remote Control 集成测试在受限沙箱监听 `127.0.0.1`，返回 `listen EPERM`；同时产生超时和级联失败。 | 不绕过网络沙箱、不改 Server 监听逻辑；将其作为运行环境限制记录，真实本机/CI 应在允许 loopback 的环境单独运行。 | 环境阻断；未宣称 Server 集成通过。 |
| QA-007 | 低 | Biome 扫描曾发现 3 个既有 E2E 文件格式差异：`provider-server.ts`、`settings.spec.ts`、`upstream-oracle.spec.ts`。 | 已按仓库格式化规则修复并重新执行根目录 Biome 检查。 | 已修复；最终检查通过。 |
| QA-008 | 中 | 上游 userscript 全量 Node 测试在当前 jsdom harness 中有 20 个 `structuredClone is not defined` 失败（主要是 tab-status 和 responsive surface 用例）；非 tab-status 集合仍有 4 个同类失败。 | 未修改 sibling 上游 dirty 工作树；该问题是测试 harness 未把 `globalThis.structuredClone` 注入 `dom.window`，不是本扩展代码回归。已分别记录全量和排除 tab-status 的结果，避免误报全绿。 | 环境/上游 harness 阻断；需要在上游测试中补 `window.structuredClone = globalThis.structuredClone` 后重跑。 |
| QA-009 | 中 | 上游 0.57.3 的 Archive 恢复路径新增了“内部写入失败后仍向外层暴露 rollback continuation”的补偿语义，扩展此前只做本地数据库回滚。 | 扩展 Archive/PortableBackup 恢复在本地补偿后继续执行错误携带的异步 `rollback()`，失败时保留恢复锁并转为 `UNCERTAIN_SIDE_EFFECT`；新增回归测试。 | 已修复；扩展归档定向回归通过。真实 Drive 凭据和跨设备恢复仍待验证。 |
| QA-010 | 高 | 受限沙箱内的 Playwright fixture 曾在启动阶段因 `listen EPERM` 阻断；允许 loopback 的本机执行后发现 69 项中 54 项首轮通过，剩余失败集中在过期上游指纹、Settings 基线和工具连接竞态。 | 使用受控本机 loopback 重跑并修复工具连接竞态、上游指纹和 Settings 几何；能力开关原生增强与极小流式像素差异保留为独立视觉差分项。 | 大部分真实 Chromium UI/生命周期已通过；完整视觉差分仍待收敛。 |
| QA-011 | 中 | 原生 Provider 在首输出前发生可重试网络/服务错误时，旧 Agent Runtime 没有有限退避重试；流式请求迟迟没有首个进展或中途空闲时也没有统一超时，短暂故障会直接暴露给用户。 | 在 agent-core 增加重试预算、首输出/流空闲超时、AbortSignal 可中断退避和 `retryable` 错误分类；已有正文、思考或工具增量后禁止透明重放；主 Agent 将重试状态投影为 `retrying`。补充临时错误、部分输出、首输出超时和停止退避 4 个回归场景。 | 已修复；agent-core 82/82 通过。真实 Provider 网络、HTTP Retry-After、与上游逐案差分仍待验证。 |
| QA-012 | 中 | 设置 UI 已迁移到 open Shadow Root 后，使用 `document.activeElement` 只能得到 ShadowRoot 宿主；跨 Tab 设置同步可能覆盖正在编辑的字段，页面设置关闭后也可能无法恢复真实触发按钮焦点。 | 设置编辑和页面设置触发器统一使用 `deepActiveElement()`；普通失焦时对 jsdom/浏览器的同元素焦点残留做兼容判断，只在焦点转移到另一个设置编辑器时暂缓外部快照应用；补充 open Shadow Root 脏编辑器回归。 | 已修复；SettingsView 45/45，扩展最终全量 155 文件、1275/1275 通过。 |
| QA-013 | 高 | 上游新增页面自动化/生命周期 Hook 归档校验、SPA 导航中止旧 Hook 和 Apps 归档变化通知，扩展此前只保存本地数据库/设置，规则冲突仍只按 ID 判断。 | Archive v4 现在保存并恢复两类运行时规则，恢复失败时回滚；规则身份改为 `id + origins + paths`；SPA 导航验证 URL、递增 navigation id 并中止旧 Hook；页面规则、Hook 与 Apps 状态变化触发 Archive 自动备份调度。 | 已修复；Archive、page automation、lifecycle hooks 定向回归通过。真实 Chrome/Drive 仍待验证。 |
| QA-014 | 高 | 完全访问开关若依赖缺省来源，会让缺少 provenance 的调用上下文被误判为用户主 Agent，扩大免审批范围。 | Dispatcher 现在要求 `fullAccessEnabled === true`、非只读、`surface === "agent"` 且 `source === "user"`；runtime、remote、system、subagent、page-ui 和缺省来源均保留普通审批。高风险配置/自动化/Hook 写入继续强制 exact-call 审批。 | 已修复；策略、搜索、Agent config、Server config 定向 31/31 通过。 |
| QA-015 | 高 | 生命周期脚本设置页新建记录没有稳定 ID，且保存路由直接写入 UI 原始对象，可能在内容页加载时重复生成身份、丢失时间戳或绕过函数源码/总大小校验。 | 新建 UI 生成符合 schema 的 `hook_*` ID 并写入 `revision: 1`；后台 `settings.lifecycle-hooks.save/load` 统一归一化 `id/name/scope/triggers/source/options/enabled/revision/createdAt/updatedAt`，校验函数表达式、重复 ID、256 KiB 总上限并返回规范化结果。 | 已修复；生命周期/设置/归档定向 72/72，TypeScript 和 WXT 构建通过。 |
| QA-016 | 中 | 自绘设置下拉框的原生 select 只有 `disabled`，缺少测试和辅助技术依赖的 `aria-disabled` 契约。 | `SettingsSelect` 在禁用时同时输出原生 `disabled` 与 `aria-disabled="true"`，保留隐藏原生控件和自绘触发器的键盘/自动化兼容。 | 已修复；Settings 定向测试通过。 |
| QA-017 | 中 | Options 页面没有当前网站时，新建生命周期脚本默认误选“本站”，而扩展页 `chrome-extension://` origin 不符合 Hook 的 HTTP/HTTPS 作用域合同。 | 新建草稿只有收到有效 `siteOrigin` 时才默认“本站”，否则默认“全局”；站点编辑仍保留精确 origin 校验。 | 已修复；生命周期与 Settings 定向 57/57 通过。 |

## UI / 可访问性检查

- 主 Agent、Inline Agent、设置和内部弹窗继续挂在 open Shadow Root；页面高亮、锚点和批注留在 Light DOM。
- Agent 操作指针使用 `aria-hidden="true"`、不可命中指针事件和扩展所有权属性；不会进入页面可访问名称、DOM snapshot 或页面正文。
- SettingsShell 的新开关有可见中文标签、原生 checkbox、即时保存和错误重试路径；设置投影不包含 Provider、Server 或搜索密钥。
- Settings 的高级选项现在持久化到 `showAdvancedSettings`，跨 Tab 同步；原生扩展 fetch 通道明确为固定模式。能力开关仍包含 Chrome 专属权限行，视觉 Oracle 按共享结构与原生增强分层验收。

## 已执行验证

通过：

- `node scripts/audit-upstream-alignment.mjs`
- `node --test scripts/*.test.mjs`（29/29）
- `packages/contracts/node_modules/.bin/vitest run`（5 个文件、49/49 用例）
- `apps/extension/node_modules/.bin/wxt prepare && apps/extension/node_modules/.bin/tsc --noEmit`
- `apps/extension/node_modules/.bin/vitest run src/content/operation-pointer.test.ts src/content/executor.test.ts src/content/runtime.test.ts src/features/settings/public.test.ts src/features/settings/SettingsShell.test.tsx`（55/55）
- `apps/extension/node_modules/.bin/vitest run`（最终数字以本轮命令输出为准）
- `apps/extension/node_modules/.bin/vitest run --maxWorkers=1`（最终 155 个文件、1275/1275 用例通过；并行运行曾出现一次 ChatShell 键盘时序波动，单线程重跑稳定通过）
- 本轮生命周期/设置/归档定向 Vitest：4 个文件、73/73 用例通过；本轮全量 Vitest 为 155 个文件、1275/1275 用例通过。
- `packages/agent-core/node_modules/.bin/vitest run`（8 个文件、82/82 用例）
- `apps/server/node_modules/.bin/vitest run --maxWorkers=1`（沙箱外 8 个文件、49/49 用例通过；沙箱内因 `listen EPERM` 不能监听 loopback）。
- `apps/companion/node_modules/.bin/vitest run --maxWorkers=1`（8 个文件、26/26 用例通过）。
- `apps/extension/node_modules/.bin/wxt build`（构建成功；保留既有 chunk 大小 warning）
- 本轮 `node scripts/audit-upstream-alignment.mjs`、`node scripts/generate-upstream-surface-index.mjs --check`、`node scripts/audit-upstream-source-ledger.mjs --allow-incomplete` 和 `node --test scripts/*.test.mjs`（29/29）均通过；source ledger 当前 61,369 行、94 个区域，严格完整模式仍因 77 个 `unreviewed` 区域拒绝通过。
- 上游 userscript 当前稳定全量 Node 测试结果受 sibling 工作树和 jsdom harness 影响；本轮未修改 sibling 工作树。静态审计以 Client 0.57.5 当前哈希为准，不能把上游测试结果当作扩展双运行时全绿证据。
- `git diff --check`
- 完全访问、搜索和配置同步定向 Vitest：4 个文件、31/31 用例通过。
- `node scripts/generate-upstream-surface-index.mjs --check`、`node scripts/audit-upstream-source-ledger.mjs --allow-incomplete`：通过；账本覆盖 61,369 行，94 个区域（17 个 mapped、77 个 unreviewed）。
- 根目录 `biome check .` 退出码为 0；保留 17 条非阻断 CSS warning，主要是 Shadow UI/隐藏原生控件为隔离宿主样式而使用的 `!important`，以及新增设置样式相对旧规则的 specificity 提示；没有格式、TypeScript 或可访问性 error。

未通过或受环境阻断：

- 根目录 `pnpm` 全量命令：pnpm engine identity 无法验证。
- Server/Remote Control loopback 集成：沙箱 `listen EPERM`。
- 真实 Chromium Playwright：允许 loopback 的本机执行 69 项中 54 项首轮通过；修复指纹、工具竞态和 Settings 几何后，剩余重点为能力开关原生增强的共享结构差异和流式 surface 的极小像素差异。
- 根目录 Biome：已通过；QA-007 中列出的 3 个 E2E 文件格式差异已修复。
- 历史完整 Settings 视觉 Oracle 曾记录 `capabilities advanced` 前置状态不一致；2026-09-25 按当前上游重跑 shared-structure Oracle 1/1 通过，旧记录已过时。

## 尚未完成的交付验收

1. 当前本机 Chromium fixture 全量 69/69 通过；仍需在真实安装/日常配置下验证浏览器权限、扩展生命周期、后台 Tab 操作指针和 reduced-motion 命中隔离。
2. 用真实 Google OAuth/Drive 账号验证授权、refresh lock、snapshot/fileId 恢复、配额/取消和跨 provider 恢复。
3. 本地 Server `0.21.0` fixture 已覆盖应用合同；生产部署、生产认证配置、持久存储和扩展跨进程互操作仍需目标环境验收。
4. 对上游 62 个行为测试逐案运行扩展 runtime，并保存输入、输出、错误码、取消和持久化结果差异。
5. 在目标浏览器配置中验收 OOPIF/CDP target 生命周期；验证真实 Provider 重试网络，并完成逐案行为与视觉差分。
6. 逐项审阅 source ledger 的 48 个 Client `unreviewed` 区域；只有绑定实现、测试和差分证据后才推进状态。

这些边界已在 [`docs/alignment.md`](docs/alignment.md) 和 [`upgrade.md`](upgrade.md) 中同步，不能用本地 fixture 绿灯替代外部环境或未覆盖行为的证据。

## 2026-09-23 apps/server 运行时迁移 QA

### 本次复审追加（当前工作树）

- `apps/server/src` 与 `../web-assist-server/src` 逐文件对照仍无功能性漂移；仅保留 monorepo 路径适配、格式化和两项本地安全/构建增强（loopback 无鉴权保护、源码/构建目录版本读取）。
- 修复 `apps/server/.env.example` 的显式 `WA_AUTH_FILE` 误导：本地复制模板不再强制依赖 `/etc/web-assist`，生产部署仍由 systemd `--auth-file` 注入。
- source ledger 证据文件现在先 `realpath` 再校验审计根，拒绝仓库内 symlink 指向外部文件；新增回归用例。
- 删除 `apps/server/biome.json` 的嵌套根配置，Server 包与 monorepo 统一使用根 Biome 配置；冻结的 userscript fixture 从根 lint 排除，避免把上游兼容快照重写成“本地格式”。

本次验证：新增 Auto Steering、文件徽标和临时 transcript 隔离的定向回归通过；扩展 TypeScript 通过。Server typecheck/build、包内 Biome、根脚本和完整扩展套件需在本轮最终命令完成后更新；真实 OAuth/Drive、生产 Server、完整 Chromium 视觉和双运行时差分仍不能由本地测试代替。

### 2026-09-23 本轮新增验收

- `autoSteerPrompt` 已进入 Contracts、设置、会话 RPC、配置导入导出和 Judge prompt；设置、workflow、routes 定向回归通过。
- `file_system` 会话文件数量徽标支持懒加载、按 revision 缓存、失败抑制和会话级去重；新增计数单测通过。
- `open_tab` 子任务使用 `c_tab_task_*` + `ephemeralTask` 临时 transcript；历史列表、通知、搜索、备份/归档和会话上限排除临时会话，任务终态清理子会话；workflow/background-tab-task 定向回归通过。
- 版本、上游 Oracle 和 AnySearch client header 已同步 `0.60.5`；上游 dirty 快照仍需在停止修改后重新冻结。

### 发现

- **QA-SRV-001（高）**：`apps/server` 为 0.7.0 原生 HTTP 简化实现，缺少上游 0.21.0 的 Fastify、OpenAPI、租户存储、Archive v5、FileSystem、OAuth broker、SSRF gateway、Remote Control coordinator、VPS 审批和 metrics/readiness。
- **QA-SRV-002（高）**：旧 API 默认挂载 `/remote/assist/api`，与当前 userscript/上游默认 `/web-assist/api` 不一致。
- **QA-SRV-003（中）**：迁移初始遗漏 Server OpenAPI logo，构建成功但启动时因 `assets/web-assist-icon.png` 缺失退出。
- **QA-SRV-004（低，已修复）**：迁移测试沿用了上游 userscript FileSystem fixture 的相对路径，独立仓库内不存在 `apps/server/userscript`。
- **QA-SRV-005（高，已修复）**：systemd 首次部署强制读取 `/etc/web-assist/wa_auth_users.env`，但脚本没有安装该文件。
- **QA-SRV-006（高，已修复）**：`WA_SERVER_SUBDIR` 只影响构建路径，systemd 工作目录和入口仍硬编码 `apps/server`。
- **QA-SRV-007（中，已修复）**：systemd 固定 `/usr/bin/node`，自定义 Node 路径会出现构建成功、服务启动失败。
- **QA-SRV-008（中，已修复）**：source ledger 的 evidence path 不做存在性检查，删除旧文件后静态审计仍可能通过。

### 修复

- 以当前 `../web-assist-server/src` 覆盖 Server 活跃实现，入口切换为 `src/main.ts`，并将 0.7.0 文件移出编译范围后清理旧实现及迁移备份。
- 同步 0.21.0 package、Node >=22、Fastify/OpenAPI/Scalar/Zod 依赖、NodeNext tsconfig、完整 `.env.example` 和 logo 资源。
- 测试路径改为仓库内冻结的 `apps/server/test/fixtures/userscript-file-system.js`；版本读取兼容源码/构建/测试布局。
- 扩展 Server 地址占位符和 README 改为 `/web-assist`；保留用户显式配置 URL 的原值，不隐式改写远程连接。

### 验证结果

| 检查 | 结果 |
| --- | --- |
| Server typecheck | 通过 |
| Server build | 通过，产出 `apps/server/dist/main.js` |
| Server 完整测试 | **222/222 通过**（含 13 项部署 fixture） |
| 手动启动 `/web-assist/api/health` | 200，version/serverVersion `0.21.0`，capabilities 含 `archive_v5` |
| 沙箱内监听 | `listen EPERM`；允许 loopback 后同一测试集合全绿，记录为环境边界 |

未在本轮执行真实 Google 账号 OAuth、生产 Server 部署、扩展与 Server 跨进程 Chrome fixture；这些仍是独立验收项。

### 2026-09-23 Server 工程与部署补齐

此前运行时迁移虽然已经覆盖 Server 源码和 208 个运行时测试，但 `apps/server` 仍缺少上游同等的部署入口与部署 fixture，容易在代码审阅中看起来像只复制了一个“玩具服务”。本轮补齐：

- `apps/server/deploy/deploy-release.sh` 默认部署本仓库 `apps/server`，固定 ref，安装独立鉴权文件，支持动态子目录和 Node 路径、Corepack fallback、构建后 readiness probe 和失败诊断；不执行真实 SSH/VPS。
- `apps/server/deploy/systemd/web-assist-server.service` 使用生成后的实际 Server 入口，启用 `LoadCredential`、非 root 用户、`NoNewPrivileges`、只读系统目录和最小写目录。
- `apps/server/test/deploy/deploy-scripts.test.ts` 与 mock fixture 覆盖首次部署、branch/tag/SHA、路径规范化、鉴权安装/缺失失败、自定义子目录、SSH 失败清理、引号参数、探针超时/重试、诊断失败、pnpm/Corepack 共 13 项。
- `apps/server/README.md` 补充 Server 0.21.0 的能力和运维合同；删除重复的旧 `src/index.ts` 入口。

部署 fixture 13/13 通过；Server 总测试 222/222 通过。真实 VPS、systemd 和生产凭据仍未执行，保持为待验收项。
