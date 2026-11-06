# region-acceptance 交叉审阅（Claude）

- 审阅对象：/root/worktrees/region-acceptance，基点 4672650（工作区未提交改动，4 改 1 增）
- 审阅方式：只读；定向运行了 3 个改动测试文件与 extension typecheck（非全量）
- 日期：2026-11-06

## 结论

**无新增 P1。初轮 P2 两条：P2-2 已在增量中关闭（见「增量复核」），P2-1 按既定边界明确保留。**
本轮改动方向正确、实现与测试相互印证；「磁力搜索目标表/token/取消」「verify 视觉错误降级/取消/清理」「dispatcher 中断回执」三块的声明基本不过度，测试真实复现所修问题。

## 定向验证证据（未跑全量）

| 验证 | 结果 |
| --- | --- |
| `vitest run` 3 个改动文件（magnet-search-parity / complete-tools / dispatcher） | 133/133 通过，6.7s |
| `pnpm typecheck`（wxt prepare + tsc --noEmit） | 通过 |

## P2-1（保留）`send(..., context.signal)` 在生产 sender 上是惰性参数（无可观测错误，语义误导）

- **状态：协调人确认按既定边界保留，不声称 RPC 支持在途取消**；验收文档已如实记录该边界（region-acceptance-20261106.md verification-tools 行：「当前传信号不等于内容端能立即销毁」），无过度声明。
- 位置：`apps/extension/src/features/agent/file-tools.ts:478-491,489`（verify_html）、`:611-621`（verify_js）新传第 3 参 signal。
- 生产链路：`chromePageCommandSender`（`features/agent/tools.ts:429-432`）签名仅 `(target, command)`，第 3 参被丢弃；`createRpcClient().call(method, params)`（`platform/messaging/client.ts:32`）根本没有 signal 通道。
- trusted 链路：`createTrustedPageCommandSender`（`features/page-control/cdp/trusted-input.ts:272` 起）虽接收 signal，但仅入口 `throwIfAborted()` 预检；verifyCode/closeVerification 走 `synthetic`（contentClient.call），同样不带 signal。
- 后果：停止任务后，页内 verifyCode sandbox 渲染会继续跑完自身 timeout（页面侧浪费）；在途页面命令不会被真正取消。可观测行为仍然安全：handler 的 post-send `throwIfAborted`（file-tools.ts:517-548、567、624）使迟到结果不被采用、清理仍执行，dispatcher 层 race（dispatcher.ts:541）保证 receipt 及时返回 ABORTED/TOOL_TIMEOUT。
- 判级理由：不产生错误结果（测试锁定），但参数暗示的取消语义未落地，后续维护者易误读。解冻后建议：要么给 chrome sender/rpc 真正接上 signal，要么收窄 PageCommandSender 注释明确「仅入口预检 + 由调用方事后检查」。

## P2-2（已关闭）`lease.release()` 失败覆盖成果 — 增量中已修复

- **状态：已关闭。** 初轮发现 release 异常从 finally 传播、覆盖已产生的 observation/visualError；初轮遗留「release 失败路径无测试」。
- 增量修复（`apps/extension/src/features/agent/file-tools.ts:553-570`）：release 包入独立 try，异常降级为 `cleanupError`（"CDP lease release failed" 或原始 message），不再传播；closeVerification 移为顺序的第二个 try，release 失败后仍执行；两者都失败时合并为一条 `cleanupError`（`; ` 分隔）。结果观察不再被清理异常覆盖。
- 测试：complete-tools.test.ts 的视觉故障注入 `it.each` 扩为 `["acquire","capture","interpret","close","release"]`，release 相注入 `throw new Error("release unavailable")`，断言 observation 保留 valid/errors 且 `cleanupError:"release unavailable"`、closeVerification 恰发一次、恢复轮无 cleanupError。实现者报告先红后绿。
- 残余细节（不阻塞）：取消路径上 finally 中算出的 `cleanupError` 随 AbortError 传播被丢弃（observation 不再构建）——无掩盖问题，仅信息不回传，可接受。

## P3 / 观察项（不阻塞）

1. sukebei 行有 magnet 但无 col-name 锚点时 `title` 为空串（research-tools.ts:254-255,255 逻辑 `htmlText(titleAnchor ?? 空)`）；oracle 对齐由 parity 测试 pin 死（两侧一致即过），真实站点是否出现该形态未验证。
2. magnetRows 父链 walk（research-tools.ts:282-294）对「嵌套在目标表内的内层表」的 tr 也会放行（找到任一正确 table 祖先即命中）；真实站点无此结构，fixture 未覆盖该形态。
3. parity fixtures 为合成 HTML；example.test/u3c3/example.test 真实标记结构变化需真实抓取复验（本轮禁止浏览器/网络）。

## 各改动域确认（为什么「无 P1」）

