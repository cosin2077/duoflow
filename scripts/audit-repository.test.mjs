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

test("repository audit still scans files that contain NUL bytes", () => {
  const value = `as${"_sk_"}${"sensitive-value"}`;
  const findings = scanEntries([{ path: "fixture.bin", text: `\0binary\0${value}\0` }]);

  assert.deepEqual(findings, [
    { label: "AnySearch API key", path: "fixture.bin", revision: undefined },
  ]);
});

test("repository audit recognizes common provider token prefixes", () => {
  const findings = scanEntries([
    { path: "a.txt", text: `ghp_${"a".repeat(36)}` },
    { path: "b.txt", text: `AKIA${"A".repeat(16)}` },
    { path: "c.txt", text: `xoxb-${"1".repeat(12)}` },
  ]);

  assert.deepEqual(
    findings.map(({ label, path }) => [label, path]),
    [
      ["GitHub token", "a.txt"],
      ["AWS access key id", "b.txt"],
      ["Slack token", "c.txt"],
    ],
  );
});

test("repository audit accepts empty credential configuration", () => {
  const findings = scanEntries([
    { path: "config.json", text: JSON.stringify({ client_secret: "" }) },
  ]);

  assert.deepEqual(findings, []);
});
