# 浏览器 Agent、技能与录制能力实施计划

日期：2026-09-30。本文把 [Kimi 主调研](kimi-extension-research-2026-09-28.md)、[录制与可靠性补充调研](kimi-extension-followup-recording-agent-reliability-2026-09-28.md)，以及最新 `../web-assist-server` Userscript 和当前 Chrome 扩展实现，整理成可逐批交付的工作包。**这是实施计划，不是已实现清单或 Kimi 成功率结论。**

## 1. 范围、基线与关键修正

目标是提高浏览器 Agent 的真实任务完成率、可解释性和复用效率，并提供用户主动启动的录制与回放。工作包括：业务结果验收、无进展/未知写入恢复、Skill 验证与复用、录制三层能力、明确标签页上下文、长页阅读、复杂 frame、外部 Agent 接入及可复现评测。

本轮只读核对的基线：

| 对象 | 当前状态与证据 |
| --- | --- |
| 上游 Userscript | `../web-assist-server` 干净 HEAD `b871330ef000190efb246593b6ce2b6e2548753d`；`@version` 和 `SCRIPT_VERSION` 均为 `0.68.1`；Server `0.21.0`。见 [脚本](../../web-assist-server/userscript/tampermonkey.web-assist.js) 与 [对齐文档](alignment.md)。 |
| 本项目 | HEAD `e65296851375c2fb1154c07eebb777285975b423`；扩展 `0.68.1`，最低 Chrome 138。`docs/alignment.md` 对上游仍列出 53 个 Client 区域缺少完整行为级证据，不能把版本相同当成双运行时等价。撰写期间该对齐文档出现另一份未提交修改，本文未覆盖它。 |
| 竞品参考 | Kimi 扩展 2.0.22 的发行包和公开资料是 2026-09-28 取样，未安装/登录/做真实任务对照；来源、许可与限制见两份调研。 |

相对前两份调研，**今天的实际起点已经前移**：

| 能力 | 上游 `0.68.1` | 当前扩展 `0.68.1` | 这份计划的真实增量 |
| --- | --- | --- | --- |
| 演示录制 | `manage_skill_recording`：可信点击/表单状态，64 KiB、80 步，刷新暂停，停止存入会话 FileSystem | [skill-recording.ts](../apps/extension/src/content/skill-recording.ts)、[page-tools.ts](../apps/extension/src/features/agent/page-tools.ts) 已有对应流程和取消恢复测试 | 保留现有技能演示合同，另增可选 rrweb/视频及统一时间轴；不重写已有录制器 |
| 技能草稿 | `save_skill_draft`、`manage_skills`、指南发布/版本/静态验证/结果记录 | [skill-guides.ts](../apps/extension/src/features/agent/skill-guides.ts)、[state-tools.ts](../apps/extension/src/features/agent/state-tools.ts) 已有 | 给验证增加真实运行证据和技能版本绑定；会话/演示转草稿做成用户可审阅流程 |
| 工具并发与恢复 | 连续独立工具最多并发 3；任务日志与部分未知结果阻断 | [run-agent.ts](../packages/agent-core/src/agent/run-agent.ts) 已支持连续只读批次，最多 3 的配置与恢复见 [workflow.ts](../apps/extension/src/features/agent/workflow.ts) | 保持现有只读批次；扩展资源冲突与副作用对账，不再把“基础并发”当缺口 |
| 任务状态 | `taskCycleId`、任务记事本、`awaiting_user` 等；连续相同失败会警告/停止 | [agent-status.ts](../packages/contracts/src/agent-status.ts)、Auto Steering/Run 恢复已存在 | 任务级进展判定与可见恢复；对齐上游已实现的重复失败和写操作日志语义 |
| 业务验收 | 指南中可写 `successCriteria`，`record_result` 可记结果，但静态检查不执行网站验证 | 指南 `validation.level` 目前仅 `none/structure_only`；`lastRun` 是结果与说明 | 独立证据判定层，区分模型结束、动作派发和业务达成 |
| 读页与页面控制 | `get_page_text` 等页内工具 | [page-content.ts](../packages/contracts/src/page-content.ts) 明确 `loadedDomOnly: true`；有快照分页、frame 控制和 CDP | 有界长页遍历、完整性语义、复杂 frame 场景验证 |
| 外部接入 | Server Remote Control 是任务协议 | [remote-control.ts](../packages/contracts/src/remote-control.ts)、Coordinator、Native Companion 已有 | 先做外部 Agent 任务适配，逐步评估受限逐工具 Bridge |

