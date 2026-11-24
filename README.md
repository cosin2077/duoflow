# Web Assist

**就在浏览器里的原生 AI Agent（Chrome Manifest V3 扩展）。**  
不局限于“总结网页”或“划词翻译”——在原生侧边栏里，它可以跟着你演示学技能、一句话实时改造网页、把多个标签页聚合成交互式对比看板、自动翻页抓取去重导出 CSV，并输出每句话都能点回原文的深度调研报告。

🌐 **官网与安装包下载**：[https://web-assist.baserun.link](https://web-assist.baserun.link)  
📦 **当前版本**：`0.95.14` · Chrome 138+ · MIT Open Source  
🔑 **自备模型（BYOK）**：支持 OpenAI-compatible、Anthropic、Gemini 原生协议；基础对话与页面操作**无需部署任何服务端**。

---

## 5 大核心能力

1. **教我做一遍（演示即教学 → 可复用 Skill）**  
   不用写一行自动化脚本。点击输入框的 `⊙ 教我做一遍` 亲自操作一遍重复流程，Agent 自动沉淀为参数化可复用技能；下次一句话触发，提交前自动交给你确认。
2. **一句话改造当前页面（实时 CSS / JS 注入）**  
   隐藏侧边广告与悬浮横幅、拉宽居中正文排版，或给老旧后台表格一键加上「复制为 Markdown」等实用按钮，实时预览，无需手写脚本。
3. **跨标签页生成交互对比看板**  
   用 `@关联页面` 选中多个比价、选型或竞品标签页，一键提取核心字段并在侧栏直接渲染可筛选、可排序的交互式 HTML 看板。
4. **自动翻页抓取并导出 CSV**  
   专治“网页看得见数据却没有导出按钮”——自动翻页抓取、按链接去重，导出带 UTF-8 BOM 的 Excel 可直接打开的 CSV 文件。
5. **深度可溯源调研（`/research`）**  
   多源深挖、证据与论断分离核验，输出的每一条结论都能点回原始来源，减少 AI 幻觉与张冠李戴。

更多场景与示范 Prompt 见 [docs/usecases.md](docs/usecases.md)。

---

## 快速开始

### 方式 A：直接下载预构建安装包（推荐）

1. 访问官网安装页 [https://web-assist.baserun.link/install/](https://web-assist.baserun.link/install/) 下载最新 `Web-Assist-*.zip` 并解压到固定目录。
2. 打开 Chrome 地址栏输入 `chrome://extensions`，开启右上角 **开发者模式**。
3. 点击 **加载已解压的扩展程序**，选择解压后的扩展目录。
4. 点击扩展图标打开侧边栏 → **设置 → 模型**，填入你的 API Base、API Key 与模型名称即可开始（首屏「快速开始」已内置上述 5 大高光入口）。

### 方式 B：从源码构建

要求 **Node.js 22.18+** 与 **pnpm 9.15.9**。

```bash
pnpm install --frozen-lockfile
pnpm --filter @web-assist/extension build
```

构建产物位于 `apps/extension/.output/chrome-mv3`，按上述步骤在 Chrome 中加载即可。

---

## 权限、隐私与安全边界

- **本地优先**：对话记录、摘录、技能草稿与工作区文件默认保存在你的浏览器本地；调用模型时仅向你自行配置的 Provider 发送必要上下文。
- **三档会话权限**：输入框旁随时切换 **只读** / **按需确认**（默认：普通浏览直接执行，提交、写入与代码执行需人工确认） / **自动执行**（仍保留高风险强制确认）。
- **无第三方追踪**：扩展与官网均不包含广告、分析脚本或跟踪 Cookie。

详细安全边界与数据流见 [docs/security.md](docs/security.md) 与 [SECURITY.md](SECURITY.md)。

---

## 可选进阶组件

基础聊天、页面读写、演示学技能、跨页看板与本地 CSV 导出均可在扩展内独立完成。如需进一步扩展能力，可按需部署：

- **自托管 Server（`apps/server`）**：提供可选的远程工具、归档存储与 Remote Control WebSocket 复用通道，详见 [apps/server/README.md](apps/server/README.md)。
- **Native Companion（`apps/companion`）**：经显式授权后访问本机指定目录与本地工具。

---

## 仓库结构与开发命令

```text
apps/
  extension/    # Chrome MV3 扩展主体（WXT + React）
  website/      # 官方静态站与交互演示（Vite + TypeScript）
  server/       # 可选独立 Node.js 服务端
  companion/    # 可选本机 Native Companion
packages/
  agent-core/   # Agent 运行时、工具编排与研究流
  contracts/    # 共享 Zod Schema 与通信协议
  i18n/         # 中英双语词条
  brand/        # 品牌常量
```

常用开发与验证命令：

```bash
pnpm check        # Biome 代码检查
pnpm typecheck    # 全仓 TypeScript 类型检查
pnpm test         # 运行全部单元测试
pnpm build        # 构建全部应用（扩展、官网、服务端、Companion）
pnpm website:dev  # 启动官网本地预览
```

---

## 文档与贡献

- [文档索引](docs/README.md) · [发布级 Use Cases](docs/usecases.md) · [系统架构](docs/architecture.md) · [安全与权限](docs/security.md) · [UI/UX 规范](docs/design/README.md)
- 欢迎提 Issue 或 PR，提交前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md)。
- License: [MIT](LICENSE)
