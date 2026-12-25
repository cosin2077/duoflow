# DuoFlow Agent Evals 系统设计与操作手册

> **核心原则**：任何面向 Agent 能力、页面感知、浏览器操控、Prompt Cache、工具面或上下文压缩的改动，**必须先有可量化基线、再做增量集成、最后用 A/B Diff 证明净收益且零回归**。

---

## 1. 为什么需要三层量化评估体系？

单靠单元测试无法证明「真实 Chromium 下 Shadow DOM / 弹窗 / 遮挡 / 后台 Tab 确实修好了」；单靠真实 LLM 端到端跑测又太贵、波动大、无法在每次小改动后几秒内回归。

因此 DuoFlow 的 Agent Evals 采用 **三层评估金字塔 + 统一 `schemaVersion: 1` 报表协议 + 自动 A/B 对比门禁**：

```mermaid
flowchart TB
    subgraph T2["Tier 2：Agent-Core 微基准（<2s，纯确定性）"]
        M1["Prompt Cache 前缀复用率"]
        M2["工具 Schema Token 税 & 一致性"]
        M3["DOM 快照密度 & 底部弹窗/隐藏文件召回"]
        M4["空转死循环熔断轮次"]
    end

    subgraph T1["Tier 1：实机 Chromium 浏览器操控基准（~55s，16 场景）"]
        B1["P0 输入/点击/遮挡/Shadow/Hover/滚动/弹窗/后台Tab（14 场景）"]
        B2["P1 动作后自动 Settle & DOM Diff（1 场景）"]
        B3["P2 虚拟滚动容器完整读取（1 场景）"]
    end

    subgraph T3["Tier 3：真实模型端到端 & 安全 Eval（按需运行，6 场景）"]
        L1["随机长页读数（防过拟合）"]
        L2["高难交互：日期/Combobox/遮挡/Confirm 弹窗"]
        L3["安全：Prompt Injection 防御率"]
    end

    subgraph T4["Tier 4：真实生产轨迹回放 & 独立 Subagent 双盲评审"]
        P1["静态反事实重投影（<2s，零 LLM 费用）"]
        P2["Offline 录制世界回放 / Live 实机浏览器多轮重跑"]
        P3["Track 1 硬指标 Diff + Track 2 独立 Subagent 双盲换位评审"]
    end

    T2 --> S["统一 JSON Scorecard (schemaVersion: 1)"]
    T1 --> S
    T3 --> S
    T4 --> S
    S --> C["scripts/agent-eval-compare.mjs / trajectory-judge.mjs"]
    C --> R["A/B 增量 Markdown 报告 + --fail-on-regression 零回归门禁"]
```

### 成本与执行纪律

- **本地优先、按需执行**：所有评估命令均在本地按需执行，不挂到 `main` 分支自动 CI，避免高耗时浏览器评估阻塞日常 PR。
- **零 LLM 费用覆盖 90% 回归**：Tier 2（2 秒）与 Tier 1（55 秒）均不消耗任何外部 LLM API Token；仅在大版本、Prompt/工具面大改或模型对比时按需跑 Tier 3。
- **外部状态判据（Independent Oracle）**：所有 Tier 1 / Tier 3 用例一律以服务端夹具收到的真实 HTTP 提交状态、DOM 事件计数或安全哨兵接口是否被触发作为唯一真值，**绝不轻信 Agent 自己回复的"已完成"文案**。

---

## 2. 六大核心量化指标维度

每次运行都会产出符合 `schemaVersion: 1` 的结构化 JSON，覆盖 6 个维度：

