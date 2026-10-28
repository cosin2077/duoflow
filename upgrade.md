# Chrome 原生增强

## Mini HUD 显隐持久化

对齐上游 80582db（油猴 `miniHudOpen`）：Mini HUD 显隐从页面内存改为全局设置项（默认打开）。FAB/快捷键切换、任务入口打开与切入 mini 模式均先落盘再应用；保存失败回滚到持久化值并提示。刷新与其他标签页直接跟随持久化值，移除原页面内存的一次性自动打开（`miniAutoOpened`）。上游 `showMiniHud({focus:false})` 的不抢焦点语义在原生实现中天然成立（Mini HUD 无输入自动聚焦），无需额外分支。

## 0.83.0 扩展体验对齐

扩展版本与油猴 0.83.0 基线一致。首屏模板可编辑并跨页面同步；完整面板可调整透明度；Mini HUD 的位置和答案展开状态可保存、跨标签同步，并支持拖动与复位。自动执行沿用本次运行冻结的主 Agent 授权，扩展专有能力保留既有安全边界；首条消息立即提供本地标题，首轮模型回复后可在长任务运行中更新模型标题。页面内输入会把 Ctrl/Cmd 编辑组合键与粘贴事件留在扩展 UI 内，文件粘贴仍进入统一的附件流程；新建会话会复用当前标签页中真正为空的草稿。公共设置的局部更新只修改指定字段，避免一个控件覆盖其他已保存设置。当前完整验收范围及未验证区域见 [alignment](docs/alignment.md)。

品牌治理：以 `PageAgentFab.tsx` 的 idle 取景框 SVG 为唯一品牌源，旧素材已清除并有指纹审计禁止回流（2026-10-24 纠错与重生成，见[清理记录](docs/reviews/retired-branding-20261024.md)、[纠错复核](docs/reviews/viewfinder-logo-20261024.md)与[发布记录](docs/deployments/viewfinder-20261024.md)）。

本表只记录当前已有实现及其设计差异，不作为全量验收证明。运行证据见 [qa](qa.md)，功能覆盖见 [alignment](docs/alignment.md)。

官网在 `apps/website` 独立维护。经三轮多 Agent 交叉评审，演示已按当前 Chrome 扩展的“网页旁对话”结构重做，移除不对应产品的资料数据库、富文本编辑器和看板；支持预设指令、草稿复制、示例清单下载、具体操作批准/拒绝、重播及关闭/重开对话。同步真实权限名称、模型配置步骤、品牌分享图，改善双语窄屏、键盘焦点和说明对比度，清理旧展示样式。演示使用本地预设，不调用模型或执行真实任务。2026-10-24 完成品牌源一致性检查、兼容 favicon 与宣传片再生链同步，官网 1.3.0 已上线、下载扩展为 0.81.0；见[发布记录](docs/deployments/website-20261024.md)。评审、验证与截图见[三轮记录](docs/reviews/website-demo-3rounds.md)，构建与交付见[官网 README](apps/website/README.md)。官网验证不代表扩展全量对齐验收完成。

