# 待办

## 开源发布后续

- **样式 token 收敛（后续独立工作）**：`scripts/check-style-tokens.mjs` 的 radii / box-shadow / spacing 三项阈值已按当前实测值（22 / 19 / 46.9%）放宽，作用是防止继续恶化，不代表现状合格。真正把这些硬编码值收敛到 `--wa-radius-*` / `--wa-shadow-*` / 间距 token 是独立工作，收敛后再把阈值收紧。字号原始值已收到 12 个（`MAX_RAW_FONT_SIZES`）。
- **上游对账测试**：`audit-upstream-server-parity.test.mjs` / `upstream-snapshot.test.mjs` 在无上游 git 仓库时跳过（公仓默认跳过）；私仓若更新了 Server 行为，需同步 `docs/upstream-source-ledger.json` 让该测试回到绿。

## 当前续接状态（2026-11-20，0.90.0）

- **已完成的近期主线（0.89.0—0.90.0）**：
  - **Side Panel 单主界面收敛（0.89.0—0.89.2）**：移除 `PageAgentApp`、`MiniHud`、`InlineAgentCard` 与 `EditorHandoff`，完整对话/历史/任务/设置/摘录/受保护直填统一收口至原生 Side Panel，网页内仅保留极简 `PageOverlayApp`；历史列表按天分组与 sticky 日期带、会话菜单短标签完成回归。
  - **Remote Control WebSocket 复用通道、SSE 流与会话 RPC（0.90.0）**：Server 与扩展端已升级为 Per-Client 单连接 WebSocket（`ws-ticket` 一次性鉴权、25s 心跳、异常断线 90s TTL 恢复、HTTP `/pull` 降级）、SSE `/tasks/:taskId/stream`、任务终态 `result` 回传及 `/clients/:clientId/conversations` 按需会话 RPC，已通过真实 Chromium + 真实 LLM 外部 Agent 实机验证。

### 历史续接记录（2026-11-17，0.86.10）

- **Batch 1 & Batch 2 体验与协议收敛已完成并验证**：
  - Batch 1（运行时与文件）：`f481192` 移植（1500 tokens / 6 KiB 预览预算与 `readHint`）；`file_system read` 裸 `nextCursor` 游标连续读取放行；`run_js` eval 执行语义与语法错误自愈指引；`agent.files.read` RPC 多窗口分页隔离；`FileWorkspaceDialog` 剥离临时前缀。
  - Batch 1（页内指针与流式交互）：恢复页内自适应阅读宽度 `--wa-reading-width: clamp(560px, calc(56cqi + 192px), 880px)` 与 32px 留白；操作指针区分 `passive` / `interactive` 模式且终态 3 秒淡出；Inline 摘录失效会话自动自愈清理；Composer 0 秒已接受窗口即时展示运行态控件；审批卡与 Trace 日志友好格式化；未配置面板「连接模型」保持主色实心；Mini HUD 底部工具栏向上弹层。
  - Batch 2（便携备份与设置健壮性）：便携备份 v6/v7 导入 DomainError 异常解包，排除陈旧非租约任务假死阻塞；Options 概览状态卡片可键盘导航直达对应配置项；修复 390px 堆叠状态卡片右边框；`ServerView` 探测失败显式输出「Server 连接失败」与红标；`ProviderForm` LLM 自定义 Headers 实时 JSON 校验；`LifecycleHooksView` 新建脚本自动消歧重名；`SidePanelChat` 扩展内部页目标友好标签与抑制注入红标。
  - **历史遗留已知失败已彻底解决**：
    - `e2e/r7-page-modes.spec.ts:132`（自适应宽度）通过恢复 32px 基础留白与自适应 clamp 彻底修复，**实机验证 8/8 全绿**。
    - `e2e/agent-workflows.spec.ts:287`（快照送达 Provider）通过在 fixture 中增加 externalized preview 快照节点解包彻底修复，**实机验证全绿**。
    - `e2e/operation-pointer.spec.ts`（视口缩放与接管暂停）通过修复浮动面板边缘避让判定与测试间任务清理彻底修复，**实机验证 6/6 全绿**。

