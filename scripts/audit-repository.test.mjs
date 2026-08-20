import assert from "node:assert/strict";
import test from "node:test";

import { scanEntries } from "./audit-repository.mjs";

test("repository audit detects credentials without returning their values", () => {
  const value = `as${"_sk_"}${"sensitive-value"}`;
  const findings = scanEntries([{ path: "fixture.txt", text: value }]);

  assert.deepEqual(findings, [
    { label: "AnySearch API key", path: "fixture.txt", revision: undefined },
  ]);
  assert.equal(JSON.stringify(findings).includes(value), false);
});

test("repository audit accepts empty credential configuration", () => {
  const findings = scanEntries([
    { path: "config.json", text: JSON.stringify({ client_secret: "" }) },
  ]);

  assert.deepEqual(findings, []);
});
