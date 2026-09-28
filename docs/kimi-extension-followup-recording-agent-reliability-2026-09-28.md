# Kimi 补充调研：录屏、rrweb 与浏览器 Agent 成功率

日期：2026-09-28。承接 [主报告](kimi-extension-research-2026-09-28.md) 与 [发行包证据清单](kimi-extension-research-2026-09-28-evidence.md)。Kimi 对象仍是官方扩展 2.0.22；本项目对象为当前含未提交变更的工作树。本轮是研究与设计建议，没有实现以下新功能，也没有安装或执行 Kimi 扩展。

**结论：可以支持持续视频录制和 rrweb。更有价值的方向是把语义动作、DOM 回放、视频关键帧、业务验收和技能验证连接起来，让录制成为诊断与改进 Agent 的基础设施。** 当前证据支持这些方向的可行性，不支持宣称本项目已经比 Kimi 成功率更高。

## 1. 先澄清“完整录屏 / rrweb”

| 能力 | 记录内容 | 能解决什么 | 无法单独解决什么 |
|---|---|---|---|
| 语义操作轨迹 | 目标、动作、参数、文档身份、结果与证据引用 | 生成技能、解释失败、判断是否重复操作 | 无法完整还原页面外观 |
| rrweb 回放 | DOM 初始快照、增量变化、输入/鼠标/滚动等事件 | 复盘页面变化、按时间定位控件和失败现场 | 不是视频；不是任意网站的可交互副本 |
| 标签页视频 | 浏览器输出的 tab 媒体流 | 记录可见 canvas、动画等像素变化 | 不自动包含屏幕外内容、其他 tab、浏览器工具栏 |
| 窗口 / 屏幕视频 | 用户在共享选择器中选定的画面 | 多窗口演示、浏览器 UI、跨应用操作说明 | 选择范围外的内容不在录制内；受浏览器/系统/受保护内容限制 |

因此，“完整”必须声明范围，例如“这个任务标签页在这段时间的可见画面与可采集 DOM”；不能承诺“所有标签页、所有 iframe、DRM、浏览器 UI 都无遗漏”。全页长截图同样不是持续录屏。

Kimi 下载包里的录制确实包含 rrweb，但实际启用参数是 `maskAllInputs: false`、`recordCanvas: false`、`collectFonts: false`。[F01] 这说明该配置没有启用 canvas 录制，也没有启用所有输入统一遮罩；**不能进一步推断密码一定被明文记录**，因为 rrweb 另有密码默认遮罩及其他采集通路，需要分开审计。

上一轮将 rrweb 排为 P2，指投入顺序，并非技术上做不了。若本项目明确要做“失败现场复盘、用户演示教学、Agent 质量改进”，建议提升为 P1；视频保持按需启动，先支持单 tab，再扩展窗口/屏幕。

## 2. 本项目支持录制的具体方案

### 2.1 当前基础与必须补齐的部分

| 当前源码事实 | 直接影响 |
|---|---|
| manifest 最低 Chrome 138，已有 `offscreen`，没有 `tabCapture` | Chrome 116 起的 SW → offscreen tab capture 路线在版本范围内；仍需补权限与用户启动入口 |
| `capture/source.ts` 已调用 `getDisplayMedia`，取一帧后停止全部 tracks | 这是截图实现，不能称为已有持续录屏 |
| offscreen 入口目前只处理剪贴板；`OffscreenClipboardService` 在 finally 中关闭已存在或自己创建的文档 | 长期录制不能直接挂进去；剪贴板操作可能关闭共享录制宿主 |
| ArtifactService / Dexie 已有 Blob 内容与元数据存储 | 复用 artifact 体系，扩展 recording manifest/chunk 索引；不另造平行文件系统 |
| ArtifactService 创建时读取完整输入 Blob 计算 SHA-256 | 适合有界 chunk；不应把数小时视频拼成大 Blob 后再整块读取 |
| 已有 documentId/frameId/navigationEpoch 和工具轨迹 | 可把录制时间轴直接与真实操作、导航、失败关联 |

