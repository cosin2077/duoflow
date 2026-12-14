import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { PageOverlayApp } from "../app/PageOverlayApp";
import { LifecycleHookToolApprovalOverlay } from "../features/agent/LifecycleHookToolApprovalOverlay";
import { getChromeLifecycleHookToolApprovalSource } from "../features/agent/lifecycle-hook-tool-approval-client";
import type { OperationPointerSessionSource } from "../features/agent/operation-pointer-state";
import { ChromeI18nProvider } from "../platform/i18n/I18nContext";
import { ConfirmDialogProvider } from "../platform/ui/Dialog";
import { ExtensionErrorBoundary } from "../platform/ui/ErrorBoundary";
import { pageUiStateFor } from "../platform/ui/page-ui-state";
import { DUOFLOW_OWNED_ATTRIBUTE } from "../platform/ui/shadow-host";
import { UiRootProvider } from "../platform/ui/ui-root";
import tokensVarsStyles from "../styles/tokens-vars.css?inline";
import uiPrimitivesStyles from "../styles/ui-primitives.css?inline";
import { applyPageShellMountTypography } from "./page-shell-anchor";
import { installUiInputIsolation } from "./ui-input-isolation";

function setApprovalTopLayer(host: HTMLElement, visible: boolean): void {
  try {
    if (visible) {
      if (host.getAttribute("popover") !== "manual") host.setAttribute("popover", "manual");
      if (typeof host.showPopover === "function" && !host.matches(":popover-open")) {
        host.showPopover();
      }
    } else if (typeof host.hidePopover === "function" && host.matches(":popover-open")) {
      host.hidePopover();
    }
  } catch {
    // Popover API may be unsupported in test JSDOM environments; z-index 2147483647 remains active.
  }
}

export function mountPageShell(
  container: HTMLElement,
  operationPointerSource?: OperationPointerSessionSource,
): { unmount(): void } {
  applyPageShellMountTypography(container);
  const rootNode = container.getRootNode();
  const shadowHost =
    rootNode instanceof ShadowRoot && rootNode.host instanceof HTMLElement
      ? rootNode.host
      : undefined;
  if (shadowHost) {
    shadowHost.dataset.duoflowRoot = "";
    shadowHost.setAttribute(DUOFLOW_OWNED_ATTRIBUTE, "true");
  }
  const themeTargets = shadowHost ? [shadowHost, container] : [container];
  const appMount = container.ownerDocument.createElement("div");
  appMount.style.display = "contents";
  container.append(appMount);
  const appRoot = createRoot(appMount);
  appRoot.render(
    createElement(
      ChromeI18nProvider,
      { themeTargets },
      createElement(
        UiRootProvider,
        { container },
        createElement(
          ExtensionErrorBoundary,
          { onReset: () => undefined },
          createElement(
            ConfirmDialogProvider,
            null,
            createElement(PageOverlayApp, operationPointerSource ? { operationPointerSource } : {}),
          ),
        ),
      ),
    ),
  );

  const document = container.ownerDocument;
  const disposeInputIsolation = installUiInputIsolation(document.defaultView ?? window);
  const approvalHost = document.createElement("div");
  approvalHost.dataset.duoflowHookApproval = "";
  approvalHost.setAttribute(DUOFLOW_OWNED_ATTRIBUTE, "true");
  approvalHost.style.setProperty("all", "initial", "important");
  approvalHost.style.setProperty("display", "block", "important");
  approvalHost.style.setProperty("position", "fixed", "important");
  approvalHost.style.setProperty("inset", "0", "important");
  approvalHost.style.setProperty("width", "100vw", "important");
  approvalHost.style.setProperty("height", "100vh", "important");
  approvalHost.style.setProperty("z-index", "2147483647", "important");
  approvalHost.style.setProperty("pointer-events", "none", "important");
  const closedRoot = approvalHost.attachShadow({ mode: "closed" });
  const approvalBaseStyle = document.createElement("style");
  approvalBaseStyle.textContent = `${tokensVarsStyles}\n${uiPrimitivesStyles}`;
  closedRoot.append(approvalBaseStyle);
  const approvalMount = document.createElement("div");
  approvalMount.className = "wa-root";
  closedRoot.append(approvalMount);
  const approvalThemeTargets = [approvalHost, approvalMount];
  const approvalRoot = createRoot(approvalMount);
  const source = getChromeLifecycleHookToolApprovalSource();
  const pageUiState = pageUiStateFor(document);
  const renderApproval = () => {
    const enabled = !pageUiState.snapshot();
    approvalHost.style.setProperty("display", enabled ? "block" : "none", "important");
    approvalHost.inert = !enabled;
    if (!enabled) setApprovalTopLayer(approvalHost, false);
    approvalRoot.render(
      createElement(
        ChromeI18nProvider,
        { themeTargets: approvalThemeTargets },
        createElement(
          ExtensionErrorBoundary,
          { onReset: () => undefined },
          createElement(LifecycleHookToolApprovalOverlay, {
            enabled,
            ...(source === undefined ? {} : { source }),
            onVisibilityChange: (visible: boolean) => {
              approvalHost.dataset.state = visible ? "pending" : "idle";
              setApprovalTopLayer(approvalHost, visible);
            },
          }),
        ),
      ),
    );
  };
  renderApproval();
  const unsubscribe = pageUiState.subscribe(renderApproval);
  document.documentElement.append(approvalHost);
  const approvalObserver = new MutationObserver(() => {
    if (!pageUiState.snapshot() && !approvalHost.isConnected && document.documentElement) {
      document.documentElement.append(approvalHost);
      if (approvalHost.dataset.state === "pending") {
        setApprovalTopLayer(approvalHost, true);
      }
    }
  });
  // `approvalHost` is a direct child of `document.documentElement`; observing only direct children
  // avoids firing on every DOM mutation across heavy single-page apps.
  if (document.documentElement) {
    approvalObserver.observe(document.documentElement, { childList: true });
  } else {
    approvalObserver.observe(document, { childList: true });
  }

  return {
    unmount() {
      disposeInputIsolation();
      unsubscribe();
      appRoot.unmount();
      approvalRoot.unmount();
      approvalObserver.disconnect();
      approvalHost.remove();
    },
  };
}