| 能力 | 原生实现与收益 | 仍需验证的边界 |
| --- | --- | --- |
| 默认注入与样式隔离 | document_start + Shadow DOM；保留站点 Service Worker/Trusted Types 策略；host 被移除可重挂 | 特殊网站、真实用户浏览器生命周期 |
| 浏览器级任务 | Worker 中统一 Workflow/Supervisor；IndexedDB checkpoint、租约、队列、停止冻结、恢复分类 | 非安全写入的具体业务对账；浏览器退出不持续运行 |
| Run 生命周期投递 | RunEvent 与快照统一在本库根事务提交后通知；回滚不推进游标，生命周期与远程任务订阅不继承受限事务 | 内存投递队列不能覆盖 Worker 在业务提交后立即退出的空窗；不保证 Hook 副作用 exactly-once |
| 导航文档绑定 | 工具等待与页面注册按 Run 串行核对文档，只绑定一次；忽略停止后的回执与旧导航 epoch，避免重复绑定中断页面启动 | 远程授权恢复失败继续返回原错误；跨 Worker 投递仍需独立恢复策略 |
| 首次使用与页面限制提示 | 官网及扩展首次引导提前解释 Chrome 网站数据和调试权限；侧栏区分内部页、商店、可识别 PDF 与尚未连接的旧页面，提供刷新或复制到普通网页对话的路径 | 权限弹窗措辞随 Chrome 版本变化；无法仅凭地址识别的 PDF 仍由连接错误兜底，未做真机验收 |
| 侧栏任务工作台 | 草稿、运行及选定结果保持目标；切换浏览页不静默换任务。导航为对话/设置/任务/源码四个直达 tab（不再有"更多"下拉），任务可就地新建/打开，模型首配与源码可直达，完整设置可展开宽页 | 浏览器内部页面不能运行 Agent；切换任务由用户显式选择 |
| 会话编辑入口交接 | 页面与原生侧栏可双向继续同一会话，先保存文本/附件、确认接收后提交编辑归属；不停止任务、不卸载页面执行器或全局隐藏其他会话 | 目标断连时恢复原归属；恢复存储失败时保留未决状态并提供“重试确认”。编辑归属按浏览器会话保存；补偿失败后 Worker 同时退出的复合故障不保证自动恢复原编辑面，已保存草稿仍可显式接管 |
| Main/Inline/Side Panel | 共享会话与草稿，多 UI 投影同一 Run；动作菜单利用 Shadow 根浮层和可组合模态栈，保持键盘焦点 | 已验关键 UI 状态，仍缺所有分支差分 |
| 操作指针 | 内部运行投影同步Main/Inline和当前owner；仅可信显式暂停停止当前run，普通输入共存；状态栏按视口定位并避让扩展入口，三秒内可撤销隐藏，保存失败恢复。待机或已停止时整层保持隐藏，不再先亮 4 秒再淡出；避让标题或面板时箭头与状态条一起挪走 | 0.79.3渐变光标/边缘光晕/双点击波纹、悬停关闭和缩减动态效果；真实用户浏览器仍待验 |
| 离线品牌 | 页面与工具栏/通知图标统一使用固定内嵌PNG及本机缩放，加载不依赖Server | 本机尺寸/hash/无外部请求已验 |
| Tab/Frame 管理 | Chrome tabs/tabGroups、跨源 executor、Document 绑定与持久子任务回填 | OOPIF、后台页、用户接管 |
| 可信输入 | CDP Input 生成浏览器事件，校验目标几何和敏感字段 | 网站/设备交互，不保证普遍绕过限制 |
| 截图、日志与源码 | CDP 全页截图、持续 console、HTML/JS/CSS/source map 采集及可撤销 overlay | 多 target、Worker、资源截断与真实站点 |
| 受控用户代码 | chrome.userScripts、MAIN/USER_SCRIPT、代码/Origin/revision 授权、Hook broker | 真实 Chrome 权限和撤权竞态 |
| 共享 Offscreen | 剪贴板和持久 Blob 下载复用租约式宿主 | 目前不是视频录制服务 |
| 会话 FileSystem | IndexedDB 分块、hash 校验、不可变 fileRef 历史版本；分支复制引用文件与当时路径版本 | 与上游可变旧 fileRef 语义不同，已在 fork Oracle 中显式比较 |
| FileSystem 列表/搜索 | 直接子项/递归、目录、授权过滤、分页；保留可见 total 和更完整预览 | 管理 UI 仍为扁平文件列表；预算计量存在原生差异 |
| 共享资料与 memo | global/site/task namespace、revision、事务锁；脱离网页 GM 存储 | 真实跨标签竞争与双向归档 |
| 研究标记 | 持久 Annotation V3/翻译/Inline 锚点，刷新恢复与同组顺序重试 | 不沿用上游 20 条内存锚点投影限制；真实页面几何需复验 |
| 选区异步归属 | Inline 创建、启动及 /new 回执按视图代次隔离；翻译区分来源页与查看页，重复段落按位置隔离任务与记录，显式跨页重开与重试继续接收自身结果 | 关闭或换页后结果仍保存到原位置；hash 导航保留当前卡；不保证跨 Worker 的结果写入顺序 |
| 会话搜索 | debounce、可取消扫描、每批 100 行，保留全部命中 | 与上游 100 条正文命中上限有意不同 |
| 设置控件与输入恢复 | 所有下拉统一为自绘 combobox，支持键盘检索、方向键、Esc/Tab、外点关闭与 Shadow 根浮层；密钥显示按钮独立布局，AnySearch 可显隐且无需删除按钮；数字越界留在字段内提示；草稿读取失败保留编辑区并可重试 | 新 profile Chromium 与本地回归可验证这些路径；不代替用户已安装构建和真实模型服务验证 |
| 设置持久化 | Chrome storage 全局/站点配置、显示高级、跨 UI 同步、失败回滚；语义未变化的回执不重置编辑中的 Provider 草稿 | 归档/外部恢复仍有验收项 |
| 执行轨迹 | IndexedDB实际请求/聚合响应、分类压缩JSONL ZIP、有界DOM/鼠标/网络、原件资产去重；最新正文下载与唯一源沙箱预览 | 默认手动启用请求记录；录制v3输入定义/有序引用/透明gzip，最新请求完整展开；DOM摘要及录制完整性不证明业务成功 |
| 可选本机与服务 | Native Companion 受控文件/工具/TTS；Server 租户、Archive、Remote/OAuth/VPS | 真实服务与账号；当前 Server 不提供 agent_home_v1 |
| Markdown 安全与可访问性 | 共用 React/GFM 表格呈现，CommonMark AST 只改表格码跨度；稳定组件保留流式更新时的滚动/焦点；列标题 scope 与键盘横向滚动 | 多 backtick、引用/列表代码容器保留 CommonMark 正确语义，不复制上游简化 parser 的缺陷 |

