# Web Assist 原生 Chrome 扩展升级方向

## 2026-10-03 HTML/JavaScript 验证边界与 sandbox 收集语义

- `verify_html` 与 `verify_js` 现在会在解析或启动隔离 sandbox 前拒绝缺失、空字符串和纯空白输入，并保留上游明确的错误文案。
- 两种验证工具统一执行上游 500,000 字符上限；恰好达到上限仍可验证，超限会返回包含实际长度的错误，不进入 sandbox。
- 默认收集窗口分别与上游 `waitSettled(5,000)` 和 `waitCollect(8,000)` 对齐；扩展仍允许单次调用在 500–10,000 ms 范围内显式调整。
- HTML sandbox 在 iframe `load` 后继续收集 800ms；JS sandbox 每 400ms 检查错误，并在收集窗口到期或检查到错误时返回快照。扩展此前首个严重错误后 50ms 就结束，已改成与这两个窗口相同的收集时序。
- 上游静态 JS 阶段使用 `new Function(code)` 的 FunctionBody 语法。扩展以 Acorn 包装函数体进行仅解析校验，避免 MV3 动态代码执行限制；顶层 `return` 和 `new.target` 先通过该阶段，再由 classic-script sandbox 判定最终运行错误。
- 回归覆盖 JS 首错后 180ms 的 console 错误、HTML 首错后 600ms 的运行异常，以及 `return`/`new.target` 的静态解析分层。隔离 Chromium 同时覆盖 CSP 隔离、视觉像素与 iframe 清理；这是扩展本机证据，不等于完整 userscript 双运行时差分。静态解析其余边界、完整异步事件集、视觉模型解释与真实目标页面仍待比较；source ledger 保持 `mapped`，验证记录见 [`qa.md`](qa.md)。

## 2026-10-03 Provider reasoning 字段兼容

- OpenAI-compatible Provider 接收 reasoning 字段时不再因非字符串字段或格式异常的 `reasoning_details` 项拒绝整条 SSE 流；扩展仅输出上游同样接受的非空字符串，并保留 `reasoning_content`、`reasoning`、`thinking` 的优先级及 details 文本拼接。
- `llm-client-parity.test.ts` 直接提取当前 userscript 的 `extractThinkingDelta` 和 `mapMessagesForApi`，比较 3 组 assistant 历史消息序列化与 8 组 thinking delta，包括 null/数字/对象/数组等坏字段、加密 details 和非数组 details。此行为兼容增强让非标准 Provider chunk 能继续产生可读 thinking，而不是整轮失败。
- 局部差分揭示了原有 Zod schema 与上游容错实现的差异；已放宽 reasoning 字段输入 schema，并在提取阶段逐项做字符串校验。Agent Core 全量和扩展 production build 复验见 [`qa.md`](qa.md)。

## 2026-10-03 失败反思门控对齐

- 失败反思新增上游 `shouldReflectOnFailure` 直接 Oracle，比较 24 个空值、取消、用户停止、鉴权/限流/服务端错误、网络异常与普通页面错误。对照发现空错误消息在上游会跳过反思，扩展原本却会调用 Provider。
- 扩展现将空错误消息作为跳过条件，避免无有效错误上下文时额外触发模型请求；瞬时错误仍按上游分类跳过。新增用例覆盖该分类矩阵。
- 失败轨迹投影也与上游 `formatRecentApiMessages` 直接对照：只取最近 12 条、每条最多 800 字符、只传 role 与正文；扩展移除了原先额外加入的隐藏 reasoning，并改用单换行分隔。
- `failure-reflection.test.ts` 定向 7/7、改动文件 Biome 通过；其余 Prompt 文案、模型生成结果和记忆持久化仍未逐项差分。

## 2026-10-03 会话正文搜索的响应式分批扫描

- 会话菜单正文检索增加 180ms debounce，输入变化、切换视图或关闭菜单时会取消过期扫描；每扫描 12 个会话让出事件循环，并通过 `aria-busy` 和状态文案反馈进度。
- 菜单每页只渲染 100 个会话行，用户可按需加载后续批次；搜索仍保留全部命中，不沿用 userscript 最多 100 条正文命中的限制。ChatShell 定向回归 **86/86** 通过，覆盖 125 行分页加载、大小写无关的消息正文检索、定位原消息、过期查询取消、进度状态及 25 个命中全部显示。该实现提升了搜索响应性，但结果排序及全部 UI 状态仍未与 userscript 逐项差分；`conversation-list` 保持 `mapped`。

## 2026-10-03 OpenAI-compatible 流提前 EOF 恢复

- OpenAI-compatible Provider 收到 `choices` 后，若 SSE 正常到达 EOF、但既没有 `finish_reason` 也没有 `[DONE]`，现在返回可重试的 `gateway_stream_terminated` 诊断；保留 HTTP 状态、Provider 名、request ID、content-type、事件数与正文字符数。
- 流内 `error` chunk 和 SSE 正文后追加的普通 JSON provider 错误会保留外层 code、last error、details、failovers、origin 和 upstream finish 标记；错误摘要与结构化 details 在返回前脱敏。重试策略遵循显式 `retryable` 与 status/code 回退规则。
- role-only 元数据流中断会在还没有模型输出时进入 Agent 重试；正文已经交付后仍不重放，避免重复输出。`finish_reason` 或 `[DONE]` 的现有正常结束路径不变。
- Provider 与 Agent Core 回归覆盖诊断字段、role-only 恢复、部分正文禁止重放、结构化流错误、追加 JSON 错误与敏感值脱敏，以及缺失 `[DONE]` 但带结束原因的完成响应。该场景对齐当前 Client `0.73.2` `llm-transport` 的提前 EOF/错误诊断契约；`llm-client` 仍需其他传输分支逐项差分。

## 2026-10-03 OpenAI-compatible usage 与结束原因归一化

- OpenAI-compatible usage chunk 对缺失值、数字字符串、小数、负数及不完整 details 按上游规则逐字段归一化，字段无法识别时保留为 `null`，不再因单项缺失拒绝整条流；扩展 Agent Usage 也保留上游给出的 reasoning 数值。
- `finish_reason` 统一映射为 `completed`、`tool_calls`、`truncated`、`filtered` 或 `unknown`；Agent 会为截断和内容过滤给出对应的不完整响应原因，仍禁止执行未被正常工具结束原因确认的工具调用。
- 多 choice 响应只处理 `choices[0]`，避免把不同候选的正文、工具调用和结束原因拼接成一轮。
- `llm-client-parity.test.ts` 从当前 userscript 提取 usage 与结束原因归一化函数，直接比较 18 组部分/异常数据和结束语义，18/18 通过。Agent Core 全量 159/159、Workflow/Model Processing/Sub-Agent 定向 132/132、两个 TypeScript 检查及 MV3 production build 通过；构建有既存 500 kB chunk warning。其余 Provider framing、上下文校准和其他传输分支仍需继续双运行时差分，source ledger 保持 `mapped`。

## 2026-10-03 Provider 用量计数回退

- 会话累计沿用已知 token 字段；上游没有返回 `total_tokens` 时，只有 input 和 output 都已知才累计两者之和；input 不可用时保留此前的 `lastPromptTokens`，不错误清零。
- 新增 `usageCounters.test.ts`，直接调用当前 userscript 的 `recordAgentTurn`，比较显式 total、缺 total、缺 input、total-only、非法 total 回退和空 usage 六种统计结果，6/6 通过。改动后的 Extension 全量 Vitest **208 文件、1,767/1,767**、TypeScript 检查和 MV3 production build 通过；构建有既存 500 kB chunk warning。完整 usage 行为及 UI 仍有其他上游场景待审，source ledger `usage` 保持 `mapped`。

## 2026-10-03 Provider 首事件与生成超时分层

- Agent Core 将上游 Provider 恢复分成三个阶段：首个有效流事件等待（默认 180 秒，最多重试 2 次）、首事件后等待正文/思考/工具调用（默认 180 秒，最多重试 1 次）、已有输出后的流空闲（默认 180 秒，中止且不重放）。每一阶段仍受 Run 的重试次数和总预算约束；用户停止会取消在途尝试和退避。
- `ModelProvider` 增加可选 `onResponseStarted` 信号。OpenAI-compatible 以首个 `choices` 事件为界，不将 usage-only chunk 当作已收到模型事件；Anthropic 和 Gemini 分别以首个有效事件和 candidate 为界。Workflow 包装器透传该信号。
- HTTP 错误现保留 status 和 `Retry-After` 秒数/HTTP 日期。429/503 采用上游递增退避与抖动；若 Retry-After 或下一次等待将耗尽总预算，就立即返回错误，不伪报即将重试；每次等待响应首事件也受剩余预算限制。阶段性超时的重试进度使用该阶段实际次数上限。
- 嵌套网关失败保留 `last_error_message`、provider code/details、provider 名和 request ID；按私密值对错误字符串和诊断头脱敏后再交给 UI。
- 真实 Provider 网络和完整上游双运行时差分仍需另行验收；本轮 Agent Core 全量 138 项通过，上游 `llm-transport` 57 项通过，并从当前 userscript 提取 Retry-After 解析、退避和 HTTP 错误函数做了 10 项直接差分。

## 2026-10-03 分支对话保留文件工作集

- 新建对话分支时只复制分叉点前成功工具结果引用的 FileSystem 文件，以及成功本地 `sourceRef` 调用使用的来源文件；同站点其他会话工作区、分支历史未引用文件不会被复制。
- 每个分支使用新的 `fileRef`，分支消息中的工具结果和本地来源引用同步重映射。扩展保留不可变历史版本，同时复制相关路径在分叉时的当前版本；历史 `fileRef` 仍指向原版本，路径读取返回当时的当前版本。
- 文件行在单个 IndexedDB 事务内复制并校验每个 chunk SHA-256、完整文件哈希及 workspace/origin 配额；哈希等待通过 `Dexie.waitFor` 保持事务有效。损坏数据 fail closed，会话写入失败时回收尚未发布的分支 workspace。旧分页游标在分支历史中清除，避免带入父工作区状态。
- 这项能力使用扩展会话隔离的原生 IndexedDB 工作区；Workflow 回归覆盖历史版本、当前路径版本、来源引用、隔离、游标失效、发布回滚和哈希损坏。新增隔离 Chromium 流程通过 UI 分叉真实 Provider 写出的文件，验证分支引用/哈希映射并由分支 Agent 重新读取。完整 Chromium E2E 84/84 通过；损坏记录 fail-closed 仍由 IndexedDB 单测覆盖。
- `fork-parity.test.ts` 将当前上游 `0.73.2` Client 与扩展 Workflow 放进同一确定性 Oracle：单版本分支的可观察读取结果一致；覆盖后，上游旧 `fileRef` 读取路径当前内容，扩展保留旧 `fileRef` 的不可变正文并从路径读取新正文。该差异按扩展原生历史版本能力验收，其他上游区域的逐案双运行时差分仍待完成。

## 2026-10-03 FileSystem 搜索与行范围对齐

- `file_system.search` 对当前路径和授权 `fileRef` 返回每个命中、UTF-16 offset、revision、行号与预览，默认不区分大小写；支持结果数、扫描字节/时间预算和可恢复分页。续页游标绑定 workspace、查询和文件版本快照，文件版本变化后拒绝旧游标。
- 行范围读取的 `endLine` 不再把终止换行错误计入下一行。确定性双运行时 Oracle 比较创建、行范围读取、追加、目录列表、逐项搜索结果和旧 revision 冲突。
- 扩展搜索旧不可变 `fileRef` 时读取该历史正文；上游会把旧引用解析到当前路径正文。这项差异延续扩展的历史版本升级语义，搜索当前正文应使用路径。
- FileSystem `list` 现与上游一致地默认只列直接子项，并返回目录条目；显式递归时列出目录和文件。列表过滤在生成目录前按 `allowedFileRefs` 执行，避免从目录名或文件元数据泄露未授权工作区内容。列表游标按最后一项的 path/type 续页，旧 offset 游标仍可读取。
- 扩展每页额外返回当前授权范围内的 `total`，方便调用方估算剩余工作集；上游没有此字段。Chrome 文件工作区保留扁平文件界面，会跳过目录项并自动跨过只有目录的页。
- 同一分页搜索 Oracle 现在比较两端完整命中路径、offset、行号、顺序和续页完成状态。扩展保留每页实际扫描字节数，并从完整不可变版本生成命中预览；上游在达到命中数上限时会提前返回且可能报告 `scannedBytes: 0`，预览也会受当前扫描页截断。这些差异保留为扩展原生的预算可观测性和预览增强。

## 2026-10-03 下载工具 Chrome 原生授权对照

- 用当前上游 `download_file` 实现与扩展 Tool Runtime 的确定性对照，验证路径与文件名组合、`saveAs`、`conflictAction` 的浏览器可见结果一致；扩展用公网 IP 下载适配器接入 Chrome Downloads API。
- 自定义跨源 Authorization Header 在上游直接交给 GM 下载 API；扩展先要求当前工具调用的明确授权，未授权时不发出请求或下载，获批后 Header 值只进受控 fetch，工具结果只保留脱敏值。该 Chrome 原生安全强化与扩展无头浏览器下载边界已有回归，但真实浏览器下载和上游剩余行为仍待验收。

## 2026-10-03 原生对话框焦点时序

- 新对话框打开时取消仍待执行的父对话框首帧焦点任务，避免快速打开和关闭嵌套 Lightbox 后父对话框抢回焦点。保留原有触发元素恢复、模态隔离和滚动锁行为。
- 全量 Vitest 203 个文件、1,742/1,742，类型检查、Biome、MV3 production build 和隔离 Chromium Lightbox 用例 1/1 通过。

## 2026-10-03 研究锚点的扩展原生持久化

- Inline 对话和阅读辅助锚点以独立 IndexedDB 记录保存，按规范化页面地址查询；会话正文仍由 Agent conversation repository 持久化。扩展未继承 userscript 20 条锚点内存投影上限，锚点可以独立恢复、渲染和删除。
- 页面锚点仍显示固定图标；悬停 Inline 锚点标记或键盘聚焦其图标时，会显示“继续对话 / 删除对话”操作条。继续操作把 Inline Agent 放在原文引用附近，保留图标原有的打开行为。
- 删除先让用户确认。运行中的会话会先停止并等待终态，最多 5 秒；随后由 Agent workflow 在同一 IndexedDB 聚合事务中删除 canonical conversation、关联 Run 与 Research Anchor。停止超时或事务失败会保留锚点和本地会话视图，并显示错误；已无会话的孤立锚点才单独删除。Clip Library 与浮条共用此删除路径。
- `anchor-deletion.test.ts` 覆盖 Run 停止等待、超时 fail-closed 和 Draft/终态跳过停止；`research-anchor-icons.test.tsx` 覆盖鼠标悬停、焦点交互、继续定位和失败保留，隔离 Chromium 流程覆盖锚点记录与会话一起删除。还没有对上游操作条做像素与几何逐项比较。相关源码路径和证据见 [`docs/upstream-source-ledger.json`](docs/upstream-source-ledger.json) 的 `conversation-anchors` 与 `annotation-toolbar` 区域。

## 2026-10-03 Lifecycle Hooks 上游路径对齐

- 上游持久 Hook manager 已映射到扩展的 Hook schema/调度器、MAIN 与 USER_SCRIPT 执行器、document-bound capability broker、IndexedDB 状态、逐 Hook 工具审批/审计和随包资源加载。扩展继续按每个 Hook 的工具 allowlist 与 origin/document grant 限制 GM 类能力。
- `GM_getResourceText("html2canvasPro")` 仅返回扩展内打包的 `html2canvasPro` 静态资源；这项限制与本地权限模型已明确记录。映射和 57 项 Lifecycle Hook 回归不代表与 70 个上游行为测试逐案双运行时等价。

## 2026-10-02 执行轨迹重复 payload 配额修复

- 轨迹写入现在在同一 IndexedDB 读写事务中检查已有 payload、清理留存并持久化事件；配额只累计数据库中尚未保存的 payload 字节；重复记录同一大 payload 不会因重复计算其体积而提前删除已结束轨迹。
- 新增回归覆盖写入前后 payload hash 集合不变、旧结束轨迹保留。轨迹 recorder/provider/export 定向测试 24/24，Extension 全量 Vitest 203 个文件、1,737/1,737，完整隔离 Chromium E2E 在该修复后为 83/83；Extension TypeScript 检查及 MV3 production build 通过。构建版本为 `0.73.2`，保留既有 500 kB chunk warning。
- 上游对应功能由 `trajectory-recorder` ledger 区域记录为 `mapped`，这只表示实现路径和本地证据已绑定。54 个上游轨迹测试与扩展用例没有逐项双运行时差分；其他 quota、retention、lease 和删除竞态仍待核对。

## 2026-10-02 Client `0.73.2` SSE 轨迹与对话视觉对齐

- 新增可选 `trajectoryDetailedSse` 采集设置；默认关闭，只有总轨迹采集启用时才记录模型流帧。设置持久化于扩展设置、Portable Archive 与 Server 配置；Provider 的逐帧观察使用现有轨迹脱敏、容量上限和 best-effort 写入，记录失败不影响模型流。
- 对齐 OpenAI、Anthropic、Gemini 流式 Provider 的逐帧观测入口；轨迹页已提供报告、差异对比、离线回放和断言评估能力。设置默认值与流帧记录行为由 Contracts、Agent Core、Provider 和轨迹 Recorder 回归覆盖。
- 聊天 UI 现在对普通成功文本隐藏空执行轨迹；纯工具轨迹不再额外套用气泡内距；进行中状态的圆点、间距、耗时文案与卡片样式按上游渲染。扩展仍在展开轨迹详情中保留整次 Run 耗时，折叠摘要与上游保持一致。
- 本轮 Chromium 视觉差分修复、全量 E2E 和全量 Vitest 的结果见 [`qa.md`](qa.md)。上游 70 个行为测试逐项双运行时差分、真实 Chrome Worker/OOPIF/设备、生产 Server 与 OAuth/Drive 验收仍未完成。

## 2026-10-02 Server `0.22.0` Remote Control 与运行进度续接

- 扩展远控改用每个 Chrome document 独立登记的 endpoint：携带 `clientId/documentId/documentSequence/tab`，按 endpoint 长轮询，并由 Server 按新文档序号终止旧文档请求。后台用 IndexedDB 保存导航/恢复意图；跨文档恢复必须重新验证物理 Tab、实际 URL 与 Server 一次性许可。`tab.open_run` 采用持久化 opening 标记和单目标 handoff，防止 MV3 Worker 重启后重复开页；取消和结果不确定路径保留原 execution 身份。
- Server `0.22.0` 新增/调整 endpoint registry、`open`/`handoff`/`navigate`/`resume` 路由与持久任务状态。本地扩展已接入这一合同；Chrome 标签页和 document 生命周期是原生实现依据，测试只证明隔离 fixture 中的互操作，不替代真实用户配置与全部故障窗口验证。
- 按上游 Client `0.73.2` 补齐会话进度卡“已等待/已用”计时语义；终态“已停止”不再使用失败状态样式。扩展原有进度卡、每秒耗时和停止状态保留在原生 Side Panel 结构内。
- 当前 HEAD、SHA、source ledger 和交付验收边界见 [`docs/alignment.md`](docs/alignment.md) 与 [`qa.md`](qa.md)。

## 2026-10-02 执行轨迹细节与恢复一致性

- 工具调用与结果现在持久化耗时；终态 assistant 记录整次 Run 耗时和安全化后的错误/不完整原因。聊天轨迹显示工具状态与耗时，并在失败时展示原因；JSON/Markdown/HTML 导出只在启用“包含执行过程”后导出这些字段。
- Service Worker 恢复时先识别 assistant 消息现存的 `toolCallIds` 和 canonical tool call，避免为同一个持久化工具执行重复合成 assistant 调用记录。
- 获批工具派发或 Worker 恢复安全工具时若 dispatch 抛错，会将调用标为 `uncertain`，记录耗时、失败原因并结束 Run；不把副作用未知的调用留在等待/执行状态，也不自动重放。
- 生产工具调用上限仍为 300；Workflow 可注入受界限保护的测试上限，Judge 回归不再需要实际跑满 300 次。
- 执行轨迹的历史 `0.71.0` 基线不包含随后 Server `0.22.0` endpoint/document 远控变更；当前实现和验收边界见本节与 [`docs/alignment.md`](docs/alignment.md)。

## 2026-10-02 常量、Provider 上限与 Agent 工具预算对齐

- Provider scalar 与按模型 Context 窗口现在按上游规则封顶 8,000,000 tokens；按模型映射只保留最近 100 条，无效旧值会在解析时过滤，避免旧配置令整个 Provider 加载失败。设置页上限也同步为 8M。
- Agent Core 默认总工具调用上限及 Workflow 常规运行从 50 提升到 300；深度研究仍为 60。扩展依然保留总工具调用硬上限作为原生资源保护，语义上不等于上游 300 轮循环的逐项行为等价。
- 对照还覆盖共享草稿、AbortSignal 与运行收尾、模型上下文预算/校准、摘要轮次规整、LLM 自定义 Header 和设置默认值；映射证据见 [`docs/upstream-source-ledger.json`](docs/upstream-source-ledger.json) 的 `constants-shared-state`。
- 新增 Contracts Provider 归一化、Agent Core 51 次调用和 Workflow 51 次调用回归。其余全量测试与构建结果以 [`qa.md`](qa.md) 本节最终记录为准。

## 2026-10-02 Client `0.71.0` 共享资料存储对齐

