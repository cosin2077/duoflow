# 当前验证记录

2026-10-04，继续在 `feature/alignment-0768` 实施固定上游 `0.76.8 / 79969d2`；main的已合入基线仍为0.75.8。使用专属Chromium profile加载实际MV3构建及本机HTTP fixture，不访问真实账号或生产服务。

**关键业务链已实施；完整对齐仍未闭环。** Client保持52 mapped、1 oracle-verified、1 native-upgrade-verified。上游现为0.76.8/79969d2且冲突已解决；上一轮0.75.8证据仍不扩大到新版本。

## 0.76.8继续实施中的验证

候选分支 `feature/alignment-0768`，目标Git79969d2；通用源码Oracle/ledger仍保留上一轮0.75.8，任务用量/源码保护差分及候选visual-only参考单独从79969d2 Git对象提取。尚未宣称新版本完整合同或全区通过，main的交付结论仍属于0.75.8。

- 远程控制client/coordinator：22项通过，验证waitMs=0、20秒成功间隔、抖动指数退避、8秒上限和stop取消。
- Workflow/任务周期Oracle：123项通过，覆盖继续、重载、新任务、失败、模型窗口冻结及旧记录完整性；Core run-agent50项定向通过。
- 通知/monitor：14项通过，浏览器拒绝不发送，Chrome接受通知仅记未确认，命中证据保留。
- Managed Dialog/SettingsShell/ChatShell：98项通过；App/快照/设置：86项通过。跨Shadow根的Esc一次仅处理栈顶，IME不关闭，设置编辑器先失焦。
- 专属Chromium实际构建：桌面1280与移动390px最大化/恢复2项通过。初次恢复失败来自捕获途中动画坐标，改为等待具体animation.finished后复验通过。
- 候选类型检查通过；更大的管理/可调用脚本增量和完整新版本回归仍未完成，工作区继续保留。

## 0.76.8 三分区管理候选验收

- Tools、Skill指南和用户Prompt为独立管理域；Tools覆盖Chrome storage配置及旧skills表，指南仅操作globalState。生产save_skill/save_skill_draft已退休，旧净化测试直接验证历史状态服务。
- Tool启停/版本、精确get、AST源码/description/schema遮蔽、30分钟/100视图上限、版本绑定原token回写；长源码完整FileSystem分页，编辑token保留顶层。固定79969d2的源码/schema保护4项双运行时差分通过。
- 指南create/get/publish/update/rename/delete/启停具备事务CAS；同名历史Tool不被指南删除。Prompt全局/本站独立CAS，本站编辑迁移legacy override。修改始终逐次审批，FullAccess也不豁免；runtime/Hook/非主Agent管理被拒绝。
- 批准执行持有会话lease，传递signal/source/surface，stop取消，回执提交后先释放再续跑；获取失败不释放其他执行的lease。IDB窄事务内lease查询独立进行。普通与未执行调用的源码参数均脱敏，raw只在可信session保存，校验名称/run/稳定SHA后恢复。
- 实际Chromium发现Chrome storage重排参数键导致恢复冲突，修复稳定SHA校验，并将恢复失败纳入uncertain终态；三分区工具链、三次审批、原秘密回写、持久历史脱敏和reload的新增E2E通过。
- 全包类型检查、三应用build通过；最新完整扩展219文件/1,871项通过，其他包Contracts64/Core189/Server217/Companion26/scripts44，共2,411项。后续仅改夹具/格式时不扩大为新功能验收。
- 实际MV3 manifest仍0.75.8（约6.00MB）；通用Oracle、索引与ledger仍5605017，0.76.8全部合同尚未闭环，未冒充新版本发布。首轮完整Chromium92/101：Remote等待不足、idle估算重注册导致页面工具审批失效、7项旧视觉参考差异；已修复前两项和面板视觉/Provider字段/用量说明。固定79969d2严格7项面板与页面工具通过，Remote23秒内通过；扩展设置五分区仍为新版本待实施差异。第二轮完整Chromium98/101（4.8分钟）：两个旧用量说明快照已按独立上游对照更新并复验；唯一剩余功能/严格视觉缺口为extensions五分区高度/布局（1727对1243，保留原0.001阈值）。最终构建的设置/三分区/页面工具9/9通过（20.6秒），两更新快照正常模式复验通过；未以部分重跑冒称新全量101/101。
- 规范化revision复用Contracts已有canonicalSha256Digest，37项管理/保护/固定差分定向通过；不是新增重复哈希实现。
- Biome通过，39 warnings/2 infos保留；audit:repo凭据审计和git diff --check通过。
- idle估算显式estimateOnly，仅构建页面Tool描述不注册Gateway，保留正在审批的原注册；集成回归与实际浏览器通过。Provider误删会话上限由测试/两轴发现后恢复，仅退休最大轮次展示，55项设置测试通过。
- 两轴复核发现并修复create覆盖/CAS、template重复凭据、Hook越界、未执行诊断泄露、跨域删除、端口历史Tool、真实lease事务、批准路径和ownership；最后两轴未发现已实现三分区内的新阻断。

