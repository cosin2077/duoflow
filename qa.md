# 当前验证记录

2026-10-12。固定上游 **b84e93b4f13487733ecf39aa9f45e820ac655ad0，Client 0.79.12 / Server 0.23.0**；实施主线已包含 `08e2839`、`1ab688a`、`3f16d14`、`d30c09c`、`0585047`、`f9b2157`；随后功能补齐见下方。上游 Git replacement 已禁用，两次完整快照一致；本轮未 push、deploy 或修改上游。上一轮记录见 [0.79.3 历史快照](docs/validation/history-20261009-0793.md)。

## 0.79.9—0.79.12增量对齐

本轮在feature/alignment-07912隔离工作区实施，保留既有trusted-input-reliability。禁用replacement读取b84e93b两次完整快照一致；74工具合同、38个Server源码和UI参考PNG不变。行为文件仍为78个，新摘要已同步；账本为81,349行/92区域，Client41unreviewed/11mapped等整区状态不提升。默认Oracle为0.79.12，历史0.79.8显式固定b2924db及旧hash。

已实现：Main/Inline运行/审批/停止状态外观、减少动画支持及真实paused审批的等待确认/独立停止；最近会话权限保存为新建/直接启动/分叉默认，inherit重置，旧会话保持原值，显式模式不继承fullAccess。当前会话提交后才更新默认；默认写入失败保留已提交权限并刷新UI，旧设置表单不重置最近选择。

普通翻译保留完整授权选区，不提供搜索工具，8192 token输出预算，OpenAI-compatible明确关闭thinking；页面理解保留只读搜索与严格结果校验。原生翻译端口验证Chrome sender扩展ID/顶层Frame/文档/Tab/页面来源，UUID关联，每文档3并发/12次每分钟，60秒超时、40ms节流、100000字符传输上限；断开取消、晚到预览失效、最终结果才保存。卡片分节、多行译文、中文占位过滤和aria-busy接线。设置沿用Shadow DOM隔离，根明确重置继承文字样式。

必要检查：翻译/页面理解、流式通道、偏好存储4文件75项通过；会话默认/保存失败与既有权限边界筛选5项通过（140项未运行）；Main任务操作筛选3项通过（88项未运行）；PageAgentApp流式/旧选区/关闭卡片/默认权限接线筛选4项通过（68项未运行）；Provider thinking序列化筛选1项通过（62项未运行），合计88项定向检查。类型检查与MV3构建通过，产物manifest/runtime/package均为0.79.12。修改文件Biome无错误，保留既有CSS特异性/失效抑制注释警告；构建仍有既有chunk/CSS警告。

流式通道早期方案被自动审批拒绝，随后按用户明确批准的可审阅补丁实施鉴权、请求关联和资源约束。期间审批超时/Quota exceeded导致部分操作未执行，恢复后补齐；未绕过审批。测试夹具改为页面理解搜索路径，并修正可选字段与接口类型。以上为Node/JSDOM/fake-indexeddb、静态与构建证据；真实Chrome流式交互、视觉/CSP和外部Provider验收后置；Google/Drive仍仅检查逻辑。

## 0.79.8标签状态对齐

本轮在feature/tab-status-0798隔离工作区实施，保留既有trusted-input-reliability工作区。禁用replacement读取b2924db两次完整快照一致；74工具合同、38个Server源码和UI参考图不变。78行为文件摘要随标签状态用例更新，源码账本更新为81,253行/92区域；Client41unreviewed/11mapped等状态不提升。

运行保留站点标题，favicon叠加静态角标；审批/待回复/完成/失败前缀与Main/Inline持久消息接线。并行批次保留失败，等待输入/用户停止不误计成功；当前Run与任务周期校验、宿主动态标题/icon、ownership恢复及晚到图标加载失效已覆盖。原生后台图标通道限定本扩展顶层发送文档，通过Chrome documentId检查该文档实际声明的icon，匿名读取限5秒/1MiB，失败使用内置图标。