- 对齐上游 `global_store` 与 `memo` 的独立工具合同，扩展改用统一 IndexedDB shared store 管理 JSON 数据和备忘录；管理器支持切换类别、搜索、预览、下载及按 revision 删除。`file_system` 只负责文件工作区。
- 仅迁移已知的旧全局 JSON 根记录及 `memo:<编码标题>` 归档行，迁移完成后保留源记录并写入一次性标记；不扫描或导入其他全局设置键。Portable Archive 与会话任务关联采用共享资料合同，旧会话任务 ID 会归一为新字段。
- 上游当前 memo 合同将标题限制为 160 字；旧归档恢复也在该界限处预检，超限时在替换全局资料前失败并回滚，不放宽活动工具合同。
- 新增旧会话 schema 归一回归；共享存储、RPC、Workflow、文件工具、归档、设置管理器与 Agent Core 的定向回归及交付检查结果见 [`qa.md`](qa.md)。当前上游快照、账本进度和行为差分边界见 [`docs/alignment.md`](docs/alignment.md)。
- 续审上游结果序列化与超时区，把 Artifact/FileSystem 引用、输出信任投影、工具取消/超时执行路径登记到源码账本；这记录现有实现证据，不等同于每种截图/资产及超时语义均已双运行时验收。
- 本轮续审上游网络/DOM 观察和页面 DOM/CSS 修改助手：扩展通过页面观测桥记录请求、资源、点击与 DOM 变化，敏感请求头固定脱敏；页面 HTML 使用白名单树重建并禁用表单控件，CSS 自定义属性可用但 `url(...)`/`@import` 被拒绝，全部修改可按运行归属撤销。相关本地回归和当前差异边界见 [`qa.md`](qa.md) 与 [`docs/upstream-source-ledger.json`](docs/upstream-source-ledger.json)。
- 续审上游页面操作事件与操作指针，将扩展的页面坐标点击、DOM 事件分发、效果观察、CDP 可信输入和指针生命周期绑定到实现及 Chromium 回归；该账本状态是本地源码/测试映射，不代表与 userscript 合成事件逐项等价。
- `create_ui` 对齐结构化 UI 树和白名单动作；扩展执行页内动作时由 background dispatcher 重验工具 definition digest，并让 DOM 节点按 Run 归属可回滚，记录与上游动作集合的差异仍需双运行时逐案核对。

## 2026-10-01 Markdown 链接兼容与协议过滤

- Markdown 消息现保留上游支持的 `magnet:` 链接，并与上游相同地支持 HTTP(S)、mailto 和站内绝对路径；其他链接协议会退回 `#`，避免可执行 URL。
- 图片仅允许 HTTP(S) 或既有明确类型的 `data:image`。规则在扩展 Shadow DOM 的 Markdown 渲染入口集中执行，并由 Vitest 覆盖。

## 2026-10-01 FileSystem 不可变历史版本

- 扩展将路径当前版本与不可变版本正文分开保存；覆盖、追加或编辑会创建新版本，旧 `fileRef` 仍读取创建时的正文。归档可携带版本记录，便于复现工具结果和追溯文件来源。
- 这比上游 `0.69.9` 的“旧 `fileRef` 跟随路径读取最新正文”提供更强的历史保留，但语义不同：需要最新内容时应按路径读取当前版本，不要复用旧 `fileRef`。

## 2026-10-01 设置归档与执行轨迹管理深链

- 上游 `showAdvancedSettings` 已同步进扩展设置默认值、Server 配置投影和 Extension Portable Archive；设置即时保存、跨标签同步，保存失败回滚，关闭 Options 后重新打开及归档恢复都会保留选择。
- 会话菜单可直接打开 Options 的执行轨迹管理器，并筛选当前会话记录。管理器使用原生 IndexedDB、可访问对话框焦点约束、窄屏布局和可取消的 ZIP 导出。
- 该偏好和入口使用 Chrome 扩展原生存储/页面路由能力；配置及归档往返、跨标签更新、焦点返回和失败回滚由本地回归覆盖。交付验证详见 [`qa.md`](qa.md)。

## 2026-10-01 同站点会话工作区只读浏览

- `file_system` 新增 `workspaces`，按精确 HTTP(S) origin 分页列出会话工作区；常规工作区操作可指定 `workspaceId`，但对其他会话只允许 `info/list/stat/search/read`，不能跨会话写入或删除。选择的工作区 ID 与站点 origin 双重校验，子代理不能枚举或选择其他会话空间。
- 该浏览能力利用扩展统一的 IndexedDB workspace；列表只公开元数据，正文仍需显式读取。定向回归覆盖同源列表、跨源隔离、只读限制、分页和越权拒绝。
- 上游 FileSystem 中访问 Tampermonkey GM legacy 值的迁移动作在扩展环境不可用，扩展明确返回 `platform_limited`，不假报迁移成功或读取旧油猴存储。

## 2026-10-01 有界 DOM 快照与控件语义

- 页面快照现在传递常见控件的隐式 role、ARIA/关联 label 名称、checkbox/radio 状态、select 当前选择及候选项，并发现 open Shadow DOM 中的交互控件；iframe 明确作为 frame 边界提供给 Agent。
- 敏感字段值、敏感占位符和敏感下拉选项继续脱敏或省略；控件值、标签、选项、树扫描、节点数量和整个 JSON 响应都有上限。截断会由 `truncated` 显式标记，提示 Agent 转用长文本读取/解析工具。
- MV3 版本的快照保留最多 250 个稳定索引，超过预算就截断；同一快照索引仍绑定当前 Document revision。 closed Shadow Root 和完整 ARIA 计算树不在网页 DOM API 可读范围内。

## 2026-10-01 标注锚点适应空白变化

- 当宿主页面重排文本空白后，标注恢复会规范化引文及上下文来重新定位，并把匹配区间映射回原始 Text 节点偏移；最终呈现保留页面原文格式，不改写正文。
- 已有精确引文优先使用原始匹配；规范化回退仍结合前后文和原始位置评分，避免相同短引文无条件命中首个位置。

## 2026-10-01 多会话运行时重试幂等

- Runtime Event Bus 对重复 correlation 返回已提交事件，不再重复通知监听器。
- Agent 定时任务将本次 `scheduledAt` 的入队回执与指令写入同一 IndexedDB 事务。租约丢失后的重试不会在原指令已被消费时再次排入；周期任务的不同触发时间保持独立。
- 该实现依赖 Chrome IndexedDB 持久事务；真实 Service Worker 崩溃窗口及逐项双运行时差分仍待验收。
- 2026-10-02 审阅上游 multi-session runtime 源码区并将事件总线、调度器、运行队列、会话状态及草稿的扩展实现/回归路径登记为 `mapped`；该账本状态不作为完整行为等价结论。

## 2026-10-01 页面启动安全性

- MV3 `document_start` content script 由扩展隔离世界启动，不照搬上游为 x.com/grok.com 注销页面 Service Worker 和创建宽松 Trusted Types 默认策略的初始化流程。
- 隔离 Chromium 验证受控 Service Worker 页面仍由原 Worker 控制，严格 Trusted Types 策略保持不变且扩展 UI 正常挂载。`file://` 仍需用户在 Chrome 扩展设置中显式允许；更多真实站点 CSP 场景待验收。
- 2026-10-02 复审上游 bootstrap 区并重跑 `host-bootstrap.spec.ts`：2/2 通过。source ledger 将该区登记为 `native-upgrade-verified`；账本其余未审区域不受此状态影响。

## 2026-10-01 阅读辅助兼容与 Inline Agent 审阅

- 阅读辅助结果改为结构化的译文、释义、类别及来源，安全来源贯穿持久化、重试、卡片展示和主会话提升；兼容旧模型纯文本及其来源段。主会话提升时分行呈现结构，避免重复标题。
- 复核并登记 Inline Agent 的上游入口、共享会话、草稿恢复、工具审批、窄屏/焦点管理实现与回归路径；source ledger 由 Client 40 个 `unreviewed` 降为 39 个。
- 交付验证和尚未完成的双运行时/外部环境验收见 [`qa.md`](qa.md) 与 [`docs/alignment.md`](docs/alignment.md)。

## 2026-10-01 Translation 语境与术语核验

- 翻译和解释请求会附带有界选区上下文，按不可信网页数据封装后交给专用模型；敏感字段所在内容块不采集。模型以结构化结果选择 `translation` 或 `explanation`，分别携带译文、释义和来源；无效、重复及非 HTTP(S) 来源会被过滤。
- 复用扩展 AnySearch Provider，只开放只读 `web_search`；最多三次模型请求、两轮工具调用和五次搜索，并将网页结果作为不可信内容回传。搜索工具参数经现有 SearchQuery schema 二次校验。旧模型返回的纯文本仍可解析，来源段只接受安全 HTTP(S) URL。
- 结构结果贯通 Research Anchor 持久化、失败重试、阅读卡片、来源链接展示和提升到主会话；单测覆盖结构化/旧格式及来源校验，隔离 Chromium 覆盖卡片流程。真实 Provider/搜索配置、多 PageContent 目标和逐案双运行时差分仍待验收。
- source ledger 的 Translation 区已映射至扩展完成器、语境采集、AnySearch 路由、卡片和回归；`mapped` 不代表行为完整验收。验证细项见 [`qa.md`](qa.md)。

## 2026-10-01 Annotation V3 同页顺序与分组重试

- 同页标注查询按上游 `updatedAt` 升序、ID 稳定排序，分组详情和重试不再受与上游相反的时间排序影响；跨页面摘录库继续按最近更新优先。
- 分页 cursor 绑定页面、目的/分组筛选、tombstone 可见性和记录 ID/revision；翻页期间筛选条件或条目集合变化时返回 `STALE_CURSOR`，避免 offset 漂移造成漏读或重复。
- 隔离 Chromium 验证同组逐条顺序、第二条 Provider 失败后第三条继续，以及 IndexedDB 中成功项更新、失败项保留旧内容。详细验证见 [`qa.md`](qa.md)。

## 2026-10-01 MV3 Blob 下载崩溃恢复

- 大型 Blob 导出先写入 IndexedDB pending record，再由 Offscreen Document 创建并持有 Blob URL，之后交给 `chrome.downloads`，避免跨 Runtime 消息传输文件正文。
- Service Worker 将 Offscreen lease、文件记录和 Chrome download ID 持久化；重启后按 download ID/Blob URL 对账，避免重复下载，并在 complete/interrupted 时撤销 URL、清理记录和关闭空闲 Offscreen Document。
- Chromium E2E 主动重启 Service Worker，验证既有下载恢复为 complete，且隔离 profile 中文件正文完整。实现与限制见 [`qa.md`](qa.md)；真实 Chrome 用户配置及操作系统下载目录差异仍待验收。

## 2026-09-30 Client `0.69.0` 执行轨迹

- 在原生后台为主/子 Agent、Provider 请求和工具调用接入可选轨迹记录；默认关闭，支持 site/global 范围、保留天数与容量上限，脱敏后将事件和大 payload 分表存入 IndexedDB。
- 新增设置页轨迹管理与单条导出；会话菜单支持对运行中任务从当前状态开始部分记录，并把当前会话所有轨迹打包为单个 ZIP。
- 为 MV3 Service Worker 终止恢复活动轨迹；共享的模型 Provider 装饰器覆盖 Agent、子 Agent、摘要等后台模型调用。本地回归及下载 API 的浏览器验收边界见 [`qa.md`](qa.md)。

## 2026-09-30 Lifecycle Hook 存储监听事件化

- `runtime.gm.storage.watch` 改由 document-bound Port 接收 `chrome.storage.onChanged` 事件，连续写入逐条回调并保留来源 token；订阅按 Hook grant、Chrome Document 和 key 校验，撤权/断连会清理。
- Port 重连时先同步快照；事件通道失联期间保留快照轮询作恢复，因此 Service Worker 离线窗口中的多次变化仍可能合并。定向回归见 [`qa.md`](qa.md)，真实 Chrome 生命周期和与 Tampermonkey 的逐案差分仍待验收。

## 2026-09-30 Client `0.68.1` 摘要与并发只读工具

- 对齐上游摘要校验：接受包含历史信息的非空自由文本；九段标题缺失只产生不含摘要正文的诊断，不因缺标题重试。用户消息原文仍由程序独立保留，模型生成的超限简述只在预算内附加。
- 对齐上游工具并发元数据：连续的 `web_search`、`web_extract`、`fetch_url`、`spawn_sub_agent` 最多并发 3 项；有审批要求时预检后回退串行，其余工具保持串行。工具结果按模型调用顺序写入 transcript。
- Chrome MV3 Run 持久化当前活动工具 ID 集合；Run 状态机允许批次计划/提交期间保持 `waiting_tool`。Worker 重启后仅在工具合同仍匹配且 replay 为 safe 时恢复该批次，并按原调用顺序提交。
- Portable Backup 升为 v6，导出子 Agent 运行记录并迁移 v5、v4 和 legacy v2/v3；conversation export 同时收集子 Agent transcript 引用的 Artifact。
- 本地 Vitest 覆盖并发上限、结果顺序、预检回退、活动 ID 清理和 Worker 重启后的批量安全读恢复；完整回归证据见 [`qa.md`](qa.md)。

这一并发恢复能力利用扩展持久 Run 与 IndexedDB checkpoint，提供页面卸载后的恢复路径；本地回归不代替真实 Chrome Service Worker 终止/唤醒验收，也不等于逐项双运行时等价。

## 2026-09-30 页面工具授权与持久/会话注册闭环

- 将上游 `webAssistBridge.registerTools()` 的 `page`/`privileged`、函数/字符串实现、`replace` 和 `persist` 接入扩展兼容桥；函数闭包留在当前页面，只有获批的字符串工具进入扩展 runtime。
- 页面不能仅凭自身声明获取扩展能力。后台用可信审批界面展示工具代码与权限摘要，摘要绑定精确 Origin、context、参数、运行域、connectOrigins 和 capability manifest；实现或能力变化后重新审批。
- `runtime:privileged` 只接受字符串实现，经扩展 USER_SCRIPT executor 和有界跨域 fetch broker 执行。非持久工具绑定当前 Document 并存入 session storage；`persist:true` 仅持久化字符串实现，按 Origin 存入 local storage。
- 审批前后重新核对扩展 Document ID、内部 Document registry、sender Origin、功能开关和授权 revision。撤权中止 pending approval 并删除授权；Document 导航、frame 和 Tab 生命周期清理会话工具；替换失败、代码变化和同名冲突有 fail-closed 处理。
- 运行时装配按当前目标 URL 的 Origin 和 Document ID 加载获批工具，不把本站权限带到其他 Origin/文档。服务层新增对应回归；定向验证与全量交付结果见 [`qa.md`](qa.md)。

这是 Chrome 原生升级：将上游依赖的 GM 注册持久化和 privileged 执行改由扩展可信审批、原生 USER_SCRIPT 与隔离存储提供，未复制 GM 授权接口。真实 Chrome USER_SCRIPT 生命周期和上游逐项差分仍按 [`docs/alignment.md`](docs/alignment.md) 留作外部验收。

## 2026-09-29 Annotation V3 同组重试语义

- 对齐上游阅读辅助的组操作：点击任一翻译/解释记录的重试按钮，会按详情卡顺序重试同组可重试记录；单项失败会显示在对应记录上，后续记录继续执行。
- 保留组级批量入口，并确保批次结束或异常中断后都会释放重试忙碌状态。
- 定向回归、类型检查、Biome 与 MV3 production build 结果见 [`qa.md`](qa.md)。

## 2026-09-29 页面工具撤权 fail-closed

- 修复兼容上游的 `webAssistBridge.registerTools()` 在 bridge dispose 后仍能写入当前文档内存的问题；若同一文档随后重新启用页面扩展，撤权期间写入的工具不再被恢复。
- 回归覆盖 dispose、拒绝登记、重新启用和空工具列表；本地验证状态见 [`qa.md`](qa.md)。
- 这强化了 Chrome 扩展按文档撤权的生命周期边界。上游 `runtime:"privileged"` 和 `persist:true` 仍未开放，需先完成扩展可信 UI 的代码/权限摘要审批与撤权生命周期。

## 2026-09-29 HTML 交付校验提示

- `verify_html` 现在在静态解析阶段报告空白 body，并单独列出图片/脚本外部依赖，便于区分内容缺失与离线资源加载问题。
- 静态校验后仍在扩展隔离 sandbox 中执行渲染、捕获运行时错误；需要视觉确认时继续通过 CDP 截图，扩展版不把待交付代码运行在宿主页面。
- 对齐路径与回归见 [`docs/upstream-source-ledger.json`](docs/upstream-source-ledger.json) 的 `verification-tools` 区域及 [`qa.md`](qa.md)。

## 2026-09-29 工具结果与 deadline 映射

- 对照上游工具结果投影、结果信任标记、资产/文件输出、工具超时和 Server 工具元数据校验，将源码路径映射到 Agent Core 与扩展的 dispatcher、Artifact/FileSystem、Server tool 和对话展示模块。
- 扩展使用类型化 observation、canonical Artifact 引用和逐工具 deadline；与 userscript 的内嵌 `resultType` 投影及统一默认超时存在架构差异。该 ledger 状态仅表示路径映射，完整行为差分仍未完成。

## 2026-09-29 Runtime Plugin 注销边界

- `webAssistAgent.unregisterRuntimePlugin()` 现在与注册方法保持相同生命周期门禁：content bridge 未连接或已关闭时立即返回明确拒绝，不再发送无效消息并等待超时。
- 增加未连接、dispose 后两条回归；Extension 全量 1,574/1,574、页面桥定向 20/20、TypeScript、改动文件 Biome 与 WXT production build 通过。详细交付边界见 [`qa.md`](qa.md)。
- 审阅 Client 启动区的 `bootChat`、导航自愈和任务恢复入口，映射到 MV3 content runtime、RuntimeStartupGate 与 Chrome event routes；source ledger 当前 12 `mapped`、41 `unreviewed`。该状态是源码/路径映射，不作为行为双运行时验收。

## 2026-09-29 Client `0.66.1` Provider 会话 ID 对齐

- 冻结只读上游：干净 HEAD `18a2921c36f691ed9d7fbb974ad3b3da958dbc95`，Client 源码 67,155 行，SHA-256 `e16a40edaafb81e9d63a3b2031e98f57a7674e248fd0c3e13582584940a7d915`；63 项工具合同及 64 个行为测试文件。Server `0.21.0` 源码快照不变；未修改上游工作树。相对先前快照的唯一源码改动是 `uid(prefix = '')` 的默认值；无参调用仅出现在注释中，因此扩展的强类型 ID API 无对应运行时行为差异。
- 三种 Provider adapter 默认发送 `x-session-id`；会话级自定义 header 可覆盖它，显式空字符串可关闭。主会话、子 Agent、请求重试、上下文超限重试和图片输入恢复各自沿用稳定 ID。
- 打通 Provider 的附加请求路径：截图/图片视觉解释、Auto Steering、标题生成、失败反思、模型处理和记忆压缩会使用所属会话 ID；子 Agent 使用独立 ID。
- 本地回归覆盖 Provider header 合并、普通/上下文/图片恢复重试、截图视觉解释、多模态 fallback 和记忆摘要的会话传递。详细结果和未验收边界见 [`qa.md`](qa.md)。
- `GM_getResourceText("html2canvasPro")` 已由 Lifecycle Hook 加载扩展随包的 `html2canvas-pro@2.3.9`，并校验静态资源摘要；下文 2026-09-27 的“未实现”记录是已被后续实现覆盖的历史状态。

## 2026-09-29 Client `0.66.0` 录制取消恢复与基线续接

- 对齐上游干净 HEAD `18cdeca088db850d32e8911c45ac1fd1a79eb900`：Client 67,135 行，SHA-256 `0b33791af25c196951f21937e98f5910f452afab73dfa18ef5dd0e6e98760a55`；63 项工具合同；64 个行为测试文件；Server `0.21.0` 指纹未变。扩展包和运行时版本已是 `0.66.0`，已重建 surface index/source ledger。
- 加固演示录制取消：删除和恢复每次使用唯一 operation ID；删除后重新读取状态；状态变化或内容脚本取消失败时恢复匹配文件，尽可能重绑文件 revision。恢复写入不继承已中止的调用信号。取消期间阻止同一工具注册器中的其他写动作；内容执行器同步校验预期录制 ID 和更新时间，防止跨 Agent 并发取消新的录制。
- Annotation V3 分组详情卡、失败项重试和同组顺序批量重试已有实现与 `annotation-v3.test.ts` 覆盖，本轮复核确认无需重复实现。
- 附件输入补齐上游剪贴板文件和超过 4,000 字符的纯文本粘贴行为，主 Composer 与 Inline Composer 共用 Artifact 持久化；单文件上限由 10 MiB 提至上游的 30 MiB。扩展继续将草稿总量限制为 50 MiB，以控制浏览器站点存储和并发 Blob 哈希占用。
- source ledger 的 `attachments` 区已审阅并映射到本地实现与回归；Client 现为 12 `mapped`、1 `native-upgrade-verified`、40 `unreviewed`。本地实现仍待真实浏览器剪贴板和逐案双运行时差分。
- source ledger 覆盖 73,910 行、39 个文件、91 个区域；Client 有 11 `mapped`、1 `native-upgrade-verified`、41 `unreviewed`。完整双运行时、真实 OAuth/Drive、生产 Server 与真实 Chrome 生命周期验收仍未完成。
- 定向回归与交付检查见 [`qa.md`](qa.md)。

## 2026-09-29 Client `0.64.9` 对齐续接

