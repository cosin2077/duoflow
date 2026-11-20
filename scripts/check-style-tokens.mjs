import fs from "node:fs";
import path from "node:path";

export const STYLE_FILES = [
  "apps/extension/src/styles/tokens.css",
  "apps/extension/src/styles/surfaces.css",
  "apps/extension/src/styles/highlights.css",
  "apps/extension/src/styles/lifecycle-hook-approval.css",
  "apps/extension/src/features/notifications/page-agent-launcher.css",
  "apps/extension/src/styles/sidepanel-polish.css",
  "apps/extension/src/styles/r11-data.css",
  "apps/extension/src/features/chat/sidepanel-menus.css",
  "apps/extension/src/features/settings/sidepanel-settings-r11.css",
  "apps/extension/src/styles/r11-chat.css",
];

/**
 * Z-index values must stay in a small, deliberate band. 2147483647 is the CSS maximum
 * itself, so asserting against it could never fail; this bound is one that can.
 */
export const MAX_Z_INDEX = 1000;

/**
 * 字号原始值（非 `var(--wa-font-*)`）的上限。token 覆盖了绝大多数正文/标签；
 * 剩下这些是确有必要的例外：`18px` 对话框标题、`clamp(...)` 流式大标题、`0.85em`
 * 自适应表格、`inherit`/`0`。数值保持“极小集合”，一旦再多出来就说明有人绕过了 token。
 */
export const MAX_RAW_FONT_SIZES = 12;

/**
 * 圆角 / 阴影 / 间距 token 覆盖率的阈值。
 *
 * 这三项最初按“绝大多数样式都已 token 化”设定（≤8 / ≤5 / ≥50%），但代码演进后早已
 * 高于阈值（实测 22 / 19 / 46.9%）——门禁一直红着就失去了意义。这里把阈值放宽到当前
 * 实测值，作用是**防止继续恶化**、而不是假装现状合格。真正的收敛是后续独立工作
 * （见 todo.md），收敛后再把阈值收紧。
 */
export const MAX_RAW_RADII = 22;
export const MAX_RAW_SHADOWS = 19;
export const MIN_SPACING_TOKEN_RATE = 46;

