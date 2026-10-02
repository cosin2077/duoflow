# Web Assist 当前上游对齐文档
> **当前上游工作树状态（2026-10-02）**：sibling `main` 与 `origin/main` 同为 `3523701819e66566dd88680d7770eba08bc9b835`，Server `0.22.0`；工作树有 4 个未提交路径（userscript 与 activity、inline-core、inline-ui 三份测试）。HEAD userscript 为 `0.73.1`；dirty userscript 已更新为 `0.73.2`，73,320 行，SHA-256 `faa69e02c1a85bba026abb19602b77eb965fe0e18ee4fcff91a7d9a34e043ebc`。这些是可变工作树观测，不是冻结 Git 基线。Source ledger 与 surface index 已通过双读为该 dirty 树重生成；账本覆盖 80,483 行、39 个文件、92 个区域，行覆盖率 100%，Client 有 20 个 `mapped`、34 个 `unreviewed` 区域，Server 有 36 个 `source-verified`、2 个 `native-upgrade-verified` 区域。`mapped` 不证明行为等价；Client 严格行为证据缺口为 54 个区域。视觉 Oracle 与 baseline audit 仍固定在 Client `0.71.0` / Server `0.21.0`；严格账本因 Client 未审区域不完整，旧 baseline audit 因版本差异失败。不要将旧 Oracle 套用于 `0.73.1`、`0.73.2` 或 `0.22.0`。
>
> Server `0.22.0` 的 GM HTTP 远控有 Tampermonkey `5.5.0` 隔离 profile 验收记录，覆盖请求、取消、刷新、跨源导航和开页 handoff；该报告基线为 Client `0.72.0`，不等于当前 `0.73.2` dirty Client 或 Chrome 扩展已验收。见 [`GM HTTP 实施验收`](../web-assist-server/docs/validation/server-gm-http.md) 与 [`远控协议设计`](../web-assist-server/docs/superpowers/specs/2026-10-02-server-realtime-design.md)。本项目已适配 Server endpoint/document 序号、一次性开页 handoff 和许可导航/恢复合同，并通过本机 Server 集成与隔离 Chromium 远控用例；仍未完成整个用户脚本逐项双运行时差分。

> **上一稳定审计快照（2026-10-02，Client `0.71.0` / Server `0.21.0`）**：Client `userscript/tampermonkey.web-assist.js` 为 73,158 行，SHA-256 `445f4b0328e4c0e524ebf7307aa815799bb7757a8df70af87d0dbd732af593d9`；Git HEAD `c940619a0179814a9be4bb0989dd098a3ac3983a`，当时 `main` 与 `origin/main` 一致且工作树干净。Client 工具合同 SHA-256 `3a3879c8d77e7c0f1fbbc4d5abc3ddac0a92afd0e50c57c55d73b6cfc6d4811d`；行为测试 69 个文件，清单 SHA-256 `e3065ee4de8275a226e5c1d0a08739a3cfad7f455ad7bd9ae6ce8b2dbd3c544b`。Server 为 `0.21.0`，38 个源码文件，快照 SHA-256 `d0c3b0420ff778d51bd7d1dfbec0ba043f6a8a72ef8d702375c7fa82e8c84ac3`；UI 参考 SHA-256 `7bf62b5d575fafc3e5c25bceae7b1d642277e728bc1176097d744d22363f58df`。扩展包及运行时版本同步为 `0.71.0`。当时 source ledger 覆盖 Client/Server 共 79,933 行、39 个文件、92 个区域，源码行分区覆盖率 100%；Client 有 26 个 `mapped`、3 个 `native-upgrade-verified`、27 个 `unreviewed` 区域，Server 有 36 个 `source-verified`、2 个 `native-upgrade-verified` 区域。`mapped` 仅说明源码路径和本地证据已登记；严格行为证据缺口为 53 个 Client 区域，逐项双运行时差分未完成。真实 Chrome OAuth/Drive、生产 Server、Worker 终止/唤醒、OOPIF/设备行为及上游 69 个行为测试文件的差分仍未验收。

> **历史快照（2026-09-28，Client `0.64.3` / Server `0.21.0`）**：Client `userscript/tampermonkey.web-assist.js` 为 64,423 行，SHA-256 `8c6e9faf021daf9c326da3c8a38df3f28d669b0a8a47622a117cbcd850fc8fca`；上游 HEAD 与 `origin/main` 均为 `f3f76e6f135773ed5abcff4b955296b31fd008b3`，sibling 工作树干净。工具合同 62 项，SHA-256 `4b5ce17e9d0fb439feb230090c3c8c032ca189e2e3f1a282d3c83e7c71fafb1e`；行为测试 62 个文件，清单 SHA-256 `26243141c7ecb8065242b10aa6a6fcd81db610c6e6152aca7223bcd78eae7a4c`。Server 为 `0.21.0`，38 个源码文件，快照 SHA-256 `d0c3b0420ff778d51bd7d1dfbec0ba043f6a8a72ef8d702375c7fa82e8c84ac3`。扩展版本、MV3 manifest、Oracle、surface index 与 upstream audit 已同步至 `0.64.3`。source ledger 覆盖 Client/Server 共 71,198 行、39 个文件、91 个区域；Client 为 12 `mapped`、1 `native-upgrade-verified`、40 `unreviewed`，Server 为 36 `source-verified`、2 `native-upgrade-verified`。严格账本仍有 52 个 Client 区域缺少完整行为级证据；源码映射和本地回归不证明逐项双运行时等价。真实 OAuth/Drive、生产 Server、Worker 终止/唤醒、OOPIF/设备行为及 62 项逐案双运行时差分仍未验收。
> **历史记录（2026-09-26，Client `0.63.7`）**：本轮让 `console_logs` 恢复脚本 `document_start` 时持续捕获：MAIN-world hook 使用可重试 ready/ack，后台按 Document 身份绑定，读取前 flush 页面与隔离世界队列，清空等待页面队列确认。CDP 补充运行时异常和可附加 child target 日志。定向 Vitest 105/105、扩展 Vitest 1409/1409、完整 CDP Chromium E2E 2/2、TypeScript、WXT production build 与改动文件 Biome 通过。OOPIF/worker、真实站点和完整双运行时差分未验收。
> **历史记录（2026-09-25，Client `0.63.7`）**：Client SHA-256 为 `906984a71bcfa01660d0a590c05e5977a4e888c20f070fefbc40894838df08e1`（63,860 行），62 个工具合同 SHA-256 为 `4b5ce17e9d0fb439feb230090c3c8c032ca189e2e3f1a282d3b83e7c71fafb1e`，62 个行为测试清单 SHA-256 为 `769181eae1619e4d15bee79309f23d33acef1963fe987a152db3d7c00ba1796f`；Server 为 `0.21.0`，38 个源码文件的摘要未变。扩展版本、upstream audit、surface index 和 source ledger 已同步到 `0.63.7`。本轮对齐 V3 精确选区复用、多目标选择、同色无 revision 写入、注释编辑并发 revision 检查、草稿关闭确认和保存期交互锁；新增 Chromium E2E 验证 Inline 未发送草稿在整页刷新后从持久锚点恢复。该次 source ledger 有 42 个 Client `unreviewed`；本段数字以当时为准。真实 OAuth/Drive、生产 Server、目标浏览器 OOPIF/设备行为和逐案双运行时差分仍未验收。
> **本轮续接**：完成对 Client Apps Runtime 3,933 行源码区的审阅与路径映射，修正了 Drive 请求重定向、限流错误映射、只读短暂失败退避和无 `Content-Length` 下载超限检查；上游 Apps 相关行为测试共 26 项（Drive 22 项、Tool Runtime 4 项），不是 25 个 operation 或 fixture。修复 `console_logs` 整页导航后的旧文档日志残留并补齐 `clear:true` 回执；本轮进一步加入 MAIN-world 持续捕获、read/clear 屏障和对应 Chromium E2E。Runtime 注册竞态修复及 Chromium `document_start` 首次导航/刷新通过记录见 [`qa.md`](../qa.md)。完整 100% 对齐仍未验收。

