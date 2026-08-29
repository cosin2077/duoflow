# Web Assist Security

Web Assist 能读取和操作用户打开的网页，并可调用用户配置的模型服务。它是面向知情用户的实验性
工具，不应在不了解权限含义的情况下安装。

## 权限

- `<all_urls>`：默认注入页面 Agent，并允许模型 Provider 与搜索 Provider 请求。
- `tabs`、`webNavigation`、`scripting`：跨导航、标签页和 frame 管理页面任务。
- `debugger`：按工具调用临时附加 CDP，用于截图和高级页面控制；空闲后释放。
- `identity`：通过 `launchWebAuthFlow` 完成 Google Drive OAuth 2.0 PKCE 授权。
- `userScripts`：仅在用户启用 Enhanced Page Control 后执行用户脚本。
- `storage`、`unlimitedStorage`：保存设置、运行记录、批注和产物。
- `nativeMessaging`：可选权限，只在用户连接 Companion 时请求。
- `downloads`：用于 Agent 生成的明确下载操作；`bookmarks`、`history` 是按需请求的可选权限。

Chrome 禁止扩展注入内部页面及 Chrome Web Store。这些限制不会被绕过。

## 信任边界

- 页面和 content script 不接收模型、AnySearch 或 Server API Key。
- Provider 设置只允许受信任的扩展页面读写。
- 模型不能自行生成授权。高风险工具调用必须绑定站点、运行、能力、有效期和重放策略。
- 密码字段、凭据形态数据、诊断包和 CDP 数据在边界处进行脱敏。
- 动态代码不在扩展页或 Service Worker 中使用 `eval`；它只通过 `chrome.userScripts` 执行。
- 页面通过 `window.postMessage` 提供的动态工具和执行结果一律视为不可信输入。扩展校验工具 schema、
  当前 `documentId`、名称冲突、参数和返回结构，并把页面工具固定标记为 critical、不可重放能力。
- 页面 Runtime Plugin 默认关闭；它与 Enhanced Page Control、`run_js` 分别授权，三者必须同时开启。
  注册与注销还会校验当前标签页、`documentId`、Origin 和 Agent 会话，页面不能把订阅送入其他会话。
- Companion 消息通过共享 Zod schema 验证，标准输出仅用于 Native Messaging 协议帧。

## 数据

设置保存在 `chrome.storage.local`，运行、消息、批注和产物保存在扩展来源的 IndexedDB。加密导出
使用 PBKDF2-SHA-256（310,000 次迭代）派生密钥和 AES-256-GCM 认证加密。备份会排除 Provider
API Key、AnySearch API Key 与自定义鉴权 Header。

Google Drive 使用 Authorization Code + PKCE，并校验回调地址与 `state`。扩展仅申请
`drive.file` 范围，OAuth 令牌保存在受信任的 `chrome.storage.local`；自动备份口令只保存在
`chrome.storage.session`，浏览器会话结束后需要重新输入。加密在上传前完成，Google Drive 不会
获得明文备份或备份口令。

卸载扩展会由 Chrome 管理扩展存储的删除。Native Companion 的文件由用户级安装目录和用户明确
选择的根目录承载；卸载脚本不会删除已选择根目录中的用户数据或备份。

## Enhanced Page Control

MAIN world 代码与页面共享 JavaScript 环境，可能读取页面状态、修改应用行为或触发站点操作。
CDP 能观察比普通 content script 更广的页面数据。仅在理解脚本来源、目标站点和操作影响时启用，
并在运行轨迹中核对授权与工具结果。

MAIN world 脚本不是默认清单 content script。只有 Enhanced Page Control 与 `run_js` 同时开启时，
后台才通过 `chrome.scripting.registerContentScripts` 动态注册，并补注入当前已打开页面；关闭后会
注销脚本并调用页面内清理句柄，恢复仍由扩展持有的原始网络对象。页面 Agent 的隔离 world 常驻
注入与此开关相互独立。

MAIN world 观察器会记录 fetch、XHR、WebSocket、EventSource、用户点击和 DOM 变化，供
`network_log` 查询。它不采集原始请求 Header；URL、JSON 请求体和响应摘要在进入 content bridge
前强制脱敏，Cookie、Authorization、API Key、令牌及凭据形态字段不会作为原值返回。页面可以伪造
自己的应用事件，因此日志是辅助观察，不是可信审计来源。

