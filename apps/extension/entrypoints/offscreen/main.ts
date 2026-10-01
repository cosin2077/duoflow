import { isOffscreenClipboardMessage } from "../../src/features/clipboard/messages";
import {
  createOffscreenDownloadHandler,
  handleOffscreenClipboardMessage,
} from "../../src/features/clipboard/offscreen-handler";
import { WebAssistDatabase } from "../../src/platform/storage/database";

const database = new WebAssistDatabase();
const handleDownloadMessage = createOffscreenDownloadHandler(database, URL);

chrome.runtime.onMessage.addListener((message, sender) => {
  if (sender.id !== chrome.runtime.id || sender.tab !== undefined) {
    return undefined;
  }
  if (isOffscreenClipboardMessage(message)) {
    return handleOffscreenClipboardMessage(message, navigator.clipboard);
  }
  return handleDownloadMessage(message);
});
