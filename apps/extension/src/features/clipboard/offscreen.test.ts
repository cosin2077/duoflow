import { describe, expect, it, vi } from "vitest";
import { OffscreenClipboardService } from "./offscreen";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function dependencies() {
  const release = vi.fn(async () => undefined);
  return {
    release,
    coordinator: { acquire: vi.fn(async () => release) },
    permissions: { contains: vi.fn(async () => true) },
    runtime: {
      sendMessage: vi.fn(async (): Promise<unknown> => ({ ok: true as const })),
    },
  };
}

describe("OffscreenClipboardService", () => {
  it("uses a shared offscreen lease to write clipboard text", async () => {
    const native = dependencies();
    const service = new OffscreenClipboardService(native);

    await service.writeText("完整文本");

    expect(native.permissions.contains).toHaveBeenCalledWith({ permissions: ["clipboardWrite"] });
    expect(native.coordinator.acquire).toHaveBeenCalledTimes(1);
    expect(native.runtime.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "web-assist.offscreen.clipboard.write",
        requestId: expect.any(String),
        text: "完整文本",
      }),
    );
    expect(native.release).toHaveBeenCalledTimes(1);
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
    expect(native.coordinator.acquire).toHaveBeenCalledTimes(1);

    first.resolve({ ok: true });
    await firstWrite;
    await secondWrite;

    expect(native.runtime.sendMessage).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ text: "second" }),
    );
    expect(native.coordinator.acquire).toHaveBeenCalledTimes(2);
  });

  it("fails closed when clipboard permission was revoked", async () => {
    const native = dependencies();
    vi.mocked(native.permissions.contains).mockResolvedValue(false);
    const service = new OffscreenClipboardService(native);

    await expect(service.writeText("secret")).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
    });
    expect(native.coordinator.acquire).not.toHaveBeenCalled();
    expect(native.runtime.sendMessage).not.toHaveBeenCalled();
  });

  it("releases the shared lease when the run aborts and ignores the late reply", async () => {
    const native = dependencies();
    const response = deferred<{ ok: true }>();
    vi.mocked(native.runtime.sendMessage).mockImplementation(() => response.promise);
    const service = new OffscreenClipboardService(native);
    const controller = new AbortController();

    const writing = service.writeText("secret", controller.signal);
    await vi.waitFor(() => expect(native.runtime.sendMessage).toHaveBeenCalledTimes(1));
    controller.abort(new DOMException("Run stopped", "AbortError"));

    await expect(writing).rejects.toMatchObject({ name: "AbortError" });
    expect(native.coordinator.acquire).toHaveBeenCalledTimes(1);
    expect(native.release).toHaveBeenCalledTimes(1);
    response.resolve({ ok: true });
  });

  it("surfaces an offscreen write failure and releases its lease", async () => {
    const native = dependencies();
    vi.mocked(native.runtime.sendMessage).mockResolvedValue({
      ok: false,
      error: "Clipboard unavailable",
    });
    const service = new OffscreenClipboardService(native);

    await expect(service.writeText("text")).rejects.toThrow("Clipboard unavailable");
    expect(native.coordinator.acquire).toHaveBeenCalledTimes(1);
    expect(native.release).toHaveBeenCalledTimes(1);
  });
});