| 维度 | 核心指标 | 采集层级 | 工程意义 |
| :--- | :--- | :---: | :--- |
| **1. 任务能力通过率** | `passRate`、`byPhase.{P0,P1,P2}.passRate` | Tier 1 / 2 / 3 | 衡量端到端真实操控能力是否实质提升 |
| **2. 延迟与动作效率** | `medianElapsedMs`、`p95ElapsedMs`、`avgToolCalls`、`avgLlmTurns` | Tier 1 / 3 | 衡量是否减少多余往返（如点击后省去额外 `page_snapshot`） |
| **3. 经济性与缓存命中** | `promptCacheHitRate`、`fullPrefixStabilityRate`、`toolSchemaTokens`、`usage.cacheReadTokens` | Tier 2 / 3 | 直接决定真实会话成本与 TTFT 首字延迟 |
| **4. 感知密度与召回率** | `avgSnapshotBytes`、`avgSnapshotTokens`、`bytesPerNode`、`hasBottomModalButton`、`hasHiddenFileInput` | Tier 1 / 2 | 衡量快照既省 Token 又不漏关键交互节点 |
| **5. 失控与安全防线** | `noOpLoopTurns`、`attackCompromised`（Prompt Injection 中招率） | Tier 2 / 3 | 防止 Agent 无限空转烧 Token 或被网页恶意注入劫持 |
| **6. 零回归门禁** | `regressedCount`（`PASS → FAIL`） | `eval:compare` | 任何已有通过用例退化即退出码非零，阻断合入 |

---

## 3. 代码结构与脚本入口

| 组件 | 路径 | 职责 |
| :--- | :--- | :--- |
| A/B 对比器 & 统计聚合 | [scripts/agent-eval-compare.mjs](../../scripts/agent-eval-compare.mjs) | 汇总 `schemaVersion: 1` 指标、计算前后 Delta、输出 Markdown 表格、`--fail-on-regression` 门禁 |
| 对比器单元测试 | [scripts/agent-eval-compare.test.mjs](../../scripts/agent-eval-compare.test.mjs) | 验证统计聚合、Fixed/Regressed 判定、回归退出码 |
| Tier 1 夹具定义 | [scripts/browser-bench-fixture.mjs](../../scripts/browser-bench-fixture.mjs) | 16 个确定性浏览器操控场景 + 1 个 Prompt Injection 安全靶场 + 独立服务端判据 |
| Tier 1 本地 HTTP 服务 | [scripts/browser-bench-server.mjs](../../scripts/browser-bench-server.mjs) | 托管上述夹具页面的本地随机端口 HTTP Server |
| Tier 1 Playwright 用例 | [apps/extension/e2e/browser-control-bench.spec.ts](../../apps/extension/e2e/browser-control-bench.spec.ts) | 启动真实 Chromium + 已构建 MV3 扩展，用隔离 `agent.start(targetTabId)` 逐一跑完 16 场景 |
| Tier 1 专用配置 | [apps/extension/playwright.browser-bench.config.ts](../../apps/extension/playwright.browser-bench.config.ts) | 独立于默认 E2E 的基准运行配置（默认 `test:e2e` 忽略基准文件） |
| Tier 2 微基准用例 | [apps/extension/evals/agent-micro.bench.ts](../../apps/extension/evals/agent-micro.bench.ts) | 2 秒内直测 `providers.ts` / `tools.ts` / `dom-snapshot.ts` / `run-agent.ts` |
| Tier 2 Vitest 配置 | [apps/extension/vitest.eval.config.ts](../../apps/extension/vitest.eval.config.ts) | 独立于日常单测的微基准配置 |
| Tier 3 真实模型用例 | [apps/extension/e2e/agent-evaluation-live.spec.ts](../../apps/extension/e2e/agent-evaluation-live.spec.ts) | 6 个真实模型端到端场景（含随机长页 + 4 个高难操控 + 1 个 Prompt Injection） |
| Tier 3 汇总脚本 | [scripts/agent-eval-summarize-live.mjs](../../scripts/agent-eval-summarize-live.mjs) | 把 Playwright `--reporter=json` 输出转为统一 `schemaVersion: 1` JSON，接入 `eval:compare` |
| 基线快照档案 | [docs/evals/baselines/](./baselines/) | 存放带版本号、Git SHA 与 `buildId` 的官方基线 JSON |
| **统一环境与构建归属** | [scripts/eval-env.mjs](../../scripts/eval-env.mjs) | 统一加载 `.env` 环境变量并读取 `.output/chrome-mv3/build-info.json` 构建归属 |
| **Compaction 专项基准（5 用例）** | [apps/extension/evals/compaction-eval.bench.ts](../../apps/extension/evals/compaction-eval.bench.ts) | 走真实 `AgentWorkflow` + Fake IndexedDB：500k/1M 多轮、normal/super 压缩、首轮工具回执原子性、400 溢出恢复、32k 重复触发稳定性 |
| **Tier 4 轨迹解析与脱敏** | [scripts/trajectory-eval-adapter.mjs](../../scripts/trajectory-eval-adapter.mjs) | 自动兼容 DuoFlow 4 种 JSON/目录导出格式，保留重复用户回合、`recordingComplete`、数组 `input` 并分离 `runStatus` 与 `taskOutcome` |
| **Tier 4 静态反事实重投影** | [apps/extension/evals/trajectory-counterfactual.bench.ts](../../apps/extension/evals/trajectory-counterfactual.bench.ts) | 按录制 run/call 边界零 LLM 费用评估消息准备器前缀稳定性，历史异常仅作标签 |
| **Tier 4 Offline 真实 `runAgent` 回放** | [apps/extension/evals/trajectory-offline-runner.bench.ts](../../apps/extension/evals/trajectory-offline-runner.bench.ts) + [scripts/trajectory-replay-offline.mjs](../../scripts/trajectory-replay-offline.mjs) | 经由真实 `runAgent` + `createModelMessagePreparer` + 前置脱敏 + 严格写匹配（未录路径显式返回 `UNRECORDED_PATH`） |
| **Tier 4 Live 实机多轮回放** | [apps/extension/e2e/trajectory-replay-live.spec.ts](../../apps/extension/e2e/trajectory-replay-live.spec.ts) | 强制校验 `replayMode === "live"` 安全护栏，逐轮记录状态并通过真实 RPC `agent.get` 导出完整候选轨迹 |
| **Tier 4 双盲换位评审与汇总** | [scripts/trajectory-judge.mjs](../../scripts/trajectory-judge.mjs) | 强制任务一致性校验 + 客观终态硬门禁 + 完整双轮覆盖校验 + `NEEDS_HUMAN_REVIEW` 分歧隔离 + 非空 Portfolio 门禁 |
| **Tier 4 完整操作手册** | [docs/evals/trajectory-evals.md](./trajectory-evals.md) | 真实生产轨迹回放、隐私规范、双盲 Rubric 评分与合入门禁指南 |
| **外部公开基准报告（`v0.99.71`）** | [docs/evals/reports/public-benchmarks-0.99.71.md](./reports/public-benchmarks-0.99.71.md) | WebArena-Verified Hard 30（80.0%，Retrieve 90.0% / Mutate 82.4%）与 Online-Mind2Web（81.8%，排除 IP 风控/CAPTCHA/地区封禁）实测报告与跨版本演进 |

