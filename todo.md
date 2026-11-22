# 待办

仅保留当前真实未完成事项；已完成的历史迭代记录见 [upgrade.md](upgrade.md) 与 [qa.md](qa.md)。

## 工程与性能收敛

- [ ] **样式 token 进一步收敛（阴影与非标圆角）**：`scripts/check-style-tokens.mjs` 字号（≤6）、圆角（≤14）、间距（≥58%）已收紧；剩余 19 个原始 `box-shadow` 与少量非标圆角可在后续视觉统一时继续收敛。

## 验收与质量补齐

- [ ] **Client 整区验收证据补齐**：按 [验收记录](docs/validation/region-acceptance-20261106.md) 随功能改动顺手补齐受影响区域的行为、失败恢复与视觉验收。
- [ ] **真实环境与长链路验证**：每个 Minor 发版前覆盖真实 Provider 长流 / 取消 / 多模型、用户 Chrome 登录态、Linux / systemd / Bubblewrap 及双向外部归档恢复。

## 待讨论 / 后续规划

- [ ] Chrome 扩展权限梳理与渐进式授权引导。
- [ ] 更健壮的配置与会话导入 / 导出方案（配置、会话两层）。
- [ ] Browser Use Bridge 方案评估。
