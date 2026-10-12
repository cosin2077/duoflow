# Web Assist

基于 `../web-assist-server` 演进的 Chrome Manifest V3 扩展：保留上游网页 Agent 的产品能力，用浏览器级任务、原生权限、跨页存储和 CDP 扩展能力。

**当前阶段（2026-10-12）：以全量功能对齐和原生升级实现为主。** 新增任务按钮运行/审批外观、新会话权限记忆、普通翻译正文流及翻译卡排版；设置保留原生Shadow DOM隔离。基线 Client 0.79.12 / Server 0.23.0（b84e93b）；74个上游工具均有对应入口，17个产品模块的实现与缺口统一维护在[功能对齐清单](docs/alignment.md)。新增0.79.8站点favicon状态角标、审批/待回复标题提示及并行任务结果汇总。已补反思日志、会话权限、统一工具预检/动态审批、Drive回收与恢复授权及通用图片资产交付。已接通Apps冻结审批预览、精确参数授权及通用截图结果；脚本注册补停止/失租约清理。已继续逐项比对74工具参数合同，修正配置、只读读取和分页归档缺口。52个待验收区域属于证据缺口，不等同52项未实现功能；当前验证记录见[qa.md](qa.md)。

## 本地运行

要求 Node.js 22+、pnpm 9.15.9、Chrome 138+。

```bash
pnpm install --frozen-lockfile
pnpm --filter @web-assist/extension build
```

在 `chrome://extensions` 开启开发者模式，加载 `apps/extension/.output/chrome-mv3`。工具栏按钮打开 Side Panel；在设置中添加模型地址、模型名和凭据，再打开普通 HTTP(S) 页面使用页面 Agent。开发模式运行 `pnpm --filter @web-assist/extension dev`。

真实 LLM 线上测试可使用以下 OpenAI-compatible 配置：

```text
https://run-aigate.ioplus.tech/openai/v1
aigate
web-assist-real-llm-test:123
```

模型支持 OpenAI-compatible、Anthropic、Gemini；基础聊天、网页读取和操作不要求启动 Server 或 Companion。搜索需要配置搜索服务。默认在 `<all_urls>` 的受支持页面注入，Chrome 内部页面和商店页面受浏览器限制；`file://` 另需允许文件网址访问。

Enhanced Page Control、脚本执行、远程控制和本机能力按设置启用。使用用户脚本还需在扩展详情中打开“允许用户脚本”。中断自动恢复默认关闭；用户停止的会话保持冻结，不确定写入不会自动重放。

## 可选组件

### 官网 Web App

官网在 `apps/website` 独立实现，包含中英文首页、交互演示、安装下载和法律页面。

```bash
pnpm website:dev
pnpm website:release
```

开发地址为 `http://127.0.0.1:4321/`；正式发布包生成到 `apps/website/release/`。运行与 germany 替换方案见 [官网 README](apps/website/README.md)。

### HTTP Server

```bash
pnpm --filter @web-assist/server build
WA_AUTH_USERS='operator|replace-with-password|replace-with-token' \
  pnpm --filter @web-assist/server start
```

扩展连接地址填 `http://127.0.0.1:8787/web-assist`，API 根为 `/web-assist/api`。支持抓取、文件、Archive v5、远程任务、Edge TTS，以及按配置启用的 OAuth broker/VPS。远程监听必须配置鉴权；无鉴权仅允许回环监听。配置与部署说明见 [Server README](apps/server/README.md)。

当前 Server 不提供旧 `/config`、`/state`、`/conversations` 或 Agent Home `/storage/*` 合同。请用归档中心完成对应备份操作。

### Native Companion

```bash
pnpm --filter @web-assist/companion build
node scripts/install-companion.mjs \
  --extension-id <实际扩展ID> \
  --host-bundle apps/companion/dist/index.js \
  --browser chrome \
  --root workspace=/absolute/path/to/workspace \
  --backup-root /absolute/path/to/backups
```

安装脚本面向当前 macOS 用户；允许目录必须显式指定。可选 `--tools-file /absolute/path/to/tools.json` 加载受控动态工具；`--browser` 还可选 `chromium`、`chrome-for-testing`。卸载使用 `node scripts/uninstall-companion.mjs --browser chrome`，保留用户目录和备份。缺少 Companion 时浏览器内功能仍可用，TTS 可回退到浏览器。

### 备份与 Drive

本地/旧 Drive/Companion 的 Portable Backup v6 使用口令加密；Archive v5 是另一套分块互操作协议，不能把二者混称为“全部加密备份”。旧 Drive 备份申请 `drive.file`；Apps 的 Drive 全盘管理在用户选择后申请 `drive`。详见 [数据架构](docs/architecture.md) 和 [权限边界](docs/security.md)。

## 检查入口

```bash
pnpm check
pnpm typecheck
pnpm test
pnpm build
pnpm audit:repo
pnpm audit:upstream
pnpm audit:upstream:index
pnpm audit:source-ledger:progress
pnpm audit:server-parity
```

浏览器测试另需 `pnpm --filter @web-assist/extension exec playwright install chromium`，然后运行 `pnpm test:e2e`。对齐检查及部分 Oracle 测试依赖相邻的 `../web-assist-server`；生产构建不依赖它。严格账本检查 `pnpm audit:source-ledger` 只有证据缺口清零后才应通过。

## 文档

- [文档索引与维护规则](docs/README.md)
- [对齐清单、差异与验收条件](docs/alignment.md)
- [架构](docs/architecture.md)、[安全边界](docs/security.md)
- [当前待办](todo.md)、[原生增强](upgrade.md)、[验证记录](qa.md)
- [Kimi 研究与后续路线](docs/research/kimi.md)

`archived/` 保留早期参考材料，不参与运行。唯一当前上游为 `../web-assist-server`。