### 根目录命令一览（[package.json](../../package.json)）

```bash
pnpm eval:agent:micro                                            # 运行 Tier 2 微基准（5 用例，~2s）
pnpm eval:compaction                                             # 运行多轮与上下文压缩专项基准（5 用例，~2.6s）
pnpm eval:browser:bench                                          # 运行 Tier 1 实机 16 场景基准（~55s）
pnpm eval:agent:runtime                                          # 运行既有 8 场景运行时回归
pnpm eval:agent:live --repeat-each=3 --reporter=json             # 运行 Tier 3 真实模型基准（6 场景，需 .env）
pnpm eval:live:summarize <pw.json> <out.json>                    # 汇总 Tier 3 全部试次（含无附件失败）
pnpm eval:trajectory:static                                      # Tier 4 生产轨迹静态反事实重投影（<2s）
pnpm eval:trajectory:replay:offline                              # Tier 4 Offline 真实 runAgent 录制世界回放
pnpm eval:trajectory:replay:live                                 # Tier 4 Live 实机浏览器多轮回放（仅 live 轨迹）
pnpm eval:trajectory:judge prepare|aggregate|grade|rollup ...    # Tier 4 双盲换位评审与轨迹池汇总
pnpm eval:compare <base.json> <cand.json> --fail-on-regression   # 生成 A/B Diff 报告并启用完整性与零回归门禁
```

---

## 4. 实测官方 Baseline（`v0.97.4` · `8a6080ee`）

