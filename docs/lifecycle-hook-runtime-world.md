# Lifecycle Hook 隔离执行世界

## 目标

让持久 Lifecycle Hook 可选择页面主世界或 Chrome `USER_SCRIPT` 隔离世界。主世界保留网站 JavaScript 全局访问；隔离世界共享页面 DOM，但不读取网站 JavaScript 全局，并可通过 Chrome 专用扩展消息通道请求有限的后台能力。

## 信任边界

- 每次隔离世界执行使用随机 `worldId`，只在该次执行期间开放 `messaging`，结束后重置配置。
- 后台消息同时绑定扩展 ID、Tab、Frame、Chrome Document ID、页面 origin、Hook ID、revision 和 execution ID。普通页面的 DOM event、`postMessage` 和自定义事件不进入该 broker。
- 网络请求逐项限制在 Hook 明确配置的精确 HTTP(S) origin；不发送 Cookie、跟随重定向或接受无界请求/响应体。
- Hook 仍是持久且有权限的用户代码。保存前继续展示源码、作用域、触发器、执行世界和网络 origin，并要求明确确认。
- Hook 取消、超时、文档切换、权限撤销或执行结束时，撤销该次执行的网络 grant，并终止关联请求。

## 兼容与能力

- 没有 `executionWorld` 字段的旧 Hook 继续使用 `MAIN`，现有页面全局语义不变。
- 隔离世界提供 Hook 专属存储、系统通知和经过 origin 授权的 `gmFetch`；存储值使用 JSON 兼容数据并有单值及总量上限。
- `MAIN` 世界明确报告扩展专属 API 不可用，避免用可被页面伪造的 DOM 消息通道模拟特权调用。
- Cookie、任意内置工具调用和脚本管理器资源 API 不经通用 broker 自动开放；需要独立权限与逐项操作策略。

## 验收

验证隔离世界与主世界的全局隔离、持久化读写、精确 origin allowlist、伪造来源拒绝、取消/导航后 grant 撤销，以及用户界面中的执行世界和能力范围说明。真实目标浏览器的扩展设置、Site Isolation 与 Google/生产服务验收仍单独记录。