HTML 产物默认使用禁止产物脚本的安全预览。显式“运行预览”只在无 `allow-same-origin` 的 sandbox
iframe 中允许内联脚本，并通过 CSP 禁止网络、表单、子 frame、对象和 Worker；它不是页面主世界
执行入口，也不能访问扩展页面或父页面 DOM。

## HTTP Server

HTTP Server 连接配置只在受信任的扩展设置页和 Service Worker 中使用。请求目标由用户显式填写，
只支持 Bearer Token 和 UTF-8 Basic；Server 未配置鉴权时拒绝启动。鉴权失败会清除当前运行时
连接状态，不会把凭据放入工具观察、页面消息、通知或诊断导出。Server 默认绑定
`127.0.0.1`，远程部署必须使用 HTTPS。

配置同步严格剥离 Server URL、鉴权模式、用户名、密码和 Token，以及模型 Provider API Key、
AnySearch API Key 和自定义鉴权 Header；其余业务设置按用户明确点击的同步/恢复操作传输到 Server
的 `config` 文件。Server 配置文件不是扩展的加密备份格式。只应同步到可信本机 Server；远程连接
必须使用受保护的 HTTPS 服务并严格限制 root 文件权限。Server 自行管理 root、配置文件权限和
鉴权用户，按用户及 Origin 隔离配置、状态和会话目录；扩展不绕过其路径边界。

Server 的抓取、文件读写和 TTS 都通过 `/api` 端点执行；扩展不把 Server 请求伪装成页面请求，
也不携带页面 Cookie。公网抓取拒绝本机、私网、保留地址和 URL 凭据；域名的全部解析结果通过校验后，
实际连接固定到其中已验证的 IP，避免请求阶段重新解析造成 DNS rebinding。最多 5 次重定向，且每一跳
都重新校验协议、凭据、DNS 和 IP。响应按字节截断并显式标记。文件访问按认证用户隔离，读取按
realpath 校验，写入拒绝目标符号链接及父目录符号链接逃逸；鉴权文件被视为敏感文件并显式禁止访问。
公网内容本身仍可能恶意，使用时应限制 Server root 和鉴权范围。

扩展内的 `fetch_url` 与 `download_file` 不自行信任 hostname，只允许明确的公网 IP literal；域名抓取必须交给 Server 或 Companion 的 DNS/IP 校验边界。`search_magnet` 固定走已配置 Server 的 `/fetch`，未配置时失败关闭，不回退为无法抵御 DNS rebinding 的浏览器 hostname 请求。

## Native Companion

Companion 只允许访问安装时配置的文件系统根目录，并验证规范化后的路径仍位于根目录内。不要把
主目录、磁盘根目录或包含大量敏感数据的目录作为允许根。Companion 缺失或断开时，扩展功能继续
运行；`auto` TTS 模式回退到浏览器语音。
公开 HTTP 能力只接受 HTTP(S) URL，拒绝 URL 凭据、loopback/私网/链路本地地址、DNS 解析到私网的
主机和重定向，并对单次响应和批量请求设置字节与数量上限。它不携带浏览器 Cookie 或 Provider
凭据。

## Provider 风险

发送给模型或搜索 Provider 的页面内容受相应服务的 API 条款与数据策略约束。不要向不可信 Provider
发送私密页面、账号数据、医疗信息、财务信息或企业内部内容。生产使用前应配置独立、可撤销、最小
额度的 API Key。

`spawn_sub_agent` 只获得只读页面、搜索和提取工具，不能点击、输入、修改页面、执行脚本或继续派生；
每次调用限制为 1-50 轮及 30-900 秒。`open_tab` 会创建新的后台标签页并运行独立 Agent，属于高风险
浏览器写操作；任务信封与结果回填持久化且幂等，成功时可按调用参数关闭标签页，失败时保留现场。
后台页面返回的内容仍是不可信网页输入，以不可编辑的用户上下文写入源会话，不能伪装成模型回答。

## 凭据与报告

仓库通过 `pnpm audit:repo` 扫描当前文件和所有可达 Git 历史中的高风险凭据形态。发现凭据泄露时：

1. 立即在服务商处撤销或轮换凭据。
2. 从当前文件和所有可达 Git 历史中清除它。
3. 运行完整审计和测试后再分发仓库或构建产物。

安全问题应附带最小复现、受影响版本、能力边界和脱敏日志，不要在报告中粘贴真实密钥或私人页面
内容。
