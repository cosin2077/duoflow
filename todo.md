# 待办

仅保留当前真实未完成事项；已完成的历史迭代记录见 [upgrade.md](upgrade.md) 与 [qa.md](qa.md)。

## 工程与性能收敛

- [ ] **样式 token 收敛**：`scripts/check-style-tokens.mjs` 的字号 / 圆角 / 阴影 / 间距阈值（当前 `MAX_RAW_FONT_SIZES = 12`、`MAX_RAW_RADII = 22`、`MAX_RAW_SHADOWS = 19`、spacing 46.9%）仅为防恶化基线，后续逐步收敛至 `--wa-*` 设计 token 并收紧门禁阈值。
- [ ] **Agent 系统提示词与状态投影进一步瘦身**：按 `hasPageTarget` / 只读模式 / `enhancedControl` 动态裁剪 `BASE_SYSTEM_PROMPT` 不适用段落，并为 `shared-store` 目录投影增加 revision 缓存，减少每轮固定开销。
- [ ] **修复既有单测失败**：定位并修复 `apps/extension/src/features/agent/workflow.test.ts` 中 `rejects restart while another non-terminal run targets the conversation` 失败原因。

## 验收与质量补齐

- [ ] **业务分支逐组审查**：继续审查脚本管理、结构化会话交互、研究与 FileSystem 剩余业务返回 / 失败 / 恢复分支。
- [ ] **Client 整区验收证据补齐**：按 [验收记录](docs/validation/region-acceptance-20261106.md) 推进剩余区域的行为、失败恢复与视觉验收。
- [ ] **真实环境与长链路验证**：覆盖真实 Provider 长流 / 取消 / 多模型、用户 Chrome 登录态、Linux / systemd / Bubblewrap 及双向外部归档恢复。
- [ ] **Chromium Service Worker 唤醒握手排查**：定位偶发 Worker 唤醒握手失败的根因。
- [ ] **上游 Server 对账同步**：私仓若更新 Server 行为，同步更新 `docs/upstream-source-ledger.json`（公仓默认跳过 `audit-upstream-server-parity.test.mjs`）。

## 待讨论 / 后续规划

- [ ] Chrome 扩展权限梳理与渐进式授权引导。
- [ ] 更健壮的配置与会话导入 / 导出方案（配置、会话两层）。
- [ ] Browser Use Bridge 方案评估。
