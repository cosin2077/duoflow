# 权限与安全边界

2026-12-16 按当前实现（0.99.x）核对。这里描述代码边界，不代表真实网站、真实账号或生产环境已完成第三方渗透验收。

## 权限与执行

默认 `<all_urls>`、`document_start` 页面注入是产品选择。Chrome 内部页面和商店不能普通注入；文件 URL 需要单独允许。`debugger` 用于 CDP，`tabs`/`tabGroups`/`webNavigation` 用于文档与标签组管理，`cookies` 用于受控页面 Cookie 工具，`clipboardWrite` 用于离屏剪贴板写入，`tabCapture` + `offscreen` 用于「教我做一遍」录屏与可选的 Vision Stream 截帧，`webRequest` 仅被动读取浏览器 HTTP 事件（无 blocking/auth），`userScripts` 用于受控用户代码；`nativeMessaging` 为可选权限（用于 Native Companion）。完整清单见 [wxt.config.ts](../apps/extension/wxt.config.ts)。

- **Vision Stream（`@opendive/stream`）**：默认关闭（`visionStream.mode = "off"`），零后台截帧开销。开启 `hybrid` 或 `live` 后，离屏文档会在差分与编码前调用页面遮罩接口（`getVisionMasks`）将密码框、支付字段等敏感区域涂黑（fail-closed：遮罩查询失败或文档漂移时拒绝采集帧），瞬态帧仅服务当轮推理，不落入长期对话存储。

- 页面和 content script 不接收 Provider、搜索或 Server 原始凭据；扩展页通过可信来源校验管理设置。
- MAIN world 与网站共处，不是安全隔离沙箱。USER_SCRIPT 特权 broker 校验发送者、文档、Hook/代码 revision 和一次执行 token。
- 工具定义摘要、调用参数、Run、站点和有效期决定授权；工具/代码变更需要重新核验。模型输出和网页文本不能生成有效授权。
- 主 Agent 的 Tools/Skills/System Prompt/Scripts/Memory 写操作可选择“批准并继续”或黄色警示的“本会话允许”。后者仅复用同会话、同源、同工具定义及仍有效审批界面的明确许可；包含不同正文、资源、动作和作用域。切换对话、刷新/关闭审批界面后失效，普通隐藏标签不撤权。每次复用仍预检并签发精确调用 grant、复核文档/租约/取消；其他工具、call_script、Hook、子任务独立审批，没有持久 always。
- `read_only` 阻止业务写入；`guarded` 按风险请求审批；`autonomous` 与用户启用的 full-access 会放宽部分审批。配置/Hook 等显式确认策略和工具专用策略仍由 Dispatcher 执行。
- **权限在 Run 开始时冻结**：Run 启动那一刻读取一次 full-access 等配置并固定，会话内修改只影响之后新建的 Run，当前 Run 不生效。这是防止单个 Run 自我提权的有意设计，不是开关失灵；需要立即生效请结束当前 Run 后再改。
- 中断工具按 `safe/reconcile/never` 恢复。未知外部写入不能因 HTTP 200、模型声称完成或 Run completed 就自动判定成功。
- ask_user/render_ui 仅由本地持久用户任务创建，字段/Tab/按钮采用白名单纯数据；本地动作不授予后续工具权限。显式提交、取消、恢复、Tab和按钮校验可信事件，脚本合成submit和原生requestSubmit不派发答案；提交按任务周期、请求revision与会话租约至多接纳一次。
- 已保存工具回执按内部调用 ID 对账；向模型补投影中断调用还需匹配 Provider 调用 ID 和工具名。缺少内部 ID 时不借用其他任务的同名回执，中断正文与 reasoning 不进入补投影。
- 页面动态工具与 Runtime Plugin 绑定当前文档，持久页面工具需可信扩展 UI 审批并绑定 Origin；导航、撤权、变更代码不能继承未经复核的权力。

## 凭据、内容与导出

凭据保存在可信扩展存储。工具输出、诊断、通知、执行轨迹与备份投影在各自边界脱敏；不能把“有脱敏代码”理解为对任意网站内容的绝对保证。轨迹及 LLM 请求正文录制默认关闭，由用户手动开启；新录制保留聚合响应，不保存逐帧 SSE 或 checkpoint。v3 输入定义在去重前连同外层事件脱敏；导出包含用户内容，应按用户数据处理。

受保护密码输入采用 **Side Panel 直填目标文档（Zero LLM/SW/Storage Exposure）** 架构：用户在 Side Panel 私有封闭密码输入控件中输入后，[protected-fill](../apps/extension/src/platform/protected-fill.ts) 通过 `chrome.tabs.sendMessage(tabId, ..., { frameId, documentId })` 直接将值发往已绑定目标文档的 isolated content script（content script 校验 `sender.id === chrome.runtime.id`），在每次赋值前校验文档身份、唯一密码框与可填写状态，填完即在字段标注 `data-wa-protected-filled="true"`（[redaction.ts](../apps/extension/src/content/redaction.ts) 强制将其视为敏感字段拒绝快照与模型回读）并在 `finally` 中立刻清空双方内存明文。明文不进入 React 持久化状态、不经 Service Worker RPC、不落 IndexedDB、不进入卡片草稿或录制轨迹，模型与后台仅收到 `provided`/`filled` 状态回执；同时协议预留 `ProtectedSecretReferenceSchema` 支持后续接入本地密钥库引用直填，卡片亦保留「去目标页填写」按钮兼容 Chrome Autofill / 1Password。宿主网页不是安全隔离环境，目标网站处理已填写值属于其自身边界。

