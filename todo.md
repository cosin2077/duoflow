# 待办

目标：全面对齐 `../web-assist-server`，利用Chrome原生能力改善可靠性和扩展能力。当前固定 **Client0.77.1 / Server0.22.1，c2c8c47**。功能与原生差异只维护在 [对齐清单](docs/alignment.md) / [upgrade](upgrade.md)，实际验证见 [qa](qa.md)。

## 本轮已实施

- [x] 官网在`apps/website`维护，中英文、演示、实际扩展下载、安装/法律页及本地浏览器验证已完成。

- [x] 审阅并集成alignment-0768已提交的资源五域、callable、Memory、任务用量、Remote短轮询、通知与设置/Esc/折叠成果。
- [x] Gemini输出预算、跨帧结束、MAX_TOKENS/SAFETY不派发、跨请求工具ID；流提前结束取消实际HTTP body。
- [x] 单轮输出上限设置、管理工具、导入导出与请求/上下文预算冻结。
- [x] 工具组后的compact/super、批准继续、Worker恢复首请求前压缩；完整原文及用户锚点保留。
- [x] search_tools/call_tool的run/document/digest绑定及真实目标审批；代理源码/任意请求头和schema敏感集合脱敏。
- [x] 内部结果隐藏/计数、分页进度与文件预览栈顶Esc。
- [x] Server0.22.1沙箱初始化/readiness/systemd同步；固定71工具合同、surface和源码账本。

## 尚需完成

- [x] 分支收拢：官网/Kimi未提交内容已保存、全部功能分支纳入main；2,494单测、122项Chromium及官网511条检查通过。3个worktree及4个功能分支已删除，Git仅剩main。
- [ ] 部署阶段按[官网部署方案](apps/website/README.md)替换germany官网，保留回滚点并核验公网路径/独立API。
- [ ] A04/A06：52个Client mapped区域的全部可观察行为/失败恢复/适用视觉差分；单测和映射数量不能替代区域完成证据。
- [ ] A06上下文：补齐通用overflow触发的自动持久摘要、完整请求预算复检及恢复首请求；当前校准仅缩减历史投影，不能视为上游完整恢复。
- [ ] A07：明确目标账号/数据后验真实Provider、OAuth/Drive、生产Server、用户Chrome/OOPIF和双向恢复；本轮本机fixture不代表外部验收。
- [ ] 真实Linux/systemd/Bubblewrap隔离与沙箱可用性；本轮launcher握手测试不代替目标部署。
- [ ] A09：大入口和历史内部兼容模块的独立维护评估，不删除旧用户数据。

Chrome后续增强按 [M0–M9](docs/research/kimi.md) 继续：任务基线/具体写入对账已有局部证据，独立TaskOutcome、Skill执行证据与录制/评测仍按实际依赖推进。
