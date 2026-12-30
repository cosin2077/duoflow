<p align="center">
  <a href="https://duoflow.baserun.link">
    <img src="docs/images/duoflow-hero.png" alt="DuoFlow — Your browser workflow, as a duo." width="860" />
  </a>
</p>

<h1 align="center">DuoFlow</h1>

<p align="center">
  <strong>Human + AI 的浏览器双人搭档工作流（Chrome Manifest V3 原生扩展）</strong><br />
  网页在眼前，搭档在身边 — 教一遍就会、实时改造网页、跨页对比看板、自动翻页导出 CSV、可溯源深度调研与实时语音/视觉流交互。
</p>

<p align="center">
  <a href="https://github.com/cosin2077/duoflow/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/cosin2077/duoflow/ci.yml?branch=main&style=flat-square&label=CI" alt="CI" /></a>
  <a href="https://duoflow.baserun.link"><img src="https://img.shields.io/badge/Website-duoflow.baserun.link-316bfa?style=flat-square" alt="Website" /></a>
  <a href="https://github.com/cosin2077/duoflow/releases"><img src="https://img.shields.io/badge/Releases-GitHub-1c1d1f?style=flat-square" alt="GitHub Releases" /></a>
  <img src="https://img.shields.io/badge/Chrome-138%2B-4285F4?style=flat-square&logo=googlechrome&logoColor=white" alt="Chrome 138+" />
  <a href="https://doi.org/10.5281/zenodo.25746171"><img src="https://img.shields.io/badge/DOI-10.5281%2Fzenodo.25746171-0f62fe?style=flat-square" alt="Zenodo Paper 1 DOI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-16a34a?style=flat-square" alt="MIT License" /></a>
</p>

<p align="center">
  <strong>简体中文</strong> · <a href="README.en.md">English</a> · <a href="https://duoflow.baserun.link">官网与交互演示</a> · <a href="https://duoflow.baserun.link/install/">下载安装包</a> · <a href="docs/getting-started.md">满血配置指南</a> · <a href="docs/usecases.md">使用场景（Use Cases）</a> · <a href="https://github.com/cosin2077/blog/blob/main/posts/01-browser-computer-use-paradigm-shift/README.md">架构演进长文</a>
</p>

