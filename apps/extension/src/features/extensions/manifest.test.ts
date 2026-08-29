import { describe, expect, it } from "vitest";

import { pageToolDefinition, pageToolManifestDigest, parsePageToolManifest } from "./manifest";

const manifest = {
  dom: "read" as const,
  connectOrigins: ["https://api.example.test"],
  storage: "none" as const,
  surfaces: ["agent" as const, "page-ui" as const],
  timeoutMs: 15_000,
};

describe("page extension manifests", () => {
  it("rejects undeclared or unsafe browser capabilities", () => {
    expect(() => parsePageToolManifest({ ...manifest, dom: "execute" })).toThrow();
    expect(() =>
      parsePageToolManifest({ ...manifest, connectOrigins: ["javascript:alert(1)"] }),
    ).toThrow();
    expect(() => parsePageToolManifest({ ...manifest, surfaces: ["settings"] })).toThrow();
  });

  it("hashes normalized capability data and changes when authority changes", async () => {
    await expect(
      pageToolManifestDigest({
        timeoutMs: 15_000,
        storage: "none",
        surfaces: ["agent", "page-ui"],
        connectOrigins: ["https://api.example.test"],
        dom: "read",
      }),
    ).resolves.toBe(await pageToolManifestDigest(manifest));
    await expect(pageToolManifestDigest({ ...manifest, dom: "write" })).resolves.not.toBe(
      await pageToolManifestDigest(manifest),
    );
  });

  it("derives a conservative critical page tool definition", () => {
    expect(
      pageToolDefinition({
        name: "inspect_fixture",
        description: "Inspect the fixture",
        parameters: { type: "object", properties: {} },
        manifest,
      }),
    ).toMatchObject({
      name: "inspect_fixture",
      capability: {
        scope: "page",
        effect: "external-write",
        risk: "critical",
        executor: "page",
        replay: "never",
      },
      runtime: { outputTrust: "page", timeoutMs: 15_000, surfaces: ["agent", "page-ui"] },
    });
  });
});
