# Web Assist QA / UI / 产品验收记录

## 2026-09-21 当前实现与最新上游复审

本节是最新结论；后面的 2026-09-20 记录为历史证据，不代表当前提交已通过验收。本轮按审查范围只改文档，未修复产品代码，未更新快照以绕过失败。

**结论：核心框架和大量功能已实现，部分 Chrome 增强已有真实浏览器证据，但存在实际不可用的入口、上游行为缺口和 UI 回归，不能视为全面对齐或全流程可用。**

### 本轮基线与审查边界

| 项目 | 本轮实读结果 |
| --- | --- |
| 扩展 | HEAD `8d0e72d`，包版本 `0.57.5`；审查开始时工作树干净 |
| 唯一上游 | `../web-assist-server`，HEAD `debebb9`；审查开始时工作树干净 |
| 上游 Client | `0.58.1`，54,880 行；SHA-256 `d13dd53a090a02b9da5cb3a1dd21d854aa415f72cf2ff9cdfc0bc87053ae1f75` |
| 上游 Server | `0.20.0`，41 个 TypeScript 源文件；清单 SHA-256 `38428a3425be14d0517c830e7a81facb7789dd6b2fe6a5c52ad4f207a4423f69` |
| 工具面 | 仍为 61 个工具；数量未变，但 `manage_annotations` 参数/语义已变 |
| 新增设置 | `contextWindowByModel`、`contextWindowModelKey` |
| 旧账本 | 94 个区域：17 个 mapped、77 个 unreviewed；已发生源文件漂移，旧 100% 行覆盖不能作为当前覆盖率 |

审查覆盖架构入口、RPC、Agent/Provider/上下文、设置/Shadow UI、标注、生命周期/自动化、归档、Server/Drive 连接、源码工作区和浏览器原生能力；没有把全部 54,880 行逐行审完，也没有完成所有上游行为测试的双运行时差分。本轮未访问真实 Google 账号、真实 Provider 或生产 Server。

### 当前功能盘点

“有实现”表示模块及调用链存在；浏览器验证仅限下表说明的 fixture 场景，不表示该功能所有分支均正常。

| 功能域 | 现有实现 / 入口 | 当前判断 |
| --- | --- | --- |
| 主 Agent、Inline、Side Panel、设置 | `app/`、`features/chat/`、`features/settings/`、`content.content/index.ts`；open Shadow Root | 主页面和研究相关 E2E 通过；设置存在几何回归，布局持久化 RPC 被拒绝 |
| 模型与任务循环 | `packages/agent-core/src/agent/`、`features/agent/workflow.ts`；OpenAI-compatible/Anthropic/Gemini、流式、工具、停止、队列、重试 | core 82/82；缺最新上下文预算和溢出恢复，见 R05 |
| 跨文档/跨 Tab/Worker 恢复 | supervisor、runtime、document registry、background-tab task | 两项真实 Chromium Worker 恢复测试通过；其他生命周期分支仍需逐案覆盖 |
| 页面读取、DOM 操作、PageContent | `content/executor.ts`、`features/page-control/`、`content/page-content.ts` | 已实现；本轮浏览器/研究相关 fixture 有通过证据，不能据此推断所有工具语义一致 |
| Chrome 原生输入和权限 | debugger/CDP、Enhanced Control、精确目标与审批 | 两项可信输入及 Enhanced Control fixture 通过；`isTrusted` 来自 CDP 输入，普通 JS 不能伪造 |
| 生命周期 Hook | manager、设置编辑器、background MAIN world wrapper | **当前 RPC 入口不可用**；模板、错误回传、取消与同步还存在后续缺口 |
| 声明式页面自动化 | manager、storage RPC、DOM observer | 有本地规则执行实现；SPA MAIN world 事件和跨 Tab 更新需要补验 |
| 标注、翻译、研究 | Annotation V3、Research Anchor、选区工具条、Inline | 研究 UI E2E 通过；`verify/reconcile/reveal` 未完成上游 DOM 合同 |
| 记忆、Skill、自定义工具、配置工具 | repositories、tool registry、`manage_agent_config`、privileged broker | 有实现；页面 `create_ui` 的工具按钮链路被 RPC 语法阻断 |
| Agent Home、Apps | Server/Drive adapter、Apps connection/connector/journal | 有实现；Apps 授权配置/迁移 RPC 被 R01 阻断，真实 OAuth/刷新仍未验收 |
| PortableBackup 与 Archive v4 | 本地加密、分块哈希、恢复锁/补偿、Server/Drive adapter | 扩展自身 Server archive 往返 fixture 通过；**上游归档完整恢复未实现** |
| Drive 备份 | 原生 OAuth/备份服务、Apps OAuth broker | 模拟 Drive UI 备份/恢复/断开通过；真实 Drive 与 Apps broker 是不同验收范围 |
| HTTP Server | 扩展 client + 本仓库 `apps/server` + 独立上游 Server | 本仓库服务仍是 `0.7.0` 子集，不能等同最新 `0.20.0` Server |
| Page Source Workspace | DOM/HTML/JS/CSS/网络正文索引、搜索、Artifact、Overlay | 相关 Chromium E2E 通过；source map 还原和子 target 采集明确未实现 |
| 操作指针、通知、剪贴板、Companion | 原生 Chrome APIs / Native Messaging | 有实现；iframe 重复指针已在 fixture 截图观察到，Companion 本轮未重跑 |

