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
- `bookmarks`、`downloads`、`history`：可选权限，相关功能使用时才请求。

Chrome 禁止扩展注入内部页面及 Chrome Web Store。这些限制不会被绕过。

## 信任边界

- 页面和 content script 不接收模型 API Key。
- Provider 设置只允许受信任的扩展页面读写。
- 模型不能自行生成授权。高风险工具调用必须绑定站点、运行、能力、有效期和重放策略。
- 密码字段、凭据形态数据、诊断包和 CDP 数据在边界处进行脱敏。
- 动态代码不在扩展页或 Service Worker 中使用 `eval`；它只通过 `chrome.userScripts` 执行。
- Companion 消息通过共享 Zod schema 验证，标准输出仅用于 Native Messaging 协议帧。

## 数据

设置保存在 `chrome.storage.local`，运行、消息、批注和产物保存在扩展来源的 IndexedDB。加密导出
使用 PBKDF2-SHA-256（310,000 次迭代）派生密钥和 AES-256-GCM 认证加密。备份会排除 Provider
API Key 与自定义鉴权 Header。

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

## Native Companion

Companion 只允许访问安装时配置的文件系统根目录，并验证规范化后的路径仍位于根目录内。不要把
主目录、磁盘根目录或包含大量敏感数据的目录作为允许根。Companion 缺失或断开时，扩展功能继续
运行；`auto` TTS 模式回退到浏览器语音。

## Provider 风险

发送给模型或搜索 Provider 的页面内容受相应服务的 API 条款与数据策略约束。不要向不可信 Provider
发送私密页面、账号数据、医疗信息、财务信息或企业内部内容。生产使用前应配置独立、可撤销、最小
额度的 API Key。

## 凭据与报告

仓库通过 `pnpm audit:repo` 扫描当前文件和所有可达 Git 历史中的高风险凭据形态。发现凭据泄露时：

1. 立即在服务商处撤销或轮换凭据。
2. 从当前文件和所有可达 Git 历史中清除它。
3. 运行完整审计和测试后再分发仓库或构建产物。

安全问题应附带最小复现、受影响版本、能力边界和脱敏日志，不要在报告中粘贴真实密钥或私人页面
内容。
