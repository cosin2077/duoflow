import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const extension = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (path: string) => readFileSync(resolve(extension, path), "utf8");

describe("shared extension surface styles", () => {
  it("loads the shared token and component stylesheet from each shadow-root entry", () => {
    const entries: Array<[string, string]> = [
      ["entrypoints/sidepanel/main.tsx", "../../src/styles/shared.css?inline"],
      ["entrypoints/options/main.tsx", "../../src/styles/shared.css?inline"],
      ["src/app/PageOverlayApp.tsx", "../styles/shared.css?inline"],
    ];
    for (const [entry, importPath] of entries) {
      expect(read(entry), entry).toContain(`"${importPath}"`);
    }

    const shared = read("src/styles/shared.css");
    expect(shared).toContain('@import "./surfaces.css";');
    expect(shared).toContain('@import "./r11-chat.css";');
    expect(read("src/styles/surfaces.css")).toContain('@import "./tokens.css";');
    for (const entry of ["entrypoints/sidepanel/main.tsx", "entrypoints/options/main.tsx"]) {
      expect(read(entry), entry).toContain('"../../src/styles/shared.css"');
    }
  });
});