### 待修问题与建议顺序

#### R01 · P1 · 多个真实功能入口被 RPC 方法名校验拒绝

- 证据：[`RpcRequestSchema`](packages/contracts/src/rpc.ts:10) 仅允许字母、数字和 `.`；实际调用却包含 `settings.lifecycle-hooks.load/save`、`page.lifecycle-hooks.load/save/execute`、`settings.page-layout.save`、`agent.ui.run-tool`。
- 真实 Chromium 诊断分别调用前两种设置方法、布局保存、UI 工具方法，均得到 `Invalid RPC request`。生命周期加载/保存不是“已实现待真实验证”，而是当前协议层不可达。布局拖拽/缩放可能当下有效，但保存失败；页面 UI 工具按钮不能到达 dispatcher。
- 扩展扫描还确认同类命名影响 `apps.auth-profiles.list`、`apps.auth-profile.save`、`apps.migrate-legacy`（[`Apps source`](apps/extension/src/features/apps/source.ts:40)）、`remote-control.status/pull`、`research.anchor.update-translation` 和注册的 `drive.auto-backup.run`。这些是同一 parser 下的源码确认影响范围；本轮没有逐个做浏览器复现。原生 Drive fixture 通过不能代表 Apps 授权配置入口通过。
- 建议：统一 RPC 方法命名合同与路由声明；在注册时校验名称，并让路由测试经过真实 envelope/parser。修复后从 UI 验证保存、刷新恢复和 create_ui 按钮执行，不能只 mock `rpc.call()`。

#### R02 · P1 · 默认生命周期脚本不可执行，异常有误报成功风险

- [`LifecycleHooksView.tsx`](apps/extension/src/features/settings/LifecycleHooksView.tsx:18) 的默认模板调用 `notify`；[`MAIN world wrapper`](apps/extension/entrypoints/background.ts:353) 将 `notify` 固定为抛错的 unavailable 函数。GM storage/fetch、工具调用等也尚无原生桥接。
- 使用当前生产包装器做隔离 Chromium 诊断：异步成功脚本确实返回 `{__webAssistLifecycleHookExecution:1,value:42,logs:[]}`；默认模板失败却只返回 `result:null`，没有 `error`。后台仅检查 `result.error`，随后返回 `ok:true`；manager 也允许非 envelope 的值作为成功结果。
- 建议：先提供能运行的默认模板，再通过结构化成功/错误 envelope 显式捕获异常，校验回包标识。原生 API 桥接要复用现有权限与作用域控制。**不要继续沿用“Chrome 一定不等待异步结果”的笼统判断；当前实测成功结果可返回，错误路径仍不健全。**

#### R03 · P1 · Hook 的停止信号未传递给实际 MAIN world 执行

- [`content/runtime.ts`](apps/extension/src/content/runtime.ts:181) 的 abort 只让 `Promise.race` 拒绝；后台注入的包装器另建 `AbortController`，仅由自己的 timeoutTimer 中止。未见执行 ID 对应的取消消息或停用/SPA/BFCache 向 MAIN world 控制器传播。
- 因而修复 R01 后，manager 报告停用/中止并不保证用户脚本的协作式 `sleep/fetch` 已停止，`lifecycle.isCurrent()` 也只检查独立 signal。此项为源码确认的链路缺口；本轮未完成真实 BFCache 端到端复现。
- 建议：执行 ID + 文档/导航身份 + 显式取消通道，取消后拒绝晚到结果。文档必须区分“发出协作式取消”和“能撤销任意 JS 副作用”。

#### R04 · P1 · 标注合同缺参，verify/reconcile/reveal 仍缺页面闭环

