# to_fix.md 交叉核实与修复方案

> 2026-10-27 UTC。只读核实：未运行浏览器、未跑测试、未提交。行号对应当前工作树（扩展 HEAD `7c578d7` + 29 处未提交改动；userscript `0.83.0` / `7ad6548`）。

## 0. 结论速览

| # | 用户报告 | 核实结果 | 根因 | 处置 |
| --- | --- | --- | --- | --- |
| 1 | 指针关闭不持久，刷新闪现后消失 | **成立** | `PageUiState` 仅 document 内存（`platform/ui/page-ui-state.ts:1-3`），刷新即丢；首帧 `dismissed` 尚未从存储回填，先渲染 UI 再隐藏 | 新增持久化 + 首帧闸门 |
| 2 | FAB 左右吸附无过渡 | **成立，根因已定位** | `page-agent-launcher.css:451` 的 `.wa-fab-anchor:not([data-expanded])` 与 `:9` 的 `[data-snapping]` 特异性相同 (0,2,0) 且声明在后，`transition` 被整体覆盖 → `left/top` 过渡永不生效 | 改 FLIP（transform），顺带消除选择器冲突 |
| 3 | 发送后提示「无法同步当前会话」 | **成立，根因已定位** | 内容脚本写 `chrome.storage.session`（`features/agent/active-run.ts:11-17`）被 Chrome 拒绝：session 区默认仅 `TRUSTED_CONTEXTS` 可访问，且全仓未调用 `setAccessLevel('TRUSTED_AND_UNTRUSTED_CONTEXTS')`；`PageAgentApp.tsx:994` 的 `.catch` 把该拒绝显示成「无法同步当前会话」 | 内容侧改走已存在的 runtime 消息通道 |
| 4 | 停止按钮无效且无二次确认 | **一半成立** | ① 二次确认组件其实已存在（`ChatShell.tsx:758-793` + `tokens.css:2155`），但只被「草稿交接」按钮触发，`Composer` 的 ■/状态按钮直接调 `onStop`；② `stopRun` 立即 `.finally` 清 stopping（`PageAgentApp.tsx:1075-1085`），且 `workflow.stop` 在 run 已终态时抛 `NOT_FOUND`（`workflow.ts:3633-3639`）→ 表现为「点了没反应」 | 抽出共用确认弹框 + 停止回执容错 |
| 5 | 设置页样式错乱 | **成立（部分已被未提交改动修）** | `wa-settings-shell-density` 被复用到 5 处单选组（Provider 协议 / 联网搜索 / 搜索源 / 界面模式 / 界面密度），原 CSS 只给了 `button` 样式、没给 `label+radio`，原生 radio 裸排在一行 | 统一为 segmented chips 组件 |
| 6 | 独立配置页不该是弹框 | **主因已被未提交改动修掉** | 工作树 surfaces.css 新增 `.wa-settings-view.wa-settings-options` 全页覆盖（约 :582-604），但 `body{background:#fff}`、`height:100vh` 双层滚动、卡片 `max-height` 残留仍会露出弹框感 | 收尾三步 |

> 说明：#5、#6 在你说「样式错乱」的同一工作树里已有未提交改动（`git diff apps/extension/src/styles/surfaces.css`，+100 行）。若你看到的仍是旧样式，说明浏览器加载的是旧构建；请先 `pnpm build` 再验。下面给的是**在现有改动之上的收敛方案**，不推翻已有补丁。

---

## 1. FAB 吸附：从「left/top 过渡」改为 FLIP

### 1.1 为什么现在完全没动画（实证）

`apps/extension/src/features/notifications/page-agent-launcher.css`

```css
/* :9 —— 想要吸附动画 */
.wa-fab-anchor[data-snapping] {                       /* 特异性 (0,2,0) */
  transition: left .22s cubic-bezier(.2,.8,.2,1),
              top  .22s cubic-bezier(.2,.8,.2,1);
}

/* :451 —— 后声明、同特异性，整条 transition 覆盖前者 */
.wa-fab-anchor:not([data-expanded]) {                 /* 特异性 (0,2,0) */
  transition: opacity 180ms var(--af-ease, ease-out),
              transform 180ms var(--af-ease, ease-out);
}
```