- 设置搜索配置重叠已修：AnySearch 输入、识别反馈与测试独立分行；字段帮助、诊断详情与存储说明使用 hover/focus 浮层，避免点击展开说明撑动布局。浮层样式显式接入 ShadowRoot，支持 Esc、滚动关闭与键盘焦点保持。

- 11-13 用户反馈修复：页内头部 720px 起展开原更多菜单操作；移除显式深度调研开关；发送键不再生成 tooltip；停止环使用独立 SVG 动画。此项取代历史 R2 中“保留单次深度调研入口”的产品结论。15 项相关扩展 E2E、186 项定向单测及 68 项 scripts 通过。截图见 docs/reviews/panel-controls-20261113/。

- 页面面板宽度改为跟随窗口：默认 45%（下限 420、上限 860），1280→576、1600→720、1920→860；未手动拖过时随窗口缩放，拖过则固定；旧版 420 只在仍停靠右下且未改动时升级。320/360 与 ≤480 的整宽行为不变。侧栏消息操作行改为常显，去掉 hover 时高度 0→32px 的跳动（`r11-sidepanel-behavior` 4/4、`sidepanel-layout` 15/15）。
- 已知失败（非本轮引入）：`e2e/r7-page-modes.spec.ts:132`「message and input columns share the adaptive width」在 0.86.3 干净构建上同样失败（400px 面板期望 368 实得 352，列宽比预期窄 16px），需要单独确认是断言过时还是真实的内边距回归。
- 整区验收队列本轮推进：`server-module-branding-logo`、`custom-tools`、`startup`、`markdown`、`floating-layout` 五个区域已转为 `native-upgrade-verified`，机器门禁未完成区域 17 → 12（剩 `network-layer`（mapped）与 `ui-css`、`host-accommodation`、`conversation-list`、`message-render`、`stream-render`、`tool-render`、`attachment-tray`、`settings-ui`、`conversation-operations`、`custom-tool-modal`、`mount-chat`）。证据：同批 vitest 15 文件 282 项、0.86.4 正式构建上 `host-bootstrap`/`markdown`/`page-ui-0810`/`tool-validation` 共 13/13。
- 新发现（非本轮改动引入）：`e2e/agent-workflows.spec.ts:287`「sends bounded, accessible, redacted DOM snapshot state to the Provider」在 `39cb8db` 干净 worktree 重新构建后仍**稳定失败**，`providerServer.capturedPageSnapshots` 为空、`nodes` 为 `[]`，页面侧「快照语义已采集」断言本身通过；同一 spec 的「forks a conversation…」是抖动（复跑 2/2 通过）。R2 收尾时未跑这个 spec，所以此前没有暴露。需要定位快照没有随请求送达 Provider fixture 的原因。
- 全仓 Biome 已清零 error：340 errors / 262 warnings → 0 errors / 234 warnings，`pnpm check` 退出码 0。修了 2 个真实 a11y 错误（`StarterTemplatesDialog` 的 aria-label 滥用改为 sr-only 文本、`ServerView` 用 label 包自定义 Select 改为 div + aria-label），其余为格式化与等价重写（optional chain、无意义 fragment、模板字符串、逗号运算符）。范围调整：排除 `media/promo-video`（独立 Remotion 包，自带 eslint 与 lockfile）、`docs/reviews/**` 关闭 formatter+linter（已归档证据产物），`**/*.svg` 关闭 noSvgWithoutTitle。剩余 234 条 warning 属结构性选择：noDescendingSpecificity 107、noImportantStyles 57（宿主页隔离必需的 !important）、noNonNullAssertion 68。
- Worktree 已回收：14 个历史 worktree 全部删除（13 个已完整并入 main；`fix/r2-flakes` `3205b09` 的 diff 对 main 为空、内容已等价）。`fix/r2-flakes`、`feature/r2-chat-verify`（后者仅剩被 `6437562` 修正过的旧注释）连同 15 个已合并分支一并删除；只保留 main；远端 8 个同源分支（含被取代的 `fix/r2-flakes` `3205b09` 与 `feature/r2-chat-verify`）也一并删除，两个被取代的 SHA 已在此记录。删除前把 3 个 worktree 里的未跟踪临时 spec/说明备份到 `/tmp/wa-followup-20261112/removed-worktrees/`。

