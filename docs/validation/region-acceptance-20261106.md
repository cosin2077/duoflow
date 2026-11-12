# 逐区行为与失败恢复验收：2026-11-06 第一批

原生基点 `4672650`；上游固定 `7ad6548e6678b47423d71118936c59d99dd37b89`，Client 0.83.0 / Server 0.23.0。只修改隔离 worktree，不修改上游、真实账号或生产服务。

## 真实进度和完成标准

本轮开始重新读取机器账本：39 文件、92 区域、82,351 行；Client **43 unreviewed + 10 mapped = 53 未完成**，console-capture 已为 native-upgrade-verified；Server 34 source-verified + 3 native-upgrade-verified + 1 unreviewed（server-module-branding-logo）。机器门禁总计54未完成；53是Client口径。此后 magnet-search、verification-tools、result-timeout、metadata-bootstrap、constants-shared-state、trajectory-recorder、multi-session-runtime、config-storage、drive-backup、long-running-state-tools、dom-snapshot、page-events、selection-context、network-dom-observer、dom-edit-helpers、structured-ui、builtin-tools、tool-execution-boundary、server-tools、tool-registry、screenshot-engine、screenshot-recognition、attachments、iframe-renderer、annotations、conversation-anchors、selection-toolbar、mouse-activity、annotation-toolbar、translation、inline-agent、llm-client、agent-subagents、usage、auto-steering、reasoning-bank与lifecycle-hooks均已收口。当前Client剩余11 unreviewed + 5 mapped = 16，机器门禁剩余17（含1个Server Logo）。

result-timeout、config-storage、drive-backup、long-running-state-tools、dom-snapshot、page-events、selection-context、network-dom-observer、dom-edit-helpers、structured-ui与builtin-tools均已按固定源码块、分支行为、正常/失败/取消及适用恢复、浏览器fixture E2E、差异记录及独立复核完成整区验收。Worker重载恢复按各区需要单独记录。selection-context终审确认无P0-P2并支持native-upgrade-verified，4项P3边界已登记；network-dom-observer终审确认无剩余P0-P2，三项P3修复均有回归断言；dom-edit-helpers独立Claude/aigate终审确认无P0-P2并支持native-upgrade-verified，2项MemoryService.update低风险P3及哈希提取口径说明已记入账本；structured-ui第二轮Claude/aigate独立复核确认ask_agent P1关闭、无剩余P0-P2，四项P3观察已登记；builtin-tools Claude/aigate终审确认Cookie P1关闭且无剩余P0-P2，3项P3投影/事务测试差异已登记。tool-execution-boundary第一、二轮复核指出的两项P3和一项P2均已修复；第三轮指出的预算失败分支测试缺口与7项alignment状态偏差也已补齐。第四轮Claude/aigate终审确认修复、断言与账本状态一致，未发现新问题。screenshot-engine映射覆盖全部31个绑定，视觉解释失败与自有UI入镜两项P2均已修复，并通过定向测试和dev MV3截图复验。screenshot-recognition覆盖全部21个绑定；重复截图快捷键的host隐藏竞态已修复，选区动作重入与Escape传播也已固定。attachments覆盖全部40个绑定；上传RPC现接受30 MiB文件，文本投影明确说明截断/未发送，production MV3 E2E验证30 MiB附件上传、刷新与下载SHA-256。当前仍有16个待完成Client区域，其中11个unreviewed、5个mapped。

完成一个区域必须满足：固定源码整块和hash、全部可执行符号/分支对应、正常/失败/取消与恢复的实际断言、适用的当前浏览器证据、原生差异及外部条件明确，并经独立复核。只有文件路径或测试数量不算验收。一个源码块可能含不同业务，例如 mouse-activity 的后半块实际上是选区浮条恢复；不能按标题遗漏。

## 本轮确认与修复

| 范围 | 复现与最终行为 | 状态与边界 |
| --- | --- | --- |
| metadata-bootstrap 263行 | 对照Tampermonkey头部权限、document-start/no-frames、受控站点Service Worker workaround与Trusted Types policy；映射到MV3 manifest、WXT内容脚本和隔离执行世界。 | `manifest.test.ts` 3/3、extension typecheck、`pnpm dev` 加载 `.output/chrome-mv3-dev` 的 `host-bootstrap.spec.ts` 2/2；E2E验证Service Worker控制页面时页面壳可用，并在强制Trusted Types且无页面default policy时通过真实 `page.execute/addHtml` 插入节点。Antigravity独立只读复核未发现阻塞；状态`native-upgrade-verified`。主页面壳保持top-frame，Native另有frame executor；`file://`仍需用户在Chrome扩展详情开启文件访问。 |
| constants-shared-state 603行 | 对照共享默认值、文档实例/标题、可取消等待、Run 持久化收尾/租约恢复、上下文校准与溢出恢复、LLM header 安全、归档/模板设置及旧页面状态裁剪。 | 对应 Zod 契约、CanonicalMessage 上下文投影、DocumentIdentity、IndexedDB Draft、ConversationLeaseCoordinator 等分层原生实现。用例补齐租约验证失败跳过写入、存储错误不 flush/release、abortableDelay 预取消与计时器清理、子代理 32/33 fileRef 边界；上下文过期提示只作用于被裁掉中间轮次后的旧成功页面状态，并保持为 untrusted envelope。`pnpm dev` `.output/chrome-mv3-dev` E2E验证reload轮换documentId、旧RPC返回STALE_TARGET，以及真实BFCache前后documentId相同并恢复网络历史。Antigravity独立最终只读复核未发现阻塞；状态`native-upgrade-verified`。标题12 vs15、模板4 vs3、fileRef 32 vs8、BFCache ID策略和IndexedDB草稿容量均记录为Native边界。 |
| trajectory-recorder 1530行 | 对照轨迹脱敏/分片、实际请求输入引用、浏览器观察owner、生命周期flush、持久化事务/租约、容量回收、失败退避恢复、导出与后台短效会话隔离。 | 轨迹/观测/codec/设置单测181/181；当前worktree production build 上 `e2e/trajectory.spec.ts` 8/8，覆盖ZIP导出与Node离线展开、最新请求/图像资产、失败模型请求、HTTP/WS/SSE和owner隔离；`pnpm dev` build上其余7/7通过。Worker-stop用例在WXT HMR会触发宿主页reload，因此同一当前源码fresh production build验收；StrictMode提前关闭IndexedDB的问题已修复，dev管理/ZIP导出E2E通过。Antigravity最终独立只读复核未发现阻塞；状态`native-upgrade-verified`。 |
| multi-session-runtime 2109行 | 对照事件总线、监控、调度器认领、会话状态/用量、Agent状态快照、草稿、任务错误与消息队列。 | 固定上游块 hash 已校验；相关单测 25 文件、523 项通过，extension/contracts/agent-core typecheck 均通过。`pnpm dev` 生成 `.output/chrome-mv3-dev` 后，MV3 E2E 覆盖 Worker 重启、原目标不可用转 blocked、新标签页同 URL 恢复并命中，以及侧栏队列编辑/排序/停止后继续。补充了目标重连与过期调度claim接管测试；Antigravity静态映射和最终异质只读复核无阻塞。事件回调超时、自动重放与监控缺页轮询等Native边界见下文；状态`native-upgrade-verified`。 |
| config-storage 5190行 | 对照配置与Memory、FileSystem版本/读取/搜索、Archive分块/并发/恢复及AgentStorage。 | 22个Extension测试文件238项、4个Server测试文件21项、全workspace typecheck通过。`pnpm dev`加载`.output/chrome-mv3-dev`的Archive E2E 1/1通过。补齐FileSystem read/search的`maxOutputTokens`投影上限、FileSystem操作回执和AgentStorage远端CAS回滚；启动恢复可重试且拒绝覆盖第三方改动。Server 0.23不提供`agent_home_v1`，该Client provider按能力检查失败关闭；Google Drive未使用真实账号。Paseo Grok只读终审确认修复后无新增阻塞；状态`native-upgrade-verified`。 |
| drive-backup 1280行 | 对照托管 OAuth/刷新、请求取消与限额、设置 UI、自动备份、Archive v5 分块与通用站点/工具授权尾段。 | 固定上游块 hash 校验，完整登记90个声明；扩展定向测试13文件117项、Server OAuth测试2文件21项、扩展typecheck通过。修复请求30秒整响应期限、断开取消、GET 401一次刷新、禁止重定向、body-null大小上限；修正Archive RPC接收者丢失和未配置Server地址导致归档误失败。隔离MV3 E2E 1/1覆盖加密备份、Drive Archive上传/列举/恢复、账号检查与成功撤销，所有Google端点走本地fixture。Native仅开放drive.file，不提供Full Drive scope UI；真实Google登录、token轮换与线上网络未验证。状态`native-upgrade-verified`。 |
| long-running-state-tools 6700行 | 对照变量与共享库、导航/pending恢复、Prompt/权限、跨页通信、会话Repository/Service/Coordinator、标注投影、运行时任务及存储剪枝，共218个顶层声明。 | 28个Extension单测文件572项、1个Contracts单测文件5项通过；Extension typecheck与Biome通过。会话aggregate使用事务revision CAS，改名/模型/自动steering拒绝过期保存；压缩失败提示保留原始模型错误，恢复工具回执在并发revision变化后重读aggregate并有限重试。隔离生产构建MV3 E2E 1/1验证`var_save`后停止/唤醒Worker、同会话续跑`var_load`读回，并在活动模型流中重启Worker后恢复原Run；模型和页面均为本地fixture。Native变量迁移至Dexie会话表，保留7天TTL、256Ki字符单值上限与每会话1Mi字符LRU；过大单值被拒绝且不改旧状态。状态`native-upgrade-verified`。 |
| magnet-search 124行 | 首批补完目标表/token/页面取消缺陷；续批接通background配置→ServerClient→安全网关/受控索引，处理status/truncated，transport两次有限重试，Server断连取消贯穿DNS和Node HTTP。 | 固定上游三站差分、真实Server/Auth HTTP、受控索引的错误/恢复、dev实际扩展E2E均通过；Claude独立复核同意按此原生边界关闭。公网站点当前可用性不承诺；状态native-upgrade-verified。 |
| verification-tools 115行 | 先失败后通过：保留静态/runtime错误并分别报告visualError/cleanupError；预取消不派发，晚到preview不截图/落盘，仍清理预览与租约。修复production sender滚动RPC的在途取消；沙箱滚动即时执行、关闭smooth/snap并回传实际偏移，裁剪和拼接用实际坐标。 | 已完成整区验收并经独立复核；native-upgrade-verified。静态实现复刻上游对parsererror元素的结论性失败，另有parse5恢复性警告和javascript: URL安全错误；视觉输出为分段PNG Artifact，单边最多16384px、总面积8M像素、最多256段；没有PNG编码字节上限，和上游受字符数约束的JPEG data URL不同。超出分段上限会保留原报告并给出visualError。 |
| result-timeout 200行 | 修复下载读取取消竞态和交付后误取消Chrome下载；改用字节偏移识别WebP/AVIF；清理成功解读后冗余基础截图；恢复路径保留结构化失败回执；尾随runtime上下文仍投影本轮截图。 | 已完成整区验收并经三轮独立复核；native-upgrade-verified。直接与brokered普通脚本结果均受200k字符限制；覆盖模型180/600s期限、2s清理余量、高清图解读失败矩阵及Server fail-closed元数据。最新dev E2E验证真实Chrome下载暂停、Worker重载后保持、取消后interrupted且Agent诚实保留completionUnknown；503不创建下载项。 |
| usage 119行 | 已更新task parity为固定0.83.0 oracle，并补齐task计量/校准矩阵、unknown/partial统计UI与焦点、取消后继续、pending重启和中断前usage回执。 | 当前pin下定向回归及隔离dev MV3已通过；三项非阻塞P3记入下方验收段，native-upgrade-verified。 |

原生差异：magnet不向模型回传raw HTML/href，未知size与空magnet省略；单引号token/URL编码为额外支持；使用Server执行逐跳DNS/IP保护，未复制GM跨域与重试实现；取消传给dispatcher而非返回部分成功。waLog只为上游console参数构造器，不是原生产品能力。verify工具使用valid/errors和Artifact引用，不能宣称与上游所有字段完全一致。

### config-storage 增量验收

固定Client上游为`7ad6548e6678b47423d71118936c59d99dd37b89`的`4506..9695`行，共5190行，块SHA-256=`71fbe56620313ee538c5dc031f7df124eca0fb9fa5e9aed6848148976828ad8e`。账本登记157个区域顶层声明，覆盖GM配置/脱敏投影、Memory压缩、FileSystem、Archive传输与恢复、AgentStorage。Memory的4000字符作用域/输入、30秒启动、15秒流空闲、2000-token、500字符摘要值与固定上游一致；原生改用具revision的Dexie记录。设置迁移到`chrome.storage.local`可信上下文和串行snapshot写入，保留provider secret投影。FileSystem使用256KiB分块、不可变版本、租约/CAS和64/128MiB工作区/来源配额；工具公开的`maxOutputTokens`现对read和search完整JSON输出生效，search分页从首个未交付命中恢复，覆盖无重复/无跳项与单命中无法装入时失败。

归档恢复前先把Portable Backup、页面自动化、FileSystem旧字节/操作回执和被覆盖的远端AgentStorage文件基线写入`restoreSnapshots.pending`。Worker启动后回滚本地数据库，再按etag/CAS恢复远端：当前值已经回到基线时跳过，仍是本次导入值时恢复或删除，检测到第三方改动则拒绝覆盖并保留pending claim供重试。测试模拟远端写入后Worker中断，并验证远端旧文件、FileSystem内容/操作回执和页面规则恢复；FileSystem补偿失败时仍继续尝试其他独立补偿。

明确边界：原生不复制上游单个GM值4MiB门禁，使用Chrome storage/IndexedDB配额；FileSystem也没有上游跨模型轮次共享read预算和投影缩减重试，当前以read/search逐调用token与字节上限保护模型上下文。固定Server 0.23不声明`agent_home_v1`且没有`/storage`路由，Server AgentStorage adapter按capability fail-closed；Drive只做adapter级验证，未使用真实Google登录或网络服务。

验证结果：22个Extension测试文件238项通过；4个Server测试文件21项通过；全workspace typecheck通过。`pnpm dev --host 127.0.0.1 --port 54230`生成的`.output/chrome-mv3-dev`通过`e2e/archive.spec.ts` 1/1，覆盖Server归档上传/列表、Worker reload和设置恢复；使用隔离Playwright profile，profile清理且runner已释放。Paseo Grok Build（agent `8a958f90-db3a-425a-9578-4f4beb80d7a0`，复核回执报告`grok-4.6`）以`2b3b243`为基点只读复核，先指出search预算缺口；修复后增量复核确认游标和超小预算处理无新增阻塞。Reviewer未运行测试、浏览器或网络；运行证据均由主线程取得。

### drive-backup 增量验收

固定Client上游块为`7ad6548e6678b47423d71118936c59d99dd37b89`的`9696..10975`行，共1280行，SHA-256=`8bcd23e7d2df4e1d19a08aae03038a215f1a98d3cd7e7cb1e133b672426d23b5`。机器账本现在逐项列出该块90个顶层声明。9696..10736覆盖托管OAuth、传输、备份UI、归档与自动调度；10737..10975尾段的24个GM设置、站点数据与工具授权声明也纳入同一区域清单，并链接到原生typed settings与工具授权模块，避免因源码位置而漏审。

Native把Server托管的弹窗轮询OAuth改为Chrome Identity的PKCE S256流程，校验state，并采用最小权限`drive.file`；Token保存在可信Chrome本地存储，自动备份只在session存储派生Wrap Key。`DriveClient`的每个请求使用30秒期限覆盖响应体读取，断开时取消在途请求，禁止重定向/跨源响应；GET遇401只强制刷新并重试一次，POST/PATCH不会重放。下载的`maxBytes`同时覆盖流式正文和无流正文。ETag CAS保护覆盖/删除，Archive v5按SHA-256块传输并在发布快照前复查基线。

验收期间补齐三项实际调用缺口：Drive归档RPC原先解构类方法后丢失`this`；无Server URL时Archive导出把“Server 地址未配置”当成数据故障而非覆盖限制；Drive E2E原先未模拟成功OAuth revoke，且没有Drive Archive整链路覆盖。现在归档路由保留service receiver，明确缺少Server配置时只记录该提供方覆盖限制，而其他数据/传输故障仍失败；隔离E2E通过本地fixture验证加密备份、Archive块上传/列举/恢复、账号检查和成功revoke响应。

Pinned Server仍保留`drive-auth-broker`、`drive-auth-routes`和健康能力声明，作为上游托管OAuth路径的对照链接；Native Drive flow不调用它们。Full Drive scope选择器属于有意的最小权限差异。Extension定向测试13文件117项、Server OAuth测试2文件21项、Extension typecheck与Biome检查通过；隔离MV3开发构建E2E 1/1通过，测试未使用真实Google账号或外网Google服务。真实OAuth同意流程、线上Token轮换、跨设备网盘竞争与生产Google API行为仍未验证。

Paseo Antigravity / Gemini 3.8 Flash High（agent `6b2915b4-f867-48a3-8925-edc5d9531e`）以`efcbef8d93cef2185b70571876b749338b2cafbb`为基点，只读复核最终15文件差分（+884/-62），未发现阻塞项并建议`native-upgrade-verified`。其唯一P3观察是无流响应分支在`arrayBuffer()`后检查实际字节长度；已知`Content-Length`超限会先拒绝，此分支是无流响应兼容兜底。Reviewer未改文件、未跑测试/浏览器/网络；以上运行证据归主线程。

### long-running-state-tools 增量验收

固定Client上游块为`7ad6548e6678b47423d71118936c59d99dd37b89`的`10976..17675`行，共6700行，SHA-256=`ddf5f55a16958237e0f30c1f4c7cda4ef9ee317cf1d9bb85d26e914bef5440ae`。Ledger按源码顺序登记全部218个顶层声明，覆盖变量状态、导航/pending恢复、共享库和写锁、Prompt/权限、跨页通信、设置同步、会话仓储/协调器、标注投影、远程运行时任务、持久化刷新与剪枝十个行为族；没有直接Server route依赖。

Native以Dexie `toolVariables` 按conversation ID持久化`var_save/load/clear`，跨Origin连续可读。单值按JSON序列化字符数限制为256Ki，conversation总预算1Mi，7天TTL读时清理，保留名拒绝；超预算时在事务内按LRU删除最旧值。单值边界、循环值、保留名与TTL有直接单测；既有生命周期测试通过共享存储Broker保存五个220Ki值，断言最旧项被淘汰、其他会话隔离和过期清理。新隔离MV3 E2E真实调用`var_save`，停止并唤醒扩展Worker，再沿原Run/同一conversation续跑，由`var_load`读回原对象；随后将另一个正在等待本地Provider流的Run置于Worker重启中，确认恢复后请求再次发出且Run完成。E2E显式启用自动恢复，页面和Provider均为本地fixture，没有用户登录态或外部网络。

异质静态复核发现ConversationRepository原先将incoming revision与stored revision取最大值，陈旧aggregate仍可能覆盖正文。现在`save`在同一Dexie事务中检查`expectedRevision`；未显式提供基线的普通写入也只接受连续revision推进，旧/同revision仅在会话稳定字段及消息正文完全未变时做无写入返回，以保留并发Agent状态和消息折叠偏好。`renameConversation`、model override、auto-steering prompt和按ID重命名均传入读取到的revision。并发测试让两个同revision写者竞争，断言一个提交、另一个得到`REVISION_CONFLICT`，最终消息与会话标题属于同一写者。压缩失败提示保存遇revision冲突时重抛原始压缩错误；恢复安全工具的提交在CAS冲突后重读最新aggregate并最多重试三次，测试用并发消息更新复现该交错并断言新消息与工具回执都保留。MV3启动恢复通过`recoverConfiguredRuns`重建Run，并在继续执行前重新申请conversation lease；活动Run重启E2E直接覆盖这条恢复路径。

Native不提供GM通用兼容层，不恢复Tampermonkey按Origin隔离的同步localStorage，也不允许无显式权限和目标Tab的跨页自动Run；跨页操作保留扩展权限及目标绑定。会话状态变量容量策略与上游略有不同：单值无法装入时拒绝且保持旧值，旧实现可能因为超出会话预算淘汰其他变量后再写入。Settings与会话消息的导入/归档恢复不在此区域；由`config-storage`路径处理。

