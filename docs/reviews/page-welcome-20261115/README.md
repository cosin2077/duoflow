# 页内空会话设计复验

2026-11-15 在本地 production MV3 0.86.4 构建（buildId `998f412f5f691ac8`）上，使用隔离 Chromium 和本地 Provider 夹具运行 `e2e/page-welcome-design.spec.ts`。截图分别为最大化宽面板 1030×933、窄面板 400×820，以及宽面板深色模式；不代表用户持久 Chrome 或真实 Provider。

- [宽面板](welcome-wide.png)：两列四卡、头部操作、输入区对齐。
- [窄面板](welcome-narrow.png)：单列四卡、底部输入区。
- [深色模式](welcome-dark.png)：同一宽面板的暗色主题。

该用例还断言宽面板“更多”菜单保留停靠操作，并点击“总结这个页面”确认进入真实会话。`e2e/r1-panels-design.spec.ts` 另覆盖 320/360/400px 的既有窄面板布局。

`PageAgentApp.test.tsx` 全文件运行仍有既有失败：在未修改的 `c36509b` 基线上，首个失败同样是找不到“打开 Web Assist”按钮；单独运行会话切换用例时，基线和候选都找不到“切换到 填写表单”菜单项。本轮没有把这些失败计作本设计的通过证据。