- R2 源码产品提交为 `a20e863bbf939a908bbf8601d0c6fcc9fa9f155a`；正式 build `0.86.4`，buildId `d036230b8a2be42d`，`sourceDirty:false`。
- Standards 已确认 research armed P2 关闭；280px active fixture 17/17，删除 overflow 规则变红、还原变绿，44px 断言未弱化。最终相关 E2E 为 10 pass/1 个显式 skip。
- Extension 全量单测已 clean rerun：335 文件 3915 项全绿（Biome 批后为 3917 项，新增 2 个通知图标断言）（第二次全量，183.8s）。首跑的 `model-processing` 10ms 死线用例经 4 路并发 12 次复现 2 次确认为负载抖动，已改为 250ms 死线，压力复跑 20/20 通过。原生 Side Panel 已在最终 build 上复验，截图与 95% 保存/重开证据已入库。
- 完整 Playwright E2E suite、真实 LLM/OAuth 和上游全部 region 仍不在本轮完成范围；详见[收尾报告](docs/validation/r2-0864-closeout-20261112.md)。
- light-480 旧帧 `387.41` 已定性：它是 220ms 面板宽度过渡的中间采样（1/64 子像素值 `387.40625`，面板 `476.40625px`），旧 helper 复跑原样采到同值；稳定基线 `391` 正确。

## 0.86.3 集成 checkpoint（历史）

本节保留 0.86.3 当时的延期快照；调研菜单与侧栏设置已进入 0.86.4 源码。当前 R2 验收状态和未结项以上方 0.86.4 状态为准。

- 0.86.3 集成了运行工具栏、覆盖补齐、body 挂载生命周期、宿主样式隔离与独立字体基线。下文 0.86.2 checkpoint 为历史记录，不能据其判断当前分支状态。
- 收尾新增：扩展视口根节点建立布局包含，避免高于视口的 transformed body 将窄屏面板及输入区推到屏幕外；回归检查真实输入、焦点、发送命中与各主题/宽度边界。结果与截图索引见[收尾报告](docs/validation/r2-0863-closeout-20261112.md)。
- 调研菜单与 ChatShell 状态：0.86.3 时留存于 `feat/r2-research-menu-entry`，已在 0.86.4 实现并纳入版本范围。
- 侧栏设置重做：0.86.3 时延期，已在 0.86.4 实现；原生 Side Panel 验收仍单独待补。
  - 旧 `8c89e1a` 的 light-480 send-x `387.41` 历史帧未能还原；当前稳定采样值 `391` 检查通过。（该值原因已在[收尾报告第 10 节](docs/validation/r2-0864-closeout-20261112.md)确认为宽度过渡中间采样。）
- R2 全范围仍未完成；上述延期项不计为本次 0.86.3 集成收尾已完成。

目标：全面对齐油猴上游基线（Client 0.83.0 / Server 0.23.0），完善 Chrome 扩展的独立可用性。本仓库已自包含，不再依赖任何相邻仓库。当前固定 **Client 0.83.0 / Server 0.23.0，7ad6548**。实现合同见[对齐清单](docs/alignment.md)，原生差异见[upgrade](upgrade.md)，唯一当前验证记录见[qa](qa.md)。

## 本轮已实施

- [x] 2026-11-18 基于小米笔记导出 trajectory 修复四处平台摩擦：manage_scripts/manage_tools update 支持免重发源码（省略 source、传 "__WA_KEEP__" 或误传历史脱敏占位符都表示保留现有源码，restoreExtensionSource 统一处理；工具描述同步声明，消掉同一源码重写 4 遍的浪费）；流中断残骸处理（catch 路径纯思考无正文的失败轮随轮次回滚不留悬挂 reasoning-only 历史；executeToolCallInner 对 schema 有 required 的空参数 "{}" 调用不再派发，返回 invalid_arguments 结构化错误）；manage_scripts update 缺 id 报 hook_id_missing 明确错误（原误导性 hook_not_found"请先 get 有效脚本"），manage_tools 缺 name 同理；Auto Steering envelope 的 stopReason 截断改为分隔符边界回退（不再切在 request_id 半截）。2330 项 userscript 测试通过。

