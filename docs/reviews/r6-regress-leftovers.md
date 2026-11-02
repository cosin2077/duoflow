# R6 回归与遗留修复

分支：`fix/r6-regress-leftovers`；基线：`5b469d9c7609702fa9cf7022b39b6a1d21c87f3a`。仅修改本 worktree，未合并、push 或创建 PR。

## A：侧栏回归

根因是 tab 形式的 E2E 侧栏夹具与新的目标校验不一致，并伴随一个错误响应封装问题。

- 原夹具 `context.newPage()` 把 `sidepanel.html` 激活为浏览页；侧栏初始化会读到自身，稍后的 `page.bringToFront()` 与会话初读竞争。关闭设置还可能激活首次安装的 `welcome.html`。对应当前修复：`apps/extension/e2e/fixtures/extension.ts:235`，先激活目标网页，再以 `chrome.tabs.create({ active: false })` 打开侧栏。
- `4c3f234` 新增 `apps/extension/src/features/agent/routes.ts:509` 后的目标查验，正确拒绝扩展页、浏览器内部页；原查验在 RPC `try/catch` 外，background 将异常变成缺失 version/id 的响应，客户端显示 `Invalid or uncorrelated RPC response`。当前 `routes.ts:520` 将查验纳入统一错误封装，保持 `PERMISSION_DENIED` 和请求关联，未放宽授权、origin 或 URL 校验。
- `SidePanelChat.tsx:487` 将读取异常显示为“读不到这个标签页的会话”，`SidePanelChat.tsx:1239` 附近的 loadError 条件也会阻止自动跟随下一网页，解释了错误为何持续。
- 用户给出的首次失败点是 merge `c5078c1`。源码核对：该提交的 `routes.ts` 与父提交 `4c3f234` 同为 blob `753281da4a408fb08eb188b1d38915a084881f1d`；三个提交 `4c3f234`、`47a6beb`、`c5078c1` 的夹具同为 blob `157200d71bdf71a94018de0022dda1f151d25b19`，active-tab 源码也一致。因此不能把二分点直接解释成 merge 新增了另一项权限规则；已经确认的是夹具初始化竞争被新校验暴露。

实际验证：原始两个场景本轮 `r4a` 失败、`r4c` 通过；失败现场同时有上述两种错误。修复后每场景连续 3 次通过（6/6）。新增断言要求侧栏创建后活动 tab 仍为目标网页，并检查目标标题。只换回旧夹具时两个测试均失败，明确收到 `chrome-extension://…/sidepanel.html`，而不是预期 HTTP 网页；只换回旧路由时关联错误响应测试失败。原业务断言保留。

## B：逐项结果

| 项 | 状态与实现 | 测试 |
| --- | --- | --- |
| 1 | 本次修复。`drive/backup.ts:91` 在 v2 缺失时读 v1，派生并写 v2，读回并成功导入 key 后才删除 v1；写入/读回失败保留 v1。v2 已存在时优先使用，断开授权清理两个版本。 | 新增 `drive/backup-migration.test.ts` 5 项，含真实自动备份上传字节解密、二次读取、失败重试、v2 优先与双版本清理。 |
| 2 | 本次修复。`packages/agent-core/src/agent/run-agent.ts:48` 对 ProviderStreamError 构造同类型新实例，保留 metadata、cause 和 retryAttempts，不改原错误。 | `run-agent.test.ts` 冻结原错误，验证耗尽重试后 instanceof、metadata、cause 和原 message。 |
| 3 | 本次修复。`remote-control/coordinator.ts:355` 在入 outbox 前统一把 error 限于 64 KiB UTF-8，丢弃被截断的末尾码点；移除导航失败的 100k 字符截断。 | `coordinator.test.ts` 覆盖过期、长 ASCII、中文、emoji 跨边界；校验契约、字节数、终态上报和 outbox 清空。 |
| 4 | 本次修复。`apps/server/src/http/contracts.ts:44` 允许受限地区子标签，保留 Neural 后缀和字母/长度约束。 | 新增 `test/http/tts-contract.test.ts`，接受辽宁/陕西等真实形状，拒绝空段、缺后缀、注入、路径与过长输入。 |
| 5 | 本次修复。`storage-policy.ts:227` 在 maintenance 的 finally 中失效用量缓存，覆盖成功删除及删除后抛错；原有写失败失效逻辑保留。 | `storage-policy.test.ts` 新增两种维护结果，检查即时用量和释放后的配额复用。 |
| 6 | 本次修复。`reflection-permissions.spec.ts:114` 发送按钮宽度断言改为 >=44；未改样式、快照或容差。 | 该文件全部 4 项 E2E 通过。 |
| 7 | 本次修复。`extension-archive.ts:899` 丢弃归档 lifecycleHooks（含 callable），并报告 skipped；删除恢复批准及写入接口、background 恒 true 回调和无必要的 Hook 回滚写入。本机 Hook 保留。DriveView 两处确认文案同步。 | archive 测试覆盖有/无 runtime、callable、本机 Hook 保留、旧批准回调也不能放行、skipped；DriveView 两个 UI 分支验证提示与结果。 |