这些是静态集成条件；实际性能、画面质量、内存、崩溃恢复仍需原型与真浏览器验证。[F02–F05]

### 2.2 推荐结构：三路采集，共用一个任务时间轴

```mermaid
flowchart TD
  UI[用户启动 / 暂停 / 停止] --> RS[RecordingSession]
  RS --> SEM[语义事件与工具轨迹]
  RS --> DOM[按文档与 frame 的 rrweb recorder]
  RS --> CAP[用户触发 tabCapture / 选择共享画面]
  CAP --> OFF[共享 OffscreenHost + MediaRecorder]
  SEM --> TL[时间轴与覆盖范围索引]
  DOM --> TL
  OFF --> TL
  TL --> STORE[既有 Artifact / Blob 存储 + 有界 chunks]
  STORE --> VIEW[隔离回放与失败复盘]
  STORE --> SKILL[参数化技能草稿]
  VIEW --> CASE[经筛选的回归样本]
```

建议职责划分，名称只是设计示意，不要求建立这些同名文件：

- **RecordingSession**：状态与范围权威，关联 run/conversation，记录授权范围、暂停与中断原因。
- **OffscreenHost**：统一剪贴板、录制等用途的创建锁、租约和关闭决策；单个业务不能直接关闭整个文档。
- **FrameRecorder**：每个允许采集的 document/frame 单独管理，导航后登记新段，不能沿用旧 DOM 节点 ID。
- **RecordingStore**：顺序号、chunk 摘要、ACK、缺段、配额和保留期；接入现有 artifact 存储与清理体系。
- **RecordingViewer**：按工具调用跳转、显示缺失范围、隔离重建 DOM、同步视频和关键帧。
- **SkillDraftCompiler**：把示范整理为参数、条件和动作；业务上属于现有 Skill 体系，不在录制器内执行网站操作。

状态建议为 `idle → arming → recording ↔ paused → stopping → completed`，异常为 `interrupted/failed`。SW 重启后应向 offscreen 查询实际状态并对账；不能仅用 worker 内存中的引用计数判断是否应关闭文档。

视频 chunks 宜在扩展 origin 的 offscreen 内直接接入同一存储实现，runtime 消息只传状态和 artifact/chunk 引用，避免把大 Blob/base64 持续经过 SW。rrweb 事件按有界批次传送并确认，队列拥塞时记录缺失或暂停，不能无限占用页面内存。

### 2.3 视频通路

**单标签页优先**：用户显式点击录制入口 → SW 获得 `tabCapture.getMediaStreamId` → 发送到 offscreen → `getUserMedia` 消费 stream ID → `MediaRecorder` 分段 → 保存。Chrome 官方明确支持这条 Chrome 116+ 路线。[S1]

注意：

1. `tabCapture` 有用户触发约束；不能设计为 Agent 静默启动任意后台 tab 的录制。新增 tab 的采集资格需要独立确认，任务级授权不替代浏览器 API 的限制。
2. Chrome 每个扩展/profile 只能有一个 offscreen document；分离隐身模式有各自实例。[S2] 必须协调创建 reasons、功能状态与宿主生命周期，不能为剪贴板和录屏分别创建第二个宿主。
3. 窗口/屏幕使用 `getDisplayMedia` 的浏览器选择器。官方介绍了 `DISPLAY_MEDIA` offscreen 方案；用户激活、焦点和 picker 的实际触发链仍应做原型验证，不能假定任意消息转发保留激活。必要时由可见扩展录制页面承载。
4. 音频单独开关；tab capture 取走音频流后，若需让用户继续听到原声，须处理音频回放。不要默认录麦克风。
5. `MediaRecorder.isTypeSupported` 选择编码；以真实 chunk 大小和时间戳计量，不假设 `timeslice` 是精确时钟，也不保证每段 Blob 能独立播放。
6. 中止/崩溃后的已保存 chunks 可用于尽力恢复，但需处理容器封装、缺失末尾和可播放性；“落盘了”不等于“完整视频可播放”。浏览器关闭后媒体流不能无感续接。

