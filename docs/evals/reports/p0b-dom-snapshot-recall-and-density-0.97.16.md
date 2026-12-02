# DuoFlow P0-B 正式 A/B 增量评估报告（DOM 快照密度与底部弹窗/隐藏文件输入召回）

- **Tier-2 Baseline → Candidate**：`0.97.14` (`83822f32`, build `0ec8380cae0c0ae1`) → `0.97.16`（提交 `b6b1bdbd`，build `0b8e0433c33fe5e4`；注：跑分在提交前采自父 SHA `5b81abb2`）
- **Tier-1 Baseline → Candidate**：`0.97.4` (`8a6080ee`) → `0.97.16`（提交 `b6b1bdbd`，build `0b8e0433c33fe5e4`）
- **门禁判定**：✅ **PASS**（Tier-2 通过 `--expect-fixed snapshot-density-and-recall --fail-on-regression`；Tier-1 通过 `--expect-fixed bottom-modal-truncation,hidden-file-input --fail-on-regression`，零回归）

## 1. 改动范围

- **隐藏文件输入召回（`apps/extension/src/content/dom-snapshot.ts`）**
  - 新增 `isHiddenFileUploadInput`：对非禁用、非 `inert`、非 DuoFlow 自身 UI 的 `<input type="file">`，只要其关联 `<label>` 可见或其父容器可见（常见自定义上传按钮将 `<input type="file">` 设为 `display:none` / `opacity:0` / `0x0`），即纳入快照；位于关闭态 `display:none` 弹窗内的文件输入继续保持过滤。
  - `viewportOnly: true` 模式下同步通过关联 `<label>` 或父容器的视口位置判断是否在视口内。
- **底部 Portal 弹窗与表单控件优先召回（`apps/extension/src/content/dom-snapshot.ts`）**
  - `collectBoundedElements` 在扫描阶段不再在 `elements.length === 250` 时提前终止，而是扫描至 `MAX_PAGE_SNAPSHOT_SCAN_NODES (20,000)`，保证页面底部挂载的 Portal 弹窗与表单控件必定被发现。
  - 当页面可交互节点 `<= 250` 时，完全保持原 DOM 顺序（对中小型页面零影响）。
  - 当页面发生截断（`> 250` 节点）时，按优先级合并并去重：
    1. 活跃前台弹窗/对话框（`dialog[open], [role='dialog'], [role='alertdialog'], [aria-modal='true']`，上限 `60`）优先排在快照最前（`idx = 1, 2, ...`）；
    2. 核心表单与交互控件（`input` / `textarea` / `select` / `button` / `contenteditable` / widget roles，优先预留 `100`）；
    3. 其余节点（链接、标签等）按 DOM 顺序补齐至 `250`，若非控件不足则按 DOM 顺序补满 `250` 上限。
- **快照密度微调（`apps/extension/src/content/dom-snapshot.ts`）**
  - `<button>` 仅在显式声明 `type` 属性时才输出 `type` 字段，省略默认的 `"type":"submit"`，降低每节点字节开销。
- **单元测试（`apps/extension/src/content/dom-snapshot.test.ts`）**
  - 新增 3 组专项单测覆盖密集页底部弹窗优先、`display:none` 文件输入正/负样本过滤，以及非截断页面自然 DOM 顺序保持。

## 2. Tier-2 Agent-Core Micro-Benchmark A/B 对比

| 指标 | Baseline (`0.97.14`) | Candidate (`0.97.16`) | Delta |
| :--- | ---: | ---: | ---: |
| `passRate` | 60.0% (3/5) | **80.0% (4/5)** | **+20.0 pp** |
| `snapshot-density-and-recall` | FAIL (`hasBottomModalButton=false`, `hasHiddenFileInput=false`, `bytesPerNode=73`) | **PASS (`hasBottomModalButton=true`, `hasHiddenFileInput=true`, `bytesPerNode=73`)** | **FIXED** |
| `prompt-cache-screenshot-stability` | PASS (`100.0%`) | PASS (`100.0%`) | 0 regression |
| `tool-schema-surface-and-consistency` | PASS (`35` tools) | PASS (`35` tools) | 0 regression |
| `progressing-loop-not-falsely-halted` | PASS | PASS | 0 regression |
| `noop-loop-guard-efficiency` (待 P2) | FAIL | FAIL | unchanged |

> 至此，Tier-2 全部 **3/3 P0 用例已 100% 通过**。

## 3. Tier-1 16-Case 真实 Chromium 浏览器控制基准 A/B 对比

| 指标 | Baseline (`0.97.4`) | Candidate (`0.97.16`) | Delta |
| :--- | ---: | ---: | ---: |
| `passRate` | 18.8% (3/16) | **31.3% (5/16)** | **+12.5 pp** |
| `bottom-modal-truncation` (P0) | FAIL (`hasPortalBtn=false`) | **PASS (`calls=2`, 成功点击底部 Portal 确认按钮)** | **FIXED** |
| `hidden-file-input` (P0) | FAIL (`hasHiddenFile=false`) | **PASS (`calls=3`, 成功召回隐藏文件输入、上传并提交)** | **FIXED** |
| `clear-input-empty` / `double-click-counter` / `background-tab-click-latency` | PASS (3/3) | PASS (3/3) | 0 regression |
| 其余 11 个用例（P0 交互/输入/弹窗/滚动 + P1 + P2） | FAIL (11) | FAIL (11) | unchanged |

## 4. 单元测试与构建验证

- `dom-snapshot.test.ts` (3) + `executor.test.ts` (87) = **90/90 PASS**。
- `biome check`、`wxt build`（`0.97.16`, build `0b8e0433c33fe5e4`）通过。
