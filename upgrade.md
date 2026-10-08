# Chrome 原生增强

本表只记录当前已有实现及其设计差异，不作为全量验收证明。运行证据见 [qa](qa.md)，功能覆盖见 [alignment](docs/alignment.md)。

官网在 `apps/website` 独立维护：以 Attio 当前官网为参考重写为中性色、居中首屏、大幅产品工作台和功能切换，含产品/资源菜单、键盘与手机交互、CSV 示例导出；中英文、实际扩展下载/校验、安装/法律页面和兼容 germany 8790 的静态服务齐备。调研见 [Attio 参考记录](docs/research/website-attio.md)，构建与交付见 [官网 README](apps/website/README.md)。官网完成不代表扩展全量对齐验收完成。

| 能力 | 原生实现与收益 | 仍需验证的边界 |
| --- | --- | --- |
| 默认注入与样式隔离 | document_start + Shadow DOM；保留站点 Service Worker/Trusted Types 策略；host 被移除可重挂 | 特殊网站、真实用户浏览器生命周期 |
| 浏览器级任务 | Worker 中统一 Workflow/Supervisor；IndexedDB checkpoint、租约、队列、停止冻结、恢复分类 | 非安全写入的具体业务对账；浏览器退出不持续运行 |
| Main/Inline/Side Panel | 共享会话与草稿，多 UI 投影同一 Run；动作菜单利用 Shadow 根浮层和可组合模态栈，保持键盘焦点 | 已验关键 UI 状态，仍缺所有分支差分 |
| 操作指针 | 内部运行投影同步Main/Inline和当前owner；仅可信显式暂停停止当前run，普通输入共存；状态栏按视口定位并避让扩展入口，五秒内可撤销隐藏，保存失败恢复 | 固定源状态及专属MV3关键链路已验，真实用户浏览器仍待验 |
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
| 执行轨迹 | IndexedDB实际请求/聚合响应、分类压缩JSONL ZIP、有界DOM/鼠标/网络、原件资产去重；最新正文下载与唯一源沙箱预览 | 默认手动启用请求记录；旧SSE/报告保留兼容读取，新录制不保存帧；DOM摘要及记录完整性不证明业务成功 |
| 可选本机与服务 | Native Companion 受控文件/工具/TTS；Server 租户、Archive、Remote/OAuth/VPS | 真实服务与账号；当前 Server 不提供 agent_home_v1 |

| Markdown 安全与可访问性 | 共用 React/GFM 表格呈现，CommonMark AST 只改表格码跨度；稳定组件保留流式更新时的滚动/焦点；列标题 scope 与键盘横向滚动 | 多 backtick、引用/列表代码容器保留 CommonMark 正确语义，不复制上游简化 parser 的缺陷 |

## 固定0.75.8新增实现

| 能力 | 原生收益 | 验证边界 |
| --- | --- | --- |
| 独立监控 | 持久runtimeTasks与Chrome alarms；主Agent结束后观察，Worker重启恢复；事务命中与一次通知 | 浏览器关闭不持续执行，归档恢复暂停，不重启终态 |
| 文件原件 | 完整字节/hash、不可变fileRef与上传；Hook/特权工具分块readBytes/stat/path、会话授权及撤权 | 与上游部分可变旧引用有意不同 |
| 输出恢复 | 主Agent最多两次临时恢复，steer/queue优先，截断参数不派发 | 子Agent不恢复，真实流异常不重放 |
| 视觉 | 主模型优先内联；显式分析或已知无视觉能力时使用辅助模型，要求完整输出 | 真实Provider未验 |
| Frame/导航 | 精确frame模拟动作标synthetic/untrusted；顶层CDP可信；DOM就绪与最新Run目标守卫 | 子frame坐标CDP拒绝，本机iframe不代表完整OOPIF |
| 独立业务核验 | 八类实际Chromium任务读取服务器状态/字节；504后只读核对与Worker重启单写 | 脚本化Provider验证runtime，不推定真实模型成功率 |

## 独立管理与运行增强

已集成到main的0.77.1构建，证据见qa。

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

独立业务 TaskOutcome、Skill 执行证据、通用写入对账、统一录制 session、rrweb、tabCapture 视频、显式 @Tab 来源、外部 Agent 入口和成功率对照都仍有缺口。详细依赖与验收见 [M0–M9](docs/research/kimi.md)，不在这里累计实现流水账。

## 0.77.1原生运行完善

