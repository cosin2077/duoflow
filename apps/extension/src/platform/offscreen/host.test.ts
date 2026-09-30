import { describe, expect, it, vi } from "vitest";
import { OffscreenHost } from "./host";

function fixture(initiallyExists = false) {
  let exists = initiallyExists;
  const offscreen = {
    hasDocument: vi.fn(async () => exists),
    createDocument: vi.fn(async () => {
      exists = true;
    }),
    closeDocument: vi.fn(async () => {
      exists = false;
    }),
  };
  return offscreen;
}

describe("OffscreenHost", () => {
  it("creates one document for simultaneous purposes and closes it after the final lease", async () => {
    const offscreen = fixture();
    const host = new OffscreenHost(offscreen);
    const [clipboard, recording] = await Promise.all([
      host.acquire("clipboard"),
      host.acquire("recording"),
    ]);
    expect(offscreen.createDocument).toHaveBeenCalledOnce();
    expect(offscreen.createDocument).toHaveBeenCalledWith({
      url: "offscreen.html",
      reasons: ["CLIPBOARD", "USER_MEDIA"],
      justification: expect.any(String),
    });
    await clipboard.release();
    expect(offscreen.closeDocument).not.toHaveBeenCalled();
    await recording.release();
    await recording.release();
    expect(offscreen.closeDocument).toHaveBeenCalledOnce();
  });

  it("retains a document when a persisted recording survives a worker restart", async () => {
    const offscreen = fixture();
    const host = new OffscreenHost(offscreen, async () => true);
    const lease = await host.acquire("clipboard");
    await lease.release();
    expect(offscreen.closeDocument).not.toHaveBeenCalled();
  });

  it("does not close a document inherited from a prior worker", async () => {
    const offscreen = fixture(true);
    const host = new OffscreenHost(offscreen);
    const lease = await host.acquire("clipboard");
    await lease.release();
    expect(offscreen.createDocument).not.toHaveBeenCalled();
    expect(offscreen.closeDocument).not.toHaveBeenCalled();
  });

  it("keeps the document when recording retention cannot be checked", async () => {
    const offscreen = fixture();
    const host = new OffscreenHost(offscreen, async () => {
      throw new Error("storage unavailable");
    });
    const lease = await host.acquire("clipboard");
    await expect(lease.release()).resolves.toBeUndefined();
    expect(offscreen.closeDocument).not.toHaveBeenCalled();
  });

  it("does not grant a lease when document creation fails", async () => {
    const offscreen = fixture();
    offscreen.createDocument.mockRejectedValueOnce(new Error("create failed"));
    const host = new OffscreenHost(offscreen);
    await expect(host.acquire("recording")).rejects.toThrow("create failed");
    const lease = await host.acquire("clipboard");
    await lease.release();
    expect(offscreen.createDocument).toHaveBeenCalledTimes(2);
    expect(offscreen.closeDocument).toHaveBeenCalledOnce();
  });
});