定向Vitest为29个文件577项通过；Extension typecheck、Biome、production build、`audit:upstream`、`audit:upstream:index`、source-ledger progress audit均通过。Paseo Antigravity/Gemini 3.8 Flash High完成静态符号映射；Paseo Grok/grok-4.7独立复核指出陈旧会话写入问题，CAS与两个失败路径现已修复并加回归测试。Paseo Claude/aigate终审确认两项P2修复闭环、没有新增P0-P2并支持`native-upgrade-verified`；reviewers未改文件、未跑测试/浏览器/网络，所有运行证据由主线程取得。MV3 E2E使用隔离Chromium profile；完成后关闭profile并释放`wa-region-acceptance-isolated-runner`。候选production build provenance：buildId=`d140f3abd3c70d33`，sourceCommit=`85a7975a1e1c786f42e3fe3e214f8c8f66defb6e`，sourceDirty=`true`，仅代表该worktree构建。

### metadata-bootstrap 增量复核

固定上游块为 `1..263`、SHA-256=`7069df890c59f9ef51b81dec576e241b9300291760be955b085e00bcf46c553c`。静态映射确认WXT manifest登记name/version/icon、`<all_urls>` host permission和Chrome API权限；`content.content`以`document_start`启动顶层页面壳，独立`frame.content`负责iframe执行。Tampermonkey的`unsafeWindow`、GM网络/存储/下载/标签/剪贴板等能力由原生执行器、浏览器API、服务端和Artifact服务替代，不提供通用GM兼容层；页面脚本的MAIN world仍需要显式审批。`@connect *`不直接成为工具任意联网权限，外部工具继续受`connectOrigins`与公网/SSRF策略限制。

上游在`x.com`/`grok.com`主动禁用页面Service Worker，是为Tampermonkey修改CSP头的旧绕行；MV3扩展的网络请求不依赖页面SW。本地MV3 E2E确认受Service Worker控制的文档仍能挂载页面壳；在强制Trusted Types且没有页面default policy时，原生`page.execute/addHtml`仍成功插入DOM节点。Native没有注册页面侧`web-assist` identity policy；扩展内容脚本在隔离世界使用受控DOM API。Antigravity/Gemini 3.8 Flash High 对完整区域与该E2E增量做独立只读复核，未发现阻塞。外部条件：`file://`需要用户在Chrome扩展详情启用“允许访问文件网址”；此开关未由测试自动开启或伪造。

### constants-shared-state 增量复核

固定上游块为 `264..866`、SHA-256=`445068cad6abe1f7aa8271566f5638823f434f3f50ff0448e32b13f016876f98`，列入35个可执行 helper 与三个主要共享状态。Native把页面状态按 `Document`/扩展存储分层：content UUID 每文档生成；同文档内稳定，整页 reload 后变化；过期 `page.execute` 返回 `STALE_TARGET`。真实 BFCache E2E直接比较恢复前后的 documentId，相同身份会重新注册 Content Executor；这与上游在 persisted `pageshow` 时重置 `AGENT_PAGE_INSTANCE_ID` 不同，符合 Chrome 文档生命周期。UI dismiss 状态在原生 PageUiState 中按 Document 保存；品牌 PNG 用扩展打包资源。

上下文窗口和校准按 provider+model 分键，未知模型回退1M窗口，模型窗口保留100项并限制在16K..8M；输出预留最多占20%，压缩软阈值为窗口80%减输出预算，通用溢出按最多1.25倍增长、系数上限32。LLM header schema 限制32项、单值4096字符、总长16384字符，并拒绝浏览器/协议管理字段；合并保持大小写不敏感，空 `x-session-id` 关闭自动会话头。原生 settings 由typed schemas拆分管理；模板默认4项（上游3项），对话标题最多12字符（上游15）。归档输入用严格 schema 清洗/拒绝非法配置，旧油猴 helper 会对部分错误 header 静默回退空对象。

运行收尾维持 `verify -> persist -> flush -> release` 单一5秒deadline；租约验证失败不再写入，persist/flush失败不错误释放租约，租约恢复按本地token原子收回并保留storage-error诊断。可取消等待先检查预取消并在完成/取消后清理 timer/listener；此轮修正了 `abortableDelay` 预取消同步 throw 与其 Promise 返回契约不一致的问题。测试覆盖阶段顺序、flush timeout、persist false/throw、release false和租约过期/换token/并发恢复。`spawn_sub_agent` 原生允许32个父任务授权 fileRef（上游8个），仍仅开放 allowlist 中的只读 stat/read；工具schema逐项限制ref长4096字符。Native 草稿使用IndexedDB CAS/事务，可保存50MiB单草稿与30MiB附件；上游页面localStorage总存储预算1MiB且索引最多64项。

旧 `page_snapshot`、`get_page_text`、`resolve_text` 结果不会作为自动刷新的当前状态使用：当上下文预算裁掉新旧轮次之间的消息、但仍保留更早的页面状态结果时，投影会将其替换为带 untrusted envelope 的重新读取提示；完整保留的历史、最新请求后的页面读取和失败诊断不被替换。CanonicalMessage 历史投影测试覆盖正常、丢轮、失败及恢复场景；真实 MV3 reload/BFCache E2E覆盖页面身份轮换、STALE_TARGET拒绝与BFCache身份保留。Antigravity/Gemini 3.8 Flash High 最终独立只读复核未发现阻塞；状态`native-upgrade-verified`。

### trajectory-recorder 增量复核

固定上游块为 `867..2396`、SHA-256=`ffe431fe60a22736df6821777ed99ae2131ee657165c3904b73d4b34b1133537`。上游包含脱敏器、内容哈希/资产投影、input_refs编码、压缩、记录器状态机、两种存储adapter、facade、浏览器事件聚合和短效会话过滤。Native 将记录器放进 extension-local Dexie 三表（trace/event/payload），以 SHA-256 内容寻址并原子提交 payload、event、index 与记录序号；ZIP 中的 `expand-requests.mjs` 由普通 Node 进程独立执行测试，验证重复位置、缺定义拒绝和不完整记录错误。

隐私扫描先遍历待记录数据并收集 settings 与 payload 内凭据；扫描超过深度/节点/字符串上限时返回 missing 标记，不写可能漏敏感值的半成品。HTTP只留经过脱敏的 metadata/counters，不落响应正文。新增quota行为矩阵：空间不足时按最旧已结束trace回收并级联删除payload/event，活跃trace不会被驱逐；只有活跃记录仍占满容量时，目标trace标为incomplete、停止该trace写入并进入backoff，容量释放且等待退避后恢复。原有测试还覆盖pending队列上限、worker重启续租、损坏输入fail-closed、scope继承以及连续/间歇存储失败恢复。

Browser Observer仅在有CaptureOwner时运行：Content Script按document/frame绑定并过滤扩展UI、输入框与敏感字段；DOM变化和鼠标采样有界批处理；网络正文不归档，迟到事件不会转移给后续run，无法覆盖的数据会标注gap。E2E验证用户请求/浏览器事件/图像资产/失败response/HTTP字节数/WebSocket和EventSource多会话所有权及离线导出。短效Tab Task由ID前缀与`ephemeralTask`契约双重标记并从持久对话表面过滤；Native工具许可改用run/site/digest/expiry范围的ApprovalGrant。

Capture defaults：Native完整轨迹与轻量LLM请求记录默认均关闭（上游请求记录默认开启）；启用后仍受本地storage scope、保留期和容量限制。WXT dev模式会在手动停止Worker时热重载宿主页，所以不导航Worker restart合同由同一工作树最新production build验收；dev其余7条与production完整8条均通过。Options下TrajectoryView的React StrictMode模拟卸载曾同步dispose复用的Dexie实例，当前延迟释放且重挂载会取消释放，dev E2E已验证记录可见并成功导出。production build provenance为buildId `1abe0c4cdd7eb55c`、sourceCommit `a5d40af24eff44dcd4f04294ffd991eedea1f385`、sourceDirty `true`；它是本机候选构建，不代表已部署或用户安装版本。记录内容只在扩展本地保存，导出前仍应审阅。Antigravity/Gemini 3.8 Flash High最终独立只读复核未发现阻塞；状态`native-upgrade-verified`。

### result-timeout 增量复核

固定上游完整块为 `34431..34630`、SHA-256=`a47772a6d9b03776e1f603da3c50a008462e814e3bd9a764846a91c98aafdb67`。Antigravity（Gemini 3.8 Flash High 默认模型）首轮发现四项，主线程已修复：Run取消监听在回执已交付后仍会取消Chrome下载；TextDecoder字符偏移误拒部分合法WebP/AVIF；HD截图成功解读后留下无引用基础图；恢复路径丢弃failed observation。第二轮只读复核确认四项修复、尾随runtime user context下的本轮截图投影，以及E2E断言设计；未运行测试或浏览器。

主线程随后补齐普通与brokered UserScript回执的200k字符边界（图片仅在合同20MiB范围内豁免）、`llm_process`默认180秒/最大600秒加2秒清理余量，以及HD截图无视觉能力和辅助解读失败时的base-model/HD-preview分离矩阵。上游`normalizeServerToolMetadata`缺省或无效元数据会回退为保守默认值；原生ServerClient对缺失、非法及与本机策略不匹配的元数据拒绝该工具并保留诊断，这是有测试支撑的fail-closed安全差异。原生Server元数据schema只开放当前七个Server工具所需的5种risk与3种outputTrust，拒绝其余上游枚举；源`main` surface在原生映射为`agent`，subagent/translation由运行上下文区分。上游`serializeResult`把原始字符串直接作为结果并对对象序列化失败回退`String(value)`；原生统一JSON序列化、`undefined`变为`"null"`、不可序列化结果失败，这是本机消息协议差异。原生下载另有20MiB响应上限、拒绝重定向和30秒请求阶段预算；这些边界与上游下载等待进度不同，均有定向覆盖。

下载原生合同明确为“Chrome已接受，完成未知”：扩展把有界公网响应交给`chrome.downloads`，Chrome下载管理器持有后续状态，Agent不等待完成。最新dev E2E以本地慢速HTTP流创建真实Chrome下载、暂停后重载MV3 Worker，重启后仍读到同一`downloadId`且状态`in_progress/paused`；从Chrome取消后状态成为`interrupted`，Agent保存的回执仍是`accepted_by_chrome/completionUnknown=true`且不重放。另验证真实落盘、503在Chrome接管前失败且不创建下载项。与上游不同，Agent不会收到complete/interrupted终态，也没有上游5分钟无进度/30分钟最大运行时限；下载范围还受20MiB上限、禁止重定向和30秒请求阶段预算约束。这些都作为明确的Chrome异步交接合同记录，模型收到未知终态而不会误报下载成功。

### multi-session-runtime 增量验收

固定上游完整块为`2397..4505`，共2109行，SHA-256=`093c1e2f72921ead1581446a48288bc28c10528243705fa7465489cfc9c06a76`。独立静态盘点把代码分为十组：会话与用量、运行事件、页面监控、调度和认领、轨迹交接、Agent状态快照、会话草稿、活动状态、任务错误/重试、待处理消息队列。符号、原生路径和测试入口列在机器账本。

Native按conversation/run ID持久化会话与运行，conversation lease串行化同一会话，而不同会话的调度任务可并行。IndexedDB运行事件在通知内部订阅者之前先提交，按scope分配单调sequence；带correlationId的相同类型事件幂等去重，事件有保留上限，且可显式查询回放。Agent生命周期到事件总线采用fire-and-forget，慢回调和写入失败不会阻塞Run事务，错误通过后台hook报告。Native没有暴露上游通用内存middleware/handler queue；唯一生产订阅者由后台RuntimePluginManager实现并只持久化声明式任务。事件listener本身没有通用超时，remote-control相关事件会等待该内部调度回调；事件log也不会在Worker启动时自动重放，因此不把它描述为具有at-least-once保证的outbox。

页面监控保存创建时的固定baseline与deadline，由后台按完整URL寻找当前顶层document；document身份变化会拒绝过期观测。找不到目标时任务保留启用状态、进入`blocked`并按既定interval继续到deadline。新确定性用例验证：目标缺失期间不增加checks、不提前终止；同URL出现新document后继续检查并将新证据持久化为matched。真实dev E2E再覆盖了Worker reload、旧目标导航离开后变为blocked、新标签页打开相同URL后命中，以及基线100/新值80的证据和终态写入。

Native scheduler以Chrome Alarm触发持久任务，事务性TTL claim避免多个Worker重复执行；续租丢失会取消执行且不提交结果。新增restart用例确认旧claim有效期内新Worker不执行，过期后才认领并完成。生产默认claim TTL为30秒，因此突发Worker终止后允许这个恢复窗口。一次性失败按指数退避，间隔任务移至下一周期；错误/取消和不同conversation并行由现有测试覆盖。

Queue与草稿使用按conversation隔离的Dexie记录。队列claim在continuation确认完成前保留，Worker恢复清理孤立claim并可重试；侧栏dev E2E验证编辑、键盘/拖拽排序、停止后保留、手动发送下一条，以及侧栏与Agent消息的实际持久结果。E2E只替换无关的editor-handoff测试端口，队列RPC和IndexedDB仍走真实扩展。草稿以revision CAS防止旧页面覆盖新内容，数据库写失败保留上一份完整草稿。Native草稿上限为50MiB、单附件30MiB、最多20附件，替代上游页面localStorage索引/容量方案。

Agent状态记事本按不可信上下文有界投影，XML特殊字符转义并限制字段预算；活动phase按运行持久状态推导并保持elapsed时间单调；任务错误使用typed retry descriptor，native UI由PageAgentApp/ConversationMenu组合活动、pending、失败、重试和dismiss，而不是保留单一buildTaskCenterSnapshot函数。针对会话运行/任务错误/用量/状态投影的workflow与UI测试均在本轮定向集内运行。

定向单测25个文件、523项通过；另有2个dev E2E用例均1/1通过。extension、contracts和agent-core typecheck通过，`git diff --check`通过。`pnpm dev --host 127.0.0.1 --port 54230`生成并持续提供本工作树`.output/chrome-mv3-dev`；隔离Playwright profile显式从该目录加载monitor与queue E2E。首次monitor设置尝试与dev启动期HMR碰撞，移除一个冗余的Worker探测后复跑通过；最终用例覆盖没有受到放宽。Antigravity/Gemini 3.8 Flash High独立只读静态复核提出目标重连和过期claim断言缺口，已补齐；事件listener超时与回放限制作为Native边界明示。浏览器证据仅代表本机候选dev构建，不代表部署或用户安装版本。

### dom-snapshot 增量验收

固定上游块为`17676..17896`，共221行，SHA-256=`72d2f094a340bd8d3a12d62cc6705c3393f7d174b61cc1a5d09a9e754e718ca5`。15个声明包含会话快照缓存状态，以及可见交互控件收集、文本裁剪/格式化、索引解析和链接导航恢复准备/收尾函数。Native在单个Chrome document执行器中生成带revision的结构快照，单独以`PageContentService`读取更长正文；页面动作按当前revision解析编号，旧版本与已脱离元素拒绝执行。

快照最多保留250个控件、扫描20,000个节点、遍历开放Shadow DOM至64层，并将整个JSON压在64KiB内；节点值、名称和选项均有长度界限。密码/凭据值、敏感placeholder和敏感select选项不进入模型输出，hidden/inert/透明控件和Web Assist自身UI不收录。截断、过期revision、字节裁剪后最后一个保留索引可真实操作、下一个被省略索引拒绝、DOM扫描上限和Shadow深度上限均有行为断言。文档仍在解析时快照最多等待10秒；页面executor关闭会取消等待并清理DOMContentLoaded监听。单次`page.execute`消息没有把Run级abort传入该等待；此路径有10秒上限，独立可取消命令端口仅用于代码核验和验证滚动。

`page_snapshot`由Provider fixture实际调用并接收可访问、受限和脱敏结果。另一项隔离MV3 E2E让Provider先读快照，再用其中的索引点击指向第二个本地origin的链接；新document绑定后同一Run继续并完成，覆盖Native对userscript链接恢复辅助函数的替代路径。差异：Native用文档身份、revision和持久Run恢复，不保留userscript的per-conversation元素缓存、selector字符串、首句/正文拼接及点击前恢复标记；开放Shadow DOM可见，关闭Shadow DOM与完整浏览器辅助技术命名树不可用。边界与E2E仅代表本地fixture和当前候选dev构建。

8个定向单测文件122/122通过，覆盖Executor、content RPC、页面工具合同/重试、文档ready和NavigationService；Extension typecheck通过，3个改动测试文件Biome通过。`pnpm dev --host 127.0.0.1 --port 54232`生成当前worktree `.output/chrome-mv3-dev`。Provider快照与跨源链接续跑两个Chromium E2E均通过，使用隔离Playwright profile、显式扩展路径和本地fixture；没有使用用户登录态或真实外网。Grok/grok-4.7完成只读独立映射并提出边界测试缺口；最终异质复核见账本reviewNotes。主代理取得所有运行证据，审阅代理未运行测试或浏览器。

### page-events 增量验收

固定上游为`7ad6548e6678b47423d71118936c59d99dd37b89`的`17897..19172`行，共1276行，SHA-256=`0cedbdd67ca68b21cb743e83b2ea2f66bed0c75e94276c9711def6ec9c952f7e`；按账本算法`split("\n").slice(17896,19172).join("\n")`复算一致。此前Claude审计误将包含终止空行的shell命令替换结果与账本对比，现已撤回哈希异常；这是尾换行口径差异，不是上游漂移。38个顶层声明全部按源码顺序登记。

Native pointer使用Shadow DOM与基于tab/frame/document身份的认证relay；用户接管需要可信暂停事件。合成点击现在先派发六个pointer/mouse hover事件；hover工具也派发同一序列。键盘事件补充Shift/Control/Alt/Meta及`code/keyCode/which/location`，三击补最后一个click。`click_at`保留命中元素与审批token，但将事件派发到最近可操作祖先；焦点导致命中改变时拒绝执行。观察点击效果跨过microtask和一个macrotask，识别下一轮DOM更新并排除`data-web-assist-owned`内的扩展变化；同标签页链接未被取消且尚未观察到效果时返回`navigation_pending`。按内容executor的lifetime或页面命令signal取消滚动稳定等待会立即释放动画帧与计时器。`go_back`持久化document-waiting意图后委托Chrome tabs API；适配器拒绝会原样冒泡，Native不另行读取`history.length`并生成专用空历史错误。

明确的原生边界：`navigate`/`go_back`通过`NavigationService`调用Chrome tabs API并由文档绑定/Run恢复处理，不实现userscript的hash专用无刷新路径或同源SPA链接软导航；Chrome回退失败时保留持久的`waiting_document`意图并向调用方返回适配器错误，没有另查`history.length`生成专用消息。独立CDP Trusted Input路径报告自身可信提交状态，页面工具结果不附加userscript的逐工具虚拟指针元数据。它们已在机器账本与[upgrade说明](../../upgrade.md)登记，没有宣称行为等价。

14个定向单测文件203/203通过；三个未取消外站链接用例会触发JSDOM预期的“navigation not implemented”诊断，不执行真实网络请求。Extension typecheck、改动文件Biome、`audit:upstream`、`audit:upstream:index`、source-ledger progress audit与`git diff --check`通过。最新production build ID=`d811957f86a4b4aa`，sourceCommit=`0421539113c5`，sourceDirty=`true`；4个隔离生产构建MV3 E2E套件17/17通过，profile已关闭并释放runner。Paseo Grok/grok-4.7复核关闭了坐标祖先审批P2、撤回testPaths遗漏P3，未发现剩余P0-P3。

### selection-context 增量验收

固定上游为 `7ad6548e6678b47423d71118936c59d99dd37b89` 的 `19173..27675` 行，共8,503行，SHA-256=`f4a5782aa5e0f01693388fe687a518d55bf64dc7b84c6a4922f2562fe5c73ea5`（按账本的无尾换行切片算法）。已登记134个顶层声明，分为选区捕获、Page Annotation存储/服务、标注DOM渲染、PageContent/ResourceStore、Model Processing、FileSystem输入胶水和LLM工具schema七族。

