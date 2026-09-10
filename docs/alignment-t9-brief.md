# T9 Chrome 原生控制增强

权威规格 alignment.md 第3/11节。复用 BrowserController、CdpController lease 与现有 Tool Runtime。只测试本地fixture页面。

先完成跨窗口聚焦：activate 获取更新后tab.windowId，再 windows.update focused；失败不可声称已聚焦，单测含不同窗口与窗口消失。

可信输入：当前dom-actions合成事件；CDP白名单不是执行链。设计独立受控输入服务并接入现有page-tools，沿用enhancedControl/cdp授权和快照revision/document校验。必须有明确 dom/cdp 选择，cdp失败不自动重复可能已提交的动作。支持最必要click_element/click_at/press_key/input_text，处理坐标与修饰键，未知iframe映射/遮挡应明确拒绝，不能误点顶层。不得伪造isTrusted；真实Chrome fixture断言浏览器事件trusted和实际input/click效果。输入请求中止/撤权/导航必须释放lease并报告uncertain或取消。

源码工作区：检查collector已捕获资源source map引用与实际内容关系，对缺body/map/子目标给结构化状态。CSS移除与JS停用后不可逆的语义分开。若完整source map定位实现太大，记录准确覆盖与未实现内容，不能将引用记为读取。

所有shared contracts/background/registry改动必须等T4/T5结束后交接；可先做browser-control和独立input模块。先失败测试再实现，聚焦单测 +真实本地Chrome。不要真实网络/VPS、不要提交、不要派子代理。记录 docs/alignment-t9-report.md，包括平台限制与未完成项。

恢复审阅补充：collector.capture 的 `lease = await waitForSignal(cdp.acquire(...), signal)` 在等待 acquire 时取消，晚到 lease 无局部引用，finally 无法释放；补 deferred acquire 回归及晚到释放。CDP controller 的 subscribe 当前缺 target/session 身份，collector 将子目标事件也当根目标 scriptId 调用，不能把这类内容标记已覆盖。Overlay 的 apply 在注入前未用 currentTarget 校验 document，remove/revokeAll 吞掉卸载失败后仍删记录或标 disabled，JS setEnabled 的权限代际变化也需真实卸载；按精确生命周期语义修正，不报告虚假撤销成功。

以上晚到lease、session事件身份、remove/revokeAll/CSS停用失败语义已由主代理修复并记录T9报告；不要重复实施。仍须检查 source.ts currentTarget 返回的是 Chrome documentId，而工具/route传入的是本项目documentId，两种身份不能直接比较。真实注入应使用 Chrome documentIds精确绑定，同时保留应用documentId用于运行一致性检查。
