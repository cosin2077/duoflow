# 0.44.2 对齐执行计划与记录

> 历史基线说明（2026-09-14）：当前目标已更新为 Client 0.49.0 / Server 0.17.0，最新审阅、差异与后续 N1–N8 工作包见 [alignment.md](alignment.md)。本文 T1–T10 状态与测试数量仅属于旧基线；本轮未重跑这些验收，也未将其标记为新基线通过。

> 本文是阶段报告的合并记录；brief、review 和 task report 不参与运行时。权威规格：[alignment.md](alignment.md)。

目标：完成当前冻结上游的功能与 UI 对齐，并验证适用的 Chrome 原生升级。

约束：保留既有文档修改；只在本工作区改实现，上游只读；不提交、推送、部署，不执行真实 VPS 命令，不接触真实凭据。所有 shell 经 rtk，Node 使用 pnpm。共享合同优先复用；每项实现提交给主代理审阅并运行聚焦验证。

## 执行任务

| ID | 任务与文件范围 | 验收 | 状态 |
| --- | --- | --- | --- |
| T1 | scripts 的上游路径/注册集/稳定基线、docs/upstream-*、e2e/oracle/upstream.ts 与 upstream-oracle.spec.ts | 新路径与 57 工具、schema 深层约束、GM_getResourceText；审计与脚本测试；不伪造已验证 ledger | 基础完成；证据归并于本文 |
| T2 | features/server 的 metadata 协商、agent/server-tools（暂不实现 shell 执行） | 有未知工具或新 metadata 时保留可用工具并暴露诊断；6/7 工具案例；鉴权与连接代际 | 已完成；证据归并于本文 |
| T3 | platform/ui、SafeMarkdown、use-managed-dialog、Inline/ConversationMenu 焦点 | root-aware focus、统一 root 内 Overlay 容器、滚动锁恢复、Shadow DOM 聚焦测试 | 修复与 scoped re-review 通过；真实 Chromium Lightbox fixture 仍未通过 |
| T4 | contracts/messages、agent-core 状态 notebook、storage 与工具接线 | update_agent_status、revision 事务、临时受限不可信投影、分支/恢复/备份 | 实现与 scoped re-review 通过；完整 registry 仍需最终重验 |
| T5 | Reading Aid 合同/仓库/工具与 UI 手势 | preview/apply/list/update/delete、Alt 拖选、来源、取消、持久化 | 工具、页面命令、生产手势与页面同步完成；复杂锚点与真实浏览器 Oracle 待验 |
| T6 | 同页 SettingsShell 与受信任设置入口 | Shadow 内普通设置、凭据域不降级、焦点/保存/错误、实际浏览器 | 同页入口与聚焦测试完成；真实 Chromium 待验 |
| T7 | Server Shell 协议适配与统一 TTS | 仅本地 fixture 验证 approve/deny/hash/expiry/cancel；选区与工具 TTS 一致 | 核心实现与聚焦验证完成，真实 Server/音频策略待验 |
| T8 | archive/backup/Drive 与全局历史 | chunk/snapshot 协议、完整性、恢复事务/锁、覆盖率、只读历史 | Server fixture 与归档基础已验证；Drive/恢复锁/全局历史待验 |
| T9 | browser-control/page-control/page-source 增强 | 跨窗口聚焦、CDP Input 接线、地图/资源缺失与 overlay 生命周期；本地浏览器 | 元素可信输入已验证；Ctrl 坐标 click 缺陷待修 |
| T10 | 集成审阅、基线/行为/UI 验证与文档 | 聚焦测试后全量检查；不把未执行 Oracle 记为完成 | 进行中，57/69 Chromium；上游基线漂移阻塞 |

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

### T2 Server 能力协商

本项保留 6 个已支持工具，
逐项忽略未支持声明并暴露受控诊断；T7 已补 `server_shell` 的两阶段审批与清理，但
真实 Server 仍只在本地 fixture 合同下验证。

### 本轮恢复执行（2026-09-10）

- 恢复 T1、T3 的既有代理与改动；T2 实现代理接续 T4。按共享合同与 UI 文件依赖顺序交接，不覆盖既有工作。
- 主代理重新运行 Server/Agent 聚焦用例：5 文件、29/29 通过。T2 补充审阅发现自定义 abort 原因及设置探测晚到状态仍需补测。
- T1 审阅要求 Server hash/分析内容来自同一读取，GM 资源 fixture 的模拟边界明确记录；T3 审阅要求 CSS 隐藏控件不进入焦点循环。
- Ruling: 沿用当前已有工作区及三个任务代理，不新建或清理工作树；当前大量未提交工作需要原位保留，代价是共享入口必须串行交接。

### T3 UI Root 与焦点管理

本项完成页面
ShadowRoot 内的统一 overlay、root-aware 焦点、Dialog 栈/inert、滚动锁和 Markdown
Lightbox；CSS 折叠控件不会进入 Tab 循环。完整上游双运行时和视觉 Oracle 仍待 T10。

- 本轮基线重新冻结到上游0.44.2；0.44.1原审阅记录继续保留。T5阅读辅助与T6独立设置模块已启动；PageAgentApp由T5先改，T6等待交接。