复核与补丁关闭了Agent批量提交/撤销/子集reconcile/reveal只渲染部分记录而导致其他标注从页面投影消失的问题；V3重试写回的变更广播现排除来源document，避免当前标注卡被自身reconcile销毁，同时仍通知同页其他顶层文档。Undo逆操作纳入origin配额与每页20条操作保留，保留源操作以支持幂等重放；撤销新建标注时deleted计数一致。PageContent按lastAccess滑动30分钟TTL、估算总32MiB LRU、每快照最多50,000文本节点；保留资源阻止驱逐。元素引用检查连接状态，超maxChars拒绝返回不受限内容。Model Processing工具参数现在从runtime Zod schema导出Draft-7 JSON Schema，并补足资源输入/绑定目标oneOf和可表达的输出schema条件；Zod仍负责JSON Schema无法表示的重复ID、动态required成员和跨字段比较等约束，runtime拒绝仍为最终校验。

验证：18个定向Extension测试文件467/467，另两个Extension测试文件5/5，Contracts标注schema测试4/4；Extension typecheck、14个改动文件Biome与diff check通过。合并后复验9个关键测试文件278/278、Extension typecheck与Production MV3 build通过；build ID=`6aaaee166889d889`，sourceCommit=`1eb250f26ad5c9ed349ce690606977d6330b5eec`，sourceDirty=true（主worktree保留与本任务无关的未提交文件）。隔离本地provider/网页fixture的`research.spec.ts` 12/12通过，包含选区高亮布局恢复、批注重载/编辑/删除、分组重试、Clip Library桌面/窄屏几何、Inline Agent恢复和触控尺寸；未使用真实登录态或生产网络。浏览器占用使用`wa-region-acceptance-isolated-runner`，完成后已释放；未触碰被其他任务持有的`managed-task`。

四项跨区边界已分别归属：Conversation/Annotation CAS与持久操作机制引用已验收的`long-running-state-tools`，DOM编号快照引用`dom-snapshot`，FileSystem归档/存储容量引用`config-storage`；本区只认领对应页面/工具调用路径及本轮新行为断言。页面内容只表示已加载DOM，iframe/closed shadow/canvas不纳入快照；不声称跨文档保留页面瞬时引用。Claude/aigate终审支持`native-upgrade-verified`，无P0-P2。四项非阻塞P3为：遗留批注路由未排除来源文档广播、工具schema kind/ref缺少负向dispatcher用例、大页textRef去重存在O(n²)路径、标注写后全量重载最多5000条。JSON Schema不能表达`endLine >= startLine`、全局ID唯一、trim后的长度与运行时default注入，这些约束由Zod负责。

### network-dom-observer 增量验收

固定上游为 `7ad6548e6678b47423d71118936c59d99dd37b89` 的 `27676..28043` 行（368个split条目，末尾空项按账本算法保留），SHA-256=`744f627db5f4858d89b787dcd749cddc66102f62a885211fc92d01d2307fa749`。14个顶层声明已按顺序映射：9个容量/状态常量、`netLog`、`netLogEst`、`netLogPush`、`installNetHook`、`installNetObserver`。

原生入口由 `network-capture.content.ts` 在 MAIN world 的 document-start 安装，隔离 world `NetworkObserver` 汇总网络、Performance ResourceTiming、可信点击和DOM变化。`chrome.webRequest` 的 Native HTTP 旁路补足普通 fetch/XHR 请求的method、真实传输header和受限body摘要；`network_log` 默认无type过滤时返回该旁路。页面hook不反射任意RequestInit getter/Proxy，以免二次读取改变请求语义；type过滤的page-hook条目可不含RequestInit字段。敏感URL query/fragment、header和结构化/文本正文始终脱敏；`mask=false`仅保留上游参数兼容，不会关闭原生脱敏。XHR声明响应长度大于5MiB时跳过`responseText`；未知或压缩长度仍可能在采样时读取大文本。主页面的日志不会合并子frame或页面Worker流量。

失败/恢复覆盖包括fetch错误不重发、XHR复用清理、失败安装slot在readiness握手后恢复、采样取消与1秒期限、响应clone不影响页面body、flush/clear水位及在途响应保留、dispose失败闭合；dom事件限制为每批5项、300ms节流及自有UI/编辑字段排除。哈希路由保持原样，OAuth query-like fragment（含值内斜杠）按参数键脱敏；XHR具体跳过原因不会被通用不可用提示覆盖，测试spy在每例后恢复。13个定向Extension测试文件430/430通过。`pnpm dev`当前`.output/chrome-mv3-dev`上的network observer与非Worker-stop passive MV3 E2E 21/21通过；production MV3 build ID=`47af9734ac8ad4e2`上的Worker stop、BFCache恢复、重复注入和native HTTP恢复4/4通过。Extension typecheck和9个改动TS/JSON文件Biome通过。独立只读终审确认三项P3修复，无剩余P0-P2。隔离headless Chromium使用本地Provider/page fixtures，Worker-stop用production避免WXT dev HMR重载页面；未使用真实账号或生产网络。

状态为`native-upgrade-verified`。原生边界包括：始终脱敏、webRequest旁路只在无type过滤时提供独立HTTP详情、XHR未知/压缩长度上限，以及主页面/子frame/页面Worker范围。

### dom-edit-helpers 增量验收

固定上游为 `7ad6548e6678b47423d71118936c59d99dd37b89` 的 `28044..28935` 行（892行），SHA-256=`f0d5d0271ebc880087b7b00c9afd293fb6654fac88e5dcdab49b14b002cbcaa3`。源码切片内共有49个顶层声明，覆盖模型确认结果、长期记忆追加与索引、Tools/Skills/System Prompt/脚本管理、源码凭据遮蔽、调用前验证、HTML 插入消毒及 CSS 属性处理；账本已扩为完整符号清单。

原生管理路径由 `ToolDispatcher` 的用户审批 grant、`extension-management-tools.ts`、`memory-tools.ts`、`script-tools.ts`、`MemoryService` 和 `PageModificationRegistry` 分层实现。上游 `{need_confirmation, confirmed}` 往返改为运行时审批 grant：guarded/remote 写操作需用户批准，用户明确选择 autonomous/fullAccess 后可跳过逐调用弹窗；`memorize` 保留模型确认字段并同时受运行策略控制。Tools/Skills/Script 保留 revision/version/CAS、主 Agent surface、租约与取消检查；敏感实现源码和 Schema 在读取时遮蔽，edit token 与版本/资源绑定。

长期记忆从单一原始文本改为 Dexie 结构化记录，含4,000字符scope预算与摘要。复核发现原 `persistScope` 会在并发读取旧快照后先提交，再于事务外发现预算超限，造成“调用失败但超预算数据已写入”。现改为事务内比对当前scope与快照，冲突时重读并最多重试3次；耗尽返回 `REVISION_CONFLICT`。单测确定性交错两个独立 `MemoryService` 实例，验证重压缩后正文不超预算、两条语义均保留；另覆盖连续冲突、摘要失败回退及摘要期间取消不落库。Native 摘要优先切分记录并使用最多500字符摘要，和上游尾部4000字符保留、`[旧记忆缩略]` 逐行缩写不同，按结构化 Memory 设计保留。

HTML 插入采用真实 DOM 节点重建，剥离危险标签/属性与非 http(s)/相对链接，并限制500节点、20层深度；空结果拒绝，按 run owner 清理。Native 保留 PNG/JPEG/GIF/WEBP 等栅格 `data:image`，拒绝可主动内容的 `data:image/svg+xml`；上游会拒绝所有 `data:`。SVG/MathML 节点和 style 属性不保留；这是有意收紧后的页面编辑边界。CSS property 写入采用原生白名单及 `setProperty`，仅支持部分 kebab-case 属性和 CSS 变量，并拒绝属性值的 `url()` / `@import`；上游接受更多合法属性名并做 camelCase 转换。独立 `inject_css` 仍允许确认后的远程 CSS 资源，且拦截 `@import` 与 `javascript:` URL，不声称是通用 CSS sanitizer。

定向 Extension 单测20个文件336/336通过（含本轮最终复跑），包含执行器HTML/CSS安全、Dispatcher审批、扩展源码遮蔽/版本冲突、记忆和生命周期脚本失败/取消测试；Extension typecheck、Biome、ledger/upstream audits 通过。隔离 Chromium 本地 fixture 的 production E2E 19/19通过，覆盖 `dom-edit-helpers.spec.ts`、`extension-management.spec.ts`、`memory-management.spec.ts`、`callable-script.spec.ts`、`conversation-manager-approval.spec.ts`、`tool-validation.spec.ts`；Worker重载后的 manager grant 复用、refresh后失效用 production build `4c8a3850a963cd00` 单独验证1/1。`pnpm dev`当前目录上的DOM插入/脱敏/停止清理E2E 1/1通过。E2E使用临时Playwright profile和本地Provider，无真实账号/生产网络。sidepanel专属关闭授权用例未作为本区证据；本区审批以Main surface验证，sidepanel生命周期由对应UI边界验收。

状态为`native-upgrade-verified`。Claude/aigate high 独立只读终审复核了固定锚点、49个符号、Memory事务CAS与测试断言、HTML/CSS安全边界及审批E2E，结论为无P0-P2并支持升级。非阻塞P3：`MemoryService.update()`当前无生产调用方，其REVISION_CONFLICT分支无回归测试，且写前未检查`options.signal`；若该API进入生产调用，应补齐覆盖和中止检查。账本记录的源哈希按892行以换行符连接且不带末尾换行计算。尚未声称等价的差异：确认交互由用户策略统一管理；结构化Memory的摘要/容量模型；HTML/SVG及栅格data URL边界；CSS属性白名单，以及独立inject_css的外链资源行为。

### structured-ui 增量验收（2026-11-07）

固定上游为`7ad6548e6678b47423d71118936c59d99dd37b89`的`28936..30102`行（1167行），SHA-256=`fada3b9c3713a44c552adb2030f93db77e7a1961f07568c317e2e4e28ff9a0d4`。AST复核确认59个顶层绑定名；首次映射报告中的67为计数错误，账本现按源码顺序登记完整59项，并列出生产路径和测试路径。

Native结构化页面UI使用白名单DOM建树、500节点/20层限制、危险URL拒绝、run owner清理。带动作的链接/按钮只响应可信点击，异步按钮用disabled与`aria-busy`防重复；`set_text`优先匹配组件内id，并支持普通文本、radio状态和剪贴板失败降级。创建控件使用ToolDispatcher运行时审批，不沿用模型`confirmed`往返；明确选择autonomous/fullAccess的用户策略可免逐次审批。`navigate`以location/hash完成页面动作，跨文档后由Native run/document绑定机制恢复，不保留油猴的页内导航恢复标记。

独立Claude/aigate首轮复核发现1个P1：`ask_agent`消息只带conversationId却复用当前选中的run；owner会话活动时可能以错误路径重复start并revision冲突，面板切到另一会话时则可能投递到错误run。现将ownerRunId与conversationId一同绑定到页面UI，隔离世界解析时校验两个ID；活跃owner run进入持久队列，终态/草稿owner run按原run续接，enqueue与run结束竞争时只在最新run已可续接时回退。新增App级双会话单测和MV3 E2E，覆盖等待工具期间排队、停止后队列仍保留。第二轮Claude/aigate只读增量复核确认初审P1关闭、无新P0-P2，账本状态升级为`native-upgrade-verified`。

`ask_user`/`render_ui`继续使用可恢复会话状态与租约；密码值只在目标页面控件中存在，提交失败清空本地值，保留`filling`意图供用户重新输入，而不是引入上游`delivery_failed`状态名。Page automations保留模型`confirmed`门控；反思日志改用IndexedDB而非GM设置存储。以上是已记录的原生机制差异。

| 检查 | 结果 |
| --- | --- |
| Extension定向单测 | 16个文件404/404通过；contracts的user-input测试1个文件8/8通过 |
| 类型/lint | Extension typecheck通过；13个改动TS文件Biome无错误，保留两个既有`noNonNullAssertion`警告；`git diff --check`通过 |
| 当前开发版E2E | `pnpm dev`加载本worktree`.output/chrome-mv3-dev`；隔离Playwright profile与本地Provider/page fixture，structured-ui.spec.ts 3/3通过：审批建树/合成点击拒绝/重复点击串行/停止清理、跨文档run恢复、ask_agent活动run队列与停止保留 |
| Production MV3 build | 合并后复跑通过；build ID=`6d9eafb860322e9d`，bundleHash=`6d9eafb860322e9d728614b2577e14e9f823020943acb33715a71c998a91bc8e`；`sourceCommit=480e0b46d3e55e7c544fa8ae97e01f0dc47a09db`，`sourceDirty=true` |
| 合并后Production MV3 E2E | 从上述`.output/chrome-mv3`加载扩展；隔离headless Playwright profile与本地Provider/page fixture，structured-ui.spec.ts 3/3通过；runner已释放 |
| 外部边界 | 未使用真实Provider、用户账号或生产网络；未做跨源OOPIF导航或真实页面视觉设计审查。非阻塞P3：成功路由会将页面面板切到owner会话；`agent.queue.add`依赖扩展生成的ownerRunId与私有bus，不再单独做tab校验；ownerRunId缺少conversationId时消息会被丢弃；enqueue竞争回退的双重失败直接显示配置错误且没有单独竞态测试。 |

### builtin-tools 增量验收（2026-11-07）

固定上游为`7ad6548e6678b47423d71118936c59d99dd37b89`的`30257..34315`行，4059行，ledger口径SHA-256=`b5ee48e176f65cbced2e3fe7733eaba360461741931a2857bd02e49eaf5b572e`。AST复核确认80个顶层绑定；范围内`TOOL_IMPL`包含70个方法，`verify_html`/`verify_js`定义从34317行开始，属于相邻`verification-tools`。全部绑定按源码顺序登记，映射到39个生产路径和37个单测/E2E路径。

本区覆盖浏览器页面/文件/模型/搜索工具、会话资料库、Agent设置/状态/记忆/脚本/技能、通知/Cookie/剪贴板、自动化/监控和扩展执行服务的工具入口；DOM事件、快照、标注存储、文件系统、下载超时、网络观测、校验器和扩展脚本底层按各自已验收region记账，不重复主张。

发现并修复Cookie高风险调用在autonomous与fullAccess中被通用自动授权满足的问题。`manage_cookies`的reveal、set、delete现在都要求Dispatcher显式用户grant，handler再核对grant；其他高风险Cookie API不会在无grant时运行。`notify_user`贯通停止信号：权限等待结束后复检，通知创建期间停止会清除该调用唯一ID的通知。Agent Library删除标注将AbortSignal交给Dexie事务；消息内容截到12000字符，tool-call参数序列化后截到2000字符；reveal仅在页面回报真实DOM标记已定位时报告成功；会话消息默认分页为20。

| 检查 | 结果 |
| --- | --- |
| 定向单测 | 28个Extension文件373/373通过，覆盖工具参数/注册、审批、取消、持久化、上传/下载、技能录制、搜索、会话资料库和错误恢复 |
| 类型/lint | Extension typecheck通过；7个改动TS文件Biome无错误；源码账本JSON解析通过；`git diff --check`通过 |
| Production MV3 build | 合并后复跑通过；build ID=`7c8e9a8ff72ce123`，bundleHash=`7c8e9a8ff72ce1231945fcb8937ec27e6dd7860c9ca73b3ad381810810d02144`；`sourceCommit=3d7c8ccf385474561de452c21308afec0081a407`，`sourceDirty=true` |
| 当前开发版E2E | `pnpm dev --host 127.0.0.1 --port 54234`加载worktree `.output/chrome-mv3-dev`；隔离Playwright profile与本地Provider fixture，`builtin-tools.spec.ts` 2/2通过：autonomous+fullAccess Cookie reveal停在用户审批、notify_user实际写入Chrome通知并验证回执ID；runner已释放 |
| 独立复核 | Paseo Claude/aigate agent `b619b4f9-88cc-4c47-be68-386c3b0e9275`两轮只读复核确认Cookie P1关闭、最终分页与CRUD断言有效、无剩余P0-P2；未运行测试/构建/浏览器 |
| 原生边界/P3 | Cookie对所有敏感操作始终逐次审批；Native会话历史把工具结果保留为独立`role=tool`消息，而非上游嵌套在`toolCalls[].result`中；notify_user回执只确认扩展API已接受提交，不声称OS已显示，不提供上游channel/uncertain字段；目前没有单测在标注写入后、Dexie事务resolve前主动中止的精确间隙 |
| 外部边界 | 使用本地Provider/页面fixture和临时headless Chromium profile，不访问真实账号或生产网络；已释放Playwright runner并停止本轮dev server |

### tool-execution-boundary 增量验收（2026-11-07）

固定上游为`7ad6548e6678b47423d71118936c59d99dd37b89`的`userscript/tampermonkey.web-assist.js` `34631..37305`行（2675行），SHA-256=`535f11ac564f97745d75d9be6c25ff2a5b53e32463cdaa5c7f9c824f47140a2a`。顶层绑定名共69个：60个函数、8个const和`toolApprovalCoordinator`单例let；账本按源码顺序列齐，并记录18个生产路径、23个测试路径。

Native Dispatcher按surface隔离工具，研究模式在fullAccess前执行工具白名单和`research/<taskCycleId>/`输出目录限制。一次性grant有并发消费互斥，过期或存储删除失败时不执行工具；敏感参数放入session存储信封，恢复前核对工具名、Run与版本后还原。审批卡片屏蔽重复Enter/Space及IME组合按键。普通工具结果限制200,000字符；大结果转为origin+conversation隔离的FileSystem fileRef，并由每个工具轮共享8,000 token预算控制读取和预览。工具已经执行但结果归一化失败时返回`UNCERTAIN_SIDE_EFFECT`，不自动重放。

普通JSON内嵌data URL现保持普通结果语义；小结果原样保留，超限结果按FileSystem fileRef合同外置。审批及Worker恢复的单个dispatch获得新预算，同一恢复批次共享状态。非阻塞原生差异：Native自动外置的大结果和既有fileRef回执投影都消费工具轮预算；上游`externalizeToolResult`的file分支使用`withoutFileReadBudget`排除此投影。预算无法容纳预览但文件已保存时，Native保留`ok:true`和fileRef并标记`projectionBudgetExceeded`；只有保存失败才返回失败回执。声明为asset/screenshot但无效的媒体由Native移除并fail-closed，上游则原样传递。`long-running-state-tools`已登记的RPC在途取消边界没有在本区修复。

| 检查 | 结果 |
| --- | --- |
| Extension定向单测 | 20个文件628/628通过，覆盖Dispatcher/research gate、grant并发与失败关闭、参数恢复、审批UI、FileSystem预算、工作流恢复与结果投影；新增断言锁定预算耗尽时已保存create_file回执仍为成功 |
| agent-core定向单测 | `run-agent.test.ts`与`tool-output.test.ts`共2个文件88/88通过 |
| 类型与lint | Extension typecheck通过；本区16个TS/TSX改动文件Biome无错误，3个既有warning和2条信息提示；`git diff --check`通过 |
| Production MV3 build | 合并后buildId=`b1f24d7b5fff286a`，bundleHash=`b1f24d7b5fff286a5e61f9658ec91dff4721e6becc5000f67d2dd7ee52cb2af4`；`sourceCommit=a108461dc9cda43b9e55890d7a4ed26e7ace0326`，`sourceDirty=true` |
| Production MV3 E2E | 合并后从`.output/chrome-mv3`加载扩展，`playwright test e2e/tool-execution-boundary.spec.ts`在隔离临时profile和本地Provider fixture下3/3通过：research越界写入拒绝、大结果跨Worker重载按fileRef读回、重复Enter不批准。runner已释放，临时profile已自动清理 |
| 独立复核 | Claude/aigate初审指出两项P3，已修复；第二轮指出已保存create_file回执在预算耗尽时被误标失败，已修复；第三轮指出保存失败+预算耗尽缺少断言及alignment 7项状态过期，现已补断言并同步账本。第四轮确认四项检查点通过、无新问题；未运行测试/浏览器，运行证据由主线程取得 |
| 外部边界 | 未使用真实账号、真实Provider或生产网络；headless MV3 fixture不证明真实登录态、系统级通知或所有页面权限配置 |

### server-tools 整区验收（2026-11-07）

