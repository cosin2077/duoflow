# 当前验证记录

2026-10-03。本轮仅文档修改；所有代码检查从主工作区执行，使用已有依赖、测试和本机夹具。生产代码起点 `fd0fd75`，扩展 `0.73.2`，Server `0.22.0`；Agent Core 测试包含期间出现的他人未提交测试变更。文档整理位于独立 worktree。

## 本轮结果

| 检查 | 结果 | 说明 |
| --- | --- | --- |
| 全工作区 typecheck | 通过 | Contracts、Agent Core、Companion、Server、Extension；含 WXT prepare |
| 全工作区 build | 通过 | Extension MV3、Server、Companion；扩展 manifest 0.73.2，总体约 5.78 MB；保留既有大 chunk warning |
| Extension Vitest | **1,772 通过 / 2 失败**，208 文件 | 两项 complete-tools 测试均因 client version drift：expected 0.73.2 / received 0.74.0 |
| Contracts | 64/64 通过 | 本轮执行 |
| Agent Core | 184/184 通过 | 包含并行未提交测试，不等同纯 HEAD 测试数量 |
| Companion | 26/26 通过 | 本轮未安装真实用户 Native Host |
| Server | 217/217 通过 | 含本机 HTTP 集成，未部署 |
| scripts | 42/42 通过 | 首轮 sandbox 41/42，唯一失败为 listen EPERM；允许 loopback 后复跑通过 |
| 隔离 Chromium | **7/7 通过** | 页面/frame 注入、Provider fixture 工具链、分支文件复制并重读、跨源导航、Worker 恢复、停止冻结、HTTP Server 连接 |
| `audit:repo` | 通过 | 当前文件与 Git 历史的既有凭据模式检查，不是全类别秘密扫描保证 |
| `audit:upstream` | **失败** | Client dirty 0.74.0，固定 0.73.2 |
| `audit:upstream:index` | **失败** | surface index drift |
| `audit:source-ledger:progress` | **失败** | Client 行数/hash 漂移；初次 observed 73,427，固定 73,320；之后上游继续变化 |
| `audit:server-parity` | **先通过，后失败** | 初次 36 source + 2 native；复读时上游 openapi.ts 出现 dark-mode CSS 修改，明确 source drift |
| 严格 source-ledger | 未另行运行 | progress 已失败；旧账本本就还有 52 个 mapped 区域，不具备 complete 条件 |
| Biome 2.5.9 | **538 errors / 1,211 warnings / 14 infos** | 检查 779 文件；502 errors 来自 vendor minified，其余 29 format、6 organizeImports、1 useExhaustiveDependencies；未自动修复 |
| Markdown 表格最小复现 | 差异已确认 | ReactMarkdown 当前接线把 pipe table 渲染为 p，不生成 table |
| Server 合同注入检查 | 符合当前实现 | health 200；capabilities 无 agent_home_v1；storage/files 与 config/dump 为 404；使用临时空目录并清理 |

**没有运行整套 Chromium E2E，也没有复跑上游 Userscript 全量测试。** 旧文档中的 84/84 和 Userscript 2,008 等数字属于历史记录，不写成本轮结果。测试名中的 “real provider” 是本机 HTTP ProviderFixtureServer，不是真实外部模型。

## 可复现命令

通常使用根 package.json 中的 pnpm scripts。本机默认 pnpm 启动器在受限网络中报告 `ERR_PNPM_PNPM_ENGINE_IDENTITY_UNVERIFIABLE`，这是工具环境问题，本轮没有关闭签名校验、改包管理器或重装依赖。使用已有 `/usr/local/bin/pnpm` 9.15.2 直接执行递归 scripts、或包内 bin；测试 Node 为 v23.11.1，并非 Node 22 专项兼容证明。

```bash
# 根目录：避免根 script 再调用默认 PATH 中受限的 pnpm 启动器
/usr/local/bin/pnpm --recursive --if-present run typecheck
/usr/local/bin/pnpm --recursive --if-present run build
/usr/local/bin/pnpm --filter @web-assist/contracts --filter @web-assist/agent-core \
  --filter @web-assist/companion --workspace-concurrency=1 run test --maxWorkers=1
./node_modules/.bin/biome check .
node --test scripts/*.test.mjs
pnpm --filter @web-assist/server test

# apps/extension 目录
./node_modules/.bin/vitest run --maxWorkers=1
./node_modules/.bin/playwright test \
  e2e/page-shell.spec.ts e2e/agent-workflows.spec.ts e2e/settings.spec.ts \
  e2e/service-worker-recovery.spec.ts \
  --grep 'injects one persistent|executes a page tool|forks a conversation|keeps the run across|connects to the HTTP Server|recovers an active run|user-stopped'
```

Server 和 scripts 的 HTTP fixture、Chromium 在允许本机监听/启动子进程的环境执行。未连接真实 VPS、Google、用户网页或生产模型，也未读取项目 `.env`。

## 验证边界与后续

1. 本机测试证明已覆盖路径能运行，不证明所有 63 工具行为、52 区域或所有页面完全对齐。
2. Worker 测试使用隔离 Chromium 的受控重启；目标 Chrome 的自然休眠、Site Isolation/OOPIF、设备与权限交互仍需验收。
3. OAuth/Drive、用户真实 Provider、生产 Server、跨客户端全量恢复和 Native Host 目标环境本轮未验。
4. 上游持续编辑；初次通过的 server-parity 后来失效，不能冻结早期成功覆盖后续事实。
5. 本轮不修复源代码问题，按 [A01–A09](docs/alignment.md) 继续。

## 文档验收与清理

本地 `main` 与缓存的 `origin/main` 在整理起点均为 `fd0fd75`。自动审批拒绝 `git fetch origin`（remote 信任/本轮范围限制），本轮未拉取远端；不声明远端当前状态。

只提交 Markdown；保留 JSON 账本与测试源码。移除冗余历史计划，修正当前文档职责与相对链接。临时测试输出、脚本与检查日志在提取结果后清理；本轮 fixture 和 Chromium 均已退出，既有构建产物继续用于本地加载。文档变更的文件范围、链接与 diff whitespace 在提交前检查。
