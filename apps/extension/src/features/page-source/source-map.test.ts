import { describe, expect, it } from "vitest";

import {
  embeddedSourceMapSources,
  originalSourceLocation,
  resolveOriginalSourceLocation,
  sourceMapReferences,
} from "./source-map";

describe("embeddedSourceMapSources", () => {
  it("restores bounded sourcesContent using sourceRoot and the map URL", () => {
    const sources = embeddedSourceMapSources(
      JSON.stringify({
        version: 3,
        sourceRoot: "../src",
        sources: ["app.ts", "theme.css", "missing.ts"],
        sourcesContent: ["export const answer = 42;", ".app { color: red; }", null],
        names: [],
        mappings: "AAAA",
      }),
      "https://example.test/assets/app.js.map",
    );

    expect(sources).toEqual([
      { url: "https://example.test/src/app.ts", text: "export const answer = 42;" },
      { url: "https://example.test/src/theme.css", text: ".app { color: red; }" },
    ]);
  });

  it("reads embedded sources from inline indexed maps and rejects malformed input", () => {
    const sources = embeddedSourceMapSources(
      JSON.stringify({
        version: 3,
        sections: [
          {
            offset: { line: 0, column: 0 },
            map: {
              version: 3,
              sources: ["webpack:///src/main.ts"],
              sourcesContent: ["main();"],
              names: [],
              mappings: "AAAA",
            },
          },
        ],
      }),
      "https://example.test/bundle.js.map",
    );

    expect(sources).toEqual([{ url: "webpack:///src/main.ts", text: "main();" }]);
    expect(embeddedSourceMapSources("not json", "https://example.test/app.js.map")).toEqual([]);
  });

  it("caps extracted files and does not follow remote indexed-map sections", () => {
    const sources = embeddedSourceMapSources(
      JSON.stringify({
        version: 3,
        sources: Array.from({ length: 250 }, (_, index) => `${index}.js`),
        sourcesContent: Array.from({ length: 250 }, () => "code"),
      }),
      "https://example.test/app.js.map",
    );
    const remoteSections = embeddedSourceMapSources(
      JSON.stringify({
        version: 3,
        sections: [{ offset: { line: 0, column: 0 }, url: "https://other.test/part.map" }],
      }),
      "https://example.test/app.js.map",
    );

    expect(sources).toHaveLength(200);
    expect(remoteSections).toEqual([]);
  });

  it("resolves absent source contents and external indexed sections against the map URL", () => {
    expect(
      sourceMapReferences(
        JSON.stringify({
          version: 3,
          sourceRoot: "../src",
          sources: ["main.ts", "embedded.ts"],
          sourcesContent: [null, "already embedded"],
          names: [],
          mappings: "AAAA",
        }),
        "https://example.test/assets/app.js.map",
      ),
    ).toEqual([{ url: "https://example.test/src/main.ts", kind: "source" }]);

    expect(
      sourceMapReferences(
        JSON.stringify({
          version: 3,
          sections: [
            { offset: { line: 0, column: 0 }, url: "chunks/part.map" },
            {
              offset: { line: 10, column: 0 },
              map: {
                version: 3,
                sources: ["webpack:///src/virtual.ts"],
                sourcesContent: [null],
                names: [],
                mappings: "AAAA",
              },
            },
          ],
        }),
        "https://example.test/assets/app.js.map",
      ),
    ).toEqual([{ url: "https://example.test/assets/chunks/part.map", kind: "map" }]);
  });

  it("maps generated line and column offsets into original sources", async () => {
    const flatMap = JSON.stringify({
      version: 3,
      sourceRoot: "../src",
      sources: ["main.ts"],
      names: [],
      mappings: "AAAA",
    });
    expect(originalSourceLocation(flatMap, "https://example.test/app.js.map", 1, 1)).toEqual({
      url: "https://example.test/src/main.ts",
      line: 1,
      column: 1,
    });

    const indexedMap = JSON.stringify({
      version: 3,
      sections: [{ offset: { line: 2, column: 3 }, url: "chunks/part.map" }],
    });
    await expect(
      resolveOriginalSourceLocation(
        indexedMap,
        "https://example.test/app.js.map",
        3,
        4,
        async (url) =>
          url === "https://example.test/chunks/part.map"
            ? JSON.stringify({
                version: 3,
                sources: ["part.ts"],
                names: [],
                mappings: "AAAA",
              })
            : undefined,
      ),
    ).resolves.toEqual({
      url: "https://example.test/chunks/part.ts",
      line: 1,
      column: 1,
    });
  });
});