固定上游为 7ad6548e6678b47423d71118936c59d99dd37b89 的 userscript/tampermonkey.web-assist.js 37306..37815 行（510行），SHA-256=b04c93348e690c089db88972b993c7fadb08fd8f9d0a90956e64921b7068b4c0。块内41个顶层绑定均按源码顺序登记，映射到ServerClient、固定工具注册、Remote Control coordinator/持久恢复、权限设置和TTS入口。

Native使用Bearer/Basic认证、拒绝重定向、不附浏览器Cookie，并将AbortSignal传入Server请求；普通请求默认8秒，Shell 120秒。Server连接代际由地址与凭据身份稳定派生，同配置的并发probe不会互相作废，Worker重建后仍保持相同代际，配置变化会拒绝旧probe；Shell审批由Pinned Server按当前用户身份和命令hash校验。server_shell恢复审批使用服务端命令hash，不把脱敏/截断的显示预览与原命令比较；本地审批地址统一经normalizeServerUrl比较。回归测试覆盖同一Server地址从无空白/尾斜杠变为首尾空白/多尾斜杠后重新解析并恢复审批。发现Server TTS两条原生链路沿用8秒默认值，短于上游15秒；已统一为15秒并补工具与RPC路由断言。Server health/tool清单通过schema校验，但执行固定allowlist里的7个工具；风险、输出信任与期限元数据需精确匹配。Server返回的超长JSON结果现在以有效JSON截断回执表达。401和瞬时连接失败会隐藏可选Server工具，避免阻断本地Run。portable config通过Extension Archive转换，保留本机地址和凭据，并拒绝覆盖可执行工具、执行模式和Provider路由等高危值；历史Server /config读写接口不再作为活动RPC。TTS单测覆盖二进制与JSON错误处理、data URL交接；未验证真实音频播放或Edge服务。

server_fs_write通过Native Dispatcher在guarded模式要求一次性用户grant；autonomous/fullAccess服从本机执行策略，不接受模型参数替代运行时授权。server_shell不论模式都要求本地grant；若服务端judge另外要求确认，则对同一命令hash走服务端approve/deny。相比上游autonomous模式，Native始终要求Shell本地用户审批，这是刻意加强。Remote Control许可指纹绑定Server地址与凭据；任务claim、Run/Tab/Document身份、终态outbox及恢复状态持久化。Worker启动时用现有document.identity恢复顶层页面绑定，再恢复Server task；这不依赖普通Run的resumeInterruptedRuns偏好。E2E实际将该偏好保持为false，暂停Provider流、停止扩展Worker，再唤醒并验证同一个task、同一个原Run完成，Provider请求数从首次1次增至恢复后的2次，且没有新建Run。取消恢复中的Run先中止本地执行信号，避免把用户取消报告成执行失败；终态事务只允许一个状态进入outbox。

| 检查 | 结果 |
| --- | --- |
| 定向单测 | 18个Extension测试文件244/244通过；覆盖并发probe、同凭据多次解析、401可选工具降级、Shell脱敏预览审批、TTS/RPC、Remote Control claim/recovery/取消与预算等路径 |
| 类型与lint | Extension typecheck通过；15个改动TS/TSX文件Biome无错误；git diff --check通过 |
| Production MV3 build | buildId=333aa84920b64ede，bundleHash=333aa84920b64ede83482b5f1189968f03b02e51598a94e98aa415246533d1b1；sourceCommit=e7a646524e04f38a38296e429c99b8587d26fef5，sourceDirty=true |
| Production MV3 E2E | `e2e/remote-control.spec.ts` 1/1通过；隔离临时Chromium profile、本地Server与Provider fixture；普通自动恢复偏好为false，扩展Worker真实停止后同task、原Run恢复并完成，Provider请求1→2且Run列表无新增项；临时profile已删除、region runner已释放 |
| 独立复核 | Claude/aigate初审发现1项P1、3项P2：Shell审批代际/显示预览匹配、并发probe、401阻断本地Run、恢复Run取消信号；均已修复并有回归断言。复核所称第二终态造成永久409 outbox不成立：仓储事务只接受首个终态；当前取消先abort执行器，终态竞态测试观察到cancelled。最终只读复核未发现新的P0–P2；提出的审批URL归一差异已统一使用normalizeServerUrl，并由带空白/尾斜杠的重新解析回归测试覆盖。复核未运行测试或浏览器，运行证据由主线程取得 |
| 原生边界 | Native不复制上游60秒Server健康心跳和三次失败断开提示；工具上下文重探Server，瞬时错误会暂时移除可选Server工具；`server.storage.*`旧RPC指向Pinned Server未提供且无当前消费者的端点；内容页若拒绝自动播放，TTS工具目前仍可能只报告请求成功。未来或自定义Server工具在固定allowlist之外会被忽略。未验证真实Edge TTS、VPS Shell、Server账号或生产网络 |

### tool-registry 整区验收（2026-11-07）

固定上游为 `7ad6548e6678b47423d71118936c59d99dd37b89` 的 `userscript/tampermonkey.web-assist.js` `37816..38582` 行（767行），SHA-256=`f8e852a209121fefafb393977a200237c6331cf830e5fe6d5fc9956ffb6ebcd2`。块内54个顶层绑定（22个const、32个function）按源码顺序登记，映射到强类型 `ToolRegistry`/`ToolDispatcher`、Apps操作注册和journal、子代理资源约束、常驻工具发现、记忆与Agent状态工具。账本列有23条生产路径和21条测试/E2E路径。

Native重复注册会报错且保留原执行器和目录顺序。Apps操作在审批前冻结目标、参数和摘要并绑定Run/Call；停止或撤销会回收尚未派发的准备项，已派发写入取消后进入`needs_verification`，只能对账而不重放。`search_tools`的授权写入遇到取消时会中止Dexie事务，避免持久化迟到授权。`open_tab(wait:true)`在五分钟到期时返回pending但保留后台任务观察器，Dispatcher为回执额外留五秒；回归覆盖pending后任务继续并最终完成。能力风险/执行器/重放策略由Native结构化capability承载，子代理文件引用限制为最多32项并按会话、文档和资源授权检查。

非阻塞差异：Native没有上游`sanitizeToolDefinitionForPolicy`模型定义清洗步骤，模型定义保留`confirmed`约定；实际执行由各工具校验与Dispatcher capability/grant策略控制，逐次审批服从当前运行模式；以常驻`search_tools`/`call_tool`和run/document绑定的definition digest grant替代上游仅在冷启动时的延迟定义；Native未给翻译工具注册`translation` surface；`cross_page`保留固定五分钟期限，`open_tab`等待超时则不终止后台任务。`server-remote` Apps来源在两侧均不开放。独立Claude只读映射未发现P0–P2；Apps逐状态投影和后台Run终态清理接线仍缺独立的逐分支回归断言，不阻塞收口。

| 检查 | 结果 |
| --- | --- |
| 定向单测 | 20个Extension测试文件433/433通过；覆盖注册冲突、工具发现定义/取消、Apps准备与审批取消/Run回收/派发后对账、子代理资源、记忆/状态定义及等待任务pending回执 |
| 类型与lint | Extension typecheck通过；13个改动TS/TSX文件Biome通过；`git diff --check`通过 |
| Production MV3 build | `buildId=f0f16aa511d41935`，`bundleHash=f0f16aa511d419352ec56a1d4c8fa59b963df9462bc6b9cf50065f6a4bc0ec29`；`sourceCommit=9c5d9260dda9bed2205c012df163abbc187a4d3b`，`sourceDirty=true` |
| MV3 E2E | production `tool-validation.spec.ts` 6/6；dev `agent-workflows` open_tab 1/1、`tool-save-discovery` 1/1、`memory-management` 3/3；隔离临时profile与本地fixture |
| 独立复核与边界 | Claude完成只读映射及固定SHA/54绑定核对。Grok最终差分静态复核确认无新增P0–P2、账本符号/路径数正确，并发现后已修复开头的旧计数；两位复核者均未运行本区测试/浏览器，433/433、typecheck、Biome、build与E2E结果由主线程取得。未使用真实Google账号、真实Provider或生产服务；工具定义清洗、translation surface与上游cold-start deferral差异已如实登记 |

### screenshot-engine 整区验收（2026-11-07）

固定上游为 `7ad6548e6678b47423d71118936c59d99dd37b89` 的 `userscript/tampermonkey.web-assist.js` `38583..39047` 行（465行），SHA-256=`7d5d0b37230731b2f960c8f42b9df90a2e99f736456e379a9c55ca95321a5976`。块内31个顶层绑定（11个const/let、20个function）按源码顺序登记，映射到11条原生生产路径和9条测试/E2E路径。Native用`captureVisibleTab`与CDP `Page.captureScreenshot`取代html2canvas CDN加载、DOM克隆和data URL产物；viewport、fullpage、element三种区域均保留限额、截图Artifact、model/HD图及`coord_scale`/坐标空间提示。视觉模型失败或未配置时，工具保留已保存截图与模型引用并提供经脱敏的解读错误说明。

截图捕获期间，Native按`chromeDocumentId`只对当前文档注入USER CSS隐藏扩展自有UI，确认UI已隐藏并检查文档身份；相同tab截图串行执行，结束后移除样式。若UI未能隐藏则不捕获；导航到新文档后不会把旧文档的样式清理操作作用到新页。截图UI隔离模块覆盖捕获成功、失败、取消、文档变更与同tab并发。P2“视觉解释失败丢失整条截图回执”与“扩展自有UI进入截图”已修复。`question`输入限制提高到4000字符，并在视觉提示中说明图片文字属于待分析数据，不是模型指令。

上游等待字体和图片就绪；Native按Chrome当前渲染状态截图，因此懒加载图和未完成字体加载可能缺席。Native以PNG Artifact和Chrome合成替代JPEG data URL/thumbnail；不承诺等待页面稳定到同一时刻的原子帧。没有使用真实Provider或用户登录态。

| 检查 | 结果 |
| --- | --- |
| 定向单测 | 6个Extension测试文件136/136通过；覆盖截图区域、像素/高度边界、Artifact回执、视觉失败与缺失、UI隔离清理/取消/并发、附件描述及Artifact存储 |
| 类型与lint | Extension typecheck通过；8个改动TS/TSX文件Biome通过 |
| Production MV3 build | buildId=`65cb6caac710ea74`，bundleHash=`65cb6caac710ea7485aa85ad003d6a531c9bf4aab2bbab2de8c4b644cb2da36f`；sourceCommit=`27c7a7d0b5890959088507c29afb78fbd1d694f7`，sourceDirty=`true` |
| Dev MV3 E2E | `e2e/cdp.spec.ts` 1/1通过；隔离Playwright profile加载当前worktree WXT开发产物，验证扩展自有UI的洋红哨兵像素不在截图中、捕获后UI恢复，以及debugger detach后再次截图成功。runner已释放 |
| 独立复核 | Claude只读映射确认固定hash、31个上游绑定和行为映射；Paseo Grok 4.7（agent `b960ef9c-0358-422a-ad21-e90cf2e9fbc5`）对当前最终diff复核确认无P0–P2、绑定顺序及路径/计数一致。该复核未运行测试、构建、浏览器或网络，运行证据由主线程取得 |

### screenshot-recognition 整区验收（2026-11-07）

固定上游为 `7ad6548e6678b47423d71118936c59d99dd37b89` 的 `userscript/tampermonkey.web-assist.js` `39048..39633` 行（586行），SHA-256=`25c1f4093464b9d330e649548e31112a6752421f66ee8fe7a6f0416105cfa602`。块内21个顶层绑定按源码顺序登记，映射到13条原生生产路径和8条测试/E2E路径。Native以全局快捷键在当前页截取或请求Chrome系统屏幕共享，再以Shadow UI区域选取、移动/八向缩放，裁为PNG文件并提供复制、下载和加入主/Inline草稿。屏幕流只读一帧后立即停track；抓取期间临时隐藏扩展Shadow host，完成后恢复。

本区首轮审查发现快捷键可在首个捕获尚未完成时重入；两次异步捕获可能按反序恢复Host样式，使扩展UI最终留在隐藏状态。`captureActive` 现覆盖捕获、选区对话框和动作完成三个阶段，屏幕截图动作有同步busy锁，异步草稿插入失败时保留选区以便重试。Escape取消会阻止继续冒泡到页面的键盘处理器。回归断言覆盖捕获/对话框期间忽略重复快捷键、取消后可重试、动作在途时不重复裁剪，以及Escape取消并停止冒泡。

| 检查 | 结果 |
| --- | --- |
| 定向单测 | 3个Extension测试文件132/132通过；覆盖截图入口防重入、主/Inline附件路由和持久化、source屏幕捕获超时与成功释放、框选移动/八方向缩放和Escape冒泡边界 |
| 类型与lint | Extension typecheck通过；5个改动TS/TSX文件Biome无错误，显示2条不相关的既有`noNonNullAssertion` warning |
| Production MV3 build | buildId=`a98c8f640e80c113`，bundleHash=`a98c8f640e80c1137ef9f2af1f54511bbabc3c40903ff6371e110d288ad8b7ce`；sourceCommit=`fb1d8bfdc961cf70b282b4b9dd5126d484578cee`，sourceDirty=`true` |
| Production MV3 E2E | `e2e/capture.spec.ts` 2/2通过；隔离Playwright profile与本地Provider/page fixture。真实扩展在page截图时排除Shadow host中的洋红哨兵像素并恢复host可见性；区域截图附件可进入主草稿和已有Inline对话。runner已释放，浏览器进程已退出 |
| 独立复核 | Claude（agent `b915ebe2-5a7e-448d-9a66-df3883365897`）完成固定SHA/21绑定和行为族只读映射，无P0/P1；Paseo Grok 4.7（agent `f1efc47b-26aa-4d44-8f38-d04997d93041`）对最终diff复核无P0–P2，并确认重入锁、Escape行为、绑定、路径及剩余计数一致。两位复核者均未运行测试、构建或浏览器；执行证据和build-info由主线程取得。截图模式/格式/额度、body滚动及复制/下载覆盖差异已登记 |

非阻塞差异与剩余验证：Native screen mode直接交给Chrome共享来源选择器，没有上游的二次确认弹窗；媒体元数据2秒超时直接失败，按Chrome实际来源/权限失败关闭；截图模式只有全局设置而非上游站点级覆盖；裁剪保留全分辨率PNG而不另存JPEG缩略图；2px选区阈值比上游5px更小；草稿超限时报告失败而不创建`original_not_saved`占位附件；页面遮罩未显式锁定body滚动，固定遮罩下的滚动边界未实测。复制、下载按钮和真实Chrome屏幕共享选择器未在E2E覆盖；screen模式单测覆盖超时与成功停流，但不覆盖系统共享选择器本身。

### attachments 整区验收（2026-11-07）

固定上游为 `7ad6548e6678b47423d71118936c59d99dd37b89` 的 `userscript/tampermonkey.web-assist.js` `39634..40291` 行（658行），SHA-256=`156f8224e089995dddb84dbc1e57356aca66670886c20f893ee4e1f3b90930eb`。40个顶层绑定（4个let、5个const、24个function、7个async function）按源码顺序登记，对应24条生产路径和16条测试/E2E路径。Antigravity只读映射确认上游切片、绑定与行为族。

原生用`ConversationDraftRepository`和`ConversationDraftController`将附件ID与文本草稿一起写入IndexedDB，通过revision CAS保护跨窗口更新；上传原件保存在内容哈希去重的Artifact blob中，canonical message和draft只持有Artifact ID。发送成功后才消费已提交草稿，Agent启动失败时附件仍留在草稿。主面板、Side Panel与Inline共用选择、粘贴、拖放和附件托盘，限制每草稿20项、单项30 MiB、合计50 MiB；粘贴超过4000字符时转成文本附件。

原生Artifact RPC此前只接受14,000,000个Base64字符，和草稿30 MiB上限冲突；现在共享30 MiB字节上限并将Base64字符上限设为精确编码大小。Chrome与内存Artifact源都在传输/保存前归一化文件名：trim、空名回退为`未命名文件`，超长名按255 UTF-16单位截断且不拆分Unicode码点。文本附件进入模型请求时用`local-file`不可信数据投影，合计最多200,000字符；截断正文和因预算耗尽未发送的正文都会明确标出，且不会截断在emoji代理对中间。二进制附件只给出元数据。图片保留原始Artifact，由Provider投影每次请求最多4张/12 MiB并提示省略项；不支持视觉输入时沿用`MultimodalFallback`。运行中的Run禁止加入新附件，提示等待本轮结束。

与上游相比，Native以完整Artifact原件替代压缩JPEG预览图，使用固定字符预算而不是按模型上下文比例分配文本额度，并按Provider请求上限裁减图片；附件不能加入正在运行的任务。Side Panel采用共享Composer/托盘实现，但本轮没有单独跑Side Panel附件拖放E2E。

| 检查 | 结果 |
| --- | --- |
| 定向单测 | 12个Extension测试文件334/334通过；覆盖草稿revision与发送消费、附件持久化/回读、文件名和容量、文本截断/预算耗尽提示及Unicode边界、图片预算提示、主/Inline交互与会话导出 |
| 类型与lint | Extension typecheck通过；9个改动TS/TSX文件Biome通过；`git diff --check`通过 |
| Production MV3 build | buildId=`5c7d52e12bc6999a`，bundleHash=`5c7d52e12bc6999af11d072d621a0521072960d32fb7c821f07be784076ecad4`；sourceCommit=`e8ce02e2c349e1748dbe4b918c36510ee352ce61`，sourceDirty=`true` |
| Production MV3 E2E | `e2e/research.spec.ts` 附件用例3/3通过：正常附件在扩展页刷新后保留预览/下载，30 MiB上限文件穿过实际Chrome runtime RPC，发送后刷新并下载，字节数和SHA-256与原件一致；20个附件仅以Artifact ID引用。使用隔离Chromium和本地fixture；浏览器进程退出后释放runner |
| 只读映射与终审 | Antigravity映射确认固定SHA、40个绑定和生产/测试路径。Paseo Grok 4.7（agent `e7eb4531-c079-4af9-92e5-e1b967fd195d`）最终差分复核无新P0-P2；指出的内存Artifact源文件名归一、emoji截断边界和30 MiB浏览器验证差异已补修，测试与E2E证据由主线程取得 |

## 本轮运行证据