- 冻结只读上游快照：HEAD `58516f9a3ba14f9f65400767325fe7db9d647677`，Client 源码 66,023 行，dirty-worktree SHA-256 `24fed8e4106f74640304ec98bc1f7ec0645d7d51637f98a49d4910700cbbde9f`；62 个行为测试文件清单 SHA-256 `b8a794ab9fe8a3ae3b7f97afeaddad802e1f9bfca4f76d0cc2b694851d7afe3a`。工具合同、Server `0.21.0`、UI 参考未变。上游仍有未提交源码和测试、未跟踪 dataset；本项目只读读取，没有改动。
- 对话压缩改为九段摘要，九个标题与每段内容均须齐全；normal/super 均限制 8,192 输出 tokens。Provider 对上下文超限时逐步缩小输入预算，最多校准五次；一般可重试失败和摘要校验最多重试两次。新安装默认压缩期限从 600 秒调整到 300 秒，已有显式设置继续保留。
- 技能指南再次发布前重新净化 enum；旧版已发布指南会清除敏感候选，规范化后重复发布不再重复写入。Chrome 扩展同步这一持久化行为并补充回归。
- 演示录制先检查原始事件目标的密码/验证码属性，再将普通 contenteditable 子节点归一到宿主；编辑器内的普通交互控件仍作为独立目标记录，正文不进入录制数据。生命周期 Hook 现支持受限名称 `html2canvasPro` 的 `GM_getResourceText`，资源从扩展包内加载并校验 SHA-256。
- 扩展版本、运行时版本、E2E Oracle 和严格 upstream audit 同步 `0.64.9`；surface index 与 source ledger 重建为 72,798 行、39 个文件、91 个区域。严格 source ledger 尚有 52 个 Client 区域未达到行为级完整证据，完整双运行时与外部 OAuth/Drive 等验收仍未完成。
- 定向回归、全量测试、构建和脚本审计结果见 [`qa.md`](qa.md)。

## 2026-09-29 Client `0.64.8` 技能参数和演示录制对齐

- 冻结上游 dirty-worktree 快照：HEAD `c2e820af4929e3ccc554332116a73bac30e1c5a1`，Client `0.64.8`，源码 SHA-256 `70823fecab991aa5492aa7a61ea30dfce74866268e251a35c7cd6ea12761a6c3`（65,975 行）；62 个行为测试文件清单 SHA-256 `4b47b83dddcb0d22076a564efda1ecf62e3264777500786c95ed928616be618c`。上游 userscript 和两份测试文件处于未提交修改，另有未跟踪 `userscript/dataset/`；只读保留。工具合同、Server `0.21.0`、Server 快照与 UI 参考指纹未变。
- 扩展技能参数 schema 现保留 enum 并过滤邮箱、手机号、验证码、4 位以上数字串、长数字 ID 和科学计数法字符串；保留 ISO 日期、常用年份数字和普通小数。候选超过 100 或安全项超过 20 时拒绝；敏感值全部被移除或 enum 为空时拒绝保存/发布。
- 已存技能指南在列出、发布和执行时重新脱敏与校验；`run_skill_guide` 对枚举外实参返回参数错误，避免旧持久化指南绕过敏感项过滤。
- 演示录制把编辑器内后代事件归一到最近 `contenteditable` 宿主，显式 `contenteditable=false` 不视为可编辑；描述只取编辑器元数据，不读取正文。正文不进入步骤状态或扩展本地录制存储。
- 扩展包版本、运行时版本、MV3 manifest、E2E upstream Oracle 和严格 upstream audit 已同步 `0.64.8`；surface index 与 source ledger 更新至 72,750 行、39 个文件、91 个区域。完整双运行时和真实 OAuth/Drive 等验收仍未完成。
- 细项本地检查见 [`qa.md`](qa.md)。

## 2026-09-29 Client `0.64.7` 对齐续接

- 冻结上游 Client `0.64.7` / Server `0.21.0`：Client HEAD `c2e820af4929e3ccc554332116a73bac30e1c5a1`，源码 SHA-256 `5e3a59ba3a7c3d212f774807ef4ae1dafd44da76d632296cd6f037ee7752958d`，65,924 行；62 个行为测试文件清单 SHA-256 `a09921c393cb77045606321242292879c6c546a6ce5df23453e26b19238cd280`。Client 工具合同 62 项。Server 的 38 个 TypeScript 源文件快照保持 `d0c3b0420ff778d51bd7d1dfbec0ba043f6a8a72ef8d702375c7fa82e8c84ac3`。
- 对话压缩使用校准后的请求预算分块处理长历史，将此前摘要和历史片段以不可信 envelope 输入；对摘要做结构校验，格式失败时重试一次，Provider 报上下文超限时校准并缩小请求，主动压缩的等待和流读取均受同一超时/取消信号约束。此工作沿用已同步的扩展版本 `0.64.7`。
- 技能实现校验改为用 Acorn 解析完整脚本，只接受单个箭头函数或函数表达式语句，拒绝分号后或逗号表达式中的额外顶层执行；回归覆盖控制语句括号后的正则字面量与 CR、U+2028、U+2029 行注释边界，不执行被校验代码。
- 已刷新 upstream audit 基线、E2E Oracle 版本、surface index、source ledger 和本文/对齐/QA 快照。当前 ledger 为 91 区域、72,699 行；Client 有 11 `mapped`、1 `native-upgrade-verified`、41 `unreviewed`。完整逐项双运行时行为仍未验收。
- 细项验证及外部环境边界见 [`qa.md`](qa.md)。

## 2026-09-28 Client `0.64.3` 结构化记忆压缩与排序

- 结构化全局/站点记忆分别限制为 4,000 字符；超限时保留最近内容，将较早内容交给当前站点 Provider 摘要（输入最多 4,000 字符、输出最多 2,000 tokens/500 字），保留来源链。Provider 缺失或失败时使用本地有界摘要，调用方取消时不写入。
- 记忆注入与再次压缩统一按 `updatedAt` 排序；自动压缩摘要代表较早历史，固定排在普通记录之前，避免摘要生成时间让它错误挤占近期记忆预算。
- 记忆存储、压缩和 Agent 上下文排序新增回归；详细验证结果及外部验收边界见 [`qa.md`](qa.md)。
- 基线 Client `0.64.3` / Server `0.21.0`：Client 64,423 行，SHA-256 `8c6e9faf021daf9c326da3c8a38df3f28d669b0a8a47622a117cbcd850fc8fca`；当前 source ledger 为 12 个 Client `mapped`、1 个 `native-upgrade-verified`、40 个 `unreviewed`。完整逐项行为等价尚未验收。

## 2026-09-28 Client `0.63.14` 终态标记与运行反馈

- 扩展版本、运行时版本、MV3 manifest、上游 Oracle、surface index 与 upstream audit 同步到 Client `0.63.14` / Server `0.21.0`。当前 Client 源码 SHA-256 为 `eb247f88a2abb9ad1533d58a333ed7f6d5116bd62338172701aed8a3ba61abd0`，共 64,398 行；上游行为测试 62 个文件，清单 SHA-256 为 `33dcb91226c130f674c05469008c2999f2eabfcb6cae9a3901034594bebd6598`。
- canonical 助手消息持久化成功、失败、中止和上限终态；聊天轨迹展示工具执行状态和终态结果，页面浮动入口显示 Auto Steering 状态与 SVG 环形反馈。手动回到底部遵循 reduced-motion。
- 修复用户停止竞态：Supervisor 先提交 `aborted` 后，流中 AbortError 原先会被“已终态”保护提前返回，助手消息因此残留 `streaming`。现在 AbortError 优先完成助手消息写回；仅非终态 Run 执行额外状态转换。
- Annotation V3 分组详情卡、失败项逐条重试及同组顺序批量重试已有实现和 `annotation-v3.test.ts` 回归，本轮确认不是待补功能。
- 行为回归与交付检查数据见 [`qa.md`](qa.md)。当前 source ledger 为 13 个 Client `mapped`、1 个 `native-upgrade-verified`、39 个 `unreviewed`；`mapped` 和本地回归仍不证明逐项双运行时等价。

## 2026-09-28 Client `0.63.12` FAB 几何与自定义工具直达

- 扩展、运行时、MV3 manifest、Oracle 和 upstream audit 同步至 Client `0.63.12` / Server `0.21.0`。当前 Client SHA-256 为 `ed5c4697d972605c953aa0b8edcd8f8253b6420d54db742714f767b57d396348`，行为测试清单为 62 个文件、SHA-256 `fa3f2834ec3add53c2b55f47968900c71d24b46ecbcba6c7dea2d21c8ca84e0f`。
- FAB 边缘改为上游 `-3px` 外扩与对应圆角，机器人容器裁切溢出，Logo 放大至 `1.16`；扩展自定义工具徽标同步为右上角 `-6px` 偏移。
- 原生扩展 FAB 增加固定的拼图入口，点击在 `options.html` 直达“自定义扩展 → 工具”。写入仍经既有 JSON 校验、权限差异审批和设置持久化。
- 扩展 Annotation V3 分组详情卡、逐项重试和同组顺序重试已存在并有回归覆盖；不是待补功能。本轮不以此缩减账本未审阅范围。
- Source ledger 覆盖 Client/Server 共 71,016 行、39 个文件、91 个区域；52 个 Client 区域仍未达到完整行为级验证。实现、回归与逐项双运行时等价是不同证据层级，验收边界见 [`qa.md`](qa.md)。

## 2026-09-28 Client `0.63.11` FAB 环形状态反馈

- 扩展版本、WXT manifest 与上游 Oracle 同步至 Client `0.63.11`。基线取 sibling `../web-assist-server` 当前工作树快照：HEAD `2855b5c`，工作树有未提交修改；源码双读 SHA-256 为 `47383a7f98144de56bbd6939bbc7ccb3fcaf6449e97bda1e8bf5bc692d34cbe5`。
- 页面 FAB 使用独立环形流光表达运行状态，阶段映射到动画速度；审批和停止状态使用静态边缘色，重试使用警示色，reduced-motion 下保留静态状态信息。
- 页面会话可见性、未读结果保留/清除、成功通知抑制、阶段标签优先级和 Annotation V3 分组重试维持已有实现。分组详情、逐条重试、同组顺序批量重试由 `annotation-v3.test.ts` 覆盖，不是本轮遗漏项。
- 修正失败结果徽标的错误图标默认隐藏状态；Chromium 通知/FAB 用例覆盖失败图标可见。
- 源码账本按 dirty Client 快照重生成，覆盖 Client/Server 共 71,015 行、39 个文件、91 个区域；Client 目前有 14 个 `mapped`、1 个 `native-upgrade-verified` 和 38 个 `unreviewed` 区域。严格账本仍有 51 个 Client 区域未达到完整验证状态。最终验证与外部验收边界见 [`qa.md`](qa.md)。

## 2026-09-28 Client `0.63.10` FAB 与未读结果对齐

- FAB 现在按会话汇总 Agent 阶段和结果，阶段映射、优先级、提示文案和图标状态对齐上游；停止、授权等待、模型等待、工具执行、回复生成和上下文整理都有独立状态。
- 页面 Shell 按可见会话上报阅读状态。完成结果在用户查看前保留，失败优先于成功；主动中止不留下成功结果。目标会话正在可见时抑制成功桌面通知。
- 补齐执行轨迹活动态样式，并保留新消息入场和 reduced-motion 行为。相关实现位于 `PageAgentApp`、`page-agent-launcher`、通知注册表、`MessageList`、`Trace` 和主题 CSS。
- Annotation V3 分组详情、逐项重试及同组顺序批量重试早已实现；`annotation-v3.test.ts` 覆盖同组成功写回与单项失败状态保留，不属于当前缺口。
- 扩展版本、Oracle、surface index 和 upstream audit 已对齐 Client `0.63.10` / Server `0.21.0`。源码账本 progress 覆盖 71,023 行、39 个文件、91 个区域；严格账本仍有 52 个 Client 区域未达到完整验证状态。详见 [`qa.md`](qa.md)。

## 2026-09-28 Auto Steering 上游语义补齐

- Judge 续跑次数现在按上游 10 分钟无活动窗口衰减，并将最近续跑时间持久化到 Run；旧记录缺少时间戳时使用 Run `updatedAt` 兼容回退。新的用户 Run 仍从零开始，Service Worker 恢复继续使用同一 Run 的计数。
- Judge JSON 解析支持 Markdown JSON 围栏及前后说明。Judge 的任务目标和最近消息会包含用户附件名称、MIME 类型、大小与已保存图片描述；只查询附件记录元数据，不读取或投影 Blob 正文。
- 新增窗口过期、JSON 围栏、附件摘要和文件正文不泄露回归。source ledger 的 `auto-steering` 区段更新为 `mapped`；本地测试通过不代表 62 项双运行时 Oracle 或真实 Chrome Worker 生命周期已验收。沿用 `0.63.9`，没有改动上游。

## 2026-09-27 Agent 用量展示对齐

- Agent 用量条的大 token 数按上游显示为一位小数 `k/M`，不足 1 秒的耗时显示毫秒；会话级轮次、累计 token、最近 prompt token 和耗时进入 Conversation stats，Run usage 继续保留单次 Run 明细。
- prompt token 校准现在按脱敏 API origin/path 与模型持久化，估算使用实际准备后的文本、多模态图片和工具定义；以 provider 回传 token 更新最高观测系数（上限 32），并作用于后续模型上下文投影和摘要压缩预算。校准映射保留最多 128 个模型条目。
- Portable Backup 升至 schema v5，保留用量/校准 stats；v4 直接迁移，v2/v3 继续迁移变量与 Hook 状态。
- provider 报上下文超限且未产生流式输出时，扩展会提高并持久化估算系数，再用更小投影重试一次；可解析 provider 给出的 prompt 数量时优先按实测量校准。
- 回归覆盖校准 key 的凭据/查询剥离、模型隔离、请求估算、投影预算、overflow 缩小重试、workflow 跨 Run 使用和 v4 备份恢复。估算仍是粗略字符/图片权重，不是 tokenizer 精确值。
- 本轮仍沿用扩展 `0.63.9`，未修改上游；最新 Client source ledger 为 17 `mapped`、1 `native-upgrade-verified`、36 `unreviewed`。映射状态仅代表源码路径与本地测试已审阅，不代表双运行时等价。

## 2026-09-27 Lifecycle Hook 持久化与运行时状态续接

- FileSystem 暂存从 Service Worker 内存迁移到 IndexedDB：grant、stage 元数据和每个 256 KiB 分块分别落库。重建 broker 后会按 sender 的 tab/frame/Document、origin、Hook revision 与 TTL 复核 grant，再恢复未完成 stage；相同序号、相同字节的重试幂等，不同内容或缺序号 fail-closed。完成阶段仍逐块复读并校验总长度、块数和 SHA-256，只有审批通过后才调用现有 FileSystem 事务发布文件。
- `var_save/load/clear` 与 `runtime.state` 统一使用 conversation 键控 IndexedDB，共享状态 key space；跨 Run 读取与上游按对话隔离语义一致。保留 7 天 TTL、256 Ki 字符单值上限、1 Mi 字符会话预算和最旧项淘汰，单项/全量读取和清理返回上游结果合同。删除会话会原子清理状态。
- `var_save` 名称校验同步上游：去除首尾空格，要求 ASCII 字母/下划线开头且后续仅含字母、数字或下划线；`runtime.state` 保持独立名称语义，二者仍可共享超过 256 字符的状态 key。
- Portable Backup 当前为 schema v5，只导出统一会话状态并持久化用量校准；v4 导入时升级 schema，v2/v3 的 Run 变量按 Run→Conversation 关系迁移，旧 Lifecycle Hook 状态按更新时间合并。原有加密封套保持不变，恢复旧备份后仍可由 `var_*` 与 `runtime.state` 共同读取。
- `runtime.gm.storage.watch/unwatch` 和 GM value-change listener 别名已经开放，通过有界间隔 snapshot polling 报告变化和写入来源。它可能合并轮询间隔内的多次写入，仍需与 Tampermonkey listener 逐案比较。
- 定向回归覆盖 runtime、MAIN-world、backup、workflow、跨 Run 变量、名称合同、旧 v2/v3 备份迁移与 Dexie v23→v24 实库迁移；最终测试数字见 [`qa.md`](qa.md)。模拟新 broker 不等于实测 Chrome Service Worker 被终止后的唤醒时序。
- 本段记录当时 GM_getResourceText(html2canvasPro) 尚未实现；后续已随扩展打包 html2canvas-pro@2.3.9、校验 SHA-256 并在 Lifecycle Hook 中提供，见本文件 Client 0.64.9 与 0.66.1 记录。
- 本轮保持扩展 `0.63.9`，未修改上游。source ledger 尚有 37 个 Client `unreviewed` 区域；真实 Chrome worker、Google OAuth/Drive、生产 Server、OOPIF/设备与 62 项逐案双运行时差分继续作为交付验收边界。

## 2026-09-27 Lifecycle Hook FileSystem 分块写入

- Hook 的内部 FileSystem 写入现在把稳定 `operationId` 传入本地操作记录，二进制幂等指纹使用字节长度和 SHA-256；公开 Agent `file_system` schema 不暴露内部 Base64 正文和 `operationId`。
- `runtime.files.save` / `writeStream` 接受 Response、Blob、ReadableStream、AsyncIterable 和字节输入。正文按最多 256 KiB 分块，通过绑定 tab/frame/Document 的 broker RPC 传输，单文件限制 30 MiB；接收端校验块序号、Base64、长度和最终 SHA-256，并支持 HTTP 状态、JSON/JSONL 校验。
- 修复 MAIN-world 代码生成中的 MIME 正则转义错误；JSON/JSONL MIME 检查同时拒绝 XML 与 JavaScript 类型，防止生成脚本语法错误及错误内容类型通过校验。
- 用户审批只展示路径、字节数和正文 SHA-256；摘要不含正文。批准后由现有 FileSystem 写入事务创建版本和分块，完整提交后才对工作区可见；失败、取消、撤权和 Hook 结束时清理暂存。普通工具参数仍限制 16 KiB。
- 当时限制：分块暂存在 Service Worker 内存且 Worker 终止后不能恢复；已由上方 2026-09-27 持久化续接改为 IndexedDB 分块与 broker 重建恢复。
- Hook `GM_xmlhttpRequest.abort()` 现在按请求 ID 中止对应扩展后台请求，不会误取消同 Hook 的其他请求。
- Annotation V3 分组详情卡、失败记录逐条重试和同组顺序重试均已在 `annotation-renderer.ts` 实现；`annotation-v3.test.ts` 覆盖详情卡、成功写回及失败状态保留。
- 本轮实际验证数据记入 [`qa.md`](qa.md)；不沿用之前未复验的完整 Chromium E2E 数字。
- 沿用 Client `0.63.9`，本轮未改上游或提升扩展版本。真实 Google OAuth/Drive、生产 Server、目标浏览器 OOPIF/worker/设备行为和 62 项逐案双运行时差分仍需外部验收；source ledger 还有 39 个 Client `unreviewed` 区域。

## 2026-09-27 Lifecycle Hook 内置工具调用审批闭环

- 对齐上游 `runtime.tools/callTool` 的直接工具运行时入口，同时利用 Chrome 扩展能力加入更细授权：工具默认关闭，用户为每个隔离 Hook 配置 allowlist，调用时再按具体工具和完整参数单次确认；不继承 Agent 自主执行授权。
- 审批通过 content script 预建立的 Chrome Port 按 tab/frame/Document 绑定。页面 UI 使用闭合 Shadow Root 隔离完整参数，初始焦点为拒绝，并只接受 `isTrusted` 的鼠标/键盘决定；超时、撤权、导航、断连、重复 Port 和超额请求均 fail-closed。决定后再次检查增强控制权限、Hook revision、作用域与工具 allowlist，再经现有 guarded ToolDispatcher 执行，并签发 10 秒、单工具、单次 grant。
- 本段记录当时 GM_getResourceText(html2canvasPro) 尚未实现；后续已随扩展打包 html2canvas-pro@2.3.9、校验 SHA-256 并在 Lifecycle Hook 中提供，见本文件 Client 0.64.9 与 0.66.1 记录。
- Chromium 用例覆盖拒绝、可信输入批准、实际读取页面正文、一次性审批与 `denied/approved/succeeded` 审计；用例等待导航 commit 后执行审批交互。首次整套运行还发现 Worker 显式停止和活跃页面 Port 的 fixture 竞态；fixture 现在在停止前暂离页面、唤醒 Worker 后恢复，完整 Playwright 75/75 通过。
- 最新验证：Hook 定向测试 33/33，Extension 全量 Vitest 174 文件/1,453 项，Extension TypeScript 与 WXT production build 通过。根 `pnpm test` 身份签名验证需联网且本轮不可用，Contracts 54/54 已单独通过；其余 workspace 测试未重跑。
- 该能力与其余 Hook 同属上游 `0.63.9` 对齐快照，不提升扩展版本。source ledger 的 `lifecycle-hooks` 上游区仍是 `unreviewed`，真实浏览器长期运行和逐项双运行时差分没有因此完成。

## 2026-09-27 Client `0.63.9` 设置对齐与交付复验