- 全量 Vitest 实际失败：`manage_annotations.expectedTargetRefs: missing`，位于 [`complete-tools.test.ts`](apps/extension/src/features/agent/complete-tools.test.ts:418)。上游要求 verify 的每个标注有一一对应的 `{textRef}` 或 `{elementRef}`。
- [`AnnotationV3Service.verify/reconcile/reveal`](apps/extension/src/features/research/annotation-v3.ts:763) 中，verify 只检查数据库记录存在，reconcile 只回报 stored/missing，reveal 固定返回 `revealed:false, reason:"renderer_runtime_not_connected"`；[`research-tools.ts`](apps/extension/src/features/agent/research-tools.ts:594) 未把这三个动作交给页面 renderer。
- 建议：补完整 schema，并绑定冻结目标、实际 DOM 定位/渲染状态与错误原因。回归覆盖原文变化、错配目标、tombstone、跨页与 reveal 的真实滚动结果；仅增加参数名不足以对齐。

#### R05 · P1 · 最新上下文管理未对齐，UI 自动压缩承诺与执行不同

- 上游 `0.58.0/0.58.1` 新增模型归属窗口、usage 校准、完整请求预检、输出预留、超窗强制压缩和摘要缩小预算重试，主要在上游约 495、34010、35065、37112 行。
- 扩展 [`ProviderProfileSchema`](packages/contracts/src/providers.ts:23) 仍是单个窗口值，默认 100 万；没有新模型窗口映射。上游当前新模型默认 128,000。
- [`projectModelContext`](packages/agent-core/src/agent/context.ts:48) 只按部分消息估算裁剪历史，最新分组即使超预算也保留；不计完整工具 schema、后续 transient/附件和输出预留。[`run-agent.ts`](packages/agent-core/src/agent/run-agent.ts:400) 发请求前没有完整预算硬检查；后台 `recoverModelInput` 只接了 multimodal fallback。设置仍写着“超过窗口 80% 自动压缩历史”。
- 建议：对最终 Provider 请求统一做预算；持久摘要取代静默裁剪；按 API+模型维护窗口和校准；仅在明确 context overflow 且无已输出/已执行副作用时有限恢复。主 Agent、Inline、摘要和 llm_process 共用预算政策。

#### R06 · P1 · 上游 Archive v4 恢复只覆盖部分数据

- [`restoreExtensionArchiveUnlocked`](apps/extension/src/features/backup/extension-archive.ts:754) 只有发现扩展私有 `globals.globalStore.portableBackup` 才恢复完整数据库/设置；普通上游 archive 进入 `importSiteConversations` 分支，之后恢复规则、catalog 和标注，但未转换上游 `globals.settings/siteData/skills/memo/globalStore` 等完整全局数据。
- 扩展导出反向使用嵌套 SettingsSnapshot 和私有 portableBackup，不是上游的扁平 settings / siteData 合同。相同 `version:4` 与分块格式不能证明两端可完整互换。
- [`export.ts`](apps/extension/src/features/backup/export.ts:14) 主动剔除 Provider/Search/Server 凭据；上游现已支持凭据归档。因此这是明确的产品策略差异，不能继续仅写成“跨设备凭据恢复待验证”。不应在修复时默认导出明文凭据。
- 建议：实现显式双向转换、字段覆盖清单与恢复预览，对不支持的数据明确拒绝/提示。凭据采用用户明确选择、加密和独立恢复审批。验收必须是 userscript→extension 和 extension→userscript 双向 round-trip，扩展自身往返不够。

#### R07 · P2 · 本仓库 Server 与“最新 Server”存在架构/能力分叉

- [`apps/server/src/app.ts`](apps/server/src/app.ts:33) 仍为 `0.7.0`、`/remote/assist/api`；未实现上游的 archive、Agent Home storage/file、Drive OAuth broker 等路由。README 却将本仓库启动步骤与“最新 Server”混在一起。
- 后台 Apps OAuth broker 的启用条件仅为 Server URL 非空（[`background.ts`](apps/extension/entrypoints/background.ts:423)），连接此旧服务也会选择 `/drive/oauth/start`，而不是按能力选择可用通道。
- 建议：明确唯一受支持的 Server 实现和版本范围；扩展按健康/能力协商启用 archive、OAuth、Agent Home。若保留轻量 Server，应明确标为子集；不要用 fixture 自行实现的路由代替真实 Server 互操作测试。

#### R08 · P2 · 规则/Hook 保存缺少跨 Tab 刷新与并发写入合同

