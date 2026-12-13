import { queryContentGate } from "../src/content/content-gate";
import { installContentExecutor } from "../src/content/runtime";
import { parseShellCommandDetail } from "../src/content/shell-command-bus";
import { revealTextInDocument } from "../src/features/research/reveal-text";

export default defineContentScript({
  matches: ["<all_urls>"],
  runAt: "document_start",
  allFrames: true,
  async main(ctx) {
    if (window === window.top) return;
    const gate = await queryContentGate(window.location.href);
    if (gate.excluded) return;
    const installedExecutor = installContentExecutor();
    const handleFrameMessage = (
      message: unknown,
      sender: chrome.runtime.MessageSender,
      sendResponse: (response?: unknown) => void,
    ) => {
      if (sender.id !== chrome.runtime.id) return;
      const shellCommand = parseShellCommandDetail(message);
      if (shellCommand?.type !== "duoflow.shell.reveal-text") return;
      const found = revealTextInDocument(document, {
        text: shellCommand.text,
        ...(shellCommand.prefix ? { prefix: shellCommand.prefix } : {}),
        ...(shellCommand.suffix ? { suffix: shellCommand.suffix } : {}),
      });
      sendResponse({ found });
      return false;
    };
    chrome.runtime.onMessage.addListener(handleFrameMessage);
    ctx.onInvalidated(() => {
      chrome.runtime.onMessage.removeListener(handleFrameMessage);
      installedExecutor.dispose();
    });
  },
});