- Client `0.63.9` / Server `0.21.0` 基线、upstream Oracle、surface index 与源码账本保持同步；本轮不修改 dirty sibling 上游。扩展版本不因样式/fixture 修正重复递增。
- 设置页窄屏现恢复上游 12px 分区间距、Provider 标签与控件 6px 间距、提示文字 4px 间距。修复前两个 mobile Oracle 的 Provider 区纵向偏移；修复后 desktop-dark/mobile-light/mobile-dark 均通过。更新唯一受影响的窄侧栏 Provider 截图，不更新上游视觉 Oracle。
- E2E harness 在 Chrome MV3 Worker 刚重启且 message listener 尚未注册时，对只读 `run.list` RPC 的 transient no-receiver 错误短暂轮询，避免把 Worker 启动竞态误报成扩展功能失败；增强控制与 Lifecycle Hook 组合用例重复两轮 8/8。
- 后台标签任务持久化清理沿用本轮 dirty 实现：30 分钟准备态与 7 天运行态期限由 durable Chrome alarm 触发；超期时中止子 Run、关闭任务页、向源会话投递失败状态，终态记录到保留期后清理；崩溃中断的结果投递可重试。定向回归包含 stall、超期、关闭、投递重试和 sweep 错误隔离。
- Hook 安全边界复核发现文档过期：生产 `USER_SCRIPT` runtime 已支持文档/Hook revision 绑定的一次性 broker，提供 Hook 私有 storage、Chrome 通知和限制到 `connectOrigins` 的 gmFetch；每次执行结束或撤权会撤销能力。**当时**仍未开放 `runtime.tools/callTool` 与文件/Agent 工具；工具调用审批现已按上方新记录实现。
- 最终验证数据见 [`qa.md`](qa.md)：Extension Vitest 170 文件/1,438 项，Contracts 54、Agent Core 83、Companion 26、Server 222、scripts 35 全部通过；完整 Playwright 74/74；各包 TypeScript、WXT/Server/Companion build、upstream audit、surface index、source ledger progress、Server parity、Biome 和 `git diff --check` 通过。
- 本机确定性 fixture 未覆盖真实 Google OAuth/Drive 账号或生产 Server；41 个 Client source-ledger 区域仍未逐项审阅，OOPIF/worker/设备行为及 62 项逐案双运行时差分尚未完成。

## 2026-09-26 Client `console_logs` 持续捕获与读取屏障

- 将页面日志捕获移到 `document_start` MAIN world，保留页面原有 console 调用；隔离世界以可重试 ready/ack 握手确认安装，并用当前 Chrome Document ID 绑定后台记录路由。
- 页面与扩展侧队列均限 500 条，批量转发并过滤 Web Assist 自身诊断。读取 `console_logs` 前执行 MAIN queue → isolated queue → background store flush 屏障；清空同时清 CDP 历史和页面待发队列，并等清空确认，避免紧邻清空的新日志丢失。
- CDP 继续补充 JavaScript runtime exception 与可附加子 target 的日志；顶层已由 MAIN hook 捕获的 console API 事件会抑制重复。公开等级按上游合同使用 `log/info/warn/error/debug`，映射 CDP `warning/verbose`。
- 验证：7 个定向 Vitest 文件 105/105、扩展全量 168 个文件 1409/1409、Extension TypeScript、改动文件 Biome、WXT production build 通过；完整 CDP Chromium 文件 capture/read/clear/read 与截图/空闲 detach 2/2。
- 双运行时面仍未完成：当前 E2E 是本机确定性顶层页面 fixture；OOPIF/worker、真实站点和 62 项逐案差分未覆盖。构建保留既有 500 kB chunk warning。

## 2026-09-25 Client `console_logs` 文档隔离与清空回执

- 页面日志由 Chrome DevTools Protocol `Console.messageAdded` 收集，不覆盖页面 `console` 函数；记录按 Tab 分区，最多保留 500 条，截断超长内容并忽略 Web Assist 自身诊断日志，同时保留 CDP 提供的源码 URL、行和列。
- 顶层 `webNavigation.onCommitted` 清除旧文档日志，关闭 Tab 时释放对应缓存；同文档 SPA 导航继续保留日志。`console_logs(clear:true)` 返回明确的 `{"ok":true,"cleared":true}`。
- 定向回归：CDP controller、导航事件生命周期与 Browser Runtime Tools 共 65/65。CDP debugger 按需 lease 并在空闲后 detach；未证明未附加期间的连续采集，也未完成真实 OOPIF/worker 日志差分。

## 2026-09-25 Apps Runtime Drive transport 对齐

- 复核 Client `0.63.7` 的完整 Apps Runtime 源码区，确认 Drive catalog 有 13 个 operation。上游专项行为测试为 `tampermonkey.web-assist.apps-drive.test.mjs` 22 项，加上 `tampermonkey.web-assist.tool-runtime.test.mjs` 中 Apps 专项 4 项，共 26 项测试用例；“25 个 fixture”不是准确计数。
- 扩展 Drive 请求现显式 `credentials: omit`、`redirect: error`，只对 GET 做最多两次短暂失败重试并遵守 `Retry-After`、60 秒预算、取消和 30 秒单请求超时；写请求不自动重放。
- Google 错误码按 401/403 quota/404/409/408/429/5xx 分类；流式下载在读取过程中执行 10 MiB 上限，即使响应没有 `Content-Length` 也会及时取消。Drive 导出与下载继续通过 Chrome Downloads 交付。
- Apps ledger region 现标记为 `mapped`，绑定 connections、journal、registry、connector、tool adapter、RPC 和 background 路径及对应测试。此状态表示源码/路径和本地证据已审阅，不表示 26 项双运行时等价。
- Apps 六个定向测试文件 36/36、Extension TypeScript 检查通过。真实 Google OAuth/Drive、跨标签竞争、生产 Server 和逐项双运行时响应差分仍待验收。

## 2026-09-25 生命周期 Hook 的文档注册屏障

- 内容脚本为每个 Chrome Document 先完成 background 注册，再开放页面自动化和 Lifecycle Hook 的加载、保存、MAIN-world 执行与取消 RPC；BFCache `pageshow` 会更新注册 Promise，使恢复页请求等待新绑定。注册失败会继续拒绝后续 document-bound RPC，不会伪装成功或自动重复提交并递增 navigation epoch。
- 页面自动化与 Lifecycle Hook 启动独立结算，任一配置存储或 manager 初始化失败时会单独记录错误，不阻断另一能力启动。修复了页面导航中 Hook RPC 先于 document registry 建立而偶发拒绝的竞态。
- 保持扩展专属能力隔离：页面 MAIN-world Hook 仍不能直接访问 `chrome.storage`、桌面通知、后台跨域网络或工具调用；需要可靠的按文档 broker 与逐项审批后再扩展能力。
- 本地验证：runtime + Lifecycle Hook 定向 Vitest 本轮更新后 23/23；Extension 全量 Vitest 165 文件、1,387/1,387；`wxt prepare` 与 Extension TypeScript 检查通过；Chromium `document_start` 精确 origin 异步执行、首次导航和刷新 E2E 1/1。默认沙箱阻止 loopback `listen`，使用本机隔离 fixture 的提升执行后通过。WXT production build 成功，保留既有 500 kB chunk warning。首轮全量 Vitest 在同时运行 WXT/审计时有 1 条 SettingsView 计时用例失败；单测连续 8 次、整个 SettingsView 文件 45/45、双 worker 全量及默认全量复跑均通过，未发现产品代码回归。
- 账本边界修正：`lifecycle-hooks` 仅覆盖上游 58,849–59,685 行（837 行）；`apps-runtime` 59,686–63,618 行（3,933 行）保持 `unreviewed`。source ledger 当前 92 区域、Client 12 `mapped`/42 `unreviewed`。映射和本地测试不等价于 100% 双运行时或生产验收。

## 2026-09-25 Client 0.63.7 Annotation V3 选区与编辑安全

- 同步上游 Client `0.63.7`。Client SHA-256 为 `906984a71bcfa01660d0a590c05e5977a4e888c20f070fefbc40894838df08e1`（63,860 行）；62 个工具合同摘要未变；62 个行为测试文件清单 SHA-256 为 `769181eae1619e4d15bee79309f23d33acef1963fe987a152db3d7c00ba1796f`。Server 保持 `0.21.0`。
- 扩展 selection toolbar/快捷键现在直接读写 Annotation V3：精确匹配时复用既有记录；同色重复高亮不写入、不增加 revision；颜色改变时带当前 revision 更新；部分重叠或多条匹配不会误合并。
- 编辑既有批注会冻结 Range、选区和版本，列表读取失败/跳页时不对新页面执行旧请求；保存冲突时保留文本草稿。SPA URL 变化会清理编辑弹窗、候选项、旧选区和标记。
- 注释编辑器对内容或颜色变更的取消/Escape 提供二次确认；保存期间禁止重复提交、修改和关闭。V3 卡片已有分组详情、候选切换、移除注释确认、交互锁、批量重试和 revision 冲突后草稿恢复。
- 当时 Annotation 复核后账本仍有 42 个 `unreviewed`；本次 Apps Runtime 对齐后 source ledger 为 92 个区域、Client 13 个 `mapped` 和 41 个 `unreviewed`。批注、选区工具栏、锚点入口、翻译阅读辅助、鼠标活动采集及 Apps Runtime 已绑定实现与本地测试；`mapped` 只记录源码/路径及本地证据，不代表行为等价。
- 本地交付复验：扩展全量 Vitest 1385/1385、完整 Chromium E2E 70/70（研究子套件 9/9）、Contracts 54/54、Agent Core 82/82、Companion 26/26、Server 222/222；各包 TypeScript 检查、Extension/Server/Companion 构建、upstream/ledger/Server 审计和脚本测试 35/35 通过；Biome 退出码 0（17 条既有 CSS warning）。新增 E2E 覆盖 Inline 未发送问题草稿随持久锚点跨整页刷新恢复。详见 [qa.md](qa.md)。
- 上游 sibling 的 userscript 与测试仍有未提交修改；本项目只读冻结该工作树，不修改、不清理。真实 Chromium UI、OAuth/Drive、生产 Server 和完整逐项双运行时差分仍需外部验收。

## 2026-09-25 Client 0.63.6 基线同步

- 上游 Client 仅将 metadata `@version` 与运行时 `SCRIPT_VERSION` 从 `0.63.5` 升至 `0.63.6`；62 个工具合同、62 个行为测试清单与 Server `0.21.0` 摘要未变化。
- 扩展 package version、运行时版本和 upstream oracle 固定版本同步至 `0.63.6`。这次版本同步不改变功能实现，也不把此前对 `0.63.5` 的运行结果伪称为 0.63.6 行为差分。
- 上游工作树另有一项 AGENTS.md 用户修改；本项目只读保留，未改动上游。

## 2026-09-25 上游页面工具桥调用与上下文语义

- `webAssistBridge.registerTools` 的函数和字符串实现统一按上游签名 `(args, registrationContext, invocationContext)` 接收参数；调用上下文包含可取消的 `signal`、`toolName` 与 `invocationId`。
- 调用上下文在目标页面 realm 中创建，`signal` 使用目标页面自己的 `AbortController`；扩展取消会跨 realm 中止该 signal，避免把扩展 realm 的 `AbortSignal` 交给页面 `fetch`/工具代码。
- 字符串实现的 `runtime` 补齐页面 helper：`$`、`$$`、`click`、`text`、`input`、`json`、`gmFetch`，并提供 `fetch.page` 与 `fetch.gm` 兼容入口。`gmFetch` 只按注册时经 capability schema 校验的 `connectOrigins` 放行，仍调用页面 `fetch`、服从页面 CORS，不授予扩展后台网络权限。
- 注册上下文和每次调用 arguments 都做 JSON 序列化校验并克隆到页面 realm；函数实现复用注册时克隆的 context，字符串实现每次调用复制 context，循环引用等非 JSON 数据会拒绝注册或调用。
- 字符串实现的 idle instance 会跨串行调用复用以保留闭包状态，并发调用分配独立实例；每个实例在调用结束后解绑取消信号。`runtime` 变量仍来自目标页面 realm，不获得扩展后台权限。
- 字符串实现注册阶段只编译 factory，不执行页面提供的函数体；首次实际调用时才创建闭包实例，列表读取不会触发 factory 副作用。
- 本地 `page-tool-bridge.test.ts` 覆盖字符串/函数两种签名、注册上下文、调用元数据、页面 realm 类型、取消信号和 helper 行为。`runtime:"privileged"` 与 `persist:true` 不会经不可信页面事件直接获得扩展权限或写入持久配置；持久化请求整体 fail-closed，不会留下临时工具。需要持久/特权工具时使用扩展设置内经过审批的自定义工具。

## 2026-09-25 标注详情与页面恢复

- Annotation V3 详情卡通过项目已有 `react-markdown` 渲染标题、段落、列表、引用、代码、强调和安全链接；原始 HTML 不被解释为 DOM，危险链接只显示文本。
- 标注恢复与上游一致，在初次恢复后约 2 秒和 6 秒补扫一次，以覆盖正文延迟加载以及同 URL 动态替换；SPA 导航和文档释放时清理待执行计时器。
- 对应回归位于 `annotation-v3.test.ts` 与 `content/runtime.test.ts`；真实 Chromium 宿主 CSS、懒加载页面和视觉差分仍按 QA 边界验收。

## 2026-09-25 Source Map 原始源码与行列映射

- `page.source.capture` 在现有预算内解析 Source Map v3 的 `sourcesContent`、`sourceRoot`、内嵌 indexed sections 和同源外部 indexed sections；缺失的源码优先从当前 CDP target 已加载资源读取，必要时再用不带凭据、不跟随重定向的同源请求补取。
- Source Map `mappings` 现支持 generated line/column 到原始 URL、line/column 的定位。源码搜索结果附带原始位置，打开命中时直接进入已采集的原始文件和对应行；读取失败仍记录不可用状态，不向跨源页面发送认证信息。
- Source Map JSON 脱敏按结构解析后处理字段与 `sourcesContent`，再重新序列化，避免通用源码替换破坏 JSON 字符串和原始位置索引；无法解析的 map 仍按普通文本脱敏并保留其不可映射状态。
- CDP target 会话快照保留订阅建立前已附加的 frame/worker target；源码采集递归配置子 target，并按 target/session 收集脚本、样式和响应。嵌套 target 失败会保留明确的不可用资源。
- 本地覆盖包含 inline/外部/嵌套 indexed map、VLQ line/column、同源缺失源码、CDP 已加载源码及嵌套 target。完整 Chromium page-source E2E 见 [qa.md](qa.md)。跨域原始源码仅在当前页面/CDP 可读时取得，通用 CDN/CORS 禁止的源码会明确不可用；不承诺恢复无法读取的闭包状态或运行时代码。

## 2026-09-24 Client 0.63.5 `open_tab` 终态自动关闭

- 同步上游移除 `close_on_done` 公开合同；后台任务成功、失败或取消进入终态后统一关闭标签页，`wait` 超时只返回 pending，任务继续运行。
- 扩展工具 schema 与后台 dispatch 输入均不再接受关闭开关，新任务固定启用终态关闭。旧 IndexedDB envelope 字段保留读取兼容，但历史 `false` 不再阻止终态关闭；用户手动关闭仍单独记录为 `closed`。
- 上游 Client `0.63.5` 稳定 SHA-256：`a910e536d7e217a60260b8c443e895b88f9e5034ff715fbcb2a3ffd354d88d7a`；行为测试清单 SHA-256：`a111f0f6df38b1729adc557ff2945f84a0aa7ff43706176a7532ca4f9cf55b41`。
- 本地验证结果见 [qa.md](qa.md)；真实 Chrome 多标签行为仍以实际 E2E 结果为准。

## 2026-09-24 Client 0.63.4 Composer、移动键盘布局与磁力搜索修复

- 上游 Client 已更新到 `0.63.4`，扩展包版本、运行时版本、Oracle、surface index 和 source ledger 均同步；当前 Client 为 63,280 行、SHA-256 `7786462710c67f073acb80e27a030a54199406280d86ae26472ee7d381e1c35a`。
- 主 Composer 与 Inline Composer 共用 `resizeComposerTextarea`：根据 computed font size、line-height、padding 和边框动态计算四行最大高度；内容较长时显示内部滚动。
- Inline Composer 将附件、深度调研开关与发送按钮放进同一发送操作组；窄屏下切换为输入框在上、操作组在下，并维持至少 44px 触控目标。
- Inline 在布局可见后测量输入高度，使用 ResizeObserver 在可用宽度变化时重排；主 Composer 继续在输入内容及尺寸变化后重测。
- 移动端 Page Agent 监听 visualViewport 的 resize/scroll，软键盘覆盖布局视口时抬升面板并缩到可视区高度；键盘收起时移除内联尺寸，恢复响应式底栏。
- 搜索磁力链接时按上游 u3c3 的固定列提取标题/大小/日期；wuji 详情页失败现在只标记该候选并保留同站其他候选。
- `get_mouse_activity` 保留 10,000 条有界轨迹采样，再按语义元素合并最近窗口；轨迹排除页面 Shadow UI 和输入/可编辑内容值，卸载时清空内存并移除监听。
- 组件/页面回归、扩展全量测试、类型检查、生产构建、完整 Playwright E2E 与静态审计通过；真实手机软键盘、真实索引响应、上游版本和逐项双运行时差分仍需持续复核。Server 38 个模块已完成可重复源码 AST 比对；全账本剩 48 个 `unreviewed` 区域。

## 2026-09-24 Server 0.21.0 源码语义核验

- 新增 `scripts/audit-upstream-server-parity.mjs`，按 source ledger 冻结的 Server 路径、行数与 SHA-256 检查上游未漂移，再用仓库固定 TypeScript 编译器分别转译上游与扩展 Server，比较 JavaScript AST。排版、括号和已审阅的 `ChildProcess` 类型别名不影响运行时对比；意外差异会 fail-closed。
- 38 个 Server 模块中，36 个运行时 AST 相同并记为 `source-verified`；鉴权增加未配置凭据时仅允许 loopback、版本读取兼容源码/构建/测试目录两项已分别审阅，记为 `native-upgrade-verified`。
- `audit:server-parity` 只读运行；`audit:server-parity:write` 先通过全部源码审计，再更新 38 个 Server ledger 区域。Server TypeScript typecheck/build 通过；鉴权与 OpenAPI/health 定向测试 `6/6`。这项源码核验不替代真实 Server 部署或扩展到 Server 的跨进程测试。

## 2026-09-24 Client 0.63.3 Annotation V3 与深度研究队列对齐

- Annotation V3 renderer 已加入按 group 打开的详情卡、同组失败翻译/解释逐条重试、文本范围重定位与卸载清理；研究锚点卡继续使用独立的单条重试路径。
- 深度研究由 `/research` 和 Composer 单次开关显式启用。模式保存在 Run 和 QueuedInstruction 中，跨入队、编辑、自动消费、显式执行、恢复和重新生成传递；队列 UI 展示模式标记并提供编辑开关，用户消息不保留命令前缀。
- 当时 Client `0.63.3` 基线已同步到包版本、运行时版本、Oracle、surface index 和 source ledger。该历史快照有 80 个区域待逐项绑定行为证据；后续 `0.63.4` 审计已将当前未审阅区域收敛到 48 个 Client 区域。
- 本地单测、类型检查、生产构建和静态审计只证明当前 checkout 的实现，不替代真实 Chromium、OAuth/Drive、生产 Server 和完整双运行时差分。

## 2026-09-24 Client 0.62.4 阅读辅助任务与锚点层复审

- 上游 Client 已更新到 `0.62.4`，当前稳定快照 SHA-256 为 `1e675ed743cfac24509dc6bf3ee1cdd4ca11230533616fd44c4a05b1011ccb99`（62,201 行）；扩展版本、静态审计基线、surface index 和 source ledger 已同步。
- 上游阅读辅助解释现在按选区 key 去重，使用 `AbortController` 可取消，先写入 pending reading-aid，再将生成结果或失败信息回写同一批记录；失败可通过标记上的重试入口重新执行。扩展已对齐翻译与解释路径，解释和翻译均优先使用专用 `translationModel`，并保留关闭卡片后继续执行的 pending 记录。
- 上游新增独立 Light DOM 锚点图标层，图标不依赖 Shadow UI，按可见文本 Range 重排并处理多锚点避让；扩展已使用独立 portal 层、滚动/缩放重排和解释/翻译/Inline 语义图标，并加入组件回归测试。
- 上游统一选区操作标记使用单层、多任务注册表和 `requestAnimationFrame` 重排；本轮扩展已同步这一实现并额外监听 visualViewport 变化。
- 当时发现上游 V3 标注卡会展示分组记录，而扩展 renderer 缺少交互详情卡和分组重试入口；此差异已在后续 `0.63.3` 对齐中关闭。当前实现包括分组详情、失败项逐条重试及同组顺序重试，验收证据见本文件 `2026-09-24 Client 0.63.3` 记录和 [`qa.md`](qa.md)。研究锚点卡片保留独立的单条重试路径。
- Drive OAuth polling 新增可中止授权标签页句柄；扩展已有 broker 级 `AbortSignal` 和取消清理，但真实 Chrome 标签页创建/关闭与跨进程 Server 仍需验收。

### 原生选区操作标记共享层优化

- 扩展把并行高亮、批注、翻译、解释、Inline 对话和朗读标记合并到每个 document 一个 Light DOM 图层和 registry；滚动容器使用单个捕获监听，窗口及 visualViewport 变化通过一帧一次的 `requestAnimationFrame` 重排。
- 最后一个任务结束时统一取消待执行帧、释放监听并移除图层；单个任务结束不会影响其他任务。
- 定向 Vitest `selection-operation-marker.test.ts` 为 3/3；扩展全量 Vitest 为 160 个文件、`1313/1313`；扩展 TypeScript 检查和 WXT production build 通过。该检查不替代真实 Chromium 中宿主页面样式和滚动几何验收。