### T5 Reading Aid 工具与页面命令

`manage_reading_aids`
已接入完整工具注册，预览/应用经当前 `PageTarget` 定位并受文档身份与批量授权约束；
内容执行器提供 Light DOM 标记的增量渲染、按 ID 清理和页面变更事件；PageAgentApp 已接入
Alt/Option 拖选及同页记录同步。复杂锚点和真实 Chromium 行为 Oracle 仍待收敛。

### 当前交接与审阅

- T4 实现已释放共享工具注册、仓库与公共出口给 T5；独立审阅覆盖状态投影、授权例外及并发保存，尚未据此标为完整对齐。
- T5 的阅读辅助完整入口及 PageAgentApp 已接线；T6 的同页设置入口也已接线，两个任务均保留真实浏览器验收边界。
- T2/T3 已完成独立规格与质量审阅；T9 已补源码采集取消、session 身份和 Overlay 失败语义回归，证据保留在本文的任务状态与验证边界中。
- Ruling: 在 T4/T6 完成独立模块后继续原任务的完整接线，不把“等待主代理接线”当作交付终点 — 原计划要求真实生产入口及浏览器验收 — 代价是 UI 共享文件必须按 T5 到 T6 的顺序交接。

- T2 独立审阅通过；T3 的 Lightbox 嵌套 modal 尚在修复，不沿用先前“已完成”状态。
- T4 独立审阅发现预算保留优先级、Provider 阶段投影顺序和既有注册集回归三个 Important。当前工具线程上限拒绝新增代理，原实现者不在 live tree；由原审阅者执行修复，后续须由另一代理独立复审，不能以自审代替。
- T8 新增第二数据库连接并发删除回归，旧实现导出缺失关联消息；使用单个 readonly 事务读取后 7/7 通过。此结论仅覆盖 IndexedDB 导出快照，不包含 chrome.storage 原子性和恢复门禁。
- T4 第一轮修复已由原审阅者完成：3 个 Important 均有红绿证据，agent-core20/20、workflow90/90、runtime19/19、contracts3/3 通过；最终精确注册集合仍需 T5 加入 `manage_reading_aids` 后复核。

### T7 Server Shell 与统一 TTS

Server Shell 已接入
远端 `/vps/exec`、本地审批、Server 二次审批、命令 hash/连接代际/过期绑定，以及拒绝、
取消和终止时的 deny 清理。Server Edge TTS 已接入后台音频 RPC，Agent 与页面朗读统一使用
Server 优先的 provider 顺序。当前证据只来自本地 fixture 和扩展测试，不覆盖真实 Server、
VPS 命令或 Chrome 自动播放策略。

### 本轮继续验证（2026-09-11）

- T8：扩展归档已完成本地 manifest/chunk/coverage 生成、SHA-256 校验、缺块拒绝、Server fixture 上传/列表/恢复；当前聚焦归档单测 **32/32**（含并发导出回归），归档 Chromium fixture **1/1** 通过。Drive 归档适配器已有实现，但真实 OAuth/Drive、自动备份调度、跨存储恢复锁和全局历史只读视图没有本轮真实验证，因此 T8 仍为部分完成。
- T9：通过真实 Chromium fixture 验证 CDP 元素点击、文本输入、Enter 键事件均为 `isTrusted=true`，可信输入用例 **1/1** 通过。`click_at` 的无修饰坐标点击可触发页面副作用；带 `Ctrl` 的 CDP 序列曾观察到可信按下/释放但没有 `click`，现已在发送前 fail-closed 为 `UNSUPPORTED_PAGE`，避免误报提交；修饰键坐标能力仍待后续真实实现。
- T10：扩展全量 Chromium 结果为 **57/69**；剩余失败含真实 Lightbox/设置/复杂阅读辅助、上游行为/视觉 Oracle 以及上述 Ctrl 坐标点击。未把失败或未执行项计入已验证。
- 全量 workspace 单测在生成 WXT 类型文件后通过：scripts **29/29**，contracts **44/44**，agent-core **77/77**，server **49/49**，companion **26/26**，extension **138/138 文件、1140/1140 测试**。首次并发运行出现 1 个 ChatShell Tab 间歇性失败，单文件复跑和完整扩展复跑均通过，保留为低风险测试稳定性观察项。
- 上游基线保护仍生效：`../web-assist-server` 当前 userscript 为 `0.45.4`，SHA-256 为 `04bd5782ac107dd70e735534e395c9317ef09b4072950e74632962d5c9eab3c5`，且工作树有未提交修改。扩展 Oracle 冻结为 Client `0.44.2` / SHA `20111296124d447a0f237720446e0350de7183b6eb03906c9bedf2cb456d7842`；在审阅并明确冻结新上游快照前，不更新哈希，也不宣称双运行时全对齐。
- 当前 `pnpm audit:upstream` 按设计以 `client version drift: expected 0.44.2, received 0.45.4` 失败；这是基线保护证据，不是通过项。
- 本轮清理了坐标点击 E2E 的临时日志与事件采集代码；失败 trace、`.output`、`.wxt`、`test-results` 等生成物在最终验证后删除。
