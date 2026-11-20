# 开源发布清单（公仓内容边界）

本文件定义「公仓发布什么」。私仓是唯一真相源；公仓是发布产物，由发布脚本按本清单从私仓拷贝白名单路径生成。

设计要点：

- **共享文件逐字节一致**：公仓里的共享文件必须与私仓对应 tag 完全相同（内容、路径）。这样社区提的 PR 可以原样以 patch 形式导回私仓评审。
- **公仓独有的 overlay**：`LICENSE`、`README.md`、`CONTRIBUTING.md`、`SECURITY.md`、`.github/` 等在公仓里可以存在、保持独立，不要求与私仓一致。
- **单向同步 + squash 发布**：每个版本在公仓是一个 squash commit（提交信息 = 版本号 + 变更摘要），不搬运私仓的中间开发历史。

## 随公仓发布

| 路径 | 说明 |
| --- | --- |
| `apps/extension/**` | 扩展本体（源码、entrypoints、e2e 测试） |
| `apps/server/**` | 可选 Node.js Server |
| `apps/companion/**` | 可选 Native Companion |
| `apps/website/**` | 官网生成器（不含构建产物 `dist/`、`release/`） |
| `packages/**` | 共享包（contracts / agent-core / brand） |
| `scripts/**` | 构建与门禁脚本；上游对账脚本保留，但它们在无上游 git 仓库时会自动跳过对应测试 |
| `docs/architecture.md`、`docs/security.md`、`docs/alignment.md`、`docs/design/**`、`docs/README.md` | 面向外部读者的架构 / 安全 / 对齐 / 设计文档 |
| `docs/agent-evaluation.md` | Agent 评估方式说明 |
| `biome.json`、`tsconfig.base.json`、`package.json`、`pnpm-workspace.yaml`、`pnpm-lock.yaml`、`.gitignore` | 工程配置 |
| `AGENTS.md` | 面向编码 Agent 的通用项目说明（已去除私有基础设施与个人配置） |

## 不随公仓发布（保留在私仓）

| 路径 | 原因 |
| --- | --- |
| `docs/reviews/**` | 约 2500 份开发期界面评审与截图（约 248MB），是内部迭代档案，对公仓读者无意义且泄露验证细节 |
| `docs/validation/**`、`docs/t116-handoff/**`、`docs/deployments/**` | 内部分轮验收 / 交接 / 部署记录 |
| `docs/alignment-plan.md`、`docs/research/**` | 内部执行历史与后续路线研究 |
| `docs/upstream-*.json`、`docs/upstream-source-ledger.json` | 对着上游做对账的开发期账本 |
| `qa.md`、`todo.md`、`upgrade.md` | 私仓的验证记录 / 待办 / 原生增强流水，含大量只有维护者需要的细节 |
| `artifacts/**`、`media/**`、`.ui-audit-*` | 临时走查产物与宣传素材 |
| `local-LLM-key.md`、`.env*` | 本地凭据（已在 `.gitignore`） |

> 注意：`docs/reviews` 等目录仍会被私仓的 e2e 用例当作截图输出目录使用（例如 `r6-ui`、`r9-sidepanel` 写入 `docs/reviews/...`）。因此这些目录只能在**发布时排除**，不要在私仓里删除或改名，否则 e2e 会写失败。

## 发布步骤（草案）

1. 在私仓把准备发布的版本合入 `main` 并打 tag（例如 `oss/v0.91.0`）。
2. 运行发布脚本：按本清单拷贝白名单路径到公仓工作树，套用公仓 overlay 文件。
3. 脚本校验：共享文件集合与私仓 tag 逐字节一致（除 overlay 外无缺漏、无多余）。
4. 在公仓提交一个 squash commit，信息形如 `v0.91.0: <一句话摘要>`。
5. 推送公仓；CI 自动跑 `check / typecheck / test / build`。

## 维护约定

本清单是第一版草案。发布脚本 `scripts/publish-oss.mjs` 应与本文件保持一致：清单变了，两者同改，否则会出现「文档说不发、脚本却发了」的漂移。
