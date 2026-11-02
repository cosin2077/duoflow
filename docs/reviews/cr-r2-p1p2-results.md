# CR R2 P1/P2 修复交付

日期：2026-11-02。分支：`fix/cr-r2-p1p2`，基线 `d543b9499f52712d2665dd139d4a1647668cdc88`（进场与 origin/main 一致）。仅修改当前独立 worktree；不合并、不推送、不提 PR。Node v24.21.0 / pnpm 9.15.9。

## 逐条核对

以下证据行号均为本分支最终源码。扩展路径前缀为 `apps/extension/src/`。

| 项 | 结论与实现证据 | 回归测试 |
| --- | --- | --- |
| 1 | **本次修**：移除归档脚本转 skills 的路径（`features/backup/extension-archive.ts:595`）；原生内嵌备份也保留本地脚本/skills，不导入执行代码（`:930`）。**已修**：config 的 globalToolsRaw / siteToolsRaw 本就只报告、不写入（`features/server/config.ts:294`、`:560`）。 | `features/backup/extension-archive.test.ts:32`、`:695`、`:852`；`features/server/config.test.ts:183`。分别验证全局脚本、站点脚本、内嵌备份无法产生 skills 或改写本地脚本。 |
| 2 | **本次修**：保留本机已有 profile 的 baseUrl、激活 profile、站点 baseUrl；新增 profile 不导入；连接改写列入 skipped（`features/server/config.ts:68`、`:333`、`:589`）。内嵌归档也执行同一策略（`features/backup/extension-archive.ts:933`）。 | `features/server/config.test.ts:55`，及 legacy apiBase / site apiBase 用例；归档内嵌备份用例。 |
| 3 | **已修**：取消流反向 destroy 上游、gzip/br/deflate 解压及解压后限额已存在（`apps/companion/src/capabilities/http.ts:283`、`:313`）。**本次修**：补 304 null body，保留 204/205（`:273`）。 | `apps/companion/src/capabilities/http.test.ts:58`；已有流式 abort、redirect socket close、三种编码、解压炸弹及损坏编码测试全部通过。 |
| 4 | **已修**：脚本执行器的 `<all_urls>` 已显式传 `"all"`；normalizer 已默认拒绝且 `redirect: "error"`（`features/artifacts/tool-result.ts:172`、`:181`）。**本次修**：统一为 page/user-script/server/companion/background/cdp/content 注入来源策略，非 HTTP 页面不会变成 HTTP 来源授权（`features/tools/dispatcher.ts:51`）。 | `features/tools/dispatcher.test.ts` 的七类执行器参数化用例及无 HTTP 来源用例；`features/artifacts/tool-result.test.ts` 的默认拒绝、显式 all、无凭据/无重定向用例。 |
| 5 | **本次修**：归档结果返回 skipped，经 Server/Drive service 与 RPC parser 保留；两种 Drive 布局均在现有 status 结果中展示（`features/backup/extension-archive.ts:1017`；`features/settings/DriveView.tsx:359`、`:556`）。 | `features/backup/extension-archive.test.ts`；`features/drive/backup.test.ts:38`；`features/drive/source.test.ts:8`；`features/settings/DriveView.test.tsx:26`。 |
| 6 | **已修**：E2E 已通过 worker → chrome.tabs.sendMessage 可信通道发送（`apps/extension/e2e/r4a-toast-followup.spec.ts:16`）。**本次修**：可信 parser 保留 warning，窄屏测试恢复 warning 发送与三个 warning toast 的断言（`:72`、`:74`）。 | `content/shell-command-bus.test.ts:61`；toast E2E **7/7**，使用独立 headless Chromium profile、当前 worktree 扩展构建，未操作持久浏览器或登录态。截图：`/tmp/r4a-artifacts/shots/`。 |
| 7 | **本次修**：browser_tab_open 描述明确仅 HTTP(S)，列出受保护页/扩展页/file/data 不支持（`features/browser-control/tools.ts:121`）。 | `features/browser-control/tools.test.ts`：实际 schema 拦截非 HTTP(S)，同时断言描述中的 HTTP(S) 与受保护页限制。 |
| 8 | **本次修**：404 复用带 5 秒期限、8 MiB 排空上限的 drainRequestBody（`apps/server/src/app.ts:320`）。 | `apps/server/test/reliability/health-cors-rate-limit.test.ts:11`：真实 HTTP socket，分段上传 1 MiB，上传结束前不得提前回包，完整收到 404 JSON，下一请求复用连接。 |

