import { afterEach, describe, expect, it, vi } from "vitest";

import { chromeScreenshotCaptureSource } from "./source";

describe("Chrome screenshot capture source", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("stops screen sharing and rejects when video metadata never arrives", async () => {
    vi.useFakeTimers();
    const track = { stop: vi.fn() };
    const stream = { getTracks: () => [track] } as unknown as MediaStream;
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getDisplayMedia: vi.fn(async () => stream) },
    });
    const video = {
      readyState: 0,
      muted: false,
      srcObject: null,
      videoWidth: 0,
      videoHeight: 0,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      play: vi.fn(async () => undefined),
      pause: vi.fn(),
    } as unknown as HTMLVideoElement;
    const originalCreateElement = document.createElement.bind(document);
    const createElement = vi.spyOn(document, "createElement").mockImplementation((tagName) => {
      if (tagName === "video") return video;
      return originalCreateElement(tagName);
    });

    const capture = chromeScreenshotCaptureSource.capture("screen").then(
      () => undefined,
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(2_000);

    const error = await capture;
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ message: expect.stringContaining("等待屏幕画面超时") });
    expect(track.stop).toHaveBeenCalledOnce();
    expect(video.pause).toHaveBeenCalledOnce();
    expect(video.srcObject).toBeNull();
    expect(createElement).toHaveBeenCalledWith("video");
  });
});