- [`background.ts`](apps/extension/entrypoints/background.ts:1818) 对规则/Hook storage 变更只调度自动备份；content manager 在 `start()` 加载一次，未订阅后续规则变更。设置保存也是整表覆盖，没有基于存储当前 revision 的 CAS。
- 修复 R01 后，在设置里新建/修改 Hook 仍不会自动更新既有页面的内存清单；多个页面或设置实例保存旧快照可能覆盖彼此的新记录。后台执行时虽拒绝旧 revision，但不能让旧页面自动拿到新脚本。
- 建议：后台作为唯一写入方，以记录 ID/revision 原子变更，广播版本并重载；旧执行中止后再使用新版本。补“两 Tab 各新增一条，两条均保留”和“不刷新页面修改后生效”验收。

#### R09 · P2 · 编辑已有站点 Hook 会重写作用域

- [`LifecycleHooksView.tsx`](apps/extension/src/features/settings/LifecycleHooksView.tsx:119) 保存已有记录时取当前 `siteOrigin` 或扩展页 `location.origin`，没有保留该 Hook 原本的 `scope.origin`。
- 从 B 网站编辑 A 网站脚本会改为 B；无网站上下文的 Options 页面则可能生成不合法的 `chrome-extension://` origin。这是 R01 修复后仍存在的源码缺陷，与“新建默认全局”是不同问题。
- 建议：草稿保留完整原作用域，仅在用户显式改作用域时替换；回归无 siteOrigin 编辑、跨站编辑和仅修改名字/源码。

#### R10 · P2 · SPA 生命周期桥接存在执行世界缺口，仍需独立复现

- [`content/runtime.ts`](apps/extension/src/content/runtime.ts:336) 在默认 ISOLATED content world 重写 `history.pushState/replaceState`，不能据此保证捕获宿主页 MAIN world 的调用。后台虽监听 `onHistoryStateUpdated`，但现有处理只做 document/run 重绑定，未向这两个 manager 分发生命周期事件。
- 本轮临时 SPA 探针的正向对照也未通过，未形成可用的差分证据，因此不把它计作已复现产品故障。源码边界仍需优先补查。
- 建议：使用浏览器 `webNavigation` 事件向目标文档派发经过身份校验的 SPA 事件，或复用受控 MAIN bridge；覆盖真实页面 pushState/replaceState、popstate/hashchange、导航去重和旧 Hook 取消。

#### R11 · P2 · 360px Side Panel 的注释快捷键输入框越界

- 现有窄屏 E2E 两次复现，额外诊断定位到 `aria-label="注释快捷键"`：left≈269.84、right≈437.84、width=168，而视口宽 360。根节点 scrollWidth 仍为 360，单看页面有无横向滚动会漏掉此缺陷。
- 原因定位：[`surfaces.css`](apps/extension/src/styles/surfaces.css:1904) 强制快捷键输入 `width:168px; flex:none`，与窄屏多列网格不匹配。
- 桌面设置 E2E 另有 `controlLeft === labelRight === 204`，未满足字段间距断言；这项应重新核对设计/Oracle，不能直接刷新截图基线掩盖差异。
- 建议：按可用容器宽度让快捷键网格改单列/控件伸缩，验证 360/480/600 和放大字体；截图失败时采集实际 Side Panel，当前 fixture 默认截图有时只记录已关闭设置页之外的 `/basic` 页面。

#### R12 · P2 · 源码工作区仍未实现 source map 还原与跨 target 完整采集

- [`collector.ts`](apps/extension/src/features/page-source/collector.ts:122) 仅抽取 `sourceMappingURL`；未建立 sourcesContent/sourceRoot/mappings 的原源码还原。子 target 明确写入 `child_target_not_captured`（约 318 行），没有按 session 分别采集。
- 这是已知的实现缺口，不只是“待真实验证”。当前 HTML/JS/CSS 查询和 Overlay E2E 通过只能证明已实现子集可用。
- 建议：分阶段实现受预算/权限约束的 map 下载和解析、session 归属的子 target 采集，并显示覆盖率/不可用原因。JS Overlay 停用不能通用撤销已有副作用。

#### R13 · P2 · iframe 会显示第二个常驻 Agent 操作指针

- 本轮 `/basic` fixture 截图在主文档左上角和 iframe 内各显示一个指针。[`frame.content.ts`](apps/extension/entrypoints/frame.content.ts:11) 对子 frame 安装同一 executor，[`runtime.ts`](apps/extension/src/content/runtime.ts:236) 无顶层限制地初始化可见指针。
- 建议：顶层文档拥有一个视觉指针，子 frame 只上报目标矩形并转换坐标；或仅在实际操作子 frame 时显示对应反馈。验证多层 iframe、跨源 frame 和空闲状态。

#### R14 · P2 · 对齐记录与实际验收状态不一致

