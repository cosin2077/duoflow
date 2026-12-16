import {
  isOffscreenClipboardMessage,
  isOffscreenDownloadPrepareMessage,
  isOffscreenDownloadRevokeMessage,
} from "../../src/features/clipboard/messages";
import {
  createOffscreenDownloadHandler,
  handleOffscreenClipboardMessage,
} from "../../src/features/clipboard/offscreen-handler";
import {
  isOffscreenNotificationSoundMessage,
  playNotificationChime,
} from "../../src/features/notifications/notification-sound";
import { handleOffscreenPdfMessage } from "../../src/features/pdf/offscreen-handler";
import { isOffscreenPdfMessage } from "../../src/features/pdf/offscreen-messages";
import { isOffscreenRecordingMessage } from "../../src/features/skill-recording/offscreen-messages";
import { createOffscreenRecordingHandler } from "../../src/features/skill-recording/offscreen-recorder";
import { createOpfsRecordingStore } from "../../src/features/skill-recording/opfs-store";
import { isOffscreenVisionMessage } from "../../src/features/vision-stream/offscreen-messages";
import { DuoFlowDatabase } from "../../src/platform/storage/database";

const database = new DuoFlowDatabase();
const handleDownloadMessage = createOffscreenDownloadHandler(database, URL);
const recordingStore = createOpfsRecordingStore();
const handleRecordingMessage = createOffscreenRecordingHandler(recordingStore);
let visionHandlerPromise:
  | Promise<
      ReturnType<
        typeof import("../../src/features/vision-stream/offscreen-hub")["createOffscreenVisionHandler"]
      >
    >
  | undefined;

function getVisionHandler() {
  if (!visionHandlerPromise) {
    visionHandlerPromise = import("../../src/features/vision-stream/offscreen-hub").then((mod) =>
      mod.createOffscreenVisionHandler(),
    );
  }
  return visionHandlerPromise;
}

function dispatchOffscreenMessage(message: unknown): Promise<unknown> | undefined {
  if (isOffscreenClipboardMessage(message)) {
    return handleOffscreenClipboardMessage(message, navigator.clipboard);
  }
  if (isOffscreenNotificationSoundMessage(message)) {
    return playNotificationChime(message.kind).then((ok) => ({ ok }));
  }
  if (isOffscreenPdfMessage(message)) {
    return handleOffscreenPdfMessage(message);
  }
  if (isOffscreenRecordingMessage(message)) {
    return handleRecordingMessage(message);
  }
  if (isOffscreenVisionMessage(message)) {
    return getVisionHandler().then((handler) => handler(message));
  }
  if (isOffscreenDownloadPrepareMessage(message) || isOffscreenDownloadRevokeMessage(message)) {
    return handleDownloadMessage(message);
  }
  return undefined;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || sender.tab !== undefined) {
    return false;
  }
  const pending = dispatchOffscreenMessage(message);
  if (pending === undefined) {
    return false;
  }
  void pending.then(
    (result) => sendResponse(result),
    (error) =>
      sendResponse({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      }),
  );
  return true;
});