## Scripts/callable 候选验收

25c63ed阶段提交之后，已新增持久type=lifecycle/callable、说明与最多16KiB有限object参数schema；callable无triggers，生命周期分发/run_now与后台执行双层拒绝自动执行。schema/旧Hook/Archive33项定向通过；后续USER_SCRIPT迟到注入取消、scope与broker回归48项通过，类型检查与Biome通过。另新增ScriptStore串行队列与独立ScriptManagementService：CAS、保护源码/参数/说明、旧无效记录保留、失败回滚和callable参数校验，4项服务测试通过。此批保存为隔离分支候选，尚未合入main；manage_scripts/call_script已接入生产注册表和原生USER_SCRIPT执行/版本审批，callable真实Chrome同run create→get→call流程已通过，返回不可信Page envelope中的JSON、两次审批，刷新不自动运行；nested owner独立审批、旧审批失效和编辑UI保存/重载的真实浏览器已通过（3项调用链+1项编辑器）；取消/实际撤权/注入前source-target guard有定向单测，真实Chrome超时和用户停止2/2通过，协作式runtime.sleep中止后没有迟到页面写入；Archive同一包保存/恢复callable元数据与lifecycle记录的17项归档/返回合同回归通过；本批完整扩展1,887项/221文件通过；最终构建定向Chromium11/11通过（38秒）：6个callable场景、5个原有生命周期场景；不是新版本全量浏览器通过。五分区UI/Memory剩余合同和全区ledger证据在下一批继续。

## 五分区继续实施候选

c01437f之后，已接入Tools/Skills/System Prompt/Scripts/Memory导航、独立指南集合读写/事务CAS及显式保存回执；Prompt global/site独立，展示历史替代内容后迁移，Memory保留hostname历史路径，Scripts使用实际origin。类型/61项最初定向通过；后续bad guide纳入CAS并禁止同名覆盖，enabled/未知字段校验，异步load generation/loading保护；端口Prompt/Tools运行路径修复有新增回归。真实Chrome五分区编辑/保留Tools和Prompt/跨页stale拒绝/重载通过，固定79969d2设置全共享结构严格原阈值0.001通过（5.7秒）。五分区复核还修复坏旧指南不可见覆盖/CAS遗漏、enabled错误类型、异步load旧响应覆盖、legacy Prompt不可见删除、含端口Memory失效与HTTP Script origin错绑；指南/运行配置/实际origin边界22项与加载保护1项通过。末轮78项定向通过、全包类型通过、实际Chrome两管理/编辑流程通过；两轴末轮无新五分区阻断。五分区候选已提交c8ea414，阶段完整扩展222文件/1,892项通过；后续新增Memory候选另验，整体证据继续。

## Memory 候选验收

c8ea414之后补齐manage_memory create/content update/enable/disable/id delete与旧文本联合目录；新建进入可见settings raw/index，存量结构化记录按ID原存储管理。全部管理写入使用真实主Agent审批、signal/lease和revision CAS；模型confirmed不能替代grant。metadata旧入口和contains删除均有事务前后校验，SettingsStore在索引整理后、storage提交前再次校验。scope历史hostname保持；上游port/URL Memory导入仅规范化Memory键，Tools/Prompt保留host，多来源冲突拒绝；自身port Tools+hostname Memory配置往返通过。nullable verifiedAt与源记录metadata保持。

list/search offset/limit/nextOffset，search includeInactive；get可读停用项与完整revision，长正文复用FileSystem完整fileRef分页。停用项不参与摘要和下一run模型投影；active索引进入runtime目录，移除正文不再投影。手工多行编辑保留记录ID，停用/末项删除/空归档恢复不复活；stale设置草稿拒绝覆盖。历史201行旧文本不在无关设置写入中强制迁移，不阻断Provider或Prompt保存；管理新增继续校验200条/100k索引/12k正文预算。

跨Chrome storage与IndexedDB的contains删除不是统一事务：第二后端失败保留memory_partial_delete、已提交数量/后端与待处理后端，拒绝泄露底层异常；有注入失败回归。单后端正文/索引保存失败保留旧值。

