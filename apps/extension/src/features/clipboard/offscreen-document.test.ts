import { describe, expect, it, vi } from "vitest";
import { OFFSCREEN_LEASES_KEY, OffscreenDocumentCoordinator } from "./offscreen-document";

function fixture(initialLeases: string[] = []) {
  let documentOpen = false;
  const values: Record<string, unknown> = { [OFFSCREEN_LEASES_KEY]: initialLeases };
  const offscreen = {
    hasDocument: vi.fn(async () => documentOpen),
    createDocument: vi.fn(async () => {
      documentOpen = true;
    }),
    closeDocument: vi.fn(async () => {
      documentOpen = false;
    }),
  };
  const storage = {
    get: vi.fn(async (key: string) => ({ [key]: values[key] })),
    set: vi.fn(async (next: Record<string, unknown>) => {
      Object.assign(values, next);
    }),
  };
  return { coordinator: new OffscreenDocumentCoordinator(offscreen, storage), offscreen, storage };
}

describe("OffscreenDocumentCoordinator", () => {
  it("keeps downloads alive while temporary clipboard leases are released", async () => {
    const native = fixture();
    const downloadLease = await native.coordinator.acquirePersistent("download-1");
    const clipboardLease = await native.coordinator.acquire();

    await clipboardLease();
    expect(native.offscreen.closeDocument).not.toHaveBeenCalled();

    await downloadLease();
    expect(native.offscreen.closeDocument).not.toHaveBeenCalled();
    await native.coordinator.finishPersistent("download-1");
    expect(native.offscreen.closeDocument).toHaveBeenCalledTimes(1);
  });

  it("restores a persistent lease after service worker reconstruction", async () => {
    const native = fixture();
    const lease = await native.coordinator.acquirePersistent("download-1");
    await lease();

    const restored = fixture(["download-1"]);
    const clipboardLease = await restored.coordinator.acquire();
    await clipboardLease();

    expect(restored.offscreen.createDocument).toHaveBeenCalledWith({
      url: "offscreen.html",
      reasons: ["CLIPBOARD", "BLOBS", "AUDIO_PLAYBACK", "USER_MEDIA"],
      justification:
        "Write clipboard text, download binary exports, play notification chimes, and record tab video for Teach Agent outside the page context",
    });
    expect(restored.offscreen.closeDocument).not.toHaveBeenCalled();
  });

  it("clears persistent leases whose download records no longer exist", async () => {
    const native = fixture(["removed-download"]);

    await native.coordinator.reconcilePersistent(new Set());

    expect(native.storage.set).toHaveBeenCalledWith({ [OFFSCREEN_LEASES_KEY]: [] });
    expect(native.offscreen.closeDocument).not.toHaveBeenCalled();
  });
});
