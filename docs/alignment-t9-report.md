# T9 原生控制增强执行记录

状态：部分实现，T9尚未完成。

## 跨窗口聚焦

- BrowserController.activate 使用 tabs.update 返回的实际 windowId，再等待 chrome.windows.update({focused:true})，只有两步成功才返回。
- Tab消失不调用窗口聚焦；窗口聚焦失败不重放已经发生的Tab激活。
- 入口：features/browser-control/controller.ts、source.ts，既有browser_tab_update activate工具沿用此控制器。
- 红测：controller.test.ts 新增3项中2项在旧代码失败（未聚焦、错误报告成功）；修复后 browser-control 2文件10/10通过。
- 命令：`rtk proxy pnpm --filter @web-assist/extension exec vitest run src/features/browser-control`。
- 真实Chromium：`rtk proxy pnpm --filter @web-assist/extension exec playwright test e2e/browser-control.spec.ts --output=/private/tmp/web-assist-browser-control-results`，2/2通过，验证工具实际激活目标Tab并聚焦另一窗口。沙箱内本地监听EPERM，按授权在沙箱外复跑通过。
- 扩展build通过；对应3文件Biome通过。

## 待完成

CDP可信输入真实工具接线、源码map/目标覆盖与缺失原因、Overlay语义和浏览器验证，见alignment-t9-brief.md。

## 源码采集取消时释放晚到的 debugger lease

- 复现：等待 `cdp.acquire()` 时取消，`waitForSignal()` 先拒绝；原代码的 finally 没有 lease 引用，晚到的 attach 成功后不释放。
- 修复：在 acquire 的完成回调中保存 lease，并在 capture 已结束时立即释放；正常流程仍由 finally 释放，不继续发送采集命令或存储晚到结果。
- 新增 deferred attach 回归在旧实现失败（release 调用 0 次），修复后 collector 8/8 通过。命令：`rtk proxy pnpm --filter @web-assist/extension exec vitest run src/features/page-source/collector.test.ts`。
- 本次修复前源码工作区/CDP 8 文件 44/44 通过，说明原测试未覆盖该竞争窗口；此通过数不包含新增回归。
- 未因此宣称子目标覆盖、source map 下载或可信输入已完成。

## CDP 事件目标身份

- 旧 collector 丢失事件 source.sessionId，子 frame 的同名 scriptId 会覆盖主页面条目，并在根 session 读取源码后标为子页面 URL；新增回归复现了这一错误。
- controller 订阅回调现保留 source 身份；collector 不再使用子 session 的 script/style/request ID 请求根 session。采集窗口内观察到的附着子目标以 `child_target_not_captured` 明确登记。
- 两项新增回归先失败，修复后 page-source/CDP 8 文件 47/47 通过；4 文件 Biome 通过。命令：`rtk proxy pnpm --filter @web-assist/extension exec vitest run src/features/page-source src/features/page-control/cdp`。
- 覆盖限制：该记录仅涉及订阅窗口内观察到的子目标，不是全浏览器目标枚举；完整 OOPIF/Worker 源码采集、较早 attach 事件的重放/快照仍待后续实现。

## Overlay 卸载失败语义

- 旧 `remove` / `revokeAll` 吞掉 CSS 移除和 UserScript 注销失败，却删除记录或标为 disabled；CSS `setEnabled(false)` 同样虚报成功。
- 现在清理失败会返回错误并保留相关记录供重试。多 Tab CSS 与批量撤销等待所有清理尝试结束，只更新成功卸载的记录。已执行 JavaScript 的页面副作用仍不可通用撤销。
- 五项新增回归在旧实现全部失败；修复后 overlay 18/18 通过，Biome 两文件通过。命令：`rtk proxy pnpm --filter @web-assist/extension exec vitest run src/features/page-source/overlay.test.ts`。
- 尚需处理完整注入/重新启用竞争窗口及运行时 documentId / Chrome documentId 映射，不能将本次错误语义修复称为完整 Overlay 生命周期验收。

## 真实 Chrome 的临时 CSS 重新启用

- 扩展 `PageSourceOverlayService` 持久化应用 documentId；Chrome adapter 的 `currentTarget` 原来返回 Chrome documentId。停用后重新启用临时 CSS 因错误比较而返回 stale。
- `createChromePageSourceWorkspace` 现接入既有 DocumentRegistry，在检查 Chrome frame 与当前 registry 的身份一致后返回应用 documentId。
- `e2e/page-source.spec.ts` 补入真实 CSS 停用、重启及样式效果断言；旧实现第一项在重新启用时失败，受保护页面项通过。修复并重新 build 后两项 2/2 通过。
- 命令：`rtk proxy pnpm --filter @web-assist/extension exec playwright test e2e/page-source.spec.ts --output=/private/tmp/web-assist-source-results`。沙箱内 localhost listen EPERM，使用同一测试在获准沙箱外运行；临时 fixture/profile，不连接真实服务。
- WXT build 通过，四个相关文件 Biome 通过。源码 UI 用可读说明显示缺失资源、未解析的 source map 引用和 JavaScript 副作用限制；原有组件测试 2/2 通过。
- 该修复不代表所有注入已精确使用 Chrome documentIds；导航与重新注册之间的完整操作绑定仍是后续验收项。