## 2026-09-24 Client 0.62.3 阅读辅助与选区操作对齐

- 上游 Client 已更新到 `0.62.3`，当前稳定快照 SHA-256 为 `e919dc86745822e28a6f75ceb7887058cd2fc424f7574132ab5c0fd1a1c9f4f6`（62,116 行）；扩展版本、静态审计基线、surface index 和 source ledger 已同步。
- 翻译/阅读辅助现在先创建 pending 锚点；关闭卡片不会取消模型请求，成功或失败会回写原记录，页面刷新后仍能看到状态。
- 新增 Light DOM 选区操作层，覆盖翻译、高亮、批注、Inline 对话和朗读；标记不接收事件，随滚动和窗口变化重排，并在完成、失败或取消时清除。
- 翻译卡片根据文本 Range 在滚动、缩放和 visualViewport 变化后重新定位，避免脱离原文。
- UI 错误消息支持从 `Error`、RPC 对象、`error/detail/reason` 字段提取安全可读文本。

## 2026-09-24 Client 0.62.2 Toast 视觉同步与 OAuth 取消保护

- 上游 Client 已漂移到 `0.62.2`，稳定 SHA-256 为 `45327ebb48a3eb9e34575887cd2ba28f7c6770dc53bf9196abbfe660c3b71423`（61,712 行）；工具合同、行为测试清单和 Server `0.21.0` 合同未变化。
- 扩展 Page Toast 同步上游变化：移除按成功/错误/警告类型显示的左侧彩色边框，保留图标颜色、可访问性、自动关闭/悬停暂停和操作按钮。
- Apps Runtime 保留 0.62.1 的可取消授权与提交阶段保护：`start/poll`、退避等待接收 `AbortSignal`；取消清除 pending attempt、关闭授权标签页；提交开始后拒绝取消。
- 本轮真实 Chromium 首轮 69 项通过 67 项；复采重新打包的 0.62.2 扩展后，之前唯一的 tool-runtime Service Worker 重载用例通过，属于一次性 context 生命周期抖动。上游 dirty 测试仍有 1 项固定断言旧版本 0.62.1，已单独记录。

- 上一条 0.62.1 记录保留 Apps OAuth 取消实现的历史变更；当前版本和静态基线以本节 0.62.2 记录为准。
- Apps Runtime 对齐托管 Google Drive OAuth 的可取消流程：`start/poll`、退避等待接收 `AbortSignal`；取消清除 session pending attempt、关闭授权标签页并返回 `authorization_cancelled`；并发授权明确拒绝。
- 取消入口仅在授权进行中显示。Server broker 返回 completed 后，连接进入 `finalizing` 提交阶段，此时取消返回 `false`，UI 提示已进入提交阶段，避免身份查询或连接写入被误中断。
- 修复 `abortableDelay` 的 abort 注册竞态，并新增连接层和设置层回归测试，覆盖 broker 可用性等待、标签页关闭失败、非取消错误传播和真实 pending profile 保存。Apps 定向测试 17/17 通过。
- 本轮验证通过扩展全量 Vitest 158 个文件、1306/1306，Contracts 52/52，Agent Core 82/82，Companion 26/26，Server 222/222，脚本测试 31/31，扩展 TypeScript、WXT build、Biome、upstream audit、surface index check、source-ledger progress audit 和 `git diff --check`。真实 Google OAuth/Drive、生产部署和完整双运行时差分仍需外部验收。
- 本轮增量后的最终验证为扩展全量 Vitest 160 个文件、1311/1311；Server 受控 loopback 集成测试 222/222；新增解释卡片、解释锚点、Clip Library 解释筛选和 Light DOM 图标测试均通过。真实 Google OAuth/Drive、生产部署和完整双运行时差分仍需外部验收。

## 2026-09-23 Server 交付合同硬化

本轮确认 `apps/server/src` 已与上游 Server 0.21.0 逐文件对齐；补齐部署和可复现性合同：独立鉴权文件安装、动态 Server 子目录和 Node 路径渲染、无鉴权远程监听保护、source ledger evidence path 存在性校验，以及仓库内冻结的 FileSystem 兼容夹具。部署 fixture 从 11 项扩展为 13 项，新增自定义子目录、鉴权安装和缺失凭据 fail-closed 场景。真实 VPS/systemd、OAuth/Drive 和 Chrome 跨进程互操作仍需外部验收。

上一记录的 Client 0.62.0 说明保留作历史记录；当前基线以本文件开头的 Client 0.62.1 增量为准。当前快照已稳定读取；真实 OAuth/Drive、生产互操作和双运行时差分仍是独立验收项。

### 会话自动命名可靠性对齐

- 会话增加 `titleSource`（`default`、`auto`、`manual`、`system`）语义。自动命名只处理来源为 `default` 的会话，手工重命名、分支和后台任务不会被后续首轮命名覆盖。
- 标题请求使用 30 秒请求超时、90 秒旁路重试预算和一次瞬时错误重试；失败会记录脱敏诊断，不阻塞主 Agent。
- Provider 返回空正文、只返回 reasoning 或请求失败时，从首条用户消息生成最多 15 字的本地标题，去除 Markdown 链接、代码块、URL、常见祈使前缀和标点；标题仍以 `auto` 来源持久化。
- 新增工作流回归覆盖成功命名、失败本地兜底、手工重命名保护和 `titleSource` 持久化；真实 Provider 网络和双运行时标题差分仍需外部验收。

### 2026-09-23 Client 0.61.1 对齐增量（历史记录）

- 同步上游 Client `0.61.1`，冻结 SHA-256 `85643fe7b716f0e42c1558502a7f3fa5e4e6a433b8c7dc9ae8fead3974f023aa`，并同步扩展版本、AnySearch client header、Chromium Oracle 和审计基线。
- 文件工作区提供列表、分页、信息、文本预览、下载、删除和清空；下载优先走 `chrome.downloads`，避免大文件通过 runtime 消息传输。
- 文件工作区删除与清空使用 Shadow DOM 内受控 alert dialog；清空会检查恢复锁和当前会话运行状态。

- **Auto Steering 自定义规则**：全局设置、会话临时规则、`/auto-steering-prompt` 查询/设置/清除、配置导入导出和 Judge system prompt 已实现；规则上限 4000 字符，仍服从内置安全边界和 reason code。
- **FileSystem 会话徽标**：会话列表显示去重后的工作区文件数量；未加载正文在后台懒加载，缓存绑定会话 revision，读取失败按 revision 抑制重复请求，不把正文放入列表状态。
- **`open_tab` 临时 transcript**：后台标签页子任务使用独立临时会话，可在 Worker 重启后恢复；不会进入用户会话历史、通知徽标、会话搜索、Archive/PortableBackup 或会话数量限制，终态回传后清理。
- **Chrome 原生增强边界**：上述临时 transcript 仍保留在受信任扩展后台 IndexedDB 中，直到任务交付完成；这保证恢复和幂等，不把临时任务误当作用户历史。

## 2026-09-23 Client 0.62.0 对齐增量

- 上游 Client 已同步到 `0.62.0`；当前稳定 Client SHA-256 为 `d502b8519a2eb5963c163a0971cdd92bb851183b0a7cc0a7741d085070453523`，工具合同 SHA-256 为 `a997dc10a8bac9e91bd34d392774ec47440cc39ced6cdd32941d6cc60c1afd2f`，行为测试清单为 62 个、SHA-256 `0e4b96d166de22016ab403bcfbe9a3c844db9bdee61140a5351951e0ed25716a`。扩展版本、Oracle、surface index、source ledger 和 AnySearch header 已同步。
- `webAssistBridge.registerTools` 兼容桥已接入；字符串实现使用目标页面 realm 的 `Function` 编译，确保 `document`/`window` 指向真实页面。
- 页面桥接对 `runtime:"privileged"` 和 `persist:true` fail-closed，避免把页面权限误报为特权权限或静默丢失持久化；扩展设置中的受审批自定义工具仍是特权/持久化入口。
- 静态 audit、surface index check、source-ledger progress audit 通过；真实 Chromium、Google OAuth/Drive、生产互操作、完整视觉差分和逐案双运行时差分仍需外部证据。

本项目以 `../web-assist-server/userscript/tampermonkey.web-assist.js` 和
`../web-assist-server/src/` 的当前内容为业务基线。目标不是在扩展中模拟
Tampermonkey，而是保留有效产品能力，并用 Chrome 原生 API 消除油猴环境中的妥协。

> 历史状态（2026-09-21）：当时目标上游为 Client **0.59.1** / Server **0.21.0**，扩展包版本为 **0.59.1**。页面自动化、PageContent、Annotation V3、Model Processing、FileSystem、Archive v5、Apps Runtime、Shadow UI、持久化生命周期 Hook、Agent 操作指针、`manage_agent_config` 和 Provider 预输出重试已有本地实现；该段保留当时的实现记录。当前上游 Client 已漂移至 **0.60.5**，最新状态以本文件开头、[docs/alignment.md](docs/alignment.md) 和 [qa.md](qa.md) 为准；真实 OAuth/Drive、生产 Server 互操作、跨设备恢复、双运行时逐案差分、完整 source map mappings 和真实 Provider 网络验证仍未完成。

## 2026-09-21 Client 0.59.1 FileSystem 与 Archive v5 对齐

上游 Client 从 Agent Storage 迁移到 `file_system`，同时扩展工具合同增加文件引用和模型输出授权。扩展版本、审计工具和浏览器 Oracle 已同步到 Client `0.59.1` / Server `0.21.0`；最近生成的 Client 结构快照为 58,650 行、SHA-256 `36bbfa13077b1eaca2585715e895b5b4312372a72f99882454a8744b8298f333`，工具合同 SHA-256 `2243c8face54aab4a44bac4fcc3f9e3f3d464ec0d61c27a531b1c277f7abe64a`，Server 清单 SHA-256 `3a2abeb732965b51567926b94cd78d7e04a70746afaf8a8fe5dfdfbc2a501da0`，行为测试清单 SHA-256 `3c6fbd429934164dbb678cf60a690865183c8e1a5cb3c434737ad38628e5d346`。这些是上游继续修改前的读取快照，不能替代新的冻结基线。

- **FileSystem workspace**：扩展以会话和站点绑定 IndexedDB workspace，支持 `info/list/stat/read/search/write/delete/clear`、文本/二进制、版本历史、256 KiB 分块、cursor 分页、SHA-256、幂等 operation 和 workspace/origin quota；正文不会自动进入模型上下文。
- **授权引用**：`create_file.fileRef`、`llm_process.output.fileRef` 和 `spawn_sub_agent.allowedFileRefs/fileRefs` 经过同一 workspace/ref 校验。子代理只允许主 Agent 明确授权的 `stat/read`，缺失或越权引用明确返回 `file_scope_denied`。
- **Archive v5**：导出 catalog、历史版本、正文分块和完整 hash；恢复前验证 base64、分块 hash、文件 hash 与 catalog bytes，按 workspace 替换并在失败时恢复旧 FileSystem 快照。Drive/Server archive transfer 携带 catalog 和正文分块引用，并要求 `archive_v5` capability。
- **兼容边界**：旧 `AgentStorageService`、Server/Drive adapter 和 `agentStorage` 归档字段仍用于历史归档读取/迁移，当前工具注册不再公开 `agent_storage`。删除兼容代码需先完成历史归档迁移窗口和双向恢复测试。
- **审计稳定性**：行为测试目录读取现在要求两次完整目录/文件哈希一致；上游 dirty 状态继续增删测试时返回明确 drift，而不是生成半更新基线。surface index 已重生成，最近 source ledger 覆盖 65,285 行、91 区域，其中 76 个仍为 `unreviewed`；上游继续修改时必须重新生成并重新审计。

## 2026-09-20 Client 0.57.5 完全访问、设置持久化与配置同步升级

重新读取唯一上游 `../web-assist-server` 后冻结 Client SHA-256 `380cfb7158b6763adb27bfd658b40adf1ee893f67277514ba8052b73f8ba1bd3`（53,935 行）、工具合同 SHA-256 `aa451c7c5d543776660086bee17563d82d11f15013bbb1125966202d66777b11`、Server `0.20.0` SHA-256 `51cd962860fff0862db6afb9983e5e1b636e98a17dae83728fac139c83ee4c9e`（41 个 `src/**/*.ts` 文件），以及 58 个行为测试清单 SHA-256 `4a913e22020ba53c06a3d96691c371c004ef5c6e4736d0db1e535cb8bc6cf84b`。

- **高级设置持久化**：`showAdvancedSettings` 已进入 Contracts、SettingsStore、Archive v4 和 Settings UI，默认关闭、即时保存、跨 Tab 同步；其他设置保存不会将它回退。
- **原生请求通道收敛**：LLM 请求通道固定为扩展后台 fetch，UI 明确禁用不存在的 GM 兼容选项并保持导入配置归一化。
- **Server/Archive 硬化同步**：同步当前 0.20.0 快照摘要严格校验、跨 Tab lease 和延迟会话写入保护，并更新 Oracle、surface index 和 source ledger。
- **生命周期脚本设置闭环**：Extensions 设置新增 JS 脚本列表、编辑、启停、删除和保存；background 保存路由统一校验函数表达式、精确 origin、重复 ID、合法 `revision`/时间戳和 256 KiB 总上限。新建脚本从 UI 生成合法 `hook_*` ID 并固定 `revision: 1`，运行时继续通过 `chrome.userScripts.execute({ world: "MAIN" })` 执行。
- **设置下拉兼容**：自绘 `SettingsSelect` 保留原生 select 的 `disabled` 与 `aria-disabled` 双重语义，兼容键盘、自动化和视觉自绘触发器。

- **完全访问权限收紧**：`fullAccessEnabled` 只有在 `source === "user"`、`surface === "agent"` 且运行模式不是 `read_only` 时，才跳过普通高风险工具审批。未提供来源也按不可信处理，避免调用方遗漏字段时默认获得权限。
- **高风险写入仍有确认门槛**：`manage_agent_config set`、页面自动化 create/update/delete/enable/disable、生命周期 Hook 写操作始终需要 exact-call 用户审批；完全访问不改变 Chrome host/debugger/userScripts 权限、Server/VPS 审批或 OAuth/Drive 授权。
- **来源隔离**：主 Agent、runtime continuation、remote continuation 和 Service Worker recovery 分别标记 `user`、`runtime`、`server-remote`、`system`；完全访问配置在 Run 开始时冻结，后续配置写入不能自我升级当前 Run。
- **配置互操作**：`manage_agent_config` 白名单和 Server config export/import 支持 `fullAccessEnabled`，只同步非敏感布尔值；Provider、Server、Drive、AnySearch 凭据仍保留在本地受信任存储。
- **本地验证**：Dispatcher、Agent config、Server config 和搜索定向测试 31/31；扩展全量 Vitest 155 个文件、1275/1275，Contracts 49/49，Agent Core 82/82，Server 49/49（允许 loopback 的执行器），Companion 26/26；`wxt prepare`、TypeScript、WXT build、Biome、upstream audit、surface index check、source ledger progress audit 和 `git diff --check` 通过。真实 Chromium、OAuth/Drive、双运行时差分和完整视觉差分仍需要外部环境证据。

## 2026-09-19 Client 0.57.0 对齐增量（历史，已被 0.57.3 取代）

重新读取唯一上游 `../web-assist-server` 后，当前稳定 Client SHA-256 为 `0c6adc9875ccc392c9d7c1ede8d4605dca23308b304b759ef13520bce02c0d7c`（53,020 行），工具合同 SHA-256 为 `d1e5293fae22c7773996bf22f3c00e5701f343b8abe35f7393c9981b76f81386`，行为测试清单为 58 个文件、SHA-256 `07d019be99d94597db983796635f298bef83b900f2b3e2205355e1e8661222d0`。上游是 dirty 工作树，源码再次变化后必须重新冻结审计指纹。

- **Agent 配置工具**：扩展新增 `manage_agent_config`，支持读取当前生效的全局或站点配置，以及审批后修改模型、Agent 行为、显示密度、操作指针、DOM 能力、默认 Agent Home provider 等非敏感字段。API Key、Server/Drive 凭据、自定义工具源码和权限自提升字段被拒绝；子 Agent 只能读取；写入后沿设置广播刷新页面运行时。
- **操作指针目标高亮**：操作指针新增独立 Light DOM 覆盖层，支持多矩形目标、宿主节点零修改、`pointer-events:none`、reduced-motion、短时淡出和 `hideNow/dispose` 清理；clickAt 和拖拽落点也会高亮真实目标。
- **Archive 恢复补偿**：对齐上游 0.57.0 的恢复事务语义；本地数据库和设置回滚完成后，继续执行 provider/凭据替换错误携带的异步 `rollback()`，任何补偿失败都会保留恢复锁并报告不确定副作用。
- **规则与生命周期归档**：Archive v4 现在同时保存并恢复页面自动化规则和持久化生命周期 Hook；恢复前复用严格 schema 校验，恢复失败会把两类运行时配置一并回滚。页面自动化规则身份包含 `id + origins + paths`，避免同 ID 不同路径互相取消；SPA 导航会递增 navigation id、中止旧 Hook 并拒绝非法生命周期 URL。
- **自动备份触发**：页面自动化、生命周期 Hook 和 Apps/Drive 连接状态写入会触发 Archive 自动备份调度，避免配置变化后归档仍停留在旧状态。
- **审计与版本**：扩展版本、Oracle、upstream surface index 和 source ledger 已同步至 0.57.0；本地静态审计和源账本审计重新通过。上游 Archive v4 的凭据快照、Drive OAuth 状态恢复和回滚合同已纳入对齐记录；扩展当前保持“PortableBackup 不携带凭据、Archive 恢复保留本地凭据”的安全策略，并已补齐 provider 写入失败时的异步 rollback continuation。

## 2026-09-19 Client 0.56.5 增量对齐与上游漂移复核

上游在本轮 QA 期间从 `0.56.4` 漂移到 `0.56.5`。当前 Client SHA-256 为 `29e065f402e6d14518d2327bbb16131e55a4b3d6312098f041f9091d1a25b7e8`，57 个行为测试文件清单 SHA-256 为 `dc43772e5a985da4baefd74b24bd466d1cd690fbeb158ac36034f30a28cff535`；Server 仍为 `0.20.0`，扩展版本、审计基线、surface index 和 source ledger 已同步。

- 上游操作指针现在在页面启动时显示，并以 `wa_agent_operation_pointer_position_v1` 从当前 Tab 的 `sessionStorage` 恢复位置；禁用后重新开启立即恢复。扩展 `operation-pointer.ts` 已加入相同 key、边界钳制、启动默认位置 `(24, 24)`、启动/重新开启恢复和成功移动后的持久化，`ContentPageExecutor` 与 content runtime 已接入。
- 新增扩展回归覆盖位置恢复、重新开启可见性和 sessionStorage 写入；扩展全量 Vitest 当前为 154 个文件、1255/1255 用例通过，TypeScript、WXT build、Biome 和静态 upstream audit 通过。
- 当前稳定上游 userscript 行为套件为 1582 通过、20 失败、1 跳过；20 项均由 jsdom harness 未把 `globalThis.structuredClone` 注入 `dom.window` 导致。这些结果不能作为扩展双运行时全绿证据，也未修改上游工作树。

### Agent Provider 可靠性增强

- `packages/agent-core/src/agent/run-agent.ts` 对明确标记为 `retryable` 的 Provider 错误提供预算内退避重试，并支持主 Agent 配置最多 6 次额外尝试和 10 分钟总预算。
- 首输出和流空闲分别有 AbortSignal 绑定的超时；停止任务会立即取消在途请求和退避等待。
- 只要一次请求已经产生正文、思考或工具调用，就禁止透明重放，避免重复回答和重复执行工具；重试阶段在 Agent 状态中显示下一次尝试和等待时间。
- 回归测试覆盖临时错误、部分输出失败、首输出超时和停止退避四类场景。真实 Provider 网络、Retry-After 语义和双运行时差分仍需在允许网络的环境验收。

### Shadow UI 焦点与设置同步收敛

- 设置页和页面设置弹窗统一通过 `deepActiveElement()` 穿透 open Shadow Root 读取焦点；打开页面设置时保留真实触发按钮，设置编辑期间不会被跨 Tab 设置广播覆盖。
- 普通失焦保存仍按原合同提交；只有焦点转移到另一个设置编辑器时才暂缓外部快照应用，避免 Shadow DOM 焦点修复改变站点范围配置的保存语义。
- 新增 open Shadow Root 下的脏编辑器回归测试；扩展全量本地测试已达到 154 个文件、1256/1256 用例通过。

## 2026-09-19 Client 0.56.4 对齐与 QA 修复（历史，已被 0.56.5 取代）

重新读取上游当前工作树，Client SHA-256 为 `629fd120fae2682bc6ed3810cd71b1088379a5e7cb00e90dbbb00154767fb9f2`，行为测试清单 SHA-256 为 `06ab3247c57923ee9b335865bdcf2a14c40b4e0cfcdbf8781b8b57e03bbacc5a`；Server 仍为 `0.20.0`，清单 SHA-256 为 `66999a8ee824127f7fb43a22d3c89db14c72277b74d0c78e12a3a0aed3ac2ca7`。

