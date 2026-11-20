# 文档索引

本仓库自包含，可独立构建；以下文档面向使用者与贡献者。

| 文档 | 内容 |
| --- | --- |
| [README](../README.md) | 安装、运行、可选组件 |
| [架构](architecture.md) | 模块、运行位置、调用链、数据归属 |
| [安全边界](security.md) | 权限、授权、凭据、执行与网络边界 |
| [UI/UX 规范](design/README.md) | 设计 token、共享组件与界面表面约束 |
| [Remote Control 架构](remote-control-ws-architecture.md) | WebSocket 复用通道、SSE 流与会话 RPC 协议 |
| [Agent 评估](agent-evaluation.md) | 测试矩阵、专项评估与实机验收触发规则 |
| [Server README](../apps/server/README.md) | Server 独立开发、配置与部署 |

## 关于上游对齐文档

本项目最初以油猴（userscript）时代的原型为基线，现已完全解耦、自包含。维护者仓库里另有一份上游对齐清单与逐模块对账账本，用于记录与历史基线的差异；它属于维护者内部资料，不随本仓库发布，也不影响本项目的构建与使用。

`scripts/upstream-*.mjs` 等对账脚本仍然保留：只有当你显式提供一个含固定上游提交的 git 仓库（环境变量 `WEB_ASSIST_UPSTREAM_REPO`）时，它们才会运行；默认情况下对应的测试会自动跳过。

## 贡献

开发环境、提交前自检与 PR 规范见 [CONTRIBUTING](../CONTRIBUTING.md)；安全问题请按 [SECURITY](../SECURITY.md) 报告。