验证：早期135项Memory/设置定向通过，末轮7文件61项（含两项固定79969d2双运行时CRUD/分页/启停差分）通过；最后导入/Archive31项通过。全工作区通过（Extension225文件/1,912项、Contracts64/Core189/Server217/Companion26/scripts44）；其后端口导出/nullable兼容新增3项，最终扩展225文件/1,915项再次全量通过，其他包未变。全包Typecheck/Build通过，MV3仍0.75.8、约6.07MB；Biome41 warnings/2 infos通过，repo凭据审计与diff检查通过。

真实Chromium专用profile：Memory三项通过（8次实际管理审批、legacy CRUD/new visible记录/refresh、stale跨页草稿拒绝、下一run上下文排除停用正文）。首轮完整107/110，失败为五分区旧导航断言及两张旧截图；独立79969d2严格视觉通过后更新旧参考，完整110/110通过。之后补运行时目录与归档，冻结最终产物完整回归109/111（5.8分钟）：两项失败均发生在enableUserScripts中的MV3 Worker重启run.list握手，尚未进入Hook/Tool业务断言；单独两项重复3轮6/6通过，新增连续重启10次、重复3轮共30次通过。根因尚未稳定复现，不能称Worker竞态已修复；保留失败时有界运行状态诊断。此前一次在回归中并发重建导致产物缺失的结果无效，已停止并等待构建结束后串行重跑，不计作产品通过。

两轴发现并修复：无关设置被超量索引迁移阻断、跨store失败无部分回执、端口Memory导入不可见、nullable字段导致来源元数据丢失、自身导出默认空Memory冲突；最后只读复核未发现本批新阻断。仍不代表52mapped区域全部对齐，也不替代真实Provider/OAuth/Drive/生产验收。本批保存为隔离候选，main未合入；最新全浏览器仍有2项启动握手未闭环。

## Esc与异步长内容候选验收

Memory阶段bdd5dc3之后，页面SettingsShell与真实options/sidepanel接入Esc编辑器失焦→关闭确认；确认弹层独立modal栈，Esc只取消顶层确认。skipSettingsCloseConfirmation为默认false的全局Agent设置，public投影只暴露这一安全布尔项，刷新/另一个扩展surface/配置备份与Archive保留；不再提醒须真实保存成功后关闭，失败保持弹窗可重试。打开完整设置失败独立于保存失败，不生成空重试入口。完整设置基础Esc listener仅在无managed overlay时响应，避免抢轨迹筛选焦点；生产无onClose参数使用window.close，真实options两次Esc已验。

关闭等待全部已发保存完成；旧Promise失败在saveSequence分支之前阻止关闭，不能被较新成功掩盖为全部已保存。非偏好失败要求返回设置核对，不提供无效偏好重试；有两个真实UI控件并行保存的回归。沿用原关闭按钮行为，本批主要闭环Esc合同。

长消息在内容更新、ResizeObserver、进入视口和捕获图片load后重测高度，保留用户collapsed选择，观察器/监听器清理；60行实际Markdown表格在面板隐藏时完成，重新显示、收起、刷新后仍折叠、再展开均通过。不是仅用几何stub证明浏览器效果。

验证：6文件231项针对性通过；最终完整工作区2461项通过（Extension225文件/1921、Contracts64/Core189/Server217/Companion26/scripts44）；TypeScript、全包build、Biome与repo audit通过。实际Chromium最新冻结构建3/3（11.1秒）：页面/真实options Esc与刷新持久化、长表格状态、固定79969d2设置全共享结构严格0.001阈值；本批未再次扩展成完整114项浏览器通过。Memory阶段最新完整109/111中的2项MV3唤醒握手仍未稳定复现，见上一节。

两轴发现并修复打开错误类型混用、生产options Esc未启用；回归发现完整页入modal栈会抢轨迹焦点，改为基础listener让位所有managed overlay。旧保存失败/新成功竞态新增明确守卫与回归。下一批继续GM流式读取、退休旧manage_lifecycle_hooks模型入口、79969d2通用基线/区域账本迁移与全部行为差分。

## 脚本目录退休与流生命周期候选

61a70e6之后移除manage_lifecycle_hooks模型Tool注册、无用schema和可选目录分支；manage_scripts/call_script为生产脚本管理/调用入口。底层Lifecycle IPC、真实自动触发、旧记录脱敏及Hook拒绝名单保留，既有数据不删除。固定旧0.75.8目录合同明确记录这项退休差异，通用79969d2目录迁移在下一批。

