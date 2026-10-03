# 待办

目标：全面对齐 `../web-assist-server`，以 Chrome 原生能力改进运行可靠性和扩展能力。当前能力/差异只维护在 [对齐清单](docs/alignment.md)，验证结果见 [qa.md](qa.md)。本轮仅文档整理。

## 下一轮优先级

- [ ] **A01 / P1** 固定上游稳定快照，审阅 `0.74.0` UI/Markdown 和 Server OpenAPI 增量，再同步 baseline、surface、source ledger 与 Oracle；不能只改 hash。
- [ ] **A02 / P1** 恢复仓库检查：明确第三方 minified 资源的 lint 范围，处理其余 36 个错误；保留 lockfile 与依赖策略。
- [ ] **A03 / P2** 补齐 Markdown 表格；同时验证嵌套列表、引用、转义竖线、链接、窄屏横向滚动。
- [ ] **A04 / P2** 对齐新动作菜单、键盘/焦点、主题、移动布局及设置分组，分别验几何和行为。
- [ ] **A05 / P2** 清理设置里的 Agent Storage/Archive v4 残留，明确 Server `agent_home_v1` 不可用时的 UI；保留实际 Archive v5 路径。
- [ ] **A06 / P1 验收** 为剩余 52 个 Client mapped 区域补逐项行为差分；优先 Provider、工具超时/写入、FileSystem/Archive、Lifecycle Hooks、Apps/Drive、Remote。
- [ ] **A07 / P1 验收** 目标 Chrome Worker 生命周期/OOPIF、真实 Provider、授权的 OAuth/Drive 与 Server 双向恢复；未通过前不宣称完整交付。
- [ ] **A08 / P2** 把自身回归与动态 sibling Oracle 的输入要求说清并做可复现固定夹具；避免上游临时编辑让本地基础测试不可复现。
- [ ] **A09 / P3** 在确认原生行为不退化后再拆分大入口/工作流/UI；本轮不重构。

## Chrome 增强路线

先完成 M0 真实任务基线，再做 M1 有具体对账器的写入恢复、M2 业务结果证据、M3 Skill 验证。录制复用已有共享 Offscreen 与语义轨迹，按需推进 M4–M6；之后 M7 上下文/复杂 frame、M8 外部 Agent、M9 对照评测。各包的现状和验收见 [Kimi 路线](docs/research/kimi.md)，不得把计划标为已实现。

## 完成门槛

- [ ] 所有包 typecheck/test/build 与仓库 check 通过。
- [ ] 审计与实际上游快照一致，Client 行为/UI 差异已验收或明确记为原生差异。
- [ ] 核心浏览器流程、可选服务和数据恢复有对应证据，缺凭据/外部环境的项目标为未验收。
- [ ] 文档链接、状态数字与证据一致；清理本轮测试资源，保留他人的修改。