- 上游 0.56.2/0.56.3/0.56.4 的 Agent 操作指针已对齐：扩展新增 `agentOperationPointerEnabled` 严格设置字段，默认开启，进入公开设置投影、全量归档和跨 Tab 设置广播；关闭后立即清理当前 Light DOM 指针，开启时点击、输入、按键、选择、悬停、勾选、拖拽和上传均显示不可命中、可观察的操作指针，操作结束保留最后落点，点击反馈单独结束。
- 指针 root 标记为 `data-web-assist-root`，从 DOM snapshot、页面正文、页面编辑观察和坐标命中中排除；所有样式带扩展所有权标记，采用 `pointer-events:none`、reduced-motion 和 `0.82` 可见不透明度，宿主页面无法通过普通选择器改变其交互语义。
- 本地新增 `operation-pointer.test.ts` 以及 SettingsShell 回归，验证默认开启、开关持久化、立即隐藏、重新启用、Light DOM 所有权和动画反馈；扩展类型检查与 55 个定向用例通过。
- QA 期间发现的测试入口问题已记录在 [qa.md](qa.md)：仓库级 `pnpm` 因环境无法验证 pnpm 签名而拒绝执行；正确入口是先在 `apps/extension` 运行 `wxt prepare`，再运行本地 `vitest`/`tsc`；Server 监听测试在受限沙箱会触发 `listen EPERM`，不应改产品代码规避。

## 2026-09-18 Client 0.56.1 对齐推进

重新读取 `../web-assist-server` 当前 dirty 工作树并冻结本轮审计指纹：Client `0.56.1` SHA-256 `735727d96321fc7eed53b56abe81c0bc8e76f748caca4eaf2083a6686e5ef4a8`，Server `0.20.0` 源码清单 SHA-256 `66999a8ee824127f7fb43a22d3c89db14c72277b74d0c78e12a3a0aed3ac2ca7`，57 个行为测试清单 SHA-256 `59cf38766735c0e5fc4a90478e7ff538504640da1865efe227929ebd867d976c`。扩展版本、Oracle、surface index 和 source ledger 已同步。

- 上游新增首进展和流空闲超时的预输出重试：只有在没有正文、思考或工具调用输出时允许一次有限重试，已有输出后禁止不透明重放。扩展原生 Provider 已保留结构化错误和 abort 语义，但尚未实现同等超时计时器与预输出重试，已列为下一项独立实现。
- 此前有真实 Chromium 69 项完整套件全绿记录；本轮 Provider 样式变更后的定向 Settings Oracle 已通过 Provider surface，但在 capabilities surface 暴露出扩展默认隐藏高级能力行与上游默认展示的状态差异。fixture 证据不能替代真实 Google OAuth/Drive 账号或生产 Server 互操作，当前不重新宣称 69/69。

### 2026-09-18 Provider 设置视觉收敛

- Provider 表单空状态改为按需渲染，避免未测试时多出 6px 高度。
- API Key 眼睛按钮与站点覆盖按钮分离；站点按钮改为与 userscript 相同的 32px MapPin 几何和路径，普通字段标签改为上游顶部基线。
- 定向 Settings Vitest 50/50、扩展 TypeScript、Biome 和 build 通过；Provider Oracle 不再是 Settings shared-structure 的首个失败点。
- 全套 Settings Oracle 当前停在 capabilities：扩展默认隐藏高级能力行，上游 fixture 默认显示，需后续统一前置状态或明确产品默认值后再宣称视觉全绿。

## 2026-09-18 Client 0.56.0 / Server 0.20.0 对齐推进

重新读取 `../web-assist-server` 当前 dirty 工作树并冻结本轮审计指纹：Client `0.56.0` SHA-256 `4074a01c7be7c0c7bcd98e56caed1bcf184e452d4a650bc874685439a4760efc`，Server `0.20.0` 源码清单 SHA-256 `66999a8ee824127f7fb43a22d3c89db14c72277b74d0c78e12a3a0aed3ac2ca7`，57 个行为测试清单 SHA-256 `eeeaea659187cb6e9f1cea21a4e8466a6d836916c0e776f6e80b4f02fff5ecb3`。扩展版本、审计基线、surface index、source ledger 和浏览器 Oracle 已同步。

- 页面自动化 manager 现在先解析 lifecycle URL；非法 URL 返回 `invalid_event`，不会推进 `navigationId`，并新增扩展回归测试。
- Drive connector 仅对 GET 的 401 触发强制 token refresh 后单次重试；POST/PUT 不自动重放，避免重复创建或覆盖。Apps Settings 对 `reauth_required` Drive 连接提供“重新授权完整文件管理”入口。
- 设置 E2E 几何检查改为从 `#root.shadowRoot` 查询，避免 Shadow DOM 迁移后用 document 查询得到空结果；布局宽度/高度仍按真实 host 维度断言。
- 上游 0.56.0 的 `system-reminder` agent status 和 user-steer canonical transcript 规则已写入对齐文档；扩展保留结构化不可信 envelope 作为 canonical transcript 表示，provider fixture 同时过滤两种状态消息。

已通过静态 upstream audit、surface index check、source ledger progress check；真实 Chromium E2E、Google OAuth/Drive、Server 互操作、逐案双运行时差分和完整视觉差分仍需继续运行，不能从本地 fixture 通过推导生产级 100% 对齐。

## 2026-09-18 Client 0.55.1 当前工作树增量对齐

重新读取 `../web-assist-server` 的当前工作树后，Client 仍为 `0.55.1`，但源码已更新为 51,886 行，SHA-256 `bbac119a4ffb7b899c983af194a2bc91cde9a44cf74bfbbc7fd4a98b55787ed6`；57 个行为测试清单 SHA-256 为 `f82f0da5943dfb31bee8c8a53835329e0812a30604b97e523f7f6fa221b2099c`。工具合同 `713c00a6…5132e08a6`、Server `0.19.0` 和 UI 参考图未变化。上游工作树改动未被本项目写回或提交。

- `withToolTimeout` 增加 `onTimeout` 回调，Hook 超时会主动 abort controller；扩展的 MAIN world 生成器现在使用每个 Hook 的 `timeoutMs` 设置 AbortController 定时器，并在 Hook 结束后清理，配合 manager 的 AbortSignal 防止 `sleep` 后迟到 DOM 副作用。
- MAIN world Hook 的 `log()` 现在返回受限执行信封；content manager 合并最多 20 条、有界字符串日志，生成 `hook_log` 观测和结果日志，不再只写页面控制台。
- global Hook scope 的未知字段校验与 origin scope 一致；扩展依赖严格 `LifecycleHookScopeSchema`，并新增回归测试拒绝 `{ type: "global", origin: ... }`。
- 新增扩展回归测试覆盖超时中止、global scope 拒绝和 MAIN world 日志回传；本轮扩展全量 Vitest 为 153 个文件、1249/1249 用例通过。

真实 `chrome.userScripts` 的异步结果/取消语义、跨运行时 57 项逐案差分、真实 Server/Drive 和 Chromium 视觉证据仍未完成，继续按 `docs/alignment.md` 标记为待真实验证。

## 2026-09-18 Client 0.55.1 上游漂移复核

重新读取 `../web-assist-server` 后确认 Client 已从 0.54.6 漂移到 0.55.1；上一冻结快照为 51,874 行，SHA-256 `fb3d0b4c…e2a58d28`，57 个行为测试清单 SHA-256 为 `2cfab14c…bccf56cea`。已同步扩展版本、审计基线、surface index 和 source ledger；当前账本覆盖 93 个区域，其中 74 个仍未逐行验证。0.55.1 未新增工具合同，但源码和行为测试内容已变化，旧版本结论不继续沿用。

- 0.55.1 的生命周期 Hook 新增结构化观测事件：开始、完成、失败、运行上限跳过、Hook 内日志和调度失败；扩展 manager 已补齐同名事件、Hook ID/name、trigger、URL、Document ID、navigation ID、运行次数、耗时、错误名称和有界错误正文，并保证日志旁路抛错不会影响执行结果。

## 2026-09-18 Client 0.54.5 / Server 0.19.0 收尾复核

本轮重新读取唯一上游 `../web-assist-server`，确认 Client `0.54.5`、Server `0.19.0` 与行为测试清单指纹未漂移，并完成 workspace 级验证：`pnpm test`（脚本 29、contracts 49、agent-core 78、server 49、companion 26、extension 152 文件/1237 用例）、`pnpm typecheck`、`pnpm --filter @web-assist/extension build`、`pnpm exec biome check .`、`git diff --check` 均通过。真实 Chromium、Google OAuth/Drive、Server fixture、双运行时差分和完整视觉差分仍未验收。

- 页面自动化对齐最新规则：dry-run 返回每个 selector 的匹配数、截断标记和文本样本；扫描使用有界 TreeWalker；partial update 合并未提供字段；持久化失败返回结构化 `storage_unavailable`；hide 使用扩展自有 class 与 `display:none !important`；空 `paths` 统一为 `/*`。
- Drive 归档与 userscript 互操作：使用 `wa-archive-snapshot-*`、`wa-archive-chunk-*` 和 `{data}` envelope，兼容旧扩展前缀及裸文本 chunk；恢复按精确 file ID 读取并校验 snapshot ID、manifest 和 chunk hash。
- archive v4 增加全局/站点 64 MiB、10,000 chunks 与 Agent Home catalog 256 MiB、10,000 chunks 上限；扩展 Provider 对上游最新结构化 HTTP 错误正文做脱敏、截断解析。
- 生成的 `.wxt`、`.output` 等中间产物在验证完成后清理；当前仍保留 `docs/alignment.md`、`docs/alignment.md`、`upgrade.md` 作为正式规格与证据记录。

## 2026-09-17 Client 0.54.4 / Server 0.19.0 原生升级（历史，已被 0.54.5 取代）

本轮只读取 `../web-assist-server`，并重新计算 Client、Server、UI 和 56 个行为测试清单指纹。审计基线已更新为 Client `712d48d254128a311761e9616818116d887795b5783abe66b0e34a87bd868fdf`、Server `1bc4d32ce0e4dbe34cbc115eb6c85fe4de66f5c2c4699e7a68dd10c48a092b0c`。

- **页面生命周期自动化**：扩展新增声明式 `manage_page_automations`，支持精确 origin/path、CSS selector、remove/hide、document_start/dom_ready/异步节点/SPA/BFCache、revision 冲突、确认摘要、dry-run、一次性执行、MutationObserver debounce 和 Web Assist 节点保护。规则只由 Agent surface 暴露，iframe 不重复执行，持久化由 background `chrome.storage.local` RPC 承担。
- **浏览器原生能力**：继续使用 `tabs`、`webNavigation`、`downloads`、`scripting`、`debugger`、`identity`、`userScripts` 实现 tab 生命周期、可信输入、下载交付、跨 frame 绑定和受控源码工作区；权限仍按 host、目标文档、审批和资源 scope 限制。
- **Server 托管 OAuth**：扩展 Apps Runtime 已接入 `/drive/oauth/start`、`/poll`、`/refresh`，Server 已配置时通过后台标签页完成授权 handoff，轮询结果在后台验证 scope/Drive identity 后写入连接；刷新复用现有 epoch/refresh lock。未配置 Server 时仍回退本地 `chrome.identity` connector。真实 Drive 账号、部署 broker 配置和跨标签竞争仍需 E2E 验证。
- **备份增强**：上游 0.19.0 的 archive/catalog 限额、Drive snapshot fileId 绑定、provider 错误分类和大请求 fallback 已写入对齐矩阵；扩展现在在 Drive 列表保留不可变 file ID，重复逻辑 snapshot ID 时仍能选择并恢复正确对象，并在读取后校验 manifest ID。扩展基础 v4 已存在，超限、缺块、哈希、取消、跨 provider 恢复锁仍需真实 fixture。
- **Shadow DOM**：主 Agent、Inline Agent、设置和内部弹窗统一使用 open Shadow Root；页面高亮、锚点和标注保留在 Light DOM。后续新增 UI 统一使用 root-aware 查询函数，不继续扩大宿主选择器前缀和 `!important`。

本节是上一轮 0.54.4 的历史证据：当时页面自动化 + archive 定向测试 29/29，含 content runtime 的扩展定向测试 34/34，扩展全量 Vitest 152 个文件/1235 用例通过。当前 0.54.5 的最终证据见本文开头；不要沿用本节的旧测试数字或旧上游指纹。

## 2026-09-15 Client 0.50.0 再次对齐

本次只读取 `../web-assist-server`，不再使用历史 `../wuji-bot`。当前稳定读取确认 Client `0.50.0` 为 49,165 行、SHA-256 `56312f21d19478fd6c40a50a828b48a79b935b5e5919e867da42a182c1cba826`；55 个行为测试清单 SHA-256 为 `4ea0c88589831a098c5ef92ef8752a0acf27974bdcb62a0da87f416010df9d2e`；Server `0.17.0` 清单 SHA-256 为 `ab0321991f67f5cb6c34a31f523d2fa456aa4b4357099b57aa872dc447f27fc8`。审计、Oracle、source ledger、surface index 已同步这些指纹。

- `node scripts/audit-upstream-alignment.mjs` 已通过版本、工具集合、设置字段、Server 路由/工具、UI 参考图和行为测试清单检查。
- `node scripts/audit-upstream-source-ledger.mjs --allow-incomplete` 已通过所有文件指纹、行数和 100% 账本覆盖检查；严格模式仍因 69 个 `unreviewed` 区块失败。
- `node scripts/generate-upstream-surface-index.mjs --check` 已通过；该 JSON 是正式审计输入，不是临时文档。
- 本轮没有执行真实 Google OAuth/Drive、多标签 Chrome 竞态、真实 Server 互操作、完整 Chromium 视觉差分或双运行时行为差分，因此不能宣称功能/UI 100% 对齐。

- **Apps 子 Agent 资源范围与完整 Drive operation（本轮继续实施）**：扩展现在共享 `AppsResourceRef`/`resourceScope` 合同；目录和动态 resolver 对子 Agent 只暴露有明确文件/文件夹授权的只读操作，执行和 reconcile 前再次验证连接、记录 targets 与 `fileId`/`parentId`，并通过 Dispatcher/动态子 Agent 工具列表传递范围。Drive connector 已对齐上游 13 个 operation：search/list/get/read/download、folders.create/upload/copy/rename/move/update_text/trash/restore；包含 cursor/epoch/query 绑定、Workspace export、UTF-8 限制、预检快照、SHA-256 内容核验、父目录环检查、operation marker reconcile 和 Chrome downloads 交付。真实 Drive、上游 26 项行为测试的双运行时逐案差分、OAuth/多标签和 Server/Chromium 互操作仍待验收。
- **Archive v4 history 与当前回归证据**：扩展生成的每个 v4 site manifest 现在包含与上游一致的 `history.url` 和稳定会话目录；读取时校验同源、重复 ID、排序和正文一致性，同时强制锚点 `mainConvId` 且拒绝嵌入 `messages`，保留 v1/v2 读取兼容。当前扩展全量 Vitest 为 151 个文件、1227/1227 用例，页面自动化定向 4/4，Apps 定向 26/26，archive 相关定向 26/26；这些是本地证据，不能替代真实 Server/Drive、Chromium 或双运行时验收。

## 2026-09-14 最新上游与原生升级要求

本节记录当前源码审阅结论、已实施的原生能力和仍需真实环境验收的升级。

- **页面引用服务**：已实现 PageContent、分页 `get_page_text` 和 `resolve_text`；利用 Chrome document 身份与后台权限校验，避免旧快照跨页面/会话使用。Range 留在 content document；frame/open Shadow 读取作为额外能力单独验收。
- **子代理资源范围**：`spawn_sub_agent.resourceRefs` 已按 Client 0.49.1 对齐为最多 32 个、单项最多 256 字符的 opaque PageContent 引用；后台验证会话、文档和页面身份，子代理只读且不能越权新建快照、读取未授权引用或获取整页 HTML。
- **模型批处理**：已新增 `llm_process` / `read_result`，复用后台 Provider、预算、取消和 usage；保留 joint/independent、部分成功、有限 schema 与临时结果引用。模型输出始终为不可信数据，不赋予工具权限。
- **统一标注 V3**：高亮、注释、翻译、解释共用 canonical 记录、批量事务、revision、operation/undo 与 Renderer；生产工具已切换到 `manage_annotations`。撤下上游旧 `annotate` / `manage_reading_aids` 不代表撤下对应用户功能。
- **Agent Home**：已接入 Drive/Server 文件 adapter、路径/配额、条件更新、UTF-16 正文分页与只读子代理。后台持有连接凭据，页面仅拿脱敏投影；不把页面 storage、Server fs 或 Companion 当作同一能力。
- **Apps Runtime/OAuth（本轮已落地本地闭环）**：扩展新增有限 JSON Schema 与敏感字段递归拒绝、公开连接 projection、auth profile、PKCE/state/scope/Drive identity 校验、持久 session attempt、epoch/ticket 刷新锁、动态 connector registry、13 个 Drive operation、catalog/reconcile 工具、写操作审批门禁、`needs_verification` 日志状态、RPC 和设置入口。真实 Google OAuth/API、跨标签竞态和上游 26 项 Apps 行为用例的逐项双运行时差分仍待验收。
- **归档互操作**：已生成 archive v4 manifest、站点标注、Agent Home catalog、块校验和 v1/v2/v3 读取路径；v4 站点现在强制 `url`、`annotationsV3`、`anchorConversations`、`runtimeTasks`，每个锚点必须有 `id` 与 `mainConvId` 且不能嵌入 `messages`。旧 annotations/translations 会转换为 V3 sections/purpose，恢复时清理旧双表与 operation 历史。扩展 PortableBackup schemaVersion 3 与 archive v4 仍分开命名和验证，完整跨运行时互操作尚待真实 fixture。
- **备份中心与恢复**：一个目标、一个自动备份开关；使用 `chrome.alarms`、持久任务与连接代际处理 Worker 休眠和目标切换。归档列表先展示 manifest 版本、站点、会话、标注、附件、任务和缺失来源，再确认恢复；恢复使用原子 `restoreSnapshots` claim、前置快照和失败保留状态，不把 IDB 与 chrome.storage/云端描述成单一原子事务。
- **备份内容差异**：上游全量包含模型 key，扩展当前去除 secrets；上游排除输入草稿，扩展当前导出草稿。建议将互操作格式、可选含密钥加密导出和本地草稿明确分开，并在恢复时保留当前连接/备份目标、禁用旧授权。
- **设置和 Shadow UI**：保留单页面 open root、统一 Overlay 与 React refs/context，补新版服务折叠、备份预览、标注卡 sections 和状态交互。open root 不是凭据隔离容器，完整秘密编辑仍在受信任扩展 origin。
- **旧 Server API 退役**：当前上游已删除 config/state/conversations 与旧 revision store。扩展生产 Server route 已改为 health、Agent Home storage、TTS 和 Archive 消费；旧兼容类型仅供 legacy fixture，本仓库 `apps/server` 的旧能力不视作当前上游实现。
- **Tab 状态和原生验证**：补上游最新标题前缀去重及 favicon 叠加语义。继续关闭 CDP 修饰键坐标、source map 内容/映射、多 target 采集及真实 UI Oracle 缺口；不承诺直接跳过 `isTrusted`。
- **历史审计边界**：本段记录 2026-09-14 的 0.49.1/Apps Runtime 过渡状态；当前 0.50.0 指纹、账本和 surface index 以本节上一节及 `docs/alignment.md` 为准。

本段验证结果属于 2026-09-14 过渡基线；当前复核结果见上面的 2026-09-15 节。真实 Chromium UI/行为、真实 Drive/OAuth、真实 Server 0.17.0、真实模型质量、完整 source map/跨 target、复杂阅读辅助锚点、Ctrl 修饰键坐标 click、全局历史、跨 provider 恢复锁和 Apps Runtime 的真实验收仍未完成，因此这些能力继续标记为待验收。

## 2026-09-10 最新源码审阅与升级计划

最初审阅基线为 Client `0.44.1` / Server `0.12.0`，实施期间已重新冻结到 Client `0.44.2` / Server `0.12.0`。完整审阅、源码指纹、差异矩阵、实施阶段及验收要求见 [docs/alignment.md](docs/alignment.md)。本节只记录本轮确认的现状和待实现升级；后面的旧版本验证描述是历史记录，不代表本轮重新验证。