必要检查：标签状态、图标读取与后台路由3文件22项通过；既有PageAgentApp接线筛选1项通过（68项未运行）。初次检查遇到新工作区未生成WXT类型配置，生成后恢复；输入测试夹具的tool ID前缀/notice字段按已有合同修正后通过。最终类型检查、Biome修改文件检查、固定输入审计、完整账本覆盖检查及凭据审计通过；Chrome MV3构建通过，manifest/runtime/package均为0.79.8。既有CSS/chunk警告保留。以上为Node/JSDOM、静态与构建证据，未验证真实Chrome favicon显示、站点CSP和登录环境；Google/Drive真实测试继续后置。

## 0.79.7模型结果与交付补齐

本轮在feature/result-contracts-0796隔离工作区实现；保留main期间新增的页面覆盖层/卡片拖动并行提交。上游更新为0.79.7，只新增Main/Inline停止/发送分组；禁用replacement读取固定Git对象两遍一致，74工具/78行为文件与38个Server源码数量保持不变，源码账本为81,315行/92区域。52个Client待验收区域状态不提升。

已实施：llm_process合法range/重复ID预检，公共回执不内联完整value，失败/取消/超时准确状态，输入/配置准备整体超时及晚到租约释放；JSON片段分页保留筛选/偏移和先前条目；30分钟、单条2MiB/200条/32MiB临时结果缓存，已存结果可由新服务实例读取，存储失败披露、不进入备份、持久存储清理不能被内存副本绕过；partial/cancelled不写用户指定output，完整输出传提交租约和调用归属。中文预算复用主请求估算，模型端点/鉴权变化阻止旧配置继续排队。

文件/研究：同名create_file按调用ID分别保存，FileSystem和Artifact一致解码图片原始字节，BMP MIME补齐；页面ref/sourceRef读取完整授权分页，修正原200000参数超过页面协议上限的路径；附件/capture来源校验当前会话的用户或工具产物归属。Main/Inline0.79.7操作组、独立停止、空提交不隐式停止、停止中禁用及触控样式已接线。

必要检查：模型与交付最终2文件18项通过，覆盖失败读取、筛选分页、跨服务重建/有效期/归属、部分结果保留/不覆盖output、准备超时/晚到租约、中文预算、原始图片字节、来源权限和备份排除。首次仅备份夹具误用了函数名，修正为已有createPortableBackup后通过。受影响既有文件/研究接线筛选10项通过（58项未运行）；首次失败仅续页新增signal参数的旧精确预期，更新后通过。停止/发送/草稿与附件接线筛选14项通过（137项未运行）；合并main浮窗层级与卡片拖动后，相交UI接线筛选20项通过（131项未运行），类型检查通过。upgrade.md追加冲突保留双方内容，Markdown硬换行改为等价反斜杠以通过diff检查。这些是Node/JSDOM/fake-indexeddb及脚本化Provider证据，服务重建不等于实际Chrome Worker E2E；没有真实Provider、账号、Google/Drive或生产操作。最终类型检查和正式MV3构建通过；首次产物发现版本常量仍为0.79.6，已补WEB_ASSIST_VERSION并重构建，package/runtime/manifest均为0.79.7。默认Oracle元数据也已同步0.79.7，历史0.79.6显式固定旧Git对象；仅元数据检查，未启动浏览器。既有CSS/chunk警告保留。

请求中途被强制终止的完整恢复、真实视觉和其他未逐项确认的脚本/研究/会话分支仍保留验收边界；不以本批通过宣称全面完整。

## 参数与失败分支继续对齐（本轮）

以ab54d1e为并行提交后的基准，在feature/tool-contracts-0796隔离工作区实施。main曾新增提交；本任务16份文件逐一核对哈希、复制到隔离目录后，仅逆向本任务精确补丁清空主目录重复改动，未覆盖并行提交，旧可靠性worktree保留。

实际提取固定上游74合同与扩展79注册入口，检查工具名、顶层字段、必填项和枚举；没有新增必填项或缺失顶层枚举。8个confirmed、runJsEnabled为已登记原生授权差异，嵌套schema与实际解析器继续追链。具体修正见[对齐清单](docs/alignment.md)：配置changes预检、autoSteerMax/多行Prompt、site/global隔离和配置提交栅栏；主Agent只读与子代理身份；正文游标页大小、分页/覆盖完整性、写入分类/租约及禁止未知归档重放；等待取消/可点击条件；Cookie未知回执与通知提交状态；脚本/文本解析的嵌套字段描述。