`data-expanded` 只在面板打开时为真；平时恒走 `:not([data-expanded])`，于是 `left/top` 永远没有过渡。React 用 `style={{left, top}}` 直接改值 → 瞬移。**这与上游的差异不是「动画参数」而是「过渡属性被吃掉」。**

同时 `left/top` 的过渡会触发每帧 layout，上游改 FLIP（compositor 只跑 transform）也是更优解。

### 1.2 修复（对齐 upstream `:66976-66995` 的 FLIP）

**`PageAgentFab.tsx`** —— `finish()` 内替换吸附分支：

```diff
   const [preview, setPreview] = useState<LauncherPosition>();
-  const [snapping, setSnapping] = useState(false);
-  const snapTimer = useRef<number | undefined>(undefined);
+  /** FLIP：吸附瞬间先用 transform 抵消位移，下一帧再让它归零。 */
+  const flip = useRef<{ dx: number; dy: number; timer?: number } | undefined>(undefined);
+  const [flipping, setFlipping] = useState(false);
```

```diff
-      if (!cancelled && active.moved) {
-        const snapped = snapLauncher(active.next, viewport());
-        if (snapTimer.current !== undefined) window.clearTimeout(snapTimer.current);
-        setSnapping(true);
-        snapTimer.current = window.setTimeout(() => {
-          snapTimer.current = undefined;
-          setSnapping(false);
-        }, 240);
-        onPositionChange(clampLauncherToSafeHeading(snapped, viewport()));
-      }
+      if (!cancelled && active.moved) {
+        const before = active.next;                                    // 手指离开时的落点
+        const next = clampLauncherToSafeHeading(snapLauncher(before, viewport()), viewport());
+        // 1) 记录逆位移，交给渲染层用 transform 抵消
+        flip.current = { dx: before.x - next.x, dy: before.y - next.y };
+        setFlipping(true);
+        // 2) 原生位置立即落位（DOM 属性已是终点）
+        onPositionChange(next);
+        // 3) 下一帧解除 transform，让浏览器插值
+        requestAnimationFrame(() => {
+          requestAnimationFrame(() => {
+            const active = flip.current;
+            if (!active) return;
+            setFlipping(false);                                        // transform: none
+            active.timer = window.setTimeout(() => { flip.current = undefined; }, 320);
+          });
+        });
+      }
```

渲染层：

```diff
   const isMobile = typeof window !== "undefined" && window.innerWidth <= 640;
+  // FLIP 只作用于吸附瞬间；拖动中 preview 即时跟手，不加过渡。
+  const flipTransform =
+    flipping && flip.current && !preview
+      ? `translate(${flip.current.dx}px, ${flip.current.dy}px)`
+      : undefined;
```

```diff
     <div
       className="wa-fab-anchor"
-      style={fabStyle}
+      style={{ ...fabStyle, ...(flipTransform ? { transform: flipTransform } : {}) }}
       data-state={status.state}
...
-      data-snapping={!preview && snapping ? "" : undefined}
+      data-flipping={!preview && flipping ? "" : undefined}
```

清理（卸载时）：

```diff
   useEffect(
     () => () => {
-      if (snapTimer.current !== undefined) window.clearTimeout(snapTimer.current);
+      if (flip.current?.timer !== undefined) window.clearTimeout(flip.current.timer);
+      flip.current = undefined;
     },
     [],
   );
```

**`page-agent-launcher.css`**

```diff
-/* Snap after a drag slides to the nearer edge. Dragging itself stays immediate. */
-.wa-fab-anchor[data-snapping] {
-  transition:
-    left 0.22s cubic-bezier(0.2, 0.8, 0.2, 1),
-    top 0.22s cubic-bezier(0.2, 0.8, 0.2, 1);
-}
-@media (prefers-reduced-motion: reduce) {
-  .wa-fab-anchor[data-snapping] {
-    transition: none;
-  }
-}
+/* 吸附用 FLIP：位移由 inline transform 表达，只过渡 transform，
+   既不触发 layout，也不会和下面的 [data-expanded] 过渡互相覆盖。 */
+.wa-fab-anchor[data-flipping] {
+  transition: transform 0.3s cubic-bezier(0.2, 0.8, 0.2, 1);
+  will-change: transform;
+}
+@media (prefers-reduced-motion: reduce) {
+  .wa-fab-anchor[data-flipping] {
+    transition: none;
+  }
+}
```