| 检查 | 结果与范围 |
| --- | --- |
| 4文件定向 | `pnpm --filter @web-assist/extension exec vitest run src/features/agent/complete-tools.test.ts src/features/agent/magnet-search-parity.test.ts src/features/tools/dispatcher.test.ts src/features/tools/grants.test.ts --maxWorkers=1`，最终162/162通过 |
| 最终完整扩展回归 | `pnpm --filter @web-assist/extension exec vitest run --maxWorkers=1`，323文件、3529/3529通过，400.88秒；非全仓递归测试 |
| 侧栏回归 | 候选和原始基线各62/62；最终等待条件修订后的候选62/62 |
| 类型/构建 | extension typecheck与MV3 build通过；最终buildId `51af42b5812ff2d1`，bundleHash `51af42b5812ff2d181d14d6d1a55d27832eb769821b50c572f6e55cc9ab5bee2` |
| 构建来源 | `sourceCommit=4672650b5cac02ae688756a6e6bf062a4bba7dc3`、`sourceDirty=true`，包含本轮最终产品代码；不称干净提交构建 |
| 浏览器 | `playwright test e2e/sandbox-verification.spec.ts` 5/5；最终补修构建上另跑成功链1/1，含运行时/延迟错误、CSP网络隔离、>10000彩色像素和iframe清理；[最终现场](region-acceptance-sandbox-20261106.png) |
| 脚本 | 根目录`pnpm test:scripts` 68/68 |
| lint | 6个改动代码文件Biome 0 error / 5存量warning；与原始基线同一SidePanelChat文件诊断一致；`git diff --check`通过 |
| result-timeout单测 | UserScript、tool-result、dispatcher三文件85/85；download/complete-tools 89/89；ServerClient metadata 15/15；其他区域定向组见原运行日志 |
| result-timeout真实dev E2E | 在持续运行的`pnpm dev`生成目录`.output/chrome-mv3-dev`重新加载，`e2e/result-timeout.spec.ts` 最新1/1通过（24.5s）；本地fixture模型/网页、真实MV3/Chrome Downloads API及慢速本地下载流 |
| result-timeout现场 | [dev扩展截图Artifact预览](region-acceptance-result-timeout-dev-20261106.png)；临时profile和本任务隔离runner已清理，`managed-task`侧栏会话未触碰 |
| result-timeout类型/lint | 新增UserScript broker结果、timeout常量及E2E慢速下载fixture后extension typecheck通过；改动代码Biome 0 errors，workflow.test有3条既有warning/2条既有info；`git diff --check`通过 |
| multi-session单测 | 25个定向单测文件、523/523通过；覆盖runtime event/lifecycle、monitor、scheduler/plugins、workflow/queue/recovery、draft与状态投影 |
| multi-session类型/lint | extension、contracts、agent-core typecheck通过；`git diff --check`通过；Biome无error，保留`r4c-queue.spec.ts`中原有1条`noNonNullAssertion` warning |
| multi-session真实MV3 dev E2E | `pnpm dev --host 127.0.0.1 --port 54230`输出 `.output/chrome-mv3-dev`；显式用`WEB_ASSIST_E2E_EXTENSION_PATH`加载。`monitor.spec.ts` 1/1、`r4c-queue.spec.ts` 1/1通过，使用隔离Playwright profile及本地fixture |
| long-running-state-tools单测 | 28个Extension测试文件、572/572通过；另有Contracts 1文件5/5通过；涵盖变量/共享库/权限、跨页传输、会话仓储/租约、设置映射、标注、运行时事件/调度和恢复 |
| long-running-state-tools类型/账本 | Extension typecheck、改动文件Biome、`audit:upstream`、`audit:upstream:index`和`pnpm audit:source-ledger:progress`通过；上游固定行覆盖率100% |
| long-running-state-tools production build | `pnpm --filter @web-assist/extension run build`通过；buildId=`d140f3abd3c70d33`，sourceCommit=`85a7975a1e1c786f42e3fe3e214f8c8f66defb6e`，sourceDirty=`true` |
| long-running-state-tools真实MV3 E2E | 隔离Chromium加载`.output/chrome-mv3`，`e2e/conversation-state-tools.spec.ts` 1/1通过：真实`var_save`→Worker停止/唤醒→同会话续跑`var_load`，并验证活动Run在Worker重启后恢复；本地Provider/page fixture，无外网 |
| 上游输入 | 先前`pnpm audit:upstream`无warnings、`pnpm audit:repo`凭据审计通过；本轮`pnpm audit:source-ledger:progress`通过，固定行覆盖率100%。当时严格完整检查应因剩余29个Client区域和1个Server Logo失败，门禁定义未修改 |

首轮完整扩展回归3527过/1失败，323文件、3528测试，426秒。失败在SidePanelChat.test.tsx:370：新消息已显示，但目标按钮依赖的draftView仍未就绪，测试立即getByRole查找失败。原条件改为await findByRole等待目标按钮（名称、Tab 2描述及返回原会话的检查均未放宽），未改侧栏产品代码。原始失败和候选/基线单独62/62均保留；release补修及等待修订后，最终全量323文件3529项全部通过。

本地日志：`/tmp/wa-region-full-vitest.log`（首轮）、`/tmp/wa-region-full-vitest-final.log`（最终）、`/tmp/wa-region-final-targeted.log`、`/tmp/wa-region-final-typecheck.log`、`/tmp/wa-region-final-build.log`、`/tmp/wa-region-script-tests.log`、`/tmp/wa-region-upstream-audit.log`。这些日志是本机可复核产物，非永久分发文件。

实际Chromium为仓库已有channel，专属临时profile，加载本worktree的真实MV3构建，宿主页和provider为本地fixture；不代表真实Provider、用户Chrome登录态、Google账号或生产Server验收。浏览器协作资源 `wa-region-acceptance-isolated-runner`，与managed-main独立。

## 逐区推进续批（2026-11-06）

### 磁力搜索整区验收完成

该区域固定 `7ad6548` 的 SHA-256 为 `7907bf56e27bc6dee13c94d8d5609f7dd2e84e4ebc7bf20308307ae00486dd83`，原始完整124行由 parity oracle 执行。外部边界是实时公网索引不作可用性或TLS/UA SLA；行为验收通过合成站点内容加真实Server HTTP/Auth/FetchGateway及真实MV3扩展完成。

新增Server请求断连时取消下游DNS/HTTP：Fastify把reply close/request aborted传至gateway signal，Node request接收signal；取消不成为站点级部分失败，响应socket与索引连接关闭。extension adapter每个Server request timeout设16s（共享默认8s）、search工具总时限20s；传输错误最多重试2次（1s/2s），认证/HTTP/SSRF拒绝不重试。扩展请求2MiB但Server对文本抓取硬限200KiB，truncated响应整体拒绝。Server UA与u3c3 token引号/编码行为如实记录为native差异。

| 检查 | 结果 |
| --- | --- |
| Extension + 完整VM差分 | 8个测试文件238项定向回归通过，包含磁力与取消Port；Server请求16s超时覆盖额外由9s慢索引真实HTTP测试通过 |
| Server fetch/Auth/SSRF | 11项定向回归通过；新增真实loopback HTTP socket断开路由测试通过；Server typecheck和AST parity审计通过 |
| 真实dev扩展E2E | `pnpm dev` 加载当前worktree `.output/chrome-mv3-dev`；dev目录识别1/1、磁力失败/恢复1/1、sandbox取消移除1/1、sandbox验证错误/CSP/像素/清理5/5 |
| 现场截图 | [pnpm dev扩展和磁力搜索结果/恢复](region-acceptance-magnet-dev-20261106.png)；取消sandbox截图随Playwright测试附件 |

独立Claude复核认可此区域按该边界关闭；报告：[磁力区域复审](../reviews/magnet-acceptance-claude-20261106.md)。未把公开索引实时状态作为产品成功率证明。

### verification-tools 整区验收

固定上游 `7ad6548` 的 `34316..34430` 共115行，SHA-256=`d5e54a6bd5afc5ecfa2b3798b93da592db8d6b87c89b7cd0137a7d3f7189f58c`。逐符号核对 `verify_html`/`verify_js` 的输入大小、静态解析、隔离运行、运行时/Promise/资源错误、视觉预览、截图Artifact及cleanup。除前述报告保留、失败降级和取消恢复外，本轮补齐production `scrollVerification` 可取消端口、即时滚动与实际scrollX/Y回执；横纵向拼接按实际偏移裁剪，无法覆盖时显式返回visualError而不落错位图。

| 检查 | 结果 |
| --- | --- |
| Extension定向回归 | 4个测试文件121/121通过，覆盖parsererror与静态错误/额外安全警告、sandbox等待取消、可信sender把signal传入scroll命令、实际偏移裁剪、维度截断、256段上限、Artifact/视觉/cleanup失败与恢复 |
| 类型/lint | extension typecheck通过；9个改动源文件与E2E文件Biome通过；`git diff --check`通过 |
| 当前开发版E2E | `pnpm dev --host 127.0.0.1 --port 54230` 正在运行，明确加载本worktree `.output/chrome-mv3-dev`；dev目录识别、运行时错误、Promise拒绝、长页、2D像素拼接、五类失败、verify取消、滚动等待取消共12/12通过 |
| 图像检查 | 9000px长页在smooth+snap样式、短视口和同层遮罩下保留底部像素，面积不超过8M；700×600二维四色图的四角像素精确匹配 |
| 页面截图 | [dev扩展长页拼接现场](region-acceptance-verification-dev-20261106.png)；浏览器为仓库Playwright临时profile，非用户Chrome登录态 |

已知原生差异：HTML静态解析由parse5替代DOMParser；parsererror元素与上游同样结论性失败，parse5额外的部分恢复性警告不会阻止sandbox，`javascript:` URL会被拒绝、inline event仅警告。视觉产物是分段PNG Artifact而不是上游单帧JPEG及thumbnail/HD data URL，拥有16,384px单边、8M像素和256段保护，但没有独立PNG编码字节上限。多段截图按顺序采集，不提供动态页面原子帧保证；超限与截图/解释失败均保留静态和运行报告并返回visualError。未使用真实Provider、用户登录态或生产服务，未声称视觉字段完全等价。

独立只读复核：[verification-tools复核](../reviews/verification-tools-review-20261106.md)。

### iframe-renderer 区域验收

固定上游 `7ad6548e6678b47423d71118936c59d99dd37b89` 的 `userscript/tampermonkey.web-assist.js` `40292..40626`（335行），SHA-256=`4413522444de7759e991a8aa7a249aab7fa710f75185573a8e4add70a1cb72c0`。按源码顺序映射13个绑定，覆盖错误/截图桥、资源加载、拖拽遮罩与预览盒、iframe销毁/等待/截图/保留。上游调用点包括 `verify_html`、`verify_js`，以及区域外工作区入口 `openFileDescriptorHtmlPreview`。

原生验证使用文档绑定的 `sandbox=allow-scripts` iframe、opaque origin、限制网络的CSP和检查消息来源与随机channel的错误桥；工具Port断开会取消在途验证并销毁iframe。视觉验证改用CDP分段截图并保存为PNG Artifact。附件HTML默认安全预览，用户明确点“运行 HTML 预览”后才执行内联脚本，运行模式仍禁止网络。

| 检查 | 结果 |
| --- | --- |
| 定向单测 | 7个测试文件139项通过；complete-tools仅运行本区匹配用例，另88项无关用例跳过。覆盖CSP、消息边界、取消/超时清理、Artifact safe/run状态、Artifact持久化、CDP tile截图、失败回执保留和FAB指针捕获拖动 |
| Production MV3 E2E | `research.spec.ts` HTML附件safe/run与网络隔离通过；最终版回读Artifact字节、等待iframe srcdoc、fetch拒绝和connect-src CSP事件后重复3/3。此前诊断版曾一次显示空帧，最终版未复现；`sandbox-verification.spec.ts`错误、parser/resource/CSP拒绝、长页及二维像素拼接9/9；`verification-cancel.spec.ts`iframe清理/重试与滚动取消2/2。共12项不同用例通过 |
| 构建与来源 | buildId=`5c7d52e12bc6999a`，bundleHash=`5c7d52e12bc6999af11d072d621a0521072960d32fb7c821f07be784076ecad4`，sourceCommit=`24a89ce5c36bc7b840a834d552c5cce937a80843`，sourceDirty=`true`（dirty仅含E2E/文档改动，扩展源码与构建基线相同） |
| 浏览器与资源 | 本地provider fixture + 临时Chromium profile加载本worktree的production MV3；进程和profile均已退出/删除，`wa-region-acceptance-isolated-runner`已释放。未用真实账号、Provider或生产服务 |

独立Claude/aigate只读映射未发现P0-P2。最终差分复核发现E2E网络断言存在假通过窗口：原测试没等fetch settle，可能在请求到达前关闭frame；现改为等待fetch拒绝和connect-src CSP事件，production MV3复跑3/3通过。记录的非阻断P3：HTML源码文件在FileWorkspace中仍只显示源码，没有渲染预览；Artifact预览以modal替代可拖动/缩放浮层；verify_html恒阻断远程图片、脚本和连接并将资源错误视为失败，上游则在宿主页CSP允许时可以加载外部资源；被测HTML与错误桥处于同一frame realm，可伪造自己的错误/尺寸/滚动回报；command-port把执行异常归并为通用“页面校验失败”；最终断言前的一次E2E曾出现空预览帧，增加字节和srcdoc内容断言后重复3次通过，原因尚未确认。这些边界不影响主机隔离或取消清理结论。

### custom-tools 边界映射（2026-11-07）

固定上游 `7ad6548e6678b47423d71118936c59d99dd37b89` 的 `40627..40629`（3行），SHA-256=`158f8e63d4ca825e29b9b5243245b29ef9f34e5160bff03b0b78a838eb60a757`。这三行只有自定义工具区块标题和 GM 跨域传输/取消约定，没有可执行绑定；`gmFetch` 从 `40630` 开始，属于相邻的 `network-layer`，其映射与差异见下节。因此本区维持 `mapped`，不将注释映射等同于功能整区验收。

原生替代路径分开实现：registered page tool 的 `fetch.page` 直接调用页面原生 `window.fetch`；只有 `gmFetch/fetch.gm` 检查 `connectOrigins`，执行 signal 会通过 page bridge 取消调用。`manage_tools` 的 page runtime 对应上游 page helper 集合，并额外提供 `page`、`fetch.page/gm` 和 invocation signal；取消通过同一绑定 world 注入并等待确认，失败或两秒未确认会报告 `UNCERTAIN_SIDE_EFFECT`。特权 `manage_tools` 工具通过五分钟、绑定 Chrome document 的 grant 调用 Service Worker fetch，撤销 grant 会中止在途请求；`call_script` 有独立的脚本/网络权限 grant。没有提供贯穿这些执行域的通用 GM 兼容层。

针对旧状态 `5f3bfef` 的只读复核曾报告两项页面工具取消问题：取消注入失败仍被当作已取消，以及执行结果可能在取消确认前返回。当前 `8567343` 已加入同 world 取消确认；注入失败或两秒未确认会返回不可重试的 `UNCERTAIN_SIDE_EFFECT`，执行先完成时也会等待取消确认后再决定结果。`user-scripts.test.ts` 覆盖迟到成功与注入失败，`runtime-tools.spec.ts` 覆盖停止后 fetch 中止及后续恢复。复核提到的 invocation signal 覆盖调用方 `options.signal` 与固定上游 page helper 的 `currentSignal || options.signal` 优先级一致，不构成迁移差异。

发现的迁移差异：

- **P1，特权工具上下文**：当前只暴露 `fetch` 与 `files.readBytes/stat`，缺少旧运行时的 `page`、`state`、`shared`、`progress`、`waitFor`、`log`、`files.save/writeStream/read` 等能力，依赖这些 helper 的工具需改写。
- **P2，`run_js`**：Chrome User Scripts 直接注入代码，没有上游的 `runtime.fetch.gm`、文件、共享状态和进度等运行时对象。执行 signal 在注入前检查，但无法停止已运行的页面代码。
- **P2，特权broker传输策略**：原生broker不做上游 `gmFetch` 的有限重试，并收紧为不带凭据、拒绝重定向、请求/响应字节上限、并发限制和五分钟 grant TTL；这些限制不代表页面原生 `fetch.page` 的行为。
- **P3，特权broker响应形态与宿主**：broker响应没有 `ReadableStream` body，网络请求由扩展 Service Worker 发出；页面 `fetch.page` 保留浏览器原生 `Response`/body 和页面网络语义。

| 检查 | 结果 |
| --- | --- |
| Direct unit tests | 7个测试文件205/205通过，覆盖 page helper/origin/取消、特权broker grant/限制、call_script执行授权与结果、run_js User Scripts执行门及参数校验 |
| 隔离 dev MV3 E2E | Playwright加载本worktree的`.output/chrome-mv3-dev`；测试启动时HEAD=`8567343`、工作树dirty。dev输出不含`build-info.json`，这记录的是启动时源码状态，不是产物内嵌的构建来源证明。`runtime-tools.spec.ts` 5/5、`callable-script.spec.ts` 6/6、`tool-validation.spec.ts` 6/6通过。首轮两次出现 `enableUserScripts()` 后MV3 wake handshake超时；相应单例与整文件重跑均通过，未放宽断言。使用本地fixture与Playwright临时profile，没有真实账号或公网服务 |
| 覆盖边界 | E2E 覆盖 page tool normal/declared-origin/取消恢复、跨文档持久工具、特权broker、call_script 版本审批/嵌套工具/停止与超时、工具schema拒绝；没有覆盖 `run_js` 的上游 `runtime.fetch.gm/files/state/shared/progress/waitFor/log` 运行时。特权 custom tool helper 同样缺上游完整集合；这些差异仍记录在本区和相邻 `network-layer`，因此本区保持 `mapped` |

### network-layer 区域映射（2026-11-07）

固定上游 `7ad6548e6678b47423d71118936c59d99dd37b89` 的 `40630..41826`，SHA-256=`dc1e69511ec77926f8feef0893b2126a080d117fda44c83146d0988aadbb52d2`。ledger 哈希范围含末尾空行 `41826`（故为1197行）；最后一个可执行顶层绑定 `runCustomTool` 在 `41812`，可执行代码止于 `41825`。区间有40个顶层绑定，覆盖 GM/Fetch 与流式请求、HTTP错误、page/privileged helper、站点工具审批和 schema 编译。映射到原生 provider adapters、extension background fetch、AnySearch/search provider、page-tool bridge 与 privileged fetch broker；完整绑定和路径清单见机器账本。

原生 model provider 使用扩展 Service Worker 的 Fetch，并由 `agent-core` provider adapter 解析 OpenAI-compatible、Anthropic、Gemini SSE；取消会传到 Fetch/Response reader。Native没有 GM 请求通道。`llmRequestMode` 仍留在设置中以兼容导入；schema 注释说明原生固定使用 background fetch，`auto/fetch/gm` 不切换实际传输。registered page tool 的 `gmFetch` 在上下游都执行 allowlist 后走页面 `window.fetch`，仍受页面 CORS；特权工具才经文档绑定 grant 走 background broker。

已确认的迁移差异：

- **P1，managed 特权工具上下文**：page runtime 已映射上游 `$`、`$$`、`click`、`text`、`input`、`json`、`sleep`、`gmFetch` helpers，并提供 invocation signal；同一绑定 world 的取消注入得到确认后才报普通中止，注入失败或两秒超时则标记 `UNCERTAIN_SIDE_EFFECT`，迟到成功不能提交。特权实现仅得到 `fetch` 和 `files.readBytes/stat`，旧 `page/state/shared/progress/waitFor/log` 及 `files.save/writeStream/read` 脚本需要改写。相关路径与 `runtime-customization` 证据也见 `custom-tools` 边界段。
- **P2，工具网络重试与同源代理**：上游调用搜索抓取的 `gmFetch` 显式设 `retries:2`，网络错误/超时最多三次、按1s/2s退避；原生 `web_search` 和 `fetch_url` 的网络失败是单次请求。AnySearch 的多 key 轮换只处理部分 HTTP 状态，model provider 的重试策略不覆盖这些工具调用。另一个有限差异是依赖活动页面 Cookie 的同源 LLM 反代：上游页面 fetch 会带同源 Cookie，MV3 Service Worker fetch 不共享活动页面 Cookie。
- **P3，注册边界与错误/响应形态**：原生拒绝带尾斜杠的 `connectOrigins`，上游会规范化；特权/持久化 site-tool 注册路由遇名称冲突时拒绝整个批次，而上游逐个注册并可部分成功；原生没有上游被拒后30秒不再弹窗的 cooldown。特权 `fetch` 不处理调用方的 `init.signal`，取消由 run/grant 管理。上游会剥离合成的 `confirmed` 参数；原生审批使用 Dispatcher grant，外部调用若仍携带 schema 未声明的 `confirmed`，严格参数校验可能拒绝。错误体上限为原生2048字节、上游4096字符；特权 broker 将响应缓冲后以 base64 返回，默认2MiB、上限5MiB，没有 `body.getReader()` facade；model SSE 路径仍使用真实流式 `Response.body`。原生编译更宽容：坏工具单项诊断，不使整个范围失效。

| 检查 | 结果 |
| --- | --- |
| agent-core provider/SSE | 6个测试文件155/155通过，覆盖 HTTP 错误、重试预算、分帧、结束标志、流式取消和 provider 请求/事件映射 |
| Extension 工具与搜索 | 13个测试文件330/330通过，覆盖 page helper/origin/cancel、站点注册、schema oracle、特权 grant 与限额、工具编译/校验、搜索及 `fetch_url` URL 边界；agent config 测试验证 `llmRequestMode` 持久化，不证明它会切换传输 |
| 页面工具取消后续复核 | 执行器/调度器/runtime customization 3个测试文件89/89通过；覆盖主执行先返回但等待取消确认、注入失败和超时保留 uncertain，以及页面 registry 清理。Extension typecheck通过；最新隔离 dev MV3停止/恢复用例1/1通过 |
| 类型检查 | `@web-assist/agent-core` 与 Extension typecheck 均通过；合计19个定向文件485/485 |
| 证据边界 | 所有定向请求使用注入 Fetch 或本地 fixture；此前 `runtime-tools.spec.ts` 的 dev MV3 本地 fixture 3/3 只覆盖 page tool、reload 恢复和特权 broker 请求。现有 `provider-stream-lifecycle.spec.ts` 已登记但本轮未运行；不代表真实 provider/搜索 API 或整区通过 |

