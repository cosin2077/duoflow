import type { PageTarget } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";

import { createScreenshotUiIsolation, SCREENSHOT_OWNED_UI_SELECTOR } from "./screenshot-ui";

const target: PageTarget = {
  tabId: 3,
  frameId: 0,
  documentId: "web-assist-document",
  chromeDocumentId: "chrome-document",
  url: "https://example.test/",
};

function adapter() {
  return {
    insertCSS: vi.fn(async () => undefined),
    ownedUiIsHidden: vi.fn(async () => true),
    removeCSS: vi.fn(async () => undefined),
    isCurrentDocument: vi.fn(async () => true),
  };
}

describe("screenshot UI isolation", () => {
  it("hides only this Chrome document during capture and restores the style afterward", async () => {
    const dependencies = adapter();
    const capture = vi.fn(async () => "captured");
    const withScreenshotUiHidden = createScreenshotUiIsolation(dependencies);

    await expect(
      withScreenshotUiHidden(target, new AbortController().signal, capture),
    ).resolves.toBe("captured");

    expect(dependencies.insertCSS).toHaveBeenCalledWith(
      target,
      expect.stringContaining(SCREENSHOT_OWNED_UI_SELECTOR),
    );
    expect(dependencies.ownedUiIsHidden).toHaveBeenCalledWith(target, SCREENSHOT_OWNED_UI_SELECTOR);
    expect(capture).toHaveBeenCalledOnce();
    expect(dependencies.removeCSS).toHaveBeenCalledOnce();
  });

  it("restores the UI after capture failure and preserves the original error", async () => {
    const dependencies = adapter();
    const failure = new Error("CDP capture failed");
    const capture = vi.fn(async () => {
      throw failure;
    });
    const withScreenshotUiHidden = createScreenshotUiIsolation(dependencies);

    await expect(
      withScreenshotUiHidden(target, new AbortController().signal, capture),
    ).rejects.toBe(failure);
    expect(dependencies.removeCSS).toHaveBeenCalledOnce();
  });

  it("restores the UI after cancellation while capture is in flight", async () => {
    const dependencies = adapter();
    const controller = new AbortController();
    let startCapture!: () => void;
    const captureStarted = new Promise<void>((resolve) => {
      startCapture = resolve;
    });
    let finishCapture!: () => void;
    const captureGate = new Promise<void>((resolve) => {
      finishCapture = resolve;
    });
    const capture = vi.fn(async () => {
      startCapture();
      await captureGate;
      return "late capture";
    });
    const withScreenshotUiHidden = createScreenshotUiIsolation(dependencies);

    try {
      const pending = withScreenshotUiHidden(target, controller.signal, capture);
      await captureStarted;
      controller.abort(new DOMException("Stopped by user", "AbortError"));
      finishCapture();

      await expect(pending).rejects.toMatchObject({ name: "AbortError" });
      expect(dependencies.removeCSS).toHaveBeenCalledOnce();
    } finally {
      finishCapture();
    }
  });

  it("serializes captures for the same tab so one cleanup cannot reveal UI to another capture", async () => {
    const dependencies = adapter();
    const events: string[] = [];
    let finishFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      finishFirst = resolve;
    });
    let captures = 0;
    const withScreenshotUiHidden = createScreenshotUiIsolation({
      ...dependencies,
      insertCSS: vi.fn(async () => {
        events.push("hide");
      }),
      removeCSS: vi.fn(async () => {
        events.push("restore");
      }),
    });
    const first = withScreenshotUiHidden(target, new AbortController().signal, async () => {
      captures += 1;
      events.push("first capture");
      await firstGate;
      return "first";
    });
    const second = withScreenshotUiHidden(target, new AbortController().signal, async () => {
      captures += 1;
      events.push("second capture");
      return "second";
    });

    await vi.waitFor(() => expect(events).toEqual(["hide", "first capture"]));
    expect(captures).toBe(1);
    finishFirst();

    await expect(Promise.all([first, second])).resolves.toEqual(["first", "second"]);
    expect(events).toEqual([
      "hide",
      "first capture",
      "restore",
      "hide",
      "second capture",
      "restore",
    ]);
  });

  it("fails closed when owned UI stays visible or the document changes", async () => {
    const visible = adapter();
    visible.ownedUiIsHidden.mockResolvedValue(false);
    const capture = vi.fn(async () => "must not capture");
    const withVisibleUi = createScreenshotUiIsolation(visible);
    await expect(
      withVisibleUi(target, new AbortController().signal, capture),
    ).rejects.toMatchObject({ code: "STALE_TARGET" });
    expect(capture).not.toHaveBeenCalled();
    expect(visible.removeCSS).toHaveBeenCalledOnce();

    const changedDocument = adapter();
    changedDocument.isCurrentDocument.mockResolvedValue(false);
    const withChangedDocument = createScreenshotUiIsolation(changedDocument);
    await expect(
      withChangedDocument(target, new AbortController().signal, async () => "stale"),
    ).rejects.toMatchObject({ code: "STALE_TARGET" });
    expect(changedDocument.removeCSS).toHaveBeenCalledOnce();
  });
});
