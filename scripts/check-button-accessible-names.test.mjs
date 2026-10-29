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
    308,
    "Expected exactly 308 buttons across src and entrypoints",
  );
});