- surface index、upstream audit、source ledger 严格审计均失败，分别报索引漂移、版本 `0.57.5→0.58.1`、Server 文件行数漂移。
- [`upstream-oracle.spec.ts`](apps/extension/e2e/upstream-oracle.spec.ts:35) 仍断言 Client `d335…`；loader 的 expectedBaseline 则为 `380c…`。loader 与 spec 的 Server 哈希为 `b05c…`，静态审计/文档是 `51cd…`，当前真实清单已是 `3842…`。即使把上游退回旧文档版本，Oracle 自身也不一致。
- 上游审计主要核对上游快照/特征，并不等于检查扩展每条调用链；R01 正是大量本地单测通过但实际入口断开的反例。
- 建议：统一一份基线数据、将上游变化映射为功能/协议任务，再更新指纹；保留严格失败门禁。77 个 unreviewed 区域逐项绑定输入输出/权限/取消/持久化/UI 证据后才能推进状态。

### 本轮实际验证结果

| 验证 | 结果与边界 |
| --- | --- |
| 扩展全量 Vitest，先 wxt prepare，单 worker | **1274 通过 / 1 失败，155 文件**；失败为 R04 的缺参，不是环境原因 |
| agent-core Vitest | **82/82 通过** |
| scripts Node tests | **29/29 通过**；不代表当前上游 audit 通过 |
| TypeScript / WXT build | 均通过；构建保留 chunk 大小警告 |
| Biome | 临时诊断文件删除后通过，17 条既有 CSS warning |
| 上游 index / audit / strict ledger | **均失败**；见 R14，未改指纹伪造通过 |
| Chromium：trusted-input、archive、drive、service-worker-recovery | **6/6 通过**；本机 fixture、隔离 profile，Drive 为模拟 API |
| Chromium：settings、page-shell、research、page-source、enhanced-control、browser-control | **25/27 通过**；两项 Settings 几何失败见 R11 |
| Settings 窄屏失败复核 | 再次失败；独立诊断确认是注释快捷键输入框，不是整个页面宽度 |
| RPC / Hook 临时诊断 | 复现 4 个方法 `Invalid RPC request`；成功 async 返回 42，默认模板返回 null。诊断脚本中的异常形式假设未通过，不计为产品通过用例 |
| SPA 临时诊断 | 正向对照未通过；结论保持待独立复现，不计入 33 项正式 E2E |
| 浏览器环境 | 沙箱内 6 项最初均因 `listen EPERM` 不能启动；允许本机 loopback 后同一集合 6/6 通过，环境阻断与产品失败已分开 |

推荐顺序：**R01 协议入口 → R02/R03 生命周期执行真实性 → R04 标注 → R05 上下文 → R06/R07 归档/服务互操作 → R08/R09/R10 生命周期一致性 → R11/R13 UI → R12 源码增强**。R14 随每个修复同步更新，不应先把文档改成“通过”。

本轮临时探针、浏览器 profile、测试输出、构建产物和临时日志在记录证据后清理；只保留本文件与 alignment 文档的审查入口更新。未执行真实 OAuth/生产互操作、全量视觉 Oracle、全部 61 工具的端到端逐案验收，未将旧账本标记为已审完。

## 2026-09-20 历史验收记录

> 验收日期：2026-09-20  
> 范围：`web-assist` 扩展、`../web-assist-server/userscript/tampermonkey.web-assist.js`、`../web-assist-server/src`。`../wuji-bot` 不在范围内。  
> 原则：fixture、jsdom、静态账本和本地构建只证明本地合同；不能替代真实 Chromium、真实 Google OAuth/Drive、生产 Server 或双运行时逐案差分。

## 验收结论

本轮已修复发现的本地产品缺口，并通过本地全量回归、类型检查、生产构建和上游静态审计。此前已有的 Chromium fixture 结果不在本轮重新采集，不能作为当前提交的完整浏览器验收证据。当前可以确认“本地合同与扩展实现已覆盖上游 0.57.5 的 `showAdvancedSettings`、`manage_agent_config`、Archive v4 恢复补偿、操作指针、Provider 预输出重试、完全访问来源隔离和生命周期脚本设置保存行为”；仍不能宣称真实账号、生产互操作和双运行时 100% 对齐。

## 已发现并修复的问题

