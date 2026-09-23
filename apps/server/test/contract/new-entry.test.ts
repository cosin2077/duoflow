import assert from "node:assert/strict";
import test from "node:test";

test("独立工程暴露可注入测试的 buildApp", async () => {
  const module = await import("../../src/app.js");
  assert.equal(typeof module.buildApp, "function");
});
