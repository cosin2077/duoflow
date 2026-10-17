# Chrome 原生增强

本表只记录当前已有实现及其设计差异，不作为全量验收证明。运行证据见 [qa](qa.md)，功能覆盖见 [alignment](docs/alignment.md)。

官网在 `apps/website` 独立维护：以 Attio 当前官网为参考重写为中性色、居中首屏、大幅产品工作台和功能切换，含产品/资源菜单、键盘与手机交互、CSV 示例导出；中英文、实际扩展下载/校验、安装/法律页面和兼容 germany 8790 的静态服务齐备。调研见 [Attio 参考记录](docs/research/website-attio.md)，构建与交付见 [官网 README](apps/website/README.md)。官网完成不代表扩展全量对齐验收完成。

| 能力 | 原生实现与收益 | 仍需验证的边界 |
| --- | --- | --- |
| 默认注入与样式隔离 | document_start + Shadow DOM；保留站点 Service Worker/Trusted Types 策略；host 被移除可重挂 | 特殊网站、真实用户浏览器生命周期 |
| 浏览器级任务 | Worker 中统一 Workflow/Supervisor；IndexedDB checkpoint、租约、队列、停止冻结、恢复分类 | 非安全写入的具体业务对账；浏览器退出不持续运行 |
| Main/Inline/Side Panel | 共享会话与草稿，多 UI 投影同一 Run；动作菜单利用 Shadow 根浮层和可组合模态栈，保持键盘焦点 | 已验关键 UI 状态，仍缺所有分支差分 |
| 操作指针 | 内部运行投影同步Main/Inline和当前owner；仅可信显式暂停停止当前run，普通输入共存；状态栏按视口定位并避让扩展入口，三秒内可撤销隐藏，保存失败恢复 | 0.79.3渐变光标/边缘光晕/双点击波纹、悬停关闭和缩减动态效果；真实用户浏览器仍待验 |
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
| 会话搜索 | debounce、可取消扫描、每批 100 行，保留全部命中 | 与上游 100 条正文命中上限有意不同 |
| 设置持久化 | Chrome storage 全局/站点配置、显示高级、跨 UI 同步、失败回滚；语义未变化的回执不重置编辑中的 Provider 草稿 | 归档/外部恢复仍有验收项 |
| 执行轨迹 | IndexedDB实际请求/聚合响应、分类压缩JSONL ZIP、有界DOM/鼠标/网络、原件资产去重；最新正文下载与唯一源沙箱预览 | 默认手动启用请求记录；录制v3输入定义/有序引用/透明gzip，最新请求完整展开；DOM摘要及录制完整性不证明业务成功 |
| 可选本机与服务 | Native Companion 受控文件/工具/TTS；Server 租户、Archive、Remote/OAuth/VPS | 真实服务与账号；当前 Server 不提供 agent_home_v1 |
| Markdown 安全与可访问性 | 共用 React/GFM 表格呈现，CommonMark AST 只改表格码跨度；稳定组件保留流式更新时的滚动/焦点；列标题 scope 与键盘横向滚动 | 多 backtick、引用/列表代码容器保留 CommonMark 正确语义，不复制上游简化 parser 的缺陷 |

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


## 0.78.16原生录制与交互

输入定义按会话和存储scope以SHA256去重，消息顺序和重复位置保留；定义/事件/物理占用共事务，瞬态中断有限重试。大定义可gzip，超过解码上限保留原文。ZIP包含inputs.jsonl与校验hash的离线展开脚本，最新请求仍返回完整body。待写队列按实际输入64MiB/单会话、128MiB/全局限额，耗尽明确停录；不影响Agent执行。Worker和跨站scope仍按各自所有权处理。

注解卡与锚点控件在hover/focus时保持，离开后延迟关闭；阅读结果拒绝非文字字段。Server0.23.0使用即时pull和严格body，删除waitMs兼容发送；取消意图在确认前重复投递。当前证据及限制只维护于[qa](qa.md)。

DOM快照排除操作指针等扩展自有控件，业务元素编号不受其影响；任务核验控件占独立行，消息区保持可用高度。FAB使用与上游相同PNG及图标常态1.16倍缩放。