| 编号 | 严重度 | 问题与证据 | 修复 | 当前状态 |
| --- | --- | --- | --- | --- |
| QA-001 | 高 | 上游在本轮继续漂移到 0.57.5，且 Server/行为测试清单也发生变化；旧基线会把真实上游变化误报为通过或失败。 | 重新读取稳定双快照，更新版本、源码/Server/行为测试哈希；同步扩展版本、Oracle、surface index、source ledger、文档和升级记录。 | 已修复；当前 `0.57.5` / Server `0.20.0` 静态审计通过，source ledger 以最新快照为准。 |
| QA-002 | 高 | 上游新增 `agentOperationPointerEnabled`，扩展没有对应设置、跨 Tab 同步或备份字段；页面操作反馈行为缺口。 | 在 contracts/public settings 中加入严格布尔字段（默认 `true`），SettingsShell/PermissionsView 提供开关，后台广播当前值，content executor 读取和实时应用设置；归档沿 SettingsSnapshot 自动携带。 | 已修复；55 个定向用例通过。 |
| QA-003 | 高 | 扩展没有上游 0.56.2/0.56.3/0.56.5 的 Agent 操作指针行为。 | 新增 `content/operation-pointer.ts`：Light DOM、`data-web-assist-root`、`pointer-events:none`、点击 ripple、reduced-motion、关闭立即隐藏；click/input/key/select/hover/check/drag/upload 统一接入；启动默认显示、按当前 Tab 的 sessionStorage 位置恢复、重新开启立即恢复，操作结束保留最后落点。 | 已修复；指针单测和 executor 回归通过。 |
| QA-004 | 中 | 直接从仓库根目录运行 `pnpm --filter @web-assist/extension test` 时，Vitest 把整个 workspace 纳入扫描；`.wxt/tsconfig.json` 未准备导致大量 `0 test`/配置错误。 | 固化验证入口：在 `apps/extension` 先运行 `wxt prepare`，再运行本地 `node_modules/.bin/vitest` 和 `node_modules/.bin/tsc`；不修改产品逻辑迁就错误 cwd。 | 已确认并规避；正确 cwd 下定向 Vitest 通过。 |
| QA-005 | 中 | `pnpm` 因当前环境无法验证 `pnpm@9.15.9` registry signature，返回 `ERR_PNPM_PNPM_ENGINE_IDENTITY_UNVERIFIABLE`。 | 使用已安装的本地二进制完成验证；保留该环境问题，不重新安装依赖、不修改 lockfile。 | 环境阻断；不是产品缺陷。 |
| QA-006 | 中 | Server/Remote Control 集成测试在受限沙箱监听 `127.0.0.1`，返回 `listen EPERM`；同时产生超时和级联失败。 | 不绕过网络沙箱、不改 Server 监听逻辑；将其作为运行环境限制记录，真实本机/CI 应在允许 loopback 的环境单独运行。 | 环境阻断；未宣称 Server 集成通过。 |
| QA-007 | 低 | Biome 扫描曾发现 3 个既有 E2E 文件格式差异：`provider-server.ts`、`settings.spec.ts`、`upstream-oracle.spec.ts`。 | 已按仓库格式化规则修复并重新执行根目录 Biome 检查。 | 已修复；最终检查通过。 |
| QA-008 | 中 | 上游 userscript 全量 Node 测试在当前 jsdom harness 中有 20 个 `structuredClone is not defined` 失败（主要是 tab-status 和 responsive surface 用例）；非 tab-status 集合仍有 4 个同类失败。 | 未修改 sibling 上游 dirty 工作树；该问题是测试 harness 未把 `globalThis.structuredClone` 注入 `dom.window`，不是本扩展代码回归。已分别记录全量和排除 tab-status 的结果，避免误报全绿。 | 环境/上游 harness 阻断；需要在上游测试中补 `window.structuredClone = globalThis.structuredClone` 后重跑。 |
| QA-009 | 中 | 上游 0.57.3 的 Archive 恢复路径新增了“内部写入失败后仍向外层暴露 rollback continuation”的补偿语义，扩展此前只做本地数据库回滚。 | 扩展 Archive/PortableBackup 恢复在本地补偿后继续执行错误携带的异步 `rollback()`，失败时保留恢复锁并转为 `UNCERTAIN_SIDE_EFFECT`；新增回归测试。 | 已修复；扩展归档定向回归通过。真实 Drive 凭据和跨设备恢复仍待验证。 |
| QA-010 | 高 | 受限沙箱内的 Playwright fixture 曾在启动阶段因 `listen EPERM` 阻断；允许 loopback 的本机执行后发现 69 项中 54 项首轮通过，剩余失败集中在过期上游指纹、Settings 基线和工具连接竞态。 | 使用受控本机 loopback 重跑并修复工具连接竞态、上游指纹和 Settings 几何；能力开关原生增强与极小流式像素差异保留为独立视觉差分项。 | 大部分真实 Chromium UI/生命周期已通过；完整视觉差分仍待收敛。 |
| QA-011 | 中 | 原生 Provider 在首输出前发生可重试网络/服务错误时，旧 Agent Runtime 没有有限退避重试；流式请求迟迟没有首个进展或中途空闲时也没有统一超时，短暂故障会直接暴露给用户。 | 在 agent-core 增加重试预算、首输出/流空闲超时、AbortSignal 可中断退避和 `retryable` 错误分类；已有正文、思考或工具增量后禁止透明重放；主 Agent 将重试状态投影为 `retrying`。补充临时错误、部分输出、首输出超时和停止退避 4 个回归场景。 | 已修复；agent-core 82/82 通过。真实 Provider 网络、HTTP Retry-After、与上游逐案差分仍待验证。 |
| QA-012 | 中 | 设置 UI 已迁移到 open Shadow Root 后，使用 `document.activeElement` 只能得到 ShadowRoot 宿主；跨 Tab 设置同步可能覆盖正在编辑的字段，页面设置关闭后也可能无法恢复真实触发按钮焦点。 | 设置编辑和页面设置触发器统一使用 `deepActiveElement()`；普通失焦时对 jsdom/浏览器的同元素焦点残留做兼容判断，只在焦点转移到另一个设置编辑器时暂缓外部快照应用；补充 open Shadow Root 脏编辑器回归。 | 已修复；SettingsView 45/45，扩展最终全量 155 文件、1275/1275 通过。 |
| QA-013 | 高 | 上游新增页面自动化/生命周期 Hook 归档校验、SPA 导航中止旧 Hook 和 Apps 归档变化通知，扩展此前只保存本地数据库/设置，规则冲突仍只按 ID 判断。 | Archive v4 现在保存并恢复两类运行时规则，恢复失败时回滚；规则身份改为 `id + origins + paths`；SPA 导航验证 URL、递增 navigation id 并中止旧 Hook；页面规则、Hook 与 Apps 状态变化触发 Archive 自动备份调度。 | 已修复；Archive、page automation、lifecycle hooks 定向回归通过。真实 Chrome/Drive 仍待验证。 |
| QA-014 | 高 | 完全访问开关若依赖缺省来源，会让缺少 provenance 的调用上下文被误判为用户主 Agent，扩大免审批范围。 | Dispatcher 现在要求 `fullAccessEnabled === true`、非只读、`surface === "agent"` 且 `source === "user"`；runtime、remote、system、subagent、page-ui 和缺省来源均保留普通审批。高风险配置/自动化/Hook 写入继续强制 exact-call 审批。 | 已修复；策略、搜索、Agent config、Server config 定向 31/31 通过。 |
| QA-015 | 高 | 生命周期脚本设置页新建记录没有稳定 ID，且保存路由直接写入 UI 原始对象，可能在内容页加载时重复生成身份、丢失时间戳或绕过函数源码/总大小校验。 | 新建 UI 生成符合 schema 的 `hook_*` ID 并写入 `revision: 1`；后台 `settings.lifecycle-hooks.save/load` 统一归一化 `id/name/scope/triggers/source/options/enabled/revision/createdAt/updatedAt`，校验函数表达式、重复 ID、256 KiB 总上限并返回规范化结果。 | 已修复；生命周期/设置/归档定向 72/72，TypeScript 和 WXT 构建通过。 |
| QA-016 | 中 | 自绘设置下拉框的原生 select 只有 `disabled`，缺少测试和辅助技术依赖的 `aria-disabled` 契约。 | `SettingsSelect` 在禁用时同时输出原生 `disabled` 与 `aria-disabled="true"`，保留隐藏原生控件和自绘触发器的键盘/自动化兼容。 | 已修复；Settings 定向测试通过。 |
| QA-017 | 中 | Options 页面没有当前网站时，新建生命周期脚本默认误选“本站”，而扩展页 `chrome-extension://` origin 不符合 Hook 的 HTTP/HTTPS 作用域合同。 | 新建草稿只有收到有效 `siteOrigin` 时才默认“本站”，否则默认“全局”；站点编辑仍保留精确 origin 校验。 | 已修复；生命周期与 Settings 定向 57/57 通过。 |

