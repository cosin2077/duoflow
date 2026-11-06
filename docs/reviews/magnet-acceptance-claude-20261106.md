# 磁力区域收口只读复核（Claude，独立执行）

[FROM: de-89-106-76-132/codex] 派发任务 · 复核人：Claude（本机） · 2026-11-06
对象：/root/worktrees/acceptance-sequential 工作区（feature/acceptance-sequential，未提交增量），相对 main dc0c5d5。

## 结论

**可以诚实标注 native-upgrade-verified**，在既定外部边界内成立：验证口径 = 固定区域 parity + 真实 Server HTTP 集成 + 受控本地索引传输；实时公网站点可用性/TLS 不作 SLA（与任务书一致）。附 2 条应记录的原生差异（不阻塞，见「边界与差异」）。

## 独立复核证据（本人亲自跑，非转述）

| 项 | 结果 | 来源 |
| --- | --- | --- |
| 区域 hash 钉定 | sha256 `7907bf56…dd83` 与测试一致；区域=上游 7ad6548 第 30103..30226 行共 124 行，首行 search_magnet 注释、尾行 waLog，实测吻合 | node 直算 `scripts/upstream-snapshot.mjs`（UPSTREAM_COMMIT=7ad6548e66…） |
| 单元/parity/HTTP 测试 | **44 passed**（magnet-fetch.test.ts + magnet-fetch-http.test.ts + magnet-search-parity.test.ts，7.44s）。主线程报 43，我实测 44，多 1 个，均绿 | 本人运行 `pnpm vitest run`（3 文件） |
| Server fetch 网关/重定向 | 4 passed（fetch-gateway.test.ts、fetch-redirect.test.ts） | 本人运行 `pnpm exec tsx --test` |
| Server 安全套件 | 15 passed，含「服务端抓取拒绝 localhost 与私网目标」SSRF 用例 | 本人运行（先 `pnpm build`） |
| typecheck | extension（WXT types）+ server（tsc --noEmit）均通过 | 本人运行 |

主线程声称、我**未复跑**的：dev E2E 全链（三站成功→502→截断→私网重定向→恢复，真实 MV3 + 真实 Server）。该证据保持主线程归属，不当作我独立跑过。

## 五个重点项逐项核验（代码+测试双证据）

1. **HTTP status/truncated 拒绝**：`magnet-fetch.ts:47-50` 对非 2xx 抛 PROVIDER_ERROR（retryable=true）、truncated 抛 PROVIDER_ERROR（retryable=false）。服务端 ok:true 响应含 `status/truncated`（fetch-gateway.ts:309-315），且 Fastify 响应 schema `FetchResultSchema` 含 `truncated`（apps/server/src/http/contracts.ts:222），不会被序列化剥掉。真实 HTTP 测试（502/210KB>200KB cap）通过。注意 Server 的 ok 标志不是目标 HTTP status——`/fetch` 失败时回 HTTP 400（fetch-file-routes.ts:52），扩展侧 `ServerClient.request` 对非 2xx 抛 `ServerHttpError`（client.ts:322），两者分层正确。
2. **仅传输层重试 2 次**：`magnet-fetch.ts:42` `ServerHttpError || attempt===2` 即抛；401/403/400/503 单次不重试（单测钉定）；TypeError 传输失败 1s/2s 退避共 3 次尝试（fake timers 单测验证时序与 `vi.getTimerCount()===0`）。与上游 `fetchHtml` 的 `gmFetch retries:2`（区域第 20 行）语义对应，但上游 gmFetch 的重试不分层，native 的 HTTP-结论性/传输-重试分类是已声明的原生差异。
3. **取消关闭底层请求且不发下一跳**：扩展→Server：`request` 把外层 signal 桥接到内部 fetch（client.ts:302-320）；Server→索引：`whileConnected` 监听 reply.raw close/request.raw aborted（fetch-file-routes.ts:16-34）→ `fetchHttpOnce` 的 `transport.request({signal})`（fetch-gateway.ts:206）由 Node 销毁在途请求；`fetchOne` 每跳后 `throwIfAborted()`（fetch-gateway.ts:295）不发下一跳；`catch` 先 `throwIfAborted` 再返回 ok:false（fetch-gateway.ts:318），取消不会变成部分成功。真实 HTTP 实测 activeSlowRequests 1→0，且中止后新请求恢复。
4. **鉴权保持**：fixture 用真实 `buildApp`+`WA_AUTH_TOKEN`，错误 token → 401（`ServerHttpError`，结论性不重试），正确 token 全链通。
5. **私网保护保持**：`resolvePublicAddresses`+`isPublicIp` 未改（fetch-gateway.ts:70-135），连接用钉定地址（lookup 覆写，防 rebinding）；实测直连 127.0.0.1 与 302→127.0.0.1 均被拒（400）。fixture 只映射三个索引域名到本地（magnet-server-process.mjs:52），其余目标走真实 SSRF 守卫——E2E 网络映射诚实。

## 边界与应记录的原生差异（不阻塞标注）

1. **共享客户端 8s 超时 vs 服务端 25s 抓取上限 vs 工具层 20s 预算**：background 接线用共享 `new ServerClient()`（background.ts:648），默认 `timeoutMs=8_000`（client.ts:149）。索引单跳 >8s 时：8s 超时→传输重试→8s→退避中撞上工具层 20s 终止，第三次尝试永远发不出去——**8~20s 慢站点在 native 必失败，而上游（gmFetch 无单次上限、共享 20s 窗口）会成功**。这是共享客户端默认值与磁力层的涌现交互，非磁力代码缺陷，也不违反钉定区域契约（区域本身对 fetch 层无时序假设），但属真实行为差异，建议记录或在后续批次为该调用显式传 `timeoutMs`（`ServerRequestOptions` 已支持）。按任务要求本轮不改产品代码。
2. **UA 与 token 编码的良性偏离（测试已文档化）**：服务端 UA 为 `web-assist-server/x`（fetch-gateway.ts:207）而非上游浏览器 UA，可能影响有 UA 过滤的站点（属实时可用性边界）；u3c3 token 正则 native 接受单引号并 encodeURIComponent（research-tools.ts:1044-1046），上游仅双引号且不编码——两者均让 native 在上游会失败处成功，测试以「native」命名明确标记，属良性声明偏离。

## 范围核对

已覆盖：magnet-fetch.ts+2 测试、background.ts 接线（旧 safeFetchText 32 行删除→createMagnetIndexFetcher 单点接入，无孤儿）、research-tools.ts 聚合（`ok: found.some(site=>site.ok)`，全败时 ok=false，与 E2E 断言一致）、Server 三文件、E2E spec+fixture（已读并核验逻辑，未运行——浏览器在本任务禁用）。
范围外（同工作区他人未提交改动，未触碰）：executor.ts、sandbox-verifier.*、development-build.spec.ts、web-ext.config.ts。

**最终判断：124 行区域在「固定 parity + 真实 Server HTTP 集成 + 受控本地索引传输 + 实时站点不作 SLA」边界下，标注 native-upgrade-verified 是诚实的；建议随标注记录上述第 1 条慢索引差异。**