本轮上游新增行为：阅读辅助与翻译在模型请求前创建 pending 标记，卡片关闭不取消请求，成功/失败回写同一记录；高亮、批注、Inline 对话、朗读共享选区操作标记；锚点卡片随滚动、缩放和 visualViewport 变化重新定位；通知错误从对象结构提取可读消息。扩展对应实现位于 `PageAgentApp`、`selection-operation-marker.ts`、`TranslationCard` 和 `ResearchAnchorRenderer`。

`0.64.8` 至 `0.71.0` 对齐增量及本地验收记录见 [`upgrade.md`](../upgrade.md) 和 [`qa.md`](../qa.md)。

> **历史审计快照（Client `0.62.2`）**：稳定 Client SHA-256 `45327ebb48a3eb9e34575887cd2ba28f7c6770dc53bf9196abbfe660c3b71423`、61,712 行。当前版本和验收边界以本文开头 `0.71.0` 工作树快照为准。

> 审阅日期：2026-10-02。唯一上游是 `../web-assist-server`；`../wuji-bot` 仅作历史资料。下方“上一稳定基线”表保留 Client `0.71.0` / Server `0.21.0` 的历史审计；当前 ledger/index 内容指向本文开头的 dirty Client `0.73.2` / Server `0.22.0` 快照，而视觉 Oracle 与 baseline audit 尚未升级。上游再次变化后需重生成快照并复核相应区块。

## 1. 上一稳定基线

| 项目 | 当前快照 |
| --- | --- |
| Client 上游 | `0.71.0`；HEAD `c940619a0179814a9be4bb0989dd098a3ac3983a`；`main` 与 `origin/main` 一致，工作树干净；SHA-256 `445f4b0328e4c0e524ebf7307aa815799bb7757a8df70af87d0dbd732af593d9`；73,158 行 |
| Client 工具合同 | 合同 SHA-256 `3a3879c8d77e7c0f1fbbc4d5abc3ddac0a92afd0e50c57c55d73b6cfc6d4811d`；共享资料工具为 `global_store`、`memo`，页面文件工具为 `file_system` |
| Client 行为测试 | 69 个匹配文件；清单 SHA-256 `e3065ee4de8275a226e5c1d0a08739a3cfad7f455ad7bd9ae6ce8b2dbd3c544b` |
| Server | `0.21.0`；`src/**/*.ts` 38 个文件；结构快照 SHA-256 `d0c3b0420ff778d51bd7d1dfbec0ba043f6a8a72ef8d702375c7fa82e8c84ac3` |
| UI 参考 | `userscript/assets/tampermonkey.web-assist-ui.png`；SHA-256 `7bf62b5d575fafc3e5c25bceae7b1d642277e728bc1176097d744d22363f58df` |
| 扩展版本 | `apps/extension/package.json`、`src/version.ts` 已同步为 `0.71.0`；版本同步不等于行为 100% 等价 |

审计入口：[`scripts/audit-upstream-alignment.mjs`](../scripts/audit-upstream-alignment.mjs)。Server parity AST 审计针对当前 Server `0.22.0` 通过：36 个上游模块源码转译 AST 一致，另有 2 个记录在案的本地安全/版本路径升级；仓库本地 source-ledger progress audit 通过 100% 行覆盖与证据路径检查，但 54 个 Client 区域（20 `mapped`、34 `unreviewed`）仍未达到严格行为证据标准。视觉 Oracle 和完整 baseline audit 仍停在稳定 `0.71.0`/`0.21.0`；源码行映射与静态 AST 一致不等于行为、生产配置或跨进程互操作已经验收。

2026-10-01 续审完成 `multi-session-runtime` 路径映射并修复运行时重试重复入队：同一计划触发时间的 admission 与 RuntimeTask 回执在 IndexedDB 同一事务中提交；周期任务的后续触发仍会排入新指令。Runtime Event Bus 的重复 correlation 不再二次通知订阅者。`metadata-bootstrap` 经 Chromium 用例验证后登记为 `native-upgrade-verified`：原生扩展不注销站点 Service Worker，也不注入宽松 Trusted Types 默认策略即可挂载页面 UI。`usage` 已映射到 provider token 归一化、会话用量持久化、显示设置及 ChatShell 总览。2026-10-02 续审登记网络/DOM 观察器、DOM 修改辅助区、页面操作事件区和结构化页面 UI：实现路径及本地回归已绑定，敏感请求头始终脱敏，HTML/CSS 修改和 UI 树采用白名单与 owner-scoped 撤销；操作指针与 click 路径覆盖本地浏览器可信输入和拒绝覆盖目标。具体行为差异及未完成的双运行时验证已记录在 source ledger。账本状态仍只描述有证据的源码映射或原生增强；其他功能不因此视为等价。

2026-10-02 继续对齐 Server `0.22.0` 远控协议：Extension Remote Client 现在提交 `/navigate` 的精确 HTTP(S) URL 许可、把许可目标和到期时间持久化，再在新文档完成 Tab/document 校验并调用 `/resume`；仅 Server 接受后才恢复工具调用。`go_back` 目标未知，扩展先持久化两分钟历史返回意图，页面返回并登记后才将实际目标交给 Server 建立精确许可，再调用 `/resume`；过期、文档/目标不匹配或 Server 拒绝时结束远控 Run，不继续脱离 Server 执行。此协议增量有定向测试和全量 Extension 本地回归，但 source ledger 仍冻结在 `0.71.0`/`0.21.0`，不表示对上游整份 WIP 完成双运行时差分。

此前 `0.69.0` 已完成的能力包括 Provider 稳定会话 ID、阅读辅助结构化结果、Annotation V3 分组顺序重试、工具撤权边界、执行轨迹记录与 ZIP 导出、FileSystem 历史版本、Agent 并发只读调用和上下文超限校准等；本轮均保留并以当前代码和测试为准。`0.70.2` 至 `0.70.4` 增量补齐轨迹敏感信息扫描失败时 fail-closed、全局 JSON 写入租约和幂等边界、停止阈值触发后已派发批次余项收尾、引用匹配空白规范化，以及新版轨迹设置区。`0.70.5` 将“显示高级”纳入 userscript 全局默认、跨 Tab 同步及归档合同；扩展现已在设置、Server/Archive 扁平投影和 Extension Portable Archive 中保存、恢复并跨标签同步该偏好，且保存失败会回滚。扩展新增会话菜单到 Options 的会话筛选深链：打开后直接展示对应轨迹管理器；该管理器使用原生 IndexedDB、模态焦点约束、响应式滚动和可取消 ZIP 导出。Annotation V3 分组详情卡与顺序批量重试已有实现和隔离 Chromium 回归，并非当前缺失项。其他 Chromium 原生下载恢复已由隔离 profile 验证；真实 Google OAuth/Drive、生产 Server、日常浏览器 OOPIF/设备行为和逐项双运行时差分仍待验收。

`0.71.0` 上游将 `global_store` 与 `memo` 从 `file_system` 的全局 JSON 分支拆成语义独立的共享资料工具。扩展已迁入 IndexedDB 共享资料存储，保留 `global`/`site:<origin>`/`task:<id>` 空间、修订冲突与审批边界，资料管理器合并数据和备忘录的搜索、预览、下载及按 revision 删除；一次性迁移只导入已知旧全局 JSON 树和归档 memo 行，原始旧行保留用于回退。Portable Archive 和会话任务关联已更新，旧会话任务字段归一为新共享任务字段。该升级以扩展原生 IndexedDB 替代 userscript GM 存储；本地模拟 GM/跨会话测试不等于真实 Chrome 多标签、真实 Server/Drive 或逐项双运行时验收。

