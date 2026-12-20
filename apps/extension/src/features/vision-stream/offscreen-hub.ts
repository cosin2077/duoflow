import { createStream, type DiveStream, type Frame } from "@opendive/stream";

import {
  type OffscreenVisionMessage,
  OffscreenVisionPollFrameMessageSchema,
  type OffscreenVisionProcessedFrame,
  OffscreenVisionProcessFrameMessageSchema,
  OffscreenVisionResetStreamMessageSchema,
  OffscreenVisionStartTabStreamMessageSchema,
  OffscreenVisionStopTabStreamMessageSchema,
  OffscreenVisionUpdateMasksMessageSchema,
} from "./offscreen-messages";
import {
  drawVisualGroundingOverlays,
  type VisualCanvasRect,
  type VisualMarkRect,
  type VisualRegionRect,
} from "./visual-grounding-overlay";

interface MaskRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DiffSummary {
  changedAreaRatio: number;
  changedRect?: MaskRect;
  salient: boolean;
}

interface ManagedOpenDiveStream {
  stream: DiveStream;
  frameId: number;
  lastCaptureTs: number;
  nextRead?: Promise<IteratorResult<Frame>> | undefined;
}

interface ActiveTabStream {
  streamId: string;
  mediaStream: MediaStream;
  video: HTMLVideoElement;
  timer: ReturnType<typeof setInterval>;
  masks: readonly MaskRect[];
  visualMarks?: readonly VisualMarkRect[] | undefined;
  visualRegions?: readonly VisualRegionRect[] | undefined;
  drawCoordinateGrid?: boolean | undefined;
  canvasRects?: readonly VisualCanvasRect[] | undefined;
  viewportWidth: number;
  viewportHeight: number;
  jpegQuality: number;
  maxWidth: number;
  latestFrame: OffscreenVisionProcessedFrame | null;
  busy: boolean;
}

function createManagedOpenDiveStream(streamId: string): ManagedOpenDiveStream {
  const stream = createStream({
    sourceId: streamId,
    // Allow immediate delivery on every on-demand capture; pacing is controlled by caller.
    maxFps: 1000,
    diff: { mode: "grid" },
    copyOnPush: false,
  });

  return {
    stream,
    frameId: 0,
    lastCaptureTs: 0,
    nextRead: stream.frames.next(),
  };
}

/**
 * Evaluates a single RGBA frame through OpenDive's real `createStream` grid differ
 * (including blinking-caret rejection and white-on-white modal dual-channel salience:
 * `areaRatio >= 0.05 || (boxRatio >= 0.08 && areaRatio >= 0.015)`).
 */
export async function evaluateOpenDiveFrameDiff(
  managed: ManagedOpenDiveStream,
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): Promise<DiffSummary> {
  if (!managed.nextRead) {
    managed.nextRead = managed.stream.frames.next();
  }
  const unchangedBefore = managed.stream.stats.unchanged;
  const now = Math.max(managed.lastCaptureTs + 1, performance.now());
  managed.lastCaptureTs = now;

  managed.stream.push({ width, height, rgba }, now);

  if (managed.stream.stats.unchanged > unchangedBefore) {
    return { changedAreaRatio: 0, salient: false };
  }
  const pendingRead = managed.nextRead;
  managed.nextRead = undefined;
  const result = await pendingRead;
  if (result.done || !result.value) {
    return { changedAreaRatio: 0, salient: false };
  }
  const frame = result.value;
  managed.nextRead = managed.stream.frames.next();
  return {
    changedAreaRatio: Number(frame.changedAreaRatio.toFixed(6)),
    changedRect: {
      x: frame.changed.x,
      y: frame.changed.y,
      width: frame.changed.width,
      height: frame.changed.height,
    },
    salient: frame.salient,
  };
}

/** Exported factory for unit testing real OpenDive stream diff & white-dialog salience. */
export function createOpenDiveDiffEvaluator(streamId = "test-diff") {
  const managed = createManagedOpenDiveStream(streamId);
  return {
    push(rgba: Uint8ClampedArray, width: number, height: number): Promise<DiffSummary> {
      return evaluateOpenDiveFrameDiff(managed, rgba, width, height);
    },
    close() {
      managed.stream.close();
    },
  };
}

/**
 * Conservatively paints opaque black rectangles over sensitive areas in RGBA pixel buffer
 * before any diffing or JPEG encoding happens (fail-closed host redaction).
 */
export function applyPixelMasks(
  rgba: Uint8ClampedArray,
  frameWidth: number,
  frameHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  masks: readonly MaskRect[],
): void {
  if (masks.length === 0 || viewportWidth <= 0 || viewportHeight <= 0) return;
  const scaleX = frameWidth / viewportWidth;
  const scaleY = frameHeight / viewportHeight;
  for (const mask of masks) {
    const x1 = Math.max(0, Math.floor(mask.x * scaleX));
    const y1 = Math.max(0, Math.floor(mask.y * scaleY));
    const x2 = Math.min(frameWidth, Math.ceil((mask.x + mask.width) * scaleX));
    const y2 = Math.min(frameHeight, Math.ceil((mask.y + mask.height) * scaleY));
    for (let y = y1; y < y2; y += 1) {
      let off = (y * frameWidth + x1) * 4;
      for (let x = x1; x < x2; x += 1) {
        rgba[off] = 0;
        rgba[off + 1] = 0;
        rgba[off + 2] = 0;
        rgba[off + 3] = 255;
        off += 4;
      }
    }
  }
}