容量仅作预算示例：若视频平均 2 Mb/s，10 分钟约 150 MB，不含音频与额外封装。这不是本项目测量值。应设置时长、总量、保留期，提供关键帧或低帧率模式，并处理磁盘不足。

### 2.4 rrweb 通路与真实边界

官方当前文档建议拆分 `@rrweb/record` / `@rrweb/replay`；扩展应固定经过验证的版本并打包本地资源，不在运行时从 CDN 加载代码。[S3]

- **按需注入**：仅用户启动的任务范围挂采集监听。已有 `document_start` 能力可复用，但默认全站注入不等于默认全站录制。
- **跨域 iframe**：rrweb 要在父页和各子 frame 都运行相应采集逻辑；仅顶层设置 `recordCrossOriginIframes: true` 不足以录到子页。[S4] 扩展权限、受限页面、sandbox、注入时机仍有边界。
- **跨 frame 传输**：rrweb 标准跨域方案会通过页面 `postMessage` 将事件传向父页，官方明确提醒父页/页面脚本能读到这些事件。[S4] 本项目应先验证通过扩展通道按 frame 聚合的设计，保留节点/frame 映射；这需要适配，不是一个已证实可无缝替换的参数。
- **Canvas/WebGL**：普通 DOM 监听不保证覆盖。rrweb 提供 `recordCanvas` 和采样方案；但扩展 isolated world 不等于页面 MAIN world，hook 页面的绘制/原型需要单独验证。视频可补充视觉证据，但不提供可操作节点。
- **回放隔离**：rrweb 的 `UNSAFE_replayCanvas` 会给回放 iframe 增加 `allow-scripts`、放开默认脚本执行保护。[S5] 首版宜保留隔离并用视频/关键帧补充，不能为“完整”直接对所有外部录像启用该选项。
- **Shadow DOM、字体和资源**：开放/封闭 shadow root、创建时机、字体/图片过期、跨源 CSS 会影响还原；应显示采集覆盖范围与缺失，不能统称全支持。
- **增量链**：有序编号、去重、周期 full snapshot、导航分段、缺段标记；丢失增量后从下一个完整 checkpoint 恢复，不伪装成连续完整回放。

统一时间轴至少记录 `recordingId/runId/toolCallId/tabId/frameId/documentId/navigationEpoch/sequence`，并记录各采集上下文的时间原点与接收时间。不同 frame 的本地相对时钟需要校准，不能直接把 `performance.now()` 当全局时间。

### 2.5 脱敏和模型输入要分层设计

这不是额外的形式性检查，而是决定“可以保存、分享和用于生成技能哪些数据”的产品行为：

- 语义层把具体值变成参数，例如“填写联系人邮箱”；默认不把私人邮箱写成技能固定值。
- DOM 层使用 `maskAllInputs`、文本遮罩、block selector 等策略；contenteditable、页面正文、链接参数等需另外覆盖。
- **DOM 遮罩不等于视频遮罩**。视频和截图包含实际像素，要么走独立遮罩管线，要么明确停止/暂停敏感段采集；识别不全时不能宣称已自动脱敏。
- 本地保存与发送模型是两次不同决策。整理技能优先发送脱敏语义轨迹和必要关键帧，按需扩展，不默认上传整段录制。
- 回放页面不能拥有原页面授权或执行真实表单。远程图片/字体仍可能发请求；离线资源包需控制来源、大小和缺失占位，不把任意 URL 变成后台无界抓取。
- 当前备份/导出应显式决定是否包含大体积录像，新增 artifact 类型/引用后同步更新备份、恢复和垃圾回收规则。

### 2.6 录制功能的验收应是什么

最低需要覆盖：刷新/跨源导航、SPA、frame 替换、打开子页、用户暂停后继续、剪贴板与录制同时使用、SW 被终止再启动、offscreen 意外消失、存储不足、stream ended、录制停止、缺段回放、录制导出后重开。

三类指标分别记录：DOM 事件连续性与覆盖范围、视频丢帧/音画同步/可播放性、语义动作与时间轴关联率；再测内存峰值、页面额外负担与每分钟存储量。只验收“按钮可以开始、视频能下载”不够。

## 3. 更值得投入的 Agent 提升：已有基础与真实增量

