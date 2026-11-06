# 逐区行为与失败恢复验收：2026-11-06 第一批

原生基点 `4672650`；上游固定 `7ad6548e6678b47423d71118936c59d99dd37b89`，Client 0.83.0 / Server 0.23.0。只修改隔离 worktree，不修改上游、真实账号或生产服务。

## 真实进度和完成标准

本轮开始重新读取机器账本：39 文件、92 区域、82,351 行；Client **43 unreviewed + 10 mapped = 53 未完成**，console-capture 已为 native-upgrade-verified；Server 35 source-verified + 2 native-upgrade-verified + 1 unreviewed（server-module-branding-logo）。机器门禁总计54未完成；53是Client口径。

本轮没有把局部通过改成整区完成：**Client未完成数仍为53，机器门禁总数54**。4个区域已逐行审查，修复两个区域的确认问题，补充可执行的差分与取消/恢复回归。其余49个Client区域只建立后续队列，未宣称本轮审查或运行通过。

完成一个区域必须满足：固定源码整块和hash、全部可执行符号/分支对应、正常/失败/取消与恢复的实际断言、适用的当前浏览器证据、原生差异及外部条件明确，并经独立复核。只有文件路径或测试数量不算验收。一个源码块可能含不同业务，例如 mouse-activity 的后半块实际上是选区浮条恢复；不能按标题遗漏。

## 本轮确认与修复

| 范围 | 复现与最终行为 | 仍缺的完整验收 |
| --- | --- | --- |
| magnet-search 124行 | 差分复现目标表之外推荐行被收入、正文中的假token先于script生效；取消/20秒deadline后还可能抓详情并回成功。现在限定目标表、只从script取token、每次网络前后检查取消，站点和详情catch不吞取消。新增测试执行完整固定源码，比较三站输出、单位、数量、缺字段、空结果、token、整站/单详情失败与再次执行、并发和参数。 | 真实工具→配置→HTTP Server→安全fetch的整条链，网络重试/HTTP失败合同；不以fixture证明实时索引可用。保持mapped。 |
| verification-tools 115行 | 先失败后通过：CDP连接/截图/视觉解读失败、租约释放/预览关闭失败会让整个工具抛错并丢原报告。现在保留静态/runtime错误，单列visualError或cleanupError；预先取消不派发，晚到preview/截图不继续capture或写产物，仍清理预览和租约。 | 完整HTML静态差分、生产RPC在途取消及内容端sandbox中止/导航销毁、长HTML/短视口/覆盖层下的截图完整性、send失败降级、Promise拒绝等；保持unreviewed。当前传信号不等于内容端能立即销毁。 |
| result-timeout 200行 | 补验执行器已成功、normalizer挂起时的超时与停止：返回tool_result_delivery_interrupted、toolReturned=true、retryRecommended=false，晚到成功不能改终态，也不重复执行原操作；清除timer。 | 文件/图片transcript及模型投影完整矩阵、下载进度deadline和恢复、审批时限、Server元数据协商差异；保持unreviewed。 |
| usage 119行 | 确认旧task parity固定0.76.8且只测区域外的辅助函数；当前usage-counters oracle的task为空、校准被stub，不能作为整区证明。现有有效局部证据保留。 | 当前pin下recordAgentTurn的任务/校准完整矩阵，unknown/partial统计UI与details焦点，取消后继续、pending重启、收到usage后流失败的计量；保持mapped。 |

原生差异：magnet不向模型回传raw HTML/href，未知size与空magnet省略；单引号token/URL编码为额外支持；使用Server执行逐跳DNS/IP保护，未复制GM跨域与重试实现；取消传给dispatcher而非返回部分成功。waLog只为上游console参数构造器，不是原生产品能力。verify工具使用valid/errors和Artifact引用，不能宣称与上游所有字段完全一致。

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
| 上游输入 | `pnpm audit:upstream`通过，warnings为空；source-ledger进度检查通过；严格完整检查按预期失败（53Client+1Server）；staged内容的`pnpm audit:repo`凭据审计通过 |

