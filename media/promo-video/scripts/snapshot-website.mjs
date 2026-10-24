import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
const root = path.resolve(import.meta.dirname, "..");
const repo = path.resolve(root, "../..");
const { productDemo } = await import(
  pathToFileURL(path.join(repo, "apps/website/src/product-demo.ts"))
);
const baseCss = await fs.readFile(
  path.join(repo, "apps/website/src/styles.css"),
  "utf8",
);
const demoCss = await fs.readFile(
  path.join(repo, "apps/website/src/demo.css"),
  "utf8",
);
if (!baseCss.includes('@import "./demo.css";')) {
  throw new Error(
    "Website CSS import changed; inspect the demo stylesheet before capturing.",
  );
}
const css = baseCss.replace('@import "./demo.css";', demoCss);
const brand = await fs.readFile(
  path.join(repo, "apps/extension/public/icons/web-assist-logo.png"),
);
await fs.writeFile(path.join(root, "public/web-assist-logo.png"), brand);
await fs.writeFile(
  path.join(root, "public/logo.svg"),
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">\n  <title>Web Assist</title>\n  <image width="128" height="128" href="data:image/png;base64,${brand.toString("base64")}"/>\n</svg>\n`,
);
await fs.writeFile(
  path.join(root, "src/capture-website.css"),
  css.replaceAll(
    "/fonts/inter-variable.woff2",
    "../public/fonts/inter-variable.woff2",
  ),
);
await fs.writeFile(
  path.join(root, "src/website-demo.json"),
  JSON.stringify(
    {
      html: productDemo("zh"),
      source: "apps/website/src/product-demo.ts",
      kind: "Preset illustrative product demo; no model request",
      styles: ["apps/website/src/styles.css", "apps/website/src/demo.css"],
      brandSource: "apps/extension/public/icons/web-assist-logo.png",
      brandSha256: createHash("sha256").update(brand).digest("hex"),
    },
    null,
    2,
  ),
);
console.log("Saved repository website demo source snapshot.");