### 3.1 P0：把动作完成与业务成功分开

**当前证据**：本项目有点击效果观察，但语义不同：

- DOM 路径 `observeClickEffect` 观察 URL、元素签名或页面 mutation。
- trusted CDP 路径返回 `verified: "trusted-input-submitted"`，含义是输入已提交。
- core 在模型不再发工具时可以返回 `completed`；workflow 有可选 Auto Steering，最后转换 run 状态。

这不是已经确认的线上误报 Bug；它说明上述状态不能单独作为业务成功证据。[F06–F08]

**建议**：在既有 run 状态之外增加业务验收投影，例如 `verified / not_verified / contradicted / not_applicable`，并绑定条件、证据与文档版本，避免直接破坏原有 completed 的运行生命周期语义。

例子：

| 用户任务 | 不足的证据 | 合适的验收 |
|---|---|---|
| 保存资料 | 点击成功、出现 mutation | 重新读取目标记录，关键字段与输入一致 |
| 导出 CSV | 点到导出按钮 | 下载完成；文件可读；列名/行数/筛选条件符合目标 |
| 收集十条资料 | 输出一段流畅总结 | 数量、来源、去重口径与缺项说明可检查 |
| 提交预约 | HTTP 200 或 toast | 预约标识、日期/对象及后续状态符合要求；未知时不重复提交 |

验证器优先读 DOM、文件、下载记录或授权的业务结果。LLM 可解释和归纳证据，但不能用另一模型的“看起来已完成”替代事实。评价重点是降低**虚假完成率**，不只是增加一次 judge 调用。

### 3.2 P0：无进展检测与分类型恢复

现有 core 有模型重试、首输出/流空闲超时和总工具/轮次限制；workflow 有恢复、safe/reconcile/never、uncertain。它们不等于任务级无进展检测。[F09]

建议比较“业务状态 + 动作语义 + 目标身份”，不要只比较 DOM 哈希：广告、时钟变化不代表进展；同一个按钮在翻页流程中多次点击又可能合理。

| 状态 | 恢复策略 |
|---|---|
| 目标已过期 / 页面已导航 | 重新绑定与观测，再决定动作 |
| 点击被遮挡 / 控件尚未可操作 | 有界等待、查看遮挡或滚动后重新定位 |
| DOM 输入不被应用接受 | 先检查当前值与结果，再升级 trusted input |
| 同一步动作重复且目标条件没推进 | 扩大观察、换定位或规划路径；不能只增加轮数 |
| 写操作超时但可能已提交 | 先查业务记录，对账后决定；不自动重放 |
| 需要用户完成的阻塞 | 展示具体目标与接管状态；返回后重新观察 |

可以从“连续 2–3 次相同无进展动作触发诊断”开始做实验，但这个阈值不是研究结论；要按任务类别评估误触发。每次修复消耗独立预算，预算耗尽返回证据充分的未完成状态。

### 3.3 P1：感知通道选择，比统一发大截图更有效

Kimi 工具说明清晰地区分：`find` 找局部目标，`snapshot` 看可操作结构，`read_page` 读有界长内容，截图看外观；还支持部分动作附带后续 snapshot。[F10]

本项目已有 DOM、正文、截图和 CDP，不需要重做工具。增量是统一 observation 元数据和路由：来源、覆盖范围、截断原因、frame/document/revision、生成时间、后续可执行操作。

建议按问题选择，而不是永远按固定顺序：

- 普通表单优先结构化目标；长文章用正文读取；canvas/地图用截图定位。
- 多个同名按钮，补上容器/表头/最近标签上下文；不默认选择第一个。
- 动作可附带有界 post-observation，减少模型往返；仍保留变化稳定性和结果未知语义。
- 本项目已有图像转文字降级；图片摘要适合继续阅读，但不保证保留坐标。需要精确视觉定位时，应切换有视觉能力的模型或明确暂停该动作。[F11]

不要照搬 Kimi `find` 描述中“0 matches means text not on page”的强断言：AX 查询没找到，可能是未挂载、iframe、不可访问树覆盖等原因。更合理的是“在本次搜索范围内未找到”。

