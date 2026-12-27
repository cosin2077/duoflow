# 文档索引

| 文档 | 说明 |
| --- | --- |
| [README](../README.md) | 项目介绍、快速安装与开发命令 |
| [上手与满血配置指南](getting-started.md) | 浏览器关键开关（允许运行用户脚本等）、能力对照表与受限排查 |
| [常见使用场景（Use Cases）](usecases.md) | 5 个常见使用场景、示范 Prompt 与上手指南 |
| [系统架构](architecture.md) | 扩展、Agent 核心、存储与可选组件架构 |
| [视觉流与混合感知 RFC](architecture/opendive-visual-stream-rfc.md) | 4-Port 视觉流适配器架构与 `@opendive/stream` 集成设计 |
| [插件化 Agent Harness RFC（规划草案 / 未实施）](architecture/plugin-harness-rfc.md) | 未来演进参考草案：基于 Cordis 的 Chrome MV3 插件化微内核与迁移思路（尚未实施） |
| [安全与权限边界](security.md) | 权限模式、授权机制、凭据与网络边界 |
| [隐私政策](../PRIVACY.md) | 本地优先原则、权限说明、云同步与联系方式 |
| [UI/UX 设计规范](design/README.md) | 设计 Token、共享组件与界面表面约定 |
| [Remote Control WS 架构](remote-control-ws-architecture.md) | Remote Control WebSocket 复用通道、SSE 与会话 RPC 设计 |
| [后台任务与 A2A 1.0](background-agent-a2a.md) | 后台无头/受控标签页任务、A2A 1.0 HTTP+JSON 协议与人工审批流 |
| [验收与 Agent Eval](agent-evaluation.md) | 测试矩阵与专项评估说明 |
| [Agent Evals 系统手册](evals/README.md) | Tier 1–4 量化评估金字塔、基线档案与 A/B 回归门禁 |
| [公开基准评测报告（`v0.101.11`）](evals/reports/public-benchmarks-0.101.11.md) | WebArena-Verified Hard 30（90.0% `pass@2` / 80.0% `pass@1`，均耗 179.5s，KV Cache 92.35%）与 Online-Mind2Web（88.3% `pass@2` / 76.6% `pass@1`，KV Cache 93.27%，已排除 IP 风控/CAPTCHA/地区封禁）实测结果与跨版本对比 |
| [官网说明](../apps/website/README.md) | 官网本地预览、构建与校验指南 |
| [Server 说明](../apps/server/README.md) | 可选独立 Server 与 `duoflow-mcp` 开发与部署说明 |
| [Docker Browser Node](../deploy/browser-node/README.md) | 常驻 Chrome + noVNC + Server Docker Compose 方案 |
| [Native Companion](../apps/companion/README.md) | 可选本机 Companion 安装与目录权限说明 |