上游 [Agent 优化方案](../../web-assist-server/docs/superpowers/plans/2026-09-30-agent-runtime-optimization.md)含实施记录和未完成设想。此计划以**当前脚本实际代码**为已实现依据；“通用副作用外部核验、完整任务预算、子任务真实刷新续接”等仍作为待验证或待做事项，不从方案标题推断已交付。

## 2. 成功标准与设计边界

**成功标准**分三类，不混用：

1. 运行完整性：Run 和工具结果按合同完成，未知结果有明确状态，不重复派发写操作。
2. 业务达成：可观察的后置条件与用户目标一致；没有足够证据时报告 `unverified`，证据矛盾时报告 `contradicted`。
3. 复用可靠性：Skill 在声明的站点、输入类型和页面版本范围内重复完成任务；每个“已验证”标记可回溯到技能版本、运行和证据。

首版坚持：Chrome 扩展本地优先，沿用 WXT/React/Zod/Dexie/现有 ToolDispatcher、FileSystem 和 Artifact；Userscript 继续提供旧语义与兼容参考，不为新浏览器原生能力回填 Tampermonkey API。页面读取、视频、录制数据进入模型是分开的授权/选择；用户需要能知道录制范围、保留期和分享内容。所有页面正文、标题和 URL 都是待分析数据。

新功能切成可合并的小批次。每批只改与其功能有关的 contract/迁移、运行时、UI 和定向回归；落地 Chrome 原生升级后按仓库约定简记到 `upgrade.md`。实施过程中若预计有其他 Agent/用户并行修改同一范围，先按 `AGENTS.md` 建隔离 worktree，验证后再合并。

## 3. 推荐总体结构

```mermaid
flowchart LR
  U[用户目标 / 显式来源] --> W[现有 Workflow + TaskCycle]
  W --> O[Observation：来源、覆盖、文档版本]
  W --> D[ToolDispatcher + 操作日志]
  O --> V[Outcome：业务验收证据]
  D --> V
  W --> R[RecordingSession：语义 / rrweb / 视频]
  R --> A[FileSystem / Artifact + 有界分块]
  R --> S[Skill 草稿 / 教学修复]
  V --> S
  V --> E[离线回归样本 / 评测]
  S --> E
```

采用现有 `conversationId`、`taskCycleId`、`runId`、`toolCallId`、`PageTarget(tabId/frameId/documentId/navigationEpoch)`，新增 ID 只给真正独立生命周期的对象：`outcomeId`、`operationId`、`recordingId`、`recordingSegmentId`、`validationRunId`。不要把 `tabId` 作为持久业务主键；浏览器重启后它会变化。

拟议合同先在 `packages/contracts` 定义并用 Zod 校验，再接入存储与 UI。示意如下，字段名在首批实现前可按现有 ID 类型收敛：

```ts
type TaskOutcome = {
  id: string;
  conversationId: string;
  taskCycleId: string;
  runId: string;
  status: "verified" | "unverified" | "contradicted" | "not_applicable";
  criteria: Array<{
    statement: string;
    status: "passed" | "failed" | "unknown";
    evidenceRefs: string[];
    checkedAt: number;
    documentId?: string;
  }>;
  updatedAt: number;
};

type OperationReceipt = {
  operationId: string;
  taskCycleId: string;
  toolCallId: string;
  effect: "read" | "reversible-write" | "external-write";
  state: "prepared" | "dispatched" | "succeeded" | "failed" | "needs_verification";
  targetDigest: string;
  resultRef?: string;
};
```

`TaskOutcome` 是运行结果之外的投影，不扩展 `RunStatus` 让 `completed` 同时承担业务成功语义。`OperationReceipt` 应与已有 `ToolCall`/Run checkpoint 和 AppsOperationJournal 的状态约定协调；不能再建第二套没有关联的 Apps 日志。上述结构不持久化敏感参数原文，只保存摘要、来源和必要的可审计引用。

## 4. 实施顺序与工作包

每个工作包均可独立验收；“工作量”按一名熟悉项目的工程师的粗略工程日估算，**不包含等待真实站点、评测样本准备和外部审批**。估算用于排序，不作为交付承诺。