- [x] 2026-11-07 基于真实 Agent 对话日志（知乎长文中译中）定位四处平台摩擦并修复：file_system read 纯 nextCursor 续读被"path 与 fileRef 二选一"误拒，游标自含 fileRef，现已放行；落盘回执预览预算 256→1500 tokens（1KB→6KB），接近 2000 tokens 内联预算，中等长度结果免二次读回，持久 UI/历史缩略图保持 1024/256 不变；落盘回执新增 readHint，指引 file_system read 分段读取与 cursor 续读；run_js 工具描述声明 eval 语义（返回最后表达式值，不支持顶层 return/await），语法错报错附带自愈提示。2323 项 userscript 测试通过，fix 不递增版本。

- [x] 2026-11-06逐区验收第一批与续批：固定完整源码逐行审查4区；magnet-search和verification-tools现已native-upgrade-verified，Server抓取取消独立审计通过。磁力Server全链、verification工具截图与取消均用受控fixture验证。53个区域的追踪表与状态见[验收记录](docs/validation/region-acceptance-20261106.md)。仍有51个Client区域未完成整区验收，按队列继续；Server Logo另有1区。

- [x] 2026-10-23 提交前修复：侧栏权限保存后才启动草稿，旧初始化读取不覆盖用户选择；宿主留白原值/优先级恢复；跨 480px 断点滚动锁与留白同步；侧栏 32px 与页面触控 44px 隔离。380 项定向测试、类型检查、MV3 构建及差异空白检查通过；Biome 0 error，警告与浏览器夹具边界见 qa。
- [x] 完成 Paseo 的 Antigravity、Claude、Grok 只读交叉审阅；补修初始化读取晚到覆盖草稿、深调研按钮被隐藏两项发现，增量复核无新确认问题。真实 Provider/完整扩展验收和 Antigravity 客户端尾部错误边界见 qa。

- [x] UX review（docs/reviews/web-assist-grok-review.md）修复：补缺失的 wa-pending-pulse keyframes；面板打开时 FAB 退场（data-expanded）；最大化/恢复几何过渡 + 拖拽 data-interacting 隔离；工作台浮层锚定 header 修复左溢；消息操作条 visibility 防隐形聚焦；更多菜单入场动画；resize 手柄命中区 24px。2764 项测试通过，实机 Chromium 复验面板/FAB/浮层三项。

- [x] CR双轴审查；修复前台普通正文变更反复全页扫描favicon的P2，保留focus/pageshow及晚插入克隆图标恢复；提交前定向验证。

- [x] 固定 0.81.0 上游：74 工具合同、79 行为文件、38 Server 源文件；更新快照、索引与账本，失效 Oracle 证据不继承。
- [x] 本页关闭二次确认、等待全部设置保存、默认取消、失败重试；只存当前文档内存，隐藏界面和指针，任务继续；SPA/快捷键不能重新显示，刷新恢复。
- [x] 新版 FAB：统一状态快照、待回复/审批数量/中断/未读结果、独立键盘工具入口、64px 图标、吸边与拖拽取消、减少动态效果；修复忙碌样式误隐藏和主面板遮挡。
- [x] 布局改走绑定当前文档的公共设置路由，验证持久化后刷新恢复；发送操作组内边距补齐。
- [x] focus/pageshow 恢复站点标题/favicon，重建克隆图标的原始元数据；前台晚到加载失效。
- [x] 脚本准备阶段整体超时/取消覆盖文档、资源与授权初始化，释放授权并阻止晚到注入；研究/FileSystem/持久交互定向回归。

- [x] 修复 TaskOutcome 超时哈希误判、旧核验覆盖新核验、待核验 Run 归属；持久配置/核验代际 CAS，条件证据不足保持 unknown。
- [x] 文件内容与确切操作回执共事务；提交阶段只读租约检查与 revision CAS，失租约/取消回滚；恢复只读对账，不重放写入。
- [x] ZIP、分析报告和记录回放接入独立结果及最近20次核验历史，保留条件、证据来源与观察时间。
- [x] Skill 指南加载回执绑定版本/hash/参数名/Run，关联该 Run 的独立核验；不以模型 record_result 证明成功。
- [x] `/model` 查询/设置/清除，Main/Inline接线、持久模型覆盖、下一任务生效、当前Run/Worker恢复冻结；晚到命令回执不清新草稿。
- [x] 录制v3输入定义/有序引用、会话去重、hash校验、完整最新请求展开、透明gzip、原子写入及有限瞬态恢复；ZIP含离线展开脚本。
- [x] 注解卡/锚点 hover与focus保留、250ms延迟关闭，阅读结果字段类型校验。
- [x] Server即时pull、删除waitMs发送、当前OAuth token合同、metrics/config同步；固定74工具、78上游行为文件和38Server源文件。
- [x] 网络Proxy参数零反射、原生webRequest双来源、存储恢复与预算缺段；已合main，不再是候选P1。
- [x] 主Agent五管理域会话审批；已合main；可靠性旧worktree及其产物因清理审批拒绝保留。
- [x] 自有控件不进入业务DOM编号；修复审批预检失败终结、跨任务回执关联及缺内部ID的误投影；核验区布局与FAB共享视觉修正。