Google/Drive按本轮要求仅验证逻辑：v3列表不请求不存在的etag字段，HTTP ETag用于条件覆盖/删除，缺失则拒绝写入；分页缺段或重复cursor拒绝据此选文件；授权读写队列和代际阻止断开/换账号后的旧授权回填，超限下载取消流。逻辑与mock证明不等于真实Google配置可用。

## 0.79.3会话交互

`ask_user`在Main/Inline消息内提供九类字段，`render_ui`提供Tab及set_text/cycle_text/copy/reset/submit白名单动作，纯文本且不执行HTML/CSS/JS。组件和非密码卡片草稿作为有类型的会话消息保存在IndexedDB，事务检查任务周期、请求revision和租约；提交只接续原任务一次，等待不保持模型请求或运行租约。表单草稿仅在页面内存，卡片非密码草稿可跨刷新恢复，Side Panel可投影会话。

密码创建时检查唯一可填写目标；提交先保存无原值意图，再由页面本地填写并确认文档、元素身份与填入结果。模型只收到provided/filled，密码默认值、草稿、复制来源和普通字段收集凭据均拒绝。新任务、停止、取消、分叉及备份恢复使旧组件失效；本地卡片动作不调用模型，任意后续业务工具仍按原审批规则执行。当前验证与限制见[qa](qa.md)。

## 可信输入与OOPIF可靠性推进

原生输入前将自有指针移到操作目标，避免状态条遮住业务控件；输入只允许可编辑且非敏感的计划控件。可信点击后、浏览器selectAll编辑命令后分别验证实际焦点，文本回执不确定时禁止自动重放。按Tab串行派发输入序列，取消后的排队操作在派发前拒绝，页面工具透传取消信号。

跨站iframe由Chrome Target类型iframe证实为OOPIF；精确frame执行、Worker停止后复用和重载后旧document拒绝已有实际Chromium证据。子frame动作仍为synthetic/untrusted，未将其误称可信CDP输入；真实用户登录态和完整区域行为尚待验收。


## 0.79.6反思与会话权限

`record_reflection`使用扩展独立IndexedDB表和原子事务，跨站共用200条/1MiB预算；同origin/会话完全重复的报告去重，取消/失租约回滚，损坏数据拒绝覆盖。工具参数历史、日志写入和设置导出均复用有界凭据扫描；日志不自动进入模型上下文、长期记忆或全量备份。与既有可选自动失败经验总结独立。

Main/Inline输入区提供跟随全局、只读、按需确认、自动执行。策略保存在canonical会话中，首次发送前也可保存而保留现有草稿；新任务的mode/fullAccess随Run持久冻结，显式选择不继承全局完全访问。跨实例接纳做事务版本检查，已接纳created也禁止改权限；Main/Inline拒绝旧UI快照覆盖已保存策略。真实点击方可改变授权，保存期间禁止发送，运行/压缩/Auto Steering禁改；使用既有菜单的键盘、Esc与焦点管理。验证范围见[qa](qa.md)。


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


## 0.79.7模型结果与发送操作

Main/Inline共用紧凑的停止/发送操作组；Inline停止与草稿独立，空发送不再触发停止。用原生fieldset及已有主题变量，支持焦点环、按钮分隔线和44px触控目标；运行中仍能发补充指令，停止中禁止重复提交。

llm_process公开回执保留状态与引用，完整值仅通过read_result读取。临时IndexedDB结果有30分钟有效期、单条2MiB/200条/总32MiB预算，Worker服务重建可读已保存结果；不进入备份，存储失败不冒充持久化成功。partial/cancelled保留已确认数据并避免覆盖用户output，输出提交复核租约。模型引用读取完整授权分页，range/重复ID在请求前校验；JSON片段分页保留筛选与偏移，失败条目可读。

create_file同名按调用ID隔离；图片Base64/Data URL保存原始字节，图片MIME与文件名不一致拒绝，FileSystem与Artifact后备使用同一解码合同。页面sourceRef复用完整授权分页；附件/capture来源检查当前会话归属，允许已交付的本会话生成产物，拒绝跨会话原件。服务中途被强制终止的完整任务恢复及真实Provider/Chrome视觉仍保留原验收边界。

