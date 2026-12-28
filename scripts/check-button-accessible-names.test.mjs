import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { checkButtonAccessibleNames } from "./check-button-accessible-names.mjs";

/** Audit a single synthetic component and hand back the result. */
function auditSource(fileName, lines) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wa-button-audit-"));
  try {
    fs.writeFileSync(path.join(dir, fileName), lines.join("\n"));
    return checkButtonAccessibleNames({ rootDir: dir, dirs: [dir] });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("WP8-B accessibility: all production buttons have an accessible name", () => {
  const result = checkButtonAccessibleNames();
  assert.strictEqual(
    result.missingCount,
    0,
    `Expected 0 buttons without accessible name, found: ${JSON.stringify(result.missingList, null, 2)}`,
  );
  assert.strictEqual(result.passed, true);
  assert.strictEqual(
    result.totalButtons,
    // R-003 adds two explicitly named category scroll controls.
    // R7 P1 adds a title-bar minimize button and a distinct Mini HUD maximize button (+2).
    // R7/P3 replaces the handoff notice (retry / reconnect / continue / stop / dismiss = 5)
    // with the follow card (retry / continue = 2), the owner's sync-viewer chip (+1) and the
    // single stop control on the read-only progress row (+1), net -1.
    // R8 #15/#16 drops the ChatShell menu's duplicate 切换到迷你助手 and the mini bar's
    // 切换到完整面板 (the 展开为窗口 maximize button is the single exit), net -2.
    // R9 adds the starter-template row selector, its “首屏预设模板” editor back button,
    // the shared SettingsButton primitive, and SettingsSubHeader's named back button (+4).
    // SidePanelButton adds one JSX button wrapper while ChatShell replaces one raw button (net 0).
    // R11 replaces two duplicated task filters (-2), adds submenu/back (+2),
    // conditional compact send mode (+1), inline trace toggle (+1), source line/
    // next-window/permission controls (+3), and real persistent task actions (+4).
    // Net +9; every added button must still pass the same naming audit above.
    // The in-flight TranslationCard now exposes its named “取消翻译/释义” action (+1).
    // Wide page headers render dock/settings directly; narrow headers retain menu branches (+2).
    // The Options and SettingsShell density controls were removed from the UI (-4).
    // The starter-template dialog adds a close action, separate drag/edit controls,
    // and a distinct editor completion action (+5).
    // T98-B adds a distinct attachment preview action and a PDF open-in-tab action (+2).
    // R1 adds compact-header switch/history, the history back button, and history header actions (+6).
    // R2 adds a compact side-panel send-mode toggle (+1).
    // R2 settings redesign removes two SidePanelSettingsLayout buttons (-2); ChatShell adds the one-shot research menu item (+1), net -1 (379 -> 378).
    // Research composer/menu/queue-edit toggles removed (-3); behavior is delegated to skills/model.
    // Shared settings help trigger replaces layout-expanding explanations (+1).
    // 0.90.0 removes the entire Apps runtime (AppsView + connect/Drive UI) (-10); 366 now.
    // 0.90.11–0.90.21 adds the floating skill recording bar actions and recent UI controls (+3); 369 now.
    // 0.91–0.95 adds Welcome showcase, Quick Start presets, settings search, and teaching controls (+33); 402 now.
    // 0.95.x adds queue/steer interrupt actions, completed-task origin chip button, and recent sidepanel controls (+9); 411 now.
    // 0.95.94–0.95.95 replaces duplicate top buttons with a modal manager + prune/close actions in ServerView (+5); 416 now.
    // 0.96–0.97.80 adds recent settings/chat controls (+24) and removes dead non-reference Options layout buttons (-9); 431 now.
    // 0.97.81 removes orphaned components (SettingsOverview, PageDismissConfirmation, ArtifactView) (-4); 427 now.
    // 0.97.85 adds the direct delete action button on saved TranslationCard popups (+1); 428 now.
    // 0.97.89 adds user quote tag locate buttons (reply/web) and assistant reply selection toolbar actions (quote/copy) (+4); 432 now.
    // 0.97.95 adds structured /help sheet close + command buttons and aborted-turn regenerate action (+3); 435 now.
    // 0.97.99 adds unified platform/ui primitives (Button, IconButton, CopyButton = +3) while keeping 0 nameless buttons; 438 now.
    // 0.97.107 purges unreachable `sidepanel` branches and dead exported views from Options-only settings components (-22); 416 now.
    // 0.99.18 unifies GitHub/Server backup modals into shared CloudSnapshotsModal (-5) and upgrades Drive archive history to centered modal (+3); net -2 -> 434 now.
    // 0.99.19–0.101.20 adds Live mode dock/handoff controls, multi-provider search routing, and updated settings/welcome controls (+64, all with accessible names); 498 now.
    // 0.101.21 adds badge attention flow controls (+4, all with accessible names); 502 now.
    // 0.101.23–0.101.24 adds Live retry button, TranslationCard retry/error controls, and RunsView detail back button (+3, all with accessible names); 505 now.
    505,
    "Expected exactly 505 buttons across src and entrypoints",
  );
});

test("R3-A: a nameless icon-only button is reported (no false pass from icon attributes)", () => {
  const result = auditSource("Nameless.tsx", [
    "export function Nameless() {",
    "  return (",
    "    <div>",
    // Icon-only, no aria-label/title: `size={15}` must not count as rendered text.
    '      <button type="button" className="wa-stop-button">',
    '        <Square aria-hidden="true" size={15} fill="currentColor" strokeWidth={0} />',
    "      </button>",
    // Decorative icon plus a real accessible name is still fine.
    '      <button type="button" aria-label="停止当前任务">',
    '        <Square aria-hidden="true" size={15} />',
    "      </button>",
    // Visible text inside a nested span is a valid name.
    '      <button type="button"><span>发送</span></button>',
    "    </div>",
    "  );",
    "}",
  ]);
  assert.strictEqual(result.totalButtons, 3);
  assert.strictEqual(
    result.missingCount,
    1,
    `Expected exactly the nameless icon button, got: ${JSON.stringify(result.missingList)}`,
  );
  assert.strictEqual(result.passed, false);
  assert.match(result.missingList[0].code, /wa-stop-button/);
});

test("R3-A: an aria-hidden icon subtree contributes no text name", () => {
  const result = auditSource("Hidden.tsx", [
    "export function Hidden() {",
    "  return (",
    '    <button type="button">',
    '      <span aria-hidden="true">装饰文本</span>',
    "    </button>",
    "  );",
    "}",
  ]);
  assert.strictEqual(result.missingCount, 1);
  assert.strictEqual(result.passed, false);
});

test("R3-A: a fragment child naming the button does not crash the audit", () => {
  // Regression: isAriaHidden read `.attributes` on a JsxFragment and threw a TypeError.
  const result = auditSource("DirectFragment.tsx", [
    "export function DirectFragment() {",
    "  return (",
    '    <button type="button">',
    "      <>发送</>",
    "    </button>",
    "  );",
    "}",
  ]);
  assert.strictEqual(result.totalButtons, 1);
  assert.strictEqual(result.missingCount, 0);
  assert.strictEqual(result.passed, true);
});

test("R3-A: a fragment inside an expression naming the button does not crash the audit", () => {
  const result = auditSource("ExpressionFragment.tsx", [
    "export function ExpressionFragment() {",
    "  return (",
    '    <button type="button">',
    "      {<>发送</>}",
    "    </button>",
    "  );",
    "}",
  ]);
  assert.strictEqual(result.totalButtons, 1);
  assert.strictEqual(result.missingCount, 0);
  assert.strictEqual(result.passed, true);
});

test("R3-A: a fragment holding only an aria-hidden icon is still nameless", () => {
  // Fragment support must not become a blanket pass.
  const result = auditSource("FragmentIconOnly.tsx", [
    "export function FragmentIconOnly() {",
    "  return (",
    '    <button type="button">',
    '      <><Square aria-hidden="true" size={15} /></>',
    "    </button>",
    "  );",
    "}",
  ]);
  assert.strictEqual(result.missingCount, 1);
  assert.strictEqual(result.passed, false);
});

test("R3-A: a conditional rendering only icons is reported", () => {
  // `{ok ? <Square/> : <Square/>}` renders no text, so it cannot be the accessible name.
  const result = auditSource("ConditionalIcon.tsx", [
    "export function ConditionalIcon({ ok }: { ok: boolean }) {",
    "  return (",
    '    <button type="button">',
    '      {ok ? <Square aria-hidden="true" size={15} /> : <Square aria-hidden="true" size={14} />}',
    "    </button>",
    "  );",
    "}",
  ]);
  assert.strictEqual(result.missingCount, 1);
  assert.strictEqual(result.passed, false);
});

test("R3-A: a conditional rendering text still counts as a name", () => {
  const result = auditSource("ConditionalText.tsx", [
    "export function ConditionalText({ busy }: { busy: boolean }) {",
    "  return (",
    '    <button type="button">',
    '      {busy ? "停止中" : "停止"}',
    "    </button>",
    "  );",
    "}",
  ]);
  assert.strictEqual(result.missingCount, 0);
  assert.strictEqual(result.passed, true);
});