把 `:not([data-expanded])` 的过渡收窄到它真正需要的两个属性语义（保留现状即可，因为 FLIP 已不再靠 `left/top`）：

```diff
 .wa-fab-anchor:not([data-expanded]) {
   transition:
     opacity 180ms var(--af-ease, ease-out),
-    transform 180ms var(--af-ease, ease-out);
+    transform 180ms var(--af-ease, ease-out);
 }
+/* 吸附期间由 [data-flipping] 接管 transform 过渡（后者更晚声明，同特异性时胜出）。 */
```

**测试同步**：`PageAgentFab.test.tsx:113/141` 断言 `data-snapping`，改为 `data-flipping`；并在 rAF 之后断言 `transform` 被清空。

**验收**：把 FAB 从页面中部拖到左侧 → 松手后应看到 300ms 平滑滑向边缘；`prefers-reduced-motion` 下瞬移。

---

## 2. 停止二次确认（复用已有组件，补齐三个入口）

### 2.1 现状

- 确认 UI 已存在但**藏在错误位置**：`ChatShell.tsx:758-793` 的 `.wa-confirm-backdrop` 渲染在 `wa-chat-composer-slot` 里，且只由「草稿在另一界面编辑」时的 `停止任务` 按钮（:571）设置 `confirmingStop`。
- `Composer.tsx:410-425`（■ 小按钮）与 `:426-435`（「任务运行中」状态按钮）都直接 `onClick={onStop}`。
- `MiniHud.tsx:230-240` 的 `mini-action` 同样直接 `onStop`。

### 2.2 抽成共用组件

新建 `apps/extension/src/features/chat/StopConfirmDialog.tsx`：

```tsx
import { useManagedDialog } from "../../platform/ui/use-managed-dialog";

/**
 * 停止是破坏性动作：与上游 openConfirm 一致，先确认再停。
 *
 * 不使用 portal：`.wa-confirm-backdrop` 是 `position:absolute; inset:0`，
 * 依赖最近的定位祖先（面板/浮层内部）居中。portal 到 overlay 容器会丢失
 * 这层定位上下文，反而跑到视口左上角。
 */
export function StopConfirmDialog({
  autoSteering = false,
  onCancel,
  onConfirm,
}: {
  autoSteering?: boolean;
  onCancel(): void;
  onConfirm(): void;
}) {
  const dialog = useManagedDialog<HTMLDivElement>(onCancel, "[data-stop-cancel]");
  return (
    <div className="wa-confirm-backdrop" role="presentation">
      <div
        ref={dialog}
        className="wa-confirm-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-label="确认停止"
        aria-describedby="wa-stop-confirm-message"
      >
        <p id="wa-stop-confirm-message">
          {autoSteering
            ? "确认停止 Auto Steering 判断？已生成内容和未发送附件会保留。"
            : "确认停止当前任务？已生成内容和未发送附件会保留。"}
        </p>
        <div className="wa-confirm-actions">
          <button type="button" data-stop-cancel onClick={onCancel}>
            取消
          </button>
          <button type="button" className="is-danger" onClick={onConfirm}>
            确认停止
          </button>
        </div>
      </div>
    </div>
  );
}
```

> `useManagedDialog(onClose, initialFocusSelector)` 与 `FileWorkspaceDialog.tsx:35` 的用法一致：Esc、焦点陷阱、邻接 `inert`、归还焦点都内置。注意该 hook 内部按 `dialog.getRootNode()` 维护栈，所以要保证组件渲染在面板（或浮层）自身的 DOM 子树里，不能挂到 body。

### 2.3 Composer 接入

