import { describe, expect, it, vi } from "vitest";

import { chromeArtifactSource, createMemoryArtifactSource, normalizeArtifactName } from "./source";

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

  it.each([
    ["", "未命名文件"],
    ["😀".repeat(200), "😀".repeat(127)],
  ])("normalizes attachment names across artifact sources (%j)", async (name, expected) => {
    expect(normalizeArtifactName(name)).toBe(expected);
    const sendMessage = vi.fn(async (request: { id: string; params: { name: string } }) => ({
      version: 1,
      id: request.id,
      ok: true,
      value: {
        id: "artifact_00000000-0000-4000-8000-000000000001",
        kind: "file",
        mimeType: "application/octet-stream",
        name: request.params.name,
        size: 0,
        sha256: "a".repeat(64),
        createdAt: 1,
      },
    }));
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    try {
      await chromeArtifactSource.create(new File([], name));
      const memoryArtifact = await createMemoryArtifactSource().create(new File([], name));
      expect(sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({ params: expect.objectContaining({ name: expected }) }),
      );
      expect(memoryArtifact.name).toBe(expected);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
