# verification-tools 最终增量只读复核

## 范围与方法

静态源码范围：`apps/extension/src/features/agent/file-tools.ts:155-225` 的 `htmlVerification`；新增 `apps/extension/src/features/agent/complete-tools.test.ts:3101-3117` 的 parsererror 用例；固定上游 `7ad6548e6678b47423d71118936c59d99dd37b89` 的 `userscript/tampermonkey.web-assist.js:34325-34339`。同时复查前两轮的 production trusted sender、内容端 scroll bridge、executor 返回值、分段裁剪与相关断言。

只运行了只读源码查看（`nl`、`rg`）；没有运行测试、构建或浏览器，也没有修改文件。

## parsererror 对齐结论

当前实现与固定上游此分支一致：parse5 树按文档顺序找到第一个 `parsererror` 元素，递归拼接其文本、trim 后截取 300 字符；命中时返回 `valid:false`、单条错误，并跳过 body、依赖和 parse-warning 结果。上游同样先 `querySelector("parsererror")`，读取其 `textContent.trim().slice(0,300)`，再跳过后续 body 检查。新增回归用例断言错误文本、空 warnings 和不调用 sandbox sender，覆盖了 parsererror 主分支。

此修复关闭了上一轮发现的 parsererror 差异。仍有原生增量差异：parse5 的恢复性解析警告、`javascript:` URL 拒绝和 inline handler 警告；当前验收记录已将它们作为 native 差异说明。未见本轮静态代码新增会阻止该区域验收的缺陷。300 字符截断极限、多个 parsererror 取首个和 parsererror 与外部依赖并存没有单独边界测试，但实现顺序/截断逻辑与上游直接对应，不构成确认故障。

## 两项原 P2 复查

- production trusted sender 路由已保持：背景传给工具的是 `createTrustedPageCommandSender`；该 sender 将 `verifyCode` 和 `scrollVerification` 都交给 `chromePageVerification(target, command, signal)`。executor 将 signal 与文档 lifetime 合并传给 `scrollSandboxVerification`，后者 abort 时清除等待 timer 和消息监听。未发现原取消信号缺口复现。
- 平滑/吸附滚动与实际坐标已保持修复：隔离页将根/body 的 `scroll-behavior`、`scroll-snap-type` 设为重要的关闭值，滚动使用 `behavior:"instant"`，回执携带实际 `scrollX/scrollY`；executor 返回这两个坐标，截图端据此计算裁剪并拒绝覆盖范围不足的位置。长图用例注入 smooth/snap 样式，另有横纵二维象限像素检查和非请求偏移裁剪单测。未发现原拼接坐标缺陷复现。

当前源码及测试断言支持以上结论；本复核没有亲自运行这些用例。PNG 8M 像素面积、16,384px 单边、256 tile 上限及无独立 PNG 字节预算已经在验收文档记录为原生边界，不属于本轮新发现。

## 收口状态

代码层面没有发现新的确认阻断缺陷。文档层仍有一个 machine-ledger 不一致：`docs/validation/region-acceptance-20261106.md:18,61-75,86` 已把 verification-tools 标为 `native-upgrade-verified` 并记录新取消/拼接/static 差异，但 `docs/upstream-source-ledger.json:608,616-627` 仍为 `status:"unreviewed"`、`nativeUpgrade:null`，reviewNotes 仍声称生产 RPC 取消未实现且完整静态 HTML 差分尚缺。若机器进度门禁以 ledger 为准，正式收口前须同步该账本状态和复核说明；这是记录一致性问题，不是已确认的产品代码缺陷。