页面工具桥在 2026-09-29 已扩展为可信审批后的 privileged 与持久工具闭环，详细作用域见 `1.2.1`；此前“page-only/fail-closed”描述均为历史状态。

上游初始化中的 Service Worker 注销/reload 和 Trusted Types 默认策略补丁已用 MV3 原生 document-start 注入替代。Chromium fixture 验证受控页面刷新后扩展继续运行且保留站点 Service Worker，也验证严格 Trusted Types 页面保持策略不变并正常挂载；Chrome `file://` 页面仍需用户在扩展设置中单独允许访问。

#### 0.63.4 Composer/页面布局与搜索差异修复

主 Composer 和 Inline Composer 共用 `resizeComposerTextarea`，使用 computed style 计算四行上限，计入上下 padding 与边框；主输入在布局和容器尺寸变化时重测，Inline 输入在可见后及宽度变化时重测。Inline Composer 将附件、深度研究开关和发送按钮放在同一操作行，窄屏改为输入区在上、操作行在下；具体 UI 差分仍以真实 Chromium 结果为准。

Page Agent 在手机软键盘覆盖时监听 `visualViewport` 并抬升/收窄面板；u3c3 解析标题、大小和日期固定列，wuji 详情页错误单独附到失败候选。扩展组件回归和本地 fixture 已覆盖这三条路径，真实手机软键盘及实时索引响应仍待实机/在线差分。

扩展 `PageAnnotationRenderer` 现按 group 展示详情卡，支持同组翻译/解释失败项逐条重试、范围重新定位及卡片清理；同页列表的分页顺序也与上游 Annotation V3 一致。Vitest 与隔离 Chromium 覆盖了分组重试、单项失败后继续和持久化结果；真实站点滚动几何、宿主页面 CSS 和完整视觉差分仍待验收。

Server `0.21.0` 的 Archive v5/FileSystem transfer、Drive Auth URL query 拒绝和新源码清单已纳入基线。上游工作树未被本项目修改。

#### 0.63.5 `open_tab` 终态自动关闭

上游移除 `close_on_done`，并在成功、失败或取消终态统一关闭后台任务标签页。扩展公开工具和后台 dispatch schema 同步移除此参数；新任务固定写入自动关闭策略，旧 IndexedDB envelope 仍保留该字段供读取，但终态交付忽略历史 `false` 值。用户主动关闭标签页仍记录为 `closed`，不与扩展主动关闭混淆。

### 本轮 Server 交付合同修复（2026-09-23）

- `apps/server/src` 与 sibling `../web-assist-server/src` 当前 0.21.0 源码逐文件对照一致；本项目只保留 monorepo 包路径和格式化差异，不再存在旧 0.7.0 HTTP toy runtime。
- 部署脚本现在要求独立 `WA_DEPLOY_AUTH_FILE`（或兼容的 `WA_AUTH_FILE`），以 `root:root:600` 安装到 `/etc/web-assist/wa_auth_users.env`，与 systemd `LoadCredential` 合同一致；缺失或空文件会在 SSH 前 fail-closed。
- `WA_SERVER_SUBDIR` 会同时作用于构建、readiness 配置解析和生成的 systemd `WorkingDirectory`/`ExecStart`；systemd 单元使用远端实际 `node` 路径，避免自定义 Node 安装位置导致构建成功但服务启动失败。
- 无鉴权模式只允许 `localhost`、`127.0.0.1` 或 `::1`；远程监听必须提供 Bearer/Basic 鉴权。
- FileSystem/Archive 互操作测试改用仓库内冻结夹具 `apps/server/test/fixtures/userscript-file-system.js`，Server 包脱离 sibling 仓库仍可复现测试。

### 2026-09-20 Client 0.57.5 完全访问策略、设置持久化与基线复核

- `fullAccessEnabled` 只在冻结的主 Agent 用户运行中生效：`mode !== read_only`、`surface === "agent"` 且 `source === "user"` 必须同时成立。缺少来源、runtime、server-remote、system、subagent、translation 和 page-ui 均不会继承完全访问权限。
- 完全访问只跳过普通工具的高风险审批；`manage_agent_config set`、页面自动化写入和生命周期 Hook 写入仍强制用户审批。Chrome 原生权限、Enhanced Control、Server/VPS 和 OAuth/Drive 授权仍独立检查。
- Run source 由 `user`、`server-remote`、`runtime`、`system` 显式标记；runtime/remote continuation 不再通过默认来源获得用户权限。配置导出/恢复和 `manage_agent_config` 白名单包含 `fullAccessEnabled`，但不导出任何凭据。
- `showAdvancedSettings` 已加入 Contracts、SettingsStore、SettingsView 和 Archive v4 的全局 Agent 行为设置，默认关闭、即时保存、跨 Tab 同步，且不会因其他设置保存而回退；原生扩展的 LLM 请求通道固定为后台 fetch 并明确禁用 GM 兼容选择。
- 本轮定向策略、搜索、配置和 server-config 测试为 31/31；`wxt prepare`、TypeScript、WXT build、Biome、surface index check、upstream audit、source ledger progress audit 和 `git diff --check` 均通过。
- 2026-09-20 时点的历史 source ledger 覆盖 Client 53,935 行和 Server 41 个 TypeScript 文件，总计 61,369 行、94 个区域、100% 行覆盖；当时有 77 个 `unreviewed` 区域。当前数量见本文顶部最新快照。

### 2026-09-18 Provider 设置视觉收敛

本轮补齐了设置页 Provider surface 的剩余几何差异：空的连接测试状态不再生成布局高度；API Key 的显示按钮与站点覆盖按钮分别占据上游对应位置；站点覆盖按钮使用与上游一致的 32px MapPin 控件；Provider 字段标签采用上游的顶部基线。定向 Settings Vitest 通过 50/50，扩展构建与 TypeScript、Biome 检查通过。

当前 Settings shared-structure Visual Oracle 已按上游当前源码默认折叠高级设置的状态通过；先前关于 `capabilities` surface 默认状态不一致的记录已被本地旧基线/测试前置状态影响，不再是当前差异。真实浏览器安装和未覆盖 UI 状态仍需持续验收。

### 2026-09-19 Agent Provider 预输出可靠性

扩展 `packages/agent-core/src/agent/run-agent.ts` 新增可配置模型重试策略。对带有明确 `retryable` 语义的 Provider 错误，或尚未产生模型增量的首输出/流空闲超时，运行时会在预算内退避重试；重试等待绑定外层 `AbortSignal`，停止任务会立即取消等待。只要一次尝试已经产生正文、思考或工具调用，就不再透明重放，避免重复内容和工具副作用。主 Agent 工作流使用最多 6 次额外尝试、10 分钟预算，并把尝试次数、等待时间和脱敏错误摘要投影到 `retrying` 状态。

本地 agent-core 测试覆盖临时 Provider 错误重试、部分输出禁止重试和首输出超时中止后重试；这些测试不替代真实网络、Provider 语义和双运行时逐案差分。

### 2026-09-19 Shadow UI 焦点闭环

设置页和页面设置弹窗在 open Shadow Root 中统一使用 `deepActiveElement()`。跨 Tab 设置广播不会覆盖仍在编辑的字段，页面设置关闭时能恢复真实触发按钮焦点；普通失焦保存仍按原有站点范围合同提交。新增 Shadow Root 脏编辑器回归，扩展最终全量本地套件为 155 个文件、1275/1275 用例通过。

## 1.1 0.62.2 本轮新增审阅结论

- 上游 Client 由 0.62.1 漂移到 0.62.2；变化仅为 `pc-toast` 去掉按 `success/error/warn` 设置彩色左边框，版本元数据和运行时 `SCRIPT_VERSION` 同步为 0.62.2。
- 扩展 Page Toast 已移除类型左边框颜色，保留图标颜色、可访问性语义、持续时间、暂停和操作按钮；新增版本与样式同步后，真实 Chromium 视觉 Oracle 关键表面保持通过。
- 上游 sibling 的设置测试仍固定断言 0.62.1，属于上游 dirty 工作树的测试滞后；本项目不修改 sibling 测试，已在 QA 中单独记录。