- 输出预算与输入预留使用同一Provider配置；Gemini保持原终止原因和跨请求唯一工具ID。
- OpenAI两类输出上限字段仅按明确HTTP400拒绝切换一次，保持预算/session；上下文与图片恢复也遵守生成后不重放，校准重建请求预留工具/状态/附件固定开销。
- 工具发现记录存IndexedDB，绑定run/document/digest，解析后走真实目标的原审批；任务终态清理发现记录。
- 压缩在工具组提交后、批准继续和Worker恢复后刷新模型与UI边界；完整原文不删除。
- 自动overflow以持久原因/历史边界保存摘要工作，保留最新用户锚点；成功重建并复检完整请求，失败保留原文，Worker恢复复用已保存摘要。
- 被动网络观察独立MAIN document_start，Fetch响应不等待诊断采样；原件保持可读，采样限制5MiB/1秒/两并发。XHR原型/复用/timeout及WS/SSE生命周期保留，敏感诊断与残缺JSON不返回凭据；早期world握手、DOM/点击与资源清空有本机浏览器证据，完整区域仍待验。 读取/清空通过MAIN确认与水位同步，旧消息晚到不回填、清空后在途完成仍保留，确认失败保留历史。 现有页面持有的历史/水位经实际Worker两次停止与BFCache两次往返验证保留，新请求仍可采集。
- 网络观察保留可写但不可重定义的API描述符，带setter的accessor通过原setter包装和恢复；getter身份不稳定则保持原样，setter无法证明持有即回滚并省略观察；dispose只恢复仍由自己持有的包装；WS原型/借用发送按实际receiver归属，XHR正文不可读时保留状态码。点击selector优先ID并验证唯一命中，DOM/点击使用渲染文本，非HTML回退文本；输入值不进入点击诊断，消息仅接收顶层source。XHR失败区分error、复用清旧headers，SSE明确in，均为单列原生差异，完整区域仍待验。
- 控制台历史由页面保留500条，文档绑定快照在Worker重启后恢复；清空水位与物理文档前后复核保留新日志并拒绝旧回执，自有debugger会话经Chrome API证明后复用。原生32参数/20000字符限额与别名/异常保护另列差分，首参过滤及console receiver对齐固定上游。
- 图片输入恢复复用主请求预算/执行权守卫；Provider错误码与嵌套键值脱敏，HTTP错误body有界读取后取消不等待回执并释放reader。
- 软触发与硬发送上限分离；固定开销从转换后的完整请求计算，normal尾预算跨Worker保存，校准上下文估算与实际请求一致。本地预算来源标记不进入Provider协议。
- 内部运行结果隐藏于用户文件列表，Agent按授权fileRef仍可读取；弹窗复用统一焦点/Esc栈。
- Server握手证明沙箱已初始化，readiness覆盖沙箱，失败不转为宿主执行；真实Linux隔离仍需目标部署验收。


## 0.78.13校验增量

已独立审阅8dcf9ee的verify_js/verify_html变化。JS静态检查与实际sandbox普通script语法一致；错误监听桥证明启动后才允许成功，CSP拦截返回verification-unavailable；资源失败返回error。原生唯一源sandbox与网络禁用继续保留，验证失败不生成未启动页面的视觉preview。整体版本与会话轨迹增量仍待完成，证据见qa。


Script/Tool复用原生Acorn函数表达式与JSON Schema校验（含number/null/nullable、组合、pattern、局部引用）。无效create/update先返回具体字段/语法回执再审批，保存及执行前仍复核版本、源码恢复、租约和取消；call_tool按实际目标同样校验。循环引用按schema/输入进度检测、三态分支、无环结果复用和100000检查节点限额避免阻塞Worker；预算超限明确失败。存量Tool省略根type按object归一化，无效条目保留可修复诊断，Apps严格边界不变。run_now不使用过期版本，真实失败传播至外层；普通function、嵌套模板与尾注释可解析/执行/安全回写。


轨迹增量已随 `3e0d142` 合入 main `0ed8e21`：后台在真实 fetch 边界记录三类 Provider 的实际请求和物理重试；IndexedDB 同一读事务冻结会话快照，JSONL 分类 ZIP 流式压缩、原件资产按字节去重；最近请求由已保存 HTTP 正文下载，预览使用唯一源 sandbox/CSP。页面观察绑定物理文档、会话与真实工具 ID，只保存有界 DOM、可信用户鼠标/Agent 指针和网络概要。请求记录保持用户手动开启，诊断失败不阻断工具，Worker未决请求及缺失/截断明确标不完整，停录后不能误导出旧正文；业务核验、真实账号及完整区域验收仍待完成，证据只维护在 [qa](qa.md)。


网络恢复通过协议分组隔离暂不可读API，只重试原身份未变的失败槽位；ready握手不重入或叠加已成功包装，host替换后保留host控制。头部/clone/采样异常不改变原始请求/响应，并保留有界诊断；输入/可编辑区正文及含表单容器正文按最新上游排除，公开标签和结构保留。原生同源iframe消息仍按顶层source边界拒绝，与油猴的origin-only接收有意不同；完整网络区域、字节指标和真实目标验收仍待补，证据见qa。


网络轨迹在HTTP响应头到达时记录终态概要，诊断clone采样异步更新历史，不再把短任务的已到达响应误记pending。请求字节只表示可观察字符串的UTF-8编码量，响应字节只表示有效Content-Length声明；缺失/非法/未知省略，不当作零，不读取请求流来估算。流按连接和原活跃Run/工具记录双向消息次数与字符串字符数，非传输字节。原生error保留连接owner，实际close/owner结束/dispose释放，并补SSE.close单次终态；与上游error后重新选择owner的行为不同，已以固定源码差分和真实SSE自动重连登记。诊断clear不清除记录概要，采样晚到不重复入轨迹。


隔离网络参数消费候选：诊断不额外求值普通Fetch getter/对象转换，XHR保留全部参数与原生转换，未知method/headers显式省略；覆盖自定义iterator的unknown回执。仍有Proxy反射中断请求的P1，不作为main功能。Chrome webRequest在测试变体证明可无反射取得实际HTTP值，原生产品接线继续待完成，证据见qa。

主 Agent 五管理域提供显式“本会话允许”，许可绑定物理文档与审批界面；每次复用保留版本、预检、精确调用签名、租约及取消守卫。Chrome session 存储支持 Worker 重建，切换/刷新/关闭后撤销；普通后台浏览不撤权。其他工具和 callable 执行独立审批；无长期 always。证据见 qa。

原生 HTTP 观察候选：Chrome webRequest 读取实际传输 method/header/body/requestId/documentId，MAIN 对不透明参数不做 Proxy 反射。network_log 保留原 API 诊断并独立返回 nativeHttp（api=unknown），不猜并发/重定向的 API 关联；网络轨迹只留 metadata，按事件时 Run/call 固定，终态后不转移。共享 session 有界历史和在途状态跨 Worker 恢复，预算损失明确计数/标缺段；响应 preview 和 WS/SSE 行为保留。主线集成与完整区域状态见 qa。