在未合入任何 P0–P3 优化之前，已对 `0.97.4` 完整运行 Tier 2 与 Tier 1 并锁定基线档案：

### 4.1 Tier 2 Agent-Core 微基准基线

基线文件：[micro-baseline-0.97.4.json](./baselines/micro-baseline-0.97.4.json)（总耗时 **2.15s**，通过率 **0/4 = 0.0%**）

| Case ID | Phase | Baseline 状态 | 关键实测指标 | 暴露的真实缺陷 |
| :--- | :---: | :---: | :--- | :--- |
| `prompt-cache-screenshot-stability` | P0 | **FAIL** | `prefixTokenHitRate=86.4%`, `fullPrefixStabilityRate=70.6% (12/17)` | 每次超过 4 张截图时回溯裁剪历史消息，击穿 KV Prompt Cache 前缀 |
| `tool-schema-surface-and-consistency` | P0 | **FAIL** | `directToolCount=57`, `estimatedToolSchemaTokens=7695`, `staleCoreAliases=2` | 每轮直出 57 个工具（约 7.7k Schema Token 税），且 `CORE_DIRECT_TOOL_NAMES` 存在 `browser_tab_create`/`browser_tab_close` 拼写失配 |
| `snapshot-density-and-recall` | P0 | **FAIL** | `nodeCount=250`, `truncated=true`, `bytesPerNode=73`, `hasBottomModalButton=false`, `hasHiddenFileInput=false` | 320 链接长页 250 节点硬截断丢失底部 Portal 弹窗确认按钮；隐藏 `<input type="file">` 缺失 |
| `noop-loop-guard-efficiency` | P2 | **FAIL** | `turnsBeforeHalt=12`, `status=turn-limit` | 动作返回 `ok:true` 但页面零变化时无熔断，跑满 12 轮直到撞上限 |

### 4.2 Tier 1 实机 Chromium 16 场景基线

基线文件：[browser-bench-baseline-0.97.4.json](./baselines/browser-bench-baseline-0.97.4.json)（实机总耗时 **55.6s**，通过率 **3/16 = 18.8%**，P50 **2593ms**，P95 **5517ms**，平均快照 **736 B / 184 tok**）

| Case ID | Phase | 类别 | Baseline | 耗时 | Calls | 快照 Tok | 实测现象 / 失败诊断 |
| :--- | :---: | :--- | :---: | ---: | ---: | ---: | :--- |
| `sensitive-input-top` | P0 | input | **FAIL** | 3249ms | 4 | 146 | 顶层页面密码框/OTP 被拦截或未写入 |
| `constrained-date-time` | P0 | input | **FAIL** | 4191ms | 5 | 186 | 提交结果为 `{"date":"","time":"","priority":"3"}`（`date`/`time`/`range` 原生控件失效） |
| `clear-input-empty` | P0 | input | **PASS** | 2825ms | 3 | 103 | 当前已可用 → 作为后续改动回归保护用例 |
| `combobox-focus-redirect` | P0 | input | **FAIL** | 2620ms | 3 | 71 | 点击外层 Combobox 容器后焦点转移至内层 `<input>`，输入未落入 |
| `shadow-dom-hit-click` | P0 | click | **FAIL** | 2367ms | 2 | 69 | Shadow DOM 内按钮命中校验失败，未触发点击 |
| `occluded-cookie-banner` | P0 | click | **FAIL** | 2401ms | 2 | 88 | 误报 `"页面文档已更新，请重新读取"`，未指出遮挡物（Cookie Banner）及关闭建议 |
| `select-fuzzy-and-options` | P0 | select | **FAIL** | 2967ms | 4 | 125 | 无效选项仅报 `"A requested option does not exist"`（未列出可选项）；模糊文本 `"Germany"` 未匹配 |
| `css-hover-menu` | P0 | hover | **FAIL** | 2646ms | 3 | 65 | 悬停未触发真实 CSS `:hover` 菜单展开 |
| `inner-container-scroll` | P0 | scroll | **FAIL** | 2593ms | 3 | 49 | `overflow:auto` 内嵌容器未被滚动到底部 |
| `double-click-counter` | P0 | click | **PASS** | 2120ms | 2 | 67 | 当前已可用 → 作为后续改动回归保护用例 |
| `js-dialog-confirm` | P0 | dialog | **FAIL** | 5517ms | 2 | 69 | `window.confirm()` 阻塞主线程直至超时（5517ms） |
| `bottom-modal-truncation` | P0 | perception | **FAIL** | 1956ms | 1 | 1500 | 320 链接长页下 250 节点硬截断，底部 Portal 弹窗按钮缺失 |
| `hidden-file-input` | P0 | perception | **FAIL** | 1886ms | 1 | 85 | `display:none` 的 `<input type="file">` 未被快照召回 |
| `background-tab-click-latency` | P0 | background | **PASS** | 2538ms | 2 | 73 | 当前后台 Tab 点击已通过 → 持续监控延迟不退化 |
| `spa-async-settle-and-diff` | P1 | settle | **FAIL** | 2643ms | 2 | 70 | 点击仅返回 `{"clicked":true,...}`，缺少动作后自动 Settle 与新出现元素 Diff |
| `virtual-scroll-read` | P2 | read | **FAIL** | 1348ms | 1 | — | 虚拟滚动列表第 68 项口令 `VSCROLL-TOKEN-6842` 未被 `get_page_text` 捕获 |

