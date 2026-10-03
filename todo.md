---

本项目原本是 tampermonkey 油猴的一个脚本。目前需要重构为 chrome 扩展程序。
请帮我从头设计考虑这个项目。
包括但不限于从一开始的 chrome 脚手架、技术栈选型、功能全面重构、更改，chrome 扩展功能增强等。
完成重构后，仅把必要的资源保存到 archived 文件夹，文档稍微提及，清理相关迁移痕迹，其余地方不要有相关提及，以及兼容等逻辑。 todo.md 保留。
最好先方方面面考虑、讨论清楚了，写下文档后再开始执行。

---
貌似chrome 扩展程序有很多方法能绕过 CSP 限制， 从而达到对页面的更多 `掌控`？有必要开发一个这个功能，明确通知用户此功能，以及危险性，勾选后开启。
---
那么当前服务，完全可以有 server 端了吧？并且 server 端应该比 @archived/tampermonkey.web-assist.server.js 强大、丰富很多，可以实现之前 archived/tampermonkey.web-assist.server.js 没有、不能实现的很多功能了
---
- todo.md 不用删除
---
- chrome.tabs 扩展API 应该能支持很多操作 tab 的动作吧？
- chrome 扩展能能看、并且管理页面所有的 html、js、css 源码？
- chrome 扩展应该能跳过浏览器的 event.isTrusted 检查吧
- 考虑：扩展版再迁移到 Shadow DOM：
 主 Agent、Inline Agent、设置和内部弹窗统一放入一个 open Shadow Root；
 页面高亮、锚点仍保留在 Light DOM；
 通过统一的 $ui() 查询函数替代目前大量 document.getElementById()；
 这样可以真正阻断宿主页面 CSS，而不是继续依赖选择器前缀和 !important。

结合上述，以及 chrome 更开放的 API。
全面对齐：@../web-assist-server/userscript/tampermonkey.web-assist.js 、@../web-assist-server 等 web-assist 相关功能。

不止UI 要 100% 对齐，还需要功能100% 对齐，并且考虑到本项目是基于 chrome 扩展的，相应升级、能实现的更好、更强大的功能也要考虑实现，并且记录到 [upgrade.md](/Users/conan/Desktop/conan-work/web-assist/upgrade.md)
---

## 当前续接状态（2026-10-03）