## 0.83.0 停止语义与设置控件修复（2026-10-28）

1. **审批暂停时可停止**：运行停在工具审批时没有活跃执行器，旧实现直接返回 `NOT_FOUND`，面板显示「请求失败，可以重试，或查看详情排查原因」。停止改为识别待审批运行并中止；批准与停止同时发生时，若 `resumed` 或紧随的 `tool_planned` 因运行已 `aborted` 失败，不再把内部 `RunTransitionError` 抛给界面，并把该调用记为 `uncertain`。
2. **重复停止幂等**：同一运行的停止复用同一 promise；首个停止已把运行转入终态时，迟到的停止按成功返回，避免按钮长时间停在「正在停止」。仍有待填组件时保持原语义，先取消组件再结束（已结束任务的待填表同样会被取消）。
3. **侧栏会话级审批可用**：会话级审批此前使用剥离了 `documentId` 的派生 sender，导致「本会话许可」恒为 `PERMISSION_DENIED`；改用原始 sender 的文档身份，target 覆写只允许原生侧栏与 `/sidepanel.html`。
4. **站点图钉可点击**：通用按钮 `:active { transform: translateY(1px) }` 覆盖了图钉的 `translateY(-50%)` 居中，按下瞬间按钮下移约 17px，`pointerup` 落在父容器上。改为 `top: calc(50% - 16px)` 居中，不再依赖 transform。
5. **联网搜索设置不再重叠**：`联网搜索` fieldset 误套两列 `.wa-field` 网格，单选、地址、Key 与「测试搜索」互相压叠。改为单列布局，恢复单选可见性，「测试搜索」保持左侧自然宽度。
6. **停止后的工具轨迹收口**：停止把运行转入 `aborted` 后，该运行下仍处于 `planned`/`approved`/`dispatched`/`acknowledged` 的工具调用在数据库里记为 `uncertain`；执行轨迹按运行结果把从未派发的步骤显示为「未执行」（停止结束写「任务已停止，这一步没有执行」，其它终态写中性的「这一步没有执行」）、已派发但没有结果的显示为「结果待确认」，不再留下一个永远不会落定的「待执行／执行中」步骤。审批暂停时被停止的运行还会补上缺失的 `runOutcome`，否则轨迹不认识这次停止。
7. **自定义 Tool 与 Hook 文件权限**：UI 保存的全局 Tool 在授予脚本访问后的新运行中可被发现执行；Hook FileSystem 二进制写入仍需精确授权，模型参数里的 `contentBase64` 在入队前剥离，只有 `source=runtime` 的 `write` 会合入内容。

## 任务、文件与结果增强