| 顺序 | 工作包 | 依赖 | 粗估 | 可以交付的结果 |
| --- | --- | --- | --- | --- |
| M0 | 基线和评测夹具 | 无 | 2–4 天 | 固定源码/测试基线，明确任务验收与指标 |
| M1 | 上游可靠性增量：通用操作对账、无进展 | M0 | 5–9 天 | 未知写入不重放，重复失败停在可恢复状态 |
| M2 | 业务后置条件与证据投影 | M1 | 6–10 天 | Run 结束与任务成功分开显示 |
| M3 | Skill 验证记录、会话/演示转草稿 | M2 | 6–10 天 | 换输入验证、版本失效、用户审阅发布 |
| M4 | 录制基础：统一会话、语义轨迹、OffscreenHost | M1 | 5–8 天 | 录制时间轴与剪贴板无冲突 |
| M5 | rrweb 按需采集与隔离回放 | M4 | 7–12 天 | 单页与导航分段回放，可见缺段/覆盖范围 |
| M6 | 用户触发的单 tab 视频 | M4 | 6–10 天 | 有界视频、暂停/停止、分块存储与导出 |
| M7 | 上下文、长页和复杂 frame | M1/M2 | 8–14 天 | 显式 @Tab、有界长页、典型 iframe 任务改进 |
| M8 | 外部 Agent 接入与任务标签管理 | M1/M7 | 6–11 天 | CLI/Skill 任务入口、可见 tab 归属和清理 |
| M9 | 失败样本与对照评测 | M2/M3/M5 | 5–9 天，另加样本整理 | 可复现失败集和独立成功率报表 |

这些包可交错：M2/M3 不必等视频完成，M5 和 M6 共享 M4 后可独立推进。建议第一个实际交付里程碑是 **M0→M1→M2→M3**；录制需求明确时并行推进 **M4→M5**，M6 按产品需要启用。

### M0：冻结可复现的基线和验收样本

**任务**

1. 用现有 [`audit:upstream`](../scripts/audit-upstream-alignment.mjs) 和对齐账本记录当时上游脚本、Server、扩展版本与 clean/dirty 状态；后续上游漂移要重新比较，不能照搬本计划行号。
2. 从当前 e2e fixture 和安全可重置页面建立最小任务集：长文、表单、下载、上传、iframe、跨 Tab、写入超时、手工接管。每项写独立的结果断言、初始化和重置程序。
3. 定义事件计数口径：`completed`、业务 `verified`、人工协助后 `verified`、假完成、结果未知、重复写入、耗时、工具次数、模型费用。分别报告自主和辅助任务成功率。
4. 为 Server/Userscript 的现有演示录制、Skill、未知写入、重复失败行为挑出最小行为 fixture，形成对应扩展测试，不把整个上游 65 个测试文件一次移植。

**验收**：同一任务可重复初始化；测试不使用真实账户不可逆提交；每个断言能在 Agent 不运行时由程序独立检查。此阶段只有基线文档/fixture，不声称性能提升。

### M1：通用写操作对账与无进展恢复

**上游可借鉴的实际代码**：脚本 `executeToolCall` 在派发前保存 `toolOperations`，对同任务 `running/needs_verification` 阻断新写入；主循环对连续相同失败在第三次发警告、之后停止，`wait` 类排除。位置见脚本约 L33075、L47500。扩展已有 [AppsOperationJournal](../apps/extension/src/features/apps/journal.ts)、`ToolCall.capability.replay` 和 [workflow.ts](../apps/extension/src/features/agent/workflow.ts) 的恢复，尚未见对应所有外部写入的通用操作日志。

**具体步骤**

1. 在 `packages/contracts/src/tools.ts` 与 `runs.ts` 定义操作回执与可恢复状态；列出各现有工具的 effect、幂等/对账方法、失败后动作。先支持 2–3 个代表性写入，例如页面提交、下载/上传、一个 Apps 写入，不先拦截所有现存工具。
2. 在 Dexie 的工具调用持久化边界增加 prepare/dispatch/settle 记录，与原 `ToolCall.idempotencyKey` 关联；派发前保存并复验 lease/授权，存储失败不得派发。迁移必须让旧 Run 可读取。
3. SW 重启或工具超时后：有业务对账器的工具尝试只读核验；无对账器标 `needs_verification`，用户确认外部状态前不自动重复写入。保留当前 `replay:safe/reconcile/never` 行为，不能把未知操作标成 safe。
4. 在 core/workflow 增加有界连续失败指纹与无进展信号，包含目标文档/动作/错误类型；页面时钟或广告 mutation 不算进展。重试前先扩大观察或更换策略；错误一直相同则停在可见的未完成状态。
5. UI 展示“等待结果核实”“已中断的写入”“建议先读取页面”及明确的继续/终止路径；用户接管后重新观测。