## 1.2 0.62.0 页面桥历史审阅结论

- 上游 `webAssistBridge.registerTools` 已在扩展页面桥接提供，函数实现会在目标页面 realm 编译，页面自有的 `webAssistAgent`/`webAssistBridge` 全局被占用时 fail-closed。
- 页面桥接不伪装支持上游的特权运行域和持久化注册：`runtime:"privileged"`、`persist:true` 明确拒绝，并引导使用扩展设置中的受审批自定义工具。持久化请求会在编译或注册任何条目前整体拒绝，避免错误结果伴随临时工具副作用。`runtime.fetch.gm`/`runtime.gmFetch` 只使用目标页面 `fetch`，并受 `connectOrigins` 与页面 CORS 限制。
- 以上是 `0.62.0` 时点的历史状态。2026-09-29 已完成扩展可信 UI 审批后的特权工具和字符串实现持久化；当前合同见下方 `1.2.1` 与功能矩阵。

## 1.2.1 页面工具桥撤权生命周期

- `webAssistBridge.registerTools()` 在扩展可信 UI 批准后支持 `page`/`privileged`、函数/字符串实现、替换和持久化。授权摘要覆盖精确 Origin、完整实现、context、参数、connectOrigins 与 capability manifest；代码或权限变化会重新请求审批。
- 页面函数闭包和非持久 page 工具只保留在当前 Document；privileged 工具必须使用字符串实现，非持久授权写入 `chrome.storage.session` 并绑定扩展 Document ID。`persist:true` 只保存字符串实现，按 Origin 存入 `chrome.storage.local`，由当前 Origin 的 Agent runtime 装配。
- 每次审批前后都会复核 Chrome sender Document ID、扩展 Document registry 身份、Origin、页面扩展开关和授权 revision。撤权会中止待审批、清除持久与会话授权；文档/Tab 生命周期会清理会话工具。桥关闭期间拒绝登记，后续重新启用不会恢复撤权期间提交的代码。
- 定向页面桥、授权路由、存储及运行时装配回归覆盖变更重授权、名称替换、撤权竞态、Document 清理和当前 Origin/Document 选择。真实 Chrome USER_SCRIPT 生命周期和双运行时逐案差分仍待外部验收。

## 1.3 0.62.1 Apps OAuth 取消流程

- Server broker 的 `start`、`poll` 和等待退避均接收 `AbortSignal`；扩展只保留一个活动授权，重复授权会返回 `authorization_in_progress`。
- 设置页的取消按钮只在真正的授权流程中出现，保存 OAuth profile、默认连接和其他忙碌操作不会误显示取消入口。
- 取消会中止轮询、删除 session 中的 pending attempt 并关闭扩展打开的授权标签页；连接 Promise 返回 `authorization_cancelled`，再次取消返回 `false`。
- broker 返回 completed 后进入 `finalizing` 阶段；身份查询和连接写入已经开始时，取消返回 `false`，UI 恢复可操作状态并提示“已进入提交阶段”，避免误报取消成功或留下半写入连接。
- `abortableDelay` 在监听器注册后再次检查信号，覆盖检查与注册之间的 abort 竞态。
- 本地证据位于 [`connections.test.ts`](../apps/extension/src/features/apps/connections.test.ts) 和 [`AppsView.test.tsx`](../apps/extension/src/features/settings/AppsView.test.tsx)，当前 Apps 定向测试为 17/17；真实 Google OAuth、标签页生命周期和 Server 跨进程互操作仍需外部 fixture/账号验收。

## 2. 完成标准

“全面对齐”同时要求工具名称和完整 JSON Schema、默认值、权限、surface、确认门禁、成功输出、错误码、取消、超时、持久化、恢复、跨标签页竞争、UI/键盘/几何行为和 Server 协议一致。静态 AST 集合、一次本地 fixture 通过或相同工具名都不能单独证明 100%。

状态采用四类：

- **已实施并有本地证据**：代码、定向测试或审计已通过。
- **已实施待真实差分**：本地闭环存在，但尚未用真实 Chromium、真实 OAuth/Drive、真实 Server 或双运行时 Oracle 证明等价。
- **平台增强**：利用 Chrome API 提供更强能力，记录在 [`upgrade.md`](../upgrade.md)，不替代上游兼容性证据。
- **源码已核实**：上游 Server 模块经相同 TypeScript 编译配置后生成相同 JavaScript AST；这不代表生产实例、网络互操作和外部服务已验收。
- **未完成**：源码或协议仍有明确缺口。

## 3. Client 功能对齐矩阵

