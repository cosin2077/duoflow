import { describe, expect, it, vi } from "vitest";
import { OffscreenHost } from "../../platform/offscreen/host";
import { OffscreenClipboardService } from "./offscreen";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function dependencies() {
  let exists = false;
  const offscreen = {
    hasDocument: vi.fn(async () => exists),
    createDocument: vi.fn(async () => {
      exists = true;
    }),
    closeDocument: vi.fn(async () => {
      exists = false;
    }),
  };
  return {
    offscreen,
    offscreenHost: new OffscreenHost(offscreen),
    permissions: { contains: vi.fn(async () => true) },
    runtime: {
      getURL: (path: string) => `chrome-extension://test/${path}`,
      sendMessage: vi.fn(async (): Promise<unknown> => ({ ok: true as const })),
    },
  };
}

describe("OffscreenClipboardService", () => {
  it("creates a clipboard offscreen document, writes, and always closes it", async () => {
    const native = dependencies();
    const service = new OffscreenClipboardService(native);

    await service.writeText("完整文本");

    expect(native.permissions.contains).toHaveBeenCalledWith({ permissions: ["clipboardWrite"] });
    expect(native.offscreen.createDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "offscreen.html",
        reasons: ["CLIPBOARD", "USER_MEDIA"],
      }),
    );
    expect(native.runtime.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "web-assist.offscreen.clipboard.write",
        requestId: expect.any(String),
        text: "完整文本",
      }),
    );
    expect(native.offscreen.closeDocument).toHaveBeenCalledTimes(1);
  });

  it("serializes concurrent writes so one offscreen document owns each transaction", async () => {
    const native = dependencies();
    const first = deferred<{ ok: true }>();
    vi.mocked(native.runtime.sendMessage)
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValueOnce({ ok: true });
    const service = new OffscreenClipboardService(native);

    const firstWrite = service.writeText("first");
    const secondWrite = service.writeText("second");
    await vi.waitFor(() => expect(native.runtime.sendMessage).toHaveBeenCalledTimes(1));
    expect(native.offscreen.createDocument).toHaveBeenCalledTimes(1);

    first.resolve({ ok: true });
    await firstWrite;
    await secondWrite;

    expect(native.runtime.sendMessage).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ text: "second" }),
    );
    expect(native.offscreen.createDocument).toHaveBeenCalledTimes(2);
    expect(native.offscreen.closeDocument).toHaveBeenCalledTimes(2);
  });

  it("fails closed when clipboard permission was revoked", async () => {
    const native = dependencies();
    vi.mocked(native.permissions.contains).mockResolvedValue(false);
    const service = new OffscreenClipboardService(native);

    await expect(service.writeText("secret")).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
    });
    expect(native.offscreen.createDocument).not.toHaveBeenCalled();
    expect(native.runtime.sendMessage).not.toHaveBeenCalled();
  });

  it("closes the offscreen document when the run aborts and ignores the late reply", async () => {
    const native = dependencies();
    const response = deferred<{ ok: true }>();
    vi.mocked(native.runtime.sendMessage).mockImplementation(() => response.promise);
    const service = new OffscreenClipboardService(native);
    const controller = new AbortController();

    const writing = service.writeText("secret", controller.signal);
    await vi.waitFor(() => expect(native.runtime.sendMessage).toHaveBeenCalledTimes(1));
    controller.abort(new DOMException("Run stopped", "AbortError"));

    await expect(writing).rejects.toMatchObject({ name: "AbortError" });
    expect(native.offscreen.closeDocument).toHaveBeenCalledTimes(1);
    response.resolve({ ok: true });
  });

  it("surfaces an offscreen write failure and still closes the document", async () => {
    const native = dependencies();
    vi.mocked(native.runtime.sendMessage).mockResolvedValue({
      ok: false,
      error: "Clipboard unavailable",
    });
    const service = new OffscreenClipboardService(native);

    await expect(service.writeText("text")).rejects.toThrow("Clipboard unavailable");
    expect(native.offscreen.closeDocument).toHaveBeenCalledTimes(1);
  });
});