### 3.4 P1：集中改善嵌入页面、复杂控件与就绪判断

一个明确的本项目落点是 `trusted-input.ts`：`frameId !== 0` 会拒绝 trusted CDP 输入，提示改用 frame-safe actions。[F07] **这不代表本项目不支持 iframe**，而是不能把顶层 trusted input 能力推定到所有 frame。

可针对常见嵌入表单、富文本、文件上传、drag-and-drop 建立场景组，按实际失败频率决定顺序：

- 精确识别目标 frame/document；区分同进程 frame 与 OOPIF，对应 CDP target/session。
- 正确换算 frame、滚动、缩放坐标，命中验证仍需绑定目标身份。
- 区分“文档加载完成”和“控件已可操作 / 数据已渲染”。优先等待目标条件，不只等待固定时长或 network idle。
- 新旧文档交替、frame 销毁、用户插入操作时重新观测；trusted 输入前的命中检查不能被一次旧截图代替。

这部分实施复杂度高，应做几个真实代表性页面的受控验证，不能只增加 API 分支就宣布支持 OOPIF。Kimi manifest 或工具文字也不能证明它在这些场景全面通过。

### 3.5 P1：把 Skill 从“保存代码”提升为可验证工作流程

Kimi `run_saved_skill` 的核心价值是：参数映射后运行确定性 recipe，减少每次重新规划；失效时加载说明完成当前任务，并提示重新生成。[F12]

本项目已经有 StoredSkill、实现校验与执行工具。建议沿现有体系补齐：

`适用条件 + 输入 schema + 计划步骤/脚本 + 写入边界 + 后置条件 + 验证记录 + 版本`。

典型流程“读取筛选条件 → 搜索 → 检查候选 → 写入 → 读取结果”，可以分成：

- 确定部分走有类型参数的代码；模糊选择/异常由模型判断。
- 授权覆盖范围在执行端继承，不能把多个外部写入打包成“一个脚本”后绕开原有约束。
- 验证凭据至少关联 `skillHash/inputCase/validationRunId/assertions/evidence/verifiedAt`；改内容后旧验证失效。
- 验证范围必须可见：哪种页面、哪类输入、哪次运行通过；单次成功不是任意输入都可靠。
- 网站变化时先诊断、创建候选版本，在受限样本上验证后替换；旧版和验证记录保留。若本次已写入结果未知，先对账，不能直接回到“手动重跑”。

可以学 Kimi 的快速复用路径，但不应把“工具文案要求先验证”或“存储字段有 verifiedAt”当作强制验证机制已经成立。主报告已记录这一区别。

### 3.6 P1：会演示、能教步骤、能纠错

录制不必只服务“从零生成一个大技能”。一个更可控的产品流程是：Agent 卡在某一步 → 用户接管示范 → 记录这段局部行为 → Agent 确认页面变化与目标 → 继续原任务。

可进一步实现：

- 在时间轴选中一个错误动作，说明“这里应选择行尾菜单中的导出”，生成局部修复草稿。
- 将演示中的具体人名/日期识别为候选参数，用户在保存技能时审阅。
- 将演示和 Agent 原计划做差异解释：定位错了、等待条件错了、遗漏分支，还是站点行为变化。
- 保留用户接管前后的文档版本、操作归属和授权上下文，防止 Agent 把用户已经完成的动作再做一遍。

价值是减少用户重讲整项任务的负担。不能仅凭鼠标轨迹推断任意业务意图，也不能把一次纠错默默推广到所有站点。

### 3.7 P1：把失败记录变成分层回归样本

这是录制与 Agent 成功率最直接的连接：

| 回归层级 | rrweb/录制能贡献什么 | 还需要什么 |
|---|---|---|
| 感知与定位 | 指定时刻 DOM/图像、应命中的目标、覆盖范围 | 目标标注、版本匹配、脱敏样本 |
| 决策与计划 | 之前动作、观察、错误状态、应采取的下一步 | 预期策略、禁止重复的写操作、评分规则 |
| 工具恢复协议 | 故障发生时间与已有结果 | 可控制的工具 stub、持久化状态与故障注入 |
| 网站交互端到端 | 失败步骤与验收条件的模板 | 可重置测试站/业务 fixture，或授权真实测试环境 |