**验收**：派发前事务失败、取消、超时、SW 重启和回执丢失均不会自动重放未知写入；连续相同失败有一次策略切换机会后停止；合法翻页/等待流程不被误判。保留上游行为差分 fixture 与现有 recovery/Apps 用例。

### M2：业务后置条件与证据

**落点**：在 `packages/contracts` 增加 `TaskOutcome`；在扩展 `features/agent` 的服务与 [workflow.ts](../apps/extension/src/features/agent/workflow.ts) 终结路径做投影；在 Trace/任务状态 UI 展示结果。沿用现有 `update_agent_status`、工具消息、下载/文件/页面快照、附件/Artifact 引用。

**步骤**

1. 任务接纳时取得用户目标和候选成功判据，记录来源。简单读取任务可无后置条件；外部写入不自动从按钮名称生成“已成功”。
2. 首版做 3 类有证据的验收器：页面目标记录再读取、下载文件/Artifact 结构检查、研究资料数量/来源检查。验证器返回 pass/fail/unknown 和证据引用，不直接改写原始 ToolResult。
3. 证据关联目标文档和读取时间；导航/刷新/资料更新后重新判断是否过期。模型只负责解释复杂证据，程序决定何时证据不足。
4. 对可能已经提交的写操作，先走 M1 对账，再计算业务验收；不得用后置 LLM judge 替代外部状态检查。
5. 将 `verified/unverified/contradicted` 清晰显示给用户，同时保留 `RunStatus.completed/failed/uncertain` 的运行含义。旧会话缺 outcome 时显示“未验收”，不回填虚假成功。

**验收**：点击成功但数据未保存判为未达成；数据已保存而工具超时可经只读核验转为已证实；无目标或受限站点返回 unknown，不编造结论。Auto Steering 仅在证据许可下继续，不能覆盖用户 `awaiting_user`/暂停状态。

### M3：Skill 验证、复用与示范教学

**已有基础**：上游/扩展都有指南草稿、参数脱敏、`sourceKind`、`successCriteria`、发布、版本和静态验证；扩展 [state-tools.ts](../apps/extension/src/features/agent/state-tools.ts) 的 `record_result` 目前写最近一次结果与说明，缺少独立业务证据引用。演示录制已存 `skills/recordings/*.json`。

**步骤**

1. 从已结束且资料完整的 Run 或现有演示文件生成指南草稿，投影参数、前提、步骤、成功判据和缺失项；用户审阅后复用已有 `save_skill_draft`。生成器不能直接发布或把一次演示编译成持久全权限 JS。
2. 给 Guide/Script 增加独立 `SkillValidationRecord`，关联 `skillId/version/contentDigest/inputShape/validationRunId/outcomeId/evidenceRefs/checkedAt/siteScope`。原 `validation.level=structure_only` 保持原义；升级为“真实执行通过”须有 M2 outcome。
3. 版本或实现摘要变化时使旧验证失效；新页面路径/输入不在已验证范围时显示“未覆盖”，不强行判失败。旧版记录留作审计和回退。
4. 第二组参数受限试运行、重新定位后逐步执行；外部写入继续经 Dispatcher/审批。失败时把实际执行与指南步骤做差异分析，保存为候选修复版本，不静默覆盖。
5. 在会话 Trace、演示记录和技能设置中提供“生成草稿/编辑/试运行/查看验证证据”；用户局部示范后先确认页面状态，再继续原任务，防止重复提交。

**验收**：静态结构通过但网站任务失败时不能展示业务已验证；改指南内容后需重验；换参数成功才扩大验证范围；取消生成不改变原 Skill；录制包含的输入值、附件名/引用、页面临时 idx 不成为持久默认参数。

### M4：统一录制会话与共享 offscreen 宿主

