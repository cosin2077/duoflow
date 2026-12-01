import { isOffscreenClipboardMessage } from "../../src/features/clipboard/messages";
import {
  createOffscreenDownloadHandler,
  handleOffscreenClipboardMessage,
} from "../../src/features/clipboard/offscreen-handler";
import {
  isOffscreenNotificationSoundMessage,
  playNotificationChime,
} from "../../src/features/notifications/notification-sound";
import { isOffscreenRecordingMessage } from "../../src/features/skill-recording/offscreen-messages";
import { createOffscreenRecordingHandler } from "../../src/features/skill-recording/offscreen-recorder";
import { createOpfsRecordingStore } from "../../src/features/skill-recording/opfs-store";
import { DuoFlowDatabase } from "../../src/platform/storage/database";

const database = new DuoFlowDatabase();
const handleDownloadMessage = createOffscreenDownloadHandler(database, URL);
const recordingStore = createOpfsRecordingStore();
const handleRecordingMessage = createOffscreenRecordingHandler(recordingStore);

chrome.runtime.onMessage.addListener((message, sender) => {
  if (sender.id !== chrome.runtime.id || sender.tab !== undefined) {
    return undefined;
  }
  if (isOffscreenClipboardMessage(message)) {
    return handleOffscreenClipboardMessage(message, navigator.clipboard);
  }
  if (isOffscreenNotificationSoundMessage(message)) {
    return playNotificationChime(message.kind).then((ok) => ({ ok }));
  }
  if (isOffscreenRecordingMessage(message)) {
    return handleRecordingMessage(message);
  }
  return handleDownloadMessage(message);
});