```diff
+  const [confirmingStop, setConfirmingStop] = useState(false);
+  const requestStop = () => {
+    if (!onStop || stopping) return;
+    setConfirmingStop(true);
+  };
+  const runStop = () => {
+    setConfirmingStop(false);
+    onStop?.();
+  };
```

```diff
-                  onClick={onStop}
+                  onClick={requestStop}
```
```diff
-                  onClick={onStop}
+                  onClick={requestStop}
```

表单尾部：

```diff
+      {confirmingStop ? (
+        <StopConfirmDialog
+          autoSteering={autoSteering}
+          onCancel={() => setConfirmingStop(false)}
+          onConfirm={runStop}
+        />
+      ) : null}
     </form>
```

`slashed /stop` 路径（`Composer.tsx:173-181`）同样改调 `requestStop()`，与上游 `tm:65801` 的 `openConfirm("正在生成中，确认要停止吗？…")` 对齐。

### 2.4 ChatShell / MiniHud 收敛

- `ChatShell.tsx:758-793` 整段替换为 `<StopConfirmDialog autoSteering={activity?.phase === "steering"} ... />`（就地渲染，不 portal）；`ChatShell` 的 `confirmingStop` 状态保留，因为「草稿交接」按钮仍需要它。
- `Composer` 的 ■ 与「任务运行中」按钮改调 `requestStop()`；`Composer` 自己渲染确认框，所以 `ChatShell` 不再需要替它管理状态。
- `MiniHud.tsx:234` 的 `onClick={onStop}` → 本地 `confirmingStop` + `<StopConfirmDialog .../>`（HUD 根 `[data-mini-hud]` 是 `position:fixed; inset:0`，可作定位祖先）。
- `InlineAgent`（`inline-agent.tsx:634`）同理；`.wa-confirm-backdrop` 在 `.wa-inline-agent` 内也成立（后者是 `position:fixed` 的 `section`）。

### 2.5 「点了没反应」的第二个原因

`workflow.stop` 对已终态 run 抛 `NOT_FOUND`（`workflow.ts:3633-3639`），而 UI 之前已把任务显示成「运行中」（快照滞后）。建议在 `PageAgentApp.stopRun` 吞掉该错误并刷新快照：

```diff
   const stopRun = useCallback(
     (runId: AgentSessionSnapshot["run"]["id"]) => {
       if (!browserAgentSource) return;
       setRunStopping(runId, true);
       void browserAgentSource
         .stop(runId)
-        .catch((error: unknown) => setAgentError(visibleError(error, "无法停止运行")))
-        .finally(() => setRunStopping(runId, false));
+        .catch(async (error: unknown) => {
+          // 已终态的 run 停止会得到 NOT_FOUND：不是失败，刷新快照即可。
+          const stale = error instanceof Error && /not (active|available)/iu.test(error.message);
+          if (!stale) {
+            setAgentError(visibleError(error, "无法停止运行"));
+            setRunStopping(runId, false);
+            return;
+          }
+          await browserAgentSource
+            .current()
+            .then((snapshot) => {
+              if (snapshot) {
+                upsertSnapshot(snapshot);
+                selectSnapshot(snapshot);
+              }
+            })
+            .catch(() => undefined);
+          setRunStopping(runId, false);
+        });
     },
-    [browserAgentSource, setRunStopping],
+    [browserAgentSource, selectSnapshot, setRunStopping, upsertSnapshot],
   );
```

关键是**不要**在成功路径的 `.finally` 里立刻清除 `stopping`——那会让按钮在快照还没转终态时又变回可点。改为由快照驱动：

```diff
+  // 停止标记只在对应 run 真正进入终态后解除，避免「点完立刻又能点」。
+  useEffect(() => {
+    if (stoppingRunIds.size === 0) return;
+    const terminal = new Set<RunStatus>(["completed", "failed", "aborted"]);
+    const finished = conversations
+      .filter(({ run }) => stoppingRunIds.has(run.id) && terminal.has(run.status))
+      .map(({ run }) => run.id);
+    if (finished.length === 0) return;
+    setStoppingRunIds((current) => {
+      const next = new Set(current);
+      for (const id of finished) next.delete(id);
+      return next;
+    });
+  }, [conversations, stoppingRunIds]);
```