**当前冲突**：[OffscreenClipboardService](../apps/extension/src/features/clipboard/offscreen.ts) 对既有 offscreen 也会在 finally 关闭；[offscreen/main.ts](../apps/extension/entrypoints/offscreen/main.ts) 只处理剪贴板。Chrome 每扩展/profile 同时只能开一个 offscreen 文档。现有语义演示录制是按文档 localStorage 状态，导航后暂停；它继续独立工作，不因新增录屏失效。

**步骤**

1. 引入共享 OffscreenHost：创建 promise 去重、用途租约、状态探测、只在没有活动租约且持久录制状态已结算时关闭。把剪贴板服务改成获取/释放租约；先单独通过其原有测试。
2. 定义 `RecordingSession` 与三个可选流（semantic、DOM、video）。启动、暂停、停止、取消的状态存入 Dexie；绑定 conversation/taskCycle、tab/frame/document 和用户选定范围。一时只有一段 tab 视频先作为明确限制，语义轨迹可继续跨页。
3. 将已有 `manage_skill_recording` 产生的步骤作为第一类语义事件，增加工具调用、运行事件和文档变更索引；不把原 64 KiB localStorage 结构直接扩成巨大录像载体。
4. 设计有界 batch/chunk、序号、ACK、缺段标记、持久 manifest 与 GC。可用 `ArtifactService` 保存小片段，但其当前 SHA-256 需一次读取整个 Blob；视频切片必须控制大小，并验证该服务的内存与 Archive 导出影响。
5. 修改备份/恢复、删除会话、按保留期清理与导出策略。默认会话 JSON 导出可只含索引与说明，是否包含大体积录像由显式选项控制；不能留下无主 chunk。

**验收**：录制期间剪贴板写入不关闭宿主；并发启动只创建一个 offscreen；SW 重启后根据持久状态和实际宿主状态对账；取消/删除/备份均无孤儿分块；未启动录制时不采集事件。

### M5：rrweb 按需采集与隔离回放

**步骤**

1. 固定经过测试的 `@rrweb/record`/`@rrweb/replay` 版本，构建期打包到扩展；仅对用户选定会话与页面注册监听。定义 DOM 遮罩策略、block selector 和资源采集上限。
2. 首版只做顶层 DOM/同源可达 frame 的最小范围与刷新分段；每段携带 `tabId/frameId/documentId/navigationEpoch`，定期 full snapshot，事件批次必须有顺序和缺失记录。
3. 跨域 frame 单独原型：验证在每个 frame 注入后通过扩展隔离消息聚合事件是否可行；若 rrweb 原生 `postMessage` 路径会向宿主页面暴露事件，不直接将它作为默认实现。受限 frame 明确显示未覆盖。
4. 回放 viewer 放在隔离的扩展页，禁用可执行脚本和真实表单；远程资源默认不主动抓取，缺失资源显示占位。Canvas 首版由视频补视觉缺口，不默认开启 `UNSAFE_replayCanvas`。
5. 在 Trace 中按工具调用、导航、用户接管跳时间点；viewer 显示脱敏、缺段、覆盖范围和实际时间偏差。

**验收**：导航前后可选不同片段；丢一个增量 batch 时回放标注缺段并从下一个 full snapshot 继续；密码/验证码/被 block 区域不写入 DOM 数据；回放不会对真实网站产生写入或意外网络请求。真实 Chrome 测导航、iframe、SPA、Shadow DOM 和页面性能，不只测 JSDOM。

### M6：用户触发的单标签页视频

**步骤**

1. manifest 增加 `tabCapture`，由明确的 UI 用户操作启动；在 SW 获取 stream ID，offscreen 使用 `getUserMedia` 取得流，以 `MediaRecorder` 有界分片写入 M4 存储。将 Chrome 138 下调用链作为 Chromium 原型先验证。
2. 视频、音频、麦克风分别控制；默认仅录可见 tab 视频。按支持情况选择 MIME/码率，记录 `track ended`、暂停和未封装完整片段。
3. 与 rrweb/语义时间轴对齐：记录 monotonic 与 wall-clock 锚点、分片序号、开始/结束事件；视频时间戳不直接等同于跨 frame `performance.now()`。
4. 提供进度、剩余容量、停止、预览与导出。不要将视频像素误标为已被 rrweb 的 DOM 遮罩处理；敏感页面可暂停或选择不录视频。窗口/全屏共享另立第二阶段，不阻塞单 tab 交付。