**rrweb 重建的是历史 DOM，不会恢复网站后端、事件处理器和任意 JS 状态。** 因此“能回放成功”不能证明 Agent 换一种点击方式会成功；也不能靠录像做任意反事实执行。

推荐失败后生成“可审阅的测试候选”，经筛选/脱敏后纳入离线集。在线真实场景单独测试。不要把原用户数据默认上传，或把一次偶然失败永久写成全局规则。

### 3.8 P1：增量环境上下文与证据失效

Kimi 的 `browser_environment` 提供当前页/任务页列表，声明实时状态覆盖旧状态，标题 URL 是数据而非指令；若和最近注入内容相同就省略。[F13] 可见调用路径是在 turn-start 注入，不能据此宣称每次工具执行前都刷新。

本项目已有 document registry、navigation epoch、revision、环境消息与消息信任封装。建议接入统一的“最新状态投影”，保留历史审计记录，同时明确：

- 当前有效文档与快照；已关闭、替换或退出任务范围的 tab。
- 当前模型可用能力与权限；已撤销授权不能被旧上下文恢复。
- 已完成的业务检查、待对账写入、当前目标和下一阻塞。
- 原始大结果存 artifact，可按需重取；压缩时保留来源、覆盖范围、关键证据与失效信息。

Kimi 对早期截图/大结果做省略值得参考；本项目已有 context budgeting/calibration，不必换压缩器。增量价值在“保留了哪些事实、哪些事实已经不能用于行动”，而非单纯少发 token。

### 3.9 P2：按资源冲突调度，而不是无条件并行

当前 core 的 planned calls 用 Promise.all 做规划，但 dispatch 是 for-loop 顺序执行；已有 sub-agent 和后台任务也不等于所有工具可以随意并行。[F09]

后续可将独立读任务并行，同一可变状态的写入串行。资源范围至少要考虑 tab/document、下载/剪贴板等共享资源、业务账号和待处理记录：两个不同 tab 可能修改同一个服务端对象，不能只按 tab 加锁。

读取也未必无副作用：会滚动的长页读取可能挂载内容、触发加载；必须根据实际 effect 分类。子任务返回来源和覆盖范围，父任务核对汇总；不重做子任务的相同工作。

评价是总耗时、冲突率、重复写入和每次成功成本。更多 agent 或更高并发本身都不是成功率提升的证据。

### 3.10 P2：从“失败反思文本”到可验证的站点经验

本项目 `failure-reflection.ts` 已会按站点/全局蒸馏经验、排除部分瞬态错误、清洗敏感内容、按 run provenance 去重。[F14] 不应再把“增加反思功能”列为缺口。

可增量加入：适用任务/站点版本、触发前提、来源证据、最近命中与成功次数、反例、过期时间。把“模型推测原因”与“运行证实规则”分开；收到反例后降权或暂停，而不是越积累越强。

例如“这个下拉框需真实键盘事件”必须限定控件/页面版本，并关联验证样本；不能推广成“此网站一律不要 DOM 操作”。衡量经验命中后的实际收益和错误规则干扰率。

### 3.11 P2：语义工具生态与协议一致性

本项目已有页面 runtime plugin bridge 和自定义工具能力。[F15] 进一步可以让受信任站点适配显式提供“查询记录”“填充草稿”“验证结果”等有 schema 的能力，减少对 CSS/坐标猜测的依赖。

新增重点是发现、版本、作用域、效果分类和输出证据；页面声明只是能力请求，不能自动提升信任或获得扩展权限。仍经同一 Dispatcher、授权与目标绑定。

对外 Bridge、内部 tool definition、Skill 文档和 UI 能力说明应尽量从同一 contract 派生，并协商版本与可选能力。这能减少“文档说有工具、实际运行版本不支持”造成的失败；主报告发现的 Kimi 公开文档与扩展版本差异，是需要避免的漂移案例，不等于已证实不兼容。