必要检查仅覆盖改动：主目录首批7文件119项中117通过，失败为新增通知status和子代理身份尚未进入旧精确预期；更新后2文件16项通过。隔离工作区最终7文件119项全部通过（非全仓测试）；随后合同导出及归档边界2文件7项通过，临时导出器已移除。最终tsc与MV3构建通过，约6.47MB，既有chunk警告保留。使用现有依赖、独立fake-indexeddb/DOM夹具，未访问真实账号或部署；后置验收状态不提升。

## 功能实现优先（本轮）

按用户要求，先梳理74工具/17产品模块，再实施明确差异；不运行新的全量测试、浏览器或真实Google/Drive验收。详细功能状态见[对齐清单](docs/alignment.md)，52个待验收区域继续保留原状态。

- 统一工具预检、取消/超时、界面来源和子代理只读；动态审批以及Drive trash/restore强制确认。Apps连接及子代理资源越界在审批前拒绝。
- 图片资产支持直接返回与call_script的标准result包装；页面/用户脚本/函数各自connectOrigins约束。普通文本维持200000限额，合法图片协议的传输和交付保持20MiB序列化/15MiB原件上限；生成图片不进入模型正文或图片附件。
- Apps准备在审批前完成；冻结目标/参数/期望版本/摘要，连接epoch、Run/Call绑定和10分钟有效期。准备日志跨Worker恢复，execute使用原准备结果，提交前验证租约与目标版本；已派发/未知结果不重放。精确grant签参数和审批上下文，保护后的参数签名先从session恢复，持久记录继续脱敏。根地址省略末尾斜杠也能正确匹配授权，其他origin拒绝。
- 通用screenshot接入模型图/高清展示产物、坐标字段、当前任务图片输入、已知/首次识别无视觉降级，以及新任务的历史图片隔离。辅助描述允许绑定独立modelArtifactId；导入失败清理本批产物。run_js持久注册前后检查取消/租约/授权，失败只清理本次id。

必要检查：Extension首批11文件139项通过；随后7文件108项中首次107通过，Apps端到端因根地址授权匹配失败，修正后最终审批/授权/派发3文件51项通过；保护参数签名8项通过；Agent Core输出投影13项通过。前后批次覆盖重叠，不累计成全量通过。Extension、Contracts、Agent Core的tsc通过，最终正式MV3构建通过（约6.47MB，已有chunk警告）；改动文件Biome与diff检查通过。无真实账号/生产证据。

此前实现优先策略调整前已启动的Extension全量检查249文件2634项在maxWorkers=2下通过；默认并发首轮Settings计时失败，单文件57项通过。既有工具边界Chromium14项首轮13通过，独立新profile复验通过；Worker唤醒偶发问题根因仍未定位。这些结果不替代本轮新增功能的真实环境验收。

## 本轮增量

- `record_reflection` 独立 IndexedDB 日志，主 Agent 在三种运行模式均可写，无额外模型请求或逐条审批；页面 UI、子 Agent、runtime 来源拒绝。200 条 / 1 MiB UTF-8 容量、事务串行、同站同会话重复报告去重；参数历史、写入和导出均脱敏，损坏数据保留，取消/失租约/写入失败不宣称已保存。不自动注入上下文、长期记忆或全量备份。
- Main/Inline 输入栏权限菜单及紧凑图标；首次发送前可创建绑定现有草稿 ID 的会话并保存权限。四选项持久化，显式策略关闭全局完全访问继承；新任务冻结 mode/fullAccess，运行、压缩和 Auto Steering 禁改，失败不改变已存配置，保存期间禁用发送。合成点击不能改变权限；Esc 恢复焦点。跨实例接纳事务做revision CAS，已接纳created Run也禁改；Main/Inline拒绝晚到旧快照覆盖新权限。
- 输入可靠性收尾：只用浏览器原生 isContentEditable；mousePressed/keyDown 回执丢失立即视为 UNCERTAIN_SIDE_EFFECT。已有值替换、焦点转 password 拒绝、按 Tab 排队与取消、实际 OOPIF 精确 frame/nonce 验收见 [具体证据](docs/validation/reliability-input-oopif.md)。