| 功能域 | 上游 0.71.0 行为 | 扩展当前实现 | 状态 |
| --- | --- | --- | --- |
| 页面读取 | `page_snapshot`、`get_element_text`、PageContent 分段读取、`resolve_text`、`get_page_html` | `features/page-control`、`content/page-content`、资源引用授权 | 已实施待真实差分 |
| 页面输入 | click/input/key/select/hover/check/drag/upload/scroll/wait/wait_for | DOM executor；CDP trusted input；目标 revision 和敏感字段门禁 | 已实施待真实差分 |
| 页面编辑 | add/remove/style/CSS/UI/run_js | PageModificationRegistry、Enhanced Control 与权限开关 | 已实施待真实差分；任意 JS 仍受明确权限控制 |
| 标注与研究 | `manage_annotations` V3、批量 preview/apply/verify/reconcile/undo、分组交互卡片、批量重试、阅读和翻译入口 | Annotation V3 service/repository、分组详情卡、失败项逐条重试、范围重定位；研究锚点卡独立支持重试 | 已实施并有本地回归；复杂锚点和真实视觉待差分 |
| 模型处理 | `llm_process`、`read_result`、预算、幂等、取消、fileRef/range、output | ModelProcessingService、分页结果、资源引用和严格 schema；`output` 可写入当前会话 FileSystem | 已实施待真实模型/长时取消差分 |
| Agent 运行时 | 非空自由文本摘要有效；连续 `web_search`、`web_extract`、`fetch_url`、`spawn_sub_agent` 最多并发 3 项，其他工具串行且结果按调用顺序回填 | Agent Core 有界批次派发与顺序提交；预检拒绝时串行回退；Run 持久活动工具 ID，Worker 恢复只重放合同匹配的 safe 调用；Portable Backup v6 保存子 Agent 运行记录 | 本地回归通过；真实 Worker 生命周期和逐案双运行时差分待验收 |
| FileSystem | `file_system` 的 info/list/stat/read/search/write/delete/clear、版本/分块/cursor/hash、workspace scope | IndexedDB FileSystemService；会话绑定 workspace、`allowedFileRefs` 子代理只读、二进制读取、Archive v5 导出/恢复和配额 | 已实施待真实 Server/Drive 互操作；旧 Agent Storage 仅兼容读取 |
| 消息附件 | 主/Inline Composer 共享图片、文件及 >4,000 字符粘贴附件流程；最多 20 项、单文件 30 MiB | 草稿只保存 Artifact ID，二进制存入 IndexedDB；图片首轮输入、历史缩略图，文本预览按预算注入，其他文件只提供元数据；剪贴板文件和长文本共用持久化路径 | 本地回归通过；扩展保留 50 MiB 草稿总量保护，真实浏览器剪贴板与逐案双运行时差分待验收 |
| Apps Runtime | connector/operation descriptor、prepare/execute/reconcile、公开连接投影、journal、uncertain result、13 个 Drive operation；22 个 Drive 与 4 个 Tool Runtime 专项用例 | `features/apps` registry/connector/tool-adapter/journal；background-owned Drive transport 和 Chrome downloads | 本地合同/回归已补齐待双运行时逐案差分；真实 OAuth/Drive 未验收 |
| 备份与恢复 | archive v1/v2/v3/v4/v5、FileSystem catalog/正文分块、哈希、自动备份、恢复锁和 provider 错误分类 | `features/backup`、Drive/Server archive service、Archive v5 FileSystem catalog/正文分块、v1-v4 兼容读取；Drive 列表携带不可变 `sourceId`，恢复按选中的 file ID 读取并校验 manifest ID | 已实施待双运行时、真实 Server/Drive 和跨 provider 恢复 |
| 搜索与网络 | web_search、web_extract、fetch_url、search_magnet、多 key/SSRF 限制；0.55.1 延续流式 HTTP 错误正文受控 JSON 提取 | research/search/server fetch；u3c3 固定列解析、推荐过滤、wuji 单候选详情错误隔离；受限 headers 和超时；Provider 错误提取并脱敏截断 | 已修复本地差异并有回归；真实索引 fixture/错误语义仍待差分 |
| 浏览器控制 | tabs/open/update/group/close、下载、截图、cookie、通知、剪贴板、console/network log、语义鼠标活动采样；`open_tab` 终态自动关闭 | Chrome tabs/downloads/capture/cookies 与 content observer；`open_tab` 不公开关闭开关、所有终态统一关闭并保持手动关闭状态可辨；鼠标轨迹使用 10,000 条有界样本、敏感值排除及扩展 Shadow UI 排除 | 全量本地 E2E 和单测通过；完整逐案双运行时轨迹差分待验证 |
| 共享资料/记忆/技能/状态 | `global_store`、`memo`、memorize、manage_memory、save/manage_skills、var store、agent status、compact | IndexedDB shared store/repositories、统一资料管理器、custom tools、state tools | 共享资料迁移、并发修订、归档和任务接力已有定向回归；真实 Chrome 多标签及完整行为差分待验收 |
| Shell/UI | 主 Agent、Inline Agent、设置、内部弹窗、toast、标注和锚点；页面操作指针可配置、启动可见、按 Tab 恢复位置、目标矩形高亮且默认保留最后落点 | content shell 已使用 Shadow DOM；Light DOM 保留页面高亮/锚点；操作工具统一通过 `operation-pointer.ts` 渲染可关闭、不可命中的指针和扩展所有权高亮矩形，位置写入 sessionStorage 并在启动/重新开启时恢复，通过 `settings.public` 与跨 Tab 消息同步 | 已实施待完整视觉 Oracle/真实 Chromium |
| 页面工具桥 | `webAssistBridge.registerTools` 支持页面函数/字符串实现、context、replace、page/privileged 运行域、connectOrigins、persist；按 origin 和 capability hash 审批，代码/权限变化后重新确认 | MAIN-world 兼容桥和 `webAssistAgent` 共用精确 Origin/代码/权限摘要审批；page 函数按 Document 存活，privileged 字符串实现经扩展 USER_SCRIPT executor；持久字符串工具按 Origin 保存；撤权、导航、关闭 Tab 清理会话授权 | 本地回归已覆盖授权和生命周期；真实 Chrome USER_SCRIPT 与上游逐案差分待验收 |
| Agent 配置 | `manage_agent_config` 支持 site/global 的非敏感配置读取和审批写入；拒绝凭据、源码和权限自提升，子 Agent 只读 | `agent-config-tools.ts` 注册到原生 Agent surface；Provider、Agent、capability、站点提示词和默认 Agent Home provider 使用 SettingsStore 原子写入；set 强制 approval，get 不暴露凭据 | 已实施并有本地回归；待双运行时逐案差分 |
| 页面生命周期自动化 | `manage_page_automations`：规则持久化、document_start/dom_ready/异步元素/SPA/BFCache、remove/hide、revision/confirmation | manager、PageCommand、content 生命周期和 background storage RPC；storage.onChanged reload、revision merge、deletedIds tombstone、Archive v4 往返和 webNavigation SPA bridge | 本地闭环；待真实 Chromium 生命周期差分 |
| 持久化生命周期 Hook | `manage_lifecycle_hooks`：确认后保存任意函数表达式；global/精确 origin；document_start/dom_ready/elements_available/spa_navigation/pageshow；test 只编译和风险分析；run_now/写操作确认；debounce、timeout、每文档运行上限、revision、BFCache 中止；结构化观测事件、非法 lifecycle URL fail-closed、SPA 导航中止旧执行 | `lifecycle-hooks-schema.ts`、`lifecycle-hooks.ts`、PageCommand、content runtime、`chrome.storage.local` RPC；生产执行通过后台 `chrome.userScripts.execute({world:"MAIN"})`；Archive v4 保存/恢复 Hook、storage.onChanged reload、revision merge、deletedIds tombstone、webNavigation SPA bridge；权限撤销向已启动页面发送中止通知；隔离运行时桥提供 Hook 私有存储/通知/受限 GM 请求、经 document-bound Port 推送 storage.watch 变更并在断连时轮询恢复、按 Agent 会话持久化 runtime.state、逐 Hook 工具 allowlist 和逐次审批、可跨 broker 重启恢复的 IndexedDB FileSystem 分块暂存、Cookie/标签/下载/文本剪贴板适配、随包 `html2canvasPro` 资源 | 本地测试覆盖状态隔离、过期/淘汰、备份、随包资源加载、快速连续变更逐条推送与撤销清理；真实 Chrome worker 生命周期和逐案双运行时差分仍待验收 |

当前上游 `0.71.0` 将 `global_store`、`memo` 作为独立工具公开；页面文件工具为 `file_system`，旧 `agent_storage` 已撤下。上游公开工具中 `annotate`、`manage_reading_aids` 也已撤下，扩展不能用旧别名伪装对齐；对应能力进入 Annotation V3 和研究入口。`manage_page_automations` 已加入扩展 Agent surface，`manage_lifecycle_hooks` 仅在 Enhanced Control 开启时加入 Agent surface，二者都不暴露给 page-ui。扩展仍保留必要的旧归档读取转换，不再注册旧文件工具或全局 JSON 管理器。`webAssistAgent.unregisterRuntimePlugin()` 在桥未建立连接或已关闭时立即拒绝，不再发出无效 RPC 后等待超时。

### 0.69.0 执行轨迹

上游 `0.69.0` 新增显式启用的轨迹采集、站点/全局范围、留存与容量限制、运行/模型/工具/压缩事件、轨迹管理和 ZIP 导出。扩展在 background 记录主/子运行及工具和 Provider 事件，以 IndexedDB 持久化并脱敏；设置页可管理和导出，会话菜单支持运行中途开始记录及当前会话多轨迹 ZIP。录制器和 ZIP 单测通过；隔离 Chromium 已验证 Blob ZIP 下载在 Service Worker 重启后完成并读回内容。目标 Chrome 日常配置和上游完整轨迹用例的双运行时差分仍未验收。

## 4. 页面自动化的实施合同

上游规则是声明式的，禁止保存任意 JavaScript。扩展规则结构为：

```text
schemaVersion=1
id/name
scope.origins[]       精确 http/https origin
scope.paths[]         pathname glob
triggers[]            document_start | dom_ready | elements_available |
                      spa_navigation | pageshow
match.selectors[]     CSS selector
action.type            remove | hide
options.maxMatches    1..500
options.debounceMs    50..2000
options.oncePerDocument
enabled/revision/createdAt/updatedAt
```

已实现的安全和一致性行为：

- Agent tool、PageCommand 和后台 RPC 共享 `page-automation-schema.ts`；`scope`、`match`、`action`、`options` 均为严格嵌套对象，公开 JSON Schema 声明了枚举、边界和默认值，运行时再执行 selector 解析与 origin 规范化。