首轮完整扩展回归3527过/1失败，323文件、3528测试，426秒。失败在SidePanelChat.test.tsx:370：新消息已显示，但目标按钮依赖的draftView仍未就绪，测试立即getByRole查找失败。原条件改为await findByRole等待目标按钮（名称、Tab 2描述及返回原会话的检查均未放宽），未改侧栏产品代码。原始失败和候选/基线单独62/62均保留；release补修及等待修订后，最终全量323文件3529项全部通过。

本地日志：`/tmp/wa-region-full-vitest.log`（首轮）、`/tmp/wa-region-full-vitest-final.log`（最终）、`/tmp/wa-region-final-targeted.log`、`/tmp/wa-region-final-typecheck.log`、`/tmp/wa-region-final-build.log`、`/tmp/wa-region-script-tests.log`、`/tmp/wa-region-upstream-audit.log`。这些日志是本机可复核产物，非永久分发文件。

实际Chromium为仓库已有channel，专属临时profile，加载本worktree的真实MV3构建，宿主页和provider为本地fixture；不代表真实Provider、用户Chrome登录态、Google账号或生产Server验收。浏览器协作资源 `wa-region-acceptance-isolated-runner`，与managed-main独立。

## 后续队列（完整53个Client区域，无遗漏）

各行仍为未完成。队列顺序以依赖和失败风险为先；具体测试只在实际执行并检查断言后记入已验证。