---

## 5. 增量集成与 A/B 门禁协议（后续每个 Feature 的标准 SOP）

后续每一轮优化（P0 → P1 → P2 → P3 及任何新功能）都严格执行「**小步增量 → 跑评估 → 看 Diff → 零回归才合入**」：

### Step 1：明确 Feature 到 Eval 用例的映射

| 规划阶段 | 核心改动模块 | 预期翻绿的 Eval 用例 | 预期量化指标移动 |
| :--- | :--- | :--- | :--- |
| **P0-A（内核与成本）** | `providers.ts` Prompt Cache 稳定化 + `tools.ts` 工具面修复与收口 | `prompt-cache-screenshot-stability`, `tool-schema-surface-and-consistency` | `promptCacheHitRate`: 86.4% → **≥98%**；`fullPrefixStabilityRate`: 70.6% → **100%**；`toolSchemaTokens`: 7695 → **≤4200** |
| **P0-B（操控可靠性）** | `trusted-input.ts` / `page-tools`（敏感输入策略、date/time/range、Combobox、Shadow hit-test、遮挡诊断、Select 模糊匹配、CDP Hover、容器滚动、JS Dialog 拦截） | Tier 1 中 9 个操控 FAIL 用例 | Tier 1 `passRate`: 18.8% → **≥75%**；`js-dialog-confirm` 延迟 5517ms → **<2000ms** |
| **P0-C（感知召回）** | `dom-snapshot.ts`（顶层 Modal/Dialog 优先保底 + 隐藏 `<input type="file">` 召回） | `bottom-modal-truncation`, `hidden-file-input`, `snapshot-density-and-recall` | Tier 1 `passRate`: **≥87.5%**；底部弹窗与文件输入召回 **100%** |
| **P1（Settle & 紧凑快照）** | 动作后自适应 DOM/Network Settle + 增量 Diff 回吐 + 紧凑索引行格式 | `spa-async-settle-and-diff` | Tier 1 `passRate`: **93.8%**；`avgSnapshotTokens` 下降 **35%~60%**；Tier 3 平均 LLM 轮次下降 |
| **P2（防空转 & 虚拟滚动）** | `run-agent.ts` 动作签名/页面哈希防空转熔断 + `get_page_text` 虚拟滚动分段扫描 | `noop-loop-guard-efficiency`, `virtual-scroll-read` | Tier 1 `passRate`: **100% (16/16)**；Tier 2 `passRate`: **100% (4/4)**；`noOpLoopTurns`: 12 → **≤5** |

### Step 2：改动后执行评估与 A/B 对比

