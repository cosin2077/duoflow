#!/usr/bin/env node
/**
 * Guards the type scale documented in docs/design/ui-scale.md.
 *
 * The failure this prevents: a surface quietly shrinking its body text (or a label growing to body
 * size) so that two chat surfaces stop matching. Rules are deliberately few and mechanical; the
 * exact rendered sizes are pinned by e2e/surface-metrics.spec.ts.
 */
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const styles = join(root, "apps/extension/src/styles");

/** Every chat surface must render body text at this size. */
const BODY_FLOOR_PX = 14;

const failures = [];

function check(condition, message) {
  if (!condition) failures.push(message);
}

/**
 * Pulls every `--wa-font-*` declaration from the token block so the scale has one source of truth.
 */
async function readFontTokens() {
  const varsCss = await readFile(join(styles, "tokens-vars.css"), "utf8").catch(() => "");
  const css = `${varsCss}\n${await readFile(join(styles, "tokens.css"), "utf8")}`;
  const tokens = new Map();
  for (const match of css.matchAll(/--wa-font-(2xs|xs|sm|md|lg|title):\s*(\d+)px;/g)) {
    tokens.set(match[1], Number(match[2]));
  }
  return tokens;
}

const tokens = await readFontTokens();
for (const name of ["2xs", "xs", "sm", "md", "lg", "title"]) {
  check(tokens.has(name), `tokens.css is missing --wa-font-${name}`);
}
check(
  (tokens.get("md") ?? 0) >= BODY_FLOOR_PX,
  `--wa-font-md must stay at the ${BODY_FLOOR_PX}px body floor (found ${String(tokens.get("md"))})`,
);

/**
 * The side panel must not shrink the surface root below the body floor: that single rule was the
 * cause of the whole "the side panel looks a size smaller" report.
 */
const polish = await readFile(join(styles, "sidepanel-polish.css"), "utf8");
const rootFont = polish.match(/\.wa-root\.wa-extension-shell\s*\{[^}]*?font:\s*400\s+([^;]+);/s);
check(rootFont !== null, "sidepanel-polish.css no longer declares the shell root font");
if (rootFont) {
  const value = rootFont[1];
  check(
    !/\b(11|12|13)px\b/.test(value),
    `the side panel root font must not shrink below ${BODY_FLOOR_PX}px (found: ${value.trim()})`,
  );
}

/** Nothing that carries a sentence may be set to the 11px micro size. */
const surfaces = await Promise.all(
  ["tokens.css", "surfaces.css", "r11-chat.css"].map(async (file) => ({
    file,
    css: await readFile(join(styles, file), "utf8"),
  })),
);
for (const { file, css } of surfaces) {
  // Only flag literal 11px on message/composer body selectors; badges and timestamps are allowed.
  const offenders = [
    ...css.matchAll(
      /\.wa-(?:message-content|message-bubble|composer-card)\b[^{]*\{[^}]*font-size:\s*11px/gs,
    ),
  ];
  check(offenders.length === 0, `${file} sets 11px on message body text`);
}

if (failures.length > 0) {
  console.error("❌ Type scale check failed:");
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exitCode = 1;
} else {
  console.log(
    `✓ Type scale check passed (body floor ${BODY_FLOOR_PX}px, ${tokens.size} font tokens).`,
  );
}
