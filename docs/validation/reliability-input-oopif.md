# 可信输入与OOPIF验收

固定上游931c7bc / Client0.79.3，起点af8b186。目标仍为全面对齐上游与真实环境可靠性；此批证据只覆盖以下具体合同，不提升52个未完整验收区域。

- 已有值完整替换：真实Chromium中input_text把existing content变为trusted input。定位时同步指针，消除自有状态条造成的命中遮挡；selectAll使用CDP编辑命令。
- 焦点重定向：网站点击事件确已执行并把焦点移到password；操作拒绝，原控件与password均无文字写入。
- 可信click/input/keydown/keyup、导航及网站覆盖层拒绝仍通过。
- Target.getTargets明确存在跨站iframe Target，证明OOPIF而非仅不同端口。原frame executor执行的click为isTrusted=false；Worker停止后读原文档成功；frame重载后新nonce生效、旧nonce被STALE_TARGET拒绝。
- 同Tab输入队列与取消：故障夹具持有首个mousePressed，取消第二个请求后只有第一个Input.insertText。Input事件部分提交仍为UNCERTAIN_SIDE_EFFECT，不自动重放。

实际运行环境为仓库隔离Chromium、临时profile、本机HTTP/脚本化Provider，无用户登录态、Google/Drive或生产资源。0.79.3批次5项浏览器通过、81项定向通过；0.79.6另补原生无效contenteditable拒绝与mousePressed/keyDown丢失回执回归，83项定向通过，6项输入/OOPIF实际浏览器通过，Extension类型检查、构建通过。未跑全区域差分，不以这些数量证明全面完成。

并行流程推进了main至50d88a9并纳入本轮生成产物；后续在feature/trusted-input-reliability隔离worktree。自动审批拒绝恢复主工作区副本、删除或复制整个产物目录，文件保留，待具体许可清理；不覆盖并行改动。

本机Docker端点指向OrbStack Unix socket；应用启动后socket仍缺失，因此尚无新的Linux/systemd/Bubblewrap实机证据；orbctl明确返回Stopped，启动VM等待超时。