| 批次 | 区域 | 当前状态 | 固定上游行 | 下一步验收 |
| --- | --- | --- | --- | --- |
| A 工具返回与校验 | `magnet-search` | mapped | 30103–30226 | 本轮逐行审查；按下方具体缺口继续 |
| A 工具返回与校验 | `verification-tools` | unreviewed | 34316–34430 | 本轮逐行审查；按下方具体缺口继续 |
| A 工具返回与校验 | `result-timeout` | unreviewed | 34431–34630 | 本轮逐行审查；按下方具体缺口继续 |
| A 工具返回与校验 | `usage` | mapped | 50526–50644 | 本轮逐行审查；按下方具体缺口继续 |
| B 页面执行与观测 | `dom-snapshot` | mapped | 17676–17896 | 参数/权限/真实页面状态、失效文档、停止与恢复；需要时实测浏览器 |
| B 页面执行与观测 | `page-events` | unreviewed | 17897–19172 | 参数/权限/真实页面状态、失效文档、停止与恢复；需要时实测浏览器 |
| B 页面执行与观测 | `dom-edit-helpers` | unreviewed | 28044–28935 | 参数/权限/真实页面状态、失效文档、停止与恢复；需要时实测浏览器 |
| B 页面执行与观测 | `structured-ui` | unreviewed | 28936–30102 | 参数/权限/真实页面状态、失效文档、停止与恢复；需要时实测浏览器 |
| B 页面执行与观测 | `mouse-activity` | unreviewed | 43548–43709 | 参数/权限/真实页面状态、失效文档、停止与恢复；需要时实测浏览器 |
| B 页面执行与观测 | `network-dom-observer` | unreviewed | 27676–28043 | 参数/权限/真实页面状态、失效文档、停止与恢复；需要时实测浏览器 |
| C 运行与持久状态 | `metadata-bootstrap` | unreviewed | 1–263 | 完整符号映射；并发、取消、Worker重启、持久化失败与不重放写入 |
| C 运行与持久状态 | `constants-shared-state` | unreviewed | 264–866 | 完整符号映射；并发、取消、Worker重启、持久化失败与不重放写入 |
| C 运行与持久状态 | `multi-session-runtime` | unreviewed | 2397–4505 | 完整符号映射；并发、取消、Worker重启、持久化失败与不重放写入 |
| C 运行与持久状态 | `config-storage` | unreviewed | 4506–9695 | 完整符号映射；并发、取消、Worker重启、持久化失败与不重放写入 |
| C 运行与持久状态 | `long-running-state-tools` | unreviewed | 10976–17675 | 完整符号映射；并发、取消、Worker重启、持久化失败与不重放写入 |
| C 运行与持久状态 | `tool-execution-boundary` | unreviewed | 34631–37305 | 完整符号映射；并发、取消、Worker重启、持久化失败与不重放写入 |
| C 运行与持久状态 | `tool-registry` | unreviewed | 37816–38582 | 完整符号映射；并发、取消、Worker重启、持久化失败与不重放写入 |
| C 运行与持久状态 | `agent-subagents` | unreviewed | 47609–50525 | 完整符号映射；并发、取消、Worker重启、持久化失败与不重放写入 |
| C 运行与持久状态 | `auto-steering` | unreviewed | 50645–51267 | 完整符号映射；并发、取消、Worker重启、持久化失败与不重放写入 |
| C 运行与持久状态 | `reasoning-bank` | unreviewed | 51268–53642 | 完整符号映射；并发、取消、Worker重启、持久化失败与不重放写入 |
| C 运行与持久状态 | `lifecycle-hooks` | unreviewed | 70060–74826 | 完整符号映射；并发、取消、Worker重启、持久化失败与不重放写入 |
| C 运行与持久状态 | `startup` | mapped | 74827–75112 | 完整符号映射；并发、取消、Worker重启、持久化失败与不重放写入 |
| D 文件与图像 | `trajectory-recorder` | unreviewed | 867–2396 | 原件/引用/容量/损坏/截图坐标；失败与重启后恢复 |
| D 文件与图像 | `attachments` | unreviewed | 39634–40291 | 原件/引用/容量/损坏/截图坐标；失败与重启后恢复 |
| D 文件与图像 | `screenshot-engine` | unreviewed | 38583–39047 | 原件/引用/容量/损坏/截图坐标；失败与重启后恢复 |
| D 文件与图像 | `screenshot-recognition` | unreviewed | 39048–39633 | 原件/引用/容量/损坏/截图坐标；失败与重启后恢复 |
| D 文件与图像 | `iframe-renderer` | unreviewed | 40292–40626 | 原件/引用/容量/损坏/截图坐标；失败与重启后恢复 |
| E 网络与外部组件 | `drive-backup` | unreviewed | 9696–10975 | 传输/鉴权/重试/长流/终态；Google依既定边界仅逻辑，不触碰账号 |
| E 网络与外部组件 | `server-tools` | mapped | 37306–37815 | 传输/鉴权/重试/长流/终态；Google依既定边界仅逻辑，不触碰账号 |
| E 网络与外部组件 | `custom-tools` | mapped | 40627–40629 | 此块仅3行注释；核对实际fetch包装在network-layer的归属，避免把注释标完成当作功能验收 |
| E 网络与外部组件 | `network-layer` | unreviewed | 40630–41826 | 传输/鉴权/重试/长流/终态；Google依既定边界仅逻辑，不触碰账号 |
| E 网络与外部组件 | `llm-client` | unreviewed | 46417–47608 | 传输/鉴权/重试/长流/终态；Google依既定边界仅逻辑，不触碰账号 |
| E 网络与外部组件 | `builtin-tools` | unreviewed | 30257–34315 | 传输/鉴权/重试/长流/终态；Google依既定边界仅逻辑，不触碰账号 |
| F 阅读与选区 | `annotations` | mapped | 41827–42573 | 选区失效/DOM变化/SPA/输入焦点/持久化错误；适用视觉与恢复 |
| F 阅读与选区 | `conversation-anchors` | unreviewed | 42574–43443 | 选区失效/DOM变化/SPA/输入焦点/持久化错误；适用视觉与恢复 |
| F 阅读与选区 | `selection-context` | unreviewed | 19173–27675 | 选区失效/DOM变化/SPA/输入焦点/持久化错误；适用视觉与恢复 |
| F 阅读与选区 | `selection-toolbar` | mapped | 43444–43547 | 选区失效/DOM变化/SPA/输入焦点/持久化错误；适用视觉与恢复 |
| F 阅读与选区 | `annotation-toolbar` | unreviewed | 43710–43752 | 选区失效/DOM变化/SPA/输入焦点/持久化错误；适用视觉与恢复 |
| F 阅读与选区 | `translation` | unreviewed | 43753–45051 | 选区失效/DOM变化/SPA/输入焦点/持久化错误；适用视觉与恢复 |
| F 阅读与选区 | `inline-agent` | unreviewed | 45052–46416 | 选区失效/DOM变化/SPA/输入焦点/持久化错误；适用视觉与恢复 |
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

源码范围和测试入口见 [机器账本](../upstream-source-ledger.json)。严格完整性检查仍应失败，不能修改门禁定义或借此将53个Client区域标零。Server Logo未完成单独保留，不混入上述Client队列。