- origin 不接受通配符、用户名、密码、query 或 hash；selector 在保存前解析并限制数量、长度和 UTF-8 大小。
- create/update/delete/enable/disable 必须 `confirmed:true`；缺确认时返回 `confirmation_required` 和作用域、触发器、selector、动作摘要。
- update/delete/enable/disable 支持 `expectedRevision`，冲突返回 `revision_conflict`；规则 ID 在同一作用域内不能重复。
- `test` 对未保存规则 dry-run，不写存储、不改 DOM；`create` 保存后立即返回 `initialExecution` 并运行一次。
- `elements_available` 使用 MutationObserver + debounce，只处理新增根节点；`oncePerDocument` 防止重复动作；`pageshow/pagehide` 处理 BFCache；pushState/replaceState/popstate/hashchange 产生 SPA 事件。
- remove/hide 永远跳过 `document/head/body` 和 Web Assist 自有节点；hide 使用扩展自有 class、`hidden` 属性和带 `!important` 的自有 style，不覆盖目标 inline style，也不依赖宿主 ID。
- 顶层 content document 才启动管理器；iframe 只保留普通页面 executor，避免重复规则执行。background 只接受顶层 frame 的 `page.automation.load/save`，数据保存在 `chrome.storage.local`，不向网页脚本暴露扩展 API。

本地证据：[`page-automation.ts`](../apps/extension/src/features/agent/page-automation.ts)、[`page-automation-schema.ts`](../apps/extension/src/features/agent/page-automation-schema.ts)、[`page-automation.test.ts`](../apps/extension/src/features/agent/page-automation.test.ts)，10 个用例覆盖 remove、hide、有界 TreeWalker 扫描、每 selector dry-run 预览、异步节点、revision、dry-run、once-per-document、保护节点、宿主时间字段、未来时间戳恢复、pathname 校验和按规则隔离 debounce 队列；content runtime 会在存储加载期间记录 `DOMContentLoaded`，并在规则 ready 后重放 `dom_ready`。Apps OAuth broker 的 start/poll/identity 提交回归位于 `features/apps/connections.test.ts`。

页面自动化还对齐了上游最新硬化规则：创建/更新的 `createdAt`、`updatedAt` 由宿主写入，更新保留原创建时间；pathname glob 拒绝控制字符；`document_start` 不能作为唯一 DOM 动作触发器；每条规则拥有独立的 `pendingRoots` 和 debounce timer；规则身份包含 `id + origins + paths`，更新、禁用和删除期间只清理目标规则队列并阻断旧规则执行。Archive v4 现在同时保存/恢复规则和生命周期 Hook；站点字段也严格拒绝上游已撤下的 `inlineConversations`，v1/v2 仍保留读取兼容。

Drive 归档精确对象语义：`DriveClient.downloadFileId()` 绕过重名路径重新列举，支持响应字节上限和 fileId 长度校验；`createDriveArchiveAdapter()` 使用与 userscript 相同的 `wa-archive-*` 文件名和 `{data}` 分块 envelope，同时兼容旧 `web-assist-archive-*` 原始文本分块，在列表阶段验证文件名与正文 snapshot ID 并附加内存态 `sourceId`；设置页以 `sourceId` 作为重复逻辑 ID 的选择键，恢复 RPC 同时传递逻辑 snapshot ID 和 Drive file ID，服务端再次校验两者一致。该元数据不写入 archive manifest。

## 4.1 持久化生命周期 Hook 实施合同

Hook 与页面自动化规则使用同一组生命周期事实源，但权限和数据模型完全分离。Hook 是用户确认后持久化的 JavaScript 函数表达式，扩展把它标记为 `risk=critical`、`executor=user-script`、`permissions=["userScripts"]`，不将其当作安全沙箱。

```text
schemaVersion=1
id/name
scope: "global" 或 { type: "origin", origin: "https://example.com" }
triggers: document_start | dom_ready | elements_available |
          spa_navigation | pageshow
source: 1..64 KiB 的函数表达式
options.debounceMs: 50..5000，默认 200
options.timeoutMs: 100..120000，默认 10000
options.maxRunsPerDocument: 1..1000，默认 100
enabled/revision/createdAt/updatedAt
```

已实施的行为：

- `test` 只规范化、编译和返回关键词风险提示，不调用函数体、不保存；IIFE、非法 origin、未知字段、未知触发器和超限源码在保存前拒绝。
- `create/update/enable/disable/delete/run_now` 没有 `confirmed:true` 时只返回确认摘要，摘要包含完整源码、作用域、触发器、运行时能力和长期影响；更新族支持 `expectedRevision` 并在冲突时返回 `revision_conflict`。
- `document_start` 由 manager 启动时执行；`dom_ready` 和 SPA history/hash 事件由 content runtime 转发；`elements_available` 使用 MutationObserver 和每 Hook 独立 debounce 队列；`pageshow/pagehide` 处理中止和 BFCache 恢复。文档身份注册完成前，Hook 与页面自动化的读取、写入、执行和取消 RPC 都等待当前 registration promise；BFCache 恢复会替换为新注册 promise。
- 每次执行绑定 AbortSignal，超时、页面卸载、BFCache、禁用、删除和 revision 更新都会中止在途 Hook；同一文档超过 `maxRunsPerDocument` 后返回 `run_limit`。
- MAIN-world production runtime 暴露 `document/window/pageWindow/location/url/origin`、Hook 元数据、生命周期事件、`signal/abortSignal`、`log/sleep`、页面 fetch。隔离 `USER_SCRIPT` world 通过按 Hook revision、tab、frame、Document 和 origin 签发的短期 broker 提供 Hook 私有 GM storage、Chrome 通知，以及仅限 Hook `connectOrigins` 的受控 `gmFetch`；gm 请求可逐请求取消，撤权或执行结束后整体撤销 grant。隔离 Hook 可通过逐 Hook allowlist 调用内置工具；每次调用由 document-bound Port 转交页面内闭合 Shadow UI，要求可信用户输入逐次批准，执行前复核权限与 Hook revision，并写入不含参数和结果的审计记录。大型二进制 FileSystem 写入的审批摘要显示路径、字节数和正文 SHA-256，不向 UI 发送正文；所有其他参数仍受 16 KiB 确认窗口上限。Cookie、打开标签、下载和文本剪贴板分别经既有 Chrome 工具受限适配；FileSystem 必须绑定当前标签最新 Agent 会话，无会话时拒绝。
- GM `storage.watch/unwatch` 与 `GM_addValueChangeListener/GM_removeValueChangeListener` 由后台 `chrome.storage.onChanged` 经 document-bound Port 推送每次 key 变更，并保留写入来源；Port 重连时重发快照，断连期间才使用间隔轮询，因此 Worker 离线期间的多次变化仍可能合并。`GM_getResourceText("html2canvasPro")` 已读取扩展内置的 `html2canvas-pro@2.3.9` 资源；真实 Chrome USER_SCRIPT 生命周期仍待验收。Cookie 列表受扩展单次查询上限约束，跨域 XHR 遵守既定 `connectOrigins`、请求/响应字节上限和不带凭据策略。MAIN world 不获得扩展特权，也不把 manager fixture 当作 Chrome MAIN/USER_SCRIPT 生命周期证据。
- `var_save/load/clear` 与 Hook `runtime.state` 现按 conversation ID 共用同一 IndexedDB key space；新 Run 和 Hook 可读写同一状态。Dexie v24 将旧 Run 变量按 Run→Conversation 关系迁移，并把 `lifecycleHookStates` 同名值按更新时间合并；Portable Backup v6 导出统一状态、会话用量校准和子 Agent 运行记录，并从 v5/v4/v2/v3 迁移。`var_save` 同步名称 trim 与字符集合同；仍沿用上游 7 天 TTL、单值 256 Ki 字符、单会话 1 Mi 字符预算及最旧项淘汰；删除会话会清理状态。`runtime.progress.report` 投影为 Hook 日志，`runtime.waitFor` 在页面内轮询条件；这些仍是本地语义映射，不能据此声称与上游 helper 完全等价。
- `runtime.files.save` / `writeStream` 支持 Response、Blob、ReadableStream、AsyncIterable 和字节输入；以最多 256 KiB 的 Base64 块通过绑定 tab/frame/Document 的短期 broker 传输，限制为单文件 30 MiB。暂存元数据、分块与 grant 存在 IndexedDB；新的 broker 实例会复核 document、origin、Hook revision、过期时间并恢复分块，允许相同字节的块重试幂等续传。接收端校验块序号、编码、块数、总长度和最终 SHA-256；长度、JSON/JSONL、HTTP 状态与摘要校验通过后，审批界面仅显示路径、字节数和正文 SHA-256，随后由现有 FileSystem 写入事务一次性发布完整文件。Hook 取消、失败、撤权和提交结束时清理暂存。模拟 broker 重建测试覆盖续传与写入；真实 Chrome Service Worker 终止/唤醒时序尚未验收。公开 Agent 工具 schema、审批 UI 和审计记录均不包含二进制正文。
- 配置通过顶层 content document 到 background 的 `page.lifecycle-hooks.load/save` RPC 持久化在 `chrome.storage.local`；实际执行通过 `page.lifecycle-hooks.execute` RPC 在校验后的当前 Chrome Document 中调用 `chrome.userScripts.execute` MAIN world，因此 `pageWindow` 指向页面真实 `window`。iframe 不启动管理器，background 校验顶层 frame、Document ID、Enhanced Control 权限和 256 KiB 总上限。
- Options 设置页提供 JS 脚本列表、编辑、启停、删除和保存；有站点上下文时新建脚本默认精确绑定该 origin，没有站点上下文时默认全局，避免把 `chrome-extension://` 误当作页面 origin。保存路由返回统一归一化后的记录，保证合法 ID、revision 和时间戳。
- Enhanced Control 撤权时 background 会清理已注册 user script、撤销网络 broker，并向所有已打开 Tab 发送 `web-assist.permission.revoked`；content runtime 收到后立即 dispose lifecycle manager，中止 Hook、清理 debounce 队列和 MutationObserver。RPC 竞态仍以当前 Document、Hook revision 和权限复核 fail-closed。

