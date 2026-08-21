# Web Assist

Web Assist 是一个面向知情用户的实验性浏览器级 AI Agent。它以 Chrome Manifest V3
扩展运行，在普通网页中默认注入页面 Agent，并由扩展 Service Worker 管理跨刷新、跨页面和
跨标签页的持久化任务状态。

## 能力

- OpenAI-compatible、Anthropic 与 Gemini 模型接入
- 页面快照、点击、输入、滚动、导航与跨域 frame 执行
- 基于 `chrome.debugger` 的全页截图与高级页面控制
- 基于 `chrome.userScripts` 的受控 MAIN/USER_SCRIPT world 执行
- Side Panel 任务中心、运行恢复、转向、停止与审计轨迹
- 页面选区翻译、批注、站点记忆、产物与加密导入/导出
- Google Drive PKCE 授权、加密备份、恢复与可选自动备份
- 可选 Native Messaging Companion：受限文件系统、系统 TTS 与本地备份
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

打开扩展设置页，添加模型 Provider。API Key 只保存在扩展自己的存储空间，不会发送给页面
content script。扩展默认在 `<all_urls>` 注入；Chrome 内部页面和 Chrome Web Store 不允许
普通扩展注入。

工具栏按钮直接打开或聚焦 Side Panel。页面 Agent 与 Side Panel 只是浏览器级任务的两个界面；
刷新、跨域导航或 MV3 Service Worker 被回收后，扩展会从持久化状态恢复任务并重新绑定当前文档。

## Enhanced Page Control

设置页中的 Enhanced Page Control 会启用 MAIN world、`chrome.userScripts` 与 CDP 能力。
启用前需要确认风险；MAIN world 写操作仍需运行级授权。首次使用 `chrome.userScripts` 时，还需在
`chrome://extensions/?id=<扩展 ID>` 为本扩展开启“允许用户脚本”。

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
  --root workspace=/absolute/path/to/workspace \
  --backup-root /absolute/path/to/backups
```

卸载只会删除 Web Assist 的用户级 Native Messaging manifest 与宿主目录：

```bash
node scripts/uninstall-companion.mjs
```

安装脚本不会自行选择文件系统根目录，也不会以管理员权限运行。

## Google Drive 备份

在设置页填写自己的 Google OAuth Client ID 后，可通过 Authorization Code + PKCE 连接 Drive。
扩展仅申请 `drive.file` 范围，只管理自身创建的备份文件。备份在上传前使用用户口令加密；Provider
API Key、自定义鉴权 Header 和备份口令不写入备份。自动备份口令只保存在当前浏览器会话中。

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
Service Worker 恢复、Google Drive、userScripts 授权、CDP 截图以及 Companion/TTS 回退。

安全边界与权限说明见 [docs/security.md](docs/security.md)，系统设计见
[docs/architecture.md](docs/architecture.md)。`archived/` 仅保存脱敏的早期参考脚本与原始 UI
参考图，不参与构建或运行。