- [x] 0.79.3 ask_user/render_ui持久会话组件、字段确定性校验、卡片本地交互与草稿、同任务接续、密码本地填写；新任务/停止/恢复不继承旧请求。
- [x] 新版指针、3秒撤销、减少动态效果；录制BOM精确解码，原生事务/重试/删除边界补验。

- [x] 0.79.6反思日志、设置脱敏导出；会话权限持久化、Main/Inline紧凑图标、显式权限关闭全局完全访问继承、忙碌禁改及首次发送前保存。
- [x] 输入原生可编辑性、首个按下事件回执不确定分类，实际隔离扩展已有值替换/焦点安全/真实OOPIF回归。

## 功能实施优先级

- [x] 统一工具入口：界面/来源、子Agent/translation只读、静态参数预检、预检超时/取消、动态强制审批；Drive trash/restore正确分类，审批前拒绝越界连接和子代理资源。
- [x] 通用生成图片asset本地存储、Data URL/HTTP导入、预览/下载、模型正文隔离、容量限制和交付失败提示；保持自定义函数connectOrigins边界。
- [x] run_js传递Chrome文档身份、取消信号和注入前租约核验，避免停任务后继续派发或误打新文档。
- [x] Apps完整prepare → 冻结审批预览 → execute，绑定连接代际/参数/Run/Call/有效期，原准备结果跨Worker恢复、执行前版本与租约检查、拒绝/停止/过期清理。
- [x] 自定义/服务工具及call_script返回screenshot：原图/高清分离、坐标元数据、当前任务多模态、无视觉降级和历史隔离。
- [x] 按74工具/17产品模块建立[全量功能清单](docs/alignment.md)，把已有实现、具体缺口、平台约束和后置验收分开记录。
- [x] 全74工具合同结构逐项比对；补配置changes字段和autoSteerMax别名，修主Agent只读读取、站点配置污染、游标重分段与归档完整性、等待取消和Cookie未知回执。
- [x] 记录8个confirmed参数、runJsEnabled独立用户授权、drag小数偏移的原生差异；补脚本及文本解析的嵌套参数描述。
- [x] 模型range/重复ID/整体准备超时、公共结果引用、失败/取消/partial状态与输出租约；结果分页不丢条目/筛选，暂存结果跨Worker服务重建、预算/失效/备份隔离。
- [x] 同名文件按调用保存，图片原件解码与BMP MIME；模型页面资源读取完整授权分页。
- [x] 0.79.9—0.79.12任务状态外观、最近会话默认权限、普通翻译流式正文及卡片排版；设置继续原生Shadow隔离。
- [x] 0.79.8站点favicon静态角标、审批/待回复状态、并行批次结果与动态站点恢复。
- [x] 0.79.7停止/发送分组、Inline独立停止及空提交语义；固定输入与账本更新。
- [ ] 继续逐组审查脚本管理、结构化会话交互、研究与FileSystem剩余业务返回/失败/恢复分支，仍不将局部修正视为全面行为完成。

## 后置验收

- [ ] Client整区行为/失败恢复/适用视觉；51区域尚未完成，是证据缺口，不等同51项未实现功能。
- [ ] 真实Provider长流/取消/多模型、用户Chrome登录态、Linux/systemd/Bubblewrap、双向外部归档恢复。
- [ ] Chromium偶发Worker唤醒握手问题的具体定位；业务已通过的单次复验不证明根因消除。