本地证据：[`lifecycle-hooks.ts`](../apps/extension/src/features/agent/lifecycle-hooks.ts)、[`lifecycle-hook-main-world.ts`](../apps/extension/src/features/agent/lifecycle-hook-main-world.ts)、[`lifecycle-hook-runtime.ts`](../apps/extension/src/features/agent/lifecycle-hook-runtime.ts)、[`privileged-custom-tool-fetch.ts`](../apps/extension/src/features/agent/privileged-custom-tool-fetch.ts)、[`lifecycle-hook-tool-approval.ts`](../apps/extension/src/features/agent/lifecycle-hook-tool-approval.ts)、[`lifecycle-hook-tool-audit.ts`](../apps/extension/src/features/agent/lifecycle-hook-tool-audit.ts)、对应测试及 [`lifecycle-hooks.spec.ts`](../apps/extension/e2e/lifecycle-hooks.spec.ts) 覆盖 manager、broker、按文档授权、GM 请求取消、逐次审批、二进制摘要、内部 FileSystem 写入和审计。设置页保存在 background 统一生成合法 ID、revision、时间戳并校验源码、重复 ID 和总大小。真实 Chrome worker 重启、真实 OAuth/Drive、OOPIF 和逐案双运行时 helper 语义仍未验收。

## 5. Server 0.21.0 对齐范围

已纳入当前基线的 Server 路由包括 health/metrics/openapi、storage、fetch/fetch-batch、fs、remote-control、TTS、archive，以及新增的：

```text
GET  /drive/oauth/callback
GET  /drive/oauth/poll
POST /drive/oauth/start
POST /drive/oauth/refresh
```

Server 新增托管 Drive OAuth broker：一次性 code exchange、transaction/state/PKCE 绑定、过期与 scope 校验、refresh 通道和 `WA_DRIVE_AUTH_*` 配置。扩展现在优先使用已配置 Server 的 `/drive/oauth/start`、`/drive/oauth/poll`、`/drive/oauth/refresh`，通过后台标签页完成 handoff 并复用连接 epoch/refresh lock；未配置 Server 时保留 `chrome.identity.launchWebAuthFlow` 本地 connector 路径。真实 Drive API、跨标签 OAuth 竞争和部署配置仍未完成验收，因此不能宣称 OAuth 100% 对齐。

Server 0.21.0 延续 archive/catalog 分块上限、Drive snapshot fileId 绑定、provider 错误分类和大请求 fetch fallback，并收紧 Drive Auth URL：授权 start 不接受 query 参数。扩展生成和读取 archive v5，并保留 v1-v4 读取兼容；全局/站点分段限制为 64 MiB/10,000 chunks，FileSystem catalog 限制为 256 MiB/10,000 chunks，分块按 UTF-8 字节数和 SHA-256 校验；以下必须用真实 fixture 继续验证：超限 fail-closed、transient/auth/corrupt 分类、snapshot/fileId 绑定、取消重试、跨 provider 恢复锁。

## 6. Chrome 原生增强边界

Chrome MV3 可使用 `chrome.tabs`、`webNavigation`、`downloads`、`scripting`、`debugger`、`identity` 和 `userScripts`，因此扩展可以比油猴实现更强的 tab 生命周期、下载交付、跨 frame 目标绑定、CDP trusted input、页面源码工作区和受控脚本执行。源码读取仍受 host permission、CSP、跨域和目标页面生命周期限制；不能无条件读取所有浏览器内部页、受限 iframe 或用户未授权资源。

`event.isTrusted` 不能由普通页面脚本伪造。Chrome debugger/CDP 可在获得调试权限时产生更接近真实用户输入的事件，但仍必须通过权限、目标绑定、审批和可回滚观察；本项目不以绕过站点安全检查为功能目标。

Shadow DOM 方案已部分落地：主 Agent、Inline Agent、设置和内部弹窗由统一扩展 Shadow Root 隔离；页面高亮、锚点和研究标注留在 Light DOM；新增代码应优先使用统一 UI 查询入口，禁止继续扩大宿主 CSS 前缀和 `!important` 依赖。完整视觉和响应式差分仍需真实 Chromium Oracle。

## 7. 当前已验证命令

```text
仓库脚本测试                                                 42/42 通过
Extension 全量 Vitest                                       203 文件、1,702/1,702 通过
Agent Core / Contracts / Companion Vitest                   113/113、62/62、26/26 通过
Extension AgentWorkflow 定向 Vitest                         共享资料与多会话定向 216/216 通过
各 workspace TypeScript 检查                                通过
WXT / Server / Companion production build                   通过（WXT 保留 chunk 大小 warning）
upstream audit / surface index / Server parity               通过；Client source ledger 尚有 27 个 `unreviewed` 区域
改动文件 Biome check / git diff --check                     通过；CSS 有 warning
Server 测试                                                   222/222 通过（获准的 loopback fixture）
隔离 Chromium Playwright E2E                                83/83 通过
```

2026-10-02 续验：Extension 全量 Vitest 203 个文件、1,702/1,702；完整隔离 Chromium E2E 83/83；仓库脚本 42/42；Contracts 62/62、Agent Core 113/113、Companion 26/26；Server 测试 222/222。Extension、Contracts、Agent Core、Server、Companion 类型检查以及 Extension MV3、Server、Companion build 均通过。扩展产物版本为 `0.71.0`，WXT 保留既有 chunk 大小 warning。upstream audit、surface-index、source-ledger progress、Server parity、repository credential audit、改动文件 Biome 和 `git diff --check` 通过。`pnpm` registry signature verification 不可用，验证使用仓库已安装的本地 CLI。

## 8. 未完成工作包