无 P0。`network-layer` 状态由 `unreviewed` 更新为 `mapped`；已完成绑定映射，保留上述 P1/P2/P3，未标为 `native-upgrade-verified`。

### annotations 区域行为验收（2026-11-08）

固定上游 `7ad6548e6678b47423d71118936c59d99dd37b89` 的 `41827..42573`，747行，SHA-256=`fb28c579c3825acb584052e3bc54e40caad5373f69c5ee48f16922c75c6b7c51`。逐项核对41个顶层绑定；旧账本误把 `scheduleAutomaticReconcile`（21382）和 `deleteOrphanAnchor`（14970）算入本区，现已更正。完整绑定与生产路径见机器账本。

原生 V3 Repository/Service 使用 revision CAS、requestKey 幂等、Dexie事务、undo 和有界配额；选区引用使用 TextQuote，跨段落/列表/表格单元格的用户标注按块分组写入同一事务，重选组子集只返回实际选中的成员。32K 上限按过滤后的选区文本统一校验；Agent Library 页面范围和来源页导航复用同一 pageKey 规范化，包含 `_wa_task` 与查询编码。Content renderer 用 Light DOM `mark`/outline 展示，保留宿主文本节点，并通过 MutationObserver 和延迟补扫修复宿主替换节点；annotation-sync 只通知匹配 pageKey 的顶层文档，失效收件标签页不会把已提交写入报告成失败。用户翻译/解释沿用 ResearchAnchor 持久化 pending/完成/失败结果；Agent `manage_annotations` reading aid 仍使用 V3 annotation records。

失败、取消和恢复证据：`annotation-v3.test.ts` 在事务写入钩子中取消并注入操作表写失败，均断言记录/操作回滚、没有提交通知，且原 requestKey 可以重试成功；另覆盖冲突、部分成功、撤销及幂等重放。renderer 测试覆盖 DOM 替换、未解析目标后恢复、组内单项 Provider 失败后继续、修订冲突保留编辑草稿；annotation-sync 测试覆盖跨文档通知、陈旧文档拒绝和接收标签页关闭。跨块用户选区曾是 P2：原生现在按块产生共享 groupId，详情卡对整组改色；回归覆盖同组命中与隔离页面、跨块和32K边界。

仍保留的 P3 原生差异：TextQuote 没有上游 `Range.findText` 快路径，候选评分、64字符上下文窗口和无50候选上限不同；超过32K的选择明确不保存，而上游保留 previewOnly 卡片状态；跨块批注会把同一条用户 note 写入每个组成员；用户翻译/解释的持久记录类型是 ResearchAnchor；组删除用 V3 原子批量和回读，不复刻上游逐项三次冲突重试；DOM 补扫节奏由完成时机和MutationObserver驱动，SPA监听直接包装 pushState/replaceState；原生增加每origin 5000条/10MiB及阅读辅助200条/512KiB配额。真实站点与不同浏览器版本未在本区验证。

| 检查 | 结果 |
| --- | --- |
| 定向行为测试 | 研究/annotation及Agent Library 7个文件146/146；PageAgentApp 4项选区测试通过（117项无关测试跳过）；complete-tools 4项 annotation 测试通过（93项无关测试跳过）；Extension typecheck通过 |
| Dev MV3 E2E | 初轮验收使用 `pnpm dev` 生成并加载 `.output/chrome-mv3-dev`、本地Provider/page fixture和隔离headless Chromium；`research.spec.ts` 6/6（选区布局/恢复、保存编辑删除、跨块分组与组操作、组重试失败隔离、来源页、窄屏几何），另翻译 pending/恢复/晋升用例1/1。审查后补修了组子集匹配、32K输入计数和Agent Library pageKey归一；这些增量由定向单测及typecheck复验，本轮未重跑MV3 E2E。曾有一次在WXT dev server已停止后运行的翻译用例因HMR `ERR_CONNECTION_REFUSED` 未能初始化；保持dev server运行后重跑1/1通过 |
| 构建与资源 | 测试启动时worktree HEAD=`0bda6b6`、dirty=true；dev输出没有`build-info.json`，该值只记录启动时源码状态，不是产物来源证明。测试profile和浏览器进程已退出，`wa-region-acceptance-isolated-runner`已释放；未用真实账号或公网服务 |

补修后 Grok 4.7 最终只读复审未发现新的 P0-P2；`annotations` 维持 `native-upgrade-verified`。本区覆盖了固定边界全部顶层绑定及主要生产链路，P3差异和真实站点边界均已如实记录。

### conversation-anchors 区域行为验收（2026-11-08）

固定上游 `7ad6548e6678b47423d71118936c59d99dd37b89` 的 `42574..43443`，870行，SHA-256=`d143baf745c6d92248b9b1e3a29332c8f716c2fd7ebfa46330dede2645b279e8`。44个顶层绑定按源码顺序登记。本块包含F2会话锚点（42574..43321）和注释输入弹窗（43322..43443）；后者与annotations区域在职责上相邻，账本仍按固定连续源码边界记在本区。

原生将agent锚点与canonical会话共同存入IndexedDB，Inline创建失败会回滚草稿/锚点；图标恢复、重新打开会话、停止并删除会话均沿用同一锚点ID。删除会话时，工作流在aggregate事务内取出并删除锚点；事务提交后按规范化origin向所有已注册的同源文档分批发送 `clearReadingAid`，ContentPageExecutor删除内存mark并通知接收事件的页面React清除本页与站点投影。这覆盖从其他同源页面发起删除时仍打开的站点资料库列表；未注册文档要等重新加载。PageAgentApp会话列表删除也在成功后过滤本地页与站点投影。恢复渲染按记录输入顺序保留第一个相互重叠的agent范围，报告其余未解析记录；互不相交的范围仍可在同一段落显示。新建和编辑注释都拒绝空注释。

两项P2已修复：主面板、Side Panel和资料库共用的工作流删除路径现在清理所有已注册页面中的对应锚点；DOM恢复不再让重叠的agent锚点竞争包裹同一文本。P3保留：原生不淘汰到20条锚点上限，Dexie真值替代独立投影/写队列；图标尺寸和颜色不同，会话改名不反写mark标题；页面删除API不暴露上游的stopRunning/expectedRevision/throwOnError组合；注释弹窗不提供跨段落组级单一编辑；固定区域里的注释弹窗职责与annotations交界。真实页面的重叠历史数据与浏览器差异未做GUI验收。

| 检查 | 结果 |
| --- | --- |
| 定向行为测试 | 8个文件465/465：PageAgentApp 122、workflow 164、Content executor 82、annotation DOM 13、锚点图标4、anchor deletion 3、research anchors 74、同源页面清理3 |
| 类型与lint | Extension typecheck通过；Biome 0错误，保留4条既有warning和2条既有info；`git diff --check`通过 |
| 浏览器 | 本区未重跑MV3 E2E、未做真实页面GUI验收；上游视觉与重叠数据仅由DOM/组件行为测试覆盖 |

Claude独立映射确认固定范围和SHA；两项P2由定向回归覆盖。Grok最终差分复审发现的跨页面站点投影P3已通过同源文档清理回归修复，并由helper测试覆盖同源通知、失效文档隔离及30条分批；未执行浏览器E2E。

### selection-toolbar 区域行为验收（2026-11-08）

固定上游 `7ad6548e6678b47423d71118936c59d99dd37b89` 的 `43444..43547`，104行，SHA-256=`db28ab9647eed1d71f5cc344cbc5f0cf2ccfa3e0fe2b0b893c8a807af6a39442`。边界首行为选区浮条区块头，末行为 `lastMousePos` 声明；43548起是下一区 `mouse-activity`。本块绑定为 `getSelBar`、`refreshSelBarTtsBtn`、`hideSelBar` 与 `lastMousePos`。`getSelBar` 惰性创建高亮/注释/翻译/问 Agent/朗读五键；问 Agent 覆盖无有效选区、复用现有锚点、创建锚点再打开、无range直接对话及失败清理；朗读按Server TTS能力显隐并在finally清除操作标记。`lastMousePos` 的后续赋值/消费属于mouse-activity边界，不在本区重复计账。

原生用Shadow DOM React `SelectionToolbar` 承载五键，保留可见文字作为按钮可访问名；按 range 首个可见矩形计算锚点，ResizeObserver测量真实工具栏尺寸，Popover top layer避开宿主页层叠上下文，`fitSelectionBar` 在窄视口翻转并夹边。`SelectionOperationMarker` 使用Light DOM层与按action配色，在scroll/resize/visualViewport变化时合并重排；高亮、注释、翻译、Inline Agent、TTS分别转发至原生服务。

修复两项由当前证据确认的行为问题：朗读失败原先丢弃真实原因并始终显示固定提示，现通过 `visibleError` 显示安全的用户可读中文原因、以原提示兜底；选区工具栏翻转到上方时，定位函数返回底边坐标但左对齐组件关闭了 `translateY(-100%)`，使工具栏下缘溢出窄视口，现换算为组件需要的顶边坐标。独立映射曾报告“同段落另选一句会重复建Agent锚点”的P2，后经DOM边界复核撤回：上游锚点是range起点的零宽mark，另由span包裹选中文字，`anchorInRange`实际不会命中另一句；原生对重叠范围的首个锚点保留是增强，不构成回归。朗读按钮的显隐、可访问名与失败分支已有现成断言，本轮补齐成功回执、具体错误和合成凭据canary的安全回退断言。

| 检查 | 结果 |
| --- | --- |
| 定向行为测试 | 7个文件223/223：PageAgentApp、research交互、SelectionToolbar、工具条定位、操作标记、TtsService、Server TTS route |
| 类型与lint | Extension typecheck通过；Biome无错误，保留1条既有PageAgentApp非空断言warning；`git diff --check`通过 |
| 当前MV3 E2E | `pnpm dev`生成的`.output/chrome-mv3-dev`，通过`WEB_ASSIST_E2E_EXTENSION_PATH`显式加载并由用例断言目录后缀；隔离Playwright临时profile运行`selection-toolbar.spec.ts` 1/1。360×700视口、z-index 2147483647宿主遮罩、Popover可见/高亮点击、V3标注持久化与视口8px边距均断言。测试截图由Playwright输出；未操作coding持久profile或真实外站 |

差异保留：上游按鼠标caret/距离选择工具条锚点；原生按range首个可见矩形并优先侧翻转；TTS显隐基于一次health能力探测，连接断开后状态可能暂时过期；原生未实现selection-toolbar对页面annotation UI的反向锁；Safari/旧Chrome popover回退及真实Ketch横幅未实测。Claude映射复核确认固定块/SHA并撤回两项误报；Grok 4.7终审未发现新P0-P3，指出的dev产物锁定与canary文案记录已补齐。

### mouse-activity 区域行为验收（2026-11-08）

固定上游 `7ad6548e6678b47423d71118936c59d99dd37b89` 的 `43548..43709`，162行，SHA-256=`391768557c26034cc7a83e7944910fac355c8c0014d7fce8ea36c0478af15190`。本区包含内存鼠标轨迹及选区快照/浮条定位；`lastMousePos` 在前一区末尾声明，其赋值与下游使用不归入本区。

原生 `MouseActivityTracker` 保留10,000条FIFO、mouseover主通道、同语义元素/小位移/短间隔抑制与长停顿大位移兜底；密码输入、文本框与contenteditable正文不会进入轨迹，导航后状态清空。选区快照保留1,500ms TTL、一次性consumed、pointer近邻、Range连接性和零矩形失效检查。修复已确认的P2：以前选区工具条使用旧的fixed坐标，文档滚动后会悬在原处；现在document捕获滚动和visualViewport滚动合帧重算Range边界，仍在视口内时跟随，脱离或滚出视口时收起并清除selection ref。

| 检查 | 结果 |
| --- | --- |
| 定向行为测试 | 6个文件148/148：轨迹采样/差分/隐私、PageAgentApp选区捕获/near-pointer与TTL负例/scroll重定位、SelectionToolbar及定位/操作标记 |
| 类型与lint | Extension typecheck通过；Biome格式检查通过，保留1条既有PageAgentApp非空断言warning；`git diff --check`通过 |
| 当前dev MV3 E2E | 明确加载worktree `.output/chrome-mv3-dev` 并断言路径后缀，隔离Playwright临时profile共3/3：鼠标轨迹敏感值不泄漏且导航后重置1/1；工具条窄屏宿主遮罩/高亮持久化与真实Range滚动重定位2/2。滚动用例保留截图。初次合并运行的鼠标用例曾在Provider fixture配置阶段报execution context destroyed，单独重跑1/1通过，未修改断言 |

差异保留：原生轨迹对contenteditable采取更严格隐私过滤，并增加视口坐标夹取、快照段摘要和dispose；浮条按首个Range client rect与fit/flip定位，不使用上游caret/lastMousePos距离模型。没有在真实外站或持久浏览器profile中验证；P2滚动定位已关闭，当前无P0-P2。Paseo Grok/grok-4.7以 `bf7f015` 为基点只读复核最终差分，确认Range身份保护、rAF/监听清理、测试路径和账本计数，无新P0-P3；未运行测试或浏览器。

### annotation-toolbar 区域行为验收（2026-11-08）

固定上游 `7ad6548e6678b47423d71118936c59d99dd37b89` 的 `43710..43752`，43行，SHA-256=`004175499a4085c597b0082e4f15ba6007947dd54011ee42dabc0d375d92dafe`。本块定义对话锚点操作条状态、延时关闭、惰性创建和隐藏清理；显示函数 `showAnchorActs` 位于前一区，文档滚动关闭调用在后续全局监听。

原生由 `ResearchAnchorIcons` 统一渲染轻量DOM Portal操作条。测试覆盖：锚点mark hover、icon focus、2,000ms延时关闭、相关控件间切换、焦点离开前保持、Arrow左右漫游、Escape关闭确认并恢复焦点、删除回调false或reject时保留并显示重试提示、取消删除、成功后收条。修复已确认的P2：此前“继续对话”只调用 `onOpen`，激活条继续留在页面；现在先取消待关闭计时并清除当前activeId，再打开锚点会话，与上游继续按钮调用 `hideAnchorActs()` 对齐。

| 检查 | 结果 |
| --- | --- |
| 定向行为测试 | `research-anchor-icons.test.tsx` 8/8：延时/焦点/键盘/继续收条/待删除锁/失败恢复/取消与成功；PageAgentApp 聚合会话删除与从会话列表删除mark集成测试2/2 |
| 类型与lint | Extension typecheck通过；相关文件Biome通过；`git diff --check`通过 |
| 当前dev MV3 E2E | 显式加载worktree `.output/chrome-mv3-dev` 的隔离Playwright临时profile，`research.spec.ts` 目标用例1/1：真实创建/刷新Inline锚点，hover后继续并断言操作条消失、再删除并断言锚点和会话清除。截图由Playwright输出；未操作coding持久profile或真实外站 |

差异保留：原生在文档滚动时重算锚点并保持操作条可用，上游全局scroll监听会隐藏该条；原生使用每锚点React Portal与内联alertdialog，而上游复用单个DOM条并调用共享破坏性确认。P2继续后不收条已修复。P3：原生 Escape 只在焦点位于操作条且删除确认打开时取消确认；上游会在更高优先级界面未处理时全局 Escape 收起活动操作条。鼠标离开 mark 时若删除确认仍开，原生保留确认条并允许重试。当前无P0-P2。

### translation 区域行为验收（2026-11-08）

固定上游 `7ad6548e6678b47423d71118936c59d99dd37b89` 的 `43753..45051`，1,299行，SHA-256=`6cc6235860eec29e49804b54b0d2c620ca3fd664b4b7eb58067222b1ccc987a5`。AST 枚举确认块内65个顶层绑定，包含翻译/解释提示词与结果归一化、选区上下文、流式生成、Hold-to-Explain、选区操作标记、ClipLibrary投影、卡片定位/拖拽/缩放、重试与删除。

原生通过 `ResearchSource.complete` / `completeStreaming` 和 MV3 runtime port 完成请求；翻译与解释都走可取消流，普通关闭卡片仍让任务后台完成并写回原始页面锚点。选区上下文使用不可信数据封套并排除敏感输入；成功后更新 ResearchAnchor 并通过 `PageAgentApp` 投影到 marks、图标及站点/页面摘录。修复两项P2：重译模型失败不再把既有译文覆盖为错误文本；结果已生成但持久化失败时明确提示，同时保留主会话转存和重试入口。Alt拖选解释现在有显式“取消解释”，会中止 runtime port，并将标记更新为可重试状态。

| 检查 | 结果 |
| --- | --- |
| 定向行为测试 | 10个测试文件242/242：提示词/来源合同、结构化解释流、流式端口鉴权与限流、模型失败保留旧译文、保存失败重试、Alt拖选解释取消、敏感上下文、锚点持久化、ClipLibrary投影及安全Markdown |
| 类型与lint | Extension typecheck通过；改动TS/TSX与fixture文件Biome通过，保留一条未改动的 `PageAgentApp.tsx` 非空断言警告；`git diff --check`通过 |
| 当前dev MV3 E2E | 显式加载本worktree `.output/chrome-mv3-dev`，用例启动时检查路径后缀，隔离Playwright临时profile及本地Provider/page fixture，3/3：分组阅读辅助重试在单项失败后继续；选区翻译/卡片拖拽缩放/promote/刷新恢复；Alt拖选解释取消后确认Provider流关闭且页面标记可重试 |

差异保留：上游翻译卡片Header直接提供删除按钮，原生在页面锚点操作条和ClipLibrary删除；上游Hold-to-Explain显示独立CSS Highlight待定Chip，原生在浮动卡片中显示加载与取消操作标记；两侧实际删除与取消结果均有直接行为证据。原生还增加敏感上下文过滤及按document身份限流的后台流端口。P3：关闭正在运行的解释卡片后，页面标记可重开结果，但重开的卡片不绑定原任务，因此没有取消按钮；失败后重试发起的流也没有取消入口。直接取消初次Alt拖选解释卡片的流已有单测和dev MV3 E2E覆盖。Antigravity/Gemini 3.8 Flash High独立映射验证边界、65个绑定及测试路径；本轮无剩余P0-P2。

### inline-agent 区域行为验收（2026-11-08）

固定上游 `7ad6548e6678b47423d71118936c59d99dd37b89` 的 `45052..46416`，1,365行，SHA-256=`e6bc7b093e1ed6bdf177dacff0c905ffd85a296a908fec2faf2fa0425ff6549d`。独立枚举确认62个顶层绑定，覆盖Inline Agent卡片生命周期、Mini HUD、流式状态、选区锚点、会话切换、停止、消息编辑/重生成、附件、斜杠命令、队列与Steering。

原生由 `InlineAgentCard` 和独立 `MiniHud` 分别承担就近对话与紧凑页面表面。Inline路径使用canonical Agent conversation、持久ResearchAnchor与draft controller；Mini HUD用React状态同步任务/审批/队列，提供输入条、答案折叠、未读提示、位置保存、视口避让与滚动贴底。暂停、运行、审批和失败状态继续由后台Agent生命周期驱动；关闭卡片不会丢弃已保存草稿，页面锚点可恢复未发送问题。独立映射初报误以为原生缺少Mini HUD，并误报卡片删除入口差异；复核确认 `MiniHud.tsx` 已直接挂载，且上游卡片Header只有“提升”和“关闭”，两项误报均撤回。

| 检查 | 结果 |
| --- | --- |
| 定向行为测试 | 9个测试文件397/397：Inline会话隔离/恢复、问题提交、队列与Steering、停止/审批、消息编辑/重生成、附件、滚动、Mini HUD状态/几何/消息投影、主面板模式切换 |
| 类型与lint | Extension typecheck通过；Biome无错误、保留两条既有警告（PageAgentApp非空断言、ChatShell可选链建议）；`git diff --check`通过 |
| 当前dev MV3 E2E | 显式加载本worktree `.output/chrome-mv3-dev`；隔离临时Playwright profile与本地Provider/page fixture。`r8-mini-hud.spec.ts` 13/13，覆盖位置翻转、贴底滚动、审批、运行/队列、键盘拖动、确认停止与主题对比度；`research.spec.ts` Inline目标用例3/3，覆盖卡片交互、刷新恢复未发送问题及锚点继续/删除 |