**验收**：在用户触发、导航、切 tab、停止、存储满额、关闭浏览器、SW 重启、offscreen 意外退出时行为明确；已保存片段可播放或明确标为不完整。视频时长、最终字节、内存峰值和同步偏差在真实 Chrome 中实测后确定正式默认上限。

### M7：上下文来源、长页与复杂 frame

**7A 显式 `@Tab` 与任务页。** Composer 提供当前窗口的可选标签页引用，提交时冻结结构化 `{tabId, documentId?, url, title, capturedAt}`；使用前核对 document 与授权。引用与会话的来源投影连接，不转成高信任指令。关闭或导航后提示失效/重新选择；不要从切换活动页推断用户改了引用。将现有 `createdTab`/借用页归属扩展到任务页集合，清理时只关本任务创建的页。

**7B 长页完整性。** 在现有 `loadedDomOnly` 和分页 `complete` 外增加 `coverageMode`、`stopReason`、扫描范围/时间/字数预算。用户/Agent 明确请求有界遍历时才滚动；恢复原滚动位置。虚拟列表与无限流只能声明达到的范围，不把“本次分页已完”说成“全站正文已完”。检验普通文章、内部滚动、虚拟列表、无限流、PDF、frame 和 Shadow DOM。

**7C 复杂 frame。** [trusted-input.ts](../apps/extension/src/features/page-control/cdp/trusted-input.ts) 目前拒绝 `frameId !== 0` 的 trusted CDP 路径；先用高频嵌入表单/富文本测试定位真实失败，再按 OOPIF target、frame 坐标与命中验证逐项扩展。synthetic frame-safe 操作继续作为既有路径；不假设所有 frame 都能 CDP 真实输入。

**验收**：三页对比能追溯引用；旧 document 的元素编号不能用于新页；长页报告可解释遗漏；典型 iframe 中输入确实被页面接受且结果核验通过；任务结束不会关闭借用页。

### M8：外部 Agent 入口和任务标签管理

当前 [Remote Control](../apps/extension/src/features/remote-control/coordinator.ts) 通过 Server 接受 `agent.run/agent.steer/tab.open_run`，这是任务级协议；[Native Companion](../apps/companion/src/index.ts) 是扩展调用本机能力的 host，不是已存在的任意外部 Agent HTTP 工具服务。

1. 先提供本项目自己的 CLI/Skill 适配已有 Remote Control：提交任务、查询状态、取消、读取有限结果/Artifact；保留 Server 鉴权和 clientId/会话选择。协议版本不兼容给出明确错误。
2. 若真实使用场景要求外部 Agent 每一步自己规划，再在单独版本提供受限的 read/snapshot/screenshot/navigate 等逐工具入口；所有调用仍经 ToolDispatcher、目标绑定、权限和审批。外部调用者不能直接透传任意 CDP、Cookie 或脚本执行。
3. 为任务页面集合显示 `created/borrowed/reference-only`，用户可保留研究结果页或清理本任务创建页；服务端任务关闭页继续受 `createdTab` 条件约束。
4. 文档、CLI 参数和 Tool definition 尽量由同一 contract 生成；MCP 仅在 CLI/HTTP 路线稳定后作为 adapter 评估。

**验收**：受限读取任务可从外部提交到当前浏览器、取消生效、Worker 重启后状态一致；越权 tab 或跨会话资源拒绝；上传/下载产物有可消费的 Artifact 引用；借用页不被远程清理误关。

### M9：失败现场、回归样本和成功率比较

1. 从 M1/M2 的失败轨迹、M5 录制片段和 M3 技能试运行生成**候选样本**，用户/开发者审阅后脱敏、标注预期下一步和验收条件。`rrweb` 回放仅用于观察，不承担网站后端反事实执行。
2. 分三层测试：纯感知定位 fixture、工具恢复/故障注入、可重置网站端到端；每层报告自己的覆盖，不把一层通过推广到另一层。
3. 对比“当前扩展基线”和启用各项改进后的同任务集。若可固定模型/预算，再做 Kimi 产品对比；不能固定时报告为成品配置比较，不归因于单一架构。
4. 记录自主验收通过率、辅助后通过率、虚假完成率、未知写入/重复提交、p50/p95 时间、每成功任务工具/模型成本、技能换输入和改版后的通过率。样本数、任务分层与不确定区间一并保存。

**验收**：新机制必须至少在一类预先定义的任务上显示改进，且无严重副作用回归；无法证明收益的工作包保留功能价值结论，但不声称提高成功率。