取舍：同机恢复继续使用原地址、密钥与模型元数据；归档不能改变凭据的目的地。新设备或新增 provider 需手动配置连接地址。归档不会恢复可执行脚本，已有本地脚本保留。

## P3

- **已修**：100.64/10、198.18/15、TEST-NET、240/4 的拒绝与相邻公网边界测试已存在（`apps/companion/src/capabilities/http.ts:70`；`http.test.ts:123`）。
- **本次修**：Teredo 同时检查服务器与取反的客户端 IPv4；ISATAP 检查内嵌 IPv4（`apps/companion/src/capabilities/http.ts:130`、`:135`）。拒绝私网及放行公网对照测试通过。
- **本次修**：中文无匹配候选只列工具，不写 grants；准确名称再次搜索后才允许 resolve（`features/agent/tool-discovery.ts:170`；`tool-discovery.test.ts:136`）。
- **本次修**：所有租户 remote 均失败时 readiness 返回 503；一个租户可用则仍返回 200（`apps/server/src/http/routes/health-routes.ts:66`；`apps/server/test/reliability/metrics-readiness.test.ts:14`）。
- **无需修改**：进场及收尾 `git diff -- AGENTS.md` 均为空，没有本任务无关改动可删除。

## 失效验证

临时撤回修复的 **15 个变异全部被测试捕获**：上游脚本→skills、内嵌脚本、legacy/profile/site 连接改写、304、执行器来源、skipped 结果、skipped UI、warning 降级、tab 描述、404 排空，以及 Teredo/ISATAP、候选 grants、readiness。变异均已撤回。

404 首版测试只检查最终响应及连接复用，变异仍通过；已补“上传未结束不得提前回包”断言，重新验证变异失败。未改快照或放宽容差。

日志：`/tmp/cr-r2-mutations.log`、`/tmp/cr-r2-mutation-results.json`、`/tmp/cr-r2-mutant-*.log`。

## 门禁

| 命令 | 真实结果 |
| --- | --- |
| `pnpm install --frozen-lockfile` | exit 0，lockfile 无变化 |
| `pnpm typecheck` | exit 0，最终日志 `/tmp/cr-r2-typecheck-final.log` |
| extension 单测 | exit 0，最终 312 文件 / 3305 项通过；日志 `/tmp/cr-r2-extension-final.log` |
| `pnpm --filter @web-assist/companion test` | exit 0，8 文件 / 89 项通过 |
| `pnpm --filter @web-assist/server test` | exit 0，232 项通过（包含相关测试及 legacy security） |
| `pnpm build` | exit 0，最终日志 `/tmp/cr-r2-build-final.log` |
| `node scripts/check-style-tokens.mjs` | exit 0，全部通过 |
| `node scripts/check-button-accessible-names.mjs` | exit 0，83 文件 / 352 个按钮通过 |
| `pnpm test:scripts` | exit 0，61 项通过 |
| `pnpm audit` | exit 0，无已知漏洞 |
| 逐文件 Biome | 27 个 TS/TSX 文件逐个检查，0 error / 0 warning；Markdown 无适用规则，`git diff --check` 通过 |
| toast E2E | exit 0，7/7 通过 |

已知偶发的 `security.test.mjs:271 EPIPE` 与 `SettingsView.test.tsx:820` 本轮最终门禁均未出现。首次定向测试曾因新 worktree 缺 `.wxt/tsconfig.json` 未启动，正常执行 `wxt prepare` 后恢复。开发过程中的新增测试夹具/返回契约适配失败均已修正，未修改快照或容差。

本交付是源码、单测、构建与隔离扩展 E2E 的结果，不代表已合并或部署。运行日志均位于 `/tmp/cr-r2-*.log`。