| 能力 | 原生收益 | 验证边界 |
| --- | --- | --- |
| 独立监控 | 持久runtimeTasks与Chrome alarms；主Agent结束后观察，Worker重启恢复；事务命中与一次通知 | 浏览器关闭不持续执行，归档恢复暂停，不重启终态 |
| 文件原件 | 完整字节/hash、不可变fileRef与上传；Hook/特权工具分块readBytes/stat/path、会话授权及撤权 | 与上游部分可变旧引用有意不同 |
| 输出恢复 | 主Agent最多两次临时恢复，steer/queue优先，截断参数不派发 | 子Agent不恢复，真实流异常不重放 |
| 视觉 | 主模型优先内联；显式分析或已知无视觉能力时使用辅助模型，要求完整输出 | 真实Provider未验 |
| Frame/导航 | 精确frame模拟动作标synthetic/untrusted；顶层CDP可信；DOM就绪与最新Run目标守卫 | 子frame坐标CDP拒绝，本机iframe不代表完整OOPIF |
| 独立业务核验 | TaskOutcome重新读取页面/完整文件/Prompt/研究结构，条件与核验代际CAS、超时unknown、证据来源/时间和最近20次历史进入ZIP/分析/回放 | 仅声明条件；模型completed不作证据，研究结构不证明事实真伪 |
| 文件对账 | 文件内容/版本/确切回执同事务，最终只读持久租约fence与revision CAS；Worker恢复按run/call/task和输入指纹只读核对 | 仅FileSystem/create_file；不覆盖任意表单或远程业务写入 |
| 中断回执 | 恢复关联内部调用ID；中断调用投影同时校验Provider ID和工具名，仅返回确切结构化调用及终态回执 | 缺内部ID不补投影；模型复用调用ID不能借旧任务结果，中断正文不作执行证据 |
| Skill证据 | 实际加载的指南版本/hash/参数名与Run绑定，TaskOutcome关联独立核验 | 指南加载不代表步骤成功；不保存参数值，不用模型record_result证明成功 |
| 会话模型 | /model查询/切换/清除，主面板与Inline共持久会话，当前Run/恢复冻结、下次生效，晚回执不清新草稿 | 依赖Provider实际支持模型；空闲窗口按下一模型估算 |

## 独立管理与运行增强

这些能力从0.77.1引入，已集成到main的当前构建；最新证据见qa。

| 能力 | 原生实现与收益 | 验证边界 |
| --- | --- | --- |
| 独立资源管理 | Chrome storage串行CAS与IndexedDB事务；Tools/指南/Prompt分域，存量工具保留可管理；同名不同域删除隔离 | Scripts/callable及五分区UI已验本机真实扩展链路；完整区域差分仍需补齐 |
| 源码编辑保护 | Acorn AST而非求值/猜词法；精确字面量与模板/计算键遮蔽，未知动态键拒绝导出；版本绑定精确回写与完整fileRef分页 | 不是任意数据流的秘密证明，真实用户代码待验 |
| 原生流生命周期 | Chrome background Fetch直接读取SSE，发起取消后立即释放reader；保留实际EOF末帧，支持空白DONE与扩展元数据；工具参数片段刷新生成进度但完整结束前不派发，中断不重放；轨迹包装保留响应回调 | 三种Provider的本机MV3/HTTP终态、取消与零重放已验；真实Provider完整网络合同待验 |
| 执行与存储 | 持久消息/未执行诊断脱敏，可信session保留原参数；稳定SHA兼容Chrome键重排；批准执行持lease、停止signal与终态回执 | 当前run工具定义保持冻结；下一run启停生效 |
| 可调用脚本 | 固定call_script入口支持同run新增调用，USER_SCRIPT复用网络/文件/工具broker；源码版本/文档审批、父owner、注入signal/generation/最终guard | 已验同run/旧审批/nested/编辑器/协作停止/超时，Archive元数据回归通过；完整新版本验收未完成 |
| Memory管理 | Chrome storage正文/索引同snapshot及事务CAS，旧结构化IDB记录联合发现；精确版本编辑/启停/删除、长正文完整fileRef、stale编辑拒绝、inactive运行时过滤；兼容配置与归档 | contains跨两后端独立提交，失败给准确部分回执；历史hostname作用域保留，端口多来源冲突拒绝；真实账号/全区域差分未验 |
| 任务用量 | request checkpoint先持久化，继续/刷新保持任务周期，旧未知用量不补零；idle估算不调用辅助模型 | 真实Provider账单口径待验 |
| 面板与弹层 | visualViewport最大化不覆盖持久尺寸，Shadow根栈顶Esc/IME保护；设置Esc失焦后确认，全局不再提醒待真实保存回执，基础设置页让位弹层而不抢焦点 | 本批有页面/真实options/刷新和严格设置视觉证据；全UI状态差分未完成 |
| 长内容状态 | ResizeObserver、视口进入及图片load重测长消息，异步Markdown表格保留显式折叠与刷新状态 | 实际60行表格隐藏/刷新/展开已验；全部消息/阅读卡状态差分未完成 |

