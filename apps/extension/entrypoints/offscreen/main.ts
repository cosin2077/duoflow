import { isOffscreenClipboardMessage } from "../../src/features/clipboard/messages";
import { handleOffscreenClipboardMessage } from "../../src/features/clipboard/offscreen-handler";

chrome.runtime.onMessage.addListener((message, sender) => {
  if (
    sender.id !== chrome.runtime.id ||
    sender.tab !== undefined ||
    !isOffscreenClipboardMessage(message)
  ) {
    return undefined;
  }
  return handleOffscreenClipboardMessage(message, navigator.clipboard);
});
