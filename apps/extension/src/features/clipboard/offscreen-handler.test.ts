import { describe, expect, it, vi } from "vitest";
import {
  createOffscreenDownloadHandler,
  handleOffscreenClipboardMessage,
} from "./offscreen-handler";

describe("offscreen clipboard handler", () => {
  it("writes only valid addressed text messages", async () => {
    const clipboard = { writeText: vi.fn(async () => undefined) };

    await expect(
      handleOffscreenClipboardMessage(
        {
          type: "web-assist.offscreen.clipboard.write",
          requestId: "request-1",
          text: "complete text",
        },
        clipboard,
      ),
    ).resolves.toEqual({ ok: true });
    await expect(
      handleOffscreenClipboardMessage({ type: "other" }, clipboard),
    ).resolves.toBeUndefined();
    expect(clipboard.writeText).toHaveBeenCalledOnce();
    expect(clipboard.writeText).toHaveBeenCalledWith("complete text");
  });

  it("returns a serializable failure without leaking a stack", async () => {
    const clipboard = {
      writeText: vi.fn(async () => {
        throw new Error("Clipboard unavailable");
      }),
    };

    await expect(
      handleOffscreenClipboardMessage(
        {
          type: "web-assist.offscreen.clipboard.write",
          requestId: "request-2",
          text: "content",
        },
        clipboard,
      ),
    ).resolves.toEqual({ ok: false, error: "Clipboard unavailable" });
  });
});

describe("offscreen download handler", () => {
  it("creates and revokes an object URL from the persisted Blob", async () => {
    const blob = new Blob(["archive"], { type: "text/plain" });
    const database = {
      pendingDownloads: {
        get: vi.fn(async () => ({ id: "download-1", filename: "archive.zip", blob, createdAt: 1 })),
        update: vi.fn(async () => 1),
      },
    };
    const url = {
      createObjectURL: vi.fn((_blob: Blob) => "blob:extension/export"),
      revokeObjectURL: vi.fn(),
    };
    const handle = createOffscreenDownloadHandler(database, url);

    await expect(
      handle({
        type: "web-assist.offscreen.download.prepare",
        requestId: "prepare-1",
        downloadId: "download-1",
      }),
    ).resolves.toEqual({ ok: true, url: "blob:extension/export" });
    const namedFile = vi.mocked(url.createObjectURL).mock.calls[0]?.[0];
    expect(namedFile).toBeInstanceOf(File);
    expect((namedFile as File).name).toBe("archive.zip");
    expect((namedFile as File).type).toBe("text/plain");
    expect(database.pendingDownloads.update).toHaveBeenCalledWith("download-1", {
      objectUrl: "blob:extension/export",
    });

    await expect(
      handle({
        type: "web-assist.offscreen.download.revoke",
        requestId: "revoke-1",
        downloadId: "download-1",
      }),
    ).resolves.toEqual({ ok: true });
    expect(url.revokeObjectURL).toHaveBeenCalledWith("blob:extension/export");
  });

  it("rejects an unpersisted download ID", async () => {
    const handle = createOffscreenDownloadHandler(
      { pendingDownloads: { get: vi.fn(async () => undefined), update: vi.fn(async () => 0) } },
      { createObjectURL: vi.fn(), revokeObjectURL: vi.fn() },
    );

    await expect(
      handle({
        type: "web-assist.offscreen.download.prepare",
        requestId: "prepare-1",
        downloadId: "missing",
      }),
    ).resolves.toEqual({ ok: false, error: "Pending download was not found" });
  });
});