（`stoppingRunIds` 目前只在 `setRunStopping` 里被显式清除——`PageAgentApp.tsx:1062-1069`，没有任何终态钩子，所以现在确实会在 RPC 返回后立刻解除，这是「停止中」闪烁的直接原因。）

---

## 3. 设置页单选组：统一 Segmented Choice Chips

### 3.1 现状（5 处复用同一 class）

| 文件:行 | 用途 | 结构 |
| --- | --- | --- |
| `ProviderForm.tsx:447` | Provider 协议 | `fieldset + legend + label > input[radio]` |
| `ProviderForm.tsx:626` | 联网搜索源 | `div + label > input[radio]`（无 legend） |
| `SearchSettingsView.tsx:50` | 搜索源 | `fieldset + legend + label > input[radio]` |
| `SettingsShell.tsx:356/370` | 界面模式 / 密度 | `fieldset + legend + button[aria-pressed]` |

问题：同一 class 承载两种语义（`button[aria-pressed]` 与 `input[type=radio]`），原 CSS 只写 `button`，radio 变体完全没有样式 → 原生圆点裸排。工作树新增的 `label` 规则用 `accent-color` 保留圆点，视觉上仍是「表单」而非「分段选择」。

### 3.2 方案：新增 `.wa-choice-chips`，与 shell 的 density 按钮分开

```css
/* surfaces.css —— 追加在 .wa-settings-shell-density 之后 */
.wa-choice-chips {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 2px;
  margin: 0 0 10px;
  padding: 3px;
  border: 1px solid var(--wa-settings-line);
  border-radius: 10px;
  background: var(--wa-settings-surface-soft);
}

.wa-choice-chips > legend {
  float: none;               /* fieldset+display:flex 时 legend 必须复位 */
  width: 100%;
  padding: 0;
  margin: 0 0 6px;
  color: var(--wa-settings-muted);
  font-size: 12px;
  font-weight: 600;
}

.wa-choice-chips > label {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 30px;
  padding: 0 12px;
  border-radius: 8px;
  color: var(--wa-settings-muted);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease, box-shadow 120ms ease;
}

/* 原生 radio 保留在无障碍树里，只是不可见 */
.wa-choice-chips > label > input[type="radio"] {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: 0;
  opacity: 0;
  pointer-events: none;
}

.wa-choice-chips > label:hover {
  color: var(--wa-settings-text);
  background: color-mix(in oklab, var(--wa-settings-surface) 70%, transparent);
}

.wa-choice-chips > label:has(input:checked) {
  color: var(--wa-settings-accent);
  background: var(--wa-settings-surface);
  box-shadow: 0 1px 2px rgb(15 23 42 / 0.08);
}

/* 键盘可达性：焦点环画在 chip 上而不是隐形 input 上 */
.wa-choice-chips > label:has(input:focus-visible) {
  outline: 2px solid var(--wa-settings-accent);
  outline-offset: 1px;
}

@media (prefers-color-scheme: dark) {
  .wa-choice-chips > label:has(input:checked) {
    background: color-mix(in oklab, var(--wa-settings-accent) 22%, var(--wa-settings-surface));
    box-shadow: none;
  }
}
```

### 3.3 标记改动

```diff
-      <fieldset className="wa-settings-shell-density" aria-label="Provider 协议">
+      <fieldset className="wa-choice-chips" aria-label="Provider 协议">
         <legend>Provider 协议</legend>
```

同样替换 `ProviderForm.tsx:626`、`SearchSettingsView.tsx:50`。

`SettingsShell.tsx:356/370` 用的是 `button[aria-pressed]`，**不要**改到 `.wa-choice-chips`；把工作树里给 `.wa-settings-shell-density` 新增的 `label` 规则删掉，避免两套语义混在一个 class：

```diff
-.wa-settings-shell-density label { … }
-.wa-settings-shell-density label:hover { … }
-.wa-settings-shell-density label:has(input:checked) { … }
-.wa-settings-shell-density label input[type="radio"] { … }
```

