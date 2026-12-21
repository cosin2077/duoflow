import { queryContentGate } from "../../src/content/content-gate";
import { mountPageShell } from "../../src/content/mount-page-shell";
import {
  installContentShellLifecycle,
  isExtensionContextInvalidated,
  isolatePageShellHost,
  PAGE_SHELL_GEN_ATTR,
  PAGE_SHELL_UI_ANCHOR,
  type PageShellMountState,
  pageShellReattachTarget,
  pageShellWatchdogAction,
  pruneStalePageShellHosts,
} from "../../src/content/page-shell-anchor";
import { installContentExecutor } from "../../src/content/runtime";
import { parseShellCommandDetail, publishShellCommand } from "../../src/content/shell-command-bus";
import {
  disposeChromeLifecycleHookToolApprovalSource,
  installChromeLifecycleHookToolApprovalSource,
} from "../../src/features/agent/lifecycle-hook-tool-approval-client";
import { revealTextInDocument } from "../../src/features/research/reveal-text";
import {
  isPageSelectionReadMessage,
  PAGE_SELECTION_CHANGED_MESSAGE,
  readHostPageSelection,
} from "../../src/platform/page-selection";
import {
  executeProtectedFieldFill,
  PROTECTED_FIELD_FILL_MESSAGE,
  ProtectedFieldFillRequestSchema,
} from "../../src/platform/protected-fill";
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
    const cleanupTasks: Array<() => void> = [];
    const lifecycle = installContentShellLifecycle({
      onDispose: () => {
        for (let i = cleanupTasks.length - 1; i >= 0; i -= 1) {
          try {
            cleanupTasks[i]?.();
          } catch {
            // Best-effort teardown when the extension context is already invalidated.
          }
        }
        cleanupTasks.length = 0;
      },
    });
    ctx.onInvalidated(() => lifecycle.dispose());
    const shouldAbort = () =>
      lifecycle.isDisposed() || ctx.isInvalid || isExtensionContextInvalidated();
    const onUnhandledRejection = (event: PromiseRejectionEvent) => {
      if (isInvalidated(event.reason)) {
        event.preventDefault();
        lifecycle.dispose();
      }
    };
    const onWindowError = (event: ErrorEvent) => {
      if (isInvalidated(event.error ?? event.message)) {
        event.preventDefault();
        lifecycle.dispose();
      }
    };
    window.addEventListener("unhandledrejection", onUnhandledRejection);
    window.addEventListener("error", onWindowError);
    cleanupTasks.push(() => {
      window.removeEventListener("unhandledrejection", onUnhandledRejection);
      window.removeEventListener("error", onWindowError);
    });
    const gate = await queryContentGate(window.location.href);
    if (gate.excluded || shouldAbort()) {
      lifecycle.dispose();
      return;
    }
    const pageNetworkHookEnabled = gate.pageNetworkHookEnabled;
    installChromeLifecycleHookToolApprovalSource();
    cleanupTasks.push(() => disposeChromeLifecycleHookToolApprovalSource());
    const installedExecutor = installContentExecutor({
      isPageNetworkHookEnabled: () => pageNetworkHookEnabled,
    });
    cleanupTasks.push(() => installedExecutor.dispose());
    const handlePageMessage = (
      message: unknown,
      sender: chrome.runtime.MessageSender,
      sendResponse: (response?: unknown) => void,
    ) => {
      if (
        typeof message !== "object" ||
        message === null ||
        !("type" in message) ||
        typeof message.type !== "string"
      ) {
        return;
      }
      if (isPageSelectionReadMessage(message)) {
        if (sender.id !== chrome.runtime.id) return false;
        sendResponse(readHostPageSelection(document));
        return false;
      }
      if (message.type === PROTECTED_FIELD_FILL_MESSAGE) {
        if (sender.id !== chrome.runtime.id) {
          sendResponse({ ok: false, error: "仅允许受信任扩展页面填写受保护字段" });
          return false;
        }
        const parsed = ProtectedFieldFillRequestSchema.safeParse(message);
        if (!parsed.success) {
          sendResponse({ ok: false, error: "受保护字段填写请求无效" });
          return false;
        }
        const fields = parsed.data.fields.map((field) => ({ ...field }));
        try {
          sendResponse(executeProtectedFieldFill(document, parsed.data.expectedUrl, fields));
        } finally {
          for (const field of fields) field.value = "";
        }
        return false;
      }
      if (message.type === "duoflow.settings.changed") {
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
        const detail: {
          extensionEnabled?: boolean;
          fabEnabled?: boolean;
          selectionToolbarEnabled?: boolean;
        } = {};
        if ("extensionEnabled" in message && typeof message.extensionEnabled === "boolean") {
          detail.extensionEnabled = message.extensionEnabled;
        }
        if ("fabEnabled" in message && typeof message.fabEnabled === "boolean") {
          detail.fabEnabled = message.fabEnabled;
        }
        if (
          "selectionToolbarEnabled" in message &&
          typeof message.selectionToolbarEnabled === "boolean"
        ) {
          detail.selectionToolbarEnabled = message.selectionToolbarEnabled;
        }
        window.dispatchEvent(new CustomEvent("__wa_sc", { detail }));
        return;
      }
      if (
        message.type === "duoflow.server-tts" &&
        "dataUrl" in message &&
        typeof message.dataUrl === "string" &&
        message.dataUrl.startsWith("data:audio/")
      ) {
        void new Audio(message.dataUrl).play().catch(() => undefined);
        return;
      }
      const shellCommand = parseShellCommandDetail(message);
      if (shellCommand?.type === "duoflow.shell.reveal-text") {
        if (sender.id !== chrome.runtime.id) return false;
        const found = revealTextInDocument(document, {
          text: shellCommand.text,
          ...(shellCommand.prefix ? { prefix: shellCommand.prefix } : {}),
          ...(shellCommand.suffix ? { suffix: shellCommand.suffix } : {}),
        });
        sendResponse({ found });
        return false;
      }
      if (shellCommand) publishShellCommand(shellCommand);
    };
    chrome.runtime.onMessage.addListener(handlePageMessage);
    cleanupTasks.push(() => {
      try {
        chrome.runtime.onMessage.removeListener(handlePageMessage);
      } catch {
        // Ignore when extension context is already invalidated.
      }
    });
    let selectionTimer: ReturnType<typeof setTimeout> | undefined;
    let lastBroadcastKey = "";
    const broadcastPageSelection = () => {
      if (shouldAbort() || window !== window.top) return;
      const snapshot = readHostPageSelection(document);
      const nextKey = `${snapshot.url}\0${snapshot.text}`;
      if (nextKey === lastBroadcastKey) return;
      lastBroadcastKey = nextKey;
      try {
        const sending = chrome.runtime.sendMessage({
          type: PAGE_SELECTION_CHANGED_MESSAGE,
          ...snapshot,
        });
        if (sending && typeof sending.catch === "function") {
          void sending.catch(() => undefined);
        }
      } catch {
        // Extension context invalidated or no listener open — ignore quietly.
      }
    };
    const scheduleSelectionBroadcast = () => {
      if (shouldAbort() || window !== window.top) return;
      if (selectionTimer !== undefined) clearTimeout(selectionTimer);
      selectionTimer = setTimeout(() => {
        selectionTimer = undefined;
        broadcastPageSelection();
      }, 120);
    };
    if (window === window.top) {
      document.addEventListener("selectionchange", scheduleSelectionBroadcast);
      document.addEventListener("pointerup", scheduleSelectionBroadcast, true);
      document.addEventListener("keyup", scheduleSelectionBroadcast, true);
      cleanupTasks.push(() => {
        if (selectionTimer !== undefined) clearTimeout(selectionTimer);
        document.removeEventListener("selectionchange", scheduleSelectionBroadcast);
        document.removeEventListener("pointerup", scheduleSelectionBroadcast, true);
        document.removeEventListener("keyup", scheduleSelectionBroadcast, true);
      });
    }
    const shellMountState: PageShellMountState = {
      autoMountPending: false,
      mountInProgress: false,
      hasMounted: false,
    };
    const ui = await createShadowRootUi(ctx, {
      name: "duoflow-ui",
      position: "overlay",
      anchor: PAGE_SHELL_UI_ANCHOR,
      zIndex: 2147483645,
      onMount(container) {
        if (shouldAbort()) {
          return { unmount() {} };
        }
        shellMountState.mountInProgress = true;
        try {
          const root = container.getRootNode();
          if (root instanceof ShadowRoot && root.host instanceof HTMLElement) {
            root.host.setAttribute(PAGE_SHELL_GEN_ATTR, lifecycle.generation);
            isolatePageShellHost(root.host);
          }
          pruneStalePageShellHosts(document, lifecycle.generation);
          const mounted = mountPageShell(
            container,
            installedExecutor.executor.operationPointerSource,
          );
          shellMountState.hasMounted = true;
          return mounted;
        } finally {
          shellMountState.mountInProgress = false;
          shellMountState.autoMountPending = false;
        }
      },
      onRemove(root) {
        try {
          root?.unmount();
        } finally {
          // WXT's autoMount owns the next mount after the anchor disappears.
          if (!lifecycle.isDisposed()) shellMountState.autoMountPending = true;
        }
      },
    });
    ui.shadowHost.setAttribute(PAGE_SHELL_GEN_ATTR, lifecycle.generation);
    cleanupTasks.push(() => ui.remove());
    if (shouldAbort()) {
      lifecycle.dispose();
      return;
    }
    let shellCheckQueued = false;
    let shellUnavailableReported = false;
    let reattachWindowStart = 0;
    let reattachAttemptsInWindow = 0;
    const MAX_REATTACH_PER_WINDOW = 5;
    const REATTACH_WINDOW_MS = 1_000;
    const ensurePageShellConnected = () => {
      shellCheckQueued = false;
      if (isExtensionContextInvalidated()) {
        lifecycle.dispose();
        return;
      }
      if (
        lifecycle.isDisposed() ||
        pageUiStateFor(document).snapshot() ||
        ui.shadowHost.isConnected
      ) {
        if (ui.shadowHost.isConnected) shellUnavailableReported = false;
        return;
      }
      const now = Date.now();
      if (now - reattachWindowStart > REATTACH_WINDOW_MS) {
        reattachWindowStart = now;
        reattachAttemptsInWindow = 0;
      }
      if (reattachAttemptsInWindow >= MAX_REATTACH_PER_WINDOW) {
        if (!shellUnavailableReported) {
          console.warn(
            "[duoflow] Page shell reattachment paused after repeated host removals (stage: content-shell-watchdog)",
          );
          shellUnavailableReported = true;
        }
        return;
      }
      reattachAttemptsInWindow += 1;
      const anchor = pageShellReattachTarget(document);
      const action = pageShellWatchdogAction(shellMountState, {
        hostConnected: ui.shadowHost.isConnected,
        targetAvailable: anchor !== null,
      });
      if (action === "skip") return;
      if (action === "wait") {
        if (!shellUnavailableReported) {
          console.warn(
            "[duoflow] Page shell is temporarily unavailable (stage: content-shell-watchdog)",
          );
        }
        shellUnavailableReported = true;
        return;
      }
      if (!anchor) return;
      try {
        shellMountState.mountInProgress = true;
        if (action === "mount") ui.mount();
        else anchor.append(ui.shadowHost);
        isolatePageShellHost(ui.shadowHost);
      } catch (error) {
        if (!shellUnavailableReported) {
          const detail = error instanceof Error ? error.message : String(error);
          console.warn(
            `[duoflow] Page shell reattachment failed (stage: content-shell-watchdog): ${detail}`,
          );
        }
        shellUnavailableReported = true;
        return;
      } finally {
        shellMountState.mountInProgress = false;
      }
      if (!ui.shadowHost.isConnected) {
        if (!shellUnavailableReported) {
          console.warn(
            "[duoflow] Page shell is temporarily unavailable (stage: content-shell-watchdog)",
          );
        }
        shellUnavailableReported = true;
        return;
      }
      console.warn("[duoflow] Page shell reattached (stage: content-shell-watchdog)");
      shellUnavailableReported = false;
    };
    const shellObserver = new MutationObserver(() => {
      if (lifecycle.isDisposed() || shellCheckQueued) return;
      shellCheckQueued = true;
      queueMicrotask(ensurePageShellConnected);
    });
    shellObserver.observe(document, { childList: true, subtree: true });
    cleanupTasks.push(() => shellObserver.disconnect());
    shellMountState.autoMountPending = true;
    ui.autoMount();
  },
});
