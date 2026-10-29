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

    function isAriaHidden(node) {
      const opening = ts.isJsxElement(node) ? node.openingElement : node;
      return opening.attributes.properties.some(
        (attr) =>
          ts.isJsxAttribute(attr) &&
          attr.name.getText(sourceFile) === "aria-hidden" &&
          attr.initializer !== undefined &&
          attr.initializer.getText(sourceFile).includes("true"),
      );
    }

    /**
     * Only real rendered text counts. Two things must NOT count:
     *  - attributes of child elements (`<Square size={15} />` is an icon, not text),
     *  - anything inside an aria-hidden subtree (decorative icons).
     * Otherwise a nameless icon-only button passes because `{15}` looked like a text expression.
     */
    function hasVisibleText(node) {
      if (!node.children) return false;
      for (const child of node.children) {
        if (ts.isJsxText(child)) {
          if (child.getText(sourceFile).trim().length > 0) return true;
          continue;
        }
        if (ts.isJsxExpression(child)) {
          if (!child.expression) continue;
          const expr = child.expression;
          // Bare `{name}` renders text; an inline element is checked by its own children.
          if (
            !ts.isJsxElement(expr) &&
            !ts.isJsxSelfClosingElement(expr) &&
            !ts.isJsxFragment(expr)
          ) {
            return true;
          }
          if (ts.isJsxSelfClosingElement(expr)) continue;
          if (isAriaHidden(expr)) continue;
          if (ts.isJsxElement(expr) || ts.isJsxFragment(expr)) {
            for (const inner of expr.children) {
              if (ts.isJsxText(inner) && inner.getText(sourceFile).trim().length > 0) return true;
              if (ts.isJsxExpression(inner) && inner.expression) return true;
            }
          }
          continue;
        }
        // Child element: its own attributes are not text, and aria-hidden children are silent.
        if (ts.isJsxElement(child) || ts.isJsxFragment(child)) {
          if (isAriaHidden(child)) continue;
          if (hasVisibleText(child)) return true;
        }
        // Self-closing child element (icon component): renders no text of its own.
      }
      return false;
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