### 3.4 「样式错乱」的另一个实际成因

`ProviderForm` 是 `display:flex; flex-direction:column`（`surfaces.css:1485`），而 `fieldset` 默认 `min-inline-size: min-content`。当 chips 行变长，fieldset 会撑破 `wa-form-grid` 的列宽 → 右侧控件被挤出。补一条即可：

```css
.wa-provider-form > .wa-choice-chips,
.wa-service-body > .wa-choice-chips {
  min-inline-size: 0;
  align-self: flex-start;
  max-width: 100%;
}
```

---

## 4. options.html 去弹框化（在现有补丁上收尾）

### 4.1 工作树里已经有的部分

`git diff apps/extension/src/styles/surfaces.css` 已新增（约 :582-604）：

```css
.wa-settings-view.wa-settings-options {
  height: 100%; min-height: 100vh;
  background: var(--wa-settings-bg);
  align-items: flex-start; justify-content: center;
  padding: 32px 16px 48px;  overflow-y: auto;
}
.wa-settings-options .wa-settings-card {
  width: min(100%, 56rem); max-width: 900px; max-height: none;
  margin: 0 auto; border-radius: 14px; border: 1px solid var(--wa-settings-card-border);
  box-shadow: 0 1px 3px rgb(15 23 42 / .05), 0 6px 20px rgb(15 23 42 / .04);
}
.wa-settings-options .wa-settings-body { max-height: none; overflow-y: visible; }
```

方向正确。仍有四处「弹框残留」：

### 4.2 收尾补丁

**(a) 背景色互相打架**

```diff
 body:has(.wa-settings-options) {
-  background: #fff;
+  background: #f7f8fc;              /* = --wa-settings-bg（浅） */
+}
+@media (prefers-color-scheme: dark) {
+  body:has(.wa-settings-options) { background: #191b28; }
 }
```

> 现为 `#fff`，而卡片/区块用的是 `#f7f8fc` / `#fdfdff`，页面底色比内容更亮，看着仍像「白色幕布上浮一块卡」。

**(b) 双层滚动**

`.wa-settings-view` 本身 `height:100vh; overflow-y:auto`，卡片内 `.wa-settings-body` 又是 `overflow-y:auto`。虽然 `(a)` 的补丁把 body 改成 `visible`，但 `wa-settings-view` 仍有 100vh 上限，长内容会出现「页面滚 + 卡片内滚」两个滚动条。改为页面级滚动：

```diff
 .wa-settings-view.wa-settings-options {
-  height: 100%;
+  height: auto;
   min-height: 100vh;
   background: var(--wa-settings-bg);
   align-items: flex-start;
   justify-content: center;
   padding: 32px 16px 48px;
-  overflow-y: auto;
+  overflow: visible;               /* 交给 document 滚动 */
 }
```

**(c) 卡片阴影仍带「浮起」语义**

```diff
 .wa-settings-options .wa-settings-card {
-  box-shadow: 0 1px 3px rgb(15 23 42 / .05), 0 6px 20px rgb(15 23 42 / .04);
+  box-shadow: 0 1px 2px rgb(15 23 42 / .04);
+  background: var(--wa-settings-surface);
 }
```

**(d) 遮罩层残留**

`.wa-settings-view` 的 `background: var(--wa-settings-backdrop)`（`surfaces.css:534`，`rgb(0 0 0 / .4)`）已被 options 选择器覆盖，但要防止 specificity 回退（`:not()`/媒体查询新增规则时容易漏）。建议在源头上按 surface 分流：

```diff
-.wa-settings-view {
+.wa-settings-view {
   ...
-  background: var(--wa-settings-backdrop);
+  background: var(--wa-settings-backdrop);
 }
+/* options 是独立页面，永远不画遮罩 */
+.wa-settings-view.wa-settings-options { background: var(--wa-settings-bg); }
+/* sidepanel 同理（已有规则，保持） */
+.wa-settings-view.wa-settings-sidepanel { background: var(--wa-settings-bg); }
```

