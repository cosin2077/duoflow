import type {
  MaskedVisionFrame,
  VisionFrameSource,
  VisionFrameSubscription,
  VisionMaskRect,
  VisionStreamOpenSpec,
} from "@duoflow/agent-core";

import type { CdpPageController } from "../page-control/cdp/controller";
import type { OffscreenVisionMessage, OffscreenVisionProcessedFrame } from "./offscreen-messages";
import type { VisualGroundingSnapshot } from "./visual-grounding-overlay";

export interface HostVisionFrameGuardDeps {
  /** Offscreen document lease coordinator (same coordinator shared by PDF / clipboard / recording). */
  offscreenCoordinator: { acquire(): Promise<() => Promise<void>> };
  sendOffscreenMessage(message: OffscreenVisionMessage): Promise<unknown>;
  /** Queries the bound content document for sensitive rects (`getVisionMasks`). */
  querySensitiveMasks(
    tabId: number,
    documentId: string,
  ): Promise<{
    viewportWidth: number;
    viewportHeight: number;
    masks: VisionMaskRect[];
  } | null>;
  /** Optional query for foreground SoM visual marks & `<canvas>` coordinate grid regions. */
  queryVisualGrounding?: (
    tabId: number,
    documentId: string,
  ) => Promise<VisualGroundingSnapshot | null>;
  /** Captures a raw dataUrl for the target tab (CDP captureScreenshot or captureVisibleTab). */
  captureTabImage(
    tabId: number,
    jpegQuality: number,
  ): Promise<{ dataUrl: string; viewportWidth?: number; viewportHeight?: number } | null>;
  /** Optional check to verify whether a document is still the current bound document for the tab. */
  isDocumentCurrent?: (tabId: number, documentId: string) => boolean;
  /** Optional CDP controller for screencast fallback in Lane 2 live streaming. */
  cdp?: Pick<CdpPageController, "acquire">;
  /** Optional tabCapture.getMediaStreamId wrapper for zero-banner live tab capture. */
  getTabMediaStreamId?: (tabId: number) => Promise<string | undefined>;
  /** Returns true if skill recording currently owns tabCapture for this tab (prevent conflict). */
  isTabRecordingActive?: (tabId: number) => boolean;
}

function isProcessedFrame(value: unknown): value is OffscreenVisionProcessedFrame {
  return (
    typeof value === "object" &&
    value !== null &&
    "ok" in value &&
    (value as { ok?: unknown }).ok === true &&
    typeof (value as { jpegBase64?: unknown }).jpegBase64 === "string"
  );
}

export function createTabImageCapturerWithCdpFallback(deps: {
  getTab(tabId: number): Promise<
    | {
        active?: boolean | undefined;
        windowId?: number | undefined;
        width?: number | undefined;
        height?: number | undefined;
      }
    | undefined
  >;
  captureVisibleTab(windowId: number, jpegQuality: number): Promise<string>;
  cdp?: Pick<CdpPageController, "acquire"> | undefined;
}): HostVisionFrameGuardDeps["captureTabImage"] {
  return async (tabId, jpegQuality) => {
    const tab = await deps.getTab(tabId).catch(() => undefined);
    // Only use captureVisibleTab when the target tab is genuinely active in its window;
    // otherwise captureVisibleTab would capture a completely different active tab.
    if (tab?.active === true && tab.windowId !== undefined) {
      try {
        const dataUrl = await deps.captureVisibleTab(tab.windowId, jpegQuality);
        if (dataUrl) {
          return {
            dataUrl,
            ...(tab.width ? { viewportWidth: tab.width } : {}),
            ...(tab.height ? { viewportHeight: tab.height } : {}),
          };
        }
      } catch {
        // Fall through to CDP Page.captureScreenshot (e.g. headless or Side Panel focus).
      }
    }
    if (!deps.cdp) return null;
    let lease: Awaited<ReturnType<Pick<CdpPageController, "acquire">["acquire"]>> | undefined;
    try {
      lease = await deps.cdp.acquire(tabId);
      const result = (await lease.send("Page.captureScreenshot", {
        format: "jpeg",
        quality: jpegQuality,
      })) as { data?: unknown } | undefined;
      if (typeof result?.data === "string" && result.data.length > 0) {
        return {
          dataUrl: `data:image/jpeg;base64,${result.data}`,
          ...(tab?.width ? { viewportWidth: tab.width } : {}),
          ...(tab?.height ? { viewportHeight: tab.height } : {}),
        };
      }
      return null;
    } catch {
      return null;
    } finally {
      lease?.release();
    }
  };
}