> [!TIP]
> **推荐阅读与学术预印本**：
> - **实证系统论文（Zenodo Preprint）**：[*Hybrid Visual-DOM Browser Agents in Native Chrome MV3 Extensions*](https://doi.org/10.5281/zenodo.25746171)（DOI: `10.5281/zenodo.25746171`）
> - **范式转变报告（Zenodo Preprint）**：[*Three Paradigm Shifts in Browser and Computer Use*](https://doi.org/10.5281/zenodo.25746216)（DOI: `10.5281/zenodo.25746216`）
> - **中文复盘长文**：[GitHub Blog 全文](https://github.com/cosin2077/blog/blob/main/posts/01-browser-computer-use-paradigm-shift/README.md) · [微信公众号版](https://mp.weixin.qq.com/s/vv3ZGCOfx0oB8PQTc47NMg)

---

## Omni 实时视频流交互演示（Gemini Live）

在侧栏一键点击 **`Live`** 即可接入 Omni 实时视频流模型（`gemini-live-1` / `@opendive/stream`）：持续以 1 FPS 看屏并自动对密码 / API Key 等敏感输入做 **fail-closed 像素遮罩**（画面中黑色遮挡 + `Masked` 标识），直接识别动态页面异常并执行真实页面操作，且操作后的新画面会即时回传校验。

<p align="center">
  <img src="docs/images/omni-live-demo.gif" alt="DuoFlow Omni Live Vision Stream Demo — clicking Live, streaming masked 1 FPS frames, executing real page actions, and verifying latency drop from 842 ms to 41 ms" width="860" />
</p>

---

## 为什么是 DuoFlow？

大多数浏览器 AI 插件停留在「总结当前页 / 划词翻译 / 侧栏聊天」。**DuoFlow** 是一套原生运行在 Chrome 里的 **Human + AI 双人工作流**：你演示、把关与做决策，AI 在网页旁实时阅读、改造、采集与核验。

| 维度 | 常见浏览器 AI 插件 | DuoFlow |
| --- | --- | --- |
| **重复网页流程** | 每次重新写长 Prompt 或写脆弱脚本 | **教我做一遍**：亲自操作一遍即沉淀为参数化可复用 Skill |
| **改造网页排版/功能** | 无法直接修改目标页面 | **一句话实时改造**：隐藏干扰栏、优化排版、原地注入功能按钮 |
| **多标签页比价/选型** | 输出一坨难读纯文本 | **跨页对比看板**：侧栏直接渲染可筛选、可排序的交互式 HTML 小应用 |
| **无导出按钮的列表** | 手工复制粘贴易错行 | **自动翻页导出 CSV**：自动翻页去重，导出 Excel 直接打开的 UTF-8 CSV |
| **专业研究与决策** | 容易编造数据或张冠李戴 | **`/research` 证据链报告**：多搜索源路由与自动故障切换，证据与论断分离核验，每条结论可点回原文 |
| **实时看屏与语音协作** | 只能截静态图做回合制对话 | **Live 实时视觉流（Gemini Live）**：一键从常规对话切换至连续看屏 + 语音双工交互，支持上下文无缝交接与敏感像素遮罩 |
| **跨会话记忆与复用** | 每次新开会话都从零开始 | **本地长期记忆（`memory-core`）**：基于 BM25 + RRF 的本地记忆索引、冲突消解与沉淀召回，数据留在浏览器本地 |
| **模型与数据归属** | 绑定付费会员、云端留存 | **BYOK 自备模型 + 本地优先**：OpenAI-compatible / Anthropic / Gemini，零遥测，基础使用无需 Server |

---

## 它能做什么：常见使用场景（Use Cases）

以下 5 类典型场景已在欢迎页提供一键示例（侧栏首屏默认内置 4 项高频快速开始模板，均可在设置中自定义增删），方便你直接上手；装上后你也可以直接用自然语言自由组合探索更多用法：

1. **教我做一遍（演示即教学 → 可复用 Skill）**  
   点击输入框的 `⊙ 教我做一遍` 正常操作一遍填工时、提报销或后台筛查流程，DuoFlow 自动提炼语义步骤与可变参数（支持 Hover 菜单、隐藏上传与敏感字段脱敏），下次一句话复用；在默认「按需确认」模式下，最终提交前会停下交给你确认。
2. **一句话改造当前页面（实时 CSS / JS 注入）**  
   隐藏侧边广告与悬浮横幅、拉宽居中正文，或给老旧系统的表格右上角加一个「一键复制为 Markdown 表格」按钮，所见即所得，无需手写油猴脚本。
3. **跨标签页生成交互对比看板**  
   用 `@关联页面` 选中多个候选标签页（比价、租房、竞品、论文），统一提取结构化字段并直接弹出可筛选、可排序、可回跳原页的交互式 HTML 看板。
4. **自动翻页抓取并导出 CSV**  
   面对看得见却故意不提供「导出」按钮的商品列表、后台表格或评论区，自动翻页抓取、按链接去重并生成带 UTF-8 BOM 的 CSV 下载文件。
5. **深度可溯源调研（`/research`）**  
   输入 `/research <主题>` 启动多源核验调研流，证据与结论分离存储核验，每一条判断都绑定可点击回溯的原始来源。

完整示范 Prompt 与前置条件见 [docs/usecases.md](docs/usecases.md)。

---

## 快速开始

### 方式 A：下载预构建安装包（推荐）

1. 前往 **[GitHub Releases](https://github.com/cosin2077/duoflow/releases)** 或官网安装页 **[duoflow.baserun.link/install](https://duoflow.baserun.link/install/)** 下载最新 `DuoFlow-*.zip` 并解压到固定目录（请勿删除该文件夹）。
2. 在 Chrome 地址栏打开 `chrome://extensions`，开启右上角 **开发者模式**。
3. 点击 **加载已解压的扩展程序**，选择解压后的扩展目录。
4. **强烈推荐（解锁完整能力）**：在 `chrome://extensions` 点击 DuoFlow 的 **详情**，开启 **「允许运行用户脚本（Allow User Scripts）」**（如需处理本地 HTML 文件，顺手开启 **「允许访问文件网址」**）。未开启用户脚本时，JS 实时改造网页、`run_js`、自定义 JS 工具与站点钩子将被 Chrome 拦截。
5. 点击扩展图标打开侧边栏或欢迎页 → **设置 → 模型**，填入你的 API Base、API Key 与模型名称（支持 OpenAI-compatible、Anthropic、Gemini），保存后即可开始。

> **如何最大化插件能力？** 全新安装默认已开启「页面源码」与「浏览器跨页控制」并保持安全的「按需确认」模式；在扩展欢迎页或「设置 → 权限与能力」的就绪清单中可一键开启其余推荐权限并配置联网搜索（解锁 `/research`）。完整能力对照表与受限排查见 **[上手与满血配置指南](docs/getting-started.md)**。

### 方式 B：从源码构建

要求 **Node.js 22.18+**、**pnpm 9.15.9** 与 **Chrome 138+**。

```bash
pnpm install --frozen-lockfile
pnpm --filter @duoflow/extension build
```

构建产物位于 `apps/extension/.output/chrome-mv3`，按方式 A 第 2~4 步加载即可。

---

## 公开基准评测（Benchmarks · `v0.101.11`）

DuoFlow 以零站点特化规则、严禁绕过人机验证的原生 MV3 扩展形态，在当前两大主流通用浏览器 Agent 基准上持续进行跨版本验证（`seed=42` 固定分层抽样，详情与可复现数据见 [公开基准评测报告](docs/evals/reports/public-benchmarks-0.101.11.md)）：

| 基准 | 评测形态与样本 | DuoFlow `v0.101.11` | 关键表现 |
| --- | --- | --- | --- |
| **WebArena-Verified** (`v1.2.3`) | 本地自托管确定性沙盒 · Hard 分层 30 题（0 WAF） | **90.0%** `pass@2` / **80.0%** `pass@1`（27/30 · 24/30）¹ | 较基线 `v0.98.9`（46.7%）**+43.3 pp**；Retrieve **100%**、Navigate **100%**、Shopping **90.9%**、Shopping Admin **90.0%**、跨站 **100%**；均耗 **179.5s**（**-18.8%**，0 超时）；KV Cache **92.35%**（未缓存输入 **-29.9%**） |
| **Online-Mind2Web** | 实时公网 136 站点 · 分层 100 题（官方 WebJudge） | **88.3%** `pass@2` / **76.6%** `pass@1`（68/77 · 59/77）² | Easy **96.0%**、Medium **91.4%**、Hard **70.6%**；KV Cache **93.27%**（未缓存输入 **-27.1%**）；原始全量 **68.0%**（68/100）领先公开基线 Claude 3.7 CUA（59.0%）与 Operator（55.0%） |

<sub>¹ WebArena-Verified Hard 30 首轮 `pass@1` 为 24/30（80.0%），对偶发波动/瞬断失败的 6 题独立复跑翻盘 3 题，汇总 `pass@2` 为 27/30（90.0%）；效率与 KV 缓存取首轮全量 30 题统计，完整明细归档于 [WebArena 基线 JSON](docs/evals/baselines/webarena-verified-hard30-0.101.11.json)。</sub>  
<sub>² Online-Mind2Web 已从评测分母中排除 23 题因机房 IP 风控、CAPTCHA、DRM 或地区封禁导致的外部环境不可达任务（非 Agent 能力缺陷）；首轮 `pass@1` 为 59/77（76.6%），独立复跑翻盘 9 题汇总 `pass@2` 为 68/77（88.3%）；完整 100 题原始数据（全量 68/100）归档于 [OM2W 基线 JSON](docs/evals/baselines/online-mind2web-100-0.101.11.json)。</sub>

---

## 隐私、权限与安全边界

- **本地优先，零遥测**：会话记录、摘录、技能与工作区文件默认保存在你的浏览器本地；不内置任何广告、统计或跟踪脚本。
- **三档会话权限**：输入框旁随时切换 **只读** / **按需确认**（默认：普通浏览直接执行，提交、写入与代码执行需你批准） / **自动执行**（主 Agent 可直接执行大多数高风险动作，仍受硬性安全规则与不可绕过的审批约束，如生命周期钩子修改）。
- **直连你选择的模型**：不经第三方中转，API Key 仅保存在本机 Chrome 扩展存储中。

详细架构与安全边界见 [docs/security.md](docs/security.md)、[SECURITY.md](SECURITY.md) 与 [PRIVACY.md](PRIVACY.md)。

---

## 可选进阶组件与云同步

上述全部核心能力均在 Chrome 扩展内独立运行，**无需部署任何服务端**。如需进阶能力可按需启用：

- **GitHub 端到端加密配置同步**：仅申请 `gist` 最小权限（OAuth Device Flow / PAT），客户端 AES-256-GCM 加密后同步配置快照至你的私有 Gist。
- **Live 实时语音/视觉流模式（Gemini Live / `@opendive/stream`）**：默认关闭（`visionStream.mode="off"`），按需在侧栏一键切入连续看屏 + 语音双工交互，支持与常规对话上下文交接、零模型极速动作通道，以及敏感字段采集前 fail-closed 像素遮罩（见 [视觉流架构 RFC](docs/architecture/opendive-visual-stream-rfc.md)）。
- **自托管 Server、Web 管理控制台与内置 MCP Server（`apps/server`）**：提供 Linear 风格 Web 管理控制台（设备目录、在线远控、轨迹诊断与 LLM Payload 检视、Console Evals 可视化与远程派发）、A2A 1.0 协作与设备权限、Fast Path 跨标签远控（`sessionKey` 复用），以及零依赖的 `duoflow-mcp` stdio MCP Server，详见 [apps/server/README.md](apps/server/README.md)。
- **Docker Browser Node（`deploy/browser-node`）**：一键拉起常驻 Chrome + noVNC 人工接管 + Server + MCP 节点，详见 [deploy/browser-node/README.md](deploy/browser-node/README.md)。
- **Native Companion（`apps/companion`）**：经显式授权后连接本机指定目录与本地工具（当前安装脚本支持 macOS），详见 [apps/companion/README.md](apps/companion/README.md)。

---

## 仓库结构与开发命令

```text
apps/
  extension/       # Chrome MV3 扩展主体（WXT + React）
  website/         # 官网静态站与 5 场景交互演示（Vite + TypeScript）
  server/          # 可选独立 Node.js 服务端（Fastify 5 + OpenAPI + duoflow-mcp）
  companion/       # 可选本机 Native Companion
packages/
  agent-core/      # Agent 运行时状态机、工具编排与研究流
  memory-core/     # 本地记忆索引、召回与语义整理核心
  contracts/       # 共享 Zod Schema 与通信协议
  i18n/            # 中英双语词条
  brand/           # 品牌单一真值源
deploy/
  browser-node/    # 常驻 Chrome + noVNC + Server Docker Compose 方案
```

```bash
pnpm dev            # 启动扩展 WXT 本地开发模式
pnpm server:dev     # 启动可选 Server 本地开发模式
pnpm check          # Biome 代码与格式检查
pnpm typecheck      # 全仓 TypeScript 类型检查
pnpm test           # 运行全部单元测试
pnpm build          # 构建全部应用（扩展、官网、服务端、Companion）
pnpm audit:repo     # 仓库凭据与安全审计
pnpm branding:check # 品牌一致性校验
pnpm website:dev    # 启动官网本地开发预览
```

---

## 学术预印本与引用（Preprints & Citation）

DuoFlow 的四层评测体系、同模型 KV Cache 消融、视觉流研究以及 Browser/Computer Use 范式演进分析已以两篇开放获取（CC BY 4.0）预印本形式发布于 Zenodo：

- **Paper 1（系统实证论文）**：Kai Huang (2026). *Hybrid Visual-DOM Browser Agents in Native Chrome MV3 Extensions: An Empirical Study of Evaluation, Prompt Caching, and Visual Streams*. Zenodo, v5.0.0. DOI: [`10.5281/zenodo.25746171`](https://doi.org/10.5281/zenodo.25746171)
- **Paper 2（范式演进长报告）**：Kai Huang (2026). *Three Paradigm Shifts in Browser and Computer Use: From RPA and Code-Act to Omni Multimodal Live Streams*. Zenodo, v5.0.0. DOI: [`10.5281/zenodo.25746216`](https://doi.org/10.5281/zenodo.25746216)

<details>
<summary>展开 BibTeX 引用</summary>

```bibtex
@misc{huang2026duoflow,
  author    = {Huang, Kai},
  title     = {Hybrid Visual-DOM Browser Agents in Native Chrome MV3 Extensions: An Empirical Study of Evaluation, Prompt Caching, and Visual Streams},
  year      = {2026},
  month     = dec,
  publisher = {Zenodo},
  version   = {5.0.0},
  doi       = {10.5281/zenodo.25746171},
  url       = {https://doi.org/10.5281/zenodo.25746171}
}

@misc{huang2026paradigm,
  author    = {Huang, Kai},
  title     = {Three Paradigm Shifts in Browser and Computer Use: From RPA and Code-Act to Omni Multimodal Live Streams},
  year      = {2026},
  month     = dec,
  publisher = {Zenodo},
  version   = {5.0.0},
  doi       = {10.5281/zenodo.25746216},
  url       = {https://doi.org/10.5281/zenodo.25746216}
}
```

</details>

---

## 文档与贡献

- [文档索引](docs/README.md) · [上手与满血配置指南](docs/getting-started.md) · [使用场景（Use Cases）](docs/usecases.md) · [公开基准评测](docs/evals/reports/public-benchmarks-0.101.11.md) · [系统架构](docs/architecture.md) · [安全与权限](docs/security.md) · [隐私政策](PRIVACY.md) · [UI/UX 规范](docs/design/README.md) · [更新日志](CHANGELOG.md)
- 延伸阅读：关于过去一年构建 DuoFlow 的一线工程复盘，以及 Browser / Computer Use 范式演进思考，可阅读万字长文 [《从 RPA、Code-Act 到 Skydive 与 Gemini Live：Browser Use 与 Computer Use 的三次范式转移》](https://github.com/cosin2077/blog/blob/main/posts/01-browser-computer-use-paradigm-shift/README.md)。
- 欢迎通过 [GitHub Issues](https://github.com/cosin2077/duoflow/issues) 反馈问题或提交 PR，贡献前请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md)；安全问题请参阅 [SECURITY.md](SECURITY.md)。
- License: [MIT](LICENSE) · [第三方开源许可声明](THIRD_PARTY_NOTICES.md)
