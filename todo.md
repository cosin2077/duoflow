---

本项目原本是 tampermonkey 油猴的一个脚本。目前需要重构为 chrome 扩展程序。
请帮我从头设计考虑这个项目。
包括但不限于从一开始的 chrome 脚手架、技术栈选型、功能全面重构、更改，chrome 扩展功能增强等。
完成重构后，仅把必要的资源保存到 archived 文件夹，文档稍微提及，清理相关迁移痕迹，其余地方不要有相关提及，以及兼容等逻辑。 todo.md 保留。
最好先方方面面考虑、讨论清楚了，写下文档后再开始执行。

---
貌似chrome 扩展程序有很多方法能绕过 CSP 限制， 从而达到对页面的更多 `掌控`？有必要开发一个这个功能，明确通知用户此功能，以及危险性，勾选后开启。
---
那么当前服务，完全可以有 server 端了吧？并且 server 端应该比 @archived/tampermonkey.web-assist.server.js 强大、丰富很多，可以实现之前 archived/tampermonkey.web-assist.server.js 没有、不能实现的很多功能了
---
- todo.md 不用删除
---
- chrome.tabs 扩展API 应该能支持很多操作 tab 的动作吧？
- chrome 扩展能能看、并且管理页面所有的 html、js、css 源码？
- chrome 扩展应该能跳过浏览器的 event.isTrusted 检查吧
- 考虑：扩展版再迁移到 Shadow DOM：
 主 Agent、Inline Agent、设置和内部弹窗统一放入一个 open Shadow Root；
 页面高亮、锚点仍保留在 Light DOM；
 通过统一的 $ui() 查询函数替代目前大量 document.getElementById()；
 这样可以真正阻断宿主页面 CSS，而不是继续依赖选择器前缀和 !important。

结合上述，以及 chrome 更开放的 API。
全面对齐：@../web-assist-server/userscript/tampermonkey.web-assist.js 、@../web-assist-server 等 web-assist 相关功能。

不止UI 要 100% 对齐，还需要功能100% 对齐，并且考虑到本项目是基于 chrome 扩展的，相应升级、能实现的更好、更强大的功能也要考虑实现，并且记录到 [upgrade.md](/Users/conan/Desktop/conan-work/web-assist/upgrade.md)
---

## 当前续接状态（2026-10-02）

- 已补齐执行轨迹的工具耗时、整次 Run 耗时、失败原因展示/导出，以及恢复路径的 assistant tool-call 去重；本地测试、类型检查和 MV3 构建结果见 [`qa.md`](qa.md)。
- `../web-assist-server` 当前 HEAD/origin 为 `3523701`，Server `0.22.0`；dirty userscript 为 Client `0.73.2`。扩展已接入 endpoint/document 远控与许可导航恢复，并对齐进度耗时和停止状态。当前扩展包版本仍为 `0.71.0`。
- source ledger / surface index 已按双读稳定的 dirty Client `0.73.2` / Server `0.22.0` 快照刷新；当前 34 个 Client 区块为 `unreviewed`，20 个为 `mapped`，严格行为证据缺口 54 个。视觉 Oracle 和 baseline audit 仍在 `0.71.0` / `0.21.0`，需等上游稳定后升级；映射不能作为新版本行为证据。
- 仍待完成：升级扩展发布版本与基线元数据；审阅剩余 Client 区域及逐项行为差分；完整 Chromium E2E；真实 Chrome Worker 生命周期、OOPIF/设备、生产 Server 与 OAuth/Drive 验收。
