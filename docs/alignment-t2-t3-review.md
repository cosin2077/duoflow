# T2/T3 独立审阅

日期：2026-09-10

## 结论

| 维度 | T2 Server 协商 | T3 Shadow UI 基础 | Critical | Important |
| --- | --- | --- | ---: | ---: |
| Spec compliance | 通过 | 未通过 | 0 | 1 |
| Quality | 通过 | 未通过 | 0 | 1 |

两维指向同一个缺陷，唯一问题计数为 **Critical 0、Important 1**。

## Findings

### Important：Lightbox 会撤销外层 modal 的 inert

- 规格：`docs/alignment.md:194` 要求统一管理 modal inert，并覆盖多层弹窗与 host
  移除后的清理；`docs/alignment-execution.md:60-61` 将 Dialog 栈/inert 列为 T3
  已完成范围。
- 路径：`apps/extension/src/features/chat/SafeMarkdown.tsx:32-35` 把 Lightbox 注册为
  `modal: false`，但 `apps/extension/src/features/chat/SafeMarkdown.tsx:65-70` 又声明
  `aria-modal="true"`。`apps/extension/src/platform/ui/use-managed-dialog.ts:41-47`
  会先恢复所有 inert，再只按栈顶 entry 决定是否重新应用；栈顶 Lightbox 为非 modal
  时，外层 modal 的 inert 因此全部被撤销。
- 复现：打开包含消息列表的 Inline Agent，再打开消息中的 Markdown 图片。Inline Agent
  原本是 modal；Lightbox 入栈后，Shadow root 内的背景控件恢复为非 inert，而辅助技术
  仍会根据 `aria-modal="true"` 把 Lightbox 当作模态对话框。现有
  `apps/extension/src/features/chat/ChatShell.test.tsx:439-449` 还把“不 inert”固定为预期，
  没有覆盖外层 modal + Lightbox 的嵌套场景。
- 影响：嵌套弹窗失去背景交互隔离，DOM 语义与实际行为不一致；T3 不能据此声明
  modal inert/嵌套 modal 已闭合。
- 建议：将 Lightbox 作为 modal entry 注册，并增加“外层 modal → Lightbox → 关闭
  Lightbox → 关闭外层/移除 host”的回归，分别断言背景 inert、外层 inert 恢复、触发器
  焦点恢复和滚动锁最终恢复。同步修正当前“不 inert”的测试预期。

## Spec compliance

T2 已按工具逐项解析：未知工具、未知 metadata、metadata 不匹配和重复项均只隔离当前
声明并输出受控诊断；`server_shell` 不在执行 allowlist。401 在 client、RPC 和 Agent
工具加载边界保持鉴权语义，自定义 abort reason 与晚到 ServerView 状态有聚焦回归。
未发现 T2 的 Critical/Important 规格问题。

T3 的 root-aware focus、统一 overlay 容器、滚动锁计数、CSS 折叠控件过滤及基本焦点
恢复已实现；上述嵌套 inert 缺陷使 T3 规格轴未通过。

## Quality

T2/T3 涉及文件通过 Biome 与 scoped `git diff --check`。未发现重复类型、敏感诊断泄漏、
Shell 误暴露或达到 Important 的结构性异味。Lightbox 同时声明 `aria-modal="true"` 与
`modal: false`，且其选择会清空外层 modal 状态，属于 Important 质量问题。

## 审阅与验证范围

- 基线：`/private/tmp/web-assist-t2-t3-review.patch`（含新文件）；当前源码只用于补充调用
  关系与精确行号。T4/T5/T6/T9 的并行改动不纳入本结论。
- T2 聚焦测试：7 文件，76/76 通过。
- T3 聚焦测试：4 文件，110/110 通过。
- Biome：23 个 T2/T3 相关文件通过；scoped `git diff --check` 通过。
- 未运行全量测试、全量 typecheck、真实浏览器、视觉 Oracle、真实 Server/API 或部署；
  未读取 `.env`。