网络层沿用Chrome background Fetch。新失败回归复现SSE consumer提前return只release锁、不cancel开放传输；修复提前退出/解析失败时cancel，再release，正常EOF不重复取消，取消异常不覆盖原错误。新增OpenAI DONE后底层body仍开放的集成测试。实际Chromium Provider夹具发送DONE后保持HTTP连接，扩展保留最终正文、completed、服务端观察到连接关闭，requestCount=1；不用完成文案独自证明传输结束。

验证：退休目录91项、真实callable/lifecycle11/11通过；Provider/SSE/retry/LLM差分86项通过，其中3项新的native流生命周期回归；最新全工作区2464项通过（Extension1921/Core192/Contracts64/Server217/Companion26/scripts44）。最新全包typecheck/build、Biome、repo audit/diff check通过；真实HTTP取消1/1通过（2.5秒）。两轴末轮未见本批新阻断。上游GM stream使用油猴原生reader/req，本项目直接使用Fetch stream，未引入GM模拟双传输；该证据不是所有网络边界已完整对齐。

## 固定基线迁移候选

243758b之后将通用Git输入从5605017迁至79969d2（Client0.76.8/SHA3e6eac1a…）；显式历史Oracle仍独立固定旧Git/hash，并新增两个版本输入隔离检查。扩展产物仍0.75.8候选，未仅修改数字宣称新版本完成。

审计曾只按旧声明常量提取目录，漏新manager且误计未注册save_skill/manage_lifecycle_hooks。现按本固定源码实际rebuildToolRegistry static refs采集：69Tool、合同377c65ca…；74行为文件/hash70afb97a…。完整Tool验证夹具接入真实SettingsStore/ScriptManagementService，69项注册、schema字段/枚举/required零缺口；Guide metadata不含正文，definition/source返回流程指南，不虚构JS实现，长正文完整fileRef；上游shared token字段在guide域本就不参与Tool凭据恢复，照合同接受。

账本重新生成39文件/92区域/82,512行：Client29源变化区域先自动unreviewed；metadata-bootstrap 261行版本中性逐字比较完全相同，最新Chrome两项host-bootstrap通过后明确恢复既有native-upgrade状态，最终28unreviewed/24mapped/1oracle/1native。24mapped及1既有oracle区域源hash未变才保留；Server36source/2native且38模块AST审计通过。严格source-ledger仍明确失败于52区域，没有放宽完成标准。旧0.75.8基线统计在下节仅作历史事实。

新用量Oracle首轮6项失败因recordAgentTurn新增ensureTaskUsage/setUsageContext依赖未纳入；现提取真实依赖而非mock实现，会话累计/本次任务9项通过。Tool/Guide74定向通过，脚本44通过；固定指纹/index/Server AST/ledger-progress均通过。实际Chromium9/9：真实管理/跨页编辑2项、当前/历史输入/GM基础/上游UI7项；GM responseType=stream Oracle随后新增真实首块/EOF前取消与404body读取；两轴发现abort/timeout/error终态重复风险后改共用一次finish并增加首块后request.abort→reader.cancel→过timeout deadline的回归，1次abort/0timeout/0error且终态不覆盖。另补取消与EOF竞态始终关闭wrapper/release reader，避免pending read挂起；完整GM Oracle11/11通过。当前基线完整Chromium116/116通过（5.4分钟），含此前MV3启动握手用例；间歇失败根因尚未稳定复现，不能称已修复。全工作区2465项通过（Extension1922/Core192/Contracts64/Server217/Companion26/scripts44）；全包types/build、Biome及审计通过。

## 已合入0.75.8结果

| 检查 | 结果 | 证据范围 |
| --- | --- | --- |
| 全包Typecheck / Build | 通过 | Extension、Server、Companion；扩展0.75.8，约5.96MB；既有chunk warning保留 |
| Biome | 通过，38 warnings | 未关闭推荐规则；沿用精确vendor排除 |
| 全工作区测试 | 通过 | Extension 214文件/1,819项，Contracts64、Core189、Server217、Companion26、scripts44；合计2,359项 |
| Chromium | 97/97通过（正常模式，4.6分钟） | 八类独立任务、Worker/导航恢复、Hook/原件/设置/归档、固定上游严格视觉；前次失败修正后完整重跑 |
| 独立业务任务 | 八类实际扩展工具链已接线 | 长页、表单、原件上传/下载、跨源iframe、跨Tab、提交后504核对、接管继续；脚本化Provider不能证明真实模型成功率 |
| 一次写入恢复 | 连续3次通过 | 实际保存后504；导航独立状态页，最多3次只读重试；writeCount=1；Worker重启后不重放 |
| 严格视觉 | 全部既有严格视觉用例通过 | 保留原几何/像素阈值；完成态先校验耗时格式再固定值，整数截图原点；实际浮窗位置由独立空态测试验收，指针另有测试 |
| 两轴复核 | 已确认问题闭环 | stat/path、reasoning-only、monitor事务导航/恢复安全、iframe/DOM、导航后旧target、504验收失真 |
| 固定upstream/index/server-parity | 通过 | Git5605017；65工具/73行为文件；Server36AST相同、2原生差异 |
| source-ledger progress | 通过 | 39文件、92区域、81,798行范围覆盖；Client52mapped保持 |
| 严格source-ledger | 失败，52mapped | 局部Oracle与单测总数不代替完整区域行为差分 |
| live upstream | 失败，0.76.0漂移且冲突 | 上游已有50e2f38后续提交；未修改该工作区 |
| audit:repo / diff check | 通过 | 既有凭据模式检查与patch检查 |

