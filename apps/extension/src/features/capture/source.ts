import { z } from "zod";

import { createChromeRpcClient } from "../../platform/messaging/client";

export const ScreenshotFrameSchema = z
  .object({
    dataUrl: z.string().startsWith("data:image/"),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
  })
  .strict();

export interface NormalizedCaptureRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type ScreenshotFrame = z.infer<typeof ScreenshotFrameSchema>;
export type ScreenshotCaptureMode = "page" | "screen";

const SCREEN_CAPTURE_METADATA_TIMEOUT_MS = 2_000;

export interface ScreenshotCaptureSource {
  capture(mode: ScreenshotCaptureMode): Promise<ScreenshotFrame>;
  crop(frame: ScreenshotFrame, region: NormalizedCaptureRegion): Promise<File>;
  copy(file: File): Promise<void>;
  download(file: File): void;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("截图图像无法读取"));
    image.src = url;
  });
}

function canvasBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("截图裁剪失败"))),
      "image/png",
    ),
  );
}

function waitForVideoMetadata(video: HTMLVideoElement, timeoutMs: number): Promise<void> {
  if (video.readyState >= 1) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      video.removeEventListener("loadedmetadata", onReady);
      video.removeEventListener("error", onError);
    };
    const onReady = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error("屏幕画面无法读取"));
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("等待屏幕画面超时，请重新选择共享来源"));
    }, timeoutMs);
    video.addEventListener("loadedmetadata", onReady, { once: true });
    video.addEventListener("error", onError, { once: true });
  });
}

async function captureDisplay(): Promise<ScreenshotFrame> {
  if (!navigator.mediaDevices?.getDisplayMedia) throw new Error("当前页面不支持屏幕共享");
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
  const video = document.createElement("video");
  try {
    video.muted = true;
    const metadata = waitForVideoMetadata(video, SCREEN_CAPTURE_METADATA_TIMEOUT_MS);
    video.srcObject = stream;
    await metadata;
    await video.play();
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    if (!video.videoWidth || !video.videoHeight) throw new Error("屏幕画面尚未就绪");
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("浏览器不支持截图画布");
    context.drawImage(video, 0, 0);
    return ScreenshotFrameSchema.parse({
      dataUrl: canvas.toDataURL("image/png"),
      width: canvas.width,
      height: canvas.height,
    });
  } finally {
    video.pause();
    video.srcObject = null;
    for (const track of stream.getTracks()) track.stop();
  }
}

export const chromeScreenshotCaptureSource: ScreenshotCaptureSource = {
  async capture(mode) {
    if (mode === "screen") return captureDisplay();
    const dataUrl = z
      .string()
      .startsWith("data:image/")
      .parse(await createChromeRpcClient().call("capture.visible", {}));
    const image = await loadImage(dataUrl);
    return ScreenshotFrameSchema.parse({
      dataUrl,
      width: image.naturalWidth,
      height: image.naturalHeight,
    });
  },
  async crop(frame, region) {
    const image = await loadImage(frame.dataUrl);
    const sourceX = Math.round(region.x * frame.width);
    const sourceY = Math.round(region.y * frame.height);
    const sourceWidth = Math.max(1, Math.round(region.width * frame.width));
    const sourceHeight = Math.max(1, Math.round(region.height * frame.height));
    const canvas = document.createElement("canvas");
    canvas.width = sourceWidth;
    canvas.height = sourceHeight;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("浏览器不支持截图画布");
    context.drawImage(
      image,
      sourceX,
      sourceY,
      sourceWidth,
      sourceHeight,
      0,
      0,
      sourceWidth,
      sourceHeight,
    );
    const name = `web-assist-shot-${new Date().toISOString().replace(/[:.]/g, "-")}.png`;
    return new File([await canvasBlob(canvas)], name, { type: "image/png" });
  },
  async copy(file) {
    if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
      throw new Error("当前页面不支持复制图片");
    }
    await navigator.clipboard.write([new ClipboardItem({ [file.type]: file })]);
  },
  download(file) {
    const url = URL.createObjectURL(file);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = file.name;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  },
};
