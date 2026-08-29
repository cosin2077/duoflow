import { describe, expect, it } from "vitest";

import { createMemoryArtifactSource } from "./source";

describe("createMemoryArtifactSource", () => {
  it("persists File objects that only expose the Blob FileReader contract", async () => {
    const source = createMemoryArtifactSource(() => 1_000);

    const artifact = await source.create(new File(["hello"], "hello.txt", { type: "text/plain" }));

    expect(artifact).toMatchObject({
      name: "hello.txt",
      mimeType: "text/plain",
      size: 5,
      sha256: "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
    });
    await expect(source.get(artifact.id)).resolves.toMatchObject({ id: artifact.id });
  });
});