P3差异均非阻断：当选区没有有效Range且无AnchorRect时，上游将卡片放在视口右下角，原生以视口中点居中显示；Mini HUD只投影最近6条对话以限制流式Markdown重解析，较早消息仍保留在完整会话；原生还会在顶部空间不足时将答案区翻到输入条下方、避让页面焦点输入框，并在审批时强制展开答案和提示用户去侧栏审批。Mini HUD早期状态轮询和隐藏DOM输入桥由原生响应式状态与MV3消息/会话接口取代。Antigravity/Gemini 3.8 Flash High独立映射62个绑定；终审无剩余P0-P2。

### llm-client 区域行为验收（2026-11-08）

固定上游 `7ad6548e6678b47423d71118936c59d99dd37b89` 的 `userscript/tampermonkey.web-assist.js` 46417..47608，共1,192行；SHA-256=`a02eeef4878bf818a3702e679bc69a3d30b3a0f081b2d11d61a259cb425985ba`。独立复算与账本一致，按源码顺序登记35个顶层绑定。模型视觉能力键由 `currentModelVisionKey` 对应到原生 `createModelCapabilityKey`；它不属于上下文预算校准键 `contextCalibrationModelKey`。

原生将单一 OpenAI-compatible 流客户端拆为 OpenAI-compatible、Anthropic 与 Gemini provider；共享错误归一、usage/stop reason 解析、可取消SSE、模型截止时间和重试策略。图片能力探测与降级位于模型能力/多模态服务，上下文校准位于contracts，模型请求槽位由扩展后台协调，轨迹事件走独立 recorder/provider。复核纠正了初报中的一处超时数字：上游和原生 `streamIdleTimeoutMs` 默认均为180,000ms；主Agent response-start超时重试两端实际均为2次（上游显式传2，原生workflow省略并继承默认2）。

当前无P0–P2。保留六项P3差异：原生额外支持Anthropic/Gemini协议；工具schema清洗 `$schema`/`format` 等关键字；单轮限制128个工具调用；后台内存请求槽位替换上游IndexedDB租约轮询；底层response-start重试缺省值上游为1、原生为2；原生workflow设置maxRetries=6但继承默认2，上游主路径显式传2，因此主Agent实际调用一致；原生在首个有效provider协议事件后另启首输出计时，上游则用一条覆盖连接建立和首个流事件的180秒期限。

| 检查 | 结果 |
| --- | --- |
| 定向行为测试 | 25个单测文件456/456：agent-core全套15个文件313项；扩展模型能力、模型槽位、多模态降级、用量和trajectory 9个文件89项；contracts 54项 |
| 类型检查 | Extension、agent-core、contracts三个包typecheck通过 |
| 当前dev MV3 E2E | 明确加载本worktree `.output/chrome-mv3-dev`，本地Provider fixture与隔离headless Chromium临时profile；`provider-stream-lifecycle.spec.ts` 15/15。覆盖真实HTTP/SSE完成与关闭、部分正文后错误不重放、Anthropic/Gemini流错误、无尾换行和空白DONE、工具中断、context overflow摘要重试及上限HTTP错误取消 |

所有网络场景使用本地Provider fixture，未调用真实模型、Google账号或公网服务；测试profile、Chromium与本地dev server均已退出。六项P3为协议支持、schema清洗、工具数上限、请求槽位实现、底层重试默认契约和首个有效流事件后的首输出计时差异，不构成当前仓库路径上的P0–P2行为缺陷。

### agent-subagents 区域行为验收（2026-11-08）

固定上游 `7ad6548e6678b47423d71118936c59d99dd37b89` 的 `47609..50525`，2,917行，SHA-256=`ab8e5566186546f4681f5d8f5dba7f63d99a854a9ade1c654cc5fd87d8816a74`。按源码顺序登记63个顶层绑定，覆盖子代理运行、共享上下文投影、token预算、历史压缩/摘要重试、租约与deadline、手动压缩命令及任务用量。

原生 `createSubAgentRunner` 通过MV3 background接线，使用独立模型会话和只读工具策略；授权的页面 `resourceRefs` 会预校验并持有租约，`allowedFileRefs` 在每次FileSystem stat/read执行时检查，子任务checkpoint写入Dexie。父取消和子任务期限合并成一个execution signal，并传入Provider及每次工具的 `ToolExecutionContext`；挂起Provider/工具均可中止，随后写入cancelled终态并释放页面资源租约。Worker中断也会补齐未完成工具回执。Agent请求按模型窗口预算投影近期历史并保护最新用户消息；摘要压缩通过conversation lease与revision CAS提交，失败保留原历史。任务级token与turn计数持久化。`SubRunScheduler` 是未接入生产路径的额外原语；本地以单次逻辑压缩、消息内联摘要和Canonical消息模型实现会话，不复制上游三轮压缩流程或独立summary容器，这些属于架构差异。

当前无P0–P2，保留8项P3：子代理结果超过200,000字符时，上游额外写入artifact并返回artifactRef，本地父任务只收到截断摘要，但完整子任务消息仍在本地归档；本地静态工具清单可见 `get_page_html`，执行层仍拒绝未授权整页读取；`allowedFileRefs` schema上限为32而上游为8；父模型收到纯文本摘要/状态后缀而非结构化usage与artifactRefs；空结果本地失败关闭、上游返回占位成功；非法timeout参数本地schema拒绝、上游回退默认值；用户原文附录由上游尾部标题改为原生摘要的编号章节；粗略token估算的CJK字符范围及tool-call长度算法不同。

| 检查 | 结果 |
| --- | --- |
| 定向行为测试 | 此前28个测试文件715/715通过；本轮重跑 `sub-agent.test.ts` 11/11，覆盖父取消、Provider与工具期限中止、cancelled终态和资源租约释放 |
| 类型与lint | Extension、agent-core、contracts typecheck通过；本轮改动测试文件Biome通过，`git diff --check`通过 |
| 当前dev MV3 E2E | `agent-workflows.spec.ts` 隔离Playwright临时profile、本地Provider/page fixture，2/2：子代理拒绝读取整页HTML并将明确拒绝结论返回父任务；Page Agent `/super-compact` 后reload，摘要卡仍可展开并显示程序附加的用户消息章节和两条原文 |

Paseo Claude 独立映射确认固定块hash、63个绑定、只读子代理/上下文/压缩/用量路径及上述差异；最终复核发现期限signal最初未传入工具，本轮将合并signal传到 `ToolExecutionContext` 并新增挂起工具取消回归后关闭该P2。补丁后的独立只读终审确认无新增P0–P2或实质P3；该审查未运行测试或浏览器，运行证据由本轮主线程取得。子代理长结果的差异仅是父模型缺少上游artifactRef，不代表归档中的运行消息丢失。

### usage 区域行为验收（2026-11-08）

固定上游 `7ad6548e6678b47423d71118936c59d99dd37b89` 的 `userscript/tampermonkey.web-assist.js` `50526..50644`，共119行，SHA-256=`57f2986acfb626de7112a1f98260e494d51ccb6aad16f93c4afa1f440ba0ada6`；五个顶层绑定按顺序映射：`fmtTokens`/`fmtLatency` 到 ChatShell 格式化，`recordAgentTurn`/`recordTurn` 到工作流和会话用量持久化，`updateStatsBar` 到 PageAgentApp/ChatShell 状态投影。

原生将Provider用量归一后写入会话历史总账，并按当前任务周期独立维护turn/token完整性；上下文估算按Provider/model校准。缺usage时保留已知token下限并标记不完整，取消或Worker重启后将pending请求结算为不完整，继续任务保留原taskCycleId。流中断前已收到的usage会通过 `onInterruptedUsage` 落入会话/任务统计；摘要压缩usage也计入会话历史总账，但不计入当前任务统计。ChatShell显示当前请求轮次、已知token下限、上下文未知态、时延及历史累计，并在同一组件更新时保留details展开态和焦点。

当前无P0–P2，保留三项P3：中断请求的usage写入会话/任务统计但不更新 `AgentRun.usage`（UI主显示读取会话统计，运行快照/导出字段仍可能是旧值）；原生压缩请求usage计入会话历史总账，而固定上游压缩stream没有 `onTurn` 计量；关闭再开启 `showUsageStats` 会卸载并重建原生details而丢失展开态，上游仅隐藏原有统计条。均为统计字段/组件生命周期差异，不阻断用量展示或恢复。

| 检查 | 结果 |
| --- | --- |
| 固定上游差分 | `task-usage-parity.test.ts` 固定7ad6548e，任务周期helper逐项与上游对照；`usage-counters.test.ts` 对比六种Provider usage形状、任务计数及上下文校准 |
| 定向行为测试 | 5个测试文件，443/443通过；覆盖任务新建/继续/未报告usage、取消后恢复、Worker重启pending计量、中断前收到usage、input-only retry不完整性、details焦点/展开态及PageAgent用量投影 |
| 当前dev MV3 E2E | `task-usage.spec.ts` 1/1；本worktree `.output/chrome-mv3-dev`、本地Provider fixture、隔离临时Chromium profile，验证主模型任务用量、继续任务、页面reload和details展开态 |

此区E2E仅使用本地Provider fixture，不调用真实模型或公网。共享测试运行证据由主线程取得；独立差分审阅只检查源码、ledger和断言，不复跑测试/浏览器。

### auto-steering 区域行为验收（2026-11-08）

固定上游 `7ad6548e6678b47423d71118936c59d99dd37b89` 的 `userscript/tampermonkey.web-assist.js` `50645..51267`，共623行，SHA-256=`d25701bb67c4377500296bf6d60d3f114dd84f6da0d22d07d70988104e47f3cf`；按源码顺序登记38个顶层绑定，覆盖Judge协议/原因码、输入压缩、停止判断、重试/取消、会话模型覆盖、临时提示词和monitor handoff。

原生Judge用严格JSON Schema并为短暂错误做有界重试与180秒超时；任务输入保留最近消息结构、tool call/result与任务目标，采用grapheme-safe head/tail折叠，并按最终JSON序列化长度移除较旧工具payload及正文。Judge期间会话修订、消息、排队指令、用户停止冻结、Run代次或Auto Steering开关发生变化会丢弃过期结果。续跑决定先通过Supervisor事务写入Run的pending字段，再加入同一canonical Run的steering queue；Worker重启后清除pending并应用一次。Monitor create/resume成功回执在agent-core转为`independentWait`，等待User Input或同任务记事本状态为`awaiting_user`/`paused`/`blocked`时不启动Judge。新增状态守卫以对齐固定上游的`agentTaskPauseReason`。

当前无P0–P2，记录两项P3架构差异/原生增强：上游用`pendingResume`启动后续run并对远端busy admission最多尝试3次；原生将续跑决定持久化在原Run并走steering queue，重启回放与去重语义由该Run状态承接；monitor handoff由页面状态标记改为`AgentRunResult.independentWait`。原生额外使用grapheme-safe折叠，并向Judge加入有界附件元数据和图片描述。

| 检查 | 结果 |
| --- | --- |
| 固定上游映射 | 38个绑定按源码顺序登记；Auto Steering区间SHA-256独立复算一致 |
| 定向行为测试 | Extension 6个测试文件452/452，覆盖Judge重试/超时/取消/过期上下文/硬上限、输入预算和awaiting_user/paused/blocked守卫；agent-core `run-agent.test.ts` 71/71；`contracts.test.ts` 54/54；contracts、agent-core、Extension typecheck通过 |
| 当前dev MV3 E2E | `conversation-model.spec.ts` 1/1，验证会话模型覆盖持久化、reload后显示/清除及slash command不发给Provider；第一次fixture Provider配置遇options页执行上下文导航销毁，未到产品交互断言；不改断言重跑通过。使用本地Provider fixture与隔离临时Chromium profile |

本区E2E不调用真实模型或公网；独立终审只读复核未运行测试/构建/浏览器，运行证据由主线程取得。

### reasoning-bank 区域行为验收（2026-11-08）

固定上游 `7ad6548e6678b47423d71118936c59d99dd37b89` 的 `userscript/tampermonkey.web-assist.js` `51268..53642`，共2,375行，SHA-256=`0109900bcd616020b6d5d37affec230f0cb9c4041727d449953716ee06d7e724`；按源码顺序登记26个顶层绑定。区块包含可选失败经验蒸馏、Auto Steering输入裁剪、上下文压缩准备、Agent循环和会话首轮命名。`record_reflection` 是独立的主动诊断日志工具，使用ReflectionLog；Reasoning Bank失败反思将经验写入Memory，两者不混为一谈。旧alignment记录中3秒写入预算明确归为 `reflection-log`。

生产链由 `reasoningBankEnabled` 设置、background创建的 `createFailureReflector`、Workflow失败终态回调、Provider反思请求和 `MemoryService.remember` 组成；memory scope经后续RuntimeCustomization投影回模型上下文。Memory写入使用Dexie持久记录、revision/CAS防并发、scope预算压缩及`compactedProvenance`去重来源。反思提示把页面与工具结果声明为不可信数据；模型输出经Zod结构校验、HTML/控制字符清洗、provider key/custom header/Bearer/JWT脱敏；非正常或瞬时失败不会写入。

固定上游对 `manage_annotations` 返回 `user_denied` / `approval_cancelled` 时会立即停止主Run。原生原先把用户拒绝回执交回模型，可能继续运行并进入Auto Steering Judge。本轮在审批拒绝回执提交后对该工具Run执行programmatic abort，新增工作流回归验证：拒绝后Run为aborted、工具未派发、没有第二个主模型请求或Judge请求。原生research-mode Run失败反思也已加守卫，和上游排除研究模式一致。

当前无P0–P2。P3为：自动失败反思作为终态后的辅助请求，原生在terminal通知后等待结果，而上游fire-and-forget；原生反思请求有60秒上限、要求正常finish，额外脱敏及按run provenance去重；结构化Memory/自动压缩替代DOM文本框追加；原生标题请求输出上限96 token而上游为1000，标题上限12字符而上游15（产品标题上限差异另见upgrade）；Auto Steering近期上下文使用独立toolResult字段并报告省略计数；失败/空响应的终态映射和head/tail折叠边界有实现差异。折叠和消息字段差异由Auto Steering提示合同显式表达，不作为安全越权问题。

| 检查 | 结果 |
| --- | --- |
| 固定上游映射 | 26个绑定按源码顺序登记；区间SHA-256独立复算一致 |
| 定向行为测试 | Extension 7个文件275/275；agent-core `run-agent.test.ts` 71/71；`contracts.test.ts` 54/54 |
| 类型与索引 | Extension、agent-core、contracts typecheck通过；surface index为current；ledger progress通过，保持其余不完整区域门禁 |
| 当前MV3 E2E | 本轮未运行浏览器；`trajectory.spec.ts` 已有失败任务触发反思请求及辅助轨迹闭合用例，本轮仅静态核对该断言，不将其列为运行证据 |

本区不涉及视觉状态。Paseo Claude/Aigate映射与Antigravity独立恢复审计、最终增量复核均只读；终审未发现剩余P0–P2。所有运行证据由本轮主线程取得，独立审阅者未运行测试或浏览器。

### lifecycle-hooks / Apps Runtime 区域行为验收（2026-11-08）

固定上游为 `7ad6548e6678b47423d71118936c59d99dd37b89` 的 `userscript/tampermonkey.web-assist.js` `70060..74826`，共4,767行，SHA-256=`58cdaa8d94b39d5d2990ec35b75311954507a31ab1783befc5955e08cdbb80d9`；按 ledger 的无尾换行 slice 口径复算一致。机器账本按源码顺序登记109个顶层绑定，范围包括四个相邻子块：Hooks `70060..71007`、Apps contracts/connections `71008..72277`、Journal/Drive connector `72278..73989`、Apps runtime/network `73990..74826`。原条目里的`handleLifecycleHookEvent`不在固定块中，已从映射移除；通用Run生命周期事件总线`features/runtime/lifecycle.ts`也不再混入页面Hook路径。

Hook生产链由 Settings `manage_scripts`、`ScriptStore`、顶层content runtime和Background路由组成。页面事件在content runtime归一化并受documentId/frame校验；Hook以`chrome.userScripts`在MAIN或USER_SCRIPT执行，后者的存储、网络、通知、工具和FileSystem能力经Background broker、短效grant及逐次审批。配置跨标签重载现按id/revision/enabled只中止变更Hook、保留未变更Hook的`maxRunsPerDocument`计数；一个生命周期事件中的Hook按保存顺序串行执行，对齐上游并发语义。Archive恢复会明确跳过可执行Hook与Callable脚本。

Apps路径由`packages/contracts/src/apps.ts`的typed schema、`AppsConnectionStore`、`AppsOperationRegistry`、`AppsOperationJournal`、Google Drive connector和Background routes构成。Google OAuth采用PKCE及`drive.file` scope，token refresh单飞且校验连接epoch；操作按prepare/snapshotDigest、approval、execute和reconcile推进，Worker恢复不会重放已派发写入。新增`createFetchAppsNetwork` origin钉扎，只接受Google Drive/OAuth HTTPS origin，固定`redirect: "error"`并校验最终URL；避免授权码、refresh token、client secret或Bearer header经重定向发送到其他源。真实Google账号及公网OAuth未参与验证，网络回归由注入Fetch和本地Drive fixture覆盖。

映射初审提出两项实现P2，已在本轮修复并加直接回归：存储变更不再清空每文档运行次数/中止所有未变更Hook；同一事件不再并行运行Hook。仍保留两项P2兼容边界，属于MV3跨世界隔离：MAIN Hook不获得扩展特权GM/storage/tools/notify能力，需使用USER_SCRIPT、开启对应权限并接受逐次审批；`elements_available.addedRoots`跨content/background/MAIN边界序列化为最多200个tag/id/class描述符，而不是DOM Element对象，脚本可按需自行查询页面DOM。这些边界不表示代码执行绕过或工具权限扩张。

其余P3差异为：Hook日志将参数转字符串并截到1,000字符（上游JSON序列化上限2,000）；`run_now`结果包裹层次不同；坏Hook列表只提供metadata-only恢复视图；错误码比上游细；页面Hook仅在top frame运行（对应上游`@noframes`）。Apps方面，prepared approval TTL为10分钟、上游为5分钟（execute仍复核快照及expiresAt）；GET重试预算为最多2次/60秒；Journal互斥由跨页面锁改为单Service Worker promise链；不提供上游的journal verification capability旁路；`appsNetworkRequest`以MV3 fetch及拒绝重定向替代GM_xmlhttpRequest。Fetch的redirect禁止与最终URL检查构成纵深防御，不重复记为额外行为差异。

| 检查 | 结果 |
| --- | --- |
| 固定上游映射 | 109个绑定按源码顺序登记；Hooks+Apps四个子块边界和SHA-256独立复核一致 |
| 定向单测 | 18个Extension测试文件364/364，覆盖Hooks manager/Runtime/broker/审批、脚本管理与Apps connection/journal/Drive connector/registry/routes及设置投影；Contracts `apps.test.ts` 3/3 |
| 类型与格式 | Extension、agent-core、contracts typecheck通过；本轮5个改动TS/TSX文件Biome检查通过 |
| MV3 E2E | 从当前源码构建的production `chrome-mv3`、隔离临时profile、本地Provider/Drive fixture下五个spec 19/19通过。Dev `chrome-mv3-dev`首次17/19；`pageRpc`已修正为将目标页置前，FileSystem流写入用例在Dev复跑通过；Dev per-call审批用例在权限切换后的Worker wake握手阶段超时、尚未进入产品断言，production同用例通过。未使用真实Google账号或公网OAuth |

本区无视觉布局改动，未制作视觉截图验收；E2E中的Options、审批、Hook执行和Drive设置均为真实MV3交互，本地fixture只替代Provider/Google网络。独立Claude/Aigate映射覆盖109个绑定；Antigravity/Gemini 3.8 Flash High（agent 3a657b65-9c0a-4f8a-b4fe-9d98d1daf098）对最终差分复核确认无新增P0-P3，并核对账本109个绑定、25条实现路径、24条测试路径及E2E证据口径。独立审阅未运行测试或浏览器，所有运行证据由主线程取得。

当前Client账本：11 unreviewed、5 mapped、38 native-upgrade-verified，共54个区域；其中16个待验收Client区域仍未完成。Server另有1个unreviewed Logo，机器门禁剩余17。其他Client区域按下方队列顺序继续。本表保留原清单中的已完成行以供追溯，不从范围清单中删除已收口项目。