1. 用真实 Server OAuth broker、Google Drive 账号和跨标签竞争 fixture 验证已经接入的 start/poll/refresh、一次性 code、PKCE/state/redirect 绑定和刷新锁。
2. 按上游 69 个行为测试文件逐案建立扩展行为映射；优先覆盖执行轨迹、生命周期 Hook、page automation、archive、Drive OAuth、页面工具桥、滚动锚定和 `console_logs` 的真实 CDP 生命周期。Provider 预输出/流空闲重试已有本地实现，仍需逐案双运行时差分。
3. 本机 Chromium Playwright fixture 已覆盖 83/83，包含注释分组重试、执行轨迹 ZIP 导出、隔离 profile 下载与 Service Worker 重启恢复；仍需在目标浏览器日常配置复核 Shadow DOM 宿主样式、真实页面生命周期、Site-Isolation/OOPIF、后台 Tab 指针及真实权限交互。
4. Archive/FileSystem 的本地单测和确定性 Chromium fixture 已覆盖当前合同；仍需在隔离的真实 Server/Drive 账号环境做 Client↔extension↔Server 双向恢复，覆盖超限、缺块、哈希、来源、配额、取消和恢复回滚。
5. source ledger 当前有 27 个 Client `unreviewed` 区域、26 个 `mapped` 区域和 1 个 `native-upgrade-verified` 区域；前两种状态都不能作为完整行为等价证明。继续逐区审阅剩余 27 个区域，并为 69 个上游行为测试文件建立和执行扩展差分契约。当前差分尚未逐项完成。
6. Lifecycle Hook 已接入显式逐 Hook 工具 allowlist、文档绑定的单次审批、执行前授权复核和隐去参数/结果的审计；FileSystem 使用 IndexedDB document-bound 分块暂存并支持模拟 broker 重启续传，`var_*` 与 runtime.state 共用状态并进入 Portable Backup v6，备份包含子 Agent 运行记录并迁移 v5/v4/legacy v2/v3。GM storage watch/unwatch 已改为 `storage.onChanged` 事件推送，断连时轮询恢复。Auto Steering 现映射上游计数窗口和附件摘要合同，`GM_getResourceText("html2canvasPro")` 也已提供真实随包资源。仍需验证真实 Chrome Service Worker 生命周期与真实 Tampermonkey 事件差分；其余完成标准见本节第 2、3、5 项及真实 OAuth/Drive 边界。
7. 页面工具桥已实现经扩展可信 UI 审批的 `runtime:privileged` 和 `persist:true`：工具代码与 capability manifest 变化时重新审批；privileged 工具只接受字符串实现并走扩展 USER_SCRIPT executor；持久实现按精确 Origin 保存，临时授权按 Document 保存在 session storage。当前本地回归覆盖审批、撤权、替换和生命周期；真实 Chrome USER_SCRIPT 与上游逐案双运行时差分仍需验收。

按上一稳定快照，source ledger 有 27 个 Client 区域待审阅，且外部环境和逐项差分未验收，不能标记为“UI 和功能 100% 对齐”。当前上游另有 0.72.0 / 0.22.0 未提交 WIP；其冻结审计数据和协议兼容性须在上游稳定后重新确认。

## 2026-09-23 Server 0.21.0 运行时迁移完成

本轮复审确认此前 `apps/server` 仍是 0.7.0 原生 `http.createServer` 简化实现，与上游 Server 不是小幅缺口，而是两套架构和数据合同。现已把 `../web-assist-server` 当前工作树的 Server 运行时迁入 `apps/server/src`，并以该实现作为本仓库唯一编译入口。

### 已同步的 Server 能力

- Fastify 5、Zod Fastify provider、统一错误响应、`x-request-id`、CORS allow-list、业务/metrics 限流、graceful shutdown。
- 多用户 Bearer/Basic 鉴权、租户目录隔离、配额和磁盘下限、耐久原子写入、Archive 保留与垃圾回收。
- FileSystem workspace 的文本/二进制读写、分页、敏感路径与符号链接防逃逸。
- Archive v5 的 manifest/chunk 校验、SHA-256 去重、配额串行化、快照分页、恢复前闭包校验和跨重启持久化。
- SSRF 安全 Fetch：DNS/IP 校验、私网拒绝、IP pinning、重定向限制、绝对 deadline、流式大小上限和批量顺序稳定性。
- Remote Control task coordinator：客户端指纹、幂等创建、claim/accept/event/cancel、长轮询、取消确认、uncertain 窗口、重启恢复和持久仓储。
- 托管 Drive OAuth broker：start/poll/callback/refresh、state/PKCE、scope 绑定、一次性 code、跨用户隔离和失效 refresh token 映射。
- 可选 VPS shell：L1 硬拒、LLM judge fail-closed、一次性人工审批、命令/CWD/环境脱敏、超时/输出/配额限制和审计。
- Edge TTS、OpenAPI 3.1、Swagger/Scalar 文档、health/live/ready、metrics 以及可注入测试构建入口。

### API 合同

默认 API 根从旧 `/remote/assist/api` 切换为 `/web-assist/api`，由 `WA_BASE_PATH` 配置；扩展设置占位符和 README 已同步为 `/web-assist`。Server 不再注册旧的 config/state/conversations 简化路由，也不再将旧 Remote Control WebSocket 作为当前合同。`health` 会报告 `0.21.0`、协议版本和 `archive_v5` 能力；Drive OAuth 和 VPS 仅在配置完整/显式启用时注册。

### 工程同步

- `apps/server/package.json` 升级至 0.21.0，使用 Node >=22、Fastify/Zod/OpenAPI/Scalar/tsx 依赖和独立 build/typecheck/test/verify 入口。
- `tsconfig` 改为 NodeNext；构建输出 `apps/server/dist/main.js`，并同步 Server logo 资源及完整 `.env.example`。
- 上游 0.7.0 源码和测试已从编译/测试入口移除并清理，不再与新合同并存；未保留迁移备份或 `dist` 中间产物。
- 上游 Server 测试迁入 `apps/server/test`；FileSystem 双端测试使用 `apps/server/test/fixtures/userscript-file-system.js` 的冻结兼容夹具，Server 测试可脱离 sibling 仓库复现；夹具更新必须随上游 userscript 变更重新生成并审阅。
- 上游部署能力也已纳入独立 Server 包：`apps/server/deploy/deploy-release.sh` 默认从本仓库部署 `apps/server`，支持固定 branch/tag/SHA、Corepack fallback、独立鉴权文件安装、动态子目录/Node 路径渲染、凭据临时文件清理、15 次有界 readiness probe 和失败诊断；systemd unit 使用 `LoadCredential`、最小权限和 `ReadWritePaths`。部署 fixture 共 13 项通过。
- `apps/server/README.md` 明确运行时、API 根、环境文件、构建入口和生产部署合同，避免把旧 0.7.0 兼容层与当前 Server 混淆。旧 `src/index.ts` 兼容入口已删除，唯一运行入口为 `src/main.ts`/`dist/main.js`。

### 本轮验证

```text
/usr/local/bin/pnpm --filter @web-assist/server typecheck  通过
/usr/local/bin/pnpm --filter @web-assist/server build       通过
/usr/local/bin/pnpm --filter @web-assist/server test        222/222 通过（含 13 项部署 fixture；直接 Node 入口）
```

完整测试在允许 loopback 的本机执行，覆盖 222 个用例；受限沙箱中的 `listen EPERM` 仅是环境阻断，未修改 Server 监听逻辑规避。真实 Google OAuth/Drive 账号、生产部署、Chrome 扩展与新 Server 的真实跨进程互操作仍需单独验收，不能把本地 222/222 解释为生产或真实账号证明。

本轮新增的部署 fixture 使用本仓库的 monorepo 目录结构，验证 13 项部署合同；不会连接真实 VPS，也不会把 fixture 通过当作生产部署证明。