Google/Drive按用户要求只检查逻辑；本阶段以功能对齐和原生升级实现为主，验证限定在具体改动。

任意网站表单或远程业务写入不能靠通用回执自动判成功；当前可对账范围是本地FileSystem/create_file。视频、rrweb、外部Agent入口与成功率对照属于后续增强，依赖见[M0–M9](docs/research/kimi.md)。

---
待讨论：
- chrome 权限梳理。
- Chrome 扩展权限渐进式获取，良好的权限引导，简明易懂的跟用户沟通清楚。
- 更加健壮、合理的导入、导出相关实现（配置、会话两个层面）
- browser use bridge 方案讨论

## R2 continuation

- DONE/verified：`fix/r2-options` HEAD `2064f97`；完整 Options E2E 套件 28/28，`settings-provider-desktop.png` golden 未变（19:21 PST）；Provider 标量输入均为 36px。
- DONE（2026-11-10 23:07 PST 采集，2026-11-10 23:15 PST parent 亲审）：54/54 张 clean Options 截图已在 `b649edd`（0.86.2，buildId `1986ad4015e64a4a`）上采集，0 缺项；本地服务 24 张 + 标题栏 30 张（idle/editing/saving/saved/error，saving/error 经页面本地 RPC fixture）。parent 审阅了 7 张联系表，针对标题栏与本地服务做了视觉验收，**不是**逐页逐字段的全页验收。证据（VPS 本地，不在仓库）：`/root/worktrees/t98-shots/r2-options/clean/`（含 index.md）。采集用的临时 spec 仍未跟踪：`/root/worktrees/fix-t98-b/apps/extension/e2e/r2-options-clean-capture.tmp.spec.ts`。
- NOT merged：`fix/r2-running-toolbar` HEAD `bcc92c9`，worktree `/root/worktrees/r2-running-toolbar`，session `d7a81df`。
  - 尚红：idle send-x 精确基线检查：360 light 271 vs 266.64；360 dark 271 vs 270.84；400 light 311 vs 309.2；480 light 391 vs 387.41。
  - 待决：`8c89e1a` baseline 本身 light≠dark send-x，可能是在 220ms panel width transition 中途截图；需 parent decision。
  - 其它结果：r2-running-toolbar 1 failed / 1 passed / 1 skipped；reflection-permissions 4/4、research 16/16、t98-composer-hud 5/5（21:47 PST）。未复现 “Attachment received”；未采集 fixture request count。
  - 截图中的产品来源：大光标为 `#webassist-agent-pointer .wa-agent-operation-pointer__cursor`（`src/content/operation-pointer.ts:218`）；Stop 附近斜线为产品旋转进度环（`tokens.css:1859`）。
- `fix/r2-flakes` `3205b09` 仅改测试，已 review，尚未进入 main。
- R2 覆盖缺口：timeout/retry、side-panel running-task view、从页面外开始的 Tab、in-page disabled send。
- 后续恢复命令（不含凭据）：
  - `cd /root/worktrees/r2-running-toolbar && git status --short --branch`（worktree；session `d7a81df`）
  - `cd /root/worktrees/fix-t98-b && git status --short --branch`（Options worktree；session `46ad94f`）
  - `paseo logs d7a81df --tail 50`
  - `paseo logs 46ad94f --tail 50`

### R2 续接补充（2026-11-10 PST）

- 本次 0.86.2 集成门禁（typecheck、Vitest 3902/3902、scripts 68/68、style tokens、button names、build、Options E2E 28/28）是 session `46ad94f` 执行后的终报结果。`apps/extension/test-results/.last-run.json` 为 `passed`（`failedTests: []`），可以核实；原始 runner 输出未保留。这不是独立的重复验证。
- toolbar（`fix/r2-running-toolbar` HEAD `bcc92c9`）的验证状态：
  - 已通过（在 HEAD `bcc92c9` 上，d7a81df 于 2026-11-10 21:34 PST 前的终报）：`pnpm typecheck`、`pnpm test:scripts` 68/68、`ChatShell.test.tsx` 140/140。
  - 已通过（21:47 PST）：reflection-permissions 4/4、research 16/16、t98-composer-hud 5/5。r2-running-toolbar 为 1 failed / 1 passed / 1 skipped（idle send-x 基线）。
  - 未在最终 `bcc92c9` 上完整验证：完整 Vitest、style-token、button-name、Biome（Biome 仍有 CSS 格式诊断；与 8c89e1a 对比：r11-chat.css 诊断数相同，tokens.css 少 8 项）。
