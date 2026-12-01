import type {
  ExtractedFrameResult,
  FrameExtractionRequestItem,
  OffscreenRecordingMessage,
} from "./offscreen-messages";
import type { OpfsRecordingStore } from "./opfs-store";
import { composeFilmstrip, renderSomAndPointerOverlay } from "./som-renderer";
import type { RecordingVideoSegment } from "./types";

interface ActiveRecorderSession {
  recordingId: string;
  segmentIndex: number;
  fileName: string;
  tabId: number;
  startedAtMs: number;
  mimeType: string;
  stream: MediaStream;
  recorder: MediaRecorder;
  chunks: Blob[];
  width?: number;
  height?: number;
}

function pickSupportedVideoMimeType(): string {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return "video/webm";
  }
  for (const candidate of ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"]) {
    if (MediaRecorder.isTypeSupported(candidate)) return candidate;
  }
  return "video/webm";
}

async function canvasToJpegDataUrl(
  canvas: HTMLCanvasElement | OffscreenCanvas,
  quality: number,
): Promise<string> {
  if ("toDataURL" in canvas && typeof canvas.toDataURL === "function") {
    return canvas.toDataURL("image/jpeg", quality);
  }
  const blob = await (canvas as OffscreenCanvas).convertToBlob({
    type: "image/jpeg",
    quality,
  });
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(reader.error ?? new Error("Failed to encode JPEG blob"));
    reader.readAsDataURL(blob);
  });
}

function createDrawCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

async function loadImageFromDataUrl(dataUrl: string): Promise<HTMLImageElement> {
  return await new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Failed to decode fallback frame image"));
    img.src = dataUrl;
  });
}

async function loadVideoElementFromBlob(blob: Blob): Promise<{
  video: HTMLVideoElement;
  cleanup: () => void;
}> {
  const url = URL.createObjectURL(blob);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.src = url;

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Video metadata load timeout")), 8_000);
    video.onloadedmetadata = () => {
      clearTimeout(timer);
      resolve();
    };
    video.onerror = () => {
      clearTimeout(timer);
      reject(new Error("Failed to load recorded WebM segment"));
    };
  });

  // Chrome MediaRecorder WebM blobs often report Infinity duration until seeked once.
  if (!Number.isFinite(video.duration) || video.duration <= 0) {
    await new Promise<void>((resolve) => {
      const done = () => {
        video.ontimeupdate = null;
        video.onseeked = null;
        resolve();
      };
      const timer = setTimeout(done, 1_200);
      video.onseeked = () => {
        clearTimeout(timer);
        done();
      };
      try {
        video.currentTime = 1e6;
      } catch {
        clearTimeout(timer);
        done();
      }
    });
    try {
      video.currentTime = 0;
    } catch {
      // Ignore reset failure.
    }
  }

  return {
    video,
    cleanup: () => {
      video.pause();
      video.removeAttribute("src");
      video.load();
      URL.revokeObjectURL(url);
    },
  };
}

async function seekVideo(video: HTMLVideoElement, seconds: number): Promise<void> {
  const maxSeconds =
    Number.isFinite(video.duration) && video.duration > 0
      ? Math.max(0, video.duration - 0.04)
      : Math.max(0, seconds);
  const target = Math.max(0, Math.min(maxSeconds, seconds));

  if (Math.abs(video.currentTime - target) < 0.02 && video.readyState >= 2) {
    return;
  }

  await new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      video.onseeked = null;
      resolve();
    };
    const timer = setTimeout(finish, 2_500);
    video.onseeked = finish;
    try {
      video.currentTime = target;
    } catch {
      finish();
    }
  });
}

function findSegmentForTimestamp(
  segments: readonly RecordingVideoSegment[],
  timestampMs: number,
): RecordingVideoSegment | undefined {
  if (segments.length === 0) return undefined;
  for (const seg of segments) {
    const end = seg.endedAtMs ?? Number.POSITIVE_INFINITY;
    if (timestampMs >= seg.startedAtMs && timestampMs <= end) return seg;
  }
  // Pick closest segment when timestamp sits slightly outside boundaries.
  return [...segments].sort(
    (a, b) => Math.abs(a.startedAtMs - timestampMs) - Math.abs(b.startedAtMs - timestampMs),
  )[0];
}