**(e) `#root` 高度**

`entrypoints/options/main.tsx` 通过 shadow root 挂载，`html,body,#root{min-height:100%}` 已有（`surfaces.css:6-10`），但 shadow mount 用 `className="wa-root"`，`.wa-root` 没有 `min-height`。补：

```css
body:has(.wa-settings-options) .wa-root { min-height: 100vh; }
```

### 4.3 期望结果

- 页面浅灰底（`#f7f8fc`），中央 900px 白卡，圆角 14，无黑色遮罩；
- 只有一条页面滚动条；
- 区块之间是 `wa-settings-section` 的 12px 圆角卡片，跟「设置页」而不是「对话框」。

---

## 5. 附带核实：另外两条 to_fix 项

### 5.1 「无法同步当前会话」根因（#3）

`features/agent/active-run.ts:1-17`：

```ts
const value = chrome.storage?.session
  ? (await chrome.storage.session.get(key(tabId)))[key(tabId)]
  : await chrome.runtime.sendMessage({ type: "wa.active-run.get", tabId });
```

`chrome.storage.session` 在内容脚本里**对象存在但调用被拒**（默认 `TRUSTED_CONTEXTS`），所以 `?.` 判断永远为真，走进被拒分支。全仓 `setAccessLevel` 只出现在 `SettingsStore.restrictToTrustedContexts()`（`settings.ts:90`，作用于 `storage.local`），session 区从未放宽。

修复（不扩大权限面，改走已存在的受控消息通道）：

```diff
 export async function getActiveRun(tabId: number): Promise<string | undefined> {
-  const value = chrome.storage?.session
-    ? (await chrome.storage.session.get(key(tabId)))[key(tabId)]
-    : await chrome.runtime.sendMessage({ type: "wa.active-run.get", tabId });
-  return typeof value === "string" && value ? value : undefined;
+  // 内容脚本无权访问 storage.session（默认 TRUSTED_CONTEXTS），一律由
+  // background 代理；它已按 sender.tab 校验归属（background.ts:4041-4062）。
+  if (inExtensionPage()) {
+    const value = (await chrome.storage.session.get(key(tabId)))[key(tabId)];
+    return typeof value === "string" && value ? value : undefined;
+  }
+  const value = await chrome.runtime.sendMessage({ type: "wa.active-run.get", tabId });
+  return typeof value === "string" && value ? value : undefined;
 }

 export async function setActiveRun(tabId: number, runId: string | undefined): Promise<void> {
-  if (!chrome.storage?.session) {
-    await chrome.runtime.sendMessage({ type: "wa.active-run.set", tabId, runId });
-    return;
-  }
-  if (runId) await chrome.storage.session.set({ [key(tabId)]: runId });
-  else await chrome.storage.session.remove(key(tabId));
-  await chrome.runtime.sendMessage({ type: "wa.active-run.changed", tabId, runId });
+  if (inExtensionPage()) {
+    if (runId) await chrome.storage.session.set({ [key(tabId)]: runId });
+    else await chrome.storage.session.remove(key(tabId));
+  } else {
+    await chrome.runtime.sendMessage({ type: "wa.active-run.set", tabId, runId });
+  }
+  await chrome.runtime.sendMessage({ type: "wa.active-run.changed", tabId, runId })
+    .catch(() => undefined);          // 广播失败不影响本次绑定
 }
+
+function inExtensionPage(): boolean {
+  return typeof location !== "undefined" && location.protocol === "chrome-extension:";
+}
```

同时把 `PageAgentApp.tsx:994` 的提示降级为可诊断的错误（保留原 catch，但文案不再冒充「同步会话」）：

```diff
-        .catch(() => setAgentError("无法同步当前会话"));
+        .catch(() => setAgentError("无法同步当前会话（可继续对话，刷新可修复）"));
```

> 若你更希望改成放宽权限：在 background 启动时对 session 调用 `setAccessLevel({ accessLevel: "TRUSTED_AND_UNTRUSTED_CONTEXTS" })`。**不推荐**——同一区域还存 editor owner、会话可见性、native HTTP 缓存，放开会把它们暴露给页面上下文。

