import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Script } from "node:vm";
import { Resvg } from "@resvg/resvg-js";

const root = fileURLToPath(new URL("../", import.meta.url));
const check = process.argv.includes("--check");
assert(
  process.argv.slice(2).every((arg) => arg === "--check"),
  "Usage: node scripts/sync-branding.mjs [--check]",
);

// The actual, user-approved mark lives in the idle FAB. A copied PNG is not a
// source of truth: the previous robot copies were byte-identical but wrong.
const source = "apps/extension/src/features/notifications/PageAgentFab.tsx";
const component = await readFile(resolve(root, source), "utf8");
const idle = component.match(/<svg className="af-tile"[\s\S]*?<circle className="af-core"[^>]*\/>/);
assert(idle, "Cannot locate the FAB idle mark; inspect its implementation before exporting.");
let markup = `${idle[0]}</svg>`
  .replace(/\s+className="[^"]*"/g, "")
  .replace(/\s+aria-hidden="true"/g, "")
  .replace("<svg ", '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" ')
  .replace("id={gradient}", 'id="wa-logo-gradient"')
  // biome-ignore lint/suspicious/noTemplateCurlyInString: This matches literal JSX source.
  .replace("fill={`url(#${gradient})`}", 'fill="url(#wa-logo-gradient)"')
  .replace('x1="0" y1="0" x2="1" y2="1"', 'x1="0%" y1="0%" x2="100%" y2="100%"')
  .replace('offset="0"', 'offset="0%"')
  .replace('offset="1"', 'offset="100%"');
for (const [react, xml] of [
  ["stopColor", "stop-color"],
  ["strokeWidth", "stroke-width"],
  ["strokeLinecap", "stroke-linecap"],
  ["strokeLinejoin", "stroke-linejoin"],
])
  markup = markup.replaceAll(react, xml);
