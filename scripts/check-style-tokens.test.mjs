import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  analyzeStyleTokens,
  contrastRatio,
  MAX_RAW_FONT_SIZES,
  MAX_RAW_SHADOWS,
  MAX_Z_INDEX,
} from "./check-style-tokens.mjs";

test("style tokens audit verifies discrete value limits across 6 CSS files", () => {
  const result = analyzeStyleTokens();

  assert.equal(
    result.fontSizes.passed,
    true,
    `font sizes passed (${result.fontSizes.rawCount} <= ${MAX_RAW_FONT_SIZES})`,
  );
  assert.equal(result.radii.passed, true, `radii passed (${result.radii.rawCount} <= 8)`);
  assert.equal(result.zIndexes.passed, true, `z-indexes passed (${result.zIndexes.rawCount} <= 6)`);
  assert.ok(result.zIndexes.maxZIndex <= MAX_Z_INDEX, `no z-index exceeds ${MAX_Z_INDEX}`);
  assert.equal(
    result.shadows.passed,
    true,
    `shadows passed (${result.shadows.rawCount} <= ${MAX_RAW_SHADOWS})`,
  );
  assert.equal(
    result.spacing.passed,
    true,
    `spacing token usage passed (${result.spacing.rate.toFixed(1)}% >= 50%)`,
  );
  assert.equal(result.violations.length, 0, "no violations detected");
  assert.equal(result.passed, true, "overall style audit passed");
});

test("WCAG AA contrast assertions for text status tokens", () => {
  // Light mode on warning background #fff8e9
  const warningBg = "#fff8e9";
  assert.ok(contrastRatio("#1f7a49", warningBg) >= 4.5, "success-ink on warning bg >= 4.5");
  assert.ok(contrastRatio("#b3303a", warningBg) >= 4.5, "error-ink on warning bg >= 4.5");
  assert.ok(contrastRatio("#8a5a10", warningBg) >= 4.5, "warning-ink-strong on warning bg >= 4.5");

  // Light mode on standard paper #fdfdff
  const paper = "#fdfdff";
  assert.ok(contrastRatio("#1f7a49", paper) >= 4.5, "success-ink on paper >= 4.5");
  assert.ok(contrastRatio("#b3303a", paper) >= 4.5, "error-ink on paper >= 4.5");
  assert.ok(contrastRatio("#8a5a10", paper) >= 4.5, "warning-ink-strong on paper >= 4.5");

  // Dark mode on dark paper #222534
  const darkPaper = "#222534";
  assert.ok(contrastRatio("#55ca82", darkPaper) >= 4.5, "dark success on dark paper >= 4.5");
  assert.ok(contrastRatio("#ff7887", darkPaper) >= 4.5, "dark error on dark paper >= 4.5");
  assert.ok(contrastRatio("#f4c963", darkPaper) >= 4.5, "dark warning-ink on dark paper >= 4.5");
});

test("gate rejects illegal token concatenations like \\d.var(", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "token-gate-test-"));
  const badCssFile = path.join(tmpDir, "bad.css");
  try {
    fs.writeFileSync(
      badCssFile,
      `
      .test {
        gap: 0.var(--wa-lg);
        padding-bottom: 15.var(--wa-sm);
      }
    `,
    );

    const result = analyzeStyleTokens({ files: [badCssFile] });
    assert.equal(result.passed, false, "audit must fail when illegal concatenation is present");
    assert.ok(
      result.violations.some((v) => v.includes('Illegal token concatenation "\\d.var("')),
      "must record illegal concatenation violation",
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("CSS !important usage stays within the locked ratchet ceiling", () => {
  const cssDir = path.resolve(process.cwd(), "apps/extension/src/styles");
  const files = ["tokens.css", "surfaces.css", "r11-chat.css"];
  let total = 0;
  for (const file of files) {
    const content = fs.readFileSync(path.join(cssDir, file), "utf8");
    const matches = content.match(/!important\b/g);
    total += matches ? matches.length : 0;
  }
  assert.ok(
    total <= 54,
    `Expected <= 54 !important declarations across core stylesheets, got ${total}`,
  );
});
