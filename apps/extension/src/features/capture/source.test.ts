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

  it("captures one screen frame and stops the sharing track after success", async () => {
    const track = { stop: vi.fn() };
    const stream = { getTracks: () => [track] } as unknown as MediaStream;
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getDisplayMedia: vi.fn(async () => stream) },
    });
    const video = {
      readyState: 1,
      muted: false,
      srcObject: null,
      videoWidth: 1280,
      videoHeight: 720,
      play: vi.fn(async () => undefined),
      pause: vi.fn(),
    } as unknown as HTMLVideoElement;
    const context = { drawImage: vi.fn() };
    const canvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => context),
      toDataURL: vi.fn(() => "data:image/png;base64,captured"),
    } as unknown as HTMLCanvasElement;
    const originalCreateElement = document.createElement.bind(document);
    const createElement = vi.spyOn(document, "createElement").mockImplementation((tagName) => {
      if (tagName === "video") return video;
      if (tagName === "canvas") return canvas;
      return originalCreateElement(tagName);
    });
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      callback(0);
      return 1;
    });

    await expect(chromeScreenshotCaptureSource.capture("screen")).resolves.toEqual({
      dataUrl: "data:image/png;base64,captured",
      width: 1280,
      height: 720,
    });

    expect(createElement).toHaveBeenCalledWith("video");
    expect(context.drawImage).toHaveBeenCalledWith(video, 0, 0);
    expect(canvas.toDataURL).toHaveBeenCalledWith("image/png");
    expect(track.stop).toHaveBeenCalledOnce();
    expect(video.pause).toHaveBeenCalledOnce();
    expect(video.srcObject).toBeNull();
  });
});