## 后续队列（完整53个Client区域，无遗漏）

本表保留原始53个待验收区域，已完成的行继续留作追溯；队列顺序以依赖和失败风险为先，只对未完成区域继续推进。

| 批次 | 区域 | 当前状态 | 固定上游行 | 下一步验收 |
| --- | --- | --- | --- | --- |
| A 工具返回与校验 | `magnet-search` | native-upgrade-verified | 30103–30226 | 已收口；公网索引不作实时可用性SLA |
| A 工具返回与校验 | `verification-tools` | native-upgrade-verified | 34316–34430 | 已收口；静态解析与分段PNG边界见本轮记录 |
| A 工具返回与校验 | `result-timeout` | native-upgrade-verified | 34431–34630 | Chrome异步交接、20MiB/重定向/请求阶段边界及脚本/图片/模型/Server差异均有行为证据并明确记录 |
| A 工具返回与校验 | `usage` | native-upgrade-verified | 50526–50644 | task计量、校准、统计UI、取消/重启恢复及中断用量已验收；三项P3见本区记录 |
| B 页面执行与观测 | `dom-snapshot` | native-upgrade-verified | 17676–17896 | 快照限额/脱敏、索引失效、Document取消及跨源链接续跑均已验收 |
| B 页面执行与观测 | `page-events` | native-upgrade-verified | 17897–19172 | 38个声明完整映射；事件、取消、审批祖先CAS和生产MV3恢复行为已验收，SPA软导航与指针元数据差异已登记 |
| B 页面执行与观测 | `dom-edit-helpers` | native-upgrade-verified | 28044–28935 | 49个声明完整映射；Memory跨实例CAS、Tool/Script审批、HTML/CSS边界与production MV3行为已验收，两个低风险MemoryService.update P3已登记 |
| B 页面执行与观测 | `structured-ui` | native-upgrade-verified | 28936–30102 | 59个声明完整映射；ownerRunId路由、活动队列、跨文档恢复和停止保留已验收；P3边界见验收段 |
| B 页面执行与观测 | `mouse-activity` | native-upgrade-verified | 43548–43709 | 轨迹限额/隐私/导航重置与选区快照、滚动重定位已验收；P3定位模型差异见本区记录 |
| B 页面执行与观测 | `network-dom-observer` | native-upgrade-verified | 27676–28043 | 14个声明完整映射；fetch/XHR/WS/SSE、可信点击/DOM、buffer/clear watermarks及Worker/BFCache恢复有直接行为断言；原生差异见本区验收记录 |
| C 运行与持久状态 | `metadata-bootstrap` | native-upgrade-verified | 1–263 | 完整符号映射；并发、取消、Worker重启、持久化失败与不重放写入 |
| C 运行与持久状态 | `constants-shared-state` | native-upgrade-verified | 264–866 | 完整符号映射；并发、取消、Worker重启、持久化失败与不重放写入 |
| C 运行与持久状态 | `multi-session-runtime` | native-upgrade-verified | 2397–4505 | 事件/监控/调度/队列/草稿/状态投影均有行为与失败恢复证据；差异见验收段 |
| C 运行与持久状态 | `config-storage` | native-upgrade-verified | 4506–9695 | 配置/Memory/FileSystem/Archive/AgentStorage及恢复证据见上文；GM配额、共享轮次预算、Server Agent Home与Drive账号边界已记录 |
| C 运行与持久状态 | `long-running-state-tools` | native-upgrade-verified | 10976–17675 | 218个声明完整映射；变量边界/LRU/TTL、并发CAS、跨页恢复、标注与活动Run Worker重启证据见上文 |
| C 运行与持久状态 | `tool-execution-boundary` | native-upgrade-verified | 34631–37305 | 69个声明完整映射；研究模式/授权fail-closed、敏感参数恢复、结果fileRef预算和uncertain副作用恢复已验收；差异见本区验收段 |
| C 运行与持久状态 | `tool-registry` | native-upgrade-verified | 37816–38582 | 54个声明完整映射；注册冲突、Apps审批/回收/取消、发现授权事务回滚、子代理资源边界和open_tab等待回执均有定向断言；差异见tool-registry验收段 |
| C 运行与持久状态 | `agent-subagents` | native-upgrade-verified | 47609–50525 | 63个绑定完整映射；只读子代理、页面租约/checkpoint、历史投影、压缩CAS与用量路径有定向单测；dev MV3覆盖子代理拒绝整页HTML与Page Agent摘要reload恢复；8项P3见验收段 |
| C 运行与持久状态 | `auto-steering` | native-upgrade-verified | 50645–51267 | 38个绑定覆盖Judge预算/重试/取消、任务状态暂停守卫、Run续跑决定持久化/恢复与会话模型命令；两项P3架构边界见验收段 |
| C 运行与持久状态 | `reasoning-bank` | native-upgrade-verified | 51268–53642 | 26个绑定覆盖失败反思、Agent循环/恢复、记忆写入和首轮命名；用户拒绝标注审批立即终止并禁止Judge续跑；差异见验收段 |
| C 运行与持久状态 | `lifecycle-hooks` | native-upgrade-verified | 70060–74826 | 109个绑定覆盖Hooks与Apps Runtime；两项重载/串行行为差异已修复，MV3执行隔离、审批与恢复路径有直接测试；兼容边界见本区验收段 |
| C 运行与持久状态 | `startup` | mapped | 74827–75112 | 完整符号映射；并发、取消、Worker重启、持久化失败与不重放写入 |
| D 文件与图像 | `trajectory-recorder` | native-upgrade-verified | 867–2396 | 原件/引用/容量/损坏/截图坐标；失败与重启后恢复 |
| D 文件与图像 | `attachments` | native-upgrade-verified | 39634–40291 | 40个绑定映射；revision草稿和Artifact恢复、20项/30MiB/50MiB边界、模型输入与30MiB production MV3上传/刷新/下载SHA-256回归均有断言；模型预算/图片上限差异见attachments验收段 |
| D 文件与图像 | `screenshot-engine` | native-upgrade-verified | 38583–39047 | 31个绑定完整映射；viewport/fullpage/element、限额、坐标、视觉失败回执、自有UI隐藏/恢复均有定向与MV3断言；渲染就绪和PNG Artifact差异见验收段 |
| D 文件与图像 | `screenshot-recognition` | native-upgrade-verified | 39048–39633 | 21个绑定完整映射；page/screen capture、host隐藏恢复、区域拖拽/resize、裁剪/复制/下载/草稿路由有生产路径与定向断言；格式、screen确认与quota差异见验收段 |
| D 文件与图像 | `iframe-renderer` | native-upgrade-verified | 40292–40626 | 13个绑定完整映射；sandbox隔离、Artifact safe/run、消息边界、视觉拼接、取消清理及production MV3断言已验收；FileWorkspace和拖拽浮窗差异见本区记录 |
| E 网络与外部组件 | `drive-backup` | native-upgrade-verified | 9696–10975 | 90个声明完整映射；Drive Archive E2E、取消/期限/限额/撤销、外部账号边界见上文 |
| E 网络与外部组件 | `server-tools` | native-upgrade-verified | 37306–37815 | 41个声明完整映射；超时/取消、工具审批、Remote Control Worker恢复及production MV3 E2E已验收；Server/TTS/VPS真实账号边界见本区验收段 |
| E 网络与外部组件 | `custom-tools` | mapped | 40627–40629 | 3行GM传输/取消契约注释已映射到page tool桥、文档绑定特权fetch grant、call_script与run_js；dev MV3关键路径原3/3，本轮取消/恢复1/1；特权helper集合与run_js差异见本节；network-layer已映射但仍有差异 |
| E 网络与外部组件 | `network-layer` | mapped | 40630–41826 | 40个顶层绑定已映射到provider/SSE、搜索/抓取、page与privileged tool runtime；重试/helper/流式响应差异和后续取消确认验证见network-layer映射段 |
| E 网络与外部组件 | `llm-client` | native-upgrade-verified | 46417–47608 | 35个绑定完整映射；25个单测文件456/456及三个包typecheck通过；dev MV3 Provider流E2E 15/15；Google依既定边界仅逻辑，不触碰账号；6项P3见验收段 |
| E 网络与外部组件 | `builtin-tools` | native-upgrade-verified | 30257–34315 | 80个绑定、70个方法完整映射；Cookie强制审批、通知取消、Agent Library取消与消息限额均有回归断言和dev MV3 E2E |
| F 阅读与选区 | `annotations` | native-upgrade-verified | 41827–42573 | 41个顶层绑定完整映射；多块选区分组、transaction取消/失败回滚、host DOM恢复、跨文档同步和dev MV3交互已验收；P3差异见本区记录 |
| F 阅读与选区 | `conversation-anchors` | native-upgrade-verified | 42574–43443 | 44个绑定映射；事务删除后清理活页面锚点，重叠恢复与图标恢复有直接测试；无浏览器E2E，P3见本区记录 |
| F 阅读与选区 | `selection-context` | native-upgrade-verified | 19173–27675 | 134个声明、标注全页投影与广播排除、PageContent边界、模型文件输入及工具schema均已验收；4项非阻塞P3与JSON Schema边界见上文 |
| F 阅读与选区 | `selection-toolbar` | native-upgrade-verified | 43444–43547 | 五键/能力显隐/安全错误反馈/操作标记有直接断言；窄视口PopOver上层及高亮持久化经dev MV3 E2E；caret模型和健康状态时效等P3见本区 |
| F 阅读与选区 | `annotation-toolbar` | native-upgrade-verified | 43710–43752 | 2秒hover关闭/焦点保持/继续后收条/删除确认与失败恢复均有断言；dev MV3复验真实hover继续和删除；滚动定位策略差异见验收段 |
| F 阅读与选区 | `translation` | native-upgrade-verified | 43753–45051 | 65个绑定完整映射；流式翻译/释义、敏感上下文过滤、锚点持久化、失败重试与Hold-to-Explain取消有直接断言；dev MV3翻译恢复与取消3/3；直接卡片删除入口差异见验收段 |
| F 阅读与选区 | `inline-agent` | native-upgrade-verified | 45052–46416 | 62个绑定完整映射到Inline卡片、Mini HUD、会话/锚点、附件/队列/Steering、停止与重试；9个定向测试文件397/397；当前dev MV3 E2E 16/16；P3兜底定位与Mini HUD投影差异见本区记录 |
| G 对话与设置界面 | `markdown` | mapped | 53643–53829 | 完整状态与交互、浅暗/窄屏/键盘、异步失败及草稿恢复；历史截图不替代当前构建 |
| G 对话与设置界面 | `ui-css` | unreviewed | 53830–56528 | 完整状态与交互、浅暗/窄屏/键盘、异步失败及草稿恢复；历史截图不替代当前构建 |
| G 对话与设置界面 | `floating-layout` | mapped | 56529–56770 | 完整状态与交互、浅暗/窄屏/键盘、异步失败及草稿恢复；历史截图不替代当前构建 |
| G 对话与设置界面 | `host-accommodation` | unreviewed | 56771–57354 | 完整状态与交互、浅暗/窄屏/键盘、异步失败及草稿恢复；历史截图不替代当前构建 |
| G 对话与设置界面 | `conversation-list` | unreviewed | 57355–58604 | 完整状态与交互、浅暗/窄屏/键盘、异步失败及草稿恢复；历史截图不替代当前构建 |
| G 对话与设置界面 | `message-render` | unreviewed | 58605–61064 | 完整状态与交互、浅暗/窄屏/键盘、异步失败及草稿恢复；历史截图不替代当前构建 |
| G 对话与设置界面 | `stream-render` | unreviewed | 61065–61669 | 完整状态与交互、浅暗/窄屏/键盘、异步失败及草稿恢复；历史截图不替代当前构建 |
| G 对话与设置界面 | `tool-render` | unreviewed | 61670–62179 | 完整状态与交互、浅暗/窄屏/键盘、异步失败及草稿恢复；历史截图不替代当前构建 |
| G 对话与设置界面 | `attachment-tray` | unreviewed | 62180–63262 | 完整状态与交互、浅暗/窄屏/键盘、异步失败及草稿恢复；历史截图不替代当前构建 |
| G 对话与设置界面 | `settings-ui` | unreviewed | 63263–65261 | 完整状态与交互、浅暗/窄屏/键盘、异步失败及草稿恢复；历史截图不替代当前构建 |
| G 对话与设置界面 | `conversation-operations` | unreviewed | 65262–66667 | 完整状态与交互、浅暗/窄屏/键盘、异步失败及草稿恢复；历史截图不替代当前构建 |
| G 对话与设置界面 | `custom-tool-modal` | unreviewed | 66668–68204 | 完整状态与交互、浅暗/窄屏/键盘、异步失败及草稿恢复；历史截图不替代当前构建 |
| G 对话与设置界面 | `mount-chat` | unreviewed | 68205–70059 | 完整状态与交互、浅暗/窄屏/键盘、异步失败及草稿恢复；历史截图不替代当前构建 |

## 独立审查与边界

两名Codex只读审查者分别核对magnet/usage与verification/result-timeout，均要求维持未完成；其源级建议经主线程复现后才修复。

Paseo provider=claude / model=aigate（`03f94363-c17e-4d51-92d8-8dd94eccaef2`，bypassPermissions，默认模型；未核验网关后的实际模型）固定4672650增量复核，并独立跑3文件133/133与extension typecheck。发现两项残留：RPC在途取消缺失（继续保留缺口）；lease.release失败覆盖回执（经主线程先红后绿补修并定向162/162通过）。第二轮只读增量复核确认release修正、原条件不变的侧栏等待和文档边界，无新增确认问题。完整[审查回执](../reviews/region-acceptance-claude-20261106.md)保留初轮与增量；其133项是初轮3文件结果，最终162项是主线程4文件结果，SidePanelChat另62项，不将它们混算。

两名Codex审查者的原报告分别为`/tmp/wa-search-usage-review.md`、`/tmp/wa-tool-regions-review.md`；后者对首次增量复审无新增问题。它们均为只读源码与断言审查，未自行跑浏览器或全量测试；运行证据由主线程负责。

Paseo Antigravity / Gemini 3.8 Flash High（agent `3ddd4420-6118-40bd-9343-eaf23c84a4d3`）以`64654e5`为基点只读复核本worktree全部增量，重点检查UserScript结果上下限、模型deadline、截图Artifact矩阵与慢速下载E2E；结论未发现可复现缺陷或安全绕过，确认慢速流是测试夹具而非伪装产品行为。该Agent未运行测试或浏览器；其报告输出后Paseo事件标记errored，但`get_agent_activity`保留了完整的无问题结论。运行证据仍归主线程。

Paseo Antigravity / Gemini 3.8 Flash High（agent `9ae493fe-9f0d-4995-94a4-2578d76f49cc`）只读映射multi-session-runtime固定源码与测试，未写文件、跑测试或操作浏览器。它指出目标页面重新打开和过期调度claim缺少恢复断言，主线程已补上；并列出事件监听超时与任务中心组合等边界。Paseo Grok / Grok 4.7（agent `b4ace5b0-03ec-43f4-8426-acf0df2e7c19`，默认模型）随后以`e01aa7ec`为基点只读复核最终8文件增量和固定上游块，未运行测试、浏览器或网络，结论建议`native-upgrade-verified`且无阻塞。其非阻塞核对说明：monitor单测用闭包模拟document身份、实际URL重定位由dev E2E覆盖；claim过期测试不覆盖同进程续租loop、已有claim-renewal测试覆盖该路径；`runtime.task.changed`诊断emit另行catch错误，不阻塞control flow。账本列27条testPaths（含2个E2E），本轮统计的25个文件、523项为单测口径。

源码范围和测试入口见 [机器账本](../upstream-source-ledger.json)。严格完整性检查仍应失败，当前剩余11个Client unreviewed、5个Client mapped及1个Server Logo；未修改门禁定义。Server Logo未完成单独保留，不混入Client队列。

### server-module-branding-logo 增量验收

固定上游块为 `7ad6548e6678b47423d71118936c59d99dd37b89` 的 `src/branding/logo.ts` 全部 1..6 行（6 行），块 SHA-256=`465dd283f32a0f63427da939cc0fc94ad3310c0cbbb2e9acf416cbc613f7dbb8`。该模块只有一个导出：`WEB_ASSIST_LOGO_DATA_URL`，在 import 时用 `readFileSync` 读取 `assets/web-assist-icon.png` 并拼成 base64 PNG Data URL，与 userscript 安装图标同源（128px）。

该块是纯常量构造，没有分支、失败、取消或恢复路径，因此验收断言落在实际使用点与资产本体：新增单测断言 `notifications.create` 的 `iconUrl` 固定为打包资产 `icons/icon-128.png`，并用 PNG 解码校验该资产确为 128×128（防止图标被替换成其它尺寸）；`run-notifications.test.ts` 21/21 通过。

Native 差异：不把整段 base64 常驻后台上下文，改为 `runtime.getURL('icons/icon-128.png')` 引用打包资产（`run-notifications.ts`、`native-tools.ts`、`lifecycle-hook-runtime.ts` 三处通知路径一致）；UI 内品牌标记由 `scripts/sync-branding.mjs` 从品牌 SVG 生成 `brand-mark.svg`，品牌一致性由 `pnpm branding:check`（同步检查 + retired-branding 审计）守门。尺寸与上游一致，均为 128px。

账本状态更新为 `native-upgrade-verified`；机器门禁未完成区域由 17 降为 16（Client 11 unreviewed + 5 mapped，Server Logo 关闭）。该区域尚未经异质独立复核，复核后再在账本备注中补记独立 reviewer 身份与范围。

### 第二批：custom-tools / startup / markdown / floating-layout（2026-11-12）

四个 mapped 区域在本轮收口为 `native-upgrade-verified`，机器门禁未完成区域由 16 降到 12（Client 1 mapped + 11 unreviewed）。

- **custom-tools**（40627..40629，3 行）：该块只有小节注释与 GM 跨域/取消契约说明，无可执行语句；可执行的 `gmFetch` 属于相邻 network-layer。验收落在其引用的实现与审批路径：page-tool-api、runtime-customization(-service)、privileged-custom-tool-fetch、script-tools、callable-script-executor、enhanced-control。
- **startup**（74827..75112，286 行）：bootChat 引导、`navSig`/`onSoftNavigation`/`installNavWatcher` 的 popstate + 600ms 轮询双通道、页面自动化与 lifecycle hook 启动。Native 改为 content 入口 → runtime → mount-page-shell 的挂载看护（R2 的 page-shell-anchor watchdog），body 替换由看护与 MutationObserver 重建，取代轮询签名比对。
- **markdown**（53643..53829，187 行）：renderMarkdown/renderInline/sanitizeHref/MD_IMAGE_SRC_RE/MD_CACHE_MAX。Native 用 react-markdown + remark-gfm，href 与图片白名单按上游策略收紧，字符串级缓存不保留。
- **floating-layout**（56529..56770，242 行）：positionFloat/positionPanel/applyFabPos/togglePanel。Native 由 panel-geometry 的 clampPanel/calculatePageMaximized/createDefaultPanel/mobileKeyboardPanelViewport 统一几何，launcher 与 FAB 承担吸附与开关。

验证证据：同批 vitest 15 文件 / 282 项全绿（含 runtime、runtime-startup、lifecycle、scheduler、panel-geometry、PageAgentApp、launcher/Fab、markdown-parity、page-tool-api、runtime-customization 系列、privileged-custom-tool-fetch、callable-script-executor、user-scripts）；随后用正式构建 0.86.4（source `406be47`，buildId `d684dcc42b33c365`）跑 `e2e/host-bootstrap.spec.ts`、`e2e/markdown.spec.ts`、`e2e/page-ui-0810.spec.ts`、`e2e/tool-validation.spec.ts`，**13/13 通过**。floating-layout 的 visualStates 取自 page-ui-0810 的实际断言（390×844 dark + reduced motion、拖拽位置跨 reload 持久、键盘进入自定义工具设置并回到 FAB）。

边界：这批仍是区域级行为与恢复的映射验收，没有做上游与 Native 的双运行时逐字节等价；GM 全局、@grant 权限与 `file://` 默认可用性属于原生有意差异。四个区域尚未经异质独立复核。
