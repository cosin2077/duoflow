# Agent 操作指针收尾验证

基点：`origin/main` / `10ca294112491d6433c9b1328beb4cfc9a919d18`。
本轮在 `fix/op-pointer-final` 独立 worktree 实现并提交，不合并、不 push。

## 1. 同 URL iframe 身份

- broker 以 runtime sender 的 tab/frame/document 身份认证，向父 document 定点发送注册及操作；父文档向 broker 查询指定子 document 当前 WindowProxy 序号。
- 父文档用 WindowProxy 对应 DOM iframe，不按 URL。查询期间观察 iframe 增删、重排及 src/srcdoc 变化，包括重排后恢复的 ABA 情况；身份不稳定时丢弃。
- token 始终只在扩展 isolated runtime 通道；补充合法 runtime sender + 错 token 的拒绝断言。
- Vitest 覆盖同 URL 映射、ABA 拒绝、token/document 拒绝；扩展 Chromium e2e 依次点击两个同 URL 跨域 iframe，分别断言点击效果、顶层指针坐标和子 frame 无指针。
- mutation：将 `proxy === proxies[index]` 改为固定 `proxies[0]`，同 URL e2e 在坐标断言失败（偏差 530.000625px，阈值 <1px）；执行日志位于 `/tmp/op-pointer-final-validation/same-url-e2e.log`，源码在 finally 恢复并重新构建。

## 2. 嵌套 iframe

- 每个 frame 只处理 broker 认证的直属子 document；逐级计入 iframe 偏移、边框和横纵缩放，中间 frame 使用自身 token 继续转发，只有顶层渲染。
- broker 校验每一级的 sender/document/父子关系；父节点解析不到非直属子节点，action 不接受错误 token。注册和消息均固定 documentId，导航后的新 document 不继承旧凭据。
- 独立只读复审发现 resolve 完成到 runtime 消费之间的微任务竞态；改为在观察器仍有效时同步消费几何，补充移除/重插 iframe 改变 WindowProxy 的微任务回归。
- e2e 覆盖两层同源及含一层跨域的嵌套，两个 iframe 使用非等比缩放与非零边框；断言顶层指针坐标、真实点击效果、所有子 frame 无指针，以及合法操作前后的伪造 window 消息均无效。
- mutation：中间 frame 将已映射 rect 替换为子 frame 原始 rect，同源、跨域嵌套 e2e 都在坐标断言失败（偏差 66.59999px，阈值 <1px）；日志 `/tmp/op-pointer-final-validation/nested-e2e.log`，finally 恢复源码并重新构建。

浏览器使用本机 Playwright Chromium、临时全新 profile、加载本 worktree 的真实扩展构建；本地 provider/页面是 fixture，不涉及用户持久 profile、生产服务或真实模型。