## 保留的产品约束

默认全站注入、内部用户优先、不以商店上架作为首阶段门槛；Chrome 保护页面和授权边界仍需遵守。原生增强允许改变实现机制和明确记录的语义，不自动放弃上游功能/UI 验收。

## 计划中的增强

通用外部写入对账、统一semantic/DOM/video session、rrweb、tabCapture 视频、显式 @Tab 来源、外部 Agent 入口和成功率对照都仍有缺口。详细依赖与验收见 [M0–M9](docs/research/kimi.md)，不在这里累计实现流水账。

## 可信输入与OOPIF可靠性推进

原生输入前将自有指针移到操作目标，避免状态条遮住业务控件；输入只允许可编辑且非敏感的计划控件。可信点击后、浏览器selectAll编辑命令后分别验证实际焦点，文本回执不确定时禁止自动重放。按Tab串行派发输入序列，取消后的排队操作在派发前拒绝，页面工具透传取消信号。

跨站iframe由Chrome Target类型iframe证实为OOPIF；精确frame执行、Worker停止后复用和重载后旧document拒绝已有实际Chromium证据。子frame动作仍为synthetic/untrusted，未将其误称可信CDP输入；真实用户登录态和完整区域行为尚待验收。

## 通用图片资产交付

工具返回上游`resultType:"asset", kind:"image"`时，扩展将Data URL或HTTP图片导入本地Artifact，复用会话中的图片预览和下载；历史和模型正文保留filename/bytes/artifactId/saved等元数据，图片字节不进入模型上下文，且不自动变成模型图片附件。HTTP请求不带登录凭据或referrer，不跟随未声明的重定向；页面工具、用户脚本和call_script保持各自connectOrigins授权范围；call_script的ok/id/revision/result包装原样保留。匿名MIME响应可按PNG/JPEG/GIF/WebP/BMP/AVIF/SVG签名识别。

沿上游20MiB序列化上限，图片原件最多15MiB，并按实际流量计量、取消超限读取。保存/导入失败明确标为交付失败；交付超时或中止保留toolReturned和retryRecommended=false，不把它解释为原生成操作尚未发生。run_js同时传递完整Chrome文档身份、取消信号和注入前租约检查，持久注册前后核验取消/租约/授权，失效只清理本次脚本id；普通文本保持既有200000限制，合法图片协议的传输单独放宽至20MiB。

## Apps准备与精确审批

操作先完成只读prepare，冻结参数、目标、期望版本与变更摘要，再展示到审批卡。准备结果绑定连接epoch、Run/Call与10分钟有效期，持久化到已有操作日志；Worker恢复后使用同一准备结果，execute继续复核外部目标版本及执行租约，不重新prepare改变已审批目标。精确grant签名覆盖参数和approvalContext。拒绝、停止与过期只取消未派发准备，运行中或结果未知的外部操作保留只读对账入口。

## 通用截图结果

自定义/服务工具与call_script可返回resultType:screenshot；扩展把图片导入Artifact，高清展示与模型图可分开保存，坐标比例/空间/元素原点保持有界元数据。当前任务使用模型图片附件，新任务的历史截图不再重复注入图片；无视觉模型使用现有辅助视觉解读或明确降级占位，后续识别到无视觉也可为当前工具截图补描述。工具结果正文只保存元数据，模型图片通过独立附件输入；启用轨迹录制时仍遵循既有完整请求及脱敏/资产导出协议；资产图片仍只展示给用户，不自动提供给模型。

## 运行模式、配置与分页合同

