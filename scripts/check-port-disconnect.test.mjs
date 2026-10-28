import assert from "node:assert/strict";
import test from "node:test";
import { checkPortDisconnect, checkPortDisconnectSource } from "./check-port-disconnect.mjs";

test("production port listeners use the safe helper", async () => {
  assert.deepEqual(await checkPortDisconnect(), []);
});
test("rejects bare listeners, including generated MAIN-world code", () => {
  for (const source of [
    "port.onDisconnect.addListener(cleanup)",
    "`port . onDisconnect\n.addListener(() => {})`;",
  ]) {
    assert.equal(checkPortDisconnectSource(source, "src/new.ts").length, 1);
  }
  assert.deepEqual(checkPortDisconnectSource("onPortDisconnect(port, cleanup)", "src/new.ts"), []);
});

test("handoff listeners follow the same rule as other production ports", () => {
  const filename = "src/features/chat/editor-handoff-port.ts";
  assert.equal(
    checkPortDisconnectSource(
      "void chrome.runtime.lastError; port.onDisconnect.addListener(close)",
      filename,
    ).length,
    1,
  );
});
