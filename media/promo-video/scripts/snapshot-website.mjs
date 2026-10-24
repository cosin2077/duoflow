import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
const root = path.resolve(import.meta.dirname, "..");
const repo = path.resolve(root, "../..");
const sourceRepo = path.resolve(process.env.WEB_ASSIST_SOURCE_ROOT || repo);
const { productDemo } = await import(
  pathToFileURL(path.join(sourceRepo, "apps/website/src/product-demo.ts"))
);
const baseCss = await fs.readFile(
  path.join(sourceRepo, "apps/website/src/styles.css"),
  "utf8",
);
const demoCss = await fs.readFile(
  path.join(sourceRepo, "apps/website/src/demo.css"),
  "utf8",
);
if (!baseCss.includes('@import "./demo.css";')) {
  throw new Error(
    "Website CSS import changed; inspect the demo stylesheet before capturing.",
  );
}
const css = baseCss.replace('@import "./demo.css";', demoCss);
const brandSvg = await fs.readFile(
  path.join(sourceRepo, "assets/branding/web-assist-logo.svg"),
);
const brandPng = await fs.readFile(
  path.join(sourceRepo, "apps/website/public/web-assist-logo.png"),
);
await fs.writeFile(path.join(root, "public/web-assist-logo.png"), brandPng);
await fs.writeFile(path.join(root, "public/web-assist-logo.svg"), brandSvg);
await fs.writeFile(path.join(root, "public/logo.svg"), brandSvg);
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
      brandSource: "assets/branding/web-assist-logo.svg",
      brandDefinition: "PageAgentFab.tsx idle viewfinder with yellow center",
      brandSvgSha256: createHash("sha256").update(brandSvg).digest("hex"),
      brandPngSource: "apps/website/public/web-assist-logo.png",
      brandSha256: createHash("sha256").update(brandPng).digest("hex"),
    },
    null,
    2,
  ),
);
console.log("Saved repository website demo source snapshot.");
