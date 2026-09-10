# 0.44.1 对齐执行计划与记录

> 执行方式：subagent-driven-development；具体实现使用用户指定的 gpt-5.6-luna / max。权威规格：[alignment.md](alignment.md)。

目标：完成当前冻结上游的功能与 UI 对齐，并验证适用的 Chrome 原生升级。

约束：保留既有文档修改；只在本工作区改实现，上游只读；不提交、推送、部署，不执行真实 VPS 命令，不接触真实凭据。所有 shell 经 rtk，Node 使用 pnpm。共享合同优先复用；每项实现提交给主代理审阅并运行聚焦验证。

## 执行任务

| ID | 任务与文件范围 | 验收 | 状态 |
| --- | --- | --- | --- |
| T1 | scripts 的上游路径/注册集/稳定基线、docs/upstream-*、e2e/oracle/upstream.ts 与 upstream-oracle.spec.ts | 新路径与 57 工具、schema 深层约束、GM_getResourceText；审计与脚本测试；不伪造已验证 ledger | 待执行 |
| T2 | features/server 的 metadata 协商、agent/server-tools（暂不实现 shell 执行） | 有未知工具或新 metadata 时保留可用工具并暴露诊断；6/7 工具案例；鉴权与连接代际 | 待执行 |
| T3 | platform/ui、SafeMarkdown、use-managed-dialog、Inline/ConversationMenu 焦点 | root-aware focus、统一 root 内 Overlay 容器、滚动锁恢复、Shadow DOM 聚焦测试 | 待执行 |
| T4 | contracts/messages、agent-core 状态 notebook、storage 与工具接线 | update_agent_status、revision 事务、临时受限不可信投影、分支/恢复/备份 | 待执行 |
| T5 | Reading Aid 合同/仓库/工具与 UI 手势 | preview/apply/list/update/delete、Alt 拖选、来源、取消、持久化 | 待执行 |
| T6 | 同页 SettingsShell 与受信任设置入口 | Shadow 内普通设置、凭据域不降级、焦点/保存/错误、实际浏览器 | 待执行 |
| T7 | Server Shell 协议适配与统一 TTS | 仅本地 fixture 验证 approve/deny/hash/expiry/cancel；选区与工具 TTS 一致 | 待执行 |
| T8 | archive/backup/Drive 与全局历史 | chunk/snapshot 协议、完整性、恢复事务/锁、覆盖率、只读历史 | 待执行 |
| T9 | browser-control/page-control/page-source 增强 | 跨窗口聚焦、CDP Input 接线、地图/资源缺失与 overlay 生命周期；本地浏览器 | 待执行 |
| T10 | 集成审阅、基线/行为/UI 验证与文档 | 聚焦测试后全量检查；不把未执行 Oracle 记为完成 | 待执行 |

## 依赖与文件冲突检查

| 任务 | 输入/输出或重叠 | 裁定 |
| --- | --- | --- |
| T1 / 全部 | 上游基线与审计合同 | T1 不改变运行时合同；后续据新清单补功能 |
| T2 / T7 | server types/client/tools | 顺序执行；T2 保留未知工具诊断，不自动启用 Shell |
| T3 / T5 / T6 | UI focus/portal/Inline | T3 先提供基础；后续复用，禁止多个代理同时改 PageAgentApp |
| T4 / T5 / T8 | contracts/database/repositories/backup | 串行交接共享合同，其他文件可以独立推进 |
| T9 / T4 / T5 | 工具注册与 background | 集成入口由同一时段的指定代理改动 |
| 每项内部 | 测试需验证真实输入输出，而非只断言存在 | 优先失败复现再修复；测试结果明确记录 |

## 环境记录

- 开始 HEAD：0c2bfb85e2b0ee8eacea1543c98cc33dcd0cc16f。
- 分支创建因当前沙箱不允许写 `.git/refs` 失败；按环境约束在当前工作区进行可逆文件修改，不创建提交。通过文件所有权隔离代理，并保护用户已有改动。
- 设计中的“已验证”状态只能由新证据升级；源码/名称覆盖仅记录 mapped。

## 任务报告

执行结果与审阅结论在这里逐项追加。
