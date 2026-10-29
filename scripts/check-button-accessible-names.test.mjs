import assert from "node:assert";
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