## 4. 建议优先顺序

这是以**可验证成功率与复用能力**为目标的排序；外部 Agent 平台接入等产品目标仍可另行排序。

| 批次 | 建议工作 | 首要验收 |
|---|---|---|
| P0 | 业务验收与证据状态；无进展检测与恢复分类 | 降低虚假完成、重复动作与未知写入重放 |
| P1-A | 统一 observation/环境有效性；针对高频复杂页面补输入能力 | 降低陈旧目标、感知错误和 frame 输入失败 |
| P1-B | 共享 OffscreenHost；语义轨迹 + rrweb；单 tab 可选视频 | 时间轴可追溯，剪贴板不打断录制，缺段诚实可见 |
| P1-C | 技能参数化、验证凭据、局部人工示范、失败样本集 | 换输入复用，修改后重验，现场可以转成回归候选 |
| P2 | 资源级并行、经验有效性管理、语义工具生态 | 控制成本与冲突，扩大可靠覆盖范围 |

这些批次有交叉，不应等所有录屏能力完成再改成功判定。若用户当前最需要复盘，可以先交付语义轨迹与 rrweb viewer；视频原型与 OffscreenHost 在单 tab 范围验证后再扩展。

## 5. 怎样证明“超过 Kimi”，而不是仅功能更多

先建立可重置、带独立验收的任务集，例如 8 类 × 每类 5 个任务 × 每项 3 次。这个 120 次只是起始实验设计，不足以证明对所有网页泛化。

类别应含：信息提取/长页、表单与校验、跨 tab 任务、iframe/复杂控件、下载/上传、刷新/断线恢复、页面改版后的技能失效、用户中途接管。任务环境、数据与许可必须可控，不能用真实不可逆提交试错。

比较分开进行：

1. **架构比较**：若双方支持相同模型配置，固定模型、预算、页面状态和任务输入，对比工具/恢复/验证设计。无法固定的部分明确列为混杂变量。
2. **成品比较**：各自默认模型与默认产品配置，比较真实用户结果，但不能把差异全部归因于扩展架构。
3. **本项目消融**：依次开关业务验证、无进展修复、技能和经验，看哪一项带来收益；在留出任务集上复测，避免只对自己训练过的示例变好。

至少记录：

- 独立验收通过率；首次/修复后成功率分开。
- 虚假完成率，并明确分母是声称完成的任务。
- 重复提交/额外副作用、每任务人工接管次数；辅助成功与自主成功分开。
- p50/p95 耗时、每个成功任务的 token/费用/工具调用。
- 中断恢复后的成功率；跨输入/改版后的技能成功率。
- 录制覆盖、数据缺段、性能影响。

报告样本数、失败分类、配对任务结果和不确定区间。仅看模型自评、run.status=completed、单次演示或录像“看起来顺利”，都不能支持超越结论。

## 6. 证据索引与核查边界

本轮重新读取本项目文件和上一轮保留的官方发行包格式化副本；只添加研究文档。没有做录制原型、产品单测、真实浏览器 E2E 或两款产品成功率对照。

### 外部一手资料