/**
 * Host-enforced security guard implementing `VisionFrameSource`.
 *
 * Guarantees:
 * 1. Every frame passes through content-reported sensitive rect masking in Offscreen BEFORE
 *    any vision adapter or model ever sees the bytes (fail-closed: if masking fails on a frame,
 *    the frame is dropped rather than leaked unmasked).
 * 2. Every frame carries `(tabId, documentId, epoch)`; `invalidate()` or document drift bumps
 *    `epoch` and drops stale in-flight frames immediately.
 * 3. Active Offscreen streams and CDP screencast leases are deterministically released on close/abort.
 */
export function createHostVisionFrameSource(
  streamId: string,
  deps: HostVisionFrameGuardDeps,
): VisionFrameSource {
  let epoch = 1;
  let lastBoundKey: string | undefined;
  let disposed = false;
  // Serialize `resetStream` calls so an unawaited `invalidate()` can never arrive AFTER a
  // subsequent `startTabStream` or `processFrame` and silently kill the freshly started stream.
  let pendingReset: Promise<void> = Promise.resolve();
  // Session-scoped Offscreen lease: acquired lazily on first capture/stream and released only
  // when the session disposes so OpenDive's 256x144 diff baseline persists across turns.
  let sessionOffscreenRelease: (() => Promise<void>) | undefined;
  let sessionOffscreenAcquire: Promise<void> | undefined;

  const enqueueResetStream = (): void => {
    pendingReset = pendingReset
      .then(() =>
        deps
          .sendOffscreenMessage({
            type: "duoflow.offscreen.vision.resetStream",
            streamId,
          })
          .catch(() => undefined),
      )
      .then(() => undefined);
  };

  const ensureOffscreenLease = async (): Promise<void> => {
    if (disposed) return;
    if (sessionOffscreenRelease) return;
    if (!sessionOffscreenAcquire) {
      sessionOffscreenAcquire = deps.offscreenCoordinator
        .acquire()
        .then((release) => {
          if (disposed) {
            void release().catch(() => undefined);
            return;
          }
          sessionOffscreenRelease = release;
        })
        .finally(() => {
          sessionOffscreenAcquire = undefined;
        });
    }
    await sessionOffscreenAcquire;
  };

  const releaseOffscreenLease = async (): Promise<void> => {
    if (sessionOffscreenAcquire) {
      await sessionOffscreenAcquire.catch(() => undefined);
    }
    const release = sessionOffscreenRelease;
    sessionOffscreenRelease = undefined;
    if (release) {
      await release().catch(() => undefined);
    }
  };

  const ensureDocumentEpoch = (tabId: number, documentId: string): number => {
    const key = `${tabId}:${documentId}`;
    if (lastBoundKey !== undefined && lastBoundKey !== key) {
      epoch += 1;
      if (sessionOffscreenRelease) {
        enqueueResetStream();
      }
    }
    lastBoundKey = key;
    return epoch;
  };

  const captureOnce: VisionFrameSource["captureOnce"] = async (req) => {
    if (disposed || req.signal.aborted) return null;
    if (deps.isDocumentCurrent && !deps.isDocumentCurrent(req.tabId, req.documentId)) {
      return null;
    }
    const captureEpoch = ensureDocumentEpoch(req.tabId, req.documentId);
    await pendingReset;
    if (disposed || req.signal.aborted || captureEpoch !== epoch) return null;
    const [maskInfo, grounding] = await Promise.all([
      deps.querySensitiveMasks(req.tabId, req.documentId).catch(() => null),
      deps.queryVisualGrounding
        ? deps.queryVisualGrounding(req.tabId, req.documentId).catch(() => null)
        : Promise.resolve(null),
    ]);
    // Fail-closed: if we cannot query sensitive masks from the bound document, do not emit raw pixels.
    if (!maskInfo) return null;
    if (disposed || req.signal.aborted || captureEpoch !== epoch) return null;

    const raw = await deps.captureTabImage(req.tabId, req.jpegQuality ?? 65).catch(() => null);
    if (!raw || !raw.dataUrl) return null;
    if (disposed || req.signal.aborted || captureEpoch !== epoch) return null;

    await ensureOffscreenLease();
    if (disposed || req.signal.aborted || captureEpoch !== epoch || !sessionOffscreenRelease) {
      return null;
    }
    const processed = await deps.sendOffscreenMessage({
      type: "duoflow.offscreen.vision.processFrame",
      streamId,
      imageDataUrl: raw.dataUrl,
      masks: maskInfo.masks,
      viewportWidth: maskInfo.viewportWidth || raw.viewportWidth || 1280,
      viewportHeight: maskInfo.viewportHeight || raw.viewportHeight || 720,
      jpegQuality: req.jpegQuality ?? 65,
      maxWidth: 1280,
      ...(grounding && grounding.marks.length > 0 ? { visualMarks: grounding.marks } : {}),
      ...(grounding?.regions && grounding.regions.length > 0
        ? { visualRegions: grounding.regions }
        : {}),
      ...(grounding && grounding.hasCanvas
        ? {
            drawCoordinateGrid: true,
            ...(grounding.canvasRects.length > 0 ? { canvasRects: grounding.canvasRects } : {}),
          }
        : {}),
    });
    if (!isProcessedFrame(processed)) return null;
    if (disposed || req.signal.aborted || captureEpoch !== epoch) return null;
    if (deps.isDocumentCurrent && !deps.isDocumentCurrent(req.tabId, req.documentId)) {
      return null;
    }
    return {
      frameId: processed.frameId,
      epoch: captureEpoch,
      tabId: req.tabId,
      documentId: req.documentId,
      capturedAt: processed.capturedAt,
      viewportWidth: processed.width,
      viewportHeight: processed.height,
      mediaType: "image/jpeg",
      dataBase64: processed.jpegBase64,
      bytes: processed.bytes,
      changedAreaRatio: processed.changedAreaRatio,
      ...(processed.changedRect ? { changedRect: processed.changedRect } : {}),
      salient: processed.salient,
    };
  };

  const waitForSettle: NonNullable<VisionFrameSource["waitForSettle"]> = async (req) => {
    const deadline = Date.now() + Math.max(100, Math.min(3_000, req.timeoutMs));
    const signal = req.signal ?? new AbortController().signal;
    let sawChange = false;
    while (Date.now() < deadline && !signal.aborted) {
      const frame = await captureOnce({
        tabId: req.tabId,
        documentId: req.documentId,
        signal,
      });
      if (!frame) return false;
      if (frame.capturedAt >= req.afterCapturedAt) {
        if (frame.changedAreaRatio >= 0.0005) {
          sawChange = true;
        } else if (sawChange) {
          return true;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 140));
    }
    return sawChange;
  };

  const openStream: NonNullable<VisionFrameSource["openStream"]> = async (
    spec: VisionStreamOpenSpec,
  ): Promise<VisionFrameSubscription> => {
    const startEpoch = ensureDocumentEpoch(spec.tabId, spec.documentId);
    await pendingReset;
    const intervalMs = Math.max(150, Math.round(1000 / Math.max(1, spec.maxFps)));
    const idleIntervalMs = Math.max(500, Math.round(1000 / Math.max(1, spec.idleFps)));

    let closed = false;
    let offscreenRelease: (() => Promise<void>) | undefined;
    let usingTabCapture = false;
    let lastPolledFrameId = 0;
    let tabCaptureStartedAt = 0;
    let emittedCount = 0;

    // Prefer tabCapture when available and not colliding with active skill recording.
    const canTryTabCapture =
      Boolean(deps.getTabMediaStreamId) &&
      !deps.isTabRecordingActive?.(spec.tabId) &&
      !spec.signal.aborted &&
      startEpoch === epoch;
    if (canTryTabCapture && deps.getTabMediaStreamId) {
      try {
        const mediaStreamId = await deps.getTabMediaStreamId(spec.tabId);
        if (mediaStreamId && !spec.signal.aborted && startEpoch === epoch) {
          offscreenRelease = await deps.offscreenCoordinator.acquire();
          const [initialMasks, initialGrounding] = await Promise.all([
            deps.querySensitiveMasks(spec.tabId, spec.documentId).catch(() => null),
            deps.queryVisualGrounding
              ? deps.queryVisualGrounding(spec.tabId, spec.documentId).catch(() => null)
              : Promise.resolve(null),
          ]);
          if (initialMasks && !spec.signal.aborted && startEpoch === epoch) {
            await pendingReset;
            await deps.sendOffscreenMessage({
              type: "duoflow.offscreen.vision.startTabStream",
              streamId,
              mediaStreamId,
              masks: initialMasks.masks,
              viewportWidth: initialMasks.viewportWidth,
              viewportHeight: initialMasks.viewportHeight,
              maxFps: spec.maxFps,
              jpegQuality: spec.jpegQuality,
              maxWidth: spec.maxWidth,
              ...(initialGrounding && initialGrounding.marks.length > 0
                ? { visualMarks: initialGrounding.marks }
                : {}),
              ...(initialGrounding?.regions && initialGrounding.regions.length > 0
                ? { visualRegions: initialGrounding.regions }
                : {}),
              ...(initialGrounding && initialGrounding.hasCanvas
                ? {
                    drawCoordinateGrid: true,
                    ...(initialGrounding.canvasRects.length > 0
                      ? { canvasRects: initialGrounding.canvasRects }
                      : {}),
                  }
                : {}),
            });
            usingTabCapture = true;
            tabCaptureStartedAt = Date.now();
          } else {
            await offscreenRelease();
            offscreenRelease = undefined;
          }
        }
      } catch {
        if (usingTabCapture) {
          usingTabCapture = false;
          await deps
            .sendOffscreenMessage({
              type: "duoflow.offscreen.vision.stopTabStream",
              streamId,
            })
            .catch(() => undefined);
        }
        if (offscreenRelease) {
          await offscreenRelease();
          offscreenRelease = undefined;
        }
      }
    }

    const stopTabCaptureFallback = async () => {
      if (usingTabCapture) {
        usingTabCapture = false;
        await deps
          .sendOffscreenMessage({
            type: "duoflow.offscreen.vision.stopTabStream",
            streamId,
          })
          .catch(() => undefined);
      }
      if (offscreenRelease) {
        const rel = offscreenRelease;
        offscreenRelease = undefined;
        await rel().catch(() => undefined);
      }
    };

    const close = async () => {
      if (closed) return;
      closed = true;
      if (usingTabCapture) {
        await deps
          .sendOffscreenMessage({
            type: "duoflow.offscreen.vision.stopTabStream",
            streamId,
          })
          .catch(() => undefined);
      }
      if (offscreenRelease) {
        const rel = offscreenRelease;
        offscreenRelease = undefined;
        await rel().catch(() => undefined);
      }
    };

    const onAbort = () => {
      void close();
    };
    spec.signal.addEventListener("abort", onAbort, { once: true });

    async function* iterate(): AsyncGenerator<MaskedVisionFrame> {
      try {
        let lastActiveAt = Date.now();
        while (!closed && !spec.signal.aborted && startEpoch === epoch) {
          if (deps.isDocumentCurrent && !deps.isDocumentCurrent(spec.tabId, spec.documentId)) {
            break;
          }
          let nextFrame: MaskedVisionFrame | null = null;
          if (usingTabCapture) {
            const [maskInfo, grounding] = await Promise.all([
              deps.querySensitiveMasks(spec.tabId, spec.documentId).catch(() => null),
              deps.queryVisualGrounding
                ? deps.queryVisualGrounding(spec.tabId, spec.documentId).catch(() => null)
                : Promise.resolve(null),
            ]);
            if (!maskInfo) break;
            await deps
              .sendOffscreenMessage({
                type: "duoflow.offscreen.vision.updateMasks",
                streamId,
                masks: maskInfo.masks,
                viewportWidth: maskInfo.viewportWidth,
                viewportHeight: maskInfo.viewportHeight,
                ...(grounding && grounding.marks.length > 0
                  ? { visualMarks: grounding.marks }
                  : {}),
                ...(grounding?.regions && grounding.regions.length > 0
                  ? { visualRegions: grounding.regions }
                  : {}),
                ...(grounding && grounding.hasCanvas
                  ? {
                      drawCoordinateGrid: true,
                      ...(grounding.canvasRects.length > 0
                        ? { canvasRects: grounding.canvasRects }
                        : {}),
                    }
                  : {}),
              })
              .catch(() => undefined);
            const polled = (await deps
              .sendOffscreenMessage({
                type: "duoflow.offscreen.vision.pollFrame",
                streamId,
                afterFrameId: lastPolledFrameId,
              })
              .catch(() => null)) as {
              ok?: boolean;
              frame?: OffscreenVisionProcessedFrame | null;
            } | null;
            if (polled?.ok && polled.frame) {
              lastPolledFrameId = polled.frame.frameId;
              nextFrame = {
                frameId: polled.frame.frameId,
                epoch: startEpoch,
                tabId: spec.tabId,
                documentId: spec.documentId,
                capturedAt: polled.frame.capturedAt,
                viewportWidth: polled.frame.width,
                viewportHeight: polled.frame.height,
                mediaType: "image/jpeg",
                dataBase64: polled.frame.jpegBase64,
                bytes: polled.frame.bytes,
                changedAreaRatio: polled.frame.changedAreaRatio,
                ...(polled.frame.changedRect ? { changedRect: polled.frame.changedRect } : {}),
                salient: polled.frame.salient,
              };
            } else if (
              lastPolledFrameId === 0 &&
              tabCaptureStartedAt > 0 &&
              Date.now() - tabCaptureStartedAt >= 3_000
            ) {
              // Silent tabCapture stall (e.g. Offscreen video track stalled or stopped): fall back
              // to captureVisibleTab / CDP screenshot polling instead of starving the Live session.
              await stopTabCaptureFallback();
              const fallbackCaptured = await captureOnce({
                tabId: spec.tabId,
                documentId: spec.documentId,
                jpegQuality: spec.jpegQuality,
                signal: spec.signal,
              });
              if (fallbackCaptured) {
                nextFrame = fallbackCaptured;
              }
            }
          } else {
            const captured = await captureOnce({
              tabId: spec.tabId,
              documentId: spec.documentId,
              jpegQuality: spec.jpegQuality,
              signal: spec.signal,
            });
            if (
              captured &&
              (emittedCount === 0 || captured.frameId === 1 || captured.changedAreaRatio > 0)
            ) {
              nextFrame = captured;
            }
          }

          if (nextFrame && startEpoch === epoch && !closed && !spec.signal.aborted) {
            lastActiveAt = Date.now();
            emittedCount += 1;
            yield nextFrame;
          }
          const delay = Date.now() - lastActiveAt < 2_000 ? intervalMs : idleIntervalMs;
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
      } finally {
        spec.signal.removeEventListener("abort", onAbort);
        await close();
      }
    }

    return {
      [Symbol.asyncIterator]: () => iterate(),
      close,
    };
  };

  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    epoch += 1;
    if (sessionOffscreenRelease) {
      await deps
        .sendOffscreenMessage({
          type: "duoflow.offscreen.vision.resetStream",
          streamId,
        })
        .catch(() => undefined);
    }
    await releaseOffscreenLease();
  };

  return {
    captureOnce,
    openStream,
    waitForSettle,
    invalidate(reason) {
      epoch += 1;
      if (reason === "advisor-disposed" || reason === "session-disposed") {
        void dispose();
        return;
      }
      enqueueResetStream();
    },
    dispose,
  };
}