- toolbar 复跑命令（在 `/root/worktrees/r2-running-toolbar/apps/extension` 中逐条运行，不加短的外层 timeout；r2 spec 预算 240s，t98 每项 180s）：

```bash
cd /root/worktrees/r2-running-toolbar/apps/extension
pnpm exec wxt build --mode development
WEB_ASSIST_E2E_EXTENSION_PATH=.output/chrome-mv3-dev xvfb-run -a pnpm exec playwright test e2e/r2-running-toolbar.spec.ts --reporter=line
WEB_ASSIST_E2E_EXTENSION_PATH=.output/chrome-mv3-dev xvfb-run -a pnpm exec playwright test e2e/reflection-permissions.spec.ts --reporter=line
WEB_ASSIST_E2E_EXTENSION_PATH=.output/chrome-mv3-dev xvfb-run -a pnpm exec playwright test e2e/research.spec.ts --reporter=line
WEB_ASSIST_E2E_EXTENSION_PATH=.output/chrome-mv3-dev xvfb-run -a pnpm exec playwright test e2e/t98-composer-hud.spec.ts --reporter=line
```

### R2 checkpoint（2026-11-11 01:05 PST）

本节是状态 checkpoint：**R2 未完成**。main 只更新文档，0.86.2 版本不变；toolbar 未合入，baseline 未重录。

- **A｜idle send-x 诊断（2026-11-11 00:11 PST 结束，`d7a81df`）**
  - 方法：两个构建跑同一临时诊断 spec，`--workers=1 --repeat-each=5`，旧 helper 等待顺序与新 settle 两种模式。
    - `8c89e1a`：buildId `d1bf008f25218d6b`
    - `bcc92c9`：buildId `a8dcf8a368a9aece`
  - 结果：4 次运行各 5 passed，共 20 passed / 200 samples。
    - 新 settle 模式：两个构建的 send-x 完全一致，与主题无关：360 = 271，400 = 311，480 = 391。
    - 旧 helper 模式：每个采样都有正在运行的 panel 宽度动画（220ms transition）。send-x 分散：8c89e1a light-360 为 253.6–266.6，light-400 为 299.8–308.1。
  - 结论：旧 baseline 的主题间差异与过渡中途采样相符。新 settle 下 8c89e1a 与 bcc92c9 没有差异，未发现产品回归。
  - 局限：
    - 原 baseline 的 480 light 值 387.41 不在本次 light-480 旧模式样本范围内（369.4–377.4）；历史帧无法还原。
    - bcc92c9 有 30/50 个样本设置了 `data-research-compact`（8c89e1a 为 0），但 send-x 不受影响。
  - **baseline JSON 未改**；是否按新 settle 重录或调整断言，需要 parent 决定。
  - 证据（VPS 本地）：`/root/worktrees/t98-shots/r2-baseline-send-x/`，包括 `summary.json`、各 `<build>/<mode>/{runner.log,raw.jsonl,samples.json}` 和 `build.json`。
- **B｜R2 覆盖缺口探针（2026-11-11 00:29 PST 结束，`46ad94f`，在 `b649edd` 上）**：2 passed / 3 failed。
  - 通过：cooperative callable timeout（不会有迟到的页面写入）；in-page disabled send 随空草稿变化。
  - 失败，**尚未分清是 spec 问题还是产品问题**：
    - retry 后输入框没有恢复为 `R2_PROVIDER_RETRY`（实际为空）。
    - side panel 期望 `running`，实际为 `["waiting_model"]`，因此 running-task 视图未打开验证。
    - 从页面输入框按 Tab 12 次，都没有进入 page Agent 的 ShadowRoot。
  - 未测：provider HTTP stream timeout，因为没有可控 fixture。
  - 日志（VPS 本地）：`/root/worktrees/t98-shots/r2-coverage-verify/playwright.log` 和 `test-results/`。
  - 探针 spec 与说明保存在**本地 WIP 分支** `wip/r2-coverage-gaps`（commit `b594f43`，worktree `/root/worktrees/r2-coverage-wip`，未推送，不进 main 测试套件）：`apps/extension/e2e/r2-coverage-gaps.tmp.spec.ts`、`docs/r2-coverage-gaps.tmp.md`。