主Agent只读与子代理委派分开处理：只读主Agent可读取当前页面与Storage，子代理维持明确资源授权。配置changes参数由运行时白名单生成，autoSteerMax对齐上游；site修改不污染全局，global查询不混入站点模型覆盖。配置写入保留逐次审批和提交取消/租约检查，runJsEnabled继续由用户的Enhanced Control及Chrome权限控制。

页面正文游标固定初次分页大小；归档按每页回执收集，错误页不写、重复游标及覆盖不全只报告部分结果，写入继承任务/调用身份和租约；get_page_text的持久合同保守禁止未知结果自动重放，避免重复归档。wait释放停止后的定时器，wait_for排除普通可见文本和禁用控件。Cookie缺回执保留未知结果、禁止自动重放；系统通知只报告已提交。

## 划词交互层级隔离与浮窗卡片拖拽保持

原生 Chrome 扩展依托独立 Shadow DOM 顶层容器，将 `.wa-page-root` 与浮动 UI 层级规范至 `2147483640+`，并在操作指针中建立多 UI 避让机制，消除原生层级与复杂宿主页面的叠放冲突。划词浮窗卡片（翻译卡片、Inline Agent）建立拖拽位置锁定与引用隔离，避免内部重绘或视口计算错误重置用户手动拖拽落点。

0.78.16—0.81.4 各轮实录已归档至 [docs/validation/history-upgrade-rounds.md](docs/validation/history-upgrade-rounds.md)，现状以本表与 [alignment](docs/alignment.md) 为准。
## 侧边栏（Side Panel）与多端输入框（Composer）一体化卡片重构

- **根容器样式隔离**：在原生 Chrome 侧边栏与嵌入式 UI 宿主中规范统一 `.wa-root` 根容器作用域，避免扩展独立页面脱离 Shadow DOM 宿主时 CSS Token 与样式脱落（防止原生 `<fieldset>` 边框及灰色按键退化）。
- **一体化输入卡片架构**：摒弃传统多元素分散孤岛框设计（上文本框+下独立浮动按钮），重构为类似 ChatGPT/Claude/Cursor 的现代一体化圆角卡片容器（`.wa-composer-card`），输入区无缝内嵌、底部操作工具栏（`.wa-composer-toolbar`）贴合卡片底部，集成了幽灵附件按钮（Ghost Attach Button）、微边框深度调研开关与圆角品牌主色发送组。
- **自适应聚焦与微交互**：全局支持 `:focus-within` 柔和外发光环绕卡片、悬浮过渡动效以及 Armed 深度调研模式的高亮态与微阴影，全面提升交互美观度与操作流畅感。
- **权限配置与默认联网统一**：联网搜索默认可用，无需单独开关；常驻盾牌入口用于「跟随全局设置、只读、按需确认、自动执行」，支持草稿预设和已建会话保存。单次深度调研保留独立、可见的研究图标按钮，仅在用户显式开启后作用于下一条成功提交的消息，避免与联网权限混淆。
- **操作按钮尺寸统一**：默认工具栏控件为 32px 高度、8px 圆角；原生侧栏在窄视口仍保持 32px。44px 触控尺寸只应用于页面内抽屉及触控界面，不因侧栏宽度小于 480px 而放大。

## 页面交互收尾与权限保存

- 侧栏选择会话权限时先创建并保存草稿，首次发送再启动该草稿；权限保存失败向用户显示，并读取可能已提交的会话状态。切换标签页或会话后，旧权限请求不覆盖当前界面；用户已操作后，旧初始化会话读取失效。
- 页面面板打开时保留宿主原有留白及样式优先级，关闭或卸载后恢复；宿主期间产生的新样式不被清理覆盖。窗口跨 480px 断点时，正文留白与抽屉滚动锁同步切换。
- 面板、悬浮球互斥显示；等待骨架和状态脉冲、菜单入场、开关及折叠过渡、指针避让与移动抽屉改善交互反馈。关闭过渡统一为 260ms，减少动态效果设置继续适用。
- 验证范围与交叉审阅结论见 [qa](qa.md)；这些原生交互改进不代表已同步上游后续提交或完成所有行为验收。

## Mini HUD 界面模式