## 5. 跨模块约束和迁移顺序

| 约束 | 实施要求 |
| --- | --- |
| 数据迁移 | 每个新增 Zod 严格字段先设兼容读取/default 或新表，写路径最后切换；旧备份 v2–v6 导入继续可用。新增 recording/outcome/operation 表后更新 Dexie 版本、Portable Backup、会话导出、删除/GC 与 Archive 差分。 |
| 秘密与内容 | 语义输入值参数化；rrweb DOM 遮罩、截图/视频像素处理彼此独立；默认模型请求只取必要脱敏摘要。HTML/录制资源视为不可信。 |
| 授权 | 录制由用户主动启动，tab 视频由浏览器允许的用户手势触发；自动化网站写入仍经原 ToolDispatcher，不因技能、录制或外部 Bridge 获得额外授权。 |
| 重启恢复 | SW 内存只是缓存；Run、录制 session、chunk、操作日志各有持久权威。offscreen 实例、MediaStream、页面监听在重启/导航后需探测与对账；无法续录时记录中断段。 |
| 并发 | 现有最多 3 项的连续只读工具批次保留；新增读取若会滚动/改变共享页面状态，不标为并行安全。写入按资源/业务对象冲突串行，不只按 tabId 判断。 |
| 大文件 | 现有 FileSystem 单文件上限 30 MiB、录制语义 localStorage 64 KiB；视频用有界 Blob chunk 和 manifest，不把整段录像写成单个 FileSystem JSON/消息附件或传过 runtime base64。 |
| 发布边界 | 新能力独立 feature flag/设置，先真实浏览器小范围验证；`upgrade.md` 只在对应实现落地时记录，研究计划本身不冒充已升级功能。 |

## 6. 每批交付的检查清单

1. **差分**：重新读取上游当前源码与 `git status`，确认正在实现的行为上游是否已变；更新本计划对应基线/相关 `alignment.md` 条目。不能因上游版本同步推断等价。
2. **合同与存储**：Zod、迁移、旧记录读取、归档/导出/删除、quota、权限与敏感字段；跨进程消息只传有界数据或引用。
3. **定向测试**：core/contract/storage/service/UI 各取与改动相称的用例；未知副作用和恢复加入故障注入。扩展测试从 `apps/extension` 运行，避免根目录混跑得到错误证据。
4. **Chrome 验收**：录制、offscreen、SW、`tabCapture`、OOPIF、UI 焦点与浏览器权限必须用真实 Chromium；JSDOM 只能证明局部逻辑。受限真实站点任务使用可重置账户/夹具，不碰不可逆生产写入。
5. **完成条件**：功能行为、失败路径、可观测证据和用户提示都验收后再开启默认设置；报告已验证与未验证的真实浏览器/外部服务边界。每批功能落地后更新 `upgrade.md` 和必要的 `qa.md`。

## 7. 需要在实现前作出的产品决策

这些不是本计划编写的阻塞项；实施到对应批次时应给出默认选择并用真实数据校准。

| 决策 | 暂定默认与原因 |
| --- | --- |
| 录制入口 | 与现有 `manage_skill_recording` 并存；新 DOM/视频录制从可见 UI 明确启动，用户可选择仅语义、语义+DOM、再加视频。 |
| 录制范围 | 首版单任务、单主 tab；frame 逐项显示覆盖。跨 tab 仅语义关联，不自动扩展视频采集范围。 |
| 录制保留/配额 | 本地保留、显式删除/导出；具体时长、字节、chunk 大小由 M4/M6 实测定，不在文档里设未经验证的“最佳值”。 |
| 技能自动运行 | 指南按现有逐步工具与审批执行；参数化确定性 recipe 只先对读取或可对账操作开放。外部写入仍受原审批。 |
| 业务验收 | 首版只支持可程序核验的几类任务；不支持时明示未验收，避免假阳性。 |
| 外部 Agent | 任务协议适配先于逐工具 Bridge；是否引入 MCP 取决于真实调用方需求与协议稳定性。 |

文档中的文件链接指向此时真实源码，具体行号以重新搜索为准。既有 Kimi 调研是静态材料，Chrome/rrweb API 结论见[补充报告的一手来源索引](kimi-extension-followup-recording-agent-reliability-2026-09-28.md#6-证据索引与核查边界)。本计划未运行两款产品的对照测试，也未修改运行时代码。
