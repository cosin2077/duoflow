import { mountPageShell } from "../../src/content/mount-page-shell";
import { PAGE_SHELL_UI_ANCHOR, pageShellReattachTarget } from "../../src/content/page-shell-anchor";
import { installContentExecutor } from "../../src/content/runtime";
import { parseShellCommandDetail, publishShellCommand } from "../../src/content/shell-command-bus";
import {
  disposeChromeLifecycleHookToolApprovalSource,
  installChromeLifecycleHookToolApprovalSource,
} from "../../src/features/agent/lifecycle-hook-tool-approval-client";
import { pageUiStateFor } from "../../src/platform/ui/page-ui-state";
import "../../src/styles/highlights.css";

export default defineContentScript({
  matches: ["<all_urls>"],
  runAt: "document_start",
  async main(ctx) {
    // After the extension reloads, this orphaned script's chrome.* calls throw
    // "Extension context invalidated". That is expected; swallow it instead of
    // surfacing an uncaught error on the host page.
    const isInvalidated = (reason: unknown) =>
      /Extension context invalidated/i.test(
        reason instanceof Error ? reason.message : String(reason ?? ""),
      );
    window.addEventListener("unhandledrejection", (event) => {
      if (isInvalidated(event.reason)) event.preventDefault();
    });
    window.addEventListener("error", (event) => {
      if (isInvalidated(event.error ?? event.message)) event.preventDefault();
    });
    installChromeLifecycleHookToolApprovalSource();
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
        if (
          "agentOperationPointerEnabled" in message &&
          typeof message.agentOperationPointerEnabled === "boolean"
        ) {
          installedExecutor.executor.setOperationPointerEnabled(
            message.agentOperationPointerEnabled,
          );
        }
        if (
          "agentOperationPointerPace" in message &&
          (message.agentOperationPointerPace === "normal" ||
            message.agentOperationPointerPace === "demo")
        ) {
          installedExecutor.executor.setOperationPointerPace(message.agentOperationPointerPace);
        }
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
      const shellCommand = parseShellCommandDetail(message);
      if (shellCommand) publishShellCommand(shellCommand);
    };
    chrome.runtime.onMessage.addListener(handlePageMessage);
    const ui = await createShadowRootUi(ctx, {
      name: "web-assist",
      position: "overlay",
      anchor: PAGE_SHELL_UI_ANCHOR,
      zIndex: 2147483642,
      onMount(container) {
        return mountPageShell(container, installedExecutor.executor.operationPointerSource);
      },
      onRemove(root) {
        root?.unmount();
      },
    });
    let disposed = false;
    let shellCheckQueued = false;
    let shellUnavailableReported = false;
    const ensurePageShellConnected = () => {
      shellCheckQueued = false;
      if (disposed || pageUiStateFor(document).snapshot() || ui.shadowHost.isConnected) {
        if (ui.shadowHost.isConnected) shellUnavailableReported = false;
        return;
      }
      const anchor = pageShellReattachTarget(document);
      if (!anchor) {
        if (!shellUnavailableReported) {
          console.warn("[web-assist] Page shell is temporarily unavailable", {
            stage: "content-shell-watchdog",
          });
        }
        shellUnavailableReported = true;
        return;
      }
      try {
        if (ui.mounted === undefined) ui.mount();
        else anchor.append(ui.shadowHost);
      } catch {
        if (!shellUnavailableReported) {
          console.warn("[web-assist] Page shell reattachment failed", {
            stage: "content-shell-watchdog",
          });
        }
        shellUnavailableReported = true;
        return;
      }
      if (!ui.shadowHost.isConnected) {
        if (!shellUnavailableReported) {
          console.warn("[web-assist] Page shell is temporarily unavailable", {
            stage: "content-shell-watchdog",
          });
        }
        shellUnavailableReported = true;
        return;
      }
      console.warn("[web-assist] Page shell reattached", {
        stage: "content-shell-watchdog",
      });
      shellUnavailableReported = false;
    };
    const shellObserver = new MutationObserver(() => {
      if (disposed || shellCheckQueued) return;
      shellCheckQueued = true;
      queueMicrotask(ensurePageShellConnected);
    });
    shellObserver.observe(document, { childList: true, subtree: true });

    ctx.onInvalidated(() => {
      disposed = true;
      shellObserver.disconnect();
      chrome.runtime.onMessage.removeListener(handlePageMessage);
      disposeChromeLifecycleHookToolApprovalSource();
      installedExecutor.dispose();
      ui.remove();
    });
    ui.autoMount();
  },
});
