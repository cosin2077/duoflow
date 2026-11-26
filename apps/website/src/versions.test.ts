import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { install } from "./install.ts";
import { DISTRIBUTION_VERSION, UPSTREAM_CLIENT_VERSION } from "./versions.ts";

test("install copy derives version number from shared sources", () => {
  const extensionPackage = JSON.parse(
    readFileSync(new URL("../../extension/package.json", import.meta.url), "utf8"),
  ) as { version: string };
  assert.equal(DISTRIBUTION_VERSION, extensionPackage.version);
  assert.equal(UPSTREAM_CLIENT_VERSION, "0.83.0");
  const chinese = `当前分发版本 v${extensionPackage.version} · Chrome 原生 MV3 扩展。`;
  const english = `Current release v${extensionPackage.version} · Native Chrome MV3 extension.`;
  for (const locale of ["zh", "en"] as const) {
    const html = install(locale, null);
    assert.ok(html.includes(chinese));
  }
  assert.ok(install("en", null).includes(english));
});

test("install page defaults to GitHub Releases download without local server ZIP", () => {
  for (const locale of ["zh", "en"] as const) {
    const html = install(locale, null);
    assert.ok(
      html.includes(
        'href="https://github.com/cosin2077/duoflow/releases/latest/download/DuoFlow-latest.zip"',
      ),
    );
    assert.ok(html.includes('href="https://github.com/cosin2077/duoflow/releases"'));
    assert.ok(!html.includes('href="/downloads/'));
  }
});

test("download verification identifies the exact extension build and links to GitHub Release tag", () => {
  for (const locale of ["zh", "en"] as const) {
    const html = install(locale, {
      version: DISTRIBUTION_VERSION,
      buildId: "0123456789abcdef",
      sourceCommit: "abc123",
      filename: `DuoFlow-${DISTRIBUTION_VERSION}.zip`,
      sha256: "a".repeat(64),
      bytes: 1_900_000,
      minimumChromeVersion: "138",
    });
    assert.ok(
      html.includes(
        `href="https://github.com/cosin2077/duoflow/releases/download/v${DISTRIBUTION_VERSION}/DuoFlow-${DISTRIBUTION_VERSION}.zip"`,
      ),
    );
    assert.ok(html.includes("build 0123456789abcdef"));
    assert.ok(html.includes("commit <code>abc123</code>"));
  }
});