新增全局设置 `uiMode: "full" | "mini"`（默认 `full`，全局生效、不做站点覆盖、Agent 不可写）。`mini` 时页面显示底部居中输入条与 FAB 锚定的答案区，与完整面板互斥；`togglePanel` 与全局快捷键按模式分发，运行中切换不中断任务、对侧状态保留。

答案区复用 canonical 会话，只投影 user/assistant 正文，`reasoning`、工具卡、notice 与系统提示不进入 HUD。答案区定位直接读 React 中的 launcher 坐标，FAB 拖动即时跟随——原生实现替代了上游 userscript 的 rAF 轮询；草稿从同一个 `draftController` 水合，不产生第二份真值。折叠为页面级内存状态，折叠期间新结论点亮提醒点，折叠控件移到答案区之外以保证折叠后仍可展开；输入条 Enter 发送、Shift+Enter 换行，运行中显示停止，另提供切回完整面板按钮。流光边框在 `prefers-reduced-motion` 下静止。

验证边界：未做附件、模型选择、会话列表、草稿跨表面同步、Esc 关闭；真实站点窄屏与深浅色视觉需手测。

## 同一标签页共享当前会话

页面面板与原生侧栏通过 `chrome.storage.session` 保存并同步每个标签页当前选择的会话；新建或切换会话后另一表面随之更新，Inline 新建不覆盖主会话。交接草稿后保留两个表面，并显示当前编辑位置，草稿锁继续生效。浏览器安装和实际交互尚未手测。

## 依赖安全升级（WP4-A WA-006,WA-042,WA-041，2026-10-28）

运行时与开发依赖同步修补，两个仓库（本仓库 `apps/server` 与独立服务端仓库 `web-assist-server`）都升到同一组版本：

- **fastify 5.12.1 → 5.12.6**：修补 5.12.2 之前的认证绕过（畸形 URL 进入封装的 not-found 处理器）、请求体替换、请求校验与头部校验绕过，以及需 ≥5.12.5 的 DoS。`fastify-type-provider-zod@7.0.0` 未改版本，对新 fastify/zod 仍兼容。行为变化：畸形百分号编码请求在进入鉴权生命周期前就被拒绝，返回 400 而不是原先可能落到 404；安全测试按 400/401/404 三选一断言，并强制要求受保护兜底处理器未被调用。
- **zod 4.4.3/4.5.4 → 4.6.6**（`apps/extension`、`packages/agent-core`、`packages/contracts`、`apps/companion`、`apps/server` 统一）：修补校验超大输入时的内存耗尽。升级后 `e2e/oracle/upstream.ts` 的 reader 空分支需 `as const` 才能保持判别联合收窄，属类型层修正，运行时不变。
- **vite 7.3.6 → 7.3.7、vitest 4.1.11 → 4.1.12**：开发依赖链修补。
- **根 `package.json` 新增 `pnpm.overrides`**：`fast-uri@3 → 3.1.9`、`fast-uri@4 → 4.2.3`、`vite → 7.3.7`、`source-map-js → 1.2.2`，处理传递依赖无法靠直接依赖声明修补的部分。

**新增回归测试** `apps/server/test/security/dependency-regressions.test.ts`（三组）：畸形 URL（`%`、`%ZZ`、`%E0%A4%A`、`%C0%AF`）× 未注册方法 TRACE × 无/错误/正确 Bearer 的组合不能触发带鉴权 preHandler 的封装兜底；真实 loopback 服务器上保持原始请求目标（不经 fetch 归一化）验证 `%2e%2e`、`%68ealth`、`%2f`、`%252e%252e` 与双斜杠变体一律 401/404，而正确 Bearer 下 `/health`、`/tools`、`/health/live` 正常 200；schema 数组上限与 HTTP 体积上限，10001 条超限 400、超过 `MAX_ARCHIVE_CHUNK_BODY_BYTES` 的 413。

**已验证**：两仓库 `pnpm audit` 与 `pnpm audit --prod` 均为 0 漏洞（基线 30 漏洞 / 9 high）；扩展仓库 `pnpm typecheck`、`pnpm test` 全绿；服务端仓库 `pnpm typecheck`、`pnpm test`、`pnpm build` 通过。API Key 仍以明文保存在 `chrome.storage.local`，未做静态加密，详见 [security](docs/security.md)。未做真机 Chrome 与真实 Provider 网络验收。