pageAutomations 评估：`page-automation-schema.ts:10`、`:87` 只允许 `remove/hide`，对象 strict；`page-automation.ts:459` 仅执行对应 DOM 操作，没有任意脚本入口，因此保留声明式规则导入。归档注入 `source` 字段的测试明确要求 `INVALID_CONFIGURATION` 和“页面自动化规则 归档格式无效”。

1–7 均在本次完成，没有留待协调人修复的条目。

## 门禁实测

| 命令 | 结果 |
| --- | --- |
| `pnpm install --frozen-lockfile` | PASS，lockfile 未变 |
| `pnpm typecheck` | PASS |
| `pnpm --filter @web-assist/extension test` | PASS，317 files / 3409 tests |
| `pnpm --filter @web-assist/agent-core test` | PASS，15 files / 306 tests |
| `pnpm --filter @web-assist/companion test` | PASS，9 files / 101 tests |
| `pnpm --filter @web-assist/server test` | PASS，246 tests |
| `pnpm build` | PASS，全 workspace |
| `node scripts/check-style-tokens.mjs` | PASS |
| `node scripts/check-button-accessible-names.mjs` | PASS |
| `pnpm test:scripts` | PASS，68 tests |
| `pnpm audit` | PASS，No known vulnerabilities found |
| 改动的 21 个 TS/TSX 文件逐个 `pnpm exec biome check <file>` | PASS，0 error；r4c 的原有非空断言有 1 warning |
| `pnpm --filter @web-assist/extension exec playwright test r4c-queue.spec.ts r4a-toast-followup.spec.ts reflection-permissions.spec.ts` | PASS，12/12 |

`security.test.mjs` EPIPE 和 `SettingsView.test.tsx` 的已知偶发失败均未触发，无需失败重跑。实现阶段修正过新测试的备份 schemaVersion 假设和一个 unknown 类型检查，最终 typecheck、全量测试均通过。全量门禁后仅加强了归档注入的拒绝原因断言，单文件复验 20/20。

反向验证：逐项换回基线实现，A 路由、A 夹具、B1、B2、B3、B4、B5、B7 共 8 组全部按预期失败；均在 finally 恢复修复源码。不是靠删测试或放松断言通过。

E2E 使用本机仓库 Playwright runner、独立临时 profile、实际加载此 worktree 的 0.83.0 构建；provider 为本地夹具。没有真实登录态、生产服务或原生 Chrome Side Panel 体验结论。测试 context/profile 已由 fixture 清理，协作占用已释放。运行日志和 mutation 记录在 `/tmp/r6-results/`；截图在 `/tmp/r4a-artifacts/shots/`、`/tmp/r4c-shots/`。

## 交叉审阅

两路均已完成，结论均为“无已确认阻塞发现”。审阅者只读，均未复跑测试；上述运行证据由主 agent 实测。

- Claude Code，经默认 `aigate` 网关别名；真实上游模型不可见。Paseo agent `9be02683-5c33-41fb-b60e-7b04237121ed`。
- Grok Build CLI，Paseo 使用默认 `grok-4.7`；审阅进程未独立确认底层模型名。Paseo agent `c2941823-3570-4e1c-9774-ca1570a5267c`。
- 两路均读完固定完整 diff（含两个新测试文件，1348 行），SHA-256 `969149ff3862b55629ba4bbe85b2d1ca9186e116e7afe32abedecca73337770d`，base 为上述 `5b469d9`。实际核查路由与错误信封、tab 夹具、Drive 迁移、ProviderStreamError、Remote 契约/outbox、存储用量缓存、归档恢复和声明式规则 schema；均另核实了最终加强的归档拒绝原因断言。此结果文档不在固定代码审阅 diff 内。

截图示例：[侧栏权限保存 toast](/tmp/r4a-artifacts/shots/sidepanel-toast-live.png)、[360px 排队指令](/tmp/r4c-shots/running-queue-360.png)。真实 TTS 上游未调用，本次验证覆盖语音名输入契约。