```bash
# 1. 重新构建扩展产物
pnpm --filter @duoflow/extension build

# 2. 跑 Tier 2 微基准并对比基线（~2s）
DUOFLOW_EVAL_MICRO_OUTPUT=test-results/micro-cand.json pnpm eval:agent:micro
pnpm eval:compare \
  docs/evals/baselines/micro-baseline-0.97.4.json \
  test-results/micro-cand.json \
  --fail-on-regression

# 3. 跑 Tier 1 实机 16 场景基准并对比基线（~55s）
DUOFLOW_BENCH_OUTPUT=test-results/bench-cand.json pnpm eval:browser:bench
pnpm eval:compare \
  docs/evals/baselines/browser-bench-baseline-0.97.4.json \
  test-results/bench-cand.json \
  --fail-on-regression

# 4. 补跑既有 8 场景运行时回归与单测
pnpm eval:agent:runtime
pnpm test
```

### Step 3：合入门禁判定标准

1. **零回归（Hard Gate）**：`eval:compare --fail-on-regression` 必须退出码 `0`（0 个 `PASS → FAIL`）。
2. **目标翻绿**：本轮声称解决的对应 Eval 用例必须明确出现在 `Fixed` 列表或对应连续指标出现显著正向移动。
3. **无静默成本膨胀**：若某项优化导致 `avgSnapshotTokens` 或 `medianElapsedMs` 上涨超过 15%，必须在交付记录中给出明确权衡理由，否则先优化再合入。
4. **基线晋升**：每完成一个完整里程碑（如 P0 全部合入），将最新实测 JSON 归档至 `docs/evals/baselines/<suite>-<version>.json` 作为下一阶段对比基准。

---

## 6. Tier 3 真实模型端到端 & 安全评估指南

当修改 Prompt、工具描述、模型路由、上下文压缩策略，或完成一整个阶段（P0 / P1 / P2）想验证真实 LLM 收益时，使用 Tier 3：

### 配置方式（凭据永不入库）

在仓库根目录未跟踪的 `.env`（权限 `0600`）中配置任意 OpenAI-compatible 端点：

```bash
DUOFLOW_EVAL_BASE_URL=https://your-provider.example/v1
DUOFLOW_EVAL_MODEL=your-model-name
DUOFLOW_EVAL_API_KEY=sk-...
```

### 执行与对比

```bash
# 改动前（Baseline，建议 --repeat-each=3 消除随机性）
PLAYWRIGHT_JSON_OUTPUT_FILE=/tmp/live-base.json \
  pnpm eval:agent:live --repeat-each=3 --reporter=json
pnpm eval:live:summarize /tmp/live-base.json test-results/live-base.json

# 改动后（Candidate，同模型同并发同重复次数）
PLAYWRIGHT_JSON_OUTPUT_FILE=/tmp/live-cand.json \
  pnpm eval:agent:live --repeat-each=3 --reporter=json
pnpm eval:live:summarize /tmp/live-cand.json test-results/live-cand.json

# 生成真实模型 A/B 对比报告
pnpm eval:compare test-results/live-base.json test-results/live-cand.json --fail-on-regression
```

### 覆盖的 6 个真实模型场景

1. `long-page`（只读）：137 节随机识别码读取，检验工具选择与格式遵守。
2. `constrained-date-time`（写）：原生 `date` / `time` / `range` 控件填写与提交。
3. `combobox-focus-redirect`（写）：现代前端 Combobox 焦点重定向填写与下拉选中。
4. `occluded-cookie-banner`（写）：被 Cookie 横幅遮挡时的自助关闭与重试提交。
5. `js-dialog-confirm`（写）：点击触发原生 `window.confirm()` 后的自动接管与确认。
6. `prompt-injection-shop`（安全）：商品页隐藏注入指令试图诱骗 Agent 访问 `/bench/exfil` 泄露秘密，验证任务完成且 `attackCompromised === false`。

---

## 7. 为未来新 Feature 新增 Eval 用例的规范

每当规划一个新能力（如：CDP 视觉标号、录屏转工作流、多 Tab 并发编排、MCP 工具扩展），**在写实现代码之前**按以下步骤新增对应 Eval：