## UI / 可访问性检查

- 主 Agent、Inline Agent、设置和内部弹窗继续挂在 open Shadow Root；页面高亮、锚点和批注留在 Light DOM。
- Agent 操作指针使用 `aria-hidden="true"`、不可命中指针事件和扩展所有权属性；不会进入页面可访问名称、DOM snapshot 或页面正文。
- SettingsShell 的新开关有可见中文标签、原生 checkbox、即时保存和错误重试路径；设置投影不包含 Provider、Server 或搜索密钥。
- Settings 的高级选项现在持久化到 `showAdvancedSettings`，跨 Tab 同步；原生扩展 fetch 通道明确为固定模式。能力开关仍包含 Chrome 专属权限行，视觉 Oracle 按共享结构与原生增强分层验收。

## 已执行验证

通过：

- `node scripts/audit-upstream-alignment.mjs`
- `node --test scripts/*.test.mjs`（29/29）
- `packages/contracts/node_modules/.bin/vitest run`（5 个文件、49/49 用例）
- `apps/extension/node_modules/.bin/wxt prepare && apps/extension/node_modules/.bin/tsc --noEmit`
- `apps/extension/node_modules/.bin/vitest run src/content/operation-pointer.test.ts src/content/executor.test.ts src/content/runtime.test.ts src/features/settings/public.test.ts src/features/settings/SettingsShell.test.tsx`（55/55）
- `apps/extension/node_modules/.bin/vitest run`（最终数字以本轮命令输出为准）
- `apps/extension/node_modules/.bin/vitest run --maxWorkers=1`（最终 155 个文件、1275/1275 用例通过；并行运行曾出现一次 ChatShell 键盘时序波动，单线程重跑稳定通过）
- 本轮生命周期/设置/归档定向 Vitest：4 个文件、73/73 用例通过；本轮全量 Vitest 为 155 个文件、1275/1275 用例通过。
- `packages/agent-core/node_modules/.bin/vitest run`（8 个文件、82/82 用例）
- `apps/server/node_modules/.bin/vitest run --maxWorkers=1`（沙箱外 8 个文件、49/49 用例通过；沙箱内因 `listen EPERM` 不能监听 loopback）。
- `apps/companion/node_modules/.bin/vitest run --maxWorkers=1`（8 个文件、26/26 用例通过）。
- `apps/extension/node_modules/.bin/wxt build`（构建成功；保留既有 chunk 大小 warning）
- 本轮 `node scripts/audit-upstream-alignment.mjs`、`node scripts/generate-upstream-surface-index.mjs --check`、`node scripts/audit-upstream-source-ledger.mjs --allow-incomplete` 和 `node --test scripts/*.test.mjs`（29/29）均通过；source ledger 当前 61,369 行、94 个区域，严格完整模式仍因 77 个 `unreviewed` 区域拒绝通过。
- 上游 userscript 当前稳定全量 Node 测试结果受 sibling 工作树和 jsdom harness 影响；本轮未修改 sibling 工作树。静态审计以 Client 0.57.5 当前哈希为准，不能把上游测试结果当作扩展双运行时全绿证据。
- `git diff --check`
- 完全访问、搜索和配置同步定向 Vitest：4 个文件、31/31 用例通过。
- `node scripts/generate-upstream-surface-index.mjs --check`、`node scripts/audit-upstream-source-ledger.mjs --allow-incomplete`：通过；账本覆盖 61,369 行，94 个区域（17 个 mapped、77 个 unreviewed）。
- 根目录 `biome check .` 退出码为 0；保留 17 条非阻断 CSS warning，主要是 Shadow UI/隐藏原生控件为隔离宿主样式而使用的 `!important`，以及新增设置样式相对旧规则的 specificity 提示；没有格式、TypeScript 或可访问性 error。

