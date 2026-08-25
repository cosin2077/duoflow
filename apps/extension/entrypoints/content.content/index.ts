import { mountPageShell } from "../../src/content/mount-page-shell";
import { installContentExecutor } from "../../src/content/runtime";
import "../../src/styles/highlights.css";

export default defineContentScript({
  matches: ["<all_urls>"],
  runAt: "document_start",
  async main(ctx) {
    const installedExecutor = installContentExecutor();
    const handlePageMessage = (message: unknown) => {
      if (
        typeof message !== "object" ||
        message === null ||
        !("type" in message) ||
        typeof message.type !== "string"
      ) {
        return;
      }
      if (message.type === "web-assist.settings.changed") {
        window.dispatchEvent(new Event("web-assist:settings-changed"));
        return;
      }
      if (
        message.type === "web-assist.server-tts" &&
        "dataUrl" in message &&
        typeof message.dataUrl === "string" &&
        message.dataUrl.startsWith("data:audio/")
      ) {
        void new Audio(message.dataUrl).play().catch(() => undefined);
        return;
      }
      if (!message.type.startsWith("web-assist.shell.")) return;
      window.dispatchEvent(
        new CustomEvent("web-assist:shell-command", { detail: structuredClone(message) }),
      );
    };
    chrome.runtime.onMessage.addListener(handlePageMessage);
    const ui = await createShadowRootUi(ctx, {
      name: "web-assist",
      position: "overlay",
      anchor: "html",
      onMount(container) {
        return mountPageShell(container);
      },
      onRemove(root) {
        root?.unmount();
      },
    });

    ctx.onInvalidated(() => {
      chrome.runtime.onMessage.removeListener(handlePageMessage);
      installedExecutor.dispose();
      ui.remove();
    });
    ui.autoMount();
  },
});