async function decodeImageDataUrl(dataUrl: string): Promise<HTMLImageElement> {
  return await new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Failed to decode vision frame image"));
    img.src = dataUrl;
  });
}

function encodeCanvasJpeg(
  canvas: HTMLCanvasElement,
  jpegQuality: number,
): { jpegBase64: string; bytes: number } {
  const dataUrl = canvas.toDataURL("image/jpeg", Math.max(0.3, Math.min(0.95, jpegQuality / 100)));
  const comma = dataUrl.indexOf(",");
  const jpegBase64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  const bytes = Math.floor((jpegBase64.length * 3) / 4);
  return { jpegBase64, bytes };
}

export function createOffscreenVisionHandler() {
  const streams = new Map<string, ManagedOpenDiveStream>();
  const activeTabStreams = new Map<string, ActiveTabStream>();

  function getOrCreateStream(streamId: string): ManagedOpenDiveStream {
    let managed = streams.get(streamId);
    if (!managed) {
      managed = createManagedOpenDiveStream(streamId);
      streams.set(streamId, managed);
    }
    return managed;
  }

  function closeStream(streamId: string): void {
    const managed = streams.get(streamId);
    if (!managed) return;
    streams.delete(streamId);
    managed.stream.close();
  }

  async function processDrawable(
    streamId: string,
    source: CanvasImageSource,
    sourceWidth: number,
    sourceHeight: number,
    viewportWidth: number,
    viewportHeight: number,
    masks: readonly MaskRect[],
    jpegQuality: number,
    maxWidth: number,
    grounding?: {
      visualMarks?: readonly VisualMarkRect[] | undefined;
      visualRegions?: readonly VisualRegionRect[] | undefined;
      drawCoordinateGrid?: boolean | undefined;
      canvasRects?: readonly VisualCanvasRect[] | undefined;
    },
  ): Promise<OffscreenVisionProcessedFrame> {
    const scale = sourceWidth > maxWidth ? maxWidth / sourceWidth : 1;
    const width = Math.max(1, Math.round(sourceWidth * scale));
    const height = Math.max(1, Math.round(sourceHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("2D canvas context unavailable in offscreen vision hub");

    ctx.drawImage(source, 0, 0, width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    // Host-enforced fail-closed pixel redaction BEFORE OpenDive grid diff or JPEG encode.
    applyPixelMasks(imageData.data, width, height, viewportWidth, viewportHeight, masks);
    if (masks.length > 0) {
      ctx.putImageData(imageData, 0, 0);
    }

    const managed = getOrCreateStream(streamId);
    const diff = await evaluateOpenDiveFrameDiff(managed, imageData.data, width, height);
    managed.frameId += 1;
    // Draw zero-flicker Set-of-Marks, macro regions & coordinate grid AFTER frame-diff so overlays add zero diff noise.
    if (
      grounding &&
      (grounding.drawCoordinateGrid ||
        (grounding.visualMarks?.length ?? 0) > 0 ||
        (grounding.visualRegions?.length ?? 0) > 0)
    ) {
      // Guard against rare frame/viewport aspect drift (e.g. Chrome debugger infobar appearing mid-capture)
      const frameAspect = width / Math.max(1, height);
      const vpAspect = viewportWidth / Math.max(1, viewportHeight);
      const effectiveViewportHeight =
        Math.abs(frameAspect - vpAspect) > 0.04
          ? Math.max(1, Math.round((viewportWidth * height) / Math.max(1, width)))
          : viewportHeight;
      drawVisualGroundingOverlays(ctx, width, height, {
        marks: grounding.visualMarks,
        regions: grounding.visualRegions,
        drawCoordinateGrid: grounding.drawCoordinateGrid,
        canvasRects: grounding.canvasRects,
        viewportWidth,
        viewportHeight: effectiveViewportHeight,
      });
    }
    const { jpegBase64, bytes } = encodeCanvasJpeg(canvas, jpegQuality);

    return {
      ok: true,
      frameId: managed.frameId,
      capturedAt: Date.now(),
      width,
      height,
      changedAreaRatio: diff.changedAreaRatio,
      ...(diff.changedRect ? { changedRect: diff.changedRect } : {}),
      salient: diff.salient,
      jpegBase64,
      bytes,
    };
  }

  function stopTabStream(streamId: string): void {
    const active = activeTabStreams.get(streamId);
    if (!active) return;
    activeTabStreams.delete(streamId);
    clearInterval(active.timer);
    active.video.pause();
    active.video.srcObject = null;
    for (const track of active.mediaStream.getTracks()) {
      try {
        track.stop();
      } catch {
        // Ignore already-ended tracks.
      }
    }
    closeStream(streamId);
  }

  return async function handleOffscreenVisionMessage(
    message: OffscreenVisionMessage,
  ): Promise<unknown> {
    switch (message.type) {
      case "duoflow.offscreen.vision.processFrame": {
        const parsed = OffscreenVisionProcessFrameMessageSchema.parse(message);
        const img = await decodeImageDataUrl(parsed.imageDataUrl);
        return processDrawable(
          parsed.streamId,
          img,
          img.naturalWidth || parsed.viewportWidth,
          img.naturalHeight || parsed.viewportHeight,
          parsed.viewportWidth,
          parsed.viewportHeight,
          parsed.masks,
          parsed.jpegQuality,
          parsed.maxWidth,
          {
            visualMarks: parsed.visualMarks,
            visualRegions: parsed.visualRegions,
            drawCoordinateGrid: parsed.drawCoordinateGrid,
            canvasRects: parsed.canvasRects,
          },
        );
      }
      case "duoflow.offscreen.vision.resetStream": {
        const parsed = OffscreenVisionResetStreamMessageSchema.parse(message);
        stopTabStream(parsed.streamId);
        closeStream(parsed.streamId);
        return { ok: true };
      }
      case "duoflow.offscreen.vision.startTabStream": {
        const parsed = OffscreenVisionStartTabStreamMessageSchema.parse(message);
        stopTabStream(parsed.streamId);
        const mediaStream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            mandatory: {
              chromeMediaSource: "tab",
              chromeMediaSourceId: parsed.mediaStreamId,
            },
          } as unknown as MediaTrackConstraints,
        });
        const video = document.createElement("video");
        video.muted = true;
        video.playsInline = true;
        video.srcObject = mediaStream;
        await video.play();
        const intervalMs = Math.max(100, Math.round(1000 / Math.max(1, parsed.maxFps)));
        const entry: ActiveTabStream = {
          streamId: parsed.streamId,
          mediaStream,
          video,
          masks: parsed.masks,
          visualMarks: parsed.visualMarks,
          visualRegions: parsed.visualRegions,
          drawCoordinateGrid: parsed.drawCoordinateGrid,
          canvasRects: parsed.canvasRects,
          viewportWidth: parsed.viewportWidth,
          viewportHeight: parsed.viewportHeight,
          jpegQuality: parsed.jpegQuality,
          maxWidth: parsed.maxWidth,
          latestFrame: null,
          busy: false,
          timer: setInterval(() => {
            if (entry.busy || video.readyState < 2 || video.videoWidth <= 0) return;
            entry.busy = true;
            void processDrawable(
              entry.streamId,
              video,
              video.videoWidth,
              video.videoHeight,
              entry.viewportWidth || video.videoWidth,
              entry.viewportHeight || video.videoHeight,
              entry.masks,
              entry.jpegQuality,
              entry.maxWidth,
              {
                visualMarks: entry.visualMarks,
                visualRegions: entry.visualRegions,
                drawCoordinateGrid: entry.drawCoordinateGrid,
                canvasRects: entry.canvasRects,
              },
            )
              .then((packet) => {
                if (packet.changedAreaRatio > 0 || entry.latestFrame === null) {
                  entry.latestFrame = packet;
                }
              })
              .catch(() => undefined)
              .finally(() => {
                entry.busy = false;
              });
          }, intervalMs),
        };
        activeTabStreams.set(parsed.streamId, entry);
        return { ok: true, streamId: parsed.streamId };
      }
      case "duoflow.offscreen.vision.updateMasks": {
        const parsed = OffscreenVisionUpdateMasksMessageSchema.parse(message);
        const active = activeTabStreams.get(parsed.streamId);
        if (active) {
          active.masks = parsed.masks;
          active.visualMarks = parsed.visualMarks;
          active.visualRegions = parsed.visualRegions;
          active.drawCoordinateGrid = parsed.drawCoordinateGrid;
          active.canvasRects = parsed.canvasRects;
          active.viewportWidth = parsed.viewportWidth;
          active.viewportHeight = parsed.viewportHeight;
        }
        return { ok: true };
      }
      case "duoflow.offscreen.vision.pollFrame": {
        const parsed = OffscreenVisionPollFrameMessageSchema.parse(message);
        const active = activeTabStreams.get(parsed.streamId);
        if (!active || !active.latestFrame || active.latestFrame.frameId <= parsed.afterFrameId) {
          return { ok: true, frame: null };
        }
        return { ok: true, frame: active.latestFrame };
      }
      case "duoflow.offscreen.vision.stopTabStream": {
        const parsed = OffscreenVisionStopTabStreamMessageSchema.parse(message);
        stopTabStream(parsed.streamId);
        return { ok: true };
      }
    }
  };
}