assert(!/[{}`]/.test(markup), "The idle mark contains an unhandled JSX expression.");
assert(
  (markup.match(/<path\b/g) ?? []).length === 4,
  "The mark must contain four viewfinder corners.",
);
assert(
  markup.includes('cx="32" cy="32" r="6" fill="#FDE047"'),
  "The approved mark needs its yellow centre.",
);
const svg = Buffer.from(
  `<!-- Generated from ${source}: idle SVG. -->\n${markup.replace(/\s+/g, " ")}\n`,
);
const exportedSvg = "assets/branding/web-assist-logo.svg";

function readPixel(png, x, y) {
  const index = (y * png.width + x) * 4;
  return [...png.data.subarray(index, index + 4)];
}
function verifyMark(png, size) {
  assert(png.width === size && png.height === size, `Expected a ${size}px logo`);
  const [r, g, b, a] = readPixel(png, Math.floor(size / 2), Math.floor(size / 2));
  assert(
    r >= 230 && g >= 180 && b <= 120 && a >= 220,
    "Logo is not the approved viewfinder: yellow centre missing",
  );
  if (size === 128) {
    const [blueR, blueG, blueB, blueA] = readPixel(png, 20, 64);
    assert(
      blueB > 180 && blueB > blueR + 100 && blueG > 50 && blueA === 255,
      "The viewfinder background must be blue",
    );
    for (const [x, y] of [
      [34, 34],
      [94, 34],
      [94, 94],
      [34, 94],
    ]) {
      const corner = readPixel(png, x, y);
      assert(
        corner.every((value) => value >= 235),
        "A white viewfinder corner is missing",
      );
    }
    assert(readPixel(png, 0, 0)[3] === 0, "The mark's outer corners must be transparent");
  }
}

const images = new Map();
if (!check) {
  await mkdir(dirname(resolve(root, exportedSvg)), { recursive: true });
  await writeFile(resolve(root, exportedSvg), svg);
}
// Both modes render the current component: check must catch a stale but mutually
// consistent set of PNG copies after the actual SVG changes.
for (const size of [16, 32, 48, 128]) {
  const rendered = new Resvg(svg, {
    fitTo: { mode: "width", value: size },
    font: { loadSystemFonts: false },
  }).render();
  verifyMark({ width: rendered.width, height: rendered.height, data: rendered.pixels }, size);
  images.set(size, rendered.asPng());
}
const image = images.get(128);
// Keep the archived implementation usable without retaining its retired mark.
const archivedFile = "archived/tampermonkey.web-assist.js";
const archived = await readFile(resolve(root, archivedFile), "utf8");
assert((archived.match(/^\/\/ @icon\s+/gm) ?? []).length === 1);
assert((archived.match(/logo\.innerHTML\s*=/g) ?? []).length === 1);
const archivedSvg = markup
  .replace('width="128" height="128"', 'width="16" height="16"')
  .replace(/\s+/g, " ");
const archivedSource = archived
  .replace(
    /^\/\/ @icon\s+[^\r\n]+/m,
    `// @icon         data:image/png;base64,${image.toString("base64")}`,
  )
  .replace(/logo\.innerHTML\s*=\s*\n\s*'[^']+';/, `logo.innerHTML =\n      '${archivedSvg}';`)
  .replace(
    /const FALLBACK_TAB_FAVICON = [\s\S]*?;\n/,
    `const FALLBACK_TAB_FAVICON = "data:image/png;base64,${image.toString("base64")}";\n`,
  )
  .replace("左上角 logo（渐变对话气泡，同 @icon 图形", "左上角 logo（取景框，同 @icon 图形");
assert(
  archivedSource.includes(archivedSvg),
  "The archived header must use the exported viewfinder",
);
new Script(archivedSource, { filename: archivedFile });
const socialSource = await readFile(resolve(root, "apps/website/public/og-image.svg"), "utf8");
assert(
  socialSource.includes('href="web-assist-logo.png"'),
  "The social artwork must reference the exported mark",
);
// Embed the generated mark before rendering. Bare relative image references
// are not loaded by resvg, so an unresolved image must never become our output.
// Check also re-renders the artwork: comparing expected bytes below catches an
// old robot in the exported social image as well as drift in the main icons.
const socialPixels = new Resvg(
  socialSource.replace(
    'href="web-assist-logo.png"',
    `href="data:image/png;base64,${image.toString("base64")}"`,
  ),
).render();
const socialImage = socialPixels.asPng();
const social = {
  width: socialPixels.width,
  height: socialPixels.height,
  data: socialPixels.pixels,
};
const [socialR, socialG, socialB, socialA] = readPixel(social, 68, 52);
assert(
  socialR >= 230 && socialG >= 180 && socialB <= 120 && socialA === 255,
  "The social image still has the wrong mark instead of its yellow centre",
);
const targets = [
  [exportedSvg, svg],
  [archivedFile, Buffer.from(archivedSource)],
  ["apps/extension/public/icons/web-assist-logo.png", image],
  ["apps/extension/src/features/notifications/brand-mark.svg", svg],
  ...[16, 32, 48, 128].map((size) => [
    `apps/extension/public/icons/icon-${size}.png`,
    images.get(size),
  ]),
  ["apps/server/assets/web-assist-icon.png", image],
  ["apps/website/public/web-assist-logo.png", image],
  ["apps/website/public/web-assist-logo.svg", svg],
  ["apps/website/public/favicon.svg", svg],
  ["apps/website/public/og-image.png", socialImage],
  ["media/promo-video/public/web-assist-logo.png", image],
  ["media/promo-video/public/logo.svg", svg],
  ["media/promo-video/public/web-assist-logo.svg", svg],
];
const mismatches = [];
for (const [name, expected] of targets) {
  const target = resolve(root, name);
  let actual;
  try {
    actual = await readFile(target);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (actual?.equals(expected)) continue;
  if (check) mismatches.push(name);
  else {
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, expected);
    console.log(`Synced ${name}`);
  }
}
assert(
  !mismatches.length,
  `Branding differs from the FAB idle mark:\n${mismatches.join("\n")}\nRun pnpm branding:sync.`,
);
console.log(
  `Viewfinder branding ${check ? "verified" : "synced"}: ${createHash("sha256").update(image).digest("hex")}`,
);
