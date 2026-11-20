# 文档索引

2026-11-20 更新。每类事实只维护一个入口，历史过程通过 Git 和注明日期的验证归档查询。

| 文档 | 唯一职责 |
| --- | --- |
| [README](../README.md) | 安装、运行、可选组件 |
| [alignment](alignment.md) | 上游基线、能力清单、实际差异、验收缺口 |
| [architecture](architecture.md) | 当前模块、运行位置、调用链、数据归属 |
| [security](security.md) | 权限、授权、凭据、执行与网络边界 |
| [UI/UX 规范](design/README.md) | 设计 token、共享组件与界面表面约束 |
| [验收与 Agent Eval](agent-evaluation.md) | 测试矩阵、专项评估与实机验收触发规则 |
| [todo](../todo.md) | 按优先级排期，引用对齐项，不重复测试日志 |
| [upgrade](../upgrade.md) | 已有 Chrome 原生增强与明确的设计差异 |
| [qa](../qa.md) | 最近验证的命令、结果、环境和限制 |
| [历史验证](validation/history-20261004-08.md) | 2026-10-04至08的证据快照，不继承为当前通过 |
| [0.78.16验证快照](validation/history-20261009-07816.md) | 前一固定基线的验证记录，0.79.3结果只维护qa |
| [upgrade 历史 rounds](validation/history-upgrade-rounds.md) | 0.78.16—0.81.4 实现存档，不作为当前证据 |
| [Kimi 研究](research/kimi.md) | 历史研究结论与 M0–M9 后续工作包 |
| [Kimi 证据](research/kimi-evidence.md) | 2026-09-28 包指纹、来源与静态摘录 |
| [Server README](../apps/server/README.md) | Server 独立开发、配置与部署入口 |
| [Remote Control WS 架构](remote-control-ws-architecture.md) | Remote Control WebSocket 复用通道、SSE 流与会话 RPC 协议设计 |
| [reviews](reviews/experience-20261027/README.md) | 2026-10-26—27 体验评审快照、覆盖矩阵与证据索引（**内部档案，不随公仓发布**） |
| [开源发布清单](oss-release-manifest.md) | 公仓发布哪些路径、排除哪些内部档案、单向同步与 squash 发布约定 |
| [deployments](deployments/website-20261024.md) | 官网与取景 Logo 的部署记录 |
| [alignment-plan](alignment-plan.md) | 0.81.0 阶段的执行计划（历史，现状见 alignment 与 todo） |

## 历史评审归档

| 文档 | 范围 |
| --- | --- |
| [web-assist-agy-review](reviews/web-assist-agy-review.md) | 0.81.0 实机全链路体验与代码审查（2026-10） |
| [web-assist-grok-review](reviews/web-assist-grok-review.md) | 2026-10-17 交互与动效复验 |
| [review-prompt](reviews/review-prompt.md) | 三种角色多轮体验评审的提问模板 |

## 初次清理（2026-10-03）

| 原文档 | 处理 |
| --- | --- |
| `docs/product-alignment.md`、`docs/upstream-capability-matrix.md` | 能力和验收条件并入 alignment；删除过期版本表和失效的 verified 标记 |
| `docs/superpowers/plans/` 6 篇、`specs/` 4 篇 | 当前约束进入 architecture/security/alignment，未完成工作进入 todo；删除旧执行步骤 |
| `docs/lifecycle-hook-runtime-world.md` | 执行世界与授权边界并入 architecture/security，补充已有 tools.call、状态、分块文件能力 |
| 5 篇 `docs/kimi-*.md` | 合并为 research/kimi.md 和 kimi-evidence.md；保留来源和路线，删除旧分支操作记录与重复介绍 |
| `qa.md`、`upgrade.md`、`docs/alignment.md`、`todo.md` | 重写为当前结果；移除逐轮堆叠的历史流水账 |
| `README.md`、`docs/architecture.md`、`docs/security.md` | 按当前代码修正执行位置、恢复默认值、Server 合同、Drive scope 和备份格式 |
| `docs/upstream-source-ledger.json`、`docs/upstream-surface-index.json` | 初次清理保留原样；后续实现按固定上游对象重新生成，源码变化的区域退回unreviewed，不凭映射抬高状态 |

初次清理删除的内容保留在提交 `fd0fd75b98f507c602a2d4078ebc5772587bc115`，可用 `git show fd0fd75:<原路径>` 查阅。后续qa历史单独归档，当前qa只保留本轮结果。

## 后续维护

1. 版本、hash、能力覆盖只更新 alignment 与机器账本；qa 只记录实际执行结果。
2. `mapped` 是源码映射，`source-verified` 是限定范围的源码对照；均不能写成行为完全相同。
3. 新增强写入 upgrade 的对应能力行；未实现项只进入 todo/研究路线。
4. 不在多篇文档复制同一轮测试数量，不将历史成功写成当前成功。
5. 上游 dirty 或变化中必须注明快照时间；不得仅改版本/hash 让审计通过。
6. Markdown 链接用相对路径；临时研究材料以路径说明保存，不把临时文件当永久证据。

后续实现与当前验证见 alignment/qa；已修复项与仍未闭环验收分开维护。固定上游 Git 提交与实际上游后续漂移不能混用。