- 上游 `../web-assist-server` 当前 `main`/`origin/main` 均为干净提交 `faca17bf`，Client `0.73.2`、Server `0.22.0`；扩展 package、runtime 和 MV3 manifest 均已同步 `0.73.2`。
- Agent 分支现在按历史工具结果和本地 `sourceRef` 携带文件：只复制分支点前引用的会话工作区文件，生成新 `fileRef` 并清理父工作区游标；历史不可变版本、当前路径版本、其他会话隔离和发布失败回滚均有 Workflow 回归。详见 [`upgrade.md`](upgrade.md) 与 [`qa.md`](qa.md)。
- Server endpoint/document 远控恢复、详细 SSE 轨迹开关和执行轨迹恢复去重已接入；会话进度、纯文本回复与工具轨迹布局已按当前上游修正。可选 `trajectoryDetailedSse` 默认关闭，整次 Run 耗时保留在展开详情。
- Annotation V3 分组详情卡、同组失败项顺序重试当前已有实现和隔离 Chromium 回归；分支 FileSystem 复制校验 chunk 与完整文件 SHA-256，并在事务内 fail closed。最近 Extension 全量 Vitest 为 208 个文件、1,774/1,774；Agent Core 本轮全量为 179/179；完整隔离 Chromium E2E 最近为 84/84，最近锚点定向复跑为 2/2。Provider / ReasoningBank 改动后的 WXT prepare、类型检查和 MV3 构建均已通过，详见 [`qa.md`](qa.md)。
- 跨运行时 Oracle 覆盖分支文件和 FileSystem 创建/读取/追加/列表/搜索/revision 冲突；修正行范围末尾换行的 `endLine`，补齐逐项搜索结果、大小写折叠、`fileRef` 搜索和游标续页。FileSystem `list` 已按上游实现直接子项默认、目录项和 fileRef 授权过滤；扩展文件管理 UI 仍显示扁平文件列表。分支旧 `fileRef`、列表总数及搜索预算/预览保留已记录的原生语义。上游完整 Userscript 套件为 2,008 通过、1 跳过、0 失败；它不等于 70 个行为测试文件已完成逐项双运行时差分。
- 上游工具注册回归已改为读取固定基线的 63 个工具名与 schema；缺失定义会失败，不再依赖过期的手写列表或静默略过。`complete-tools.test.ts` 63/63；Extension TypeScript、改动文件 Biome 检查通过。
- 续审 Lifecycle Hooks 与会话锚点区域，补齐上游符号、本地模块和测试路径；Lifecycle Hooks 定向 57/57，研究锚点及 Annotation V3 定向回归见 [`qa.md`](qa.md)。扩展 IndexedDB 保留研究锚点，不沿用上游 20 条内存投影上限。
- 本轮补齐 Inline 锚点 hover/focus 操作条、原文附近继续对话，以及确认后原子删除会话和锚点；运行中的 Run 会先停止并等待终态，失败时保留记录。定向 Vitest 7/7、TypeScript、Biome、MV3 build 及隔离 Chromium 1/1 已通过，细节见 [`upgrade.md`](upgrade.md) 与 [`qa.md`](qa.md)。
- Agent Core Provider 恢复现区分首个有效事件超时（最多重试 2 次）、首事件后无输出超时（最多重试 1 次）和有输出后的空闲超时（中止且不重放）；HTTP `Retry-After`、网关诊断和预算门槛已有 10 项函数级双运行时对照。OpenAI-compatible choices 后 clean EOF 现保留 `gateway_stream_terminated`、HTTP/provider/request ID/content-type/event/正文字符诊断；role-only EOF 在预输出时恢复，已输出正文则不重放。流内网关错误和 SSE 后追加 JSON 错误保留外层字段并脱敏已配置凭据。OpenAI-compatible 消息序列化、reasoning delta、usage 与 finish reason 直接 Oracle **29/29**；Conversation usage counter 对照 6/6；Agent Core 全量 **179/179**。Provider 改动后的扩展回归与构建复验见 [`qa.md`](qa.md)。完整 Provider framing / retry-delay 组合差分仍未完成。
- `reasoning-bank` 失败反思有 24 类门控 Oracle，并对照最近 12 条历史投影；已修复空错误仍触发 Provider，以及 Prompt 额外包含隐藏 reasoning、分隔和截断方式不同两处差异。定向 `failure-reflection.test.ts` 7/7 通过；其他 Prompt、模型生成和记忆语义仍待逐项双运行时差分。
- 续审 `verification-tools`：`verify_html`/`verify_js` 按上游拒绝缺失/空白输入、限制 500,000 字符，并将默认 sandbox 收集窗口设为 HTML 5 秒、JS 8 秒；单次 timeout 仍可调整。静态/隔离渲染、运行时事件、视觉截图和其他环境行为仍未逐项差分，source ledger 保持 `mapped`。
- 本轮继续修正 sandbox 收集时序：HTML load 后静默收集 800ms；JS 每 400ms 检查并在错误检查点返回。Acorn 的 JS 静态解析改为 FunctionBody 上下文，对齐 `new Function` 对顶层 `return`/`new.target` 的接受行为，后续 `<script>` sandbox 仍决定最终有效性。验证见 [`qa.md`](qa.md)；更广 parser/异步事件和双运行时差分仍待完成。
- 续审 `conversation-list`：正文搜索现 debounce 180ms、每 12 个会话让出事件循环并取消过期查询；列表每批渲染 100 行并可加载后续页。扩展保留全部搜索命中。ChatShell 定向回归 86/86；该区域仍为 `mapped`，完整搜索排序和菜单 UI 尚未逐项差分。
- Source ledger / surface index 对应当前稳定快照：80,483 行、39 文件、92 区域，源码行覆盖率 100%；Client 52 `mapped`、1 `oracle-verified`、3 `native-upgrade-verified`、0 `unreviewed`，仍有 52 个区域缺少逐项行为差分证据。映射与行覆盖率不代表行为等价。
- 当前尚需：完成剩余上游行为测试的逐项双运行时差分；真实 Chrome Worker 生命周期、OOPIF/设备、生产 Server 与 OAuth/Drive 验收。Source ledger 仍有 52 个区域缺少完整行为差分证据。最新本机测试结果见 [`qa.md`](qa.md)。