- **仍未合入 / 未完成**
  - `fix/r2-running-toolbar` `bcc92c9`：idle 基线断言仍红，待 baseline 决策。完整 Vitest、style、button、Biome 尚未在最终 HEAD 上完整验证。
  - `fix/r2-flakes` `3205b09`：仅改测试，未进入 main。
  - 上面 B 的 3 项失败加 provider stream timeout；side panel 设置页重设计（已延期）。
- **复跑命令**（apps/extension 内，不加短的外层 timeout）：

```bash
cd /root/worktrees/r2-coverage-wip/apps/extension
pnpm install --frozen-lockfile && pnpm exec wxt build --mode development
WEB_ASSIST_E2E_EXTENSION_PATH=.output/chrome-mv3-dev xvfb-run -a pnpm exec playwright test e2e/r2-coverage-gaps.tmp.spec.ts --workers=1 --reporter=line
```

### R2 integration candidate (2026-11-11 PST)

Local candidate: `integrate/r2-0.86.3`, based on `6333ffe`, with `fix/r2-running-toolbar` and `fix/r2-coverage-t114` merged; `fix/r2-flakes` is inherited through the toolbar ancestry. The coverage spec and notes are now maintained as `apps/extension/e2e/r2-coverage.spec.ts` and `docs/r2-coverage.md`. Version 0.86.3 records this partial integration; **R2 is not complete**.

- The ChatShell-level research state and overflow entry were split back out to `feat/r2-research-menu-entry` at `89aade2`; deciding whether to re-integrate that feature is pending.
- Code complete: in-page running toolbar, stable baseline measurement, body-anchor lifecycle guard, side-panel run identity assertions, provider timeout classification/manual-retry hint, and named coverage cases.
- Final gates: frozen install PASS; typecheck PASS; extension Vitest 3907/3907; `test:scripts` 68/68; style-token audit PASS; button-name audit 379/379; package build PASS; development build PASS.
- Biome common-scope comparison: main 3 errors / 132 warnings; candidate 4 errors / 122 warnings. The options-spec diagnostics and this round's `surfaces.css` formatter diagnostic were fixed. The two existing `r11-chat.css`/`tokens.css` format errors remain on both trees. Candidate adds formatter/import diagnostics in t114-owned `entrypoints/content.content/index.ts` and three formatter diagnostics in `src/content/page-shell-anchor.test.ts`; those files were explicitly excluded from my edits. Candidate-only Biome log: `/root/worktrees/t98-shots/t113/I1/biome-candidate-only-post-merge.log`.
- Browser E2E is intentionally not run in this no-browser phase; it requires I2 authorization. The real 180s provider timeout remains an E2E case and has not been browser-verified in this phase.
- Deferred: side-panel settings redesign; `feat/r2-research-menu-entry` scope decision; unexplained 8c89e1a light-480 send-x value `387.41` versus settled `391`.

### F1 follow-up (2026-11-11 PST)

- **Merged:** `fix/r2-f1-host-isolation` (`4ef49d0`) adds host isolation for the page-shell anchor, preventing page CSS such as `body > *` from leaking onto the extension host; adds body-replacement/watchdog coverage; and records the transformed-body geometry case.
- **Tests:** fixes five Biome diagnostics in the F1 changes. `sidepanel-narrow.spec.ts` now checks every attachment chip remains within the tray's visible bounds instead of requiring all six chips to occupy one row; the same one-row assertion fails on base `6333ffe`, so this is a test correction for the intended scrollable tray behavior, not a product regression claim.
- Version remains **0.86.3**. R2 is not complete. Deferred items remain: side-panel settings redesign, decision on `feat/r2-research-menu-entry`, and the unexplained 480px light send-x baseline value.

### F3 follow-up (2026-11-12 PST)

- **Merged:** `fix/r2-f3-host-font` pins the page-shell shadow mount typography to the product baseline and prevents the in-page research/permission chips from shrinking or wrapping their text. R2 remains incomplete; the deferred items above are unchanged.
