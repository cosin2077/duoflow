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

    /** Fragments have no opening element, so they can never carry aria-hidden. */
    function isAriaHidden(node) {
      if (ts.isJsxFragment(node)) return false;
      const opening = ts.isJsxElement(node) ? node.openingElement : node;
      if (!ts.isJsxOpeningElement(opening) && !ts.isJsxSelfClosingElement(opening)) return false;
      if (!opening.attributes) return false;
      return opening.attributes.properties.some(
        (attr) =>
          ts.isJsxAttribute(attr) &&
          attr.name.getText(sourceFile) === "aria-hidden" &&
          attr.initializer !== undefined &&
          attr.initializer.getText(sourceFile).includes("true"),
      );
    }

    const rendersNothing = (node) =>
      node.kind === ts.SyntaxKind.NullKeyword ||
      node.kind === ts.SyntaxKind.TrueKeyword ||
      node.kind === ts.SyntaxKind.FalseKeyword ||
      (ts.isIdentifier(node) && node.text === "undefined");

    /**
     * Only real rendered text counts. These must NOT count:
     *  - attributes of child elements (`<Square size={15} />` is an icon, not text),
     *  - anything inside an aria-hidden subtree (decorative icons),
     *  - JSX that renders no text (self-closing icons, `null`, booleans).
     * Otherwise a nameless icon-only button passes because `{15}` looked like a text expression.
     * One recursive rule for every node kind, so fragments and conditional branches are covered.
     */
    function nodeRendersText(node) {
      if (ts.isJsxText(node)) return node.getText(sourceFile).trim().length > 0;
      if (ts.isJsxExpression(node))
        return node.expression ? nodeRendersText(node.expression) : false;
      // An icon component renders no text; its attributes are not children.
      if (ts.isJsxSelfClosingElement(node)) return false;
      if (ts.isJsxElement(node) || ts.isJsxFragment(node)) {
        if (isAriaHidden(node)) return false;
        return node.children.some(nodeRendersText);
      }
      if (ts.isConditionalExpression(node))
        return nodeRendersText(node.whenTrue) || nodeRendersText(node.whenFalse);
      if (ts.isParenthesizedExpression(node)) return nodeRendersText(node.expression);
      if (rendersNothing(node)) return false;
      // Any other expression yields a value the button renders as its label.
      return true;
    }

    function hasVisibleText(node) {
      return node.children.some(nodeRendersText);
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