- **基线修复**：T1 已修正审计、账本和浏览器 Oracle 的失效 `wuji-bot` 路径，并按完整嵌套 schema 纳入 57 个内置工具；源索引与账本进度检查通过。严格行为/视觉对齐尚未完成，不能沿用“55 工具完整覆盖”的结论。
- **统一 Shadow UI**：主 Agent、Inline 等已经使用 WXT open Shadow Root。补同页设置外壳、统一 OverlayRoot、root-aware 焦点与事件查询；React 优先 refs/context，`$ui()` 仅负责命令式 UI 查询。高亮、锚点和用户生成的页面内容留在 Light DOM。
- **T3 UI root 与焦点**：扩展已提供按页面 ShadowRoot 复用的 Overlay 容器、深层 active element、Dialog 栈/inert、滚动锁和焦点恢复；Markdown Lightbox、Inline Agent 与 ConversationMenu 统一接入，CSS 折叠控件不会进入 Tab 环。该项已有聚焦 Vitest 与真实 Chromium 证据，完整上游 Oracle 仍待后续任务。
- **CSS 隔离边界**：Shadow Root 阻断普通宿主选择器，不阻断继承、CSS 变量、`rem` 或 host 布局影响。补根级样式与压力测试；open root 不是秘密容器，凭据编辑仍保持扩展 origin 边界。
- **可信输入**：DOM fallback 工具仍产生合成事件；元素点击、文本输入、键盘和基础坐标点击已接入 CDP Input，并由统一 Tool Runtime 返回浏览器可信状态；不承诺直接修改 `isTrusted` 或满足所有用户激活限制。
- **可信输入验证结果（2026-09-11）**：真实 Chromium fixture 已证明 CDP 元素点击、文本输入和键盘事件的 `isTrusted` 为 `true`；坐标点击无修饰键可触发页面副作用。带 `Ctrl` 的坐标输入已在发送前 fail-closed，避免把无 `click` 的 CDP 序列报告为成功；修饰键坐标能力仍未验证。
- **Tab/Window/Group**：复用已有原生控制器，补跨窗口聚焦、缩放、组折叠等有明确用途的能力。当前 `activate()` 已补目标窗口聚焦，10项聚焦单测及2项真实Chromium用例通过；后台任务继续绑定 document 并处理 Tab 消失。
- **源码工作区完善**：已有 DOM/HTML/JS/CSS/网络资源采集、索引与 Artifact。补 source map 内容解析、跨目标覆盖与明确不可用原因；发现 map URL 不等于已还原源码。CSS 可移除，JS Overlay 停用只阻止以后执行，不能通用回滚已有副作用。
- **源码采集生命周期修复**：取消时释放晚到 debugger lease；CDP 事件保留 session 身份，避免子 frame ID 与主页面 ID 冲突而误标源码。采集窗口内观察到的未采集子目标明确登记不可用；聚焦 47 项通过，完整跨目标采集仍未完成，见 [执行记录](docs/alignment.md)。
- **Overlay 可重试清理**：卸载失败保留记录并返回错误；临时 CSS 重新启用通过 DocumentRegistry 校验应用/Chrome 两种文档身份，已通过真实 Chrome 2 项回归。JavaScript 已有副作用不会因删除记录而消失。
- **阅读辅助**：已补 `manage_reading_aids` 的 preview/apply/list/update/delete 注册、结构化 translation/explanation、来源校验、去重/重叠分类、事务写入、取消和 Light DOM 标记渲染；Alt/Option 拖选已接入 PageAgentApp，工具变更可即时同步到页面资料列表，并按记录 ID 防止重复标记。复杂锚点和真实 Chromium 行为仍需验收。详见 [执行记录](docs/alignment.md)。
- **同页设置**：PageAgentApp 的设置入口已在页面 ShadowRoot 的 OverlayRoot 打开受限 public SettingsShell，支持即时 patch、错误重试、Escape、焦点恢复和受信任完整设置跳转；秘密、权限和扩展代码仍不进入 content projection。真实 Chromium 焦点/保存行为仍需验收。详见 [执行记录](docs/alignment.md)。
- **状态记事本**：补 `update_agent_status`，以 IndexedDB 事务管理 revision，合并活动事实并生成有预算的不可信上下文；复用会话、备份和恢复体系。
- **全量归档**：已补上游 chunk/snapshot、严格 manifest/coverage、恢复校验、Server fixture 上传/列表/恢复和 IndexedDB 一致性导出；Drive 自动备份、真实 OAuth/Drive、跨存储恢复锁和全局历史只读预览仍未完成真实验收。现有加密 PortableBackup 与上游 archive v1 是不同格式，需显式转换或版本协商。
- **备份一致性**：PortableBackup 的 IndexedDB 导出已改用单个 readonly 事务，避免并发写入造成会话引用存在而消息缺失；含第二连接并发删除回归的 7 项测试通过。设置跨存储快照与全局恢复门禁尚未覆盖，见 [执行记录](docs/alignment.md)。
- **Archive v1 基础适配**：新增严格 manifest/coverage、UTF-8 512 KiB 分块、SHA-256 内容校验、Server chunks/snapshots 和 Drive archive adapter，测试覆盖上游 Client 校验、缺块断点重传与取消。真实 Drive OAuth、自动调度、全量 IndexedDB 转换和恢复锁仍不能写成完成对齐。
- **Server 新能力接入**：T2 已完成逐项能力协商；T7 已将上游 `server_shell` 接入受控执行链。只有合法 VPS capability 和 metadata 才暴露工具；本地审批与 Server 二次审批绑定 URL、连接代际、approval ID、命令 hash、命令预览和过期时间，拒绝/取消/终止会调用 deny 清理。未知工具不得让其他工具静默消失。
- **统一朗读**：Agent、Server `tts` 工具和页面朗读共用后台 Server Edge TTS 音频路径；`auto` 按 Server、Companion、browser 顺序回退，显式 Server 失败不静默降级，JSON 错误不会被当作音频。真实 Server 和 Chrome 自动播放策略仍待验。
- **权限模式**：新增 `fullAccessEnabled`、`serverAutoBackup`、`driveBackupSecrets` 等差异需显式设计。全权限模式不等于自动获得 Chrome 原生权限、Remote 授权或 Server 审批。

本轮执行了只读审计、Server schema 复现、T2 Server 能力协商、T3 Shadow UI/focus、T5 阅读辅助、T6 同页设置、T7 Server Shell/TTS、T8 Server fixture 归档和 T9 CDP 可信输入聚焦验证；完整 UI/行为 E2E、真实 Drive/Server、Ctrl 坐标 click 和 T10 上游 Oracle 仍未完成。详细证据与待验证项以 [docs/alignment.md](docs/alignment.md) 和 [docs/alignment.md](docs/alignment.md) 为准。

## 原生能力升级

| 原实现受限点 | Chrome 扩展实现 | 可进一步增强 |
| --- | --- | --- |
| 每个页面各自运行，靠 GM 存储、心跳和 URL hash 协调 | 可重建的 Service Worker 统一调度，IndexedDB 持久化 Run、事件、任务和投递状态 | 刷新、新建/关闭 Tab、Worker 重启后恢复，按 `tabId/frameId/documentId` 精确寻址 |
| 只能间接新开页面并等待目标脚本认领 | `chrome.tabs`、`chrome.windows`、`chrome.tabGroups` 原生控制 | 查询、打开、聚焦、刷新、复制、移动、分组、静音、固定、丢弃和关闭 Tab |
| 页面源码主要依赖 DOM 与页面脚本可见信息 | `chrome.scripting` 获取实时 DOM；`chrome.debugger` 按需读取 Network、Debugger、CSS、Page 资源 | 建立可搜索的源码工作区，保存为 Artifact，支持临时修改和按站点持久 Overlay |
| 跨页消息依赖 GM value listener，实时性和恢复语义有限 | Port/RPC 负责在线流，IndexedDB Outbox 负责离线投递，`chrome.alarms` 负责唤醒 | 统一 Agent、工具、导航、压缩、定时任务和 Server Remote Control 生命周期事件 |
| 后台任务受页面存活、计时器节流和 leader 选举影响 | 浏览器级 Supervisor、持久 lease、幂等 checkpoint 与导航重绑定 | 多 Tab 并行子任务、准确取消、失败回填、结果仅投递一次 |
| 页面截图依赖可视区域与脚本权限 | `chrome.tabs.captureVisibleTab`、CDP 截图与区域选择 | 全页截图、元素截图、截图 Artifact、视觉模型解读及无视觉主模型自动降级 |
| 自定义 JS 依赖动态执行 | 受用户明确启用的 `chrome.userScripts` | 独立授权、作用域、超时、结果校验和禁用开关；生产代码不使用 `eval/new Function` |
| 系统能力只能绕行本地 HTTP 服务 | Native Messaging Companion | 文件系统、系统 TTS、加密备份和诊断作为独立授权的高级能力 |
| Server 主要提供同步、抓取、文件与 TTS | 原生 Remote Control 协议和持久任务队列 | 对齐 `agent.run`、`agent.steer`、`tab.open_run`，支持 claim、事件、取消、重连和 HTTP fallback |
| 广泛权限与敏感信息容易混在页面上下文 | 扩展隔离世界、能力分级、确认授权、采集边界脱敏 | Cookie、Authorization、Token、密码和 Storage 凭据默认不进入日志、Artifact 或模型上下文 |

## 0.30.4 活动与任务恢复候选实现

- 上游新增活动阶段、任务中心、持久任务错误、正文搜索定位和会话保存代际防护；扩展以 canonical `AgentRun.activity/taskError`、Supervisor、IndexedDB 会话和消息事实承载，不复制油猴页面内存状态。
- 页面 Agent 的活动栏展示准备、模型请求、流式输出、工具、等待、重试、压缩、Auto Steering 和停止阶段；停止操作独立于 Composer，运行中输入仍可排队或立即调整方向。
- 任务中心聚合所有会话的运行、排队、失败和待恢复状态，并额外展示 Chrome Runtime Tasks；支持打开、停止、继续/放弃恢复、重试普通任务、仅重试最终保存、清除错误和停用定时任务。
- 会话搜索同时覆盖标题和 user/assistant 正文，正文命中保留消息 ID、有界片段并定位到内部消息列表；不会调用宿主页面 `scrollIntoView()` 或滚动宿主文档。
- 错误通知使用稳定 key 去重并持久显示，摘要经过凭据脱敏；最终保存重试不重新调用 Provider。上述均是候选实现，仍须用当前 `0.30.4` 双运行时行为与视觉 Oracle 证明等价。

## 0.34.8–0.37.2 运行权威、恢复原子性与重新生成候选实现

- Auto Steering Judge 的输入使用自然语言任务/停止原因头和安全转义的 JSON 消息块，并分别限制任务、停止原因、近期消息和总输入预算；超长单个 grapheme 会变成明确省略标记，避免截出无效 Unicode。Judge 仍只能返回受限决策，续跑控制消息由扩展运行时生成。
- `memorize` 与 `save_skill` 缺省保存到当前站点，只有明确跨站复用的内容才允许写入 global，避免站点 DOM、接口和失败经验污染所有页面。`manage_memory` 支持 `list:all` 与 `delete:both` 并返回分域删除计数；扩展保留中央 Grant 审批，不把 userscript 的 `confirmed` 参数作为唯一授权事实。
- Conversation Lease Repository 在单个 IndexedDB 事务中校验预期 owner/token：有效的同 token 租约只续期，匹配但已过期的记录换发新 token；持久记录缺失或 token 不同，即使 owner 相同、替代记录也已过期，旧 Run 仍永久失权。
- Coordinator 只把本地 authority 当作恢复凭据，不把它当作持久事实；恢复换发 token 后同步替换续租计时器，旧页面不能覆盖刷新后新页面已经接管的记录。
- Agent Workflow 在每个模型轮次和最终保存前验证当前租约，失效时仅按原 token 原子恢复，再依次保存会话、释放租约和发送终态通知；存储异常进入失败态，不伪装成用户停止。
- 本地文件、Drive 与 Companion 恢复共用跨存储补偿流程：先快照完整 IndexedDB 与可信设置，设置提交失败时回滚两边；回滚本身失败则显式报告不确定副作用。assistant 重新生成、user 重新生成和编辑后重跑都会先恢复内部消息列表的滚底跟随，不调用宿主页面滚动 API。上述能力已有 Repository、Workflow、Backup 与 ChatShell 回归测试，仍待双运行时行为与视觉 Oracle 后升级状态。
- Provider 完成流未返回文本、reasoning 或工具调用时，Agent Core 不再落库空白 assistant；Workflow 持久化与上游一致的 `warn` 兼容性提示，并以独立 `empty-response` 停止原因交给 Auto Steering。Run 与提示由后台持久事实承载，刷新或 Side Panel 重开后仍可恢复。
- `download_file` 已接入 Chrome 原生 `saveAs`、`conflictAction` 和受限自定义 headers。扩展对 header 数量/大小、受浏览器管理字段、Referer 同源和公网下载边界做额外校验；跨域 headers 即使在 autonomous 模式也必须取得 exact-call grant。真实 header 值只在 `chrome.storage.session` 中短暂保存，审批 UI、IndexedDB ToolCall、canonical message、工具 observation 与诊断只保留 header 名称或脱敏值；工具完成、拒绝或 Run 终止即清除。这是相对油猴进程内脱敏逻辑的 MV3 原生强化，当前有单元与 Workflow 证据，仍待真实下载行为 Oracle。
- 油猴 `0.37.2` 为 Auto Steering 新续跑另设 `autoSteerAdmissionPromise`，用于等待新页面内 run 取得会话租约。扩展的 Judge、续跑和用户 steer 由同一个后台 `ActiveRun` 循环、持久 `AgentRun` 与 conversation lease 串行化：续跑只写入持久 steering envelope，不创建竞争租约的第二个页面 run；用户 steer 中止 Judge 后由同一循环直接接管。对应 stale Judge、用户 steer、持久续跑与 Worker recovery 测试已覆盖架构差异，仍待双运行时并发时序 Oracle。

## 平台边界

- 默认 `<all_urls>` 常驻注入是本实验性浏览器 Agent 的产品要求；设置页明确展示权限、风险和当前状态。
- MV3 Service Worker 是浏览器级后台控制面，但 Chrome 可随时回收它；“跨网页存活”由持久状态、事件唤醒和幂等恢复实现，不依赖进程常驻。
- `chrome://` 内部页、Chrome Web Store 及其他受保护页面不能注入脚本，也不能读取或修改其 HTML、JS、CSS；`chrome.debugger` 不能绕过该平台限制。
- 对受保护页面仍可使用 `chrome.tabs` 打开、聚焦、刷新和关闭；其他浏览器级设置应使用 `chrome.management`、`chrome.proxy`、`chrome.privacy`、`chrome.contentSettings` 等专用 API。
- Native Companion 的浏览器外能力始终是独立授权、清晰告警、可随时撤销的高风险可选能力，不能伪装成普通网页控制。
- “页面源码”包括实时 DOM、响应 HTML、已加载脚本、CSS 文本和仍可取得的网络响应；压缩代码、动态脚本、闭包状态、缺失 source map 或已回收响应无法保证还原为原始工程源码。
- 大型源码和二进制响应保存为 Artifact，仅把索引、摘要和用户选择的片段送入模型上下文。

## Remote Control 对齐

- Server 以认证用户目录内的 `remote-control/` 原子状态文件持久化任务、客户端注册与事件；扩展当前使用 HTTP long-poll 作为可恢复事实通道，并由 alarm 为活动任务续租。本仓库 `apps/server` 留有 WebSocket 提示端点，但最新独立 `../web-assist-server` 没有对应 Remote Control WebSocket 路由；两者不能混称。
- 扩展以 Dexie 保存已接收任务及终态 Outbox，重复 pull 和 Service Worker 重建不会重复派发；`tab.open_run` 复用原生后台 Tab 任务信封。
- HTTP 客户端断开会通过请求级 `AbortSignal` 立即终止 Server 长轮询，不再等待超时或重建已清理的状态目录；完成与取消竞态采用首个持久终态，避免生成同序号冲突 Outbox。
- 远端 claim 接受前创建的目标使用可回滚准备事务：新会话失败时删除整个会话，既有会话只删除新 Draft，新建 Tab 同时关闭；复用活动 Run 或 steer 不触碰既有状态。
- 扩展仅上报 URL、标题、最近会话标题和能力，不上传 Server 凭据；远端 `agent.steer` 只会落到活动 Run。
- heartbeat 与终态共用 IndexedDB 持久单调序号；任务已进入 `reported` 后不能再分配 heartbeat 序号，避免晚到 `running` 越过终态。

## Page Source Workspace 候选实现

- Side Panel 提供页面源码入口，可采集并分类实时 DOM、响应 HTML、已加载 JavaScript、CSS 和仍可取得的 Network body；source map 目前可记录引用及已发现资源，尚不代表完整下载和源码映射。
- 源码以 SHA-256 去重并按阈值保存为 Artifact；Agent 只通过最多 50 个搜索命中和受限行/字节窗口读取，不会把整库塞进上下文。
- CSS Overlay 使用 `chrome.scripting.insertCSS/removeCSS`，可应用、禁用、持久重放和回滚；JavaScript Overlay 仅通过用户明确启用的 `chrome.userScripts`。
- JavaScript Overlay 同时要求独立 Enhanced Page Control 授权；撤权会停用持久脚本、立即结束在途 CDP 等待，并通过事务后置检查阻止晚到索引写入。Agent 只能删除当前 Tab、Origin 与 Document 授权范围内的 Overlay。
- `chrome://`、Chrome Web Store 等页面返回明确 `PROTECTED_TARGET`，不尝试注入或 CDP 读取；浏览器级 Tab 操作仍可用。
- 真实独立 Chromium E2E 已覆盖 HTML/JS/CSS 搜索、分段读取、Overlay 应用/撤销以及 debugger lease 释放。

## 0.23.0 原生能力内核

- AnySearch 配置支持逗号分隔多个 Key；REST 与 MCP 工具在 401/403/429 时按序切换，普通服务错误、网络失败和用户中止不会无谓消耗其他 Key，错误与日志不包含密钥。

- 工具不再由各入口自行执行：完整 `ToolDefinition` 使用 SHA-256 固定身份，授权、页面 UI 动作、超时、中止、错误脱敏和输出信任统一收敛到 Tool Runtime。
- 页面、网络、Server、跨 Tab 与本地文件结果一律作为不可信材料投影，只有扩展自身生成且不携带外部载荷的短状态可以标记为可信。
- Page Tool 与 Runtime Plugin 先声明 capability manifest，再绑定 Origin、Tab、Frame 和 Document；页面 bridge 不可覆盖，用户脚本只通过独立授权的 `chrome.userScripts` 执行。
- 动态工具按原生信任边界拆成两条入口：设置内可信工具进入独立授权的 `chrome.userScripts`，页面注册工具只能使用声明过的页面能力和 scoped lease，不能升级为扩展全权限。
- 页面导航由持久 Run、`waiting_document`、DocumentRegistry 和 Runtime Event 重绑定恢复；同页锚点不触发重建，整页或跨源导航不使用 URL hash 传递状态。
- 附件先保存为 Artifact，Main 与 Inline 投影同一个持久 Draft；目标为最多 20 个、单文件 10 MB、草稿总量 50 MB，二进制不进入普通消息和日志。
- `get_mouse_activity` 使用 Content Script 的 Pointer Events 纯内存聚合，不读取输入值，不跨 Document 保存；Server `xWebAssist` 元数据必须经扩展严格校验并受本地 allowlist 限制。

## `chrome.userScripts` 特权自定义工具原生升级

- 设置与 Skill 中显式声明为 `privileged` 的自定义工具运行在每次调用独立的 `USER_SCRIPT` world；只有用户启用 Enhanced Page Control 并批准当前高风险工具调用后才执行。
- 后台为单次调用签发不可复用令牌，精确绑定 Extension、Tab、Frame、Chrome Document 与页面 Origin；网络请求只允许声明并获批的 `connectOrigins`，禁止 Cookie、凭据、重定向和受保护请求头，且具备请求/响应大小、超时、中止与撤权限制。
- Chrome 的 `userScripts.execute()` 不保证等待异步脚本结果，因此最终结果改由专用完成消息回传；临时消息 world 会保持到结果、错误或撤权结束，再立即恢复配置并销毁令牌。Run 终止、页面替换或权限关闭会拒绝晚到结果。
- 隔离 Chromium 已真实验证扩展后台跨源请求、批准 Origin、Cookie 不透传及结构化结果回填；关联单元/集成测试覆盖原生 `fetch` receiver、精确文档身份、令牌撤销、超时/中止和消息 world 生命周期。这是已验证的 Chrome 原生增强，不等同于全部上游功能或 UI Oracle 已通过。

## 0.29.1 Prompt Envelope 与 Auto Steering 候选实现

- 扩展已在 canonical message projector 和 Provider 边界使用带 `version/kind/source/trust/payload` 的 `__wa_message` JSON envelope 表达恢复、记忆、历史摘要、页面/工具数据、用户 steer 和 Auto Steering，不依赖自由文本标签建立信任。
- Auto Steering Judge 使用严格 JSON Schema，只能返回受限 `decision/reason_code/evidence`；主 Agent 的续跑指令由运行时按 reason code 固定生成，Judge 自由文本永不成为用户消息或授权。Judge 具有独立 180 秒可中止 deadline，超时、调用失败和无效输出进入脱敏诊断且不阻塞主 Run 收尾。当前仍是候选实现，待双运行时差分和恢复 E2E。

## 0.29.0 Chrome 原生 Cookie、通知与剪贴板候选实现

- `manage_cookies` 使用 `chrome.cookies`，支持 HttpOnly、Secure、会话 Cookie、domain/path/expiration；list 默认隐藏 value 且最多返回 100 条，明文读取与 set/delete 按本次参数动态提升为高风险并进入统一审批。
- `notify_user` 使用 `chrome.notifications` 和稳定的 Run/Tool Call ID，通知保留给用户或 Chrome 清理，不在 Run 终态立即撤销，以免失去后台提醒用途。
- `copy_text` 使用 `chrome.offscreen` 的独立剪贴板文档，不依赖宿主页面焦点或站点 CSP；并发写入串行化，权限撤销或 Run 中止 fail-closed，每次事务成功或失败后都关闭 Offscreen Document。
- 当前证据是聚焦单元/契约测试与生产构建，仍须在隔离 Chromium 中完成真实工具调用和上游差分后才能标记为原生升级已验证。

## 0.23 对齐候选实现