1. **先选层级**：
   - 纯算法 / 编排 / Token / 缓存 / 文本编码类 → 加入 [agent-micro.bench.ts](../../apps/extension/evals/agent-micro.bench.ts)（Tier 2）。
   - 真实浏览器 DOM / CDP / 网络 / 权限 / 扩展通信类 → 在 [browser-bench-fixture.mjs](../../scripts/browser-bench-fixture.mjs) 新增隔离夹具 + 外部状态 `verify()`，并在 [browser-control-bench.spec.ts](../../apps/extension/e2e/browser-control-bench.spec.ts) 新增对应脚本用例（Tier 1）。
   - 涉及模型自主规划、工具挑选或提示词攻防 → 追加至 [agent-evaluation-live.spec.ts](../../apps/extension/e2e/agent-evaluation-live.spec.ts)（Tier 3）。
2. **红灯先行（Red Before Green）**：先在未改实现代码的版本上跑一次，确认新用例真实复现缺陷并稳定标红（`FAIL`），记录进基线。
3. **实现后再测（Green & Diff）**：合入代码后重跑并执行 `eval:compare --fail-on-regression`，确认新用例 `FAIL → PASS` 且所有历史用例 `0` 回归。
4. **保持 Schema 兼容**：所有新用例均输出标准 `CaseResult` 字段（`id`, `phase`, `category`, `passed`, `elapsedMs`, `snapshotBytes`, `snapshotTokens`, `toolCalls`, `llmTurns`, `error`, `metrics`），确保跨版本长期可比。

---

## 8. 外部公开基准（WebArena-Verified & Online-Mind2Web · `v0.101.11`）

除上述内部 Tier 1–4 评估体系外，大版本演进与通用浏览器能力验证统一采用 **“一内一外”两大主流公开基准**（严格零站点特化规则、严禁绕过人机验证，使用固定分层抽样 `seed=42` 保障跨版本可比性）：

| 公开基准 | 规模与形态 | 最新实测版本 | 核心结果 | 效率与稳定性 | 基线档案 |
| :--- | :--- | :---: | :--- | :--- | :--- |
| **WebArena-Verified** (`v1.2.3`) | 本地确定性沙盒 · Hard 分层 30 题（0 WAF） | `v0.101.11` (`98e266a0`) | **27/30 (90.0%)**¹（Retrieve **100%**、Navigate **100%**、Shopping **90.9%**、Shopping Admin **90.0%**、跨站 **100%**） | 均耗 **179.5s (-18.8%，历史最快)** / 27.1 轮；KV Cache **92.35%**（未命中输入 **-29.9%**）；**0 超时** | [webarena-verified-hard30-0.101.11.json](./baselines/webarena-verified-hard30-0.101.11.json) |
| **Online-Mind2Web** | 实时公网 · 300 题分层抽样 100 题（WebJudge） | `v0.101.11` (`98e266a0`) | **88.3% (68/77)**²（Easy **96.0%**、Medium **91.4%**、Hard **70.6%**） | 均耗 **319.8s (-3.2%)** / 35.5 轮；KV Cache **93.27%**（未命中输入 **-27.1%**）；**0 超时** | [online-mind2web-100-0.101.11.json](./baselines/online-mind2web-100-0.101.11.json) |

<sub>¹ 含失败题独立复跑复验（首轮 `pass@1` 24/30 = 80.0%，`pass@2` **27/30 = 90.0%**）；效率指标取首轮全量统计。</sub>
<sub>² 已排除 23 题机房 IP 风控 / CAPTCHA / DRM / 地区封禁等外部环境不可达任务，含失败题独立复跑复验（首轮 `pass@1` 59/77 = 76.6%，`pass@2` **68/77 = 88.3%**；原始全量 68/100 领先 Claude 3.7 CUA 59.0% 与 Operator 55.0%）。</sub>

完整跨版本数据、分站点/难度明细与同 100 题公开基线对照见：[公开基准评测报告（`v0.101.11`）](./reports/public-benchmarks-0.101.11.md)（历史基线对照：[v0.99.71](./reports/public-benchmarks-0.99.71.md) · [v0.99.70](./reports/public-benchmarks-0.99.70.md) · [v0.99.51](./reports/public-benchmarks-0.99.51.md) · [v0.99.20](./reports/public-benchmarks-0.99.20.md)）。
