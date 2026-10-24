import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const check = process.argv.includes("--check");
if (process.argv.slice(2).some((arg) => arg !== "--check")) {
  throw new Error("Usage: node scripts/sync-branding.mjs [--check]");
}
const source = "apps/extension/public/icons/web-assist-logo.png";
const image = await readFile(resolve(root, source));
if (
  !image.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
  image.readUInt32BE(16) !== 128 ||
  image.readUInt32BE(20) !== 128
) {
  throw new Error("The canonical Web Assist logo must be a 128×128 PNG.");
}
const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
  <title>Web Assist</title>
  <image width="128" height="128" href="data:image/png;base64,${image.toString("base64")}"/>
</svg>
`);
const targets = [
  ["apps/extension/public/icons/icon-128.png", image],
  ["apps/server/assets/web-assist-icon.png", image],
  ["apps/website/public/web-assist-logo.png", image],
  ["apps/website/public/favicon.svg", svg],
  ["media/promo-video/public/web-assist-logo.png", image],
  ["media/promo-video/public/logo.svg", svg],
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
if (mismatches.length) {
  throw new Error(
    `Branding assets differ from ${source}:\n${mismatches.join("\n")}\nRun pnpm branding:sync.`,
  );
}
console.log(
  `Branding ${check ? "verified" : "synced"}: ${createHash("sha256").update(image).digest("hex")}`,
);
