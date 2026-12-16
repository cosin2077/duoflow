import {
  type OffscreenVisionMessage,
  type OffscreenVisionProcessedFrame,
  OffscreenVisionPollFrameMessageSchema,
  OffscreenVisionProcessFrameMessageSchema,
  OffscreenVisionResetStreamMessageSchema,
  OffscreenVisionStartTabStreamMessageSchema,
  OffscreenVisionStopTabStreamMessageSchema,
  OffscreenVisionUpdateMasksMessageSchema,
} from "./offscreen-messages";

interface MaskRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface DiffSummary {
  changedAreaRatio: number;
  changedRect?: MaskRect;
  salient: boolean;
}

interface StreamDiffState {
  frameId: number;
  width: number;
  height: number;
  gridCols: number;
  gridRows: number;
  /** RGB samples on the strided 256x144 grid (3 bytes per cell). */
  prevGrid: Uint8Array | null;
}

interface ActiveTabStream {
  streamId: string;
  mediaStream: MediaStream;
  video: HTMLVideoElement;
  timer: ReturnType<typeof setInterval>;
  masks: readonly MaskRect[];
  viewportWidth: number;
  viewportHeight: number;
  jpegQuality: number;
  maxWidth: number;
  latestFrame: OffscreenVisionProcessedFrame | null;
  busy: boolean;
}

const GRID_COLS = 256;
const GRID_ROWS = 144;
const CHANNEL_THRESHOLD = 12;
const MIN_CHANGED_CELLS = 6;
const SALIENCE_AREA_RATIO = 0.05;

function createDiffState(): StreamDiffState {
  return {
    frameId: 0,
    width: 0,
    height: 0,
    gridCols: GRID_COLS,
    gridRows: GRID_ROWS,
    prevGrid: null,
  };
}

/**
 * Pure 256x144 strided chromatic grid differ (compatible with OpenDive's grid diff metrics).
 * Exported for unit testing.
 */
export function computeChromaticGridDiff(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  state: StreamDiffState,
): DiffSummary {
  const cols = Math.min(state.gridCols, Math.max(1, width));
  const rows = Math.min(state.gridRows, Math.max(1, height));
  const totalCells = cols * rows;
  const current = new Uint8Array(totalCells * 3);

  for (let r = 0; r < rows; r += 1) {
    const py = Math.min(height - 1, Math.floor(((r + 0.5) * height) / rows));
    const rowOff = py * width * 4;
    for (let c = 0; c < cols; c += 1) {
      const px = Math.min(width - 1, Math.floor(((c + 0.5) * width) / cols));
      const pOff = rowOff + px * 4;
      const gOff = (r * cols + c) * 3;
      current[gOff] = rgba[pOff] ?? 0;
      current[gOff + 1] = rgba[pOff + 1] ?? 0;
      current[gOff + 2] = rgba[pOff + 2] ?? 0;
    }
  }

  const resized = state.width !== width || state.height !== height || state.prevGrid === null;
  const prev = state.prevGrid;
  state.width = width;
  state.height = height;
  state.prevGrid = current;

  if (resized || !prev || prev.length !== current.length) {
    return {
      changedAreaRatio: 1,
      changedRect: { x: 0, y: 0, width, height },
      salient: true,
    };
  }

  let changedCells = 0;
  let minC = cols;
  let maxC = -1;
  let minR = rows;
  let maxR = -1;

  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const gOff = (r * cols + c) * 3;
      const dr = Math.abs((current[gOff] ?? 0) - (prev[gOff] ?? 0));
      const dg = Math.abs((current[gOff + 1] ?? 0) - (prev[gOff + 1] ?? 0));
      const db = Math.abs((current[gOff + 2] ?? 0) - (prev[gOff + 2] ?? 0));
      if (Math.max(dr, dg, db) >= CHANNEL_THRESHOLD) {
        changedCells += 1;
        if (c < minC) minC = c;
        if (c > maxC) maxC = c;
        if (r < minR) minR = r;
        if (r > maxR) maxR = r;
      }
    }
  }

  if (changedCells < MIN_CHANGED_CELLS) {
    return { changedAreaRatio: 0, salient: false };
  }

  // Reject single-column blinking caret spikes (1 cell wide, <= 6 cells tall).
  const spanC = maxC - minC + 1;
  const spanR = maxR - minR + 1;
  if (spanC <= 1 && spanR <= 6) {
    return { changedAreaRatio: 0, salient: false };
  }

  const changedAreaRatio = Number((changedCells / totalCells).toFixed(6));
  const x = Math.floor((minC / cols) * width);
  const y = Math.floor((minR / rows) * height);
  const x2 = Math.ceil(((maxC + 1) / cols) * width);
  const y2 = Math.ceil(((maxR + 1) / rows) * height);
  return {
    changedAreaRatio,
    changedRect: { x, y, width: Math.max(1, x2 - x), height: Math.max(1, y2 - y) },
    salient: changedAreaRatio >= SALIENCE_AREA_RATIO,
  };
}

/**
 * Conservatively paints opaque black rectangles over sensitive areas in RGBA pixel buffer
 * before any diffing or JPEG encoding happens.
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
  const diffStates = new Map<string, StreamDiffState>();
  const activeTabStreams = new Map<string, ActiveTabStream>();

  function getOrCreateDiffState(streamId: string): StreamDiffState {
    let state = diffStates.get(streamId);
    if (!state) {
      state = createDiffState();
      diffStates.set(streamId, state);
    }
    return state;
  }

  function processDrawable(
    streamId: string,
    source: CanvasImageSource,
    sourceWidth: number,
    sourceHeight: number,
    viewportWidth: number,
    viewportHeight: number,
    masks: readonly MaskRect[],
    jpegQuality: number,
    maxWidth: number,
  ): OffscreenVisionProcessedFrame {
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
    // Host-enforced fail-closed pixel redaction BEFORE chromatic diff or JPEG encode.
    applyPixelMasks(imageData.data, width, height, viewportWidth, viewportHeight, masks);
    if (masks.length > 0) {
      ctx.putImageData(imageData, 0, 0);
    }

    const state = getOrCreateDiffState(streamId);
    const diff = computeChromaticGridDiff(imageData.data, width, height, state);
    state.frameId += 1;
    const { jpegBase64, bytes } = encodeCanvasJpeg(canvas, jpegQuality);

    return {
      ok: true,
      frameId: state.frameId,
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
    diffStates.delete(streamId);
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
        );
      }
      case "duoflow.offscreen.vision.resetStream": {
        const parsed = OffscreenVisionResetStreamMessageSchema.parse(message);
        stopTabStream(parsed.streamId);
        diffStates.delete(parsed.streamId);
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
          masks: [],
          viewportWidth: video.videoWidth || 1280,
          viewportHeight: video.videoHeight || 720,
          jpegQuality: parsed.jpegQuality,
          maxWidth: parsed.maxWidth,
          latestFrame: null,
          busy: false,
          timer: setInterval(() => {
            if (entry.busy || video.readyState < 2 || video.videoWidth <= 0) return;
            entry.busy = true;
            try {
              const packet = processDrawable(
                entry.streamId,
                video,
                video.videoWidth,
                video.videoHeight,
                entry.viewportWidth || video.videoWidth,
                entry.viewportHeight || video.videoHeight,
                entry.masks,
                entry.jpegQuality,
                entry.maxWidth,
              );
              if (packet.changedAreaRatio > 0 || entry.latestFrame === null) {
                entry.latestFrame = packet;
              }
            } catch {
              // Ignore transient frame decode failure; next tick will retry.
            } finally {
              entry.busy = false;
            }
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