### research-tools.ts（磁力搜索目标表/token/取消）
- 取消链路真实闭合：入口预检（:1004）→ fetchText 前后双检（:1005-1010）→ wuji detail catch 中 `throwIfAborted` 防止取消降级为 per-item error（:1063-1064）→ searchSite catch 防止取消降级为 site 失败（:1081）。parity 测试 363-391 行真实复现（pre-aborted 不发请求、homepage/detail 两相位取消均拒绝且请求数受控、deadline（AbortSignal.timeout(20_000)）不触发 detail 抓取且可恢复）。
- token 提取由原始 HTML 正则改为 parse5 script 节点文本聚合（:1037-1045），防注释值/正文 decoy；parity 有针对性 fixture（`// var nmefafej` 注释、`<pre>` decoy）。
- 目标表过滤（:280-294）：wuji=file-list、sukebei=torrent-table、u3c3=任意 table，与上游 `searchMagnetSite` 的选择器语义由 oracle 对比锁定。
- oracle 链路验证：`readUpstreamFile()` 从 web-assist-server 仓库 pinned commit 7ad6548e 读取 userscript，区段 30102-30226（124 行）SHA-256 复算 = `7907bf56…`，与测试 pin 一致；vm 沙箱 stub（DOMParser 来自 vitest jsdom 环境、gmFetch、toTrustedHTML）充分。
- 对齐声明评估：**不过度**。native 与 upstream 逐站点对比（含 limit、size 单位、失败恢复、缺列/坏行、token 编码、并发与顺序）；取消类测试明确为 native-only，未声称上游对齐。

### file-tools.ts（视觉错误降级/取消检查/清理）
- 降级结构正确：视觉链四相（acquire/capture/interpret/close）失败不再吞掉 verifyCode 验证结果——close 降级为 `cleanupError`，其余三相降级为 `visualError`，observation 保留 valid/errors/interpretation（:549-565,579-580）。
- 取消语义：取消后不截图、不落 artifact（create 带 signal + 后置预检），closeVerification 仍发送一次（:559）——「late preview after cancel」「capture 后取消」「pre-cancelled」三个测试分别锁定。
- 签名核验：`ArtifactService.create(input, signal?)`（artifacts/service.ts:34）真实支持 signal；`PageCommandSender` 第 3 参 signal 类型存在但见 P2-1。

### dispatcher.test.ts（结果交付中断测试）
- 实现未改，测试把既有合同锁定为回归：TOOL_TIMEOUT/ABORTED + `tool_result_delivery_interrupted`（toolReturned:true, retryRecommended:false）receipt（dispatcher.ts:569-590,591-608）、迟到 normalize 不回放不突变 receipt、execute/normalize 仅一次、`vi.getTimerCount()===0` 无 timer 泄漏（afterEach 恢复真实 timers，dispatcher.test.ts:14）。
- 与实现逐项吻合，测试真实（跑在真实 dispatcher 上，非 mock 自证）。

## 增量复核（第二轮，只读，未复跑测试）

覆盖增量：file-tools.ts release 修复、complete-tools.test.ts release 注入、SidePanelChat.test.tsx 时序修正、文档（alignment.md / qa.md / upgrade.md / todo.md / upstream-source-ledger.json / 新增 docs/validation/region-acceptance-20261106.md）。

1. **P2-2 修复正确**：见上节。结构上 release→cleanupError、closeVerification 顺序执行、双失败合并；与「清理不得掩盖原始报告」目标一致闭合。
2. **release 故障注入测试真实**：it.each 扩到 release 相，断言组合（保留原报告 + cleanupError + 清理恰一次 + 恢复轮干净）能区分修复前后行为；实现者报告先红后绿，本轮未复跑。
3. **SidePanelChat.test.tsx 改动合格**：仅 `getByRole` → `await findByRole`（同名 name/description 条件不变），修的是「messages 先于 draftView 就绪」的时序竞争，未放宽断言、未改产品代码（SidePanelChat.tsx 不在改动集）。
4. **文档声明核对**：验收文档对 P2-1 边界的表述（「当前传信号不等于内容端能立即销毁」）与代码事实一致；区域状态保持 unreviewed/mapped 未被局部通过抬高；magnet/verification/result-timeout 三行描述与本轮 diff 实际行为相符，无过度声明。
5. 实现者报告增量后 4 文件 162 用例通过（初轮 3 文件 133 + SidePanelChat，未复跑，不作独立证明）。

## 未验证边界

1. 全量测试未运行（任务约束）；初轮定向 3 个文件 133 用例 + typecheck；增量轮按指示未复跑（仅静态复核）。
2. 真实站点（example.test / u3c3 / example.test）真实 HTML 的解析与 token 提取未验证（禁止浏览器/网络）；parity 仅证明「两侧在合成 fixture 上一致」。
3. 生产 sender 的在途取消未落地（P2-1，明确保留）；页内 verifyCode 在停止后仍会跑完自身 timeout，未在真实浏览器验证页面侧资源占用。
4. e2e（真机 Chrome 扩展链路）不在本轮范围。
