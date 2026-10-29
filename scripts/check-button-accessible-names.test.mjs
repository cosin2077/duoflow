import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { checkButtonAccessibleNames } from "./check-button-accessible-names.mjs";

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
    // 308 → 307: R3-A/Q2 turned the fake "任务运行中" status button into a plain status span.
    307,
    "Expected exactly 307 buttons across src and entrypoints",
  );
});

test("R3-A: a nameless icon-only button is reported (no false pass from icon attributes)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wa-button-audit-"));
  try {
    fs.writeFileSync(
      path.join(dir, "Nameless.tsx"),
      [
        "export function Nameless() {",
        "  return (",
        "    <div>",
        // Icon-only, no aria-label/title: `size={15}` must not count as rendered text.
        "      <button type=\"button\" className=\"wa-stop-button\">",
        "        <Square aria-hidden=\"true\" size={15} fill=\"currentColor\" strokeWidth={0} />",
        "      </button>",
        // Decorative icon plus a real accessible name is still fine.
        "      <button type=\"button\" aria-label=\"停止当前任务\">",
        "        <Square aria-hidden=\"true\" size={15} />",
        "      </button>",
        // Visible text inside a nested span is a valid name.
        "      <button type=\"button\"><span>发送</span></button>",
        "    </div>",
        "  );",
        "}",
      ].join("\n"),
    );
    const result = checkButtonAccessibleNames({ rootDir: dir, dirs: [dir] });
    assert.strictEqual(result.totalButtons, 3);
    assert.strictEqual(
      result.missingCount,
      1,
      `Expected exactly the nameless icon button, got: ${JSON.stringify(result.missingList)}`,
    );
    assert.strictEqual(result.passed, false);
    assert.match(result.missingList[0].code, /wa-stop-button/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("R3-A: an aria-hidden icon subtree contributes no text name", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wa-button-audit-"));
  try {
    fs.writeFileSync(
      path.join(dir, "Hidden.tsx"),
      [
        "export function Hidden() {",
        "  return (",
        "    <button type=\"button\">",
        "      <span aria-hidden=\"true\">装饰文本</span>",
        "    </button>",
        "  );",
        "}",
      ].join("\n"),
    );
    const result = checkButtonAccessibleNames({ rootDir: dir, dirs: [dir] });
    assert.strictEqual(result.missingCount, 1);
    assert.strictEqual(result.passed, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
