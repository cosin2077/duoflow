# DuoFlow P0-A 正式 A/B 增量评估报告（Prompt Cache 前缀稳定 + 工具面收口）

- **Baseline**：`0.97.13` 之前工作区基线（父提交 `a2a4e9c3` 对应 `0.97.11`，本地构建产物 `0.97.12` / build `d8309d9068c35876`；独立复验基线 `0.97.13` / `cf4e1176` 已在 `browser-use-review.md` 复现相同收益）
- **Candidate**：`@duoflow/extension` `0.97.14`（提交 `83822f32`，构建 `0ec8380cae0c0ae1`；注：跑分在提交前采自父 SHA `cf4e1176`）
- **门禁判定**：✅ **PASS**（Tier-2 `agent-core-micro` 通过 `agent-eval-compare.mjs --expect-fixed prompt-cache-screenshot-stability,tool-schema-surface-and-consistency --fail-on-regression`；Tier-4 与 Stage-B Compaction 通过 `agent-eval-compare.mjs --fail-on-regression`，零回归）
- **口径说明**：Tier-2 中的 `4,725` 为按每工具 135 tokens 粗估的值（尚未低于 `docs/evals/README.md` 中的 `4,200` 长期目标，实测生产请求直出 30 工具为 `4,716` 估算 tokens）；下方 `931,011 tokens` 为按 3 份生产轨迹历史固定轮数（249 轮）外推的 Schema 节省估算，未计入按需折叠工具时偶发 `search_tools` 额外往返。

## 1. 改动范围

1. **Prompt Cache KV 前缀稳定（`apps/extension/src/features/agent/providers.ts`）**
   - 取消 `createModelMessagePreparer` 在同一用户轮次内按消息年龄（`MAX_TOOL_SCREENSHOT_AGE_MESSAGES = 12`）或新截图到达（`latestToolScreenshotIndex`）回溯剥离/改写历史工具截图的行为，确保同轮多步工具调用严格 append-only。
   - 将单请求图片附件预算上限 `MAX_MODEL_IMAGE_ATTACHMENTS` 从 `4` 提升至 `12`（保留 `12 MB` 总字节上限），避免长任务第 5 张及以后的最新截图被静默截断。
   - 保留跨用户轮次边界（`messageIndex < currentUserIndex`）的历史截图省略逻辑，长会话仍由上下文压缩统一回收。
2. **直出工具面收口与别名一致性修复（`apps/extension/src/features/agent/tools.ts`）**
   - 修复 `CORE_DIRECT_TOOL_NAMES` 中与实际注册名不一致的过时别名：`browser_tab_create` → `browser_tab_open`，`browser_tab_close` → `browser_tabs_close`。
   - 将 `CORE_DIRECT_TOOL_NAMES` 从 **57** 个收口至 **35** 个高频核心工具（覆盖全部页面观测/交互、搜索抓取、核心标签页控制、`open_tab` 跨标签委托、脚本/文件/子代理/反思与按需发现代理）；其余 22 个低频/专项工具归类折叠至 `DEFERRED_CATEGORY_RULES`，按需通过 `search_tools` + `call_tool` 发现与调用。

## 2. Tier-2 Agent-Core Micro-Benchmark A/B 对比

| 指标 | Baseline (`0.97.12`) | Candidate (`0.97.14`) | Delta |
| :--- | ---: | ---: | ---: |
| `passRate` | 20.0% (1/5) | **60.0% (3/5)** | **+40.0 pp** |
| `prompt-cache-screenshot-stability` | FAIL (`86.4%` tokenHit / `70.6%` fullStable) | **PASS (`100.0%` / `100.0%`, 17/17)** | **FIXED (+13.6 pp / +29.4 pp)** |
| `tool-schema-surface-and-consistency` | FAIL (`57` tools, `7695` est tok, 2 stale aliases) | **PASS (`35` tools, `4725` est tok, 0 stale)** | **FIXED (-2970 tok, -38.6%)** |
| `progressing-loop-not-falsely-halted` | PASS | PASS | 0 regression |
| `snapshot-density-and-recall` (待 P0-B) | FAIL | FAIL | unchanged |
| `noop-loop-guard-efficiency` (待 P2) | FAIL | FAIL | unchanged |

## 3. Tier-4 真实生产轨迹反事实 A/B 对比（3 份真实生产导出）

> 原始生产轨迹 JSON 保存在本地 `.eval-trajectories/`（已 `.gitignore`，不入库）；以下仅记录聚合指标与脱敏轨迹标识。

### 3.1 Prompt Cache KV 前缀稳定性（`eval:trajectory:static`）

| 生产轨迹 ID | 助手轮次 / 工具调用 | Baseline `prefixHit` / `fullStable` | Candidate `prefixHit` / `fullStable` | 增量 |
| :--- | ---: | ---: | ---: | :--- |
| `traj:ai-hardware-bom` | 196 turns / 191 calls | 99.98% / 99.50% (201/202) | **100.0% / 100.0% (202/202)** | +0.50 pp fullStable |
| `traj:x-banner-generator` | 22 turns / 19 calls (含 2 次截图) | 95.60% / 91.67% (22/24) | **100.0% / 100.0% (24/24)** | **+4.40 pp prefixHit / +8.33 pp fullStable** |
| `traj:recent-network-requests` | 31 turns / 31 calls | 100.0% / 100.0% (39/39) | **100.0% / 100.0% (39/39)** | 保持 100% |
| **综合均值 (`syntheticPrefixHitRate`)** | **249 turns / 241 calls** | **98.5%** | **100.0% (265/265)** | **+1.5 pp** |

### 3.2 工具 Schema Token 实测节省（基于 3 份生产请求实际 `body.tools`）

| 生产轨迹 ID | 直出工具数 | 单轮 Schema Tokens | 单轮节省 | 整段轨迹累计节省 | 生产实际调用工具命中率 |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `traj:ai-hardware-bom` (196 turns) | 47 → **30** | 8,455 → **4,716** | **-3,739 (-44.2%)** | **732,844 tokens** | **20/20 (100%, 0 遗漏)** |
| `traj:x-banner-generator` (22 turns) | 47 → **30** | 8,455 → **4,716** | **-3,739 (-44.2%)** | **82,258 tokens** | **5/5 (100%, 0 遗漏)** |
| `traj:recent-network-requests` (31 turns) | 47 → **30** | 8,455 → **4,716** | **-3,739 (-44.2%)** | **115,909 tokens** | **6/6 (100%, 0 遗漏)** |
| **合计（249 次 LLM 调用）** | **47 → 30 (-17)** | **8,455 → 4,716** | **-44.2% / turn** | **931,011 tokens** | **21/21 独立工具全命中** |

## 4. 零回归验证

- **Stage-B 上下文压缩（`pnpm run eval:compaction`）**：**7/7 PASS**（Baseline vs Candidate 零回归）。
- **Chromium 真实扩展运行时回归（`pnpm run eval:agent:runtime`）**：**8/8 PASS**（含 `cross-tab` 跨标签 `open_tab` 链路、`long-page`、`form`、`upload`、`download`、`iframe`、`unknown-write`、`takeover`）。
- **单元测试 / 类型检查 / Lint / 构建**：`runtime.test.ts` (23) + `tool-partition.test.ts` (4) + `workflow.test.ts` (185) = **212/212 PASS**；`typecheck`、`biome check`、`wxt build` 全部通过。