## 先前0.79.6增量验证

macOS、Node 23.11.1，复用现有依赖及仓库 runner，无依赖下载。单测/fixture不替代真实账号或生产验收。

| 检查 | 证据 |
| --- | --- |
| 新功能与输入定向 | 314 项通过；包含 Workflow、反思事务/容量/脱敏/策略、输入故障路径、消息保护、聊天菜单与 Inline。|
| 接线与存储回归 | 176 项中首次仅设置 section 清单漏新增项；修正后相应 Settings/Workflow/保护等 270 项中仅工具清单漏 record_reflection；该清单修正后 Runtime 21 项通过。非一次全量通过。|
| 复核收尾 | Workflow+Reflection 150项、最后7文件247项、PageAgentApp 69项通过。新增双Workflow/Dexie接纳并发、日志add后取消/失租约回滚和晚到旧UI快照复现；旧UI夹具先失败再修复通过。 |
| Contracts | 51 项通过。|
| Typecheck / Build | 六包 tsc 和正式 MV3 0.79.6 构建通过，约 6.44 MB；已有 chunk 警告保留。|
| Scripts | 47 项通过；首次本机 HTTP 夹具 listen EPERM，授权本机重跑通过。|
| Biome / diff / 凭据 | 全仓Biome退出0，54个既有warnings/14infos；生成Playwright产物独立排除，diff及凭据检查通过。 |
| 固定上游 / Server AST / 账本 | 74 工具、78 行为文件；38 Server 源文件未变，36 AST 相同/2原生差异；39 文件/92区域/81,300行范围与hash检查通过。严格完成检查仍应失败。|
| 实际扩展 Chromium | **最终9项全部通过（22.9秒）**：独立临时profile显式加载0.79.6，本机HTTP/脚本化Provider；覆盖Main/Inline权限/首次保存/刷新/隔离/禁改/合成拒绝/Esc及390px触控图标，日志写入/脱敏/设置下载，可信输入5项与真实OOPIF1项。之前分别修正Provider封装回执匹配、worker回调状态泄漏，以及真实旧UI快照覆盖权限竞态；没有放宽断言。 |

## 完整性边界

仍为内部试用基础，**不是全面行为对齐完成**：Client 41 unreviewed / 11 mapped / 1 oracle / 1 native，52 区域缺完整行为、失败恢复及适用视觉证据；Server 36 source / 2 native。mapped只是源码/路径映射。本轮没有继承旧全量浏览器/视觉结果为0.79.6通过。

Google/Drive按用户要求只检查逻辑，没有访问账号或资源。真实 Provider 长流/取消、多模型、用户 Chrome 登录态，以及 Linux/systemd/Bubblewrap、双向外部归档恢复仍未验收。本机 OrbStack 状态 Stopped，VM启动等待超时，没有据此声称 Linux 验证通过。

沿用 code-review 双轴固定提交复核：权限接纳覆盖刚保存策略、日志add后取消/失租约未回滚均已在1ab688a闭合，无额外确定隐私/远控缺口。3f16d14旧UI快照修复经规格轴固定提交复验闭合；原输入contenteditable与丢失按下事件回执均已闭合。这些复核不提升52区域状态。

## 资源与工作区

可靠性分支通过保留式提交/合并收拢到 main，没有恢复覆盖主工作区测试副本。旧 worktree 与其验证产物原地保留：自动审批拒绝 git restore、递归删除和整树复制，原因是不能证明全部内容归属/可能包含敏感状态，不换工具绕过。新的 runner 临时 profile、HTTP服务和页面随fixture关闭；本轮三批已分析失败截图/trace按确切文件路径清理；不关闭用户浏览器或触碰用户数据。本轮输出目录被 .gitignore 排除，没有新产物入提交。
