import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

test("Chrome _locales zh_CN and en message catalogs are valid JSON with matching keys", () => {
  const localesRoot = path.resolve(process.cwd(), "apps/extension/public/_locales");
  const zhPath = path.join(localesRoot, "zh_CN/messages.json");
  const enPath = path.join(localesRoot, "en/messages.json");

  const zh = JSON.parse(fs.readFileSync(zhPath, "utf8"));
  const en = JSON.parse(fs.readFileSync(enPath, "utf8"));

  const zhKeys = Object.keys(zh).sort();
  const enKeys = Object.keys(en).sort();
  assert.deepEqual(enKeys, zhKeys, "_locales/en/messages.json keys must match zh_CN");

  for (const key of zhKeys) {
    assert.equal(typeof zh[key]?.message, "string", `zh_CN.${key}.message must be a string`);
    assert.ok(zh[key].message.trim().length > 0, `zh_CN.${key}.message must be non-empty`);
    assert.equal(typeof en[key]?.message, "string", `en.${key}.message must be a string`);
    assert.ok(en[key].message.trim().length > 0, `en.${key}.message must be non-empty`);
  }
});
