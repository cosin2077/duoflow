import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
const root = path.resolve(import.meta.dirname, "..");
const repo = path.resolve(root, "../..");
const { productDemo } = await import(
  pathToFileURL(path.join(repo, "apps/website/src/product-demo.ts"))
);
const css = await fs.readFile(
  path.join(repo, "apps/website/src/styles.css"),
  "utf8",
);
await fs.writeFile(
  path.join(root, "src/capture-website.css"),
  css.replace(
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
    },
    null,
    2,
  ),
);
console.log("Saved repository website demo source snapshot.");
