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

## 3. clickAt 实际落点及补充时序断言

- relay 将有限数值的 `point` 与完整元素 `rect` 分开传输，每一级对二者应用同一缩放与偏移；顶层光标使用 point，高亮保留完整元素矩形。不把 frame 落点保存为用户指针偏好。
- e2e 在有边框、非等比缩放的跨域 frame 中点击偏离中心的点，验证真实 click 事件坐标、点击效果、顶层光标坐标和完整高亮矩形；同源/跨域两层嵌套也追加偏心 clickAt 断言。
- mock-rAF 单测逐帧控制 performance.now、目标几何和回调队列：80ms 前的短暂稳定不能提前点击；移动后必须重新累计稳定帧；持续移动时在 2500ms 上限结束等待。断言实际点击坐标、效果和 relay 调用时机。
- mutation：删除 clickAt 的实际 point 参数，偏心 e2e 在坐标断言失败（偏差 147.599997px，阈值 <1px）。另对稳定等待与合法 sender 错 token 做针对性的反向变异。

| Mutation | 捕获断言 | 恢复验证 |
| --- | --- | --- |
| 同 URL 总选第一个 iframe | 第二个 iframe 指针偏差 530.000625px | 同 URL e2e 通过 |
| 嵌套转发省略父级映射 | 同源/跨域指针偏差 66.59999px | 两种嵌套 e2e 通过 |
| clickAt 丢弃实际 point | 光标回到中心，偏差 147.599997px | 偏心 e2e 通过 |
| 删除点击前稳定等待 | mock-rAF 尚未推进即发生 click | 稳定/超时两用例通过 |
| 放行 action 错 token | 合法 sender 错 token 返回 true | broker 用例通过 |
| 身份校验与 consume 间再 await | 消费的是重插后新 WindowProxy | 微任务回归通过 |

可用 `python3 docs/reviews/operation-pointer-final/verify-mutations.py <same-url|nested|click-point|raf|token|microtask>` 重现；脚本要求单独运行，finally 恢复原源码，重新构建（e2e）并确认对应测试恢复通过。日志是故意变异产生的失败，不计入正常验证失败。

## 正常验证结果

- 全部 Vitest：352 文件、3976 测试通过（extension 3493，contracts 76，agent-core 306，companion 101）。
- `test:scripts`：68/68；全 workspace typecheck、build；变更 TS 文件 Biome；button-names、style-tokens 均通过。
- 审计 e2e：13/13 通过，包含原有 iframe、安全负例、滚动、审批、跨标签、失败态和公开页面只读操作。
- 常规指针套件初跑 10/11，窄屏暂停按钮因不可见超时；当时与全量 Vitest 并行。随后从 `10ca294` 的 git archive 构建原基点，原基点和当前构建的同一原始用例独立运行均通过（4.1s / 4.8s），没有修改测试或产品来绕过；不能据此断言初次超时的根因。
- 最终顺序复跑常规指针及 frame 套件 11/11 通过（34.3s），合计 24/24 e2e；mutation 全恢复后的相关 Vitest 91/91 通过。
- 审计运行、mutation 恢复构建和最终全 workspace build 的扩展 bundle 均为 `50469cf33cc3a6257b1730bc7295d403d5914539b4d77e7a1085f9a09fbf7f95`。构建时第 3 项尚未提交，build-info 的 sourceCommit 为第 2 项提交 `ec7e30c`，sourceDirty=true。

验证摘要：[validation-summary.json](validation-summary.json)。浏览器截图：[同 URL 双 iframe](screenshots/same-url.png)、[两层嵌套](screenshots/nested.png)、[偏心点击及完整高亮](screenshots/off-center.png)。

## 验证命令

工作区依赖使用 `pnpm install --frozen-lockfile`。完整命令和日志保存在 `/tmp/op-pointer-final-validation/`。

- `pnpm typecheck`
- `pnpm build`
- `pnpm --filter @web-assist/extension exec vitest run --maxWorkers=3`
- `pnpm --filter @web-assist/agent-core --filter @web-assist/contracts --filter @web-assist/companion --recursive --if-present test`
- `pnpm exec biome check <本轮变更的 ts 文件>`
- `node scripts/check-button-accessible-names.mjs`
- `node scripts/check-style-tokens.mjs`
- `pnpm test:scripts`
- `pnpm --filter @web-assist/extension exec playwright test e2e/operation-pointer.spec.ts e2e/frame-operation-pointer.spec.ts`
- `pnpm --filter @web-assist/extension exec playwright test --config ../../docs/reviews/operation-pointer-audit/playwright.config.ts`
