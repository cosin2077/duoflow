import type { FrameOverlaySpec } from "./som-renderer";

export interface OffscreenRecordingStartMessage {
  type: "duoflow.offscreen.recording.start";
  recordingId: string;
  segmentIndex: number;
  tabId: number;
  streamId: string;
  startedAtMs: number;
  fps?: number;
  width?: number;
  height?: number;
}

export interface OffscreenRecordingPauseMessage {
  type: "duoflow.offscreen.recording.pause";
  recordingId: string;
}

export interface OffscreenRecordingResumeMessage {
  type: "duoflow.offscreen.recording.resume";
  recordingId: string;
}

export interface OffscreenRecordingStopMessage {
  type: "duoflow.offscreen.recording.stop";
  recordingId: string;
  endedAtMs: number;
}

export interface OffscreenRecordingCancelMessage {
  type: "duoflow.offscreen.recording.cancel";
  recordingId: string;
}

export interface FrameExtractionRequestItem {
  timestampMs: number;
  overlay: FrameOverlaySpec;
}

export interface OffscreenRecordingExtractFramesMessage {
  type: "duoflow.offscreen.recording.extract_frames";
  recordingId: string;
  requests: FrameExtractionRequestItem[];
  layout?: "single" | "filmstrip";
  maxWidth?: number;
  quality?: number;
}

export type OffscreenRecordingMessage =
  | OffscreenRecordingStartMessage
  | OffscreenRecordingPauseMessage
  | OffscreenRecordingResumeMessage
  | OffscreenRecordingStopMessage
  | OffscreenRecordingCancelMessage
  | OffscreenRecordingExtractFramesMessage;

export interface ExtractedFrameResult {
  frameLabel: string;
  timestampMs: number;
  dataUrl: string;
  width: number;
  height: number;
}

export function isOffscreenRecordingMessage(value: unknown): value is OffscreenRecordingMessage {
  if (!value || typeof value !== "object" || !("type" in value)) return false;
  const type = (value as { type?: unknown }).type;
  return (
    type === "duoflow.offscreen.recording.start" ||
    type === "duoflow.offscreen.recording.pause" ||
    type === "duoflow.offscreen.recording.resume" ||
    type === "duoflow.offscreen.recording.stop" ||
    type === "duoflow.offscreen.recording.cancel" ||
    type === "duoflow.offscreen.recording.extract_frames"
  );
}