### 5.2 指针关闭持久化（#1）

现状：`PageUiState` 是 `WeakMap<Document>` 内存态，刷新即丢；`PageAgentApp` 在首帧用 `hidden inert` 占位，但 `dismissed` 初值恒为 `false`，从 `chrome.storage` 回填发生在挂载之后 → 先画出 UI 再隐藏，就是「刷新后闪一下」。

建议：

1. `dismissedPages: string[]`（按 `location.origin`）存入 `chrome.storage.local`；`PageUiState` 增加 `hydrate(dismissed: boolean)` 与 `persist` 回调。
2. `PageAgentApp` 增加 `dismissResolved` 状态：`false` 时直接渲染 `hidden inert` 占位（与现在同一分支），避免闪。
3. 设置页新增「本页显示」开关（`SettingsShell` 的「本页界面」区已有位置）：写 `false` 即恢复显示，与「关闭」互逆。
4. 关闭动画：现在 `wa-panel-exit` 260ms（`tokens.css:2788-2800`）；建议关闭前先 `pointer-events:none` + 200ms 淡出，再 `dismiss()`，避免先消失后动画。

---

## 6. 落地顺序与验证

| 顺序 | 改动 | 文件 | 验证 |
| --- | --- | --- | --- |
| 1 | FLIP 吸附 | `PageAgentFab.tsx`、`page-agent-launcher.css`、`PageAgentFab.test.tsx` | 拖动松手看 300ms 滑移；改测试断言 `data-flipping` |
| 2 | 停止确认 | 新建 `StopConfirmDialog.tsx`；改 `Composer.tsx`、`ChatShell.tsx`、`MiniHud.tsx`、`inline-agent.tsx`；`PageAgentApp.tsx` 容错 | `ChatShell.test.tsx:399-424` 等 6 处 `onStop` 断言改为「先弹框、点确认才调用」；补 Esc/焦点回归 |
| 3 | Chips | `surfaces.css`（新增 `.wa-choice-chips`）、`ProviderForm.tsx`×2、`SearchSettingsView.tsx` | 设置页「模型与 API」「服务」两段不出现原生 radio；键盘 Tab 可切换 |
| 4 | options 全页 | `surfaces.css`（5 处小改） | 打开 `options.html`：无黑色遮罩、单滚动条、900px 居中、暗色跟随系统 |
| 5 | active-run 通道 | `features/agent/active-run.ts` | 发消息后无「无法同步当前会话」；侧栏行为不变（`active-run.test.ts` 需补 `chrome-extension:` 分支） |
| 6 | 关闭持久化 | `page-ui-state.ts`、`PageAgentApp.tsx`、`SettingsShell.tsx`、存储 schema | 关闭 → 刷新不闪现 → 设置里重新打开才恢复 |

**以下是本次未能验证的部分**（静态推断，需真机确认）：

- FLIP 的具体观感（阻尼曲线在 300ms 下是否够顺）需实机调参；
- `chrome.storage.session` 在内容脚本被拒的具体错误码未在真机复现，结论基于 Chrome 文档的 `TRUSTED_CONTEXTS` 默认值 + 全仓无 `setAccessLevel` 调用；
- 停止「无效」是否还叠加了 run 归属校验（`routes.ts:1035-1038` 的 `PERMISSION_DENIED`）未验证——若跨标签启动过任务，仍可能被拒，需要一条实际复现路径；
- `.wa-confirm-backdrop` 现在是 `position:absolute; z-index:100`，在 Inline 浮层（z 2147483001）内部没问题，但当它渲染在 `.wa-chat-composer-slot` 里时，**只覆盖 Composer 区域而不是整个面板**。第 2 项落地时建议同时把 backdrop 改为 `position:fixed`（面板本身是 fixed，视觉上等价），或把确认框提到 `ChatShell` 根节点下，让遮罩盖住整块面板；
- 关闭持久化（#1）涉及新增存储字段与恢复入口，属于产品决策（「刷新后是否该记住关闭」），本次只给方案不动实现。
