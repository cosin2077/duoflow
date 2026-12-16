# DuoFlow P1 + P2 正式 A/B 增量评估报告（异步点击 Diff、虚拟滚动读取与空转熔断）

- **Tier-2 Baseline → Candidate**：`0.97.12` (`a2a4e9c3`) → `0.97.23`（build `290197f46438fcf4`）
- **Tier-1 Baseline → Candidate**：`0.97.4` (`8a6080ee`) → `0.97.23`（build `290197f46438fcf4`）
- **门禁判定**：✅ **PASS**（Tier-2 **5/5 = 100.0%**，Tier-1 **15/16 = 93.8%**，均通过 `agent-eval-compare.mjs --expect-fixed ... --fail-on-regression`，零回归）

## 1. 改动范围

1. **点击后异步 DOM 稳定期 Diff（P1 `spa-async-settle-and-diff`）**
   - [types.ts](../../../apps/extension/src/features/page-control/types.ts)、[executor.ts](../../../apps/extension/src/content/executor.ts)、[trusted-input.ts](../../../apps/extension/src/features/page-control/cdp/trusted-input.ts)：新增 `observeClickDiff` 指令，点击后通过 `MutationObserver` 观测最多 360ms（末次变更后静默 75ms 提前收敛；后台标签页 `visibilityState === "hidden"` 零等待直接跳过），将新挂载的页面文本摘要附带在 `click_element` 回执的 `domDiff.added` 中。
2. **虚拟滚动容器分段采集（P2 `virtual-scroll-read`）**
   - [executor.ts](../../../apps/extension/src/content/executor.ts)：`getPageText` 在 `scope: "page"` 下自动识别高比例内部虚拟滚动容器（`scrollHeight >= clientHeight * 2.5`），按步长有界扫描（上限 24 步）并去重收集动态渲染行，结束后恢复原始 `scrollTop`。
3. **成功空转循环熔断（P2 `noop-loop-guard-efficiency`）**
   - [run-agent.ts](../../../packages/agent-core/src/agent/run-agent.ts)：新增 `recentNoopTurnSignatures` 写操作空转周期检测（1 周期连续 3 轮相同写调用+观测，或 2 周期 `A,B,A,B,A,B` 连续 3 轮相同含写操作循环），跳过 `META_ONLY_TOOLS` 与纯读循环，命中后以 `incompleteReason: "noop_loop"` 主动熔断，同时保证正常推进的多步任务不被误杀。
4. **CDP 悬停伪类增强（P0 `css-hover-menu` 探索）**
   - [controller.ts](../../../apps/extension/src/features/page-control/cdp/controller.ts) + [trusted-input.ts](../../../apps/extension/src/features/page-control/cdp/trusted-input.ts)：白名单补充 `DOM.getDocument` / `DOM.getNodeForLocation` / `DOM.pushNodesByBackendIdsToFrontend` / `CSS.forcePseudoState`，`hover` 先清理操作指针再派发 CDP `mouseMoved` 与 `:hover` 伪类；该项在 Playwright 夹具中仍待进一步定位（见遗留项）。

## 2. 正式 A/B 增量汇总

### Tier-2 Agent-Core Micro-Benchmark（**5/5 = 100.0%**）

| 指标 | Baseline (`0.97.12`) | Candidate (`0.97.23`) | Delta |
| :--- | ---: | ---: | ---: |
| **总通过率** | 20.0% (1/5) | **100.0% (5/5)** | **+80.0 pp** |
| `prompt-cache-screenshot-stability` (P0) | FAIL (`86.4%`) | **PASS (`100.0%`)** | **FIXED** |
| `tool-schema-surface-and-consistency` (P0) | FAIL (`57` tools) | **PASS (`35` tools)** | **FIXED** |
| `snapshot-density-and-recall` (P0) | FAIL | **PASS** | **FIXED** |
| `noop-loop-guard-efficiency` (P2) | FAIL (`12` turns / `turn-limit`) | **PASS (`6` turns / `noop_loop`)** | **FIXED (-50.0% turns)** |
| `progressing-loop-not-falsely-halted` (P2) | PASS (`7` turns) | **PASS (`7` turns)** | **0 regression** |

### Tier-1 16-Case 真实 Chromium 浏览器控制基准（**15/16 = 93.8%**）

| 指标 | Baseline (`0.97.4`) | P0-C (`0.97.21`) | Candidate (`0.97.23`) | 累计 Delta |
| :--- | ---: | ---: | ---: | ---: |
| **总通过率** | 18.8% (3/16) | 81.3% (13/16) | **93.8% (15/16)** | **+75.0 pp** |
| `spa-async-settle-and-diff` (P1) | FAIL | FAIL | **PASS (`2,702 ms`, `calls=2`)** | **FIXED** |
| `virtual-scroll-read` (P2) | FAIL | FAIL | **PASS (`1,948 ms`, `calls=1`)** | **FIXED** |
| 已有通过用例（13 个） | 3 PASS | 13 PASS | **13 PASS** | **0 regression** |
| 唯一剩余未通过用例 | 13 FAIL | 3 FAIL | **1 FAIL (`css-hover-menu`)** | 待独立排查 CDP `:hover` 持久态 |

## 3. 测试与构建验证

- `@duoflow/agent-core` 全量单测：**267/267 PASS**。
- `@duoflow/extension` 相关单测：`trusted-input.test.ts` (12) + `executor.test.ts` (88) = **100/100 PASS**。
- `wxt build`（`0.97.23`，build `290197f46438fcf4`）通过。
