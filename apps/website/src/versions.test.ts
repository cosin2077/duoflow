import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { install } from "./install.ts";
import { DISTRIBUTION_VERSION, UPSTREAM_CLIENT_VERSION } from "./versions.ts";

test("install copy derives both version numbers from shared sources", () => {
  const extensionPackage = JSON.parse(
    readFileSync(new URL("../../extension/package.json", import.meta.url), "utf8"),
  ) as { version: string };
  assert.equal(DISTRIBUTION_VERSION, extensionPackage.version);
  assert.equal(UPSTREAM_CLIENT_VERSION, "0.81.0");
  const chinese = `分发包 ${extensionPackage.version}；能力对齐上游 Client ${UPSTREAM_CLIENT_VERSION}。`;
  const english = `Distributed package ${extensionPackage.version}; capability aligned with upstream Client ${UPSTREAM_CLIENT_VERSION}.`;
  for (const locale of ["zh", "en"] as const) {
    const html = install(locale, null);
    assert.ok(html.includes(chinese));
  }
  assert.ok(install("en", null).includes(english));
});

test("download verification identifies the exact extension build", () => {
  for (const locale of ["zh", "en"] as const) {
    const html = install(locale, {
      version: DISTRIBUTION_VERSION,
      buildId: "0123456789abcdef",
      sourceCommit: "abc123",
      filename: `Web-Assist-${DISTRIBUTION_VERSION}.zip`,
      sha256: "a".repeat(64),
      bytes: 1_900_000,
      minimumChromeVersion: "138",
    });
    assert.ok(html.includes("build 0123456789abcdef"));
    assert.ok(html.includes("commit <code>abc123</code>"));
  }
});
