# Web Assist

> 当前开发状态：扩展已有可构建、可测试的候选实现，但尚未完成与最新上游 Web Assist 的逐行功能和双运行时像素级等价验收。现有测试通过不得解释为“UI/功能 100% 对齐”。

Web Assist 是一个面向知情用户的实验性浏览器级 AI Agent。它以 Chrome Manifest V3
扩展运行，在普通网页中默认注入页面 Agent，并由扩展 Service Worker 管理跨刷新、跨页面和
跨标签页的持久化任务状态。

## 能力

- OpenAI-compatible、Anthropic 与 Gemini 模型接入
- 页面快照、点击、输入、滚动、导航与跨域 frame 执行
- 基于 `chrome.debugger` 的全页截图与高级页面控制
- 动态注册的 MAIN world 页面能力与基于 `chrome.userScripts` 的受控脚本执行
- Side Panel 任务中心、运行恢复、转向、停止与审计轨迹
- 页面选区翻译、批注、站点记忆、产物与加密导入/导出
- Google Drive PKCE 授权、加密备份、恢复与可选自动备份
- 可选 HTTP Server：健康检查、动态工具、抓取、批量抓取、文件读写、Edge TTS、配置同步
- 可选 Native Messaging Companion：受限文件系统、系统 TTS、加密备份与浏览器外能力
- Companion 缺失时自动保留浏览器内功能，并回退到浏览器 TTS

## 开发环境

- Node.js 22+
- pnpm 9.15.9
- Chrome 138+

```bash
pnpm install
pnpm exec playwright install chromium
pnpm build
```

在 `chrome://extensions` 开启开发者模式，选择“加载已解压的扩展程序”，加载：

```text
apps/extension/.output/chrome-mv3
```

打开扩展设置页，添加模型 Provider，并按需配置 AnySearch API Key。密钥只保存在扩展自己的
受信任存储空间，不会发送给页面 content script。扩展默认在 `<all_urls>` 注入；Chrome 内部页面和 Chrome Web Store 不允许
普通扩展注入。

工具栏按钮直接打开或聚焦 Side Panel。页面 Agent 与 Side Panel 只是浏览器级任务的两个界面；
刷新、跨域导航或 MV3 Service Worker 被回收后，扩展会从持久化状态恢复任务并重新绑定当前文档。

在设置页的“HTTP Server”中填入最新 Server 的基础地址，例如
`http://127.0.0.1:8787/web-assist`。扩展会请求其 `/api/health` 和 `/api/tools`，支持
Bearer Token 或 Unicode 用户名/密码 Basic 鉴权；配置同步只上传全局/站点业务设置，
不会上传 Server 地址、Server 鉴权凭据、模型 Provider API Key、AnySearch API Key 或自定义鉴权
Header；只应连接可信本机 Server，远程连接必须使用受保护的 HTTPS 服务。

Server 是独立的 strict TypeScript 应用。构建后至少配置一个鉴权用户再启动：

```bash
pnpm --filter @web-assist/server build
WA_AUTH_USERS='operator|replace-with-password|replace-with-token' \
  pnpm --filter @web-assist/server start
```

也可在 `ROOT/wa_auth_users.env` 中按每行 `username|password|token` 配置多用户，或通过
`WA_AUTH_FILE` 指定鉴权文件。默认监听
`127.0.0.1:8787`；每个用户的归档、文件、任务和执行工作区写入独立租户目录。未配置鉴权时只允许监听本机回环地址；远程监听必须配置鉴权。

## Enhanced Page Control

设置页中的 Enhanced Page Control 会动态注册 MAIN world 页面 API 与网络观察器，并启用
`chrome.userScripts` 脚本能力。关闭后扩展会注销后续注入，并清理已打开页面中的网络代理与页面
API；页面 Agent 本身仍按产品设计常驻。高风险写操作仍需运行级授权。首次使用 `chrome.userScripts` 时，还需在
`chrome://extensions/?id=<扩展 ID>` 为本扩展开启“允许用户脚本”。

HTML 产物默认使用禁止产物脚本的安全预览。用户可显式切换到运行预览；运行预览位于无同源权限的
唯一源 iframe 中，允许内联脚本，但禁止网络连接、表单提交、子 frame、对象和 Worker。

## 页面动态工具

开启 Enhanced Page Control 与 `run_js` 后，页面应用可为当前文档注册临时工具：

```js
window.webAssistAgent.registerTools({
  context: { tenant: "demo" },
  tools: [
    {
      name: "read_app_state",
      description: "读取当前页面应用公开的状态摘要",
      parameters: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      implementation: async (_args, context) => ({ tenant: context.tenant, ready: true }),
    },
  ],
});
```

工具只在当前文档会话中存活，刷新或导航后需要页面重新注册。页面内重复名称默认拒绝，传入
`replace: true` 可替换该页面此前注册的同名工具；扩展内建工具、设置中的自定义工具与 Skill、
HTTP Server 与 Companion 工具始终保留优先级，页面工具不能覆盖它们。页面消息属于不可信输入，所有定义、参数、
返回值、文档身份和授权仍由扩展侧校验。

## Native Companion

Companion 是可选组件。先构建宿主：

```bash
pnpm --filter @web-assist/companion build
```

然后以实际扩展 ID 和明确允许的目录安装到当前 macOS 用户：

```bash
node scripts/install-companion.mjs \
  --extension-id <扩展 ID> \
  --host-bundle apps/companion/dist/index.js \
  --browser chrome \
  --root workspace=/absolute/path/to/workspace \
  --backup-root /absolute/path/to/backups \
  --tools-file /absolute/path/to/companion-tools.json
```

卸载只会删除 Web Assist 的用户级 Native Messaging manifest 与宿主目录：

```bash
node scripts/uninstall-companion.mjs --browser chrome
```

`--browser` 可选 `chrome`、`chrome-for-testing` 或 `chromium`，默认安装到当前用户的 Chrome
Native Messaging 清单目录；卸载非默认目标时应传入安装时相同的 `--browser`。安装脚本不会自行选择文件系统根目录，也不会以管理员权限运行。`--tools-file` 可省略；启用时，
清单中的每个工具必须声明绝对可执行文件、固定参数、JSON Schema、风险和重放策略。Companion
不会通过 shell 执行命令，工具参数只以 JSON 写入子进程标准输入。

## Google Drive 备份

在设置页填写自己的 Google OAuth Client ID 后，可通过 Authorization Code + PKCE 连接 Drive。
扩展仅申请 `drive.file` 范围，只管理自身创建的备份文件。备份在上传前使用用户口令加密；Provider
API Key（含 AnySearch）、自定义鉴权 Header 和备份口令不写入备份。自动备份口令只保存在当前浏览器会话中。

## 验证

```bash
pnpm audit:repo
pnpm check
pnpm typecheck
pnpm test
pnpm build
pnpm test:e2e
```

E2E 使用 Playwright 的 Chrome for Testing 加载真实构建产物，覆盖常驻注入、跨域导航、
Service Worker 恢复、Google Drive、userScripts 授权、CDP 截图、Companion/TTS 回退，以及
隔离 Native Messaging Host 的握手、文件、系统 TTS、加密备份、恢复和撤权链路。

安全边界与权限说明见 [docs/security.md](docs/security.md)，系统设计见
[docs/architecture.md](docs/architecture.md)。`archived/` 仅保存脱敏的早期参考脚本与原始 UI
参考图，不参与构建或运行。