## 实现与修复

- `monitor`复用runtimeTasks、Chrome alarms和DocumentRegistry；持久基线/CAS/命中证据/一次通知；Worker重启继续，归档恢复暂停，终态不能由旧scheduler重启。
- 主Agent输出长度最多两次临时恢复，覆盖纯工具JSON与reasoning-only；计入轮次，steer/queue优先；截断参数不派发，子Agent关闭恢复，真实流异常不重放。
- 不可变fileRef原件完整字节/hash、原引用展示、FileSystem上传、JSON/JSONL验证；Hook及特权工具readBytes/stat/path的会话/origin/document/lease、分块/配额和撤权边界。
- `analyze_image`及截图主模型内联/辅助视觉选择，要求完整输出；Provider busy与会话执行记录分组。
- 普通控件值读取、敏感拒读；iframe结构化动作标synthetic/untrusted，坐标CDP不下放；快照/正文等待解析，10秒上限和销毁取消；导航后审批/派发刷新持久Run目标。
- 设置间距/字号/按钮/图标及聚焦竞态；JSON ok:false保留失败回执；RPC只保留枚举错误码/retryable/固定文案，丢弃原始message/details。

## 复现

源码Oracle读sibling Git固定5605017并禁用replace，缺输入时报错。

```bash
rtk proxy /usr/local/bin/pnpm --recursive --if-present run typecheck
rtk proxy /usr/local/bin/pnpm --recursive --if-present run build
rtk proxy /usr/local/bin/pnpm test
rtk proxy /usr/local/bin/pnpm check
rtk proxy /usr/local/bin/pnpm audit:repo
rtk proxy /usr/local/bin/pnpm audit:upstream
rtk proxy /usr/local/bin/pnpm audit:upstream:index
rtk proxy /usr/local/bin/pnpm audit:server-parity
rtk proxy /usr/local/bin/pnpm audit:source-ledger:progress
rtk proxy /usr/local/bin/pnpm audit:source-ledger
rtk proxy /usr/local/bin/pnpm audit:upstream:live
# apps/extension目录
rtk proxy /usr/local/bin/pnpm exec playwright test
```

## 验收边界

八类夹具使用服务器独立状态或随机下载字节hash，并检查reset；completed/模型文案不等于业务成功。504恢复用例不等于通用生产写入对账。

54区域所有行为/全UI逐分支差分、全部源码两轮逐行阅读、真实Provider/OAuth/Drive/生产Server/OOPIF/用户Chrome验收仍未完成。真实测试环境的账号、目标和数据范围已另询问。

本轮未fetch/push/deploy/publish，未修改上游；远端最新状态未确认。自动审批拒绝原样RPC错误传播，已完成只保留错误码的安全替代；后续审批配额故障阻止的文档更新已在恢复后继续。

## 本地交付

实现76f90d6、455acd9、2c34d2f已快进合入本地main。主目录从本机缓存安装锁定依赖，并通过全部包typecheck/build、Biome、固定upstream/Server AST审计与135项针对性测试。实际MV3产物为0.75.8，位于`apps/extension/.output/chrome-mv3`。既有kimi-features保留。

本轮alignment-0758工作区、已合并功能分支及229份临时日志/截图/trace已清理；主工作区保持干净，未关闭用户原有浏览器或修改上游冲突工作区。

主目录嵌套pnpm遇到`ERR_PNPM_PNPM_ENGINE_IDENTITY_UNVERIFIABLE`，签名校验无法联网；改用已安装`/usr/local/bin/pnpm`9.15.2直接递归执行完成复核，未禁用校验、未下载包管理器、未改packageManager或锁文件。
