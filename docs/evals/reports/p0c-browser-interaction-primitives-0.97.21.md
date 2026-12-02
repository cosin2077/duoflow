# DuoFlow P0-C 正式 A/B 增量评估报告（核心浏览器操控原语修复）

- **Tier-1 Baseline → Candidate**：`0.97.4` (`8a6080ee`) → `0.97.21`（构建 `9dcd0c58d4386c38`；父 SHA `3c77e2bd`）
- **门禁判定**：✅ **PASS**（通过 `agent-eval-compare.mjs --expect-fixed sensitive-input-top,constrained-date-time,combobox-focus-redirect,shadow-dom-hit-click,occluded-cookie-banner,select-fuzzy-and-options,inner-container-scroll,js-dialog-confirm,bottom-modal-truncation,hidden-file-input --fail-on-regression`，零回归）

## 1. 改动范围

1. **敏感字段输入放行（`trusted-input.ts`）**：`assertWritable` 透传 `command.allowSensitive`，当 `input_text` 显式授权（`allowSensitive: true`）时不再在 CDP 前置校验被误拒。
2. **受限输入控件支持（`executor.ts` + `trusted-input.ts`）**：`getElementRect` 识别 `date`/`time`/`datetime-local`/`month`/`week`/`range`/`color` 并标记 `constrainedInput`，CDP 路径自动回退至支持 `formatConstrainedInput` 与原生 setter 的 `synthetic` 写入。
3. **Combobox 焦点重定向（`executor.ts` + `trusted-input.ts`）**：`getElementRect` 标记 `role="combobox"`，允许对 combobox 触发器调用 `input_text`；`verifyElementFocus` 在点击后焦点重定向到已挂载可编辑输入框时视为有效聚焦。
4. **Shadow DOM 穿透命中校验（`executor.ts`）**：`verifyElementHit` 通过 `shadowRoot.elementFromPoint(x, y)` 逐层穿透开放 Shadow DOM，不再把宿主节点误判为遮挡。
5. **遮挡层精准诊断（`executor.ts` + `dispatcher.ts`）**：`verifyElementHit` 被其他页面元素遮挡时在错误消息中输出遮挡层选择器与文本摘要（`目标元素被 <blocker> 遮挡`）；`dispatcher.ts` 对含遮挡诊断的 `STALE_TARGET` 保留原始诊断信息而不被泛化覆写。
6. **下拉选项模糊匹配与候选枚举（`dom-actions.ts`）**：`selectElementOptions` 按精确 → 忽略大小写精确 → 唯一前缀 → 唯一子串依次匹配；未命中时在错误中列出可用选项列表。
7. **内部滚动容器自动回退（`executor.ts`）**：`scroll` 无 `idx` 且文档根元素不可滚动时，自动定位面积最大的可见内部可滚动容器（`overflowY: auto|scroll|overlay` 且 `scrollHeight > clientHeight + 8`）执行滚动。
8. **原生 JS 对话框自动接管（`cdp/controller.ts` + `trusted-input.ts`）**：白名单加入 `Page.handleJavaScriptDialog`；`dispatchTrustedClick` 启用 `Page.enable` 并监听 `Page.javascriptDialogOpening`，点击触发 `alert`/`confirm`/`prompt` 时自动 `accept: true`，避免渲染线程挂死超时。
9. **CDP 悬停接入（`trusted-input.ts`）**：将 `hover` 接入 CDP `Emulation.setFocusEmulationEnabled` + `Input.dispatchMouseEvent(mouseMoved)`。

## 2. Tier-1 16-Case 真实 Chromium 浏览器控制基准 A/B 对比

| 指标 | Baseline (`0.97.4`) | P0-B (`0.97.16`) | Candidate (`0.97.21`) | 累计 Delta |
| :--- | ---: | ---: | ---: | ---: |
| `passRate` | 18.8% (3/16) | 31.3% (5/16) | **81.3% (13/16)** | **+62.5 pp** |
| P0 用例通过率 | 21.4% (3/14) | 35.7% (5/14) | **92.9% (13/14)** | **+71.5 pp** |
| `p95ElapsedMs` | 5,517 ms | 5,479 ms | **4,655 ms** | **-862 ms (-15.6%)** |

### 本轮新通过的 8 个 P0 用例

- `sensitive-input-top`：**FIXED** (`3,159 ms`, `calls=4`)
- `constrained-date-time`：**FIXED** (`4,655 ms`, `calls=5`)
- `combobox-focus-redirect`：**FIXED** (`3,658 ms`, `calls=4`)
- `shadow-dom-hit-click`：**FIXED** (`2,044 ms`, `calls=2`)
- `occluded-cookie-banner`：**FIXED** (`1,946 ms`, `calls=2`)
- `select-fuzzy-and-options`：**FIXED** (`3,862 ms`, `calls=4`)
- `inner-container-scroll`：**FIXED** (`3,526 ms`, `calls=4`)
- `js-dialog-confirm`：**FIXED** (`5,517 ms` 超时 → `1,922 ms`, `calls=2`)

### 剩余 3 个待后续阶段处理

- `css-hover-menu` (P0)：CDP `mouseMoved` 后悬停态在下一轮 `page_snapshot` 前未保持（需排查 `lease.release()` / `debugger` 失焦或 CSS `:hover` 持久策略）。
- `spa-async-settle-and-diff` (P1)：点击回执附加异步 DOM 稳定期 Diff。
- `virtual-scroll-read` (P2)：虚拟滚动列表分段采集。

## 3. 测试与构建验证

- `pnpm --filter @duoflow/extension typecheck`：**0 errors**。
- 单元测试：`dom-snapshot.test.ts` (7) + `dispatcher.test.ts` (43) + `trusted-input.test.ts` (12) + `executor.test.ts` (87) = **149/149 PASS**。
- `wxt build`（`0.97.21`，build `9dcd0c58d4386c38`）通过；Tier-1 16-case 连续两次全量运行均稳定 **13/16 (81.3%)**，零回归。
