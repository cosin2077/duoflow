import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

export function findSourceFiles(dir) {
  let results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results = results.concat(findSourceFiles(fullPath));
    } else if (
      (entry.name.endsWith(".tsx") || entry.name.endsWith(".jsx")) &&
      !entry.name.endsWith(".test.tsx") &&
      !entry.name.endsWith(".test.jsx")
    ) {
      results.push(fullPath);
    }
  }
  return results;
}

export function checkButtonAccessibleNames(options = {}) {
  const rootDir = options.rootDir || process.cwd();
  const searchDirs = options.dirs || [
    path.join(rootDir, "apps/extension/src"),
    path.join(rootDir, "apps/extension/entrypoints"),
  ];
  const files = searchDirs.flatMap((dir) => findSourceFiles(dir));

  const missingList = [];
  let totalButtons = 0;

  for (const filePath of files) {
    const content = fs.readFileSync(filePath, "utf-8");
    const sourceFile = ts.createSourceFile(
      filePath,
      content,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    );

    function getLine(pos) {
      return sourceFile.getLineAndCharacterOfPosition(pos).line + 1;
    }

    function hasVisibleText(node) {
      let found = false;
      function check(n) {
        if (found) return;
        if (ts.isJsxText(n)) {
          if (n.getText(sourceFile).trim().length > 0) {
            found = true;
            return;
          }
        } else if (ts.isJsxExpression(n) && n.expression) {
          const expr = n.expression;
          if (
            !ts.isJsxElement(expr) &&
            !ts.isJsxSelfClosingElement(expr) &&
            !ts.isJsxFragment(expr)
          ) {
            // It is an expression yielding text or content
            found = true;
            return;
          }
          check(expr);
        } else if (ts.isJsxElement(n)) {
          // If it contains a child element like <span>...</span>, check inside
          for (const child of n.children) {
            check(child);
          }
        } else {
          ts.forEachChild(n, check);
        }
      }

      if (node.children) {
        for (const child of node.children) {
          check(child);
        }
      }
      return found;
    }

    function inspectButton(node, isSelfClosing) {
      totalButtons++;
      const line = getLine(node.getStart(sourceFile));
      const attrs = isSelfClosing
        ? node.attributes.properties
        : node.openingElement.attributes.properties;

      let hasAccessibleAttr = false;

      for (const attr of attrs) {
        if (ts.isJsxAttribute(attr)) {
          const name = attr.name.getText(sourceFile);
          if (name === "aria-label" || name === "aria-labelledby" || name === "title") {
            hasAccessibleAttr = true;
            break;
          }
        }
      }

      const hasText = !isSelfClosing && hasVisibleText(node);

      if (!hasAccessibleAttr && !hasText) {
        missingList.push({
          filePath: path.relative(rootDir, filePath),
          line,
          code: node.getText(sourceFile).slice(0, 100).replace(/\n/g, " "),
        });
      }
    }

    function visit(node) {
      if (ts.isJsxElement(node)) {
        if (node.openingElement.tagName.getText(sourceFile) === "button") {
          inspectButton(node, false);
        }
      } else if (ts.isJsxSelfClosingElement(node)) {
        if (node.tagName.getText(sourceFile) === "button") {
          inspectButton(node, true);
        }
      }
      ts.forEachChild(node, visit);
    }

    visit(sourceFile);
  }

  return {
    totalFiles: files.length,
    totalButtons,
    missingCount: missingList.length,
    missingList,
    passed: missingList.length === 0,
  };
}

export function runAudit() {
  console.log("=== Web Assist Accessible Button Names Audit (WP8-B) ===\n");
  const result = checkButtonAccessibleNames();
  console.log(`Scanned ${result.totalFiles} files, ${result.totalButtons} <button> elements.`);
  if (result.passed) {
    console.log("✅ All buttons have an accessible name (aria-label, title, or visible text).");
  } else {
    console.error(`❌ Found ${result.missingCount} buttons without accessible names:`);
    for (const item of result.missingList) {
      console.error(`  - ${item.filePath}:${item.line}: ${item.code}`);
    }
    process.exit(1);
  }
}

if (
  process.argv[1] &&
  (process.argv[1].endsWith("check-button-accessible-names.mjs") ||
    process.argv[1] === import.meta.filename)
) {
  runAudit();
}
