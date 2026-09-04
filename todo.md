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
- 你的 UI 完全对齐了吗？我怎么觉得差距还非常大？
- 通知系统实现了吗？
- todo.md 不用删除

 chrome.tabs 扩展API 应该能支持很多操作 tab 的动作吧？
 chrome 扩展能能看、并且管理页面所有的 html、js、css 源码？
 结合上述，以及 chrome 更开放的 API。仔细阅读
 @../wuji-bot/tampermonkey.web-assist.js 、tampermonkey.web-assist.server.js 新增功能。考虑下如何对齐实现，甚至更好的实现。注意：有很多 tampermonkey 脚本受限制的实现，都可以在 chrome 端实现的更加漂亮、完善。

---
 chrome.tabs 扩展API 应该能支持很多操作 tab 的动作吧。
---
 chrome 扩展能能看、并且管理页面所有的 html、js、css 源码？
---
再次全面对齐：@../wuji-bot/tampermonkey.web-assist.js 、@../wuji-bot/web-assist-server 等 web-assist 相关功能。
不止UI 要 100% 对齐，还需要功能100% 对齐，并且考虑到本项目是基于 chrome 扩展的，相应升级、能实现的更好、更强大的功能也要考虑实现，并且记录到 [upgrade.md](/Users/conan/Desktop/conan-work/web-assist/upgrade.md)
---
chrome 扩展应该能跳过浏览器的 event.isTrusted 检查吧
---
第二阶段，未来 Chrome 扩展版再迁移到 Shadow DOM：
- 主 Agent、Inline Agent、设置和内部弹窗统一放入一个 open Shadow Root；
- 页面高亮、锚点仍保留在 Light DOM；
- 通过统一的 $ui() 查询函数替代目前大量 document.getElementById()；
- 这样可以真正阻断宿主页面 CSS，而不是继续依赖选择器前缀和 !important。