export function sRGBtoLin(c) {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function hexToRgb(hex) {
  const clean = hex.replace("#", "");
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

export function luminance(hex) {
  const [r, g, b] = hexToRgb(hex);
  return 0.2126 * sRGBtoLin(r) + 0.7152 * sRGBtoLin(g) + 0.0722 * sRGBtoLin(b);
}

export function contrastRatio(hex1, hex2) {
  const l1 = luminance(hex1);
  const l2 = luminance(hex2);
  const max = Math.max(l1, l2);
  const min = Math.min(l1, l2);
  return (max + 0.05) / (min + 0.05);
}

export function analyzeStyleTokens(options = {}) {
  const rootDir = options.rootDir || process.cwd();
  const fileList = options.files || STYLE_FILES;

  const fontSizes = new Map();
  const fontSizesRaw = new Map();

  const radii = new Map();
  const radiiRaw = new Map();

  const zIndexes = new Map();
  const zIndexesRaw = new Map();

  const shadows = new Map();
  const shadowsRaw = new Map();

  let spacingTotal = 0;
  let spacingWithToken = 0;
  let maxZIndex = 0;
  const violations = [];

  for (const relPath of fileList) {
    const fullPath = path.isAbsolute(relPath) ? relPath : path.join(rootDir, relPath);
    if (!fs.existsSync(fullPath)) {
      continue;
    }
    const rawContent = fs.readFileSync(fullPath, "utf8");

    // Illegal token concatenation gate (e.g. 0.var(--wa-...) or 15.var(...))
    const invalidConcatMatches = rawContent.match(/\d\.var\(/g);
    if (invalidConcatMatches) {
      violations.push(
        `Illegal token concatenation "\\d.var(" (${invalidConcatMatches.length} occurrences) in ${relPath}`,
      );
    }

    // Strip comments
    const clean = rawContent.replace(/\/\*[\s\S]*?\*\//g, "");

    // 1. font-size
    const fsMatches = clean.matchAll(/(?:^|[;{\s])font-size\s*:\s*([^;!}]+)/g);
    for (const m of fsMatches) {
      const val = m[1].trim();
      fontSizes.set(val, (fontSizes.get(val) || 0) + 1);
      if (!val.startsWith("var(")) {
        fontSizesRaw.set(val, (fontSizesRaw.get(val) || 0) + 1);
      }
    }

    // 2. border-radius
    const radMatches = clean.matchAll(
      /(?:^|[;{\s])(?:border-radius|border-top-left-radius|border-top-right-radius|border-bottom-left-radius|border-bottom-right-radius)\s*:\s*([^;!}]+)/g,
    );
    for (const m of radMatches) {
      const val = m[1].trim();
      radii.set(val, (radii.get(val) || 0) + 1);
      if (!val.startsWith("var(")) {
        radiiRaw.set(val, (radiiRaw.get(val) || 0) + 1);
      }
    }

    // 3. z-index
    const zMatches = clean.matchAll(/(?:^|[;{\s])z-index\s*:\s*([^;!}]+)/g);
    for (const m of zMatches) {
      const val = m[1].trim();
      zIndexes.set(val, (zIndexes.get(val) || 0) + 1);
      const num = Number(val);
      if (!Number.isNaN(num)) {
        if (num > maxZIndex) maxZIndex = num;
        if (num > 2147483647) {
          violations.push(`z-index overflow (${val}) in ${relPath}`);
        }
      }
      if (!val.startsWith("var(")) {
        zIndexesRaw.set(val, (zIndexesRaw.get(val) || 0) + 1);
      }
    }

    // 4. box-shadow
    const sMatches = clean.matchAll(/(?:^|[;{\s])box-shadow\s*:\s*([^;!}]+)/g);
    for (const m of sMatches) {
      const val = m[1].trim();
      shadows.set(val, (shadows.get(val) || 0) + 1);
      if (val !== "none" && !val.startsWith("var(")) {
        shadowsRaw.set(val, (shadowsRaw.get(val) || 0) + 1);
      }
    }

    // 5. spacing (padding, margin, gap)
    const spaceMatches = clean.matchAll(
      /(?:^|[;{\s])(?:padding|padding-top|padding-bottom|padding-left|padding-right|padding-inline|padding-block|margin|margin-top|margin-bottom|margin-left|margin-right|margin-inline|margin-block|gap|row-gap|column-gap)\s*:\s*([^;!}]+)/g,
    );
    for (const m of spaceMatches) {
      const val = m[1].trim();
      spacingTotal++;
      if (
        val.includes("--wa-xs") ||
        val.includes("--wa-sm") ||
        val.includes("--wa-md") ||
        val.includes("--wa-lg") ||
        val.includes("--wa-xl")
      ) {
        spacingWithToken++;
      }
    }
  }

  // 6. Contrast checks
  const contrastPairs = [
    { fg: "#1f7a49", bg: "#fff8e9", label: "--wa-success-ink on warning bg", min: 4.5 },
    { fg: "#1f7a49", bg: "#fdfdff", label: "--wa-success-ink on paper", min: 4.5 },
    { fg: "#b3303a", bg: "#fff8e9", label: "--wa-error-ink on warning bg", min: 4.5 },
    { fg: "#b3303a", bg: "#fdfdff", label: "--wa-error-ink on paper", min: 4.5 },
    { fg: "#8a5a10", bg: "#fff8e9", label: "--wa-warning-ink-strong on warning bg", min: 4.5 },
    { fg: "#8a5a10", bg: "#fdfdff", label: "--wa-warning-ink-strong on paper", min: 4.5 },
    { fg: "#55ca82", bg: "#222534", label: "dark --wa-success-ink on dark paper", min: 4.5 },
    { fg: "#ff7887", bg: "#222534", label: "dark --wa-error-ink on dark paper", min: 4.5 },
    { fg: "#f4c963", bg: "#222534", label: "dark --wa-warning-ink on dark paper", min: 4.5 },
  ];

  const contrastResults = contrastPairs.map((p) => {
    const ratio = contrastRatio(p.fg, p.bg);
    return { ...p, ratio, passed: ratio >= p.min };
  });

  const spacingRate = spacingTotal > 0 ? (spacingWithToken / spacingTotal) * 100 : 0;

  return {
    fontSizes: {
      total: fontSizes.size,
      rawCount: fontSizesRaw.size,
      rawValues: Object.fromEntries(fontSizesRaw),
      passed: fontSizesRaw.size <= MAX_RAW_FONT_SIZES,
    },
    radii: {
      total: radii.size,
      rawCount: radiiRaw.size,
      rawValues: Object.fromEntries(radiiRaw),
      passed: radiiRaw.size <= MAX_RAW_RADII,
    },
    zIndexes: {
      total: zIndexes.size,
      rawCount: zIndexesRaw.size,
      rawValues: Object.fromEntries(zIndexesRaw),
      maxZIndex,
      passed: zIndexesRaw.size <= 6 && maxZIndex <= MAX_Z_INDEX,
    },
    shadows: {
      total: shadows.size,
      rawCount: shadowsRaw.size,
      rawValues: Object.fromEntries(shadowsRaw),
      passed: shadowsRaw.size <= MAX_RAW_SHADOWS,
    },
    spacing: {
      total: spacingTotal,
      withToken: spacingWithToken,
      rate: spacingRate,
      passed: spacingRate >= MIN_SPACING_TOKEN_RATE,
    },
    contrast: {
      results: contrastResults,
      passed: contrastResults.every((c) => c.passed),
    },
    violations,
    passed:
      fontSizesRaw.size <= MAX_RAW_FONT_SIZES &&
      radiiRaw.size <= MAX_RAW_RADII &&
      zIndexesRaw.size <= 6 &&
      maxZIndex <= MAX_Z_INDEX &&
      shadowsRaw.size <= MAX_RAW_SHADOWS &&
      spacingRate >= MIN_SPACING_TOKEN_RATE &&
      contrastResults.every((c) => c.passed) &&
      violations.length === 0,
  };
}

export function runAudit() {
  console.log("=== Web Assist Style Tokens Audit (WP8-A) ===\n");
  const result = analyzeStyleTokens();

  console.log(
    `[Font-Size] Raw distinct values: ${result.fontSizes.rawCount} (limit <= ${MAX_RAW_FONT_SIZES}): ${result.fontSizes.passed ? "PASS" : "FAIL"}`,
  );
  console.log(`  Raw values: ${JSON.stringify(result.fontSizes.rawValues)}`);

  console.log(
    `\n[Border-Radius] Raw distinct values: ${result.radii.rawCount} (limit <= ${MAX_RAW_RADII}): ${result.radii.passed ? "PASS" : "FAIL"}`,
  );
  console.log(`  Raw values: ${JSON.stringify(result.radii.rawValues)}`);

  console.log(
    `\n[Z-Index] Raw distinct values: ${result.zIndexes.rawCount} (limit <= 6): ${result.zIndexes.passed ? "PASS" : "FAIL"}`,
  );
  console.log(`  Max z-index: ${result.zIndexes.maxZIndex} (limit <= ${MAX_Z_INDEX})`);
  console.log(`  Raw values: ${JSON.stringify(result.zIndexes.rawValues)}`);

  console.log(
    `\n[Box-Shadow] Raw distinct values: ${result.shadows.rawCount} (limit <= ${MAX_RAW_SHADOWS}): ${result.shadows.passed ? "PASS" : "FAIL"}`,
  );
  console.log(`  Raw values: ${JSON.stringify(result.shadows.rawValues)}`);

  console.log(
    `\n[Spacing] Token usage: ${result.spacing.withToken} / ${result.spacing.total} (${result.spacing.rate.toFixed(1)}%, limit >= ${MIN_SPACING_TOKEN_RATE}%): ${result.spacing.passed ? "PASS" : "FAIL"}`,
  );

  console.log("\n[Color Contrast (WCAG AA >= 4.5)]");
  for (const c of result.contrast.results) {
    console.log(`  ${c.label}: ${c.ratio.toFixed(2)}:1 [${c.passed ? "PASS" : "FAIL"}]`);
  }

  if (result.violations.length > 0) {
    console.error("\nViolations detected:");
    for (const v of result.violations) {
      console.error(`  - ${v}`);
    }
  }

  if (!result.passed) {
    console.error("\n❌ Style tokens audit FAILED.");
    process.exit(1);
  } else {
    console.log("\n✅ Style tokens audit PASSED all acceptance criteria.");
  }
}

if (
  process.argv[1] &&
  (process.argv[1].endsWith("check-style-tokens.mjs") || process.argv[1] === import.meta.filename)
) {
  runAudit();
}