## 划词交互层级隔离与浮窗卡片拖拽保持

原生 Chrome 扩展依托独立 Shadow DOM 顶层容器，将 `.wa-page-root` 与浮动 UI 层级规范至 `2147483640+`，并在操作指针中建立多 UI 避让机制，消除原生层级与复杂宿主页面的叠放冲突。划词浮窗卡片（翻译卡片、Inline Agent）建立拖拽位置锁定与引用隔离，避免内部重绘或视口计算错误重置用户手动拖拽落点。

## 0.79.8站点标签状态

原favicon保留并叠加静态角标，运行不再改站点标题；审批、待回复及完成/失败显示文字提示。扩展通过发送文档限定的后台读取处理跨域图标，复用当前Main/Inline持久交互与审批状态；补并行失败汇总、宿主动态favicon/title更新及晚到结果失效，不依赖油猴GM网络和动画定时器。

## 0.79.9—0.79.12运行权限与翻译

任务按钮以状态属性与轻量进度环反馈运行/审批，支持减少动态效果。最后选择的会话权限由原生存储队列记为新会话默认，首次运行/分叉准确采用，旧会话及已运行权限保持固定；分步保存失败可观察，旧表单不覆盖默认。普通翻译采用原生端口流式正文，发送文档鉴权/请求关联/并发频率/取消/旧预览隔离；搜索核实留在页面理解。翻译卡分节与局部排版，设置继续Shadow隔离并明确重置继承文字样式。


## 0.81.0 本页界面与独立运行

本页关闭由文档内存统一管理，React 界面、闭合 Shadow 审批层、自愈入口与操作指针共同让位；Worker 执行和持久会话继续，刷新恢复。设置确认等待全部队列保存，失败保持可重试，不新增持久关闭开关。

N3 FAB 作为原生组件接入统一状态快照，复用 IndexedDB 会话的待回复/审批/未读结果；保留独立键盘工具入口和空目录配置能力。位置保存复用有 Chrome 文档身份校验的公共设置路由，支持拖拽吸边、取消回滚与跨刷新恢复。忙碌 FAB 保持可点，面板层级覆盖其提示；窄屏保留44px工具按钮可见性。

站点标题/favicon增加 focus/pageshow 与克隆图标恢复；异步读取在前台失效。可调用脚本准备也受整体超时/取消控制，授权及时撤销，晚到准备不会注入，注入前复核租约。均沿用现有本地存储和权限边界，浏览器内主体不依赖可选 Server/Companion。

## 侧边栏（Side Panel）与多端输入框（Composer）一体化卡片重构

- **根容器样式隔离**：在原生 Chrome 侧边栏与嵌入式 UI 宿主中规范统一 `.wa-root` 根容器作用域，避免扩展独立页面脱离 Shadow DOM 宿主时 CSS Token 与样式脱落（防止原生 `<fieldset>` 边框及灰色按键退化）。
- **一体化输入卡片架构**：摒弃传统多元素分散孤岛框设计（上文本框+下独立浮动按钮），重构为类似 ChatGPT/Claude/Cursor 的现代一体化圆角卡片容器（`.wa-composer-card`），输入区无缝内嵌、底部操作工具栏（`.wa-composer-toolbar`）贴合卡片底部，集成了幽灵附件按钮（Ghost Attach Button）、微边框深度调研开关与圆角品牌主色发送组。
- **自适应聚焦与微交互**：全局支持 `:focus-within` 柔和外发光环绕卡片、悬浮过渡动效以及 Armed 深度调研模式的高亮态与微阴影，全面提升交互美观度与操作流畅感。
- **权限配置与默认联网统一**：Agent 原生具备默认联网搜索能力，将 Composer 右侧操作区的搜索图标替换为常驻的**会话权限配置入口（Shield 盾牌 ICON）**，可在侧边栏及所有聊天投影中直接唤起浮层切换「跟随全局设置、只读、按需确认、自动执行」，支持未建会话的草稿状态持久预设与已建会话的实时生效。



