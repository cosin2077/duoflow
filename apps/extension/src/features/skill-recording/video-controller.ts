import type { OffscreenDocumentCoordinator } from "../clipboard/offscreen-document";
import type { RecordingFrameExtractor } from "./analyzer-subagent";
import type { ExtractedFrameResult, OffscreenRecordingMessage } from "./offscreen-messages";
import type { RecordingVideoSegment } from "./types";

const VIDEO_OFFSCREEN_LEASE_ID = "skill-recording-video";

export interface TabVideoController extends RecordingFrameExtractor {
  startSegment(input: {
    recordingId: string;
    tabId: number;
    segmentIndex: number;
    startedAtMs: number;
    fps?: number;
  }): Promise<{ ok: boolean; error?: string }>;
  pause(recordingId: string): Promise<void>;
  resume(recordingId: string): Promise<void>;
  stopSegment(
    recordingId: string,
    endedAtMs: number,
    releaseLease?: boolean,
  ): Promise<RecordingVideoSegment | null>;
  cancel(recordingId: string): Promise<void>;
}

async function sendToOffscreen<T = unknown>(message: OffscreenRecordingMessage): Promise<T | null> {
  if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) return null;
  try {
    return (await chrome.runtime.sendMessage(message)) as T;
  } catch {
    return null;
  }
}

async function getTabCaptureStreamId(
  targetTabId: number,
): Promise<{ streamId: string | null; error?: string }> {
  if (typeof chrome === "undefined" || !chrome.tabCapture?.getMediaStreamId) {
    return { streamId: null, error: "chrome.tabCapture API unavailable" };
  }
  return await new Promise<{ streamId: string | null; error?: string }>((resolve) => {
    try {
      chrome.tabCapture.getMediaStreamId({ targetTabId }, (streamId) => {
        const lastErr = chrome.runtime?.lastError?.message;
        if (lastErr || !streamId) {
          resolve({ streamId: null, error: lastErr ?? "Empty streamId returned" });
          return;
        }
        resolve({ streamId });
      });
    } catch (error) {
      resolve({
        streamId: null,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
}

export function createTabVideoController(
  offscreenCoordinator: OffscreenDocumentCoordinator,
): TabVideoController {
  let hasPersistentLease = false;

  const ensurePersistentLease = async () => {
    if (hasPersistentLease) return;
    const release = await offscreenCoordinator.acquirePersistent(VIDEO_OFFSCREEN_LEASE_ID);
    await release();
    hasPersistentLease = true;
  };

  const releasePersistentLease = async () => {
    if (!hasPersistentLease) return;
    hasPersistentLease = false;
    await offscreenCoordinator.finishPersistent(VIDEO_OFFSCREEN_LEASE_ID).catch(() => undefined);
  };

  return {
    async startSegment(input) {
      const captured = await getTabCaptureStreamId(input.tabId);
      if (!captured.streamId) {
        return {
          ok: false,
          error: captured.error ?? "tabCapture stream unavailable for this tab",
        };
      }
      const tabInfo =
        typeof chrome !== "undefined" && chrome.tabs?.get
          ? await chrome.tabs.get(input.tabId).catch(() => undefined)
          : undefined;
      await ensurePersistentLease();
      const response = await sendToOffscreen<{ ok?: boolean; error?: string }>({
        type: "duoflow.offscreen.recording.start",
        recordingId: input.recordingId,
        segmentIndex: input.segmentIndex,
        tabId: input.tabId,
        streamId: captured.streamId,
        startedAtMs: input.startedAtMs,
        fps: input.fps ?? 10,
        ...(tabInfo?.width && tabInfo?.height
          ? { width: tabInfo.width, height: tabInfo.height }
          : {}),
      });
      if (!response?.ok) {
        await releasePersistentLease();
        return { ok: false, error: response?.error ?? "Failed to start offscreen MediaRecorder" };
      }
      return { ok: true };
    },

    async pause(recordingId) {
      await sendToOffscreen({
        type: "duoflow.offscreen.recording.pause",
        recordingId,
      });
    },

    async resume(recordingId) {
      await sendToOffscreen({
        type: "duoflow.offscreen.recording.resume",
        recordingId,
      });
    },

    async stopSegment(recordingId, endedAtMs, releaseLease = true) {
      const response = await sendToOffscreen<{
        ok?: boolean;
        segment?: RecordingVideoSegment | null;
      }>({
        type: "duoflow.offscreen.recording.stop",
        recordingId,
        endedAtMs,
      });
      if (releaseLease) {
        await releasePersistentLease();
      }
      return response?.segment ?? null;
    },

    async cancel(recordingId) {
      await sendToOffscreen({
        type: "duoflow.offscreen.recording.cancel",
        recordingId,
      });
      await releasePersistentLease();
    },

    async extractFrames(input) {
      const release = await offscreenCoordinator.acquire();
      try {
        const response = await sendToOffscreen<{
          ok?: boolean;
          frames?: ExtractedFrameResult[];
        }>({
          type: "duoflow.offscreen.recording.extract_frames",
          recordingId: input.recordingId,
          requests: input.requests,
          ...(input.layout ? { layout: input.layout } : {}),
          ...(input.maxWidth ? { maxWidth: input.maxWidth } : {}),
          ...(input.quality ? { quality: input.quality } : {}),
        });
        return response?.ok && Array.isArray(response.frames) ? response.frames : [];
      } finally {
        await release();
      }
    },
  };
}