| 数据通道 | 实际保护 |
| --- | --- |
| Portable Backup schemaVersion 7 | 用户口令、PBKDF2-SHA-256、AES-256-GCM；默认 310,000 次 KDF；排除全局模型/搜索/服务凭据和授权事实 |
| GitHub Encrypted Config Sync | 仅申请 `gist` 最小权限（OAuth Device Flow 或 PAT），客户端 PBKDF2-SHA-256 + AES-256-GCM 加密后上传至私有 Gist（包含 Provider API Key 以便跨设备同步） |
| Archive v5 | 内容 hash、分块/manifest/闭包校验与恢复回滚；不是端到端加密 Portable 包 |
| 旧 Drive Backup | `drive.file`，上传前加密；自动备份口令只保留浏览器 session |
| Apps Drive | 用户选择 limited/full 后分别申请 `drive.file` / `drive`，全盘权限对应 `drive.all_files` |
| HTTP Server Archive | 可信服务保存归档内容；远程使用 HTTPS 与鉴权 |

OAuth 使用 PKCE/state、回调和 scope 绑定；managed broker 与直连授权是不同路径。Drive 既有文件覆盖/删除需 HTTP ETag，缺失时拒绝写入；授权读写串行且校验代际，断开或换账号后的旧回执不能恢复连接。真实 Google 账号的授权、刷新、撤权与跨标签竞争场景建议在部署自有 OAuth Client 后单独完成端到端验收。

## 页面、网络与本机

- DOM/网络记录、页面工具与 fetched content 都是不可信数据。网络观察不记录原始鉴权 Header，URL/请求摘要按规则脱敏。MAIN 不反射未知 Fetch 参数或遍历 XHR 非字符串正文；实际 HTTP 元数据由 Chrome webRequest 按顶层物理文档采集，排除扩展和子 frame 请求。原生日志不猜 Fetch/XHR/SSE 关联，正文只作有界诊断，不进入网络轨迹；文件路径、二进制/流式/超预算内容省略。
- 可信点击通过 CDP Input 生成浏览器事件；这不承诺网站所有交互、权限提示或反自动化条件都可满足。
- HTML 产物默认安全预览；显式运行预览在无同源权限的 sandbox 中执行内联脚本，限制网络、表单、子 frame 和 Worker。
- 浏览器直连抓取路径限制公网 IP literal；域名抓取需要具备 DNS/IP 验证的 Server/Companion transport。Server 逐跳校验与 IP pinning 防止重定向/重绑定进入私网。
- Server 没有鉴权时只允许 localhost/127.0.0.1/::1 监听；远程监听拒绝无鉴权启动。多用户鉴权时数据按租户隔离，显式无效/空鉴权文件不能降级为匿名服务。
- Remote Control WebSocket（`/remote-control/ws`）不在 URL Query 中携带长期静态 Token，浏览器扩展先经带鉴权 Header 的 `POST /remote-control/ws-ticket` 换取 30s 一次性短效票据再升级连接；WS 连接与双向 RPC 严格绑定认证租户与 `clientId`。
- Server 文件操作保护鉴权/环境文件并校验路径与符号链接；VPS 执行默认关闭，使用硬规则、judge 和一次性审批，root 运行受互锁限制。
- Companion 只访问命名允许目录；动态工具通过固定可执行文件与参数、JSON stdin 调用，不走 shell。卸载宿主不删除用户文件根和备份。

## Hook broker

当前支持存储、状态、通知、精确 origin 网络、allowlist 工具调用和有界分块文件。工具调用另经逐次审批与执行前权限复核；网络不携带 Cookie，不任意跟随重定向；取消、超时、导航或撤权终止相关 grant。存储 watch 通过扩展消息端口传播，断连后恢复。

实现入口：[Dispatcher](../apps/extension/src/features/tools/dispatcher.ts)、[Grant](../apps/extension/src/features/tools/grants.ts)、[Hook runtime](../apps/extension/src/features/agent/lifecycle-hook-runtime.ts)、[Server auth](../apps/server/src/auth/auth-tenant.ts)、[Companion router](../apps/companion/src/protocol/router.ts)。

## API Key 存放、云同步与备份边界

Provider API Key、站点覆盖的 API Key、自定义鉴权 Header 以及 GitHub Sync 的访问令牌随设置保存在 `chrome.storage.local`，没有应用层 OS 密钥库静态加密。启用 GitHub Encrypted Config Sync 时，界面默认勾选「记住口令」（`rememberPassphrase = true`）以便一键同步，此时解密口令也会随配置保存在本地 `chrome.storage.local`；如希望口令不落盘，可在同步面板取消勾选「记住口令」改为每次手动输入。可信扩展存储限制网页直接访问，但不等于系统密钥库；请使用独立、最小权限且可撤销的 Key，保护系统账号和浏览器 profile，不要分享包含扩展存储的原始 profile 目录。

`createPortableBackup` 默认剔除 Provider profile 和站点覆盖中的 API Key / 自定义 Header，并清空搜索 Key、Server 用户名、密码、Token 和地址。**当前设置页导出、Drive 和 Companion 备份会显式启用 `includeSiteApiKeys: true`，保留站点覆盖中的 API Key**，但仍剔除全局 Provider profile 凭据、自定义 Header、搜索和 Server 凭据。Portable 包使用用户口令加密；持有口令的人可读取其中保留的站点 Key。

Archive v5 的凭据投影与 Portable 导出不同，且 Archive 本身不提供端到端加密。任意对话、附件、工具变量或用户手写内容中粘贴的 Key 不受设置字段剔除策略保证。分享前应检查导出内容；恢复后被剔除的全局 Provider、搜索和 Server 凭据须在目标浏览器重新配置。

服务端依赖（`fastify`、`zod` 等）持续保持安全版本更新，畸形 URL 与编码路径鉴权回归测试见 `apps/server/test/security/dependency-regressions.test.ts`。