- [S1：Chrome 官方 Audio recording and screen capture](https://developer.chrome.com/docs/extensions/how-to/web-platform/screen-capture)：116+ SW/offscreen 路线、屏幕选择器、内容脚本导航会结束捕获。
- [S2：Chrome 官方 offscreen](https://developer.chrome.com/docs/extensions/reference/api/offscreen)：单实例、runtime 通信限制、reasons 与生命周期。文档目前包含较新 API/命名；实现仍需按本项目最低 Chrome 138 核实可用性，发现文档用 browser.* 不代表要迁移现有 chrome.*。
- [S3：rrweb 固定提交 guide](https://github.com/rrweb-io/rrweb/blob/5b08843faf9cb21c836613489ffd93d455f38181/guide.md)：采集/回放包、遮罩、checkpoint、iframe 与 canvas 参数。
- [S4：rrweb 固定提交 cross-origin-iframes](https://github.com/rrweb-io/rrweb/blob/5b08843faf9cb21c836613489ffd93d455f38181/docs/recipes/cross-origin-iframes.md)：各 frame 注入与 postMessage 数据边界。
- [S5：rrweb 固定提交 canvas](https://github.com/rrweb-io/rrweb/blob/5b08843faf9cb21c836613489ffd93d455f38181/docs/recipes/canvas.md)：canvas opt-in、采样、UNSAFE_replayCanvas 的隔离影响。

rrweb 本次固定提交 `5b08843faf9cb21c836613489ffd93d455f38181`。下载副本与 SHA-256 清单位于 `/private/tmp/kimi-extension-research-20260928/followup/`；这些是文档材料，未安装或执行其库。Kimi 包哈希、获取途径和许可见主报告。

### 本地证据定位

Kimi 文件简称 `K-bg` = `/private/tmp/kimi-extension-research-20260928/formatted/background.js`，`K-record` = 同目录 `record.js`；行号只适用于该固定格式化副本。项目行号对应本轮工作树，后续修改会移动。

| 索引 | 位置 | 支撑事实 |
|---|---|---|
| F01 | K-record 10138–10147 | rrweb 实际录制选项 |
| F02 | [wxt.config.ts](../apps/extension/wxt.config.ts) 11–32；[capture/source.ts](../apps/extension/src/features/capture/source.ts) 47–76 | 最低版本、权限与取单帧后停流 |
| F03 | [clipboard/offscreen.ts](../apps/extension/src/features/clipboard/offscreen.ts) 42–64；[offscreen/main.ts](../apps/extension/entrypoints/offscreen/main.ts)；[background.ts](../apps/extension/entrypoints/background.ts) 743 起 | 剪贴板独占式宿主生命周期与 adapter |
| F04 | [artifacts/service.ts](../apps/extension/src/features/artifacts/service.ts) 34–60；[database.ts](../apps/extension/src/platform/storage/database.ts) | 完整 Blob 哈希与既有存储 |
| F05 | [document-registry.ts](../apps/extension/src/features/supervisor/document-registry.ts) 3–22、112 起 | frame/document/navigationEpoch |
| F06 | [executor.ts](../apps/extension/src/content/executor.ts) 978–1022 | DOM 点击效果的观察范围 |
| F07 | [trusted-input.ts](../apps/extension/src/features/page-control/cdp/trusted-input.ts) 265–321 | 顶层 frame 限制与 trusted-input-submitted |
| F08 | [workflow.ts](../apps/extension/src/features/agent/workflow.ts) 2736–2765、3084–3100；[auto-steering-context.ts](../apps/extension/src/features/agent/auto-steering-context.ts) | Auto Steering gate、完成转换与 judge 输入 |
| F09 | [run-agent.ts](../packages/agent-core/src/agent/run-agent.ts) 242–391、574–665；workflow 3532 起；[tools.ts](../packages/contracts/src/tools.ts) 40 | 模型重试、串行 dispatch、恢复/replay 分类 |
| F10 | K-bg 2626、30429、30610–30684 | 后观察、结果截断与 find/snapshot/read_page 分工 |
| F11 | [multimodal-fallback.ts](../apps/extension/src/features/agent/multimodal-fallback.ts) 82–170 | 视觉不支持时描述/剥离图像 |
| F12 | K-bg 30496–30520；主报告 8.1 | recipe 快速路径、失效指引、当前 Skill 体系 |
| F13 | K-bg 31903、31971–32024；[runtime-customization.ts](../apps/extension/src/features/agent/runtime-customization.ts) 18–55；workflow 552 起 | turn-start 注入、去重/失效说明、当前消息信任边界 |
| F14 | [failure-reflection.ts](../apps/extension/src/features/agent/failure-reflection.ts) 27–73、89–160 | 现有反思、作用域、清洗与去重 |
| F15 | [page-runtime-plugin-bridge.ts](../apps/extension/src/content/page-runtime-plugin-bridge.ts) | 既有文档绑定的页面插件注册/注销入口 |

评价边界：设计优于某一静态写法，不等于运行效果已优于对方；未看到某段机制也不等于对方不存在该能力。这里列出的是可验证的改进路线，而非竞品性能排名。
