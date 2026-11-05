# Agent 操作指针收尾验证

基点：`origin/main` / `10ca294112491d6433c9b1328beb4cfc9a919d18`。
本轮在 `fix/op-pointer-final` 独立 worktree 实现并提交，不合并、不 push。

## 1. 同 URL iframe 身份

- broker 以 runtime sender 的 tab/frame/document 身份认证，向父 document 定点发送注册及操作；父文档向 broker 查询指定子 document 当前 WindowProxy 序号。
- 父文档用 WindowProxy 对应 DOM iframe，不按 URL。查询期间观察 iframe 增删、重排及 src/srcdoc 变化，包括重排后恢复的 ABA 情况；身份不稳定时丢弃。
- token 始终只在扩展 isolated runtime 通道；补充合法 runtime sender + 错 token 的拒绝断言。
- Vitest 覆盖同 URL 映射、ABA 拒绝、token/document 拒绝；扩展 Chromium e2e 依次点击两个同 URL 跨域 iframe，分别断言点击效果、顶层指针坐标和子 frame 无指针。
- mutation：将 `proxy === proxies[index]` 改为固定 `proxies[0]`，同 URL e2e 必须在坐标断言失败；执行日志位于 `/tmp/op-pointer-final-validation/same-url-e2e.log`，源码在 finally 恢复并重新构建。

浏览器使用本机 Playwright Chromium、临时全新 profile、加载本 worktree 的真实扩展构建；本地 provider/页面是 fixture，不涉及用户持久 profile、生产服务或真实模型。