- 扩展注册表当前覆盖上游 0.37.2 的 55 个工具名称并统一进入 Tool Runtime（包括 `get_page_html`、`download_file.path/headers/saveAs/conflictAction` 与 `manage_memory all/both`）；这只证明结构映射，参数分支、异常和可观察行为仍须逐工具通过双运行时 Oracle。页面事件候选实现使用 Content Script 与 CDP，Tab/导航/下载/截图候选实现使用 Chrome API。
- 0.23.1 新增的“资料/摘录”视图在扩展中直接投影 canonical 会话、高亮、注释、翻译与 Inline 问答，不新增重复持久化；验收覆盖页面/站点范围、类型筛选、搜索、跳转、编辑和删除。
- Server `0.8.2` 的 health、动态 tools、抓取、文件、配置、状态、会话、Edge TTS 与 Remote Control 端点由 TypeScript Server 提供；鉴权、用户隔离、root confinement、原子写和错误脱敏是强制契约。
- MV3 Worker 启动先核对持久化 Page Tool/Runtime Plugin owner 与当前 Document、权限 epoch；撤权会阻止在途异步注册晚到提交，避免旧页面能力在重启或撤权后复活。
- 启动 reconciliation 或 Scheduler 初始化瞬时失败时会清除失败门禁并主动创建一次性 `chrome.alarms` 重试；不依赖下一次页面事件或 Worker 重建碰巧恢复。
- 页面 Agent、Inline Agent、Side Panel 与设置页使用一套 canonical 会话、Draft、Artifact、权限和设计 token；视觉验收同时覆盖桌面双列设置与窄屏单列设置，不以单一截图代表全部响应式状态。
- 浏览器级能力作为独立增强：Tab/分组/窗口管理、页面源码工作区、可回滚 Overlay、CDP 全页与元素截图、通知、`chrome.userScripts`、Native Companion。它们不通过兼容别名模拟页面脚本能力。

## 0.23.1 资料与摘录原生升级

- 页面 Agent 的“资料”弹层已提供“会话 / 摘录”双视图，统一展示高亮、注释、翻译和 Inline 问答；支持当前页面/当前网站范围、搜索和类型筛选。
- 摘录视图直接查询 canonical Annotation、Research Anchor 与 Conversation 数据，不建立重复存储。站点级查询在扩展后台按 Origin 限定，页面只收到本 Origin 的投影结果。
- 当前页面可定位原文；跨页面来源通过 `chrome.tabs.create` 原生打开。注释可编辑与切换颜色，翻译可查看/重译，Inline 问答可回到原会话，所有删除均需确认。
- 视觉尺寸逐项对齐上游 0.23.1：桌面弹层 320px、动作按钮 26px；390px 窄屏使用 44px 触控目标，并保证弹层四边处于视口内、无横向溢出。
- 独立 Chromium E2E 已覆盖刷新持久化、同站跨页投影、原生打开来源、翻译恢复、Inline、附件恢复，以及桌面/窄屏截图和几何断言。

## 0.24.1 会话搜索对齐

- “资料 → 会话”新增按标题实时搜索，使用 `trim + toLocaleLowerCase` 做不区分大小写匹配，不读取消息正文参与筛选。
- 搜索在完整会话集合进入渲染前完成，不受可视列表窗口影响；无匹配时显示“没有匹配的会话”，清空搜索立即恢复列表。
- 打开会话视图或从“摘录”切回时，焦点进入搜索框；搜索框保持在可滚动会话列表之外，Main Agent 与 Side Panel 共享同一组件实现。

## 0.26.3 LLM 流传输升级

- LLM Provider 请求固定由扩展后台发起，天然隔离页面 CSP、Service Worker 与 fetch hook，不移植 GM 传输兼容层。
- OpenAI-compatible 流必须至少包含一个 `choices` 事件；对 HTTP 伪成功、空流或仅 `[DONE]` 的响应，报告状态、content-type 与脱敏预览。

## Google Drive OAuth 原生升级候选

- 手动授权使用 PKCE S256 与随机 `state`，不复制油猴脚本公开在页面中的 OAuth `client_secret`；完整回调 URL 会同时校验 redirect origin/path 与 `state`。
- 10 分钟授权 pending 只存 `chrome.storage.session`，Service Worker 重建后可继续完成；成功、断开、打开授权页失败或过期都会清理 pending，access/refresh token 只由后台持久存储持有。
- 设置页支持粘贴授权码或完整回调 URL、Enter 提交、失败保留输入和成功后隐藏授权行。当前证据覆盖协议、存储恢复和错误分支，真实 Google 账号授权仍须独立 E2E。

## 0.26.1 设置、可靠性与 Remote 恢复候选实现

- Options 设置流提供紧凑/中等/宽松三档，桌面宽度分别为 720/820/920px，Side Panel 始终适配可用宽度；密度是 canonical Settings 字段并参与 Server 配置双向同步。
- Provider、AnySearch、Server、Drive、Companion 和本地备份的敏感输入均可独立显隐；关闭对应设置组件后恢复密码态，不把明文写入页面、日志或诊断。
- Provider 连接成功后必须等待配置保存完成；保存失败显示“连接成功，但配置保存失败”。Server 测试先保存当前表单凭据，保存失败立即停止，不使用旧配置发起探测。
- 空会话提供“总结当前页 / 提取要点 / 解释页面”三个快捷入口，只写入 canonical Draft，由用户发送；打开设置会显式关闭资料浮层。
- Shadow DOM 页面 UI 与扩展页统一 reset、字体和 token，宿主页面不能通过通用 `div/input/button` 规则改写 Agent 控件。

## 原生可靠性补强

- Page Source Overlay 记录精确 `tabId + documentId` 应用事实；同 Document 重放幂等，新 Document 会释放旧绑定，撤权、删除和 Tab 关闭只清理对应作用域。Overlay 写入与索引提交均有撤权后的事务后置检查。
- Companion 请求、下载、模型附件准备和 Page Source 采集贯穿同一 `AbortSignal`；真实 timeout/取消会停止读取并拒绝晚到提交。模型附件同时受单文件、数量与总预算限制。
- 批注更新与删除同时携带当前页 URL，在后台按当前页面作用域核验；页面不能用已知 ID 修改其他页面记录。
- 浏览器直接 `fetch_url` / `download_file` 只接受明确公网 IP literal。需要域名解析的 `search_magnet` 强制走已配置 Server `/fetch`，由 Server 对每次 DNS、重定向和实际 socket 执行公网校验与 pinning；未配置 Server 时明确拒绝，不退回浏览器 hostname fetch。

## 0.23.1 同版本可靠性补强

- 最新上游在版本号不变的情况下新增摘录事务回滚、持久错误 notice、失效 Inline 会话、原文变化状态、浮层避让、空会话态和键盘语义；审计同时固定文件哈希与行为测试，避免只看 `@version` 漏检。
- 摘录新增、编辑、删除和重译以 IndexedDB 成功提交为 UI 变更边界；失败时保留原数据库记录和页面标记，并显示明确错误。
- 请求失败使用独立 canonical notice 持久化，Main 与 Inline 均可恢复显示，但 Provider 上下文会显式过滤它。
- 摘录站点范围按 URL Origin 精确过滤；主会话已删除的 Inline 摘录显示“会话已失效”，当前页无法重新定位的记录显示“原文已变化”。
- Main Agent、Inline Agent、翻译卡、资料弹层和选择工具条统一执行 viewport clamp；桌面 Main/Inline 相交时选择移动距离最短的合法候选位置，窄屏继续使用单 Shell。
- 资料 Tab 使用 roving `tabIndex` 并支持方向键/Home/End；输入样式隔离、空会话提示和粗指针 44px 触控目标纳入同一视觉验收。
- 浏览器返回 0×0 选区矩形时，Pointer 触发使用松手坐标定位，键盘触发使用视口中心回退；窗口缩放会重新计算选择工具条和批注浮层位置。
- 删除绑定 Inline 摘录只执行一次会话聚合事务，由后台同时清理 Conversation、Run、消息、队列、Artifact 引用与 Research Anchor；独立翻译记录才单独删除 Anchor。
- Remote Control 授权可设置浏览器客户端名称；名称、客户端 ID、Server 指纹与风险确认均属于本地授权事实，不进入 Server 或 Drive 配置备份。
- Server 配置同步保持最新上游字段与数据形状，可双向读取 `autoSteerModel`、`panelSize {w,h}` 及主/翻译/视觉模型配置；扩展额外同步多 Provider 非敏感元数据，但 Provider、AnySearch 与 Server 凭据仍只保存在本地受信任存储。
- Server 对 `chatSettings` 与 `siteData` 整棵配置树按规范化键名递归剥离 API Key、Token、Secret、Password、Cookie、Authorization、自定义 Header 和 Server 连接字段，大小写或嵌套层级不能绕过清洗。
- 主消息、Inline 与翻译结果统一使用安全 Markdown 图片渲染：仅接受 HTTP(S) 和白名单 `data:image`，外链图片强制 `no-referrer` 与懒加载；非法 Data URL 不创建空 `src` 图片节点。
- 队列续跑验收显式等待父 Run 的 claim 收尾和子 Run 的 settling，避免测试或关闭数据库时仍有晚到生命周期写入，也使 Worker 恢复测试准确覆盖完整终态。

## Server 0.8.2 原生安全升级

- `WA_AUTH_FILE` 明确指定鉴权用户文件；显式文件缺失或不含用户时 fail closed，不能回退成其他弱鉴权模式。文件工具在通用越界判断前识别该敏感文件并返回 403，不在响应或日志中暴露其内容。
- 每个认证用户使用独立文件、配置、状态、会话和 Remote Control 根目录；读取按 realpath 校验，写入同时拒绝目标 symlink 与父目录 symlink 逃逸，落盘文件权限为 `0600`。
- 所有 JSON API 响应，包括鉴权失败与错误响应，统一声明 `Cache-Control: no-store`；请求日志不记录文件正文、配置载荷或密钥。
- Server 抓取拒绝 URL 凭据、localhost、loopback、链路本地、私网、共享、文档、基准、多播和保留地址；IPv6 默认只允许 global-unicast `2000::/3`，并额外拒绝 IPv4-mapped、`100::/64`、`100:0:0:1::/64`、`64:ff9b:1::/48`、`2001::/23`、`3fff::/20`、`5f00::/16` 等特殊网段，同时保留 IANA 指定的公网例外。域名全部解析结果必须为公网，实际 socket 固定到已验证 IP，并保留原 Host 与 TLS SNI，防止 DNS rebinding。
- 文本响应达到字节上限后返回精确前缀和 `truncated: true`，不把大响应误判为整个请求失败；单请求仍有 2 MiB 硬上限，批量请求最多 20 个、并发最多 5 个。
- 最多跟随 5 次 HTTP 重定向；每个 Location 都重新执行协议、凭据、DNS 与 IP 校验并重新固定连接。单一绝对 deadline 覆盖 DNS、所有重定向和响应体读取，持续滴流不能续命；重定向到本机、私网或保留地址会在发出下一跳请求前终止。
- 当前审计快照按业务内容固定：Client 0.37.2 `e56389...`、Tool contract `6b9a9e...`、Server 0.8.2 `dadf23...`、UI `7bf62b...` 和 38 个行为测试语料 `24c6cd...`。版本号不变但实现、结构索引或测试改变时，`pnpm audit:upstream` 与源码账本会直接失败；这些哈希固定的是当前 sibling 工作树内容，不等同于 Git revision。
- Client 0.37.2 将全局截图 Lightbox/Toast 层挂到 `documentElement`，规避宿主 `body` 的 transform、contain、isolation 所形成的 stacking context。扩展页面 Agent 自身挂在 `html` 下的 Shadow Root，Markdown Lightbox portal 保持在同一 Shadow Root，既覆盖这一异常分支，也进一步隔离宿主 DOM/CSS；对应 Shadow Root 回归测试与真实视觉 Oracle 仍是验收依据。

## 0.18.0 能力候选实现

- 用户主动停止会先持久化停止原因，再中止请求与工具；它冻结队列接管、Auto Steering 和刷新恢复，直到下一次明确用户发送、继续或恢复。Scheduler、Remote Control 和 claim 丢失属于程序化取消，不写成用户停止。
- 图片输入统一经过选择、粘贴和拖拽校验；异步解码结果写入当前附件集合，数量、体积和错误语义在 Side Panel 与页面 Inline Agent 保持一致。
- 附件入口覆盖任意文件并作用于整个对话面板：文件统一保存为 Artifact；文本类最多提取 200,000 字符供模型阅读，其他二进制只提供名称、MIME、大小和 Artifact ID，不把原始字节塞入消息文本。
- Side Panel 与 Inline Agent 打开同一 canonical 会话时共享运行、压缩、队列和草稿状态；压缩期间文本排队、附件留在草稿，历史编辑/重新生成被阻止，lease 竞争失败恢复原输入。
- 工具生成图片和 `create_file` 图片只保存为 Blob/Artifact，data URL/base64 不进入消息文本、日志或模型请求。Markdown 与远程图片只允许 `data:image` 或 HTTP(S)，远程资源使用无 referrer 展示。
- Toast 的进入、退出和堆叠收缩必须稳定，且遵守 reduced-motion；通知事实仍来自持久 Runtime Event，而不是 DOM 动画状态。

## Native Companion 既有局部验证

- `nativeMessaging` 保持可选权限；用户在设置页开启 Companion 时才请求，拒绝不会影响浏览器内能力，关闭业务授权时先断开 Port 再移除 Chrome 权限。
- 安装器支持 `chrome`、`chrome-for-testing` 和 `chromium` 三种 macOS 用户级清单目录，并限制文件根、备份根和动态工具清单为显式路径。
- 一次性 Chrome for Testing profile 已真实验证 Host 发现与握手、能力协商、受限文件读写、系统 TTS、AES-GCM/PBKDF2 加密备份与恢复，以及业务撤权后的后台路由拒绝；测试结束会删除临时 HOME、profile、Host 清单、文件根和备份根。
- Chrome for Testing 没有公开的 headless 原生权限气泡确认接口；真实 Host E2E 的测试副本临时把 `nativeMessaging` 提升为必需权限，生产清单仍为 optional。权限请求、拒绝、先断 Port 后移除权限分别由适配器测试验证，不把它们误写成生产权限气泡 E2E。

## 0.54.6 最新上游增量对齐（2026-09-18）

- 页面生命周期自动化补齐 userscript 最新硬化语义：dry-run 返回每个 selector 的匹配数量、截断标记和最多三个文本样本；候选扫描使用有界 `TreeWalker`，不依赖 `querySelectorAll` 扫描整棵页面；更新操作可提交部分规则并继承未提供字段，持久化失败返回结构化 `storage_unavailable`。
- `hide` 的规则样式使用扩展自有 class 和 `display:none !important`，仍保留目标 inline style；`scope.paths: []` 与缺省 paths 统一为 `/*`。
- Drive 全量归档改用与 userscript 相同的 `wa-archive-snapshot-*` / `wa-archive-chunk-*` 命名和 `{data}` 分块 envelope，可按选定 fileId 恢复；继续兼容旧扩展 `web-assist-archive-*` 名称和原始文本分块。读取先验证 UTF-8 字节数、SHA-256 和响应上限。
- archive v4 的全局/站点分段限制为 64 MiB、10,000 个 chunk；Agent Home catalog 限制为 256 MiB、10,000 个 chunk。限制在生成、读取和 provider 传输前后均执行，超限 fail closed。
- 上游 userscript 0.54.6 修复 GM 流式请求在 `readyState=4` 先于 `onload` 时丢失 JSON 错误正文的问题，并新增持久化生命周期 Hook；扩展原生 Provider 同步解析受限 JSON `{error:{message,type,code}}`，只把脱敏、截断后的结构化详情交给 Agent。

这些是 Chrome 扩展相对油猴的可互操作增强；真实 Google Drive、跨运行时双向恢复和 Chromium 全量视觉/生命周期证据仍按 `docs/alignment.md` 的边界执行。

## 0.54.6 Chrome 原生持久化生命周期 Hook

- 对齐上游新增 `manage_lifecycle_hooks`，扩展注册为高风险 `user-script` 工具，仅在 Enhanced Control 开启且 Agent surface 可见；page-ui 不暴露该工具。
- Hook 使用 `chrome.storage.local` 持久化，支持 `global`/精确 origin、`document_start`、`dom_ready`、`elements_available`、`spa_navigation`、`pageshow`，并提供每 Hook debounce、timeout、每文档运行上限、revision 冲突和 BFCache/页面卸载取消。
- `test` 只进行函数表达式编译和风险关键词审阅；所有持久化、启停、删除和立即执行操作都必须先返回完整源码、作用域、触发器和能力摘要并获得 `confirmed:true`。
- Chrome 扩展直接拥有 content runtime、`chrome.storage`、通知和页面网络边界，Hook runtime 将可用能力显式分组为 page/lifecycle/fetch/gm/tools；未提供的 GM API 返回明确不可用错误，不伪造油猴兼容性。
- 生产执行器已切换为 background `chrome.userScripts.execute` 的 `MAIN` world：Hook 的 `pageWindow` 是页面真实全局对象；content runtime 仅负责生命周期观察、Document 绑定和可取消 RPC。异步结果是否由目标 Chromium 版本完整等待，仍需真实浏览器 Oracle 记录。
- Enhanced Control 撤权会主动清理已注册脚本、撤销 broker，并向现存 Tab 广播撤权消息；已启动 Hook 立即中止，不等待下一次导航或 Worker 重启。
- 这是相对油猴的原生增强：Hook 不依赖页面 URL hash 或 GM 存储，background 会校验顶层 frame、Document ID、权限和 256 KiB 总配置上限。MAIN world 当前只暴露页面/lifecycle/fetch；GM 通知、跨域请求、Chrome 工具调用未伪装成可用能力，后续可按独立授权 broker 增量接入。

## 重构原则

- 不保留 GM API、`unsafeWindow`、旧存储迁移、URL hash 信封或油猴兼容分支。
- 不照搬上游单文件结构；按 Contracts、Agent Core、Browser Runtime、Content Runtime、Server、Companion 和 UI 分责。
- 上游每次变化先做契约与行为差异审计，再按 Chrome 原生边界实现，不以复制源码行数作为对齐证据。
- 功能完成必须同时具备单元测试、独立 Chromium E2E、Service Worker 重启恢复验证、视觉截图证据和最终代码审查。

## 2026-09-23 Server 0.21.0 原生运行时升级

### 工程集成补强（同日追加）

- `.env.example` 不再默认指向不存在的生产鉴权文件；本地使用 `WA_AUTH_USERS`，生产由部署脚本通过 `--auth-file` 注入。
- source ledger 对 evidence path 增加真实路径边界检查，阻断 symlink 越界，并加入回归测试。
- 移除 `apps/server` 嵌套 Biome 根配置，改用 monorepo 根配置；冻结的 userscript 兼容夹具不参与根 lint。

此前 `apps/server` 只是 0.7.0 的轻量 HTTP 兼容层，扩展虽然已经实现 Archive v5、FileSystem 和 Server capability negotiation，仓库内实际 Server 却无法提供这些合同。本轮完成 Server 运行时升级：以 `../web-assist-server` 当前 0.21.0 源码为唯一事实来源，迁入 Fastify 应用、配置、路由、存储和测试。

- **架构**：Node 原生 HTTP → Fastify 5 + Zod provider；统一 `AppError`、OpenAPI 3.1、Swagger/Scalar、request id、CORS、限流、metrics、readiness 和 graceful shutdown。
- **数据与租户**：新增多用户租户路径、配额/磁盘下限、耐久原子写入、FileSystem workspace、Archive v5 chunk/manifest/revision 管理、恢复校验、保留与垃圾回收。
- **网络与安全**：Fetch gateway 增加 DNS/IP pinning、SSRF 私网拒绝、重定向策略、绝对 deadline、流大小限制；文件工具防敏感文件、路径穿越、符号链接逃逸和跨租户读取。
- **控制能力**：Remote Control 改为带指纹、幂等、长轮询、取消/恢复/uncertain 语义的 task coordinator；VPS shell 默认关闭并通过硬规则、LLM judge、一次性审批和输出/配额限制 fail-closed。
- **OAuth/TTS**：加入托管 Drive OAuth start/poll/callback/refresh broker 和 Edge TTS adapter，能力按配置动态暴露。
- **合同迁移**：默认 base path 改为 `/web-assist`；旧 config/state/conversations 简化接口和旧 WebSocket 不再作为当前 Server 合同。扩展设置占位符与 README 已同步。
- **验证**：Server typecheck、build 通过；完整上游 Server 测试迁移后 **219/219** 通过（新增 11 项 monorepo 部署 fixture）。测试覆盖 auth、Archive/FileSystem、Drive OAuth、Fetch SSRF、Remote Control、VPS、metrics/readiness、TTS、OpenAPI、graceful shutdown、userscript FileSystem 归档往返及部署失败诊断。

真实 Google OAuth/Drive、生产部署和 Chrome 扩展跨进程互操作需要在允许真实账号/fixture 的环境单独验收；本地 219/219 不替代这些证据。

### 2026-09-23 Server 部署与工程入口补齐

在迁移 Server 运行时后，继续补齐与独立上游 Server 同等级的可运维交付：

- 部署脚本默认从 monorepo 根 checkout 固定 ref，并用 `pnpm --filter @web-assist/server build` 构建真实 Server 包；缺少全局 pnpm 时回退 Corepack。
- 远端凭据通过受限临时文件传输，SSH 失败、退出和信号都会清理；服务使用 systemd `LoadCredential`、非 root 用户、`NoNewPrivileges`、`ProtectSystem=strict` 和显式可写目录。
- readiness 探针使用 15 次、每次连接/请求超时的有界重试；失败时采集 systemd/journal 诊断，但不会掩盖原始健康检查失败。
- 11 项本地 deployment fixture 已通过，覆盖 branch/tag/SHA、路径、超时、诊断、pnpm/Corepack 和敏感临时文件清理；未连接真实 VPS。