未通过或受环境阻断：

- 根目录 `pnpm` 全量命令：pnpm engine identity 无法验证。
- Server/Remote Control loopback 集成：沙箱 `listen EPERM`。
- 真实 Chromium Playwright：允许 loopback 的本机执行 69 项中 54 项首轮通过；修复指纹、工具竞态和 Settings 几何后，剩余重点为能力开关原生增强的共享结构差异和流式 surface 的极小像素差异。
- 根目录 Biome：已通过；QA-007 中列出的 3 个 E2E 文件格式差异已修复。
- 完整 Settings 视觉 Oracle：capabilities advanced 前置状态不一致。

## 尚未完成的真实验收

1. 真实 Chromium 中验证 Shadow Root 生命周期、BFCache、跨 frame、Service Worker 重启和操作指针在后台 Tab/reduced-motion 下的视觉与命中隔离。
2. 用真实 Google OAuth/Drive 账号验证授权、refresh lock、snapshot/fileId 恢复、配额/取消和跨 provider 恢复。
3. 用允许 loopback 的真实 Server fixture/部署验证 0.20.0 路由、认证、fetch SSRF、Remote Control 和 archive 互操作。
4. 对上游 58 个行为测试逐案运行扩展 runtime，并保存输入、输出、错误码、取消和持久化结果差异。
5. 完成完整视觉差分、source map/多 target 采集以及 Provider 重试的真实网络和双运行时验证。

这些边界已在 [`docs/alignment.md`](docs/alignment.md) 和 [`upgrade.md`](upgrade.md) 中同步，不能用本地测试绿灯替代。