export function createOffscreenRecordingHandler(store: OpfsRecordingStore) {
  let active: ActiveRecorderSession | null = null;

  async function stopActiveSession(
    endedAtMs: number,
    discard: boolean,
  ): Promise<RecordingVideoSegment | null> {
    const current = active;
    if (!current) return null;
    active = null;

    await new Promise<void>((resolve) => {
      if (current.recorder.state === "inactive") {
        resolve();
        return;
      }
      const timer = setTimeout(resolve, 4_000);
      current.recorder.onstop = () => {
        clearTimeout(timer);
        resolve();
      };
      try {
        current.recorder.stop();
      } catch {
        clearTimeout(timer);
        resolve();
      }
    });

    for (const track of current.stream.getTracks()) {
      try {
        track.stop();
      } catch {
        // Ignore already-ended track.
      }
    }

    if (discard) return null;

    const blob = new Blob(current.chunks, { type: current.mimeType });
    if (blob.size === 0) return null;

    const byteLength = await store.writeSegment(current.recordingId, current.fileName, blob);
    return {
      index: current.segmentIndex,
      fileName: current.fileName,
      tabId: current.tabId,
      startedAtMs: current.startedAtMs,
      endedAtMs: Math.max(current.startedAtMs, endedAtMs),
      mimeType: current.mimeType,
      byteLength,
      ...(current.width ? { width: current.width } : {}),
      ...(current.height ? { height: current.height } : {}),
    };
  }

  async function extractAnnotatedFrames(input: {
    recordingId: string;
    requests: FrameExtractionRequestItem[];
    layout?: "single" | "filmstrip" | undefined;
    maxWidth?: number | undefined;
    quality?: number | undefined;
  }): Promise<ExtractedFrameResult[]> {
    const manifest = await store.readManifest(input.recordingId);
    if (!manifest || input.requests.length === 0) return [];

    const maxWidth = Math.max(480, Math.min(1600, input.maxWidth ?? 1280));
    const quality = Math.max(0.45, Math.min(0.92, input.quality ?? 0.78));
    const layout = input.layout ?? "single";

    // Group requests by video segment so each WebM file is loaded only once.
    const renderedCanvases: Array<{
      req: FrameExtractionRequestItem;
      canvas: HTMLCanvasElement;
    }> = [];

    const segments = manifest.segments ?? [];
    if (segments.length > 0) {
      const loadedVideos = new Map<
        string,
        { video: HTMLVideoElement; cleanup: () => void; startedAtMs: number }
      >();

      try {
        for (const req of input.requests) {
          const seg = findSegmentForTimestamp(segments, req.timestampMs);
          if (!seg) continue;

          let entry = loadedVideos.get(seg.fileName);
          if (!entry) {
            const blob = await store.readSegment(input.recordingId, seg.fileName);
            if (!blob) continue;
            const loaded = await loadVideoElementFromBlob(blob);
            entry = { ...loaded, startedAtMs: seg.startedAtMs };
            loadedVideos.set(seg.fileName, entry);
          }

          const relSec = Math.max(0, (req.timestampMs - entry.startedAtMs) / 1000);
          await seekVideo(entry.video, relSec);

          const rawW = entry.video.videoWidth || 1280;
          const rawH = entry.video.videoHeight || 720;

          // Un-letterbox / un-pillarbox Chrome tabCapture frames when the video stream aspect ratio
          // differs from the captured CSS viewport (e.g. window resized or default 4:3 constraint).
          let sx = 0;
          let sy = 0;
          let sw = rawW;
          let sh = rawH;
          const vp = req.overlay.viewport;
          if (vp && vp.width > 0 && vp.height > 0) {
            const videoAspect = rawW / rawH;
            const vpAspect = vp.width / vp.height;
            if (Math.abs(videoAspect - vpAspect) > 0.02) {
              const fitScale = Math.min(rawW / vp.width, rawH / vp.height);
              sw = Math.max(1, Math.round(vp.width * fitScale));
              sh = Math.max(1, Math.round(vp.height * fitScale));
              sx = Math.max(0, Math.round((rawW - sw) / 2));
              sy = Math.max(0, Math.round((rawH - sh) / 2));
            }
          }

          const scale = sw > maxWidth ? maxWidth / sw : 1;
          const outW = Math.max(1, Math.round(sw * scale));
          const outH = Math.max(1, Math.round(sh * scale));

          const canvas = createDrawCanvas(outW, outH);
          const ctx = canvas.getContext("2d");
          if (!ctx) continue;

          ctx.drawImage(entry.video, sx, sy, sw, sh, 0, 0, outW, outH);
          renderSomAndPointerOverlay(ctx, outW, outH, req.overlay);
          renderedCanvases.push({ req, canvas });
        }
      } finally {
        for (const entry of loadedVideos.values()) {
          entry.cleanup();
        }
      }
    } else if ((manifest.fallbackFrames?.length ?? 0) > 0) {
      // Fallback path when tabCapture was unavailable: annotate closest captured JPEG frame.
      const fallbacks = manifest.fallbackFrames;
      const imageCache = new Map<string, HTMLImageElement>();

      for (const req of input.requests) {
        const closest = [...fallbacks].sort(
          (a, b) => Math.abs(a.t - req.timestampMs) - Math.abs(b.t - req.timestampMs),
        )[0];
        if (!closest) continue;

        let img = imageCache.get(closest.fileName);
        if (!img) {
          const rawDataUrl = await store.readFallbackFrame(input.recordingId, closest.fileName);
          if (!rawDataUrl) continue;
          img = await loadImageFromDataUrl(rawDataUrl);
          imageCache.set(closest.fileName, img);
        }

        const srcW = img.naturalWidth || 1280;
        const srcH = img.naturalHeight || 720;
        const scale = srcW > maxWidth ? maxWidth / srcW : 1;
        const outW = Math.max(1, Math.round(srcW * scale));
        const outH = Math.max(1, Math.round(srcH * scale));

        const canvas = createDrawCanvas(outW, outH);
        const ctx = canvas.getContext("2d");
        if (!ctx) continue;

        ctx.drawImage(img, 0, 0, outW, outH);
        renderSomAndPointerOverlay(ctx, outW, outH, req.overlay);
        renderedCanvases.push({ req, canvas });
      }
    }

    if (renderedCanvases.length === 0) return [];

    if (layout === "filmstrip" && renderedCanvases.length >= 2) {
      const first = renderedCanvases[0]!;
      const tileW = Math.min(640, first.canvas.width);
      const tileH = Math.max(1, Math.round((first.canvas.height / first.canvas.width) * tileW));
      const strip = composeFilmstrip(
        renderedCanvases.map((item) => item.canvas),
        tileW,
        tileH,
      );
      const dataUrl = await canvasToJpegDataUrl(strip, quality);
      return [
        {
          frameLabel: `${first.req.overlay.frameLabel}..${renderedCanvases.at(-1)!.req.overlay.frameLabel}`,
          timestampMs: first.req.timestampMs,
          dataUrl,
          width: strip.width,
          height: strip.height,
        },
      ];
    }

    const results: ExtractedFrameResult[] = [];
    for (const item of renderedCanvases) {
      const dataUrl = await canvasToJpegDataUrl(item.canvas, quality);
      results.push({
        frameLabel: item.req.overlay.frameLabel,
        timestampMs: item.req.timestampMs,
        dataUrl,
        width: item.canvas.width,
        height: item.canvas.height,
      });
    }
    return results;
  }

  return async (message: OffscreenRecordingMessage): Promise<unknown> => {
    if (message.type === "duoflow.offscreen.recording.start") {
      // Finalize any previous segment cleanly before opening a new stream.
      if (active) {
        await stopActiveSession(message.startedAtMs, active.recordingId !== message.recordingId);
      }

      const fps = Math.max(2, Math.min(15, message.fps ?? 10));
      let capW = message.width && message.width > 0 ? message.width : 1280;
      let capH = message.height && message.height > 0 ? message.height : 720;
      if (capW > 1600) {
        const s = 1600 / capW;
        capW = 1600;
        capH = Math.max(1, Math.round(capH * s));
      }
      const constraints = {
        audio: false,
        video: {
          mandatory: {
            chromeMediaSource: "tab",
            chromeMediaSourceId: message.streamId,
            maxFrameRate: fps,
            minWidth: capW,
            maxWidth: capW,
            minHeight: capH,
            maxHeight: capH,
          },
        },
      } as unknown as MediaStreamConstraints;

      try {
        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        const videoTrack = stream.getVideoTracks()[0];
        const settings = videoTrack?.getSettings?.();
        const mimeType = pickSupportedVideoMimeType();
        const recorder = new MediaRecorder(stream, {
          mimeType,
          videoBitsPerSecond: 1_200_000,
        });
        const chunks: Blob[] = [];
        recorder.ondataavailable = (event) => {
          if (event.data && event.data.size > 0) {
            chunks.push(event.data);
          }
        };
        const fileName = `seg-${String(message.segmentIndex).padStart(2, "0")}.webm`;
        recorder.start(1_000);

        active = {
          recordingId: message.recordingId,
          segmentIndex: message.segmentIndex,
          fileName,
          tabId: message.tabId,
          startedAtMs: message.startedAtMs,
          mimeType,
          stream,
          recorder,
          chunks,
          ...(settings?.width ? { width: settings.width } : {}),
          ...(settings?.height ? { height: settings.height } : {}),
        };

        return {
          ok: true,
          fileName,
          mimeType,
          width: settings?.width,
          height: settings?.height,
        };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }

    if (message.type === "duoflow.offscreen.recording.pause") {
      if (
        active &&
        active.recordingId === message.recordingId &&
        active.recorder.state === "recording"
      ) {
        try {
          active.recorder.pause();
        } catch {
          // Ignore unsupported pause.
        }
      }
      return { ok: true };
    }

    if (message.type === "duoflow.offscreen.recording.resume") {
      if (
        active &&
        active.recordingId === message.recordingId &&
        active.recorder.state === "paused"
      ) {
        try {
          active.recorder.resume();
        } catch {
          // Ignore unsupported resume.
        }
      }
      return { ok: true };
    }

    if (message.type === "duoflow.offscreen.recording.stop") {
      const segment = await stopActiveSession(message.endedAtMs, false);
      return { ok: true, segment };
    }

    if (message.type === "duoflow.offscreen.recording.cancel") {
      await stopActiveSession(0, true);
      return { ok: true };
    }

    if (message.type === "duoflow.offscreen.recording.extract_frames") {
      try {
        const frames = await extractAnnotatedFrames({
          recordingId: message.recordingId,
          requests: message.requests,
          layout: message.layout,
          maxWidth: message.maxWidth,
          quality: message.quality,
        });
        return { ok: true, frames };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
          frames: [],
        };
      }
    }

    return { ok: false, error: "Unsupported offscreen recording action" };
  };
}
